import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

function read(path) {
  return readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
}

test('official payroll exports are unified, professional and keep leave compensation separate', () => {
  const report = read('src/helpers/reports/exportPayrollReportV2.ts');
  const excel = read('src/services/exports-v2/payroll-executive-excel.ts');
  const pdf = read('src/services/exports-v2/payroll-executive-pdf.ts');
  const payslipExcel = read('src/services/exports-v2/payroll-payslip-excel.ts');
  const payslipPdf = read('src/services/exports-v2/payroll-payslip-pdf.ts');
  const dashboard = read('src/pages/DashboardPayroll.tsx');
  const coreApi = read('src/services/coreApiClient.ts');
  const obligationsPanel = read('src/pages/dashboardEmployees/PayrollObligationsPanel.tsx');

  // V7.7 independent financial amounts.
  assert.match(report, /\bearnedNet\b/);
  assert.match(report, /\bexpectedNet\b/);
  assert.match(report, /\bapprovedNet\b/);
  assert.match(report, /\bactualPaid\b/);
  assert.match(report, /earnedNet: earnedTotal/);
  assert.match(report, /approvedNet: approvedTotal/);
  assert.match(report, /actualPaid: actualPaidTotal/);
  assert.match(pdf, /\bearnedNet\b/);
  assert.match(pdf, /\bexpectedNet\b/);
  assert.match(pdf, /\bactualPaid\b/);
  assert.match(excel, /item\.earnedNet/);
  assert.match(excel, /item\.expectedNet/);
  assert.match(excel, /item\.approvedNet/);
  assert.match(excel, /item\.actualPaid/);
  assert.match(report, /leaveCompensation/);
  assert.match(report, /payrollLeaveCompensationHalalas/);
  assert.match(report, /تعويض رصيد الإجازات/);
  assert.match(report, /previousPeriodAdjustment/);
  assert.match(report, /exportPayrollExecutiveExcel/);
  assert.match(report, /exportPayrollMobileExcel/);
  assert.match(report, /exportPayrollReportMobileExcelV2/);
  assert.match(report, /exportPayrollExecutivePdf/);
  assert.match(report, /exportPayrollPayslipExecutiveExcel/);
  assert.match(report, /exportPayrollPayslipMobileExcel/);
  assert.match(report, /exportPayrollPayslipMobileExcelV2/);
  assert.match(report, /exportPayrollPayslipExecutivePdf/);

  assert.match(excel, /name: "مسيرة الرواتب"/);
  assert.match(excel, /name: "رواتب الجوال"/);
  assert.match(excel, /buildMobilePayrollSheet/);
  assert.match(excel, /exportPayrollMobileExcel/);
  assert.match(excel, /numFmtId="168"/);
  assert.match(excel, /const sheets = \[buildUnifiedPayrollSheet\(report\)\]/);
  assert.match(excel, /rightToLeft="1"/);
  assert.match(excel, /_xlnm\.Print_Area/);
  assert.match(excel, /تعويض رصيد الإجازات/);
  assert.match(excel, /مسيرة الرواتب الشهرية/);
  assert.match(excel, /تقرير تنفيذي وتشغيلي موحّد/);
  assert.match(excel, /const visibleColumnCount = Math.max\(21, detailColumns.length\)/);
  assert.match(excel, /التفاصيل المالية والتشغيلية الكاملة/);
  assert.match(excel, /مراجعات ما قبل الإقفال والسجلات المستبعدة/);
  // Financial totals must come from the report authority.
  assert.doesNotMatch(excel, /SUM\(I\$\{officialStart\}:I\$\{officialEnd\}\)/);
  assert.match(excel, /report\.totals\?\.\[block\.key\]/);
  assert.match(excel, /report\.totals\?\.expectedNet/);
  assert.match(excel, /report\.totals\?\.\[key\]/);
  assert.match(excel, /formula: column\.type === "currency" \? undefined/);

  assert.match(pdf, /تعويض رصيد الإجازات/);
  assert.match(pdf, /ضوابط محاسبية للمسيرة/);
  assert.match(pdf, /تسويات فترات سابقة/);

  assert.match(payslipExcel, /"كشف الراتب"/);
  assert.match(payslipExcel, /"كشف الجوال"/);
  assert.match(payslipExcel, /buildPayrollPayslipMobileExcelBytes/);
  assert.match(payslipExcel, /exportPayrollPayslipMobileExcel/);
  assert.match(payslipExcel, /تعويض رصيد الإجازات/);
  assert.match(payslipPdf, /كشف راتب موظفة/);
  assert.match(payslipPdf, /تعويض رصيد الإجازات/);
  assert.match(report, /sourceCarryovers/);
  assert.match(report, /recalculatedNetHalalas/);
  assert.match(report, /approvedNetHalalas/);
  assert.match(report, /systemCalculatedNetHalalasAtRecording/);
  assert.match(report, /إجمالي الخصومات المستحقة قبل التأجيل/);
  assert.match(report, /خصومات مؤجلة لفترة لاحقة/);
  assert.match(report, /إجمالي الخصومات المحتسبة لهذه الفترة/);
  assert.match(report, /الصافي النظامي بعد إعادة الاحتساب/);
  assert.match(report, /الصافي المعتمد تاريخيًا للصرف/);
  assert.match(report, /فرق التسوية للفترة التالية/);
  assert.match(report, /تاريخ الاعتماد الفعلي/);
  assert.match(payslipPdf, /الخصومات المؤجلة لا تدخل/);
  assert.match(payslipExcel, /payrollDateValue/);
  assert.match(dashboard, /sourceCarryovers/);
  assert.match(dashboard, /<span>PDF<\/span>/);
  assert.match(dashboard, /<span>Excel<\/span>/);
  assert.match(dashboard, /<span>Excel جوال<\/span>/);
  assert.match(dashboard, /تصدير كشف راتب PDF/);
  assert.match(dashboard, /تصدير كشف راتب Excel/);
  assert.match(dashboard, /تصدير كشف راتب Excel جوال/);
  assert.match(dashboard, /exportPayrollPayslipMobileExcelV2/);
  assert.match(dashboard, /createPortal/);
  assert.match(dashboard, /Excel جوال/);
  assert.match(dashboard, /handleExportPayrollMobileExcel/);
  assert.match(dashboard, /deferAttendanceDeduction/);
  assert.match(dashboard, /تأجيل خصم الحضور/);
  assert.match(dashboard, /advancesHalalas/);
  assert.match(dashboard, /خصومات أخرى غير مصنفة/);
  assert.doesNotMatch(coreApi, /خدمة الحجز/);
  assert.match(coreApi, /localizedCoreApiMessage\(response\.status, code, ""\)/); assert.match(read("src/services/coreErrorMessages.ts"), /core_payroll:attendance_deferral_snapshot_stale/);
  assert.match(read("src/services/coreErrorMessages.ts"), /deduction_reason_required/);
  assert.match(obligationsPanel, /rawCode/);
});

test('payroll Excel exposes attendance, GOSI and deferred deductions with complete numeric totals', () => {
  const report = read('src/helpers/reports/exportPayrollReportV2.ts');
  const excel = read('src/services/exports-v2/payroll-executive-excel.ts');

  assert.match(report, /deferredAttendanceDeduction/);
  assert.match(report, /attendanceDeferredMissingHoursDeductionHalalas/);
  assert.match(report, /خصم حضور مؤجل \(لا يخصم هذه الفترة\)/);
  assert.match(report, /ترحيل خصم الحضور إلى/);
  assert.match(report, /خصم GOSI للموظفة/);
  assert.match(report, /مساهمة المنشأة GOSI/);
  assert.match(report, /advanceDeductions/);
  assert.match(report, /أقساط السلف/);
  assert.match(report, /unclassifiedDeductions/);
  assert.match(report, /خصومات أخرى غير مصنفة/);

  assert.match(excel, /function isTotalableDetailColumn/);
  assert.match(excel, /column\.type === "number"/);
  assert.match(excel, /column\.type === "currency"/);
  assert.match(excel, /isHourColumn\(column\.key\)/);
  assert.match(excel, /0\.00 &quot;ر\.س&quot;/);
  assert.match(excel, /خصم الحضور المؤجل بند إفصاح فقط/);
  assert.match(excel, /للموظفة غير السعودية/);
  assert.match(excel, /row[block.key]/);
  assert.match(excel, /cachedTotal/);
  assert.match(excel, /أقساط السلف/);
});

test('payroll approval and next-period reconciliation are explicit source-of-truth operations', () => {
  const service = read('src/services/CorePayrollService.ts');
  const repository = read('workers/core/repositories/payroll.js');
  const migration = read('migrations/core/0028_payroll_approval_snapshots_carryovers.sql');

  assert.match(service, /reconcilePreviousPayrollCarryovers/);
  assert.match(service, /reconcileLockedEntries/);
  assert.match(repository, /payroll_approval_snapshots/);
  assert.match(repository, /payroll_carryover_adjustments/);
  assert.match(repository, /reconcilePayrollCarryoversBatch/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS payroll_approval_snapshots/);
  assert.match(migration, /CREATE TABLE IF NOT EXISTS payroll_carryover_adjustments/);
});

test('payslip canonical fallback never double counts additions already included in gross', () => {
  const report = read('src/helpers/reports/exportPayrollReportV2.ts');

  const start = report.indexOf(
    '  const derivedCanonicalNetHalalas ='
  );
  const end = report.indexOf(
    '  const canonicalNetHalalas =',
    start
  );

  assert.ok(start >= 0);
  assert.ok(end > start);

  const block = report.slice(start, end);

  assert.match(
    block,
    /Number\(entry\.grossSalaryHalalas \|\| 0\)/
  );

  assert.match(
    block,
    /entry\.totalDeductionsHalalas/
  );

  assert.doesNotMatch(
    block,
    /manualAdditionsHalalas|overtimeValueHalalas/
  );
});