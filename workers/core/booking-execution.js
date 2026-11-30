import {
  atomicIdempotencyCompletionStatements,
  normalizeOperationId,
} from './idempotency.js';
import { dbFirst } from './d1.js';
import { AppError } from './errors.js';

export const BOOKING_RECEIPT_VERSION = 'booking-lifecycle-v1';

export function bookingExecutionStatements(execution, salonId, booking, action, revision, outcome) {
  if (!execution) return [];

  const { scope, operationId, fingerprint, requestId, executionToken } = execution;
  if (
    scope.salonId !== salonId ||
    scope.bookingId !== booking.id ||
    scope.action !== action ||
    !scope.actorUid ||
    !scope.userId ||
    !/^[a-f0-9]{64}$/.test(fingerprint)
  ) {
    throw new AppError(409, 'core_booking:invalid_execution_identity');
  }

  const receipt = {
    version: BOOKING_RECEIPT_VERSION,
    operationId,
    bookingId: booking.id,
    action,
    revision,
    outcome,
  };
  const responseBody = JSON.stringify(receipt);

  return [
    {
      sql: `INSERT INTO booking_lifecycle_receipts
        (salon_id, operation_id, booking_id, action, lifecycle_revision, outcome,
         actor_uid, user_id, request_fingerprint, execution_token)
        SELECT salon_id, ?, id, ?, lifecycle_revision, ?, ?, ?, ?, ?
        FROM bookings WHERE salon_id = ? AND id = ? AND lifecycle_revision = ?
          AND (deleted_at IS NOT NULL) = ?`,
      params: [
        operationId, action, outcome, scope.actorUid, scope.userId, fingerprint, executionToken,
        salonId, booking.id, revision, Number(action === 'delete'),
      ],
    },
    {
      sql: `INSERT INTO booking_lifecycle_cas_guard (id)
            SELECT NULL WHERE changes() <> 1`,
    },
    ...atomicIdempotencyCompletionStatements({
      salonId, operationId, fingerprint, requestId, executionToken, status: 200, responseBody,
    }),
  ];
}

// Capture the pre-mutation head inside the batch. Item mutations can enqueue
// before the parent revision changes, and notes-only patches never enqueue.
export async function bookingReconciliationStartStatements(db, execution, changed) {
  if (!execution || !changed || db.__fakeD1) return [];
  const installed = await dbFirst(db,
    "SELECT 1 AS installed FROM sqlite_master WHERE type = 'table' AND name = 'booking_reconciliation_generations'");
  if (!installed) return [];
  const { operationId, scope: { salonId, bookingId } } = execution;
  return [{
    sql: `INSERT INTO booking_lifecycle_reconciliation (salon_id, operation_id, booking_id, generation_before)
      VALUES (?, ?, ?, COALESCE((
        SELECT generation FROM booking_reconciliation_generation_heads WHERE salon_id = ? AND booking_id = ?
      ), 0))`,
    params: [salonId, operationId, bookingId, salonId, bookingId],
  }];
}

export async function readBookingExecutionReceipt(db, execution, gate) {
  const { scope, operationId, fingerprint } = execution;
  const row = await dbFirst(db, `
    SELECT r.*, b.lifecycle_revision AS current_revision, b.deleted_at, i.execution_token AS owner_token,
           i.state, i.request_fingerprint AS ledger_fingerprint,
           i.response_status, i.response_body, i.completed_at
    FROM booking_lifecycle_receipts r
    JOIN core_idempotency_operations i
      ON i.salon_id = r.salon_id AND i.operation_id = r.operation_id
    JOIN bookings b
      ON b.salon_id = r.salon_id AND b.id = r.booking_id
    WHERE r.salon_id = ? AND r.operation_id = ?
  `, [scope.salonId, operationId]);

  const receipt = row && {
    version: BOOKING_RECEIPT_VERSION,
    operationId: row.operation_id,
    bookingId: row.booking_id,
    action: row.action,
    revision: row.lifecycle_revision,
    outcome: row.outcome,
  };
  if (
    !row ||
    !normalizeOperationId(operationId) ||
    row.booking_id !== scope.bookingId ||
    row.action !== scope.action ||
    row.actor_uid !== scope.actorUid ||
    row.user_id !== scope.userId ||
    row.request_fingerprint !== fingerprint ||
    row.ledger_fingerprint !== fingerprint ||
    !row.execution_token ||
    row.execution_token !== row.owner_token ||
    row.state !== 'completed' ||
    !row.completed_at ||
    row.response_status !== 200 ||
    !Number.isSafeInteger(receipt.revision) ||
    receipt.revision < 0 ||
    !Number.isSafeInteger(row.current_revision) ||
    row.current_revision < receipt.revision ||
    (row.current_revision === receipt.revision && Boolean(row.deleted_at) !== (receipt.action === "delete")) ||
    !['applied', 'no_op'].includes(receipt.outcome) ||
    row.response_body !== JSON.stringify(receipt) ||
    (gate && (gate.status !== 200 || gate.responseBody !== row.response_body))
  ) {
    throw new AppError(409, 'core_booking:execution_evidence_unverified');
  }
  return receipt;
}
