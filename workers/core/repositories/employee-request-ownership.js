import { cleanText, dbAll, requiredId } from '../d1.js';
import { AppError } from '../errors.js';

const EMPLOYEE_ID_FIELDS = ['employeeId', 'employee_id'];
const EMPLOYEE_UID_FIELDS = ['employeeUid', 'employee_uid'];

function identityMismatch() {
  throw new AppError(403, 'core_employee_request:employee_identity_mismatch');
}

function identityValue(data, fields) {
  const values = [];
  for (const field of fields) {
    if (!Object.prototype.hasOwnProperty.call(data || {}, field)) continue;
    const value = data?.[field];
    if (value === undefined || value === null || value === '') continue;
    if (typeof value !== 'string') identityMismatch();
    const normalized = cleanText(value);
    if (normalized) values.push(normalized);
  }
  if (new Set(values).size > 1) identityMismatch();
  return values[0] || '';
}

async function findProfile(db, salonId, employeeId, employeeUid) {
  const predicates = ['salon_id = ?'];
  const params = [salonId];

  if (employeeId) {
    predicates.push('(id = ? OR firebase_uid = ?)');
    params.push(employeeId, employeeId);
  }
  if (employeeUid) {
    predicates.push('firebase_uid = ?');
    params.push(employeeUid);
  }

  const rows = await dbAll(
    db,
    `SELECT id, firebase_uid, name, email, status
       FROM employee_profiles
      WHERE ${predicates.join(' AND ')}
      LIMIT 2`,
    params
  );
  return rows.length === 1 ? rows[0] : null;
}

function identityFromProfile(row) {
  return {
    employeeId: requiredId(row.id, 'employeeId'),
    employeeUid: cleanText(row.firebase_uid) || null,
    employeeName: cleanText(row.name) || null,
    employeeEmail: cleanText(row.email) || null,
  };
}

export async function resolveEmployeeRequestIdentity(
  db,
  salonId,
  actor = {},
  data = {},
  options = {}
) {
  const requestedEmployeeId = identityValue(data, EMPLOYEE_ID_FIELDS);
  const requestedEmployeeUid = identityValue(data, EMPLOYEE_UID_FIELDS);
  const actorEmployeeId = cleanText(actor.employeeId);
  const actorUid = cleanText(actor.uid);

  if (options.employeeSelfService === true) {
    if (!actorEmployeeId || !actorUid) {
      throw new AppError(409, 'core_employee_request:employee_link_required');
    }

    const linkedRows = await dbAll(
      db,
      `SELECT id, firebase_uid, name, email, status
         FROM employee_profiles
        WHERE salon_id = ?
          AND id = ?
          AND firebase_uid = ?
          AND LOWER(status) = 'active'
        LIMIT 2`,
      [salonId, actorEmployeeId, actorUid]
    );
    if (linkedRows.length !== 1) {
      throw new AppError(409, 'core_employee_request:employee_link_required');
    }

    const linkedProfile = linkedRows[0];
    if (requestedEmployeeId || requestedEmployeeUid) {
      const requestedProfile = await findProfile(
        db,
        salonId,
        requestedEmployeeId,
        requestedEmployeeUid
      );
      if (!requestedProfile || requestedProfile.id !== linkedProfile.id) {
        identityMismatch();
      }
    }
    return identityFromProfile(linkedProfile);
  }

  const hasRequestedIdentity =
    Boolean(requestedEmployeeId || requestedEmployeeUid);
  const employeeId =
    requestedEmployeeId || (!hasRequestedIdentity ? actorEmployeeId : '');
  const employeeUid =
    requestedEmployeeUid || (!hasRequestedIdentity ? actorUid : '');
  if (!employeeId && !employeeUid) {
    throw new AppError(409, 'core_employee_request:employee_link_required');
  }

  const profile = await findProfile(db, salonId, employeeId, employeeUid);
  if (!profile) {
    if (requestedEmployeeId || requestedEmployeeUid) {
      throw new AppError(404, 'core_employee_request:employee_not_found');
    }
    throw new AppError(409, 'core_employee_request:employee_link_required');
  }

  const actorTargetsProfile =
    (actorEmployeeId && profile.id === actorEmployeeId) ||
    (!actorEmployeeId && actorUid && profile.firebase_uid === actorUid);
  if (!actorTargetsProfile) {
    const authorized =
      typeof options.authorizeCrossEmployee === 'function' &&
      await options.authorizeCrossEmployee();
    if (!authorized) {
      throw new AppError(403, 'core_employee_request:cross_employee_forbidden');
    }
  }

  return identityFromProfile(profile);
}
