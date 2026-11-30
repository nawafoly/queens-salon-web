import { auth, getAuthSessionGeneration } from "./firebase";
import { pendingResponseReconciliations, confirmedResponseReconciliations } from "../helpers/hr/reconciliationStatus.js";
import { requireCoreWorkerUrl } from "../config/dataSourceFlags";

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

const CORE_API_CODE_MESSAGES: Record<string, string> = {
  "core_api:idempotency_key_reused": "تعذر إعادة تنفيذ العملية لأن معرّفها استُخدم لطلب مختلف. حدّث البيانات وحاول من جديد.",
  "core_api:idempotency_in_progress": "العملية نفسها ما زالت قيد التنفيذ. انتظر لحظة ثم حدّث البيانات قبل إعادة المحاولة.",
  "core_api:invalid_idempotency_key": "معرّف العملية غير صالح. أعد المحاولة.",
  "core_auth:tenant_mismatch": "الطلب يحاول الوصول إلى مساحة مؤسسة مختلفة. تم رفض العملية.",
  "core_auth:tenant_context_required": "الطلب يحاول الوصول إلى مساحة مؤسسة مختلفة. تم رفض العملية.",
  "core_hr:employee_changed": "تغيرت بيانات الموظفة من جهاز أو جلسة أخرى. تم إيقاف الحفظ لمنع الكتابة فوق التعديل الأحدث. أعد تحميل البيانات ثم راجع تعديلك.",
  "core_hr:employee_write_precondition_required": "تعذر الحفظ لأن نسخة الموظفة التي تعدلها غير مؤكدة. أعد فتح ملف الموظفة قبل الحفظ.",
  "core_api:offline": "غير متصل بالإنترنت. تم إيقاف الحفظ حتى عودة الاتصال.",
  "core_api:network_unavailable": "تعذر الاتصال بالخدمة الأساسية. تحقق من الشبكة وحاول مرة أخرى.",
  "core_api:write_outcome_unknown": "انقطع الاتصال أثناء الحفظ. نتيجة آخر عملية غير مؤكدة؛ لا تعد الحفظ قبل إعادة مزامنة البيانات.",
  "core_payroll:deduction_reason_required": "اكتب سبب الخصم أو قرار التأجيل قبل المتابعة.",
  "core_payroll:deduction_amount_required": "اكتب مبلغًا أكبر من صفر.",
  "core_payroll:employer_loan_deduction_cap_exceeded": "تعذر اعتماد المسيرة لأن قسط أو استقطاع سلفة جهة العمل يتجاوز الحد النظامي البالغ 10% من أجر الاستحقاق لهذه المسيرة. راجع أقساط السلفة أو أجّل القسط ثم أعد الاعتماد.",
  "core_employee_request:salary_advance_installment_cap_exceeded": "جدول أقساط السلفة يتجاوز حد الاستقطاع النظامي 10%. زِد عدد الأقساط أو خفّض المبلغ المعتمد.",
  "core_payroll:aggregate_deduction_cap_exceeded": "تعذر اعتماد المسيرة لأن إجمالي الخصومات المحمية يتجاوز الحد النظامي الإجمالي المسموح لهذه المسيرة. راجع تفاصيل الخصومات قبل الاعتماد.",
  "core_payroll:judicial_deduction_cap_exceeded": "تعذر اعتماد المسيرة لأن استقطاعًا قضائيًا يتجاوز الحد المسموح له حسب أمر التنفيذ المسجل. راجع مبلغ الاستقطاع ومرجع الأمر القضائي.",
  "core_payroll:deduction_legal_class_required": "يوجد خصم غير مصنف نظاميًا. حدّد نوع الخصم قبل اعتماد المسيرة.",
  "core_payroll:deduction_evidence_reference_required": "يوجد خصم يحتاج مستندًا أو مرجع إثبات قبل اعتماد المسيرة.",
  "core_payroll:written_consent_reference_required": "يوجد خصم يتطلب مرجع موافقة خطية قبل اعتماد المسيرة.",
  "core_payroll:employee_not_active": "لا يمكن اعتماد المسيرة لأن الموظفة غير نشطة في Core لهذه الفترة.",
  "core_payroll:employee_not_payroll_eligible": "تعذرت عملية الراتب: الراتب الأساسي المسجل للموظفة في Core غير محدد أو لا يتجاوز صفرًا. راجع إعداد الراتب للموظفة المعنية.",
  "core_payroll:attendance_deferral_snapshot_stale": "تغيّر خصم الحضور بعد إنشاء التأجيل السابق. ألغِ التأجيل القديم ثم أعد إنشاءه بالمبلغ الحالي.",
  "core_payroll:obligation_snapshot_stale": "تغيّر جدول الخصومات والالتزامات بعد حساب المسودة. أعد حساب المسيرة.",
  "core_payroll:attendance_deferral_target_must_be_future": "شهر تحصيل خصم الحضور يجب أن يكون بعد شهر الخصم الأصلي.",
  "core_payroll:attendance_deferral_source_payroll_locked": "لا يمكن تأجيل خصم حضور من مسير معتمد أو مدفوع.",
  "core_payroll:attendance_deferral_target_payroll_locked": "شهر التحصيل المختار يحتوي مسيرًا معتمدًا أو مدفوعًا. اختر شهرًا آخر.",
  "core_payroll:attendance_deferral_period_locked": "فترة المصدر أو شهر التحصيل مقفلة ولا تقبل التأجيل.",
  "core_payroll:attendance_deduction_not_present": "لا يوجد خصم حضور حالي قابل للتأجيل لهذه الموظفة.",
  "core_payroll:attendance_deferral_idempotency_conflict": "يوجد تأجيل حضور سابق يتعارض مع الطلب الحالي. حدّث البيانات وراجع سجل الالتزامات.",
  "core_payroll:obligation_target_payroll_locked": "لا يمكن تعديل تحصيل شهر له مسير معتمد أو مدفوع.",
  "core_payroll:attendance_obligation_requires_canonical_path": "خصم الحضور التلقائي يجب إدارته من مسار تأجيل خصم الحضور في الرواتب.",
  "core_employee_request:version_conflict": "تم تحديث الطلب أثناء فتحه. أعد تحميل الطلب ثم نفّذ الإجراء مرة أخرى.",
  "core_employee_request:invalid_transition": "حالة الطلب الحالية لا تسمح بهذا الإجراء. أعد تحميل الطلب وراجع حالته.",
  "core_employee_request:insufficient_leave_balance": "رصيد الإجازة المتاح لا يكفي لتنفيذ هذه الإجازة.",
  "core_employee_request:insufficient_annual_leave_balance": "رصيد الإجازة السنوية لا يكفي لتنفيذ هذه الإجازة.",
  "core_employee_request:annual_leave_three_day_notice": "يجب تقديم طلب الإجازة السنوية قبل بدايتها بثلاثة أيام تقويمية على الأقل.",
  "core_leave:not_found": "لا توجد إجازة معتمدة لهذه الموظفة في هذا اليوم.",
  "core_annual_leave:leave_not_found": "لا توجد إجازة سنوية معتمدة لهذا اليوم.",
  "core_weekly_rest_work:not_weekly_rest_day": "هذا اليوم ليس راحة أسبوعية في الجدول.",
  "core_weekly_rest_work:approved_leave_conflict": "لا يمكن تنفيذ العملية لوجود إجازة معتمدة في نفس اليوم.",
  "core_weekly_rest_work:assignment_not_found": "لا يوجد تكليف عمل على يوم الراحة لإلغائه.",
  "core_client_connect:conversation_restricted": "تم إيقاف الإرسال مؤقتًا حتى تنتهي مراجعة الإدارة.",
  "core_client_connect:conversation_closed": "هذه المحادثة مغلقة.",
  "core_client_connect:disabled_for_client": "خدمة محادثات ملكات غير مفعلة لهذا الحساب.",
  "core_client_connect:conversation_forbidden": "لا تملك صلاحية الوصول إلى هذه المحادثة.",
  "core_cashback:insufficient_balance": "رصيد الكاش باك المتاح لا يكفي لهذه العملية.",
  "core_cashback:disabled": "الكاش باك غير مفعل حاليًا.",
  "core_client:phone_conflict": "رقم الجوال مرتبط بعميلة أخرى. استخدمي الملف الموجود أو رقمًا مختلفًا.",
  "core_client:invalid_phone": "رقم الجوال غير صحيح. أدخلي رقم جوال سعودي صحيح.",
  "core_client:identity_conflict": "بيانات العميلة تتعارض مع ملف موجود. راجعي الملف قبل المتابعة.",
  "core_leave:insufficient_balance": "رصيد الإجازة المتاح لا يكفي لتنفيذ هذه الإجازة.",
  "core_employee_request:leave_overlap": "توجد إجازة معتمدة أخرى تتداخل مع الفترة المحددة.",
  "core_approval_authority:not_configured": "لم يتم تعيين الحساب المخوّل بالاعتماد النهائي للإجازات. راجع إدارة الحسابات.",
  "core_approval_authority:final_approver_required": "هذا الحساب يملك صلاحية المراجعة فقط. الاعتماد النهائي محصور بالمالك المُعيّن.",
  "core_approval_authority:self_approval_forbidden": "لا يمكن اعتماد إجازتك بنفسك، حتى لو كنت المعتمد النهائي.",
  "core_approval_authority:self_assignment_forbidden": "لا يمكن تعيين نفسك معتمدًا نهائيًا.",
  "core_approval_authority:delegation_requires_incumbent": "لا يمكن نقل صلاحية الاعتماد إلا بواسطة صاحبها الحالي.",
  "core_approval_authority:active_owner_required": "اختر حساب مالك نشطًا للاعتماد النهائي.",
  "core_approval_authority:concurrent_change": "تغيرت صلاحية الاعتماد أثناء التعديل. حدّث الصفحة وحاول مرة أخرى.",
  "core_permission:interval_conflict": "يوجد استئذان أو إجازة معتمدة تتداخل مع الوقت المحدد. اختر فترة أخرى أو راجع السجل الحالي.",
  "core_permission:cross_midnight_requires_review": "الاستئذان الذي يمتد بعد منتصف الليل يحتاج معالجة خاصة. اختر فترة ضمن اليوم نفسه.",
  "core_leave:hr_review_resolution_required": "نوع الإجازة يحتاج قرار موارد بشرية إضافيًا قبل الاعتماد.",
  "core_leave:statutory_validation_required": "نوع الإجازة يحتاج تحققًا نظاميًا إضافيًا قبل الاعتماد.",
  "core_leave:entitlement_consumption_runtime_required": "هذه الإجازة تعتمد على رصيد استحقاق زمني ولم يكتمل مسار خصم الاستحقاق.",
};

const CORE_WRITE_OUTCOME_UNKNOWN_EVENT = "queens:core-write-outcome-unknown";


type CoreRequestUser = typeof auth.currentUser;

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

function browserDefinitelyOffline() {
  return typeof navigator !== "undefined" && navigator.onLine === false;
}

function isTransportFailure(error: unknown) {
  return (
    error instanceof TypeError ||
    (error instanceof Error &&
      /network|fetch|connection|load failed|failed to fetch/i.test(error.message))
  );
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

function localizedMessage(status: number, code: string, fallback: string): string {
  const specific = CORE_API_CODE_MESSAGES[code];
  if (specific) return specific;
  if (status === 401) return "انتهت جلسة الدخول. سجّل الدخول مرة أخرى.";
  if (status === 403) return "ليست لديك صلاحية لتنفيذ هذه العملية.";

  // Domain services often return a human-readable reason alongside a stable
  // code. Preserve that reason before falling back to a generic HTTP message.
  const safeFallback = String(fallback || "").trim();
  if (safeFallback && !safeFallback.startsWith("core_") && !/^HTTP\s+\d+/i.test(safeFallback)) {
    return safeFallback;
  }

  if (status === 409) {
    return code.includes("slot")
      ? "الموعد محجوز بالفعل. اختاري وقتًا آخر."
      : "تعذر تنفيذ الإجراء بسبب تعارض في البيانات. راجع حالة العنصر وحدّثه ثم أعد المحاولة.";
  }
  if (status === 400 || status === 422) return "تعذر تنفيذ الإجراء لأن بعض البيانات غير صحيحة أو ناقصة. راجع الحقول المطلوبة.";
  if (status === 408) return "انتهت مهلة الاتصال بالخدمة الأساسية.";
  if (status >= 500) return "الخدمة الأساسية غير متاحة مؤقتًا.";
  return "تعذر تنفيذ الطلب لسبب غير محدد من الخدمة الأساسية.";
}

// CORE_REQUEST_TRACE_V1
function createCoreRequestId(): string {
  return crypto.randomUUID();
}

function createCoreOperationId(): string {
  return crypto.randomUUID();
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
        localizedMessage(0, "core_api:offline", "")
      );
    }

    const currentUser = expectedUser;
    const token = currentUser
      ? await currentUser.getIdToken(forceTokenRefresh)
      : "";

    assertCoreRequestSession(expectedUser, expectedGeneration);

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

    const payload = (await response.json().catch(() => ({}))) as {
      ok?: boolean;
      data?: T;
      error?: string;
      message?: string;
      details?: unknown;
    };

    assertCoreRequestSession(expectedUser, expectedGeneration);

    if (!response.ok || payload.ok === false) {
      const code = String(payload.error || `core_api:http_${response.status}`);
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
        localizedMessage(response.status, code, String(payload.message || "")),
        payload.details
      );
    }

    const result = Object.prototype.hasOwnProperty.call(payload, "data")
      ? payload.data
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
          localizedMessage(0, "core_api:write_outcome_unknown", ""), { operationId });
      }
      assertCoreRequestSession(expectedUser, expectedGeneration);
    }
    if (error instanceof CoreApiError) {
      throw error;
    }

    const method = options.method ?? "GET";
    const mutating = isMutatingCoreMethod(method);

    if (error instanceof DOMException && error.name === "AbortError") {
      if (mutating) {
        emitUnknownWriteOutcome(path, method, operationId, options);
        throw new CoreApiError(
          0,
          "core_api:write_outcome_unknown",
          localizedMessage(0, "core_api:write_outcome_unknown", "")
        );
      }

      throw new CoreApiError(
        408,
        "core_api:timeout",
        localizedMessage(408, "core_api:timeout", "")
      );
    }

    if (isTransportFailure(error)) {
      if (mutating) {
        emitUnknownWriteOutcome(path, method, operationId, options);
        throw new CoreApiError(
          0,
          "core_api:write_outcome_unknown",
          localizedMessage(0, "core_api:write_outcome_unknown", "")
        );
      }

      throw new CoreApiError(
        0,
        "core_api:network_unavailable",
        localizedMessage(0, "core_api:network_unavailable", "")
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
  const operationId =
    logicalMethod === "GET"
      ? ""
      : (
          options.operationId ||
          createCoreOperationId()
        );

  if (logicalMethod !== "GET") {
    return executeCoreRequest<T>(path, options, operationId);
  }

  return executeCoreRequest<T>(path, options, operationId);
}
