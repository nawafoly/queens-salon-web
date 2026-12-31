import test from "node:test";
import assert from "node:assert/strict";
import { readCorePayrollAccrual, corePayrollEarnedAmountOrNull } from "../src/helpers/hr/corePayrollAccrualView.ts";
const entry = { payrollMonth: "2026-12", status: "draft", payrollSetupComplete: true, netSalaryHalalas: 87054 };
const projection = { payrollMonth: entry.payrollMonth, serviceEvidence: "verified", accrualAvailable: true, completedThroughDate: "2026-12-29", isPartial: true, progressRatio: .9355, accruedGrossHalalas: 187097, earnedToDateHalalas: 74151, expectedNetHalalas: 87054 };
test("server projection is consumed unchanged", () => assert.deepEqual(readCorePayrollAccrual({...entry, accrualShadow: projection}), projection));
test("missing projection never computes local wages", () => assert.equal(corePayrollEarnedAmountOrNull(entry), null));
test("stale net or incomplete setup fails closed", () => { assert.equal(corePayrollEarnedAmountOrNull({...entry, netSalaryHalalas: 1, accrualShadow: projection}), null); assert.equal(corePayrollEarnedAmountOrNull({...entry, payrollSetupComplete: false, accrualShadow: projection}), null); });
test("locked projection preserves approved net", () => assert.equal(corePayrollEarnedAmountOrNull({...entry,status:"paid",accrualShadow:{...projection,serviceEvidence:"locked_snapshot",isPartial:false,progressRatio:1,earnedToDateHalalas:87054}}),87054));
