import { AppError } from "./errors.js";
import { normalizeOperationId, atomicIdempotencyCompletionStatements } from "./idempotency.js";

function requiredText(value) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError("payroll_settlement_identity:invalid_field");
  return value.trim();
}

function nullableText(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new TypeError("payroll_settlement_identity:invalid_field");
  return value.trim() || null;
}

export async function payrollSettlementFingerprint(input) {
  const kind = input.kind;
  const salonId = requiredText(input.salonId);
  const actorUid = requiredText(input.actorUid);
  const operationId = requiredText(input.operationId);
  if (normalizeOperationId(operationId) !== operationId) throw new TypeError("payroll_settlement_identity:invalid_operation_id");
  const prefix = ["payroll-settlement-v1", salonId, operationId, actorUid, kind];
  let fields;
  if (kind === "record") {
    if (!Number.isSafeInteger(input.amountHalalas) || input.amountHalalas <= 0) throw new TypeError("payroll_settlement_identity:invalid_amount");
    if (!["addition", "deduction"].includes(input.direction)) throw new TypeError("payroll_settlement_identity:invalid_direction");
    if (!["cash", "bank_transfer", "other"].includes(input.settlementMethod)) throw new TypeError("payroll_settlement_identity:invalid_method");
    const date = requiredText(input.settlementDate);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date) throw new TypeError("payroll_settlement_identity:invalid_date");
    fields = [...prefix, requiredText(input.sourcePayrollEntryId), input.direction, input.amountHalalas, input.settlementMethod, date, requiredText(input.reason), nullableText(input.reference), nullableText(input.note)];
  } else if (kind === "void") {
    fields = [...prefix, requiredText(input.settlementId), requiredText(input.reason)];
  } else {
    throw new TypeError("payroll_settlement_identity:invalid_kind");
  }
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(fields)));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

export async function readPayrollSettlementOperation(db, salonId, operationId) {
  return db.prepare("SELECT * FROM payroll_historical_settlement_operations WHERE salon_id = ? AND operation_id = ? LIMIT 1").bind(requiredText(salonId), requiredText(operationId)).first();
}

export function matchesPayrollSettlementOperation(row, expected) {
  return Boolean(row && row.salon_id === expected.salonId && row.operation_id === expected.operationId && row.operation_kind === expected.kind && row.actor_uid === expected.actorUid && row.settlement_id === expected.settlementId && row.request_fingerprint === expected.fingerprint);
}

export function buildPayrollSettlementOperationStatement(input) {
  const operationId = requiredText(input.operationId);
  if (normalizeOperationId(operationId) !== operationId) throw new TypeError("payroll_settlement_identity:invalid_operation_id");
  if (!["record","void"].includes(input.kind)) throw new TypeError("payroll_settlement_identity:invalid_kind");
  if (typeof input.fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(input.fingerprint)) throw new TypeError("payroll_settlement_identity:invalid_fingerprint");
  return {
    sql: "INSERT INTO payroll_historical_settlement_operations (salon_id,operation_id,operation_kind,settlement_id,actor_uid,request_fingerprint,created_at) VALUES (?,?,?,?,?,?,?)",
    params: [requiredText(input.salonId), operationId, input.kind, requiredText(input.settlementId), requiredText(input.actorUid), input.fingerprint, requiredText(input.createdAt)],
  };
}

export function payrollSettlementCompletionStatements(execution, identity) {
  if (!execution) return [];
  if (!identity || execution.salonId !== identity.salonId ||
      execution.operationId !== identity.operationId ||
      execution.actorUid !== identity.actorUid) {
    throw new TypeError("payroll_settlement_identity:execution_mismatch");
  }
  if (!["record","void"].includes(identity.kind) ||
      typeof identity.fingerprint !== "string" ||
      !/^[0-9a-f]{64}$/.test(identity.fingerprint) ||
      typeof execution.fingerprint !== "string" ||
      !/^[0-9a-f]{64}$/.test(execution.fingerprint)) {
    throw new TypeError("payroll_settlement_identity:invalid_commit_identity");
  }
  const receipt = {
    version: "payroll-settlement-receipt-v1",
    salonId: requiredText(identity.salonId),
    operationId: requiredText(identity.operationId),
    settlementId: requiredText(identity.settlementId),
    actorUid: requiredText(identity.actorUid),
    kind: identity.kind,
    fingerprint: identity.fingerprint,
  };
  return atomicIdempotencyCompletionStatements({
    ...execution,
    status: 200,
    responseBody: JSON.stringify({ok:true,receipt}),
  });
}

export async function verifyPayrollSettlementReceipt(db, execution, gate, kind, expectedSettlementId = null) {
  const invalid = () => { throw new AppError(409, "core_api:reconciliation_required"); };
  if (!execution || !["record","void"].includes(kind) || gate?.action !== "replay" || gate.status !== 200) invalid();
  if (!execution.salonId || !execution.operationId || !execution.actorUid) invalid();
  let payload;
  try { payload = JSON.parse(gate.responseBody); } catch { invalid(); }
  const receipt = payload?.receipt;
  if (payload?.ok !== true || !receipt || typeof receipt !== "object" || Array.isArray(receipt)) invalid();
  if (receipt.version !== "payroll-settlement-receipt-v1" ||
      receipt.salonId !== execution.salonId ||
      receipt.operationId !== execution.operationId ||
      receipt.actorUid !== execution.actorUid ||
      receipt.kind !== kind ||
      typeof receipt.settlementId !== "string" || !receipt.settlementId.trim() ||
      typeof receipt.fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(receipt.fingerprint)) invalid();
  if (kind === "void" && (!expectedSettlementId || receipt.settlementId !== expectedSettlementId)) invalid();
  const proof = await readPayrollSettlementOperation(db, execution.salonId, execution.operationId);
  if (!matchesPayrollSettlementOperation(proof, receipt)) invalid();
  return Object.freeze({
    version: receipt.version,
    salonId: receipt.salonId,
    operationId: receipt.operationId,
    settlementId: receipt.settlementId,
    actorUid: receipt.actorUid,
    kind: receipt.kind,
    fingerprint: receipt.fingerprint,
  });
}

export async function readVerifiedPayrollSettlement(db, execution, gate, kind, expectedSettlementId = null) {
  const receipt = await verifyPayrollSettlementReceipt(db, execution, gate, kind, expectedSettlementId);
  const invalid = () => { throw new AppError(409, "core_api:reconciliation_required"); };
  const settlement = await db.prepare("SELECT * FROM payroll_historical_settlements WHERE salon_id = ? AND id = ?").bind(receipt.salonId, receipt.settlementId).first();
  if (!settlement || settlement.id !== receipt.settlementId || settlement.salon_id !== receipt.salonId) invalid();
  const identity = {
    kind,
    salonId: receipt.salonId,
    operationId: receipt.operationId,
    settlementId: receipt.settlementId,
    actorUid: receipt.actorUid,
  };
  if (kind === "record") {
    if (settlement.status !== "recorded" || settlement.operation_id !== receipt.operationId || settlement.recorded_by_uid !== receipt.actorUid) invalid();
    Object.assign(identity, {
      sourcePayrollEntryId: settlement.source_payroll_entry_id,
      direction: settlement.direction,
      amountHalalas: settlement.amount_halalas,
      settlementMethod: settlement.settlement_method,
      settlementDate: settlement.settlement_date,
      reason: settlement.reason,
      reference: settlement.reference,
      note: settlement.note,
    });
  } else {
    if (settlement.status !== "void" || settlement.voided_by_uid !== receipt.actorUid || !settlement.voided_at || !settlement.void_reason) invalid();
    identity.reason = settlement.void_reason;
  }
  let fingerprint;
  try { fingerprint = await payrollSettlementFingerprint(identity); } catch { invalid(); }
  if (fingerprint !== receipt.fingerprint) invalid();
  return { settlement, replayed: true };
}
