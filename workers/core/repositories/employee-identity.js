import { AppError } from '../errors.js';

const field = value => typeof value === 'string' ? value.trim() : '';

export function identityStatement(old, next, data, actor, allowed, historical, revision) {
  if (!old) return null;
  const uid = field(old.firebase_uid);
  const nextUid = field(next.firebase_uid);
  if (historical && uid && uid !== nextUid) {
    throw new AppError(409, 'employee_account_replacement_blocked', 'لا يمكن استبدال حساب الدخول لملف له رواتب. أنشئ ملفًا مستقلًا للشخص الجديد.');
  }
  if (old.name === next.name) return null;
  const correction = data.identityCorrection;
  if (!historical && !correction) return null;
  if (!allowed || !field(actor.uid) || !correction) {
    throw new AppError(403, 'employee_identity_correction_required', 'تصحيح الاسم يتطلب صلاحية إدارة بيانات الموظفين وتوثيق السبب.');
  }
  if (!revision || revision !== old.updated_at || field(correction.previousName) !== old.name.trim()
      || uid !== nextUid || next.updated_at === revision) {
    throw new AppError(409, 'employee_changed', 'تحقق من الاسم السابق وحساب الدخول وأعد فتح الملف.');
  }
  const reason = field(correction.reason);
  const reference = field(correction.reference);
  if (reason.length < 5 || reason.length > 500 || reference.length < 3 || reference.length > 120) {
    throw new AppError(400, 'employee_identity_evidence_required', 'أدخل سبب التصحيح ومرجع التحقق.');
  }
  return {
    sql: `INSERT INTO employee_identity_corrections
      (salon_id, employee_id, old_name, new_name, old_revision, new_revision, actor_uid, reason, evidence_ref)
      VALUES (?,?,?,?,?,?,?,?,?)`,
    params: [old.salon_id, old.id, old.name, next.name, revision, next.updated_at, actor.uid, reason, reference],
  };
}
