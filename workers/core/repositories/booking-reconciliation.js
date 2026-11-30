import { changes, dbAll, dbBatch, dbFirst, dbRun } from '../d1.js';

const MAX_ATTEMPTS = 8;
const LEASE_SECONDS = 120;
const EFFECTS = ['employee_targets', 'cashback'];

function readJob(db, salonId, bookingId) {
  return dbFirst(db, 'SELECT * FROM booking_reconciliation_jobs WHERE salon_id = ? AND booking_id = ?', [
    salonId, bookingId,
  ]);
}

function activeClaim(job) {
  return [job.salon_id, job.booking_id, job.generation, job.lease_token];
}

const claimWhere = "salon_id = ? AND booking_id = ? AND generation = ? AND lease_token = ? AND state = 'pending'";

function projectionFence(job) {
  return {
    sql: `INSERT INTO booking_lifecycle_cas_guard (id)
      SELECT NULL WHERE NOT EXISTS (
        SELECT 1 FROM booking_reconciliation_jobs WHERE ${claimWhere}
      )`,
    params: activeClaim(job),
  };
}

async function claimJob(db, job) {
  const now = Math.floor(Date.now() / 1000);
  if (job.state !== 'pending' || job.next_attempt_at > now || job.lease_until > now) return null;

  const token = crypto.randomUUID();
  const params = [job.salon_id, job.booking_id, job.generation, job.attempts];
  const exhausted = job.attempts >= MAX_ATTEMPTS;
  const [claimed] = await dbBatch(db, [
    {
      sql: `UPDATE booking_reconciliation_jobs
        SET state = ?, attempts = attempts + ?, lease_token = ?, lease_until = ?, last_error = ?
        WHERE salon_id = ? AND booking_id = ? AND generation = ? AND attempts = ?
          AND state = 'pending' AND next_attempt_at <= ?
          AND (lease_until IS NULL OR lease_until <= ?)`,
      params: [
        exhausted ? 'needs_attention' : 'pending', Number(!exhausted), exhausted ? null : token,
        exhausted ? null : now + LEASE_SECONDS, exhausted ? 'attempt_interrupted' : null,
        ...params, now, now,
      ],
    },
    {
      sql: `UPDATE booking_reconciliation_attempts
        SET outcome = 'interrupted', finished_at = ?
        WHERE salon_id = ? AND booking_id = ? AND generation = ? AND attempt = ?
          AND outcome = 'claimed' AND changes() = 1`,
      params: [now, ...params],
    },
    {
      sql: `INSERT INTO booking_reconciliation_attempts
        (salon_id, booking_id, generation, attempt, source_kind, source_id, started_at, outcome)
        SELECT salon_id, booking_id, generation, attempts, source_kind, source_id, ?, 'claimed'
        FROM booking_reconciliation_jobs WHERE ${claimWhere}`,
      params: [now, job.salon_id, job.booking_id, job.generation, token],
    },
  ]);
  return changes(claimed) === 1 && !exhausted
    ? { ...job, attempts: job.attempts + 1, lease_token: token }
    : null;
}

async function finishJob(db, job, failedEffect) {
  const now = Math.floor(Date.now() / 1000);
  const state = !failedEffect ? 'completed' : job.attempts < MAX_ATTEMPTS ? 'pending' : 'needs_attention';
  const retryAt = state === 'pending' ? now + Math.min(3600, 30 * 2 ** (job.attempts - 1)) : 0;
  await dbBatch(db, [
    {
      sql: `UPDATE booking_reconciliation_jobs
        SET state = ?, next_attempt_at = ?, lease_token = NULL, lease_until = NULL, last_error = ?
        WHERE ${claimWhere}`,
      params: [state, retryAt, failedEffect, ...activeClaim(job)],
    },
    {
      sql: `UPDATE booking_reconciliation_attempts
        SET outcome = ?, finished_at = ?
        WHERE salon_id = ? AND booking_id = ? AND generation = ? AND attempt = ?
          AND outcome = 'claimed' AND changes() = 1`,
      params: [state === 'pending' ? 'retry' : state, now, job.salon_id, job.booking_id, job.generation, job.attempts],
    },
  ]);
}

export async function reconcileQueuedBooking(db, salonId, bookingId, actorUid = '') {
  if (!bookingId) return [];
  let row;
  try {
    row = await readJob(db, salonId, bookingId);
  } catch (error) {
    // Historical local fixtures and repository callers may lack the outbox schema.
    if (/no such table: booking_reconciliation_jobs|unhandled fake D1 first/i.test(String(error?.message))) return null;
    throw error;
  }
  if (!row) return null;
  if (row.state === 'completed') return [];

  const job = await claimJob(db, row);
  if (!job) {
    const current = await readJob(db, salonId, bookingId);
    return current?.state === 'completed' ? [] : EFFECTS;
  }

  const guard = projectionFence(job);
  let failedEffect = 'employee_targets';
  try {
    // Soft deletion hides a booking while preserving its posted financial and target history.
    if (job.source_kind !== 'booking_soft_delete') {
      const { refreshEmployeeTargetLedgerForBooking } = await import('./employee-targets.js');
      await refreshEmployeeTargetLedgerForBooking(db, salonId, bookingId, guard);
    }
    // Cancellation refreshes targets. Cashback follows completion and financial settlement.
    if (!['booking_soft_delete', 'booking_cancellation'].includes(job.source_kind)) {
      failedEffect = 'cashback';
      const { reconcileCashbackForBooking } = await import('./cashback.js');
      await reconcileCashbackForBooking(db, salonId, bookingId, actorUid, guard);
    }
    failedEffect = null;
  } catch {
    // The attempt record and stable effect name are sufficient for operational triage.
  }

  await finishJob(db, job, failedEffect);
  const current = await readJob(db, salonId, bookingId);
  return current?.state === 'completed' ? [] : EFFECTS;
}

export async function bookingReconciliationNotice(db, salonId, bookingId) {
  const job = await readJob(db, salonId, bookingId);
  if (!job || job.state === 'completed') return null;
  return {
    status: job.state,
    generation: job.generation,
    attempts: job.attempts,
    effect: job.last_error,
  };
}

export async function bookingReconciliationCompletionEvidence(
  db,
  salonId,
  bookingId,
  revision
) {
  if (
    typeof salonId !== 'string' ||
    !salonId.trim() ||
    typeof bookingId !== 'string' ||
    !bookingId.trim() ||
    !Number.isSafeInteger(revision) ||
    revision < 0
  ) {
    return null;
  }

  const evidence = await dbFirst(db, `
    SELECT
      j.state,
      j.generation,
      j.attempts,
      j.last_error,
      j.lease_token,
      j.lease_until,
      a.outcome,
      a.finished_at,
      b.lifecycle_revision
    FROM booking_reconciliation_jobs j
    JOIN bookings b
      ON b.salon_id = j.salon_id
      AND b.id = j.booking_id
    JOIN booking_reconciliation_attempts a
      ON a.salon_id = j.salon_id
      AND a.booking_id = j.booking_id
      AND a.generation = j.generation
      AND a.attempt = j.attempts
      AND a.source_kind = j.source_kind
      AND a.source_id = j.source_id
    WHERE j.salon_id = ?
      AND j.booking_id = ?
      AND b.lifecycle_revision = ?
  `, [salonId, bookingId, revision]);

  if (
    !evidence ||
    evidence.state !== 'completed' ||
    evidence.outcome !== 'completed' ||
    evidence.lifecycle_revision !== revision ||
    !Number.isSafeInteger(evidence.generation) ||
    evidence.generation < 1 ||
    !Number.isSafeInteger(evidence.attempts) ||
    evidence.attempts < 1 ||
    evidence.attempts > MAX_ATTEMPTS ||
    !Number.isSafeInteger(evidence.finished_at) ||
    evidence.finished_at <= 0 ||
    evidence.last_error !== null ||
    evidence.lease_token !== null ||
    evidence.lease_until !== null
  ) {
    return null;
  }

  return {
    status: 'completed',
    generation: evidence.generation,
    attempts: evidence.attempts,
    effect: null,
  };
}

/**
 * Read the current projection state in one SQL snapshot.
 * This function never executes or retries financial mutations.
 */
export async function readFinancialReconciliationStatus(
  db,
  salonId,
  bookingId
) {
  if (
    typeof salonId !== 'string' ||
    !salonId.trim() ||
    typeof bookingId !== 'string' ||
    !bookingId.trim()
  ) {
    return {
      status: 'needs_attention',
      effect: 'durable_reconciliation_scope_invalid',
    };
  }

  let evidence;

  try {
    evidence = await dbFirst(db, `
      SELECT
        j.state,
        j.generation,
        j.attempts,
        j.last_error,
        j.lease_token,
        j.lease_until,
        j.source_kind,
        j.source_id,
        a.outcome,
        a.finished_at,
        b.lifecycle_revision
      FROM booking_reconciliation_jobs j
      JOIN bookings b
        ON b.salon_id = j.salon_id
        AND b.id = j.booking_id
      LEFT JOIN booking_reconciliation_attempts a
        ON a.salon_id = j.salon_id
        AND a.booking_id = j.booking_id
        AND a.generation = j.generation
        AND a.attempt = j.attempts
        AND a.source_kind = j.source_kind
        AND a.source_id = j.source_id
      WHERE j.salon_id = ?
        AND j.booking_id = ?
    `, [salonId, bookingId]);
  } catch {
    return {
      status: 'needs_attention',
      effect: 'durable_reconciliation_read_failed',
    };
  }

  if (!evidence) {
    return {
      status: 'needs_attention',
      effect: 'durable_reconciliation_evidence_missing',
    };
  }

  const invalid = {
    status: 'needs_attention',
    effect: 'durable_reconciliation_evidence_invalid',
  };

  if (
    !Number.isSafeInteger(evidence.generation) ||
    evidence.generation < 1 ||
    !Number.isSafeInteger(evidence.attempts) ||
    evidence.attempts < 0 ||
    evidence.attempts > MAX_ATTEMPTS ||
    !Number.isSafeInteger(evidence.lifecycle_revision) ||
    evidence.lifecycle_revision < 0
  ) {
    return invalid;
  }

  const metadata = {
    generation: evidence.generation,
    attempts: evidence.attempts,
  };

  if (
    evidence.state === 'pending' ||
    evidence.state === 'needs_attention'
  ) {
    return {
      status: evidence.state,
      ...metadata,
      effect: evidence.last_error,
    };
  }

  if (
    evidence.state !== 'completed' ||
    evidence.outcome !== 'completed' ||
    evidence.attempts < 1 ||
    !Number.isSafeInteger(evidence.finished_at) ||
    evidence.finished_at <= 0 ||
    evidence.last_error !== null ||
    evidence.lease_token !== null ||
    evidence.lease_until !== null
  ) {
    return invalid;
  }

  return {
    status: 'completed',
    ...metadata,
    effect: null,
  };
}

export async function reconcileQueuedBookingAfterCommit(db, salonId, bookingId, actorUid) {
  try {
    return await reconcileQueuedBooking(db, salonId, bookingId, actorUid);
  } catch {
    console.error("booking_reconciliation_deferred");
    return EFFECTS;
  }
}

/**
 * A missing durable job is not evidence of completed reconciliation.
 * Never execute unfenced financial projections as a compatibility fallback.
 */
export async function reconcileRequiredBookingEffects(
  db,
  salonId,
  bookingId,
  actorUid = ''
) {
  if (!bookingId) {
    return [];
  }

  const result = await reconcileQueuedBookingAfterCommit(
    db,
    salonId,
    bookingId,
    actorUid
  );

  if (result === null) {
    return ['durable_reconciliation_evidence_missing'];
  }

  if (
    !Array.isArray(result) ||
    result.some(effect =>
      typeof effect !== 'string' || !effect.trim()
    )
  ) {
    return ['durable_reconciliation_evidence_invalid'];
  }

  return result;
}

export async function recoverBookingReconciliation(db, salonId, limit = 20) {
  const now = Math.floor(Date.now() / 1000);
  const due = await dbAll(db, `SELECT booking_id FROM booking_reconciliation_jobs
    WHERE salon_id = ? AND state = 'pending' AND next_attempt_at <= ?
      AND (lease_until IS NULL OR lease_until <= ?)
    ORDER BY next_attempt_at, booking_id LIMIT ?`, [salonId, now, now, limit]);
  for (const { booking_id: bookingId } of due) {
    await reconcileQueuedBookingAfterCommit(db, salonId, bookingId);
  }
}
