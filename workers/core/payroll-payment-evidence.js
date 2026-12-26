import { AppError } from './errors.js';

// Historical payment is evidence of an actual transfer, not a new financial movement.
export function validateHistoricalPayment(input, entry, today) {
  const paymentDate = typeof input?.paymentDate === 'string' ? input.paymentDate.trim() : '';
  const parsed = new Date(paymentDate + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate) || !Number.isFinite(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== paymentDate ||
      paymentDate < entry.payroll_month + '-01' || paymentDate > today) {
    throw new AppError(400, 'core_payroll:historical_payment_date_invalid');
  }
  const paidNetHalalas = input?.paidNetHalalas;
  if (!Number.isSafeInteger(paidNetHalalas) || paidNetHalalas < 0 ||
      paidNetHalalas !== Number(entry.net_salary_halalas)) {
    throw new AppError(409, 'core_payroll:historical_payment_amount_mismatch');
  }
  const reason = typeof input?.reason === 'string' ? input.reason.trim() : '';
  if (!reason || reason.length > 1000) {
    throw new AppError(400, 'core_payroll:historical_payment_evidence_required');
  }
  return { paymentDate, paidNetHalalas, reason };
}

export function matchesHistoricalPayment(audit, evidence) {
  const last = audit.findLast((event) => ['paid', 'payment_reversed', 'unpaid', 'reopened'].includes(event?.action));
  return last?.action === 'paid' &&
    last.actualPaymentDate === evidence.paymentDate &&
    last.actualPaymentHalalas === evidence.paidNetHalalas &&
    last.paymentEvidence === evidence.reason;
}
