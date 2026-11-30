import { dbAll, dbBatch, dbFirst, dbRun } from '../d1.js';

const MAX_ATTEMPTS = 8;
const LEASE_SECONDS = 120;
const EFFECTS = ['employee_targets', 'cashback'];

function readJob(db, salonId, bookingId) {
  return dbFirst(db, `SELECT j.*, g.employee_targets, g.cashback,
    g.generation AS journal_generation, g.source_kind AS journal_kind, g.source_id AS journal_source,
    verified.generation AS verified_generation
    FROM booking_reconciliation_jobs j
    LEFT JOIN booking_reconciliation_generation_heads g USING (salon_id, booking_id)
    LEFT JOIN verified_booking_reconciliation_generations verified
      ON verified.salon_id = j.salon_id AND verified.booking_id = j.booking_id
      AND verified.generation = j.generation
    WHERE j.salon_id = ? AND j.booking_id = ?`, [
    salonId, bookingId,
  ]);
}

function activeClaim(job) {
  return [job.salon_id, job.booking_id, job.generation, job.lease_token];
}

const claimWhere = "salon_id = ? AND booking_id = ? AND generation = ? AND lease_token = ? AND state = 'pending' AND lease_until > unixepoch()";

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
          AND (lease_until IS NULL OR lease_until <= ?)
        RETURNING generation`,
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
  return claimed?.results?.length === 1 && !exhausted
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

function completedJobEffects(job) {
  return job.verified_generation !== job.generation
    ? ['durable_reconciliation_evidence_invalid']
    : [];
}

export async function reconcileQueuedBooking(db, salonId, bookingId, actorUid = '') {
  if (!bookingId) return [];
  let row;
  try {
    row = await readJob(db, salonId, bookingId);
  } catch (error) {
    // Historical local fixtures and repository callers may lack the outbox schema.
    if (/no such table: booking_reconciliation_(jobs|generation_heads)|unhandled fake D1 first/i.test(String(error?.message))) return null;
    throw error;
  }
  if (!row) return null;
  if (row.journal_generation && (
    row.generation !== row.journal_generation ||
    row.source_kind !== row.journal_kind ||
    row.source_id !== row.journal_source
  )) return ['durable_reconciliation_evidence_invalid'];
  if (row.state === 'completed') return completedJobEffects(row);

  const job = await claimJob(db, row);
  if (!job) {
    const current = await readJob(db, salonId, bookingId);
    return current?.state === 'completed' ? completedJobEffects(current) : EFFECTS;
  }

  const guard = projectionFence(job);
  let failedEffect = 'employee_targets';
  try {
    // Soft deletion hides a booking while preserving its posted financial and target history.
    if (job.employee_targets ?? (job.source_kind !== 'booking_soft_delete')) {
      const { refreshEmployeeTargetLedgerForBooking } = await import('./employee-targets.js');
      await refreshEmployeeTargetLedgerForBooking(db, salonId, bookingId, guard);
    }
    // Cancellation refreshes targets. Cashback follows completion and financial settlement.
    if (job.cashback ?? !['booking_soft_delete', 'booking_cancellation'].includes(job.source_kind)) {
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
  return current?.state === 'completed' ? completedJobEffects(current) : EFFECTS;
}

export async function bookingReconciliationNotice(db, salonId, bookingId) {
  const job = await dbFirst(db, 'SELECT * FROM booking_reconciliation_jobs WHERE salon_id = ? AND booking_id = ?', [
    salonId, bookingId,
  ]);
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
const operationStatusColumns = `
    bound.generation AS bound_generation,
    j.generation, j.state, j.attempts, j.last_error,
    head.generation AS head_generation, head.covers_from,
    head.source_kind = j.source_kind AND head.source_id = j.source_id AS job_matches,
    verified.generation AS verified_generation, verified.attempt AS verified_attempt
  FROM scope
  JOIN bookings b ON b.salon_id = scope.salon_id AND b.id = scope.booking_id
  LEFT JOIN bound ON 1
  LEFT JOIN booking_reconciliation_jobs j ON j.salon_id = scope.salon_id AND j.booking_id = scope.booking_id
  LEFT JOIN booking_reconciliation_generation_heads head
    ON head.salon_id = scope.salon_id AND head.booking_id = scope.booking_id
  LEFT JOIN verified_booking_reconciliation_generations verified
    ON verified.salon_id = scope.salon_id AND verified.booking_id = scope.booking_id
    AND bound.generation BETWEEN verified.covers_from AND verified.generation
  ORDER BY verified.generation
  LIMIT 1`;

function operationReconciliationStatus(row, identity) {
  if (!row?.bound_generation) {
    return { status: 'unknown', effect: 'durable_reconciliation_binding_unverified' };
  }
  if (row.verified_generation) {
    return {
      status: 'completed',
      generation: row.verified_generation,
      attempts: row.verified_attempt,
      effect: null,
      evidence: {
        ...identity,
        operationGeneration: row.bound_generation,
        completedGeneration: row.verified_generation,
        completedAttempt: row.verified_attempt,
      },
    };
  }
  if (!row.generation) {
    return { status: 'unknown', effect: 'durable_reconciliation_evidence_missing' };
  }
  if (
    row.job_matches && row.generation === row.head_generation &&
    row.bound_generation >= row.covers_from && row.bound_generation <= row.generation &&
    ['pending', 'needs_attention'].includes(row.state)
  ) {
    return {
      status: row.state,
      generation: row.generation,
      attempts: row.attempts,
      effect: row.last_error,
    };
  }
  if (row.job_matches && row.generation === row.head_generation && row.bound_generation < row.covers_from) {
    return { status: 'needs_attention', effect: 'durable_reconciliation_coverage_missing' };
  }
  return { status: 'unknown', effect: 'durable_reconciliation_evidence_invalid' };
}

export async function readFinancialReconciliationStatus(db, salonId, bookingId, operation) {
  const { operationId, fingerprint, kind, entityId } = operation ?? {};
  if (!operationId || !fingerprint || !entityId || !['payment', 'refund'].includes(kind)) {
    return { status: 'unknown', effect: 'durable_reconciliation_binding_unverified' };
  }
  try {
    const row = await dbFirst(db, `
      WITH scope(salon_id, booking_id) AS (VALUES (?, ?)),
      bound AS (
        SELECT g.generation
        FROM scope
        JOIN financial_operation_reconciliation f USING (salon_id, booking_id)
        JOIN core_idempotency_operations i USING (salon_id, operation_id)
        JOIN booking_reconciliation_generations g USING (salon_id, booking_id, generation)
        WHERE f.operation_id = ? AND f.request_fingerprint = ? AND f.entity_kind = ? AND f.entity_id = ?
          AND i.request_fingerprint = f.request_fingerprint AND i.execution_token = f.execution_token
          AND length(f.execution_token) > 0 AND i.state = 'completed' AND i.response_status = 200
          AND i.completed_at IS NOT NULL AND json_extract(i.response_body, '$.ok') = 1
          AND json_extract(i.response_body, '$.data.salon_id') = f.salon_id
          AND json_extract(i.response_body, '$.data.booking_id') = f.booking_id
          AND json_extract(i.response_body, '$.data.id') = f.entity_id
          AND g.source_kind = f.entity_kind || '_create' AND g.source_id = f.entity_id
      )
      SELECT ${operationStatusColumns}
    `, [salonId, bookingId, operationId, fingerprint, kind, entityId]);
    return operationReconciliationStatus(row, { salonId, bookingId, operationId, kind, entityId });
  } catch {
    return { status: 'unknown', effect: 'durable_reconciliation_read_failed' };
  }
}

export async function readBookingLifecycleReconciliation(db, salonId, receipt) {
  const { bookingId, operationId, action, revision } = receipt;
  try {
    const row = await dbFirst(db, `
      WITH scope(salon_id, booking_id) AS (VALUES (?, ?)),
      bound AS (
        SELECT g.generation, l.generation IS NULL AS no_work
        FROM scope
        JOIN booking_lifecycle_reconciliation l USING (salon_id, booking_id)
        JOIN booking_lifecycle_receipts r USING (salon_id, operation_id, booking_id)
        LEFT JOIN booking_reconciliation_generations g USING (salon_id, booking_id, generation)
        WHERE l.operation_id = ? AND r.action = ? AND r.lifecycle_revision = ?
          AND l.recorded = 1 AND (l.generation IS NULL OR l.generation > l.generation_before)
          AND r.outcome = 'applied'
      )
      SELECT bound.no_work, EXISTS (
        SELECT 1 FROM booking_reconciliation_generations g WHERE g.salon_id = scope.salon_id
          AND g.booking_id = scope.booking_id AND g.lifecycle_revision = ?
      ) AS binding_expected, ${operationStatusColumns}
    `, [salonId, bookingId, operationId, action, revision, revision]);
    if (row?.bound_generation) {
      return operationReconciliationStatus(row, { salonId, bookingId, operationId, kind: 'booking', action, revision });
    }
    if (['pending', 'needs_attention'].includes(row?.state)) {
      return { status: row.state, generation: row.generation, attempts: row.attempts, effect: row.last_error };
    }
    if (!row?.no_work && receipt.outcome === 'applied' && (row?.binding_expected || action !== 'patch')) {
      return { status: 'unknown', effect: 'durable_reconciliation_binding_unverified' };
    }
    return null;
  } catch {
    return { status: 'unknown', effect: 'durable_reconciliation_read_failed' };
  }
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
  await dbRun(db, `INSERT INTO booking_reconciliation_jobs
    (salon_id, booking_id, generation, source_kind, source_id, state, attempts,
     next_attempt_at, lease_token, lease_until, last_error)
    SELECT g.salon_id, g.booking_id, g.generation, g.source_kind, g.source_id, g.state, g.attempts,
      g.next_attempt_at, g.lease_token, g.lease_until, g.last_error
    FROM booking_reconciliation_generation_heads g
    JOIN bookings b ON b.salon_id = g.salon_id AND b.id = g.booking_id
    LEFT JOIN booking_reconciliation_jobs j ON j.salon_id = g.salon_id AND j.booking_id = g.booking_id
    WHERE g.salon_id = ? AND j.booking_id IS NULL
    ORDER BY g.next_attempt_at, g.booking_id LIMIT ?
    ON CONFLICT (salon_id, booking_id) DO NOTHING`, [salonId, limit]);
  const due = await dbAll(db, `SELECT j.booking_id FROM booking_reconciliation_jobs j
    LEFT JOIN booking_reconciliation_generation_heads g USING (salon_id, booking_id, generation)
    WHERE j.salon_id = ? AND j.state = 'pending' AND j.next_attempt_at <= ?
      AND (j.lease_until IS NULL OR j.lease_until <= ?)
    ORDER BY CASE WHEN j.next_attempt_at > 0 THEN j.next_attempt_at ELSE COALESCE(g.enqueued_at, 0) END,
      j.booking_id LIMIT ?`, [salonId, now, now, limit]);
  for (const { booking_id: bookingId } of due) {
    await reconcileQueuedBookingAfterCommit(db, salonId, bookingId);
  }
}
