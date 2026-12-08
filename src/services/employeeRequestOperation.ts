import type { EmployeeRequestType } from "./employeeRequests";

export type EmployeeRequestOperationIdentity = {
  tenantId: string;
  actorUid: string;
  employeeId: string;
};

export type EmployeeRequestOperation = {
  scope: string;
  fingerprint: string;
  key: string;
};

function stableJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableJson).join(",")}]`;
  }

  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record)
      .sort()
      .filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`);
    return `{${entries.join(",")}}`;
  }

  return JSON.stringify(value) ?? "null";
}

function fingerprintJson(value: unknown) {
  const serialized = stableJson(value);
  let first = 2166136261;
  let second = 0x9e3779b9;
  for (let index = 0; index < serialized.length; index += 1) {
    const code = serialized.charCodeAt(index);
    first = Math.imul(first ^ code, 16777619);
    second = Math.imul(second ^ code, 2246822519);
  }
  return `${serialized.length}:${(first >>> 0).toString(36)}:${(second >>> 0).toString(36)}`;
}

function newOperationKey(requestType: EmployeeRequestType) {
  const operationId = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `employee-request:${requestType}:${operationId}`;
}

export function resolveEmployeeRequestOperation(
  previous: EmployeeRequestOperation | readonly EmployeeRequestOperation[] | null,
  identity: EmployeeRequestOperationIdentity,
  requestType: EmployeeRequestType,
  payload: Record<string, unknown>
): EmployeeRequestOperation {
  const tenantId = identity.tenantId.trim();
  const actorUid = identity.actorUid.trim();
  const employeeId = identity.employeeId.trim();
  if (!tenantId || !actorUid || !employeeId) {
    throw new Error("Employee request operation identity is incomplete.");
  }

  const scope = stableJson([tenantId, actorUid, employeeId]);
  const fingerprint = fingerprintJson([requestType, payload]);
  const previousOperations = Array.isArray(previous)
    ? previous
    : previous
      ? [previous]
      : [];
  const existing = previousOperations.find(
    (operation) => operation.scope === scope && operation.fingerprint === fingerprint
  );
  if (existing) {
    return existing;
  }

  return {
    scope,
    fingerprint,
    key: newOperationKey(requestType),
  };
}

export function buildEmployeeRequestSubmission<T extends Record<string, unknown>>(
  input: T,
  idempotencyKey: string
): { operationId: string; body: T & { idempotencyKey: string } } {
  const key = idempotencyKey.trim();
  if (!key || key.length > 128 || !/^[A-Za-z0-9._:-]+$/.test(key)) {
    throw new Error("Employee request idempotency key is invalid.");
  }

  return {
    operationId: key,
    body: { ...input, idempotencyKey: key },
  };
}

export function resolveEmployeeRequestClientOperationId(
  requestedOperationId: string | undefined,
  body: Record<string, unknown> | undefined,
  createOperationId: () => string
) {
  const bodyKeys: Array<string | null> = [];
  for (const property of ["idempotencyKey", "idempotency_key"]) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = body && Object.getOwnPropertyDescriptor(body, property);
    } catch {
      bodyKeys.push(null);
      continue;
    }
    if (!descriptor) continue;
    if (!Object.prototype.hasOwnProperty.call(descriptor, "value")) {
      bodyKeys.push(null);
      continue;
    }
    const value = descriptor.value;
    if (typeof value !== "string" || !value.trim()) {
      bodyKeys.push(null);
      continue;
    }
    bodyKeys.push(value.trim());
  }

  if (bodyKeys.includes(null) || new Set(bodyKeys).size > 1) {
    throw new Error("Employee request idempotency keys conflict.");
  }

  const bodyKey = bodyKeys[0] || "";
  const requestedKey = requestedOperationId?.trim() || "";
  if (bodyKey && requestedKey && bodyKey !== requestedKey) {
    throw new Error("Employee request idempotency keys conflict.");
  }

  return bodyKey || requestedKey || createOperationId();
}
