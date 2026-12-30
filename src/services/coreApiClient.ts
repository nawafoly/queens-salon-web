import { payrollDateKey } from "../helpers/hr/payrollReview";
import { auth, getAuthSessionGeneration } from "./firebase";
import { pendingResponseReconciliations, confirmedResponseReconciliations } from "../helpers/hr/reconciliationStatus.js";
import { requireCoreWorkerUrl } from "../config/dataSourceFlags";
import { localizedCoreApiMessage } from "./coreErrorMessages";
import { resolveEmployeeRequestClientOperationId } from "./employeeRequestOperation";

export class CoreApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: unknown
  ) {
    super(message);
    this.name = "CoreApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function clientRegistrationConflictMessage(code: string, payload: unknown): string | undefined {
  const phoneMessage = "رقم الجوال مستخدم في حساب موجود. سجّلي الدخول بالحساب المرتبط به أو تواصلي مع الإدارة لاستعادة الوصول.";
  const emailMessage = "البريد الإلكتروني مستخدم في حساب موجود. سجّلي الدخول بالبريد المرتبط بحسابك أو تواصلي مع الإدارة لاستعادة الوصول.";

  switch (code) {
    case "core_client:phone_conflict":
      return phoneMessage;
    case "ACCOUNT_EMAIL_ROLE_CONFLICT":
    case "core_auth:identity_link_required":
      return emailMessage;
    case "core_client:identity_link_required": {
      // Older Workers use the same code for both fields. Recognize only the known messages.
      const message = readOwnDataProperty(payload, "message").value;
      if (message === "This phone belongs to a client requiring verified identity linking.") return phoneMessage;
      if (message === "This email belongs to a client requiring verified identity linking.") return emailMessage;
      return "بيانات التسجيل مرتبطة بملف موجود. سجّلي الدخول بحسابك أو تواصلي مع الإدارة لاستعادة الوصول.";
    }
    default:
      return undefined;
  }
}

type CoreApiRequestOptions = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: Record<string, unknown>;
  query?: Record<string, string | number | boolean | null | undefined>;
  timeoutMs?: number;
  operationId?: string;
  reconciliation?: {
    employeeId?: string;
  };
};

const CORE_WRITE_OUTCOME_UNKNOWN_EVENT = "queens:core-write-outcome-unknown";


type CoreRequestUser = typeof auth.currentUser;

function readOwnDataProperty(value: unknown, key: string): {
  found: boolean;
  malformed: boolean;
  value?: unknown;
} {
  if (!value || (typeof value !== "object" && typeof value !== "function")) {
    return { found: false, malformed: false };
  }

  try {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor) {
      return { found: false, malformed: false };
    }
    if (!Object.prototype.hasOwnProperty.call(descriptor, "value")) {
      return { found: false, malformed: true };
    }
    return { found: true, malformed: false, value: descriptor.value };
  } catch {
    return { found: false, malformed: true };
  }
}

async function readJsonPayload(response: Response): Promise<{ valid: boolean; payload: unknown }> {
  try {
    const jsonMethod = response.json;
    if (typeof jsonMethod !== "function") return { valid: false, payload: undefined };
    return { valid: true, payload: await jsonMethod.call(response) };
  } catch {
    return { valid: false, payload: undefined };
  }
}

function assertCoreRequestSession(expectedUser: CoreRequestUser, expectedGeneration: number) {
  if (auth.currentUser !== expectedUser || getAuthSessionGeneration() !== expectedGeneration) {
    throw new CoreApiError(
      401,
      "core_auth:session_changed",
      "Authentication session changed during the request."
    );
  }
}

function isMutatingCoreMethod(method: CoreApiRequestOptions["method"]) {
  return method !== "GET";
}

function requiresConfirmedPayrollWrite(path: string, method: CoreApiRequestOptions["method"]) {
  if (!isMutatingCoreMethod(method)) return false;
  const pathname = new URL(path, "https://core.invalid").pathname;
  return /^\/api\/core\/hr\/(?:payroll-entries\/[^/]+\/(?:approve|late-approve|reopen|paid|unpay|direct-payment)|payroll-historical-settlements(?:\/[^/]+\/void)?)$/.test(pathname);
}

function confirmedPayrollWriteData(path: string, data: unknown, options: CoreApiRequestOptions): boolean {
  const field = (row: unknown, key: string) => readOwnDataProperty(row, key).value;
  const validId = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
  const pathname = new URL(path, "https://core.invalid").pathname;
  try {
    const payroll = pathname.match(/^\/api\/core\/hr\/payroll-entries\/([^/]+)\/(approve|late-approve|reopen|paid|unpay|direct-payment)$/);
    if (payroll) {
      const expectedId = decodeURIComponent(payroll[1]);
      const action = payroll[2];
      if (action === "direct-payment") {
        const paidAt = field(data,"paid_at") ?? field(data,"paidAt");
        const approvedAt = field(data,"approved_at") ?? field(data,"approvedAt");
        const audit = field(data,"audit_log_json") ?? field(data,"auditLogJson");
        const events = typeof audit === "string" ? JSON.parse(audit) : null;
        if (!Array.isArray(events) || !validId(paidAt) || paidAt !== approvedAt) return false;
        const payment = events.at(-1);
        const amount = options.body?.paidNetHalalas;
        return field(data,"id") === expectedId && field(data,"status") === "paid" &&
          typeof amount === "number" && Number.isSafeInteger(amount) && amount >= 0 &&
          (field(data,"net_salary_halalas") ?? field(data,"netSalaryHalalas")) === amount &&
          payment?.action === "paid" && payment.actualPaymentHalalas === amount &&
          validId(payment.actualPaymentDate) && payment.actualPaymentDate === payrollDateKey(paidAt) &&
          payment.actualPaymentDate === options.body?.expectedPaymentDate;
      }
      const expectedStatus = action === "paid" ? "paid" : action === "reopen" ? (options.body?.status ?? "draft") : "approved";
      if (action === "reopen" && expectedStatus !== "draft" && expectedStatus !== "reviewed") return false;
      return field(data, "id") === expectedId && field(data, "status") === expectedStatus;
    }
    const settlement = field(data, "settlement");
    if (!settlement || typeof settlement !== "object" || Array.isArray(settlement)) return false;
    const id = field(settlement, "id");
    if (!validId(id)) return false;
    const voidRoute = pathname.match(/^\/api\/core\/hr\/payroll-historical-settlements\/([^/]+)\/void$/);
    if (voidRoute) return id === decodeURIComponent(voidRoute[1]) && field(settlement, "status") === "void";
    if (pathname !== "/api/core/hr/payroll-historical-settlements") return false;
    const sourceId = options.body?.sourcePayrollEntryId;
    const returnedSourceId = field(settlement, "source_payroll_entry_id") ?? field(settlement, "sourcePayrollEntryId");
    const expectedAmount = options.body?.amountHalalas;
    const expectedDirection = options.body?.direction;
    const returnedAmount = field(settlement, "amount_halalas") ?? field(settlement, "amountHalalas");
    return validId(sourceId) && returnedSourceId === sourceId &&
      field(settlement, "status") === "recorded" &&
      typeof expectedAmount === "number" && Number.isSafeInteger(expectedAmount) && expectedAmount > 0 &&
      returnedAmount === expectedAmount &&
      (expectedDirection === "addition" || expectedDirection === "deduction") &&
      field(settlement, "direction") === expectedDirection;
  } catch {
    return false;
  }
}

function browserDefinitelyOffline() {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

function isTransportFailure(error: unknown) {
  try {
    if (error instanceof TypeError) return true;
    if (!(error instanceof Error)) return false;
    const message = readOwnDataProperty(error, "message").value;
    return typeof message === "string" &&
      /network|fetch|connection|load failed|failed to fetch/i.test(message);
  } catch {
    return false;
  }
}

function emitUnknownWriteOutcome(
  path: string,
  method: string,
  operationId: string,
  options: CoreApiRequestOptions
) {
  if (typeof window === "undefined") return;

  const employeeId = String(
    options.reconciliation?.employeeId ||
    options.body?.employeeId ||
    ""
  ).trim();

  window.dispatchEvent(
    new CustomEvent(CORE_WRITE_OUTCOME_UNKNOWN_EVENT, {
      detail: {
        path,
        method,
        operationId,
        ...(employeeId ? { employeeId } : {}),
      },
    })
  );
}

// CORE_REQUEST_TRACE_V1
function createCoreRequestId(): string {
  return crypto.randomUUID();
}

function createCoreOperationId(): string {
  return crypto.randomUUID();
}

function employeeRequestOperationId(options: CoreApiRequestOptions) {
  try {
    return resolveEmployeeRequestClientOperationId(
      options.operationId,
      options.body,
      createCoreOperationId
    );
  } catch {
    throw new CoreApiError(
      400,
      "core_api:invalid_idempotency_key",
      localizedCoreApiMessage(400, "core_api:invalid_idempotency_key", "")
    );
  }
}

async function requestOnce<T>(
  path: string,
  options: CoreApiRequestOptions,
  forceTokenRefresh: boolean,
  operationId: string,
  expectedUser: CoreRequestUser,
  expectedGeneration: number
): Promise<T> {
  assertCoreRequestSession(expectedUser, expectedGeneration);
  const baseUrl = requireCoreWorkerUrl();
  const url = new URL(`${baseUrl}${path.startsWith("/") ? path : `/${path}`}`);

  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined && value !== null && value !== "") {
      url.searchParams.set(key, String(value));
    }
  }

  const controller = new AbortController();
  const timeout = globalThis.setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? 15_000
  );

  let sent = false;
  try {
    const method = options.method ?? "GET";
    const requestId = createCoreRequestId();

    // CORE_NETWORK_SAFETY_V1
    // A request that is definitely offline must never pretend to be a normal
    // validation/server failure. Writes are stopped before they leave the client.
    if (browserDefinitelyOffline()) {
      throw new CoreApiError(
        0,
        "core_api:offline",
        localizedCoreApiMessage(0, "core_api:offline", "")
      );
    }

    const currentUser = expectedUser;
    const token = currentUser
      ? await currentUser.getIdToken(forceTokenRefresh)
      : "";

    assertCoreRequestSession(expectedUser, expectedGeneration);

    // Recheck connectivity after asynchronous token acquisition.
    if (browserDefinitelyOffline()) {
      throw new CoreApiError(
        0,
        "core_api:offline",
        localizedCoreApiMessage(0, "core_api:offline", "")
      );
    }

    sent = true;
    const response = await fetch(url.toString(), {
      method,
      signal: controller.signal,
      headers: {
        "X-Request-Id": requestId,
        ...(operationId ? { "Idempotency-Key": operationId } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(method !== "GET" && (method !== "DELETE" || options.body !== undefined) ? { "Content-Type": "application/json" } : {}),
      },
      ...(method !== "GET" &&
      (method !== "DELETE" || options.body !== undefined)
        ? { body: JSON.stringify(options.body ?? {}) }
        : {}),
    });

    const parsedResponse = await readJsonPayload(response);
    const payload = parsedResponse.payload;

    assertCoreRequestSession(expectedUser, expectedGeneration);

    const payloadOkProperty = readOwnDataProperty(payload, "ok");
    const payloadErrorProperty = readOwnDataProperty(payload, "error");
    const payloadOk = payloadOkProperty.value;
    const payloadError = payloadErrorProperty.value;
    const malformedPayload =
      !parsedResponse.valid ||
      payloadOkProperty.malformed ||
      payloadErrorProperty.malformed;
    const payloadData = readOwnDataProperty(payload, "data");
    if (response.ok && requiresConfirmedPayrollWrite(url.pathname, method) &&
        (malformedPayload || payloadData.malformed ||
         (payloadOk !== false && (payloadOk !== true || !payloadData.found ||
          !payloadData.value || typeof payloadData.value !== "object" ||
          Array.isArray(payloadData.value) || !confirmedPayrollWriteData(url.pathname, payloadData.value, options))))) {
      emitUnknownWriteOutcome(path, method, operationId, options);
      throw new CoreApiError(
        0,
        "core_api:write_outcome_unknown",
        localizedCoreApiMessage(0, "core_api:write_outcome_unknown", ""),
        { operationId }
      );
    }

    if (response.ok && (malformedPayload || payloadData.malformed)) {
      throw new CoreApiError(
        response.status,
        "core_api:invalid_response",
        localizedCoreApiMessage(response.status, "core_api:invalid_response", "")
      );
    }

    if (!response.ok || payloadOk === false) {
      const code = typeof payloadError === "string" && payloadError
        ? payloadError
        : `core_api:http_${response.status}`;
      const registrationMessage = response.status === 409 && url.pathname === "/api/core/auth/ensure-client"
        ? clientRegistrationConflictMessage(code, payload)
        : undefined;
      console.warn("[core-api-error]", {
        requestId,
        method,
        path: url.pathname,
        status: response.status,
        code,
      });
      throw new CoreApiError(
        response.status,
        code,
        registrationMessage ?? localizedCoreApiMessage(response.status, code, ""),
        readOwnDataProperty(payload, "details").value
      );
    }

    const result = payloadData.found
      ? payloadData.value
      : payload;

    if (typeof window !== "undefined") {
      for (const operation of pendingResponseReconciliations(payload, response.status, operationId)) {
        window.dispatchEvent(new CustomEvent("malikat:financial-reconciliation-pending",{detail:operation}));
      }

      for (const operation of confirmedResponseReconciliations(payload, response.status, operationId)) {
        window.dispatchEvent(new CustomEvent("malikat:financial-reconciliation-completed",{detail:operation}));
      }
    }

    return result as T;
  } catch (error) {
    if (getAuthSessionGeneration() !== expectedGeneration || auth.currentUser !== expectedUser) {
      if (sent && isMutatingCoreMethod(options.method ?? "GET")) {
        throw new CoreApiError(0, "core_api:write_outcome_unknown",
          localizedCoreApiMessage(0, "core_api:write_outcome_unknown", ""), { operationId });
      }
      assertCoreRequestSession(expectedUser, expectedGeneration);
    }
    if (error instanceof CoreApiError) {
      throw error;
    }

    const method = options.method ?? "GET";
    const mutating = isMutatingCoreMethod(method);

    if (error instanceof DOMException && error.name === "AbortError") {
      if (
        mutating &&
        !sent &&
        path === "/api/core/hr/payroll-historical-settings"
      ) {
        throw new CoreApiError(
          0,
          "core_api:write_not_sent",
          localizedCoreApiMessage(408, "core_api:timeout", "")
        );
      }

      if (mutating) {
        emitUnknownWriteOutcome(path, method, operationId, options);
        throw new CoreApiError(
          0,
          "core_api:write_outcome_unknown",
          localizedCoreApiMessage(0, "core_api:write_outcome_unknown", ""),
          { operationId }
        );
      }

      throw new CoreApiError(
        408,
        "core_api:timeout",
        localizedCoreApiMessage(408, "core_api:timeout", "")
      );
    }

    if (isTransportFailure(error)) {
      if (
        mutating &&
        !sent &&
        path === "/api/core/hr/payroll-historical-settings"
      ) {
        throw new CoreApiError(
          0,
          "core_api:write_not_sent",
          localizedCoreApiMessage(0, "core_api:network_unavailable", "")
        );
      }

      if (mutating) {
        emitUnknownWriteOutcome(path, method, operationId, options);
        throw new CoreApiError(
          0,
          "core_api:write_outcome_unknown",
          localizedCoreApiMessage(0, "core_api:write_outcome_unknown", ""),
          { operationId }
        );
      }

      throw new CoreApiError(
        0,
        "core_api:network_unavailable",
        localizedCoreApiMessage(0, "core_api:network_unavailable", "")
      );
    }

    throw error;
  } finally {
    globalThis.clearTimeout(timeout);
  }
}

async function executeCoreRequest<T>(
  path: string,
  options: CoreApiRequestOptions,
  operationId: string
): Promise<T> {
  const expectedUser = auth.currentUser;
  const expectedGeneration = getAuthSessionGeneration();
  try {
    return await requestOnce<T>(
      path,
      options,
      false,
      operationId,
      expectedUser,
      expectedGeneration
    );
  } catch (error) {
    if (
      error instanceof CoreApiError &&
      error.status === 401 &&
      error.code !== "core_auth:session_changed" &&
      expectedUser &&
      auth.currentUser === expectedUser
    ) {
      return requestOnce<T>(
        path,
        options,
        true,
        operationId,
        expectedUser,
        expectedGeneration
      );
    }
    throw error;
  }
}

export async function coreApiRequest<T>(
  path: string,
  options: CoreApiRequestOptions = {}
): Promise<T> {
  const logicalMethod = options.method ?? "GET";
  const requestPath = new URL(path, "https://core.invalid").pathname;
  const employeeRequestCreate =
    logicalMethod === "POST" &&
    (requestPath === "/api/core/hr/employee-requests/mine" ||
      requestPath === "/api/core/hr/employee-requests");
  const operationId =
    logicalMethod === "GET"
      ? ""
      : employeeRequestCreate
        ? employeeRequestOperationId(options)
        : options.operationId || createCoreOperationId();

  if (logicalMethod !== "GET") {
    return executeCoreRequest<T>(path, options, operationId);
  }

  return executeCoreRequest<T>(path, options, operationId);
}
