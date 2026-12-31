import assert from "node:assert/strict";
import test from "node:test";
import { registerHooks } from "node:module";
import { sqliteD1 } from "./test-support/sqlite-d1.mjs";
import { withPayrollDeferralEvidence } from "./core/repositories/payroll.js";
import {
  deductionReview, evidenceHalalas, payrollDateKey, payrollPaymentReview, previewPaymentRevision,
} from "../src/helpers/hr/payrollReview.ts";

// No browser, Firebase or live payroll data is required by these tests.
const assets = registerHooks({
  resolve(specifier, context, next) {
    if (/\.(?:png|webp)$/.test(specifier)) return {shortCircuit:true,url:"data:text/javascript,export default ''"};
    if (/\/firebase(?:\.ts)?$/.test(specifier)) return {shortCircuit:true,url:"data:text/javascript,export const auth={currentUser:{getIdToken:async()=> 'test'}},getAuthSessionGeneration=()=>0"};
    if (/\/dataSourceFlags(?:\.ts)?$/.test(specifier)) return {shortCircuit:true,url:"data:text/javascript,export const requireCoreWorkerUrl=()=> 'https://worker.invalid'"};
    return next(specifier,context);
  },
});
const { buildPayrollPayslipDataV2 } = await import("../src/helpers/reports/exportPayrollReportV2.ts");
const { buildPayrollPayslipExecutiveExcelBytes,buildPayrollPayslipMobileExcelBytes } =
  await import("../src/services/exports-v2/payroll-payslip-excel.ts");
const {coreApiRequest} = await import("../src/services/coreApiClient.ts");
const {CoreHrService} = await import("../src/services/CoreHrService.ts");
const {calculatePayrollAccrualView,generatePayrollEntries, normalizePayrollEntry,previewPayrollEntrySnapshot} = await import("../src/services/CorePayrollService.ts");
assets.deregister();

const paid = {action:"paid",actualPaymentDate:"2026-09-28",actualPaymentHalalas:200000,at:"2026-12-26T15:00:00Z"};
const entry = {
  id:"fixture", employeeId:"employee", employeeName:"موظفة تجريبية", payrollMonth:"2026-09",
  status:"paid", saved:true, payrollSetupComplete:true, approvedAt:"2026-09-24",paidAt:paid.at,
  attendanceSummary:{attendanceDeductionEligible:true,attendanceLinkStatus:"confirmed",
    attendanceRecordCount:40,attendanceDays:20,absentDays:1,incompleteDays:0,attendanceNotes:["Canonical Core D1 attendance summary."]},
  gosiSnapshot:{policyVersion:"test",insuranceCategory:"non_saudi"},
  baseSalaryHalalas:240000,allowancesHalalas:60000,grossSalaryHalalas:300000,
  absenceDeductionHalalas:10000,missingHoursDeductionHalalas:1213,advancesHalalas:20000,
  manualDeductionsHalalas:8600,manualAdditionsHalalas:0,totalDeductionsHalalas:38900,
  insuranceDeductionHalalas:0,employerGosiContributionHalalas:5400,netSalaryHalalas:200000,
  deductions:[{kind:"payroll_obligation",obligationKind:"attendance_missing_hours",amountHalalas:8600}],
  additions:[],activeDeferrals:[{amountHalalas:913,targetPayrollMonth:"2026-11"}],
  auditLog:[{action:"late_approval_recorded",effectiveApprovalDate:"2026-09-24",at:"2026-10-09T04:00:00Z",
    approvedNetHalalas:200000,systemCalculatedNetHalalasAtRecording:261100},paid],
};
const pending = {id:"settlement",employeeId:"employee",sourcePayrollEntryId:entry.id,
  sourcePayrollMonth:"2026-09",targetPayrollMonth:"2026-10",approvedNetHalalas:200000,
  recalculatedNetHalalas:261100,amountHalalas:61100,direction:"addition",status:"pending"};
const report = (changes={},sourceCarryovers=[pending]) => buildPayrollPayslipDataV2({
  entry:{...entry,...changes},sourceCarryovers,
  payrollBounds:{monthStart:"2026-09-01",monthEnd:"2026-09-30",payDate:"2026-09-27"},
});
const item = (result,label) => result.rows.find(row => row.item === label);

test("V7.6 payslip reconciles active deferral, approved, calculated and paid separately",()=>{
  const result=report();
  assert.equal(item(result,"إجمالي الخصومات المستحقة قبل التأجيل").value,398.13);
  assert.equal(item(result,"خصومات مؤجلة لفترة لاحقة").value,9.13);
  assert.match(item(result,"خصومات مؤجلة لفترة لاحقة").note,/2026-11/);
  assert.equal(item(result,"إجمالي الخصومات المحتسبة لهذه الفترة").value,389);
  assert.equal(item(result,"الصافي المحتسب من الإجماليات المسجلة").value,2611);
  assert.equal(item(result,"الصافي المعتمد تاريخيًا للصرف").value,2000);
  assert.equal(item(result,"مبلغ الصرف الفعلي الموثق").value,2000);
  assert.equal(item(result,"فرق التسوية للفترة التالية").value,611);
  assert.match(item(result,"فرق التسوية للفترة التالية").note,/2026-10/);
  assert.equal(item(result,"فرق مطابقة الخصومات"),undefined);
  assert.doesNotMatch(JSON.stringify(result),/Canonical Core/);
});

test("V7.6 no inferred deferral or settlement, no replay after reversal or reopening",()=>{
  for(const rows of [[],[{...pending,status:"applied"}],[{...pending,status:"void"}],[{...pending,employeeId:"different"}]]) {
    const result=report({activeDeferrals:undefined},rows);
    assert.equal(item(result,"خصومات مؤجلة لفترة لاحقة").value,"غير متاح");
    assert.equal(item(result,"فرق مطابقة الخصومات").value,9.13);
    assert.equal(item(result,"فرق التسوية للفترة التالية").value,0);
  }
  const reversed=report({status:"approved",paidAt:null,auditLog:[paid,{action:"payment_reversed"}]});
  assert.equal(item(reversed,"مبلغ الصرف الفعلي الموثق"),undefined);
  assert.ok(reversed.filters.some(f=>f.label==="تاريخ الصرف الفعلي"&&f.value==="لم يُصرف"));
  for (const action of ["payment_reversed","reopened","approved","unpaid","late_approval_recorded"]) {
    const review=payrollPaymentReview({...entry,auditLog:[paid,{action}]});
    assert.equal(review.actualHalalas,null);
    assert.equal(review.actualDate,"");
  }
  const newer=report({netSalaryHalalas:250000,auditLog:[...entry.auditLog,{action:"reopened"},{action:"approved"},{action:"paid"}]});
  assert.equal(item(newer,"الصافي المعتمد تاريخيًا للصرف").value,2500);
  assert.equal(item(newer,"مبلغ الصرف الفعلي الموثق").value,"غير موثق");
  assert.equal(item(newer,"فرق التسوية للفترة التالية").value,0);
});

test("V7.6 current deferrals are isolated by tenant, employee, source month and active status",async t=>{
  const db=sqliteD1();
  t.after(()=>db.database.close());
  db.database.exec(`CREATE TABLE payroll_deduction_deferrals(
    salon_id TEXT,employee_id TEXT,source_payroll_month TEXT,target_payroll_month TEXT,status TEXT,amount_halalas INTEGER);
    INSERT INTO payroll_deduction_deferrals VALUES
    ('main','e','2026-09','2026-10','active',500),('main','e','2026-09','2026-11','active',413),
    ('main','e','2026-09','2026-10','cancelled',16826),('other','e','2026-09','2026-10','active',999),
    ('main','other','2026-09','2026-10','active',99),('main','e','2026-08','2026-10','active',88)`);
  const source={salon_id:"main",employee_id:"e",payroll_month:"2026-09"};
  const result=await withPayrollDeferralEvidence(db,"main",source);
  const batch=await withPayrollDeferralEvidence(db,"main",[source,{...source,employee_id:"another"}]);
  assert.deepEqual(batch[0],result);
  assert.deepEqual(batch[1].active_deferrals,[]);
  assert.equal(result.active_deferrals.length,2);
  const review=deductionReview({payrollMonth:"2026-09",activeDeferrals:result.active_deferrals},39813,38900);
  assert.equal(review.deferred,913);
  assert.equal(review.difference,0);
  assert.equal(deductionReview(entry,39813,38901).difference,-1);
  assert.equal(deductionReview(entry,39813,38899).difference,1);
  assert.equal(deductionReview({...entry,activeDeferrals:[{amountHalalas:null}]},39813,38900).known,false);
});

test("V7.6 both actual XLSX sheets carry separate dates and numeric evidence",()=>{
  const result=report();
  for (const build of [buildPayrollPayslipExecutiveExcelBytes,buildPayrollPayslipMobileExcelBytes]) {
    const bytes=build(result);
    const xml=new TextDecoder().decode(bytes);
    for (const [label,date] of [["تاريخ الاعتماد الفعلي","2026-09-24"],["تاريخ تسجيل الاعتماد","2026-10-09"],
      ["تاريخ الصرف الفعلي","2026-09-28"],["تاريخ تسجيل الصرف","2026-12-26"]]) {
      assert.match(xml,new RegExp(label+"[^]*?</c><c [^>]+><is><t [^>]+>"+date+"</t>"));
    }
    assert.doesNotMatch(xml,/2026-09-27/);
    for(const amount of [398.13,9.13,389,2611,611,2000]) assert.ok(xml.includes("<v>"+amount+"</v>"));
    const noAmount=new TextDecoder().decode(build(report({auditLog:[{action:"paid"}]})));
    assert.match(noAmount,/مبلغ الصرف الفعلي الموثق[^]*?<t [^>]+>غير موثق<\/t>/);
  }
});

test("V7.6 Riyadh midnight and missing values do not fall back to approval or zero",()=>{
  assert.equal(payrollDateKey("2026-09-28T21:01:00Z"),"2026-09-29");
  assert.equal(payrollDateKey("2026-09-28"),"2026-09-28");
  assert.equal(payrollDateKey("2026-02-29"),"");
  assert.equal(evidenceHalalas(0),0);
  for (const v of [null,undefined,"",false,-1,"100",0.2]) assert.equal(evidenceHalalas(v),null);
  const result=report({auditLog:[{action:"paid",actualPaymentHalalas:0}]});
  assert.equal(item(result,"مبلغ الصرف الفعلي الموثق").value,0);
  assert.ok(result.filters.some(f=>f.label==="تاريخ الصرف الفعلي"&&f.value==="غير موثق"));
});

test("V7.6 saved draft revision survives preview only with matching financial values",async t=>{
  const raw={id:"draft",employeeId:"e",employeeName:"Test",payrollMonth:"2026-09",status:"draft",updatedAt:"saved-at",
    baseSalaryHalalas:240000,workDays:30,monthlyHours:240,netSalaryHalalas:240000,grossSalaryHalalas:240000,
    scheduleSnapshotJson:JSON.stringify({dailyScheduledHours:8}),attendanceSummaryJson:"{}"};
  const saved=normalizePayrollEntry(raw);
  assert.ok(saved.payrollSetupComplete);
  const preview={...raw,preview:true,updatedAt:"preview-time"};
  t.mock.method(CoreHrService,"listEmployees",async()=>[{id:"e",name:"Test",status:"active",employment:{baseSalaryHalalas:240000}}]);
  t.mock.method(CoreHrService,"previewPayrollEntry",async()=>preview);
  const [loaded]=await generatePayrollEntries({year:2026,month:9,currentEntries:[saved]});
  assert.equal(loaded.paymentRevision,"saved-at");
  assert.equal((await previewPayrollEntrySnapshot(saved)).paymentRevision,"saved-at");
  assert.equal(normalizePayrollEntry(preview).paymentRevision,undefined);
  assert.equal(previewPaymentRevision(saved,{...saved,advancesHalalas:17}),undefined);
  preview.netSalaryHalalas=239999;
  assert.equal((await previewPayrollEntrySnapshot(saved)).paymentRevision,undefined);
});

test("V7.6 direct receipt requires a matching paid response, including audit amount and date",async t=>{
  const path="/api/core/hr/payroll-entries/fixture/direct-payment";
  const body={paidNetHalalas:200000,expectedPaymentDate:"2026-09-28",reason:"test"};
  const receipt={...paid,at:"2026-09-28T13:00:00Z"};
  const row={id:"fixture",status:"paid",net_salary_halalas:200000,approved_at:receipt.at,paid_at:receipt.at,audit_log_json:JSON.stringify([receipt])};
  let data=row;
  t.mock.method(globalThis,"fetch",async()=>Response.json({ok:true,data}));
  assert.equal((await coreApiRequest(path,{method:"POST",body})).status,"paid");
  for (const patch of [{status:"approved"},{id:"wrong"},{net_salary_halalas:0},{audit_log_json:"[]"},
    {approved_at:paid.at,paid_at:paid.at},{audit_log_json:JSON.stringify([{...receipt,actualPaymentDate:"2026-09-29"}])}]) {
    data={...row,...patch};
    await assert.rejects(coreApiRequest(path,{method:"POST",body}),{code:"core_api:write_outcome_unknown"});
  }
});

test("V7.6 early monthly approval preserves full net while draft accrual stays partial", t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-09-28T12:00:00Z") });
  const row = { ...entry, monthlyHours: 240,
    attendanceSummary: { ...entry.attendanceSummary, totalScheduledHours: 208 } };
  const draft = calculatePayrollAccrualView({ ...row, status: "draft" });
  assert.equal(draft.isPartial, true);
  assert.notEqual(draft.earnedToDateHalalas, row.netSalaryHalalas);
  for (const status of ["approved", "paid"]) {
    const locked = calculatePayrollAccrualView({ ...row, status });
    assert.equal(locked.isPartial, false);
    assert.equal(locked.earnedToDateHalalas, row.netSalaryHalalas);
  }
});


test("R122.6 incomplete attendance permits explicitly requested review only",()=>{
  const draft={...entry,status:"draft",auditLog:[],attendanceSummary:{...entry.attendanceSummary,incompleteDays:2}};
  assert.throws(()=>buildPayrollPayslipDataV2({entry:draft}));
  const result=buildPayrollPayslipDataV2({entry:draft,allowReview:true});
  assert.match(result.title,/مسودة غير معتمدة/);
  assert.match(item(result,"حالة المستند").note,/2/);
  assert.equal(item(result,"مبلغ الصرف الفعلي الموثق"),undefined);
  for(const bytes of [buildPayrollPayslipExecutiveExcelBytes(result),buildPayrollPayslipMobileExcelBytes(result)]) {
    assert.match(new TextDecoder().decode(bytes),/مسودة غير معتمدة/);
  }
  assert.throws(()=>buildPayrollPayslipDataV2({entry:{...draft,payrollSetupComplete:false},allowReview:true}));
});
