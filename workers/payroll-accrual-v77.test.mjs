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
const {resolvePayrollAccrualServiceEvidence,calculatePayrollAccrualView, payrollEarnedAmountOrNull, payrollAccrualUnavailableReason,generatePayrollEntries, normalizePayrollEntry,previewPayrollEntrySnapshot} = await import("../src/services/CorePayrollService.ts");
assets.deregister();

function accrualFixture(month = "2026-12", overrides = {}) {
    return {
        id: "accrual-test",
        employeeId: "accrual-test",
        payrollMonth: month,
        status: "draft",
        saved: false,
        payrollSetupComplete: true,
        baseSalaryHalalas: 200000,
        allowancesHalalas: 0,
        fixedActualWageHalalas: 200000,
        grossSalaryHalalas: 200000,
        totalDeductionsHalalas: 0,
        netSalaryHalalas: 200000,
        monthlyHours: 240,
        workDays: 30,
        dailyScheduledHours: 8,
        overtimeValueHalalas: 0,
        manualAdditionsHalalas: 0,
        additions: [],
        deductions: [],
        attendanceSummary: {
            attendancePayrollMode: "required",
            attendanceDeductionEligible: true,
            totalScheduledHours: 192,
            hasServiceInMonth: true,
            servicePeriodStart: month + "-01",
            servicePeriodEnd: month + "-31"
        },
        ...overrides
    };
}

function accrualClock(t, date) {
    t.mock.timers.enable({
        apis: ["Date"],
        now: Date.parse(date + "T12:00:00Z")
    });
}

function accrualAttendance(overrides = {}) {
    return {
        ...accrualFixture().attendanceSummary,
        ...overrides
    };
}

test("R119: scheduled hours must not reduce fixed monthly accrual", t => {
    accrualClock(t, "2026-12-28");

    for (const hours of [0, 160, 192, 208, 240]) {
        const result = calculatePayrollAccrualView(
            accrualFixture("2026-12", {
                attendanceSummary: accrualAttendance({
                    totalScheduledHours: hours
                })
            })
        );

        assert.equal(
            result.accruedGrossHalalas,
            174194,
            "Scheduled hours: " + hours
        );
    }
});

test("R119: attendance exempt and required use same wage accrual", t => {
    accrualClock(t, "2026-12-28");

    const required = calculatePayrollAccrualView(
        accrualFixture()
    );

    const exempt = calculatePayrollAccrualView(
        accrualFixture("2026-12", {
            attendanceSummary: accrualAttendance({
                attendancePayrollMode: "exempt",
                attendanceDeductionEligible: false,
                totalScheduledHours: 0
            })
        })
    );

    assert.equal(
        required.accruedGrossHalalas,
        exempt.accruedGrossHalalas
    );
});

test("R119: December financial reproduction with calendar accrual", t => {
    accrualClock(t, "2026-12-28");

    const result = calculatePayrollAccrualView(
        accrualFixture("2026-12", {
            totalDeductionsHalalas: 106279,
            netSalaryHalalas: 93721
        })
    );

    assert.equal(result.accruedGrossHalalas, 174194);
    assert.equal(result.earnedToDateHalalas, 67915);
    assert.equal(result.expectedNetHalalas, 93721);
});

test("R119: first day has zero completed wage accrual", t => {
    accrualClock(t, "2026-12-01");

    const result = calculatePayrollAccrualView(
        accrualFixture()
    );

    assert.equal(result.accruedGrossHalalas, 0);
    assert.equal(result.earnedToDateHalalas, 0);
    assert.equal(result.expectedNetHalalas, 200000);
});

test("R119: future month has projected but no earned wage", t => {
    accrualClock(t, "2026-12-28");

    const result = calculatePayrollAccrualView(
        accrualFixture("2027-01")
    );

    assert.equal(result.accruedGrossHalalas, 0);
    assert.equal(result.earnedToDateHalalas, 0);
    assert.equal(result.expectedNetHalalas, 200000);
});

test("R119: future employment has zero accrued wage", t => {
    accrualClock(t, "2026-12-28");

    const result = calculatePayrollAccrualView(
        accrualFixture("2026-12", {
            attendanceSummary: accrualAttendance({
                servicePeriodStart: "2026-12-30"
            })
        })
    );

    assert.equal(result.accruedGrossHalalas, 0);
    assert.equal(result.earnedToDateHalalas, 0);
});

test("R119: mid-month employment respects service start", t => {
    accrualClock(t, "2026-12-28");

    const result = calculatePayrollAccrualView(
        accrualFixture("2026-12", {
            attendanceSummary: accrualAttendance({
                servicePeriodStart: "2026-12-15"
            })
        })
    );

    assert.equal(result.accruedGrossHalalas, 83871);
});

test("R119: terminated employment respects service end", t => {
    accrualClock(t, "2026-12-28");

    const result = calculatePayrollAccrualView(
        accrualFixture("2026-12", {
            attendanceSummary: accrualAttendance({
                servicePeriodEnd: "2026-12-15"
            })
        })
    );

    assert.equal(result.accruedGrossHalalas, 96774);
});

test("R119: no service means no accrued wage", t => {
    accrualClock(t, "2026-12-28");

    const result = calculatePayrollAccrualView(
        accrualFixture("2026-12", {
            attendanceSummary: accrualAttendance({
                hasServiceInMonth: false
            })
        })
    );

    assert.equal(result.accruedGrossHalalas, 0);
    assert.equal(result.earnedToDateHalalas, 0);
});

test("R119: completed full-service month preserves full wage", t => {
    accrualClock(t, "2027-01-01");

    const result = calculatePayrollAccrualView(
        accrualFixture()
    );

    assert.equal(result.accruedGrossHalalas, 200000);
    assert.equal(result.earnedToDateHalalas, 200000);
});

test("R119: approved and paid snapshots remain unchanged", t => {
    accrualClock(t, "2026-12-15");

    for (const status of ["approved", "paid"]) {
        const result = calculatePayrollAccrualView(
            accrualFixture("2026-12", {
                status,
                totalDeductionsHalalas: 106279,
                netSalaryHalalas: 93721
            })
        );

        assert.equal(result.earnedToDateHalalas, 93721);
        assert.equal(result.expectedNetHalalas, 93721);
        assert.equal(result.isPartial, false);
    }
});

test("R119: calendar month lengths and leap years", t => {
    accrualClock(t, "2026-02-15");

    const cases = [
        ["2026-02", "2026-02-15", 28],
        ["2028-02", "2028-02-15", 29],
        ["2026-04", "2026-04-15", 30],
        ["2026-12", "2026-12-15", 31]
    ];

    for (const [month, date, days] of cases) {
        t.mock.timers.setTime(
            Date.parse(date + "T12:00:00Z")
        );

        const result = calculatePayrollAccrualView(
            accrualFixture(month, {
                attendanceSummary: accrualAttendance({
                    servicePeriodStart: month + "-01",
                    servicePeriodEnd: month + "-" + days
                })
            })
        );

        assert.equal(
            result.accruedGrossHalalas,
            Math.round(200000 * 14 / days),
            month
        );
    }
});


function normalizedAccrualFixture(summary) {
    return normalizePayrollEntry({
        id: "contract-test",
        employeeId: "contract-test",
        employeeName: "Synthetic",
        payrollMonth: "2026-12",
        status: "draft",
        baseSalaryHalalas: 200000,
        allowancesHalalas: 0,
        fixedActualWageHalalas: 200000,
        grossSalaryHalalas: 200000,
        netSalaryHalalas: 200000,
        finalSalaryHalalas: 200000,
        totalDeductionsHalalas: 0,
        workDays: 30,
        monthlyHours: 240,
        overtimeMultiplier: 1.5,
        scheduleSnapshotJson: JSON.stringify({
            payrollSetupComplete: true,
            payrollSetupMissing: [],
            dailyScheduledHours: 8
        }),
        attendanceSummaryJson: JSON.stringify(summary),
        additionsJson: "[]",
        deductionsJson: "[]",
        auditLogJson: "[]"
    });
}

test("R119.4: normalized required attendance preserves service boundaries", t => {
    accrualClock(t, "2026-12-28");

    const entry = normalizedAccrualFixture(
        accrualAttendance({
            servicePeriodStart: "2026-12-15",
            servicePeriodEnd: "2026-12-31",
            hasServiceInMonth: true
        })
    );

    assert.equal(
        entry.attendanceSummary.servicePeriodStart,
        "2026-12-15"
    );

    assert.equal(
        entry.attendanceSummary.servicePeriodEnd,
        "2026-12-31"
    );

    assert.equal(
        entry.attendanceSummary.hasServiceInMonth,
        true
    );

    assert.equal(
        calculatePayrollAccrualView(entry).accruedGrossHalalas,
        83871
    );
});

test("R119.4: exempt attendance preserves service boundaries", t => {
    accrualClock(t, "2026-12-28");

    const entry = normalizedAccrualFixture(
        accrualAttendance({
            attendancePayrollMode: "exempt",
            attendanceDeductionEligible: false,
            servicePeriodStart: "2026-12-15",
            servicePeriodEnd: "2026-12-31",
            hasServiceInMonth: true
        })
    );

    assert.equal(
        entry.attendanceSummary.totalScheduledHours,
        0
    );

    assert.equal(
        entry.attendanceSummary.servicePeriodStart,
        "2026-12-15"
    );

    assert.equal(
        calculatePayrollAccrualView(entry).accruedGrossHalalas,
        83871
    );
});

test("R119.4: normalized no-service snapshot accrues zero", t => {
    accrualClock(t, "2026-12-28");

    const entry = normalizedAccrualFixture(
        accrualAttendance({
            hasServiceInMonth: false,
            servicePeriodStart: null,
            servicePeriodEnd: null
        })
    );

    assert.equal(
        entry.attendanceSummary.hasServiceInMonth,
        false
    );

    assert.equal(
        calculatePayrollAccrualView(entry).earnedToDateHalalas,
        0
    );
});

test("R119.4: normalized invalid service date cannot accrue wage", t => {
    accrualClock(t, "2026-12-28");

    const entry = normalizedAccrualFixture(
        accrualAttendance({
            servicePeriodStart: "2026-12-32"
        })
    );

    assert.equal(
        calculatePayrollAccrualView(entry).accruedGrossHalalas,
        0
    );
});

test("R119.4: reversed service period cannot accrue wage", t => {
    accrualClock(t, "2026-12-28");

    const entry = normalizedAccrualFixture(
        accrualAttendance({
            servicePeriodStart: "2026-12-20",
            servicePeriodEnd: "2026-12-10"
        })
    );

    assert.equal(
        calculatePayrollAccrualView(entry).accruedGrossHalalas,
        0
    );
});


test("R119.4.3: complete service evidence is verified", () => {
    assert.equal(
        resolvePayrollAccrualServiceEvidence(accrualFixture()),
        "verified"
    );
});

test("R119.4.3: missing service summary is unavailable", () => {
    assert.equal(
        resolvePayrollAccrualServiceEvidence(
            accrualFixture("2026-12", {
                attendanceSummary: undefined
            })
        ),
        "unavailable"
    );
});

test("R119.4.3: legacy missing fields are unavailable", () => {
    assert.equal(
        resolvePayrollAccrualServiceEvidence(
            normalizedAccrualFixture({
                totalScheduledHours: 192
            })
        ),
        "unavailable"
    );
});

test("R119.4.3: explicit no service is distinct from missing data", () => {
    assert.equal(
        resolvePayrollAccrualServiceEvidence(
            normalizedAccrualFixture({
                hasServiceInMonth: false,
                servicePeriodStart: null,
                servicePeriodEnd: null
            })
        ),
        "no_service"
    );
});

test("R119.4.3: invalid calendar dates are rejected", () => {
    for (const start of [
        "2026-12-32",
        "2026-02-30",
        "invalid",
        20261201
    ]) {
        assert.equal(
            resolvePayrollAccrualServiceEvidence(
                normalizedAccrualFixture(
                    accrualAttendance({
                        servicePeriodStart: start
                    })
                )
            ),
            "invalid"
        );
    }
});

test("R119.4.3: incomplete service boundaries are unavailable", () => {
    for (const overrides of [
        { servicePeriodStart: null },
        { servicePeriodEnd: null },
        { hasServiceInMonth: undefined }
    ]) {
        assert.equal(
            resolvePayrollAccrualServiceEvidence(
                normalizedAccrualFixture(
                    accrualAttendance(overrides)
                )
            ),
            "unavailable"
        );
    }
});

test("R119.4.3: reversed boundaries are invalid", () => {
    assert.equal(
        resolvePayrollAccrualServiceEvidence(
            normalizedAccrualFixture(
                accrualAttendance({
                    servicePeriodStart: "2026-12-20",
                    servicePeriodEnd: "2026-12-10"
                })
            )
        ),
        "invalid"
    );
});

test("R119.4.3: contradictory no-service evidence is invalid", () => {
    assert.equal(
        resolvePayrollAccrualServiceEvidence(
            normalizedAccrualFixture(
                accrualAttendance({
                    hasServiceInMonth: false
                })
            )
        ),
        "invalid"
    );
});

test("R119.4.3: service outside payroll month is invalid", () => {
    assert.equal(
        resolvePayrollAccrualServiceEvidence(
            normalizedAccrualFixture(
                accrualAttendance({
                    servicePeriodStart: "2027-01-01",
                    servicePeriodEnd: "2027-01-31"
                })
            )
        ),
        "invalid"
    );
});

test("R119.4.3: nonboolean service flag is invalid", () => {
    for (const value of ["true", "false", 1, 0, null]) {
        assert.equal(
            resolvePayrollAccrualServiceEvidence(
                normalizedAccrualFixture(
                    accrualAttendance({
                        hasServiceInMonth: value
                    })
                )
            ),
            "invalid"
        );
    }
});

test("R119.4.3: locked snapshots do not require new service evidence", () => {
    for (const status of ["approved", "paid"]) {
        assert.equal(
            resolvePayrollAccrualServiceEvidence(
                accrualFixture("2026-12", {
                    status,
                    attendanceSummary: undefined
                })
            ),
            "locked_snapshot"
        );
    }
});

test("R119.4.3: invalid payroll month is rejected", () => {
    for (const month of ["2026-13", "0000-12", "invalid"]) {
        assert.equal(
            resolvePayrollAccrualServiceEvidence(
                accrualFixture(month)
            ),
            "invalid"
        );
    }
});


test("R119.4.4: verified service permits accrual", t => {
    accrualClock(t, "2026-12-28");

    const result = calculatePayrollAccrualView(
        accrualFixture()
    );

    assert.equal(result.serviceEvidence, "verified");
    assert.equal(result.accrualAvailable, true);
    assert.equal(result.accruedGrossHalalas, 174194);
});

test("R119.4.4: missing summary cannot produce assumed wage", t => {
    accrualClock(t, "2026-12-28");

    const result = calculatePayrollAccrualView(
        accrualFixture("2026-12", {
            attendanceSummary: undefined
        })
    );

    assert.equal(result.serviceEvidence, "unavailable");
    assert.equal(result.accrualAvailable, false);
    assert.equal(result.accruedGrossHalalas, 0);
    assert.equal(result.earnedToDateHalalas, 0);
});

test("R119.4.4: legacy missing fields are not verified", t => {
    accrualClock(t, "2026-12-28");

    const result = calculatePayrollAccrualView(
        normalizedAccrualFixture({
            totalScheduledHours: 192
        })
    );

    assert.equal(result.serviceEvidence, "unavailable");
    assert.equal(result.accrualAvailable, false);
});

test("R119.4.4: invalid evidence cannot produce accrual", t => {
    accrualClock(t, "2026-12-28");

    const result = calculatePayrollAccrualView(
        accrualFixture("2026-12", {
            attendanceSummary: accrualAttendance({
                servicePeriodStart: "2026-12-32"
            })
        })
    );

    assert.equal(result.serviceEvidence, "invalid");
    assert.equal(result.accrualAvailable, false);
    assert.equal(result.earnedToDateHalalas, 0);
});

test("R119.4.4: confirmed no service is a valid zero", t => {
    accrualClock(t, "2026-12-28");

    const result = calculatePayrollAccrualView(
        accrualFixture("2026-12", {
            attendanceSummary: accrualAttendance({
                hasServiceInMonth: false,
                servicePeriodStart: null,
                servicePeriodEnd: null
            })
        })
    );

    assert.equal(result.serviceEvidence, "no_service");
    assert.equal(result.accrualAvailable, true);
    assert.equal(result.earnedToDateHalalas, 0);
});

test("R119.4.4: incomplete setup cannot produce verified accrual", t => {
    accrualClock(t, "2026-12-28");

    const result = calculatePayrollAccrualView(
        accrualFixture("2026-12", {
            payrollSetupComplete: false
        })
    );

    assert.equal(result.accrualAvailable, false);
    assert.equal(result.earnedToDateHalalas, 0);
});

test("R119.4.4: locked financial records preserve saved values", t => {
    accrualClock(t, "2026-12-28");

    for (const status of ["approved", "paid"]) {
        const result = calculatePayrollAccrualView(
            accrualFixture("2026-12", {
                status,
                attendanceSummary: undefined,
                totalDeductionsHalalas: 106279,
                netSalaryHalalas: 93721
            })
        );

        assert.equal(result.serviceEvidence, "locked_snapshot");
        assert.equal(result.accrualAvailable, true);
        assert.equal(result.earnedToDateHalalas, 93721);
        assert.equal(result.isPartial, false);
    }
});


test("R119.4.10: unavailable wage is null, never financial zero", t => {
    accrualClock(t, "2026-12-28");
    const entry = accrualFixture("2026-12", {
        attendanceSummary: undefined
    });

    assert.equal(payrollEarnedAmountOrNull(entry), null);
    assert.equal(
        payrollAccrualUnavailableReason(entry),
        "بيانات الخدمة غير متاحة"
    );
});

test("R119.4.10: verified wage remains numeric", t => {
    accrualClock(t, "2026-12-28");
    const entry = accrualFixture();

    assert.equal(payrollEarnedAmountOrNull(entry), 174194);
    assert.equal(payrollAccrualUnavailableReason(entry), null);
});

test("R119.4.10: verified zero differs from unavailable", t => {
    accrualClock(t, "2026-12-01");
    const entry = accrualFixture();

    assert.equal(payrollEarnedAmountOrNull(entry), 0);
    assert.equal(payrollAccrualUnavailableReason(entry), null);
});

test("R119.4.10: invalid service boundaries require review", t => {
    accrualClock(t, "2026-12-28");
    const entry = accrualFixture("2026-12", {
        attendanceSummary: accrualAttendance({
            servicePeriodStart: "2026-12-31",
            servicePeriodEnd: "2026-12-01"
        })
    });

    assert.equal(payrollEarnedAmountOrNull(entry), null);
    assert.equal(
        payrollAccrualUnavailableReason(entry),
        "بيانات الخدمة تحتاج مراجعة"
    );
});

test("R119.4.10: incomplete payroll cannot present earned money", t => {
    accrualClock(t, "2026-12-28");
    const entry = accrualFixture("2026-12", {
        payrollSetupComplete: false
    });

    assert.equal(payrollEarnedAmountOrNull(entry), null);
    assert.equal(
        payrollAccrualUnavailableReason(entry),
        "إعداد الراتب غير مكتمل"
    );
});

test("R119.4.10: locked financial values remain available", t => {
    accrualClock(t, "2026-12-28");

    for (const status of ["approved", "paid"]) {
        const entry = accrualFixture("2026-12", {
            status,
            attendanceSummary: undefined,
            netSalaryHalalas: 93721
        });

        assert.equal(payrollEarnedAmountOrNull(entry), 93721);
        assert.equal(payrollAccrualUnavailableReason(entry), null);
    }
});
