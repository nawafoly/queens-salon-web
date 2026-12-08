// CORE D1 ONLY — salary certificate requests are sourced from canonical HR data.

import {
  cleanText,
  dbAll,
  dbFirst,
  generatedId,
  nowIso,
  requiredId,
  requiredText,
} from '../d1.js';
import { AppError } from '../errors.js';
import { resolveEmployeeRequestIdentity } from './employee-request-ownership.js';
import {
  createEmployeeRequestAtomically,
  findEmployeeRequestReplay,
} from './employee-request-replay.js';

const REQUEST_TYPE = 'salary_certificate';
const REQUEST_TITLE = 'طلب تعريف بالراتب';
const REQUEST_PREFIX = 'SALCERT';
const MANAGEMENT_PERMISSION = 'employee_requests.manage';

function json(value) {
  return JSON.stringify(value ?? {});
}

function parseJson(value, fallback = {}) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(cleanText(value) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function normalizePriority(value) {
  const priority = cleanText(value).toLowerCase();
  return ['low', 'normal', 'high', 'urgent'].includes(priority) ? priority : 'normal';
}

function requiredLongText(value, field, max = 1500) {
  const text = cleanText(value);
  if (!text || text.length > max) throw new AppError(400, `core_employee_request:${field}_required`);
  return text;
}

async function actorCanManageEmployeeRequests(db, salonId, actor = {}) {
  const actorUserId = cleanText(actor.userId || actor.user_id);
  const actorUid = cleanText(actor.uid);
  if (!actorUserId && !actorUid) return false;

  const account = await dbFirst(
    db,
    `SELECT id, primary_role
       FROM app_users
      WHERE salon_id = ?
        AND (id = ? OR firebase_uid = ?)
        AND status = 'active'
      LIMIT 1`,
    [salonId, actorUserId, actorUid]
  );
  if (!account?.id) return false;

  const direct = await dbFirst(
    db,
    `SELECT effect
       FROM user_permissions
      WHERE salon_id = ?
        AND user_id = ?
        AND permission_key = ?
      LIMIT 1`,
    [salonId, account.id, MANAGEMENT_PERMISSION]
  );
  const directEffect = cleanText(direct?.effect).toLowerCase();
  if (directEffect === 'deny') return false;
  if (directEffect === 'allow') return true;

  const rolePermission = await dbFirst(
    db,
    `SELECT permission_key
       FROM role_permissions
      WHERE salon_id = ?
        AND role_key = ?
        AND permission_key = ?
      LIMIT 1`,
    [salonId, cleanText(account.primary_role), MANAGEMENT_PERMISSION]
  );
  return cleanText(rolePermission?.permission_key) === MANAGEMENT_PERMISSION;
}

async function allocateRequestNumber(db, salonId) {
  const year = Number(new Intl.DateTimeFormat('en', {
    timeZone: 'Asia/Riyadh',
    year: 'numeric',
  }).format(new Date()));
  const row = await dbFirst(
    db,
    `INSERT INTO employee_request_counters
       (salon_id, request_year, request_type, last_number, updated_at)
     VALUES (?, ?, ?, 1, ?)
     ON CONFLICT(salon_id, request_year, request_type) DO UPDATE SET
       last_number = employee_request_counters.last_number + 1,
       updated_at = excluded.updated_at
     RETURNING last_number`,
    [salonId, year, REQUEST_TYPE, nowIso()]
  );
  const sequence = Number(row?.last_number || 0);
  if (!Number.isInteger(sequence) || sequence < 1) {
    throw new AppError(500, 'core_employee_request:number_allocation_failed');
  }
  return `${REQUEST_PREFIX}-${year}-${String(sequence).padStart(6, '0')}`;
}

function requestSummary(row) {
  return {
    ...row,
    payload: parseJson(row?.payload_json, {}),
  };
}

export async function createSalaryCertificateRequest(db, salonId, data = {}, actor = {}, options = {}) {
  const identity = await resolveEmployeeRequestIdentity(
    db,
    salonId,
    actor,
    data,
    {
      employeeSelfService: options.employeeSelfService === true,
      authorizeCrossEmployee: () =>
        actorCanManageEmployeeRequests(db, salonId, actor),
    }
  );
  const rawPayload = parseJson(data.payload ?? data.payload_json ?? data, {});
  const addressee = requiredLongText(rawPayload.addressee, 'salary_certificate_addressee', 250);
  const reason = requiredLongText(rawPayload.reason, 'reason');
  const notes = cleanText(rawPayload.notes);

  const employment = await dbFirst(
    db,
    `SELECT title, job_title, department, start_date, employment_status,
            base_salary_halalas, housing_allowance_halalas,
            transportation_allowance_halalas, other_allowances_halalas
       FROM employee_employment
      WHERE salon_id = ? AND employee_id = ?
      LIMIT 1`,
    [salonId, identity.employeeId]
  );
  if (!employment) throw new AppError(409, 'core_employee_request:employee_employment_required');

  const baseSalaryHalalas = Math.max(0, Math.round(Number(employment.base_salary_halalas || 0)));
  if (baseSalaryHalalas <= 0) throw new AppError(409, 'core_employee_request:employee_salary_required');
  const housingAllowanceHalalas = Math.max(0, Math.round(Number(employment.housing_allowance_halalas || 0)));
  const transportationAllowanceHalalas = Math.max(0, Math.round(Number(employment.transportation_allowance_halalas || 0)));
  const otherAllowancesHalalas = Math.max(0, Math.round(Number(employment.other_allowances_halalas || 0)));
  const allowancesHalalas = housingAllowanceHalalas + transportationAllowanceHalalas + otherAllowancesHalalas;
  const totalSalaryHalalas = baseSalaryHalalas + allowancesHalalas;

  const payload = {
    addressee,
    reason,
    notes,
    employeeNameSnapshot: identity.employeeName,
    jobTitleSnapshot: cleanText(employment.job_title || employment.title) || '—',
    departmentSnapshot: cleanText(employment.department) || '—',
    employmentStartDateSnapshot: cleanText(employment.start_date) || null,
    baseSalaryHalalas,
    housingAllowanceHalalas,
    transportationAllowanceHalalas,
    otherAllowancesHalalas,
    allowancesHalalas,
    totalSalaryHalalas,
    salarySnapshotCapturedAt: nowIso(),
  };

  const idempotencyKey = requiredText(
    data.idempotencyKey || data.idempotency_key,
    'idempotencyKey',
    160
  );
  const title = cleanText(data.title) || REQUEST_TITLE;
  const priority = normalizePriority(data.priority);
  const replayOptions = {
    salonId,
    idempotencyKey,
    identity,
    actor,
    requestType: REQUEST_TYPE,
    title,
    priority,
    payload,
    payloadFields: ['addressee', 'reason', 'notes'],
    submittedNote: null,
  };
  const existing = await findEmployeeRequestReplay(db, replayOptions);
  if (existing) return { ...requestSummary(existing), idempotent: true };

  const requestNumber = await allocateRequestNumber(db, salonId);
  const now = nowIso();
  const row = {
    id: generatedId('employee_request'),
    request_number: requestNumber,
    salon_id: salonId,
    employee_id: identity.employeeId,
    employee_uid: identity.employeeUid,
    employee_name_snapshot: identity.employeeName,
    request_type: REQUEST_TYPE,
    status: 'submitted',
    priority,
    title,
    payload_json: json(payload),
    decision_note: null,
    rejection_reason: null,
    assigned_to_uid: null,
    assigned_to_name: null,
    source_reference_type: null,
    source_reference_id: null,
    execution_status: 'not_started',
    execution_attempts: 0,
    execution_started_at: null,
    execution_completed_at: null,
    execution_error: null,
    external_reference: null,
    idempotency_key: idempotencyKey,
    version: 1,
    submitted_at: now,
    received_at: null,
    reviewed_at: null,
    approved_at: null,
    rejected_at: null,
    executing_at: null,
    completed_at: null,
    cancelled_at: null,
    created_at: now,
    updated_at: now,
    created_by_uid: cleanText(actor.uid) || null,
    updated_by_uid: cleanText(actor.uid) || null,
    received_by_uid: null,
    reviewed_by_uid: null,
    decided_by_uid: null,
    cancelled_by_uid: null,
    actual_exit_at: null,
    actual_return_at: null,
    expected_return_at: null,
    final_working_day: null,
  };

  const managers = await dbAll(
    db,
    `SELECT DISTINCT firebase_uid
       FROM app_users
      WHERE salon_id = ?
        AND status = 'active'
        AND primary_role IN ('owner', 'admin', 'hr', 'accountant')
        AND firebase_uid IS NOT NULL`,
    [salonId]
  );
  const creation = await createEmployeeRequestAtomically(
    db,
    {
      salonId,
      row,
      actor,
      eventPayload: { requestType: REQUEST_TYPE },
      eventNote: null,
      idempotencyKey,
      notifications: managers.map(manager => ({
        targetUid: manager.firebase_uid,
        title: `طلب موظفة جديد ${requestNumber}`,
        body: `${row.employee_name_snapshot || row.employee_id} • ${REQUEST_TITLE}`,
      })),
    }
  );
  if (!creation.created) {
    const concurrentReplay = await findEmployeeRequestReplay(db, replayOptions);
    if (concurrentReplay) {
      return { ...requestSummary(concurrentReplay), idempotent: true };
    }
    throw new AppError(409, 'core_api:idempotency_key_reused');
  }
  return requestSummary(row);
}
