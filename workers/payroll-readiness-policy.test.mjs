import test from "node:test";
import assert from "node:assert/strict";

import { payrollAttendanceReadiness, payrollApprovalReadiness } from "../src/helpers/hr/payrollReadiness.js";

test("required attendance is ready only when link is confirmed and punches are complete", () => {
  const result = payrollAttendanceReadiness({
    attendancePayrollMode: "required",
    attendanceLinkStatus: "confirmed",
    attendanceDeductionEligible: true,
    attendanceRecordCount: 42,
    incompleteDays: 0,
  });
  assert.equal(result.ready, true);
  assert.equal(result.attendancePayrollMode, "required");
});

test("unconfirmed required attendance blocks payroll approval/export", () => {
  const result = payrollAttendanceReadiness({
    attendancePayrollMode: "required",
    attendanceLinkStatus: "unlinked",
    attendanceDeductionEligible: false,
    attendanceRecordCount: 0,
    incompleteDays: 0,
  });
  assert.equal(result.ready, false);
  assert.equal(result.code, "payroll_attendance_unconfirmed");
});

test("an incomplete required punch blocks payroll approval/export", () => {
  const result = payrollAttendanceReadiness({
    attendancePayrollMode: "required",
    attendanceLinkStatus: "confirmed",
    attendanceDeductionEligible: true,
    attendanceRecordCount: 20,
    incompleteDays: 1,
  });
  assert.equal(result.ready, false);
  assert.equal(result.code, "payroll_attendance_incomplete");
});

test("exempt payroll attendance does not require schedule or punches but requires a documented reason", () => {
  const ready = payrollAttendanceReadiness({
    attendancePayrollMode: "exempt",
    attendancePayrollExemptionReason: "موظف إداري / إدارة",
    attendanceLinkStatus: "exempt",
    attendanceDeductionEligible: false,
    attendanceRecordCount: 0,
    incompleteDays: 0,
    totalScheduledHours: 0,
  });
  assert.equal(ready.ready, true);
  assert.equal(ready.attendanceLinkStatus, "exempt");

  const missingReason = payrollAttendanceReadiness({
    attendancePayrollMode: "exempt",
    attendanceLinkStatus: "exempt",
    attendanceDeductionEligible: false,
    attendanceRecordCount: 0,
  });
  assert.equal(missingReason.ready, false);
  assert.equal(
    missingReason.code,
    "payroll_attendance_exemption_reason_required"
  );
});


for(const mode of ["required","exempt"]) {
  for(const conflicts of [[{date:"2026-08-10",code:"absence_presence_conflict"}],"invalid",{}]) {
    test(`B03-F03 financial evidence blocks ${mode}: ${JSON.stringify(conflicts)}`,()=>{
      const result=payrollAttendanceReadiness({attendancePayrollMode:mode,attendancePayrollExemptionReason:"Documented exemption",attendanceLinkStatus:"confirmed",attendanceDeductionEligible:true,attendanceRecordCount:2,incompleteDays:0,financialEvidenceConflicts:conflicts});
      assert.equal(result.ready,false);
      assert.equal(result.code,"payroll_financial_evidence_conflict");
    });
  }
  test(`B03-F03 financial evidence allows clean ${mode}`,()=>{
    const result=payrollAttendanceReadiness({attendancePayrollMode:mode,attendancePayrollExemptionReason:"Documented exemption",attendanceLinkStatus:"confirmed",attendanceDeductionEligible:true,attendanceRecordCount:2,incompleteDays:0,financialEvidenceConflicts:[]});
    assert.equal(result.ready,true);
  });
}

test("B03-F03 financial evidence supports canonical snake case",()=>{
  const result=payrollAttendanceReadiness({attendancePayrollMode:"required",attendanceLinkStatus:"confirmed",attendanceDeductionEligible:true,attendanceRecordCount:2,incompleteDays:0,financial_evidence_conflicts:[{code:"paid_unpaid_overlap"}]});
  assert.equal(result.ready,false);
  assert.equal(result.code,"payroll_financial_evidence_conflict");
});

const readyPayroll = {
  payrollSetupComplete: true,
  attendanceSummary: { attendancePayrollMode: "exempt", attendancePayrollExemptionReason: "Documented" },
  gosiSnapshot: { policyVersion: "v1", insuranceCategory: "configured" },
  status: "draft",
};
for (const [check, expected] of [
  [{ ready: false, code: "deduction_legal_class_required" }, false],
  [{ ready: false, code: "written_consent_reference_required" }, false],
  [undefined, false],
  [{ ready: true, code: "" }, true],
]) {
  test(`canonical obligation readiness: ${JSON.stringify(check)}`, () => {
    const entry = { ...readyPayroll, deductions: [{ kind: "payroll_obligation", deductionReadiness: check }] };
    assert.equal(payrollApprovalReadiness(entry).ready, expected);
    assert.equal(payrollApprovalReadiness({ ...entry, status: "approved" }).ready, true);
  });
}


test("canonical aggregate cap blocks draft but preserves locked history", () => {
  const entry = { ...readyPayroll, aggregateDeductionReadiness: { ready: false, excessHalalas: 123 } };
  const result = payrollApprovalReadiness(entry);
  assert.equal(result.code, "payroll_aggregate_deduction_cap_exceeded");
  assert.match(result.message, /1\.23/);
  assert.equal(payrollApprovalReadiness({ ...entry, status: "approved" }).ready, true);
  assert.equal(payrollApprovalReadiness({ ...entry, status: "paid" }).ready, true);
});

 test("explicit zero salary cannot pass shared approval readiness", () => {
  assert.equal(payrollApprovalReadiness({...readyPayroll, baseSalaryHalalas: 0}).code, "payroll_setup_incomplete");
  assert.equal(payrollApprovalReadiness({...readyPayroll, baseSalaryHalalas: 200000}).ready, true);
});
