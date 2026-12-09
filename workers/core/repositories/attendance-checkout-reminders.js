import { dbAll, dbRun } from "../d1.js";
import { getEffectivePermissions } from "./accounts.js";

export function resolveCheckoutReminderStage(shiftEndAt, deadlineAt, now) {
  const end = Date.parse(shiftEndAt);
  const deadline = Date.parse(deadlineAt);
  const current = Date.parse(now);
  if (![end, deadline, current].every(Number.isFinite) || deadline <= end) return null;
  if (current > deadline) return "incomplete";
  if (current >= end + 120 * 60000) return "final";
  if (current >= end + 15 * 60000) return "reminder";
  return null;
}

export async function listCheckoutReminderCandidates(attendanceDb, from, now, recordId = null) {
  return dbAll(attendanceDb, `SELECT r.employee_uid, r.employee_doc_id, r.id AS last_record_id,
    r.work_date, r.shift_end_at, r.checkout_deadline_at
    FROM attendance_records r
    WHERE r.type = 'check_in' AND r.result = 'allowed'
      AND r.employee_doc_id IS NOT NULL AND r.work_date IS NOT NULL
      AND r.shift_end_at >= ? AND r.shift_end_at <= ?
      AND r.checkout_deadline_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM attendance_records o
        WHERE o.employee_uid = r.employee_uid
          AND o.employee_doc_id = r.employee_doc_id
          AND o.work_date = r.work_date
          AND o.type = 'check_out' AND o.result = 'allowed'
          AND o.server_time >= r.server_time AND o.server_time <= ?)
    AND (? IS NULL OR r.id = ?) ORDER BY r.shift_end_at, r.employee_uid, r.id`, [from, now, now, recordId, recordId]);
}

export async function listCheckoutManagementRecipients(db, salonId) {
  const accounts = await dbAll(db, `SELECT * FROM app_users
    WHERE salon_id = ? AND status = 'active'
      AND deleted_at IS NULL AND firebase_uid IS NOT NULL
      AND TRIM(firebase_uid) <> ''`, [salonId]);
  const recipients = new Set();
  for (const account of accounts) {
    const permissions = await getEffectivePermissions(db, salonId, account);
    if (permissions.includes("attendance.view") && permissions.includes("attendance.records.update")) {
      recipients.add(account.firebase_uid);
    }
  }
  return [...recipients];
}


export async function runCheckoutReminders(coreDb, attendanceDb, salonId, options = {}) {
  if (!coreDb || !attendanceDb) throw new Error("ATTENDANCE_BINDING_REQUIRED");
  if (options.bindingSalonId !== salonId) throw new Error("ATTENDANCE_BINDING_TENANT_MISMATCH");
  const now = options.now || new Date().toISOString();
  const from = options.from;
  if (!Number.isFinite(Date.parse(from)) || !Number.isFinite(Date.parse(now))) return {enabled:false,created:0};
  const lowerBound = new Date(Math.max(Date.parse(from), Date.parse(now) - 24 * 3600000)).toISOString();
  const candidates = await listCheckoutReminderCandidates(attendanceDb, lowerBound, now);
  let created = 0;
  let management = null;
  for (const row of candidates) {
    const stage = resolveCheckoutReminderStage(row.shift_end_at, row.checkout_deadline_at, now);
    if (!stage) continue;
    const linked = await dbAll(coreDb, `SELECT DISTINCT u.firebase_uid, e.name
      FROM app_users u
      JOIN user_employee_links l ON l.user_id = u.id AND l.salon_id = u.salon_id
      JOIN employee_profiles e ON e.id = l.employee_id AND e.salon_id = l.salon_id
      WHERE u.salon_id = ? AND u.firebase_uid = ? AND e.id = ?
        AND u.status = 'active' AND u.deleted_at IS NULL
        AND l.link_status = 'active' AND e.status = 'active'`,
      [salonId,row.employee_uid,row.employee_doc_id]);
    if (linked.length !== 1) continue;
    const current = await listCheckoutReminderCandidates(attendanceDb, lowerBound, now, row.last_record_id);
    if (!current.some(item => item.employee_uid === row.employee_uid && item.last_record_id === row.last_record_id && item.work_date === row.work_date && item.shift_end_at === row.shift_end_at && item.checkout_deadline_at === row.checkout_deadline_at)) continue;
    const targets = new Map([[linked[0].firebase_uid,false]]);
    if (stage === "incomplete") {
      management ??= await listCheckoutManagementRecipients(coreDb,salonId);
      for (const uid of management) if (!targets.has(uid)) targets.set(uid,true);
    }
    for (const [uid,isManagement] of targets) {
      const id = "attendance-checkout:" + JSON.stringify([salonId,row.employee_doc_id,row.work_date,row.last_record_id,stage,uid]);
      const title = stage === "incomplete" ? "\u0628\u0635\u0645\u0629 \u0627\u0646\u0635\u0631\u0627\u0641 \u0646\u0627\u0642\u0635\u0629" : "\u062a\u0630\u0643\u064a\u0631 \u0628\u062a\u0633\u062c\u064a\u0644 \u0627\u0644\u0627\u0646\u0635\u0631\u0627\u0641";
      const body = (isManagement ? linked[0].name + " - " : "") + row.work_date + " | " + (stage === "incomplete" ? "\u064a\u0631\u062c\u0649 \u0645\u0631\u0627\u062c\u0639\u0629 \u0627\u0644\u0628\u0635\u0645\u0629" : "\u064a\u0631\u062c\u0649 \u062a\u0633\u062c\u064a\u0644 \u0627\u0644\u0627\u0646\u0635\u0631\u0627\u0641");
      const result = await dbRun(coreDb, `INSERT INTO employee_notifications
        (id,salon_id,target_uid,type,title,body,route,created_at,updated_at)
        VALUES (?,?,?,'system',?,?,?,?,?) ON CONFLICT(id) DO NOTHING`,
        [id,salonId,uid,title,body,isManagement ? "/dashboard/attendance" : "/employee/attendance",now,now]);
      created += Number(result?.meta?.changes || 0);
    }
  }
  return {enabled:true,candidates:candidates.length,created};
}
