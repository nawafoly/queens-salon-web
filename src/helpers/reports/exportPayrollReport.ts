import type { PayrollEntryView } from "../../services/CorePayrollService.ts";
import { payrollApprovalReadiness } from "../hr/payrollReadiness.js";

export function payrollExportExclusionReason(entry: PayrollEntryView) {
  const readiness = payrollApprovalReadiness(entry as unknown as Record<string, unknown>);
  return readiness.ready ? "" : readiness.message;
}

export function isPayrollExportEligible(entry: PayrollEntryView) {
  return !payrollExportExclusionReason(entry);
}
