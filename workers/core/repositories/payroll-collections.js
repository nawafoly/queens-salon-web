const monthPattern = /^\d{4}-(0[1-9]|1[0-2])$/;
const validAmount = n => Number.isSafeInteger(n) && n >= 1 && n <= 1_000_000_000;
const clean = s => typeof s === 'string' ? s.normalize('NFKC').trim() : '';
const reference = s => clean(s).replace(/\s+/g, ' ').toUpperCase();
const validText = s => s.length >= 3 && s.length <= 120;
export class CollectionError extends Error {}
function check(ok) {
  if (!ok) throw new CollectionError('collection_invalid_input');
}

export function schedule(start, end) {
  check(monthPattern.test(start) && monthPattern.test(end) && start <= end);
  const months = [];
  for (let m = start; m <= end;) {
    check(months.length < 120);
    months.push(m);
    if (m === end) break;
    const [year, month] = m.split('-').map(Number);
    m = String(year + Number(month === 12)).padStart(4,'0') + '-' + String(month % 12 + 1).padStart(2,'0');
  }
  return months;
}

export function planStatement({ruleId,salonId,employeeId,actor,now,start,end,payroll,plan}) {
  const agreement = reference(plan?.agreement);
  const count = schedule(start,end).length;
  check(actor && validText(agreement) && validAmount(payroll) && validAmount(plan?.externalHalalas)
    && (payroll + plan.externalHalalas) * count === plan.principalHalalas);
  return {
    sql: `INSERT INTO payroll_collection_plans
      (rule_id,salon_id,employee_id,external_halalas,agreement,actor,created_at) VALUES (?,?,?,?,?,?,?)`,
    params: [ruleId,salonId,employeeId,plan.externalHalalas,agreement,actor,now],
  };
}

export async function listCollections(db, salon, employee) {
  check(clean(employee));
  const rows = await db.prepare(`SELECT r.id,r.title,r.status,r.start_payroll_month AS start,
    r.end_payroll_month AS end,r.amount_halalas AS payroll,p.external_halalas AS external,p.agreement
    FROM payroll_collection_plans p JOIN employee_recurring_deductions r ON r.id=p.rule_id
    WHERE p.salon_id=? AND p.employee_id=? AND r.salon_id=p.salon_id AND r.employee_id=p.employee_id
    ORDER BY p.created_at DESC`).bind(salon,employee).all();
  if (!rows.results.length) return [];
  const paid = await db.prepare(`SELECT o.recurring_deduction_id AS rule,o.original_payroll_month AS month,
    sum(i.amount_halalas) AS amount FROM employee_payroll_obligations o
    JOIN employee_payroll_obligation_installments i ON i.obligation_id=o.id AND i.salon_id=o.salon_id
    JOIN payroll_entries e ON e.id=i.applied_payroll_entry_id AND e.salon_id=o.salon_id
      AND e.employee_id=o.employee_id AND e.status='paid'
    WHERE o.salon_id=? AND o.employee_id=? AND i.status='applied' AND i.applied_at IS NOT NULL
    GROUP BY o.recurring_deduction_id,o.original_payroll_month`).bind(salon,employee).all();
  const receipts = await db.prepare(`SELECT b.rule_id AS rule,b.id,b.month,b.amount,b.bank_ref AS ref,
    b.received,b.void_reason AS reason FROM payroll_collection_receipts b
    JOIN payroll_collection_plans p ON p.rule_id=b.rule_id AND p.salon_id=b.salon_id
    WHERE p.salon_id=? AND p.employee_id=? ORDER BY b.created_at DESC`).bind(salon,employee).all();
  return rows.results.map(r => {
    const months = schedule(r.start,r.end).map(month => {
      const history = receipts.results.filter(b => b.rule===r.id && b.month===month);
      const bank = history.reduce((n,b) => n + (b.reason ? 0 : b.amount),0);
      const salary = paid.results.find(i => i.rule===r.id && i.month===month)?.amount || 0;
      return {month,history,bank,salary,remaining:r.payroll+r.external-bank-salary};
    });
    return {...r,months,principal:months.length*(r.payroll+r.external),
      remaining:months.reduce((n,m) => n+m.remaining,0)};
  });
}

export async function recordCollection(db,salon,input,actor) {
  const {employeeId,ruleId,month,amount,received,action} = input;
  const now = new Date().toISOString();
  check(actor && clean(employeeId) && clean(ruleId));
  let result;
  if (action === 'void') {
    const reason = clean(input.reason);
    check(validText(reason) && clean(input.id));
    result = await db.prepare(`UPDATE payroll_collection_receipts SET void_at=?,void_actor=?,void_reason=?
      WHERE id=? AND salon_id=? AND rule_id=? AND void_at IS NULL
      AND EXISTS (SELECT 1 FROM payroll_collection_plans WHERE salon_id=? AND rule_id=? AND employee_id=?)`)
      .bind(now,actor,reason,input.id,salon,ruleId,salon,ruleId,employeeId).run();
  } else {
    const ref = reference(input.ref);
    const today = new Date(Date.now()+10800000).toISOString().slice(0,10);
    check(action==='receive' && validAmount(amount) && validText(ref) && monthPattern.test(month)
      && /^\d{4}-\d{2}-\d{2}$/.test(received) && Number.isFinite(Date.parse(received))
      && new Date(received).toISOString().slice(0,10)===received && received<=today);
    result = await db.prepare(`INSERT INTO payroll_collection_receipts
      (id,salon_id,rule_id,month,amount,bank_ref,received,actor,created_at)
      SELECT ?,salon_id,rule_id,?,?,?,?,?,? FROM payroll_collection_plans
      WHERE salon_id=? AND rule_id=? AND employee_id=?`)
      .bind(crypto.randomUUID(),month,amount,ref,received,actor,now,salon,ruleId,employeeId).run();
  }
  check(result.meta.changes===1);
  return {saved:true};
}
