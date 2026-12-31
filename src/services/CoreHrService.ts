import { CoreAvailabilityService } from "./CoreAvailabilityService";
// CORE D1 ONLY — do not add Firestore fallback.
import { coreApiRequest } from "./coreApiClient";
import { auth, getAuthSessionGeneration } from "./firebase";
import { buildDateKeysInRange } from "../helpers/hr/workSchedule";
import { normalizeEmployeeIdentityId, normalizeEmployeeIdentityIds } from "../helpers/employeeIdentityId";
import type {
  CoreAbsence,
  CoreAttendanceRecord,
  CoreHrEmployee,
  CoreHrSchedule,
  CoreResolvedShift,
  CoreScheduleException,
  CoreShiftAssignment,
  CoreShiftChangePreview,
  CoreShiftPayrollAdjustment,
  CoreShiftPayrollPeriodLock,
  CoreShiftTemplate,  CoreLeave,
  CoreLeaveBalanceEntry,
  CoreLeaveBalanceMutationResult,
  CoreLeaveBalanceState,
  CoreMyLeaveBalanceState,
  CorePayrollEntry,
  CorePayrollPeriod,
  CorePayrollCarryoverAdjustment,
  CorePayrollHistoricalSettlement,
  CorePayrollRecurringDeduction,
  CorePayrollObligation,
  CorePayrollObligationDeduction,
} from "../types/hrCoreApi";

export type CoreAttendancePolicyPeriod = {
  id: string;
  salon_id: string;
  employee_id: string;
  policy_mode: "required" | "exempt";
  effective_from: string;
  effective_to: string | null;
  reason: string;
  status: "active" | "cancelled";
  version: number;
  created_at: string;
  updated_at: string;
};

export type CoreAttendancePolicyDay = {
  date: string;
  mode: "required" | "exempt";
  reason: string | null;
  policyId: string | null;
  version: number | null;
  source: string;
  effectiveFrom: string | null;
  effectiveTo: string | null;
};

export type CoreAttendancePolicyState = {
  employeeId: string;
  authority: "legacy" | "effective_dated";
  revision: number;
  legacyMode: "required" | "exempt";
  legacyReason: string | null;
  periods: CoreAttendancePolicyPeriod[];
  snapshot: {
    from: string;
    to: string;
    coverage: "required" | "exempt" | "mixed";
    requiredDayCount: number;
    exemptDayCount: number;
    days: CoreAttendancePolicyDay[];
  } | null;
};

export type CoreAttendancePolicyInput = {
  mode: "required" | "exempt";
  effectiveFrom: string;
  effectiveTo: string | null;
  reason: string;
  confirmLegacyAdoption?: boolean;
};

function camel<T>(row: Record<string, unknown>): T {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(row)) {
    out[key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())] = value;
  }
  return out as T;
}

function employeeReconciliation(employeeId: unknown) {
  const value = normalizeEmployeeIdentityId(employeeId);
  return value ? { employeeId: value } : undefined;
}

function normalizeCoreSchedule(row: Record<string, unknown>) {
  const mapped = camel<CoreHrSchedule>(row);
  return {
    ...mapped,
    employeeId: normalizeEmployeeIdentityId(mapped.employeeId),
  };
}

function normalizeCoreEmployee(row: Record<string, unknown>) {
  const mapped = camel<CoreHrEmployee>(row);
  const employment = mapped.employment && typeof mapped.employment === "object"
    ? {
        ...(mapped.employment as Record<string, unknown>),
        employeeId: normalizeEmployeeIdentityId((mapped.employment as Record<string, unknown>).employeeId),
      }
    : mapped.employment;
  return {
    ...mapped,
    id: normalizeEmployeeIdentityId(mapped.id),
    employeeId: normalizeEmployeeIdentityId((mapped as any).employeeId || mapped.id),
    employment,
    schedules: Array.isArray(row.schedules)
      ? row.schedules.map((item) => normalizeCoreSchedule(item as Record<string, unknown>))
      : [],
  };
}

type CoreResolvedShiftRangeResult = {
  dateFrom: string;
  dateTo: string;
  employeesCount: number;
  daysCount: number;
  rows: CoreResolvedShift[];
};

let resolvedShiftRangeCacheEpoch = 0;

function normalizeResolvedShiftEmployeeIds(values: readonly unknown[]) {
  return normalizeEmployeeIdentityIds(values);
}

function invalidateResolvedShiftRangeCache(_employeeId?: string) {
  // Conservatively invalidate all active range reads.
  resolvedShiftRangeCacheEpoch += 1;
  CoreAvailabilityService.invalidate();
}

function assertResolvedShiftRequestSession(
  expectedUser: typeof auth.currentUser,
  expectedGeneration: number
) {
  if (!expectedUser || auth.currentUser !== expectedUser || getAuthSessionGeneration() !== expectedGeneration) {
    throw new Error("core_hr:resolved_shift_session_changed");
  }
}
export type CoreMyEmployeeProfileUpdate = {
  name?: string;
  phone?: string;
  avatarUrl?: string | null;
  bio?: string | null;
};

export type CoreAnnualLeaveRecall = {
  id: string;
  leaveId: string;
  employeeId: string;
  recallDate: string;
  recalledDays: number;
  reason: string;
  status: "active" | "cancelled" | string;
  balanceLedgerEntryId?: string | null;
  reversalLedgerEntryId?: string | null;
  createdAt?: string | null;
  cancelledAt?: string | null;
  cancelReason?: string | null;
};

export type CoreWeeklyRestWorkAssignment = {
  id: string;
  employeeId: string;
  restDate: string;
  startTime: string;
  endTime: string;
  reason: string;
  status: "assigned" | "completed" | "cancelled" | string;
  createdAt?: string | null;
  completedAt?: string | null;
  cancelledAt?: string | null;
  cancelReason?: string | null;
};

export type CoreLeaveRestOverview = {
  employeeId: string;
  annualLeave: Record<string, unknown> & {
    availableDays?: number;
    annualEntitlementDays?: number;
    earnedCurrentServiceYearDays?: number;
    openingBalanceDays?: number;
    usedDays?: number;
    reversedDays?: number;
    serviceYearStart?: string | null;
    serviceYearEnd?: string | null;
    startDate?: string | null;
    accruedDays?: number;
    reviewRequired?: boolean;
    reviewReason?: string | null;
  };
  annualLeaveRecalls: CoreAnnualLeaveRecall[];
  weeklyRest: {
    dueMinutes: number;
    dueDays: number;
    historicalOpening?: {
      id?: string;
      minutes?: number;
      days?: number;
      effectiveDate?: string | null;
      sourceReference?: string | null;
      reason?: string | null;
      createdAt?: string | null;
    } | null;
    assignments: CoreWeeklyRestWorkAssignment[];
    events: Array<Record<string, unknown>>;
  };
};

function camelRecord(
  value: unknown
): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return camel<Record<string, unknown>>(value as Record<string, unknown>);
}

function normalizeEmployeeAccountState(value: unknown): string {
  const status = String(value ?? "").trim().toLowerCase();

  return [
    "active",
    "disabled",
    "pending",
    "deleted",
    "unlinked",
  ].includes(status) ? status : "unknown";
}

export interface CoreHistoricalPayrollAmounts {
  baseSalaryHalalas: number;
  housingAllowanceHalalas: number;
  transportationAllowanceHalalas: number;
  otherAllowancesHalalas: number;
}

export interface CoreHistoricalPayrollSettings
  extends CoreHistoricalPayrollAmounts {
  salonId: string;
  employeeId: string;
  payrollMonth: string;
  revision: number;
  correctionReason: string;
  createdByUid: string;
  updatedByUid: string;
  createdAt: string;
  updatedAt: string;
}

export interface CoreHistoricalPayrollSettingsResult {
  settings: CoreHistoricalPayrollSettings | null;
  revision: number;
}

export interface CoreHistoricalPayrollSettingsInput {
  employeeId: string;
  payrollMonth: string;
  expectedRevision: number;
  amounts: CoreHistoricalPayrollAmounts;
  correctionReason: string;
}

type HistoricalPayrollWireResult = {
  settings: Record<string, unknown> | null;
  revision: number;
};

function normalizeHistoricalPayrollSettingsResult(
  result: HistoricalPayrollWireResult,
  employeeId: string,
  payrollMonth: string
): CoreHistoricalPayrollSettingsResult {
  if (
    !result ||
    !Number.isSafeInteger(result.revision) ||
    result.revision < 0
  ) {
    throw new Error("core_payroll:historical_revision_invalid");
  }

  if (result.settings === null) {
    if (result.revision !== 0) {
      throw new Error("core_payroll:historical_revision_invalid");
    }

    return { settings: null, revision: 0 };
  }

  if (
    !result.settings ||
    typeof result.settings !== "object" ||
    Array.isArray(result.settings)
  ) {
    throw new Error("core_payroll:historical_settings_invalid");
  }

  const row = result.settings;

  const settings: CoreHistoricalPayrollSettings = {
    salonId: row.salon_id as string,
    employeeId: row.employee_id as string,
    payrollMonth: row.payroll_month as string,
    revision: row.revision as number,
    baseSalaryHalalas: row.base_salary_halalas as number,
    housingAllowanceHalalas: row.housing_allowance_halalas as number,
    transportationAllowanceHalalas:
      row.transportation_allowance_halalas as number,
    otherAllowancesHalalas: row.other_allowances_halalas as number,
    correctionReason: row.correction_reason as string,
    createdByUid: row.created_by_uid as string,
    updatedByUid: row.updated_by_uid as string,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };

  if (
    typeof settings.salonId !== "string" ||
    !settings.salonId.trim() ||
    settings.employeeId !== employeeId ||
    settings.payrollMonth !== payrollMonth
  ) {
    throw new Error("core_payroll:historical_identity_mismatch");
  }

  if (
    result.revision < 1 ||
    settings.revision !== result.revision
  ) {
    throw new Error("core_payroll:historical_revision_invalid");
  }

  const amounts = [
    settings.baseSalaryHalalas,
    settings.housingAllowanceHalalas,
    settings.transportationAllowanceHalalas,
    settings.otherAllowancesHalalas,
  ];

  if (
    amounts.some(
      (value) => !Number.isSafeInteger(value) || value < 0
    ) ||
    settings.baseSalaryHalalas <= 0 ||
    !Number.isSafeInteger(
      amounts.reduce((sum, value) => sum + value, 0)
    )
  ) {
    throw new Error("core_payroll:historical_salary_invalid");
  }

  if (
    typeof settings.correctionReason !== "string" ||
    settings.correctionReason.trim().length < 5 ||
    settings.correctionReason.trim().length > 1000
  ) {
    throw new Error("core_payroll:historical_reason_required");
  }

  return {
    settings,
    revision: result.revision,
  };
}

export type PayrollCollection = {
  id: string; title: string; status: string; payroll: number; external: number;
  agreement: string; principal: number; remaining: number;
  months: Array<{
    month: string; bank: number; salary: number; remaining: number;
    history: Array<{id: string; amount: number; ref: string; received: string; reason: string | null}>;
  }>;
};

export const CoreHrService = {
  listCollections(employeeId: string) {
    return coreApiRequest<PayrollCollection[]>("/api/core/hr/payroll-collections", { query: { employeeId } });
  },
  postCollection(body: Record<string, unknown>) {
    return coreApiRequest<unknown>("/api/core/hr/payroll-collections", { method: "POST", body });
  },
  async getHistoricalPayrollSettings(input: {
    employeeId: string;
    payrollMonth: string;
  }): Promise<CoreHistoricalPayrollSettingsResult> {
    const result = await coreApiRequest<HistoricalPayrollWireResult>(
      "/api/core/hr/payroll-historical-settings",
      {
        method: "GET",
        query: {
          employeeId: input.employeeId,
          payrollMonth: input.payrollMonth,
        },
      }
    );

    return normalizeHistoricalPayrollSettingsResult(
      result,
      input.employeeId,
      input.payrollMonth
    );
  },

  async saveHistoricalPayrollSettings(
    input: CoreHistoricalPayrollSettingsInput
  ): Promise<CoreHistoricalPayrollSettingsResult> {
    const result = await coreApiRequest<HistoricalPayrollWireResult>(
      "/api/core/hr/payroll-historical-settings",
      {
        method: "POST",
        body: {
          employeeId: input.employeeId,
          payrollMonth: input.payrollMonth,
          expectedRevision: input.expectedRevision,
          amounts: {
            base_salary_halalas:
              input.amounts.baseSalaryHalalas,
            housing_allowance_halalas:
              input.amounts.housingAllowanceHalalas,
            transportation_allowance_halalas:
              input.amounts.transportationAllowanceHalalas,
            other_allowances_halalas:
              input.amounts.otherAllowancesHalalas,
          },
          correctionReason: input.correctionReason,
        },
      }
    );

    const normalized = normalizeHistoricalPayrollSettingsResult(
      result,
      input.employeeId,
      input.payrollMonth
    );

    if (
      !normalized.settings ||
      normalized.revision !== input.expectedRevision + 1
    ) {
      throw new Error("core_payroll:historical_revision_invalid");
    }

    return normalized;
  },


  async listEmployees(query: { search?: string; status?: string } = {}) {
    const rows = await coreApiRequest<Record<string, unknown>[]>("/api/core/hr/employees", { query });
    return rows.map(row => ({
      ...normalizeCoreEmployee(row),
      accountStatus: normalizeEmployeeAccountState(
        row.account_status
      ),
    }));
  },
  async getEmployee(id: string) {
    const employeeId = normalizeEmployeeIdentityId(id);
    const row = await coreApiRequest<Record<string, unknown>>(`/api/core/hr/employees/${encodeURIComponent(employeeId)}`);
    return {
      ...normalizeCoreEmployee(row),
      accountStatus: normalizeEmployeeAccountState(
        row.account_status
      ),
    };
  },
  async getMyEmployeeProfile() {
    const row = await coreApiRequest<Record<string, unknown>>(
      "/api/core/hr/employee-profile/mine"
    );
    return normalizeCoreEmployee(row);
  },
  async saveMyEmployeeProfile(input: CoreMyEmployeeProfileUpdate) {
    const row = await coreApiRequest<Record<string, unknown>>(
      "/api/core/hr/employee-profile/mine",
      { method: "PATCH", body: input as Record<string, unknown> }
    );
    return normalizeCoreEmployee(row);
  },
  async saveEmployee(input: Record<string, unknown>) {
    const id = String(input.id || "").trim();
    const hrInput: Record<string, unknown> = { ...input };

    const reconciliationEmployeeId = String(
      input.id ||
      input.employeeId ||
      input.firebaseUid ||
      ""
    ).trim();

    const row = await coreApiRequest<Record<string, unknown>>(
      id
        ? `/api/core/hr/employees/${encodeURIComponent(id)}`
        : "/api/core/hr/employees",
      {
        method: id ? "PATCH" : "POST",
        body: hrInput,
        reconciliation:
          employeeReconciliation(
            reconciliationEmployeeId
          ),
      }
    );
    return camel<CoreHrEmployee>(row);
  },
  async offboardEmployee(employeeId: string, input: { endDate: string; reason: string }) {
    const row = await coreApiRequest<Record<string, unknown>>(
      `/api/core/hr/employees/${encodeURIComponent(employeeId)}/offboard`,
      {
        method: "POST",
        body: input,
        reconciliation:
          employeeReconciliation(employeeId),
      }
    );
    invalidateResolvedShiftRangeCache(employeeId);
    return camel<Record<string, unknown>>(row);
  },
  async replaceSchedules(employeeId: string, schedules: CoreHrSchedule[]) {
    const row = await coreApiRequest<Record<string, unknown>>(
      `/api/core/hr/employees/${encodeURIComponent(employeeId)}/schedules`,
      {
        method: "PUT",
        body: { schedules },
        reconciliation:
          employeeReconciliation(employeeId),
      }
    );
    invalidateResolvedShiftRangeCache(employeeId);
    return camel<CoreHrEmployee>(row);
  },
  async getMyAttendancePolicy(query: {
    dateFrom: string;
    dateTo: string;
  }) {
    return coreApiRequest<{
      employeeId: string;
      revision: number;
      dateFrom: string;
      dateTo: string;
      days: Array<{
        date: string;
        mode: "required" | "exempt";
      }>;
    }>(
      "/api/core/hr/employee-portal/attendance-policy",
      { query }
    );
  },

  async getAttendancePolicy(
    employeeId: string,
    query: { dateFrom?: string; dateTo?: string } = {}
  ) {
    return coreApiRequest<CoreAttendancePolicyState>(
      `/api/core/hr/employees/${encodeURIComponent(employeeId)}/attendance-policy`,
      { query }
    );
  },

  async createAttendancePolicy(
    employeeId: string,
    input: CoreAttendancePolicyInput
  ) {
    const row = await coreApiRequest<CoreAttendancePolicyPeriod>(
      `/api/core/hr/employees/${encodeURIComponent(employeeId)}/attendance-policy`,
      { method: "POST", body: input }
    );

    invalidateResolvedShiftRangeCache(employeeId);

    return row;
  },

  async updateAttendancePolicy(
    employeeId: string,
    policyId: string,
    input: Partial<CoreAttendancePolicyInput> & { version: number }
  ) {
    const row = await coreApiRequest<CoreAttendancePolicyPeriod>(
      `/api/core/hr/employees/${encodeURIComponent(employeeId)}/attendance-policy/${encodeURIComponent(policyId)}`,
      { method: "PATCH", body: input }
    );

    invalidateResolvedShiftRangeCache(employeeId);

    return row;
  },

  async cancelAttendancePolicy(
    employeeId: string,
    policyId: string,
    input: { version: number; reason: string }
  ) {
    const row = await coreApiRequest<CoreAttendancePolicyPeriod>(
      `/api/core/hr/employees/${encodeURIComponent(employeeId)}/attendance-policy/${encodeURIComponent(policyId)}`,
      { method: "DELETE", body: input }
    );

    invalidateResolvedShiftRangeCache(employeeId);

    return row;
  },

  async listShiftTemplates(query: { active?: "all" } = {}) {
    const rows = await coreApiRequest<Record<string, unknown>[]>("/api/core/hr/shift-templates", { query });
    return rows.map((row) => camel<CoreShiftTemplate>(row));
  },
  async saveShiftTemplate(input: Partial<CoreShiftTemplate> & { name: string; reason?: string }) {
    const id = String(input.id || "").trim();
    const row = await coreApiRequest<Record<string, unknown>>(id ? `/api/core/hr/shift-templates/${encodeURIComponent(id)}` : "/api/core/hr/shift-templates", {
      method: id ? "PATCH" : "POST",
      body: input,
    });
    // A template edit can affect every employee assigned to it.
    invalidateResolvedShiftRangeCache();
    return camel<CoreShiftTemplate>(row);
  },
  async listShiftAssignments(query: { employeeId?: string } = {}) {
    const rows = await coreApiRequest<Record<string, unknown>[]>("/api/core/hr/shift-assignments", { query });
    return rows.map((row) => camel<CoreShiftAssignment>(row));
  },
  async createShiftAssignment(input: Record<string, unknown>) {
    const row = camel<CoreShiftAssignment>(await coreApiRequest<Record<string, unknown>>("/api/core/hr/shift-assignments", { method: "POST", body: input }));
    invalidateResolvedShiftRangeCache(String(row.employeeId || input.employeeId || ""));
    return row;
  },
  async updateShiftAssignment(id: string, input: Record<string, unknown>) {
    const row = camel<CoreShiftAssignment>(await coreApiRequest<Record<string, unknown>>(`/api/core/hr/shift-assignments/${encodeURIComponent(id)}`, { method: "PATCH", body: input }));
    invalidateResolvedShiftRangeCache(String(row.employeeId || input.employeeId || ""));
    return row;
  },
  async cancelShiftAssignment(id: string, reason: string, options: Record<string, unknown> = {}) {
    const row = camel<CoreShiftAssignment>(await coreApiRequest<Record<string, unknown>>(`/api/core/hr/shift-assignments/${encodeURIComponent(id)}`, { method: "DELETE", body: { reason, ...options } }));
    invalidateResolvedShiftRangeCache(String(row.employeeId || ""));
    return row;
  },
  async listScheduleExceptions(query: { employeeId?: string } = {}) {
    const rows = await coreApiRequest<Record<string, unknown>[]>("/api/core/hr/schedule-exceptions", { query });
    return rows.map((row) => camel<CoreScheduleException>(row));
  },
  async createScheduleException(input: Record<string, unknown>) {
    const row = camel<CoreScheduleException>(await coreApiRequest<Record<string, unknown>>("/api/core/hr/schedule-exceptions", { method: "POST", body: input }));
    invalidateResolvedShiftRangeCache(String(row.employeeId || input.employeeId || ""));
    return row;
  },
  async updateScheduleException(
    id: string,
    input: Record<string, unknown>,
    reconciliationEmployeeId?: string
  ) {
    const employeeId = String(
      reconciliationEmployeeId ||
      input.employeeId ||
      ""
    ).trim();

    const row = camel<CoreScheduleException>(
      await coreApiRequest<Record<string, unknown>>(
        `/api/core/hr/schedule-exceptions/${encodeURIComponent(id)}`,
        {
          method: "PATCH",
          body: input,
          reconciliation:
            employeeReconciliation(employeeId),
        }
      )
    );

    invalidateResolvedShiftRangeCache(
      String(row.employeeId || employeeId || "")
    );

    return row;
  },

  async syncWorkingHourScheduleExceptions(input: {
    employeeId: string;
    expectedOverrides: Array<Record<string, unknown>>;
    desiredOverrides: Array<Record<string, unknown>>;
  }) {
    const payload =
      await coreApiRequest<Record<string, unknown>>(
        "/api/core/hr/schedule-exceptions/working-hours-sync",
        {
          method: "PUT",
          body: input,
        }
      );

    invalidateResolvedShiftRangeCache(input.employeeId);

    return {
      employeeId:
        String(
          payload.employee_id ||
          payload.employeeId ||
          input.employeeId
        ),

      changed:
        payload.changed === true,

      createdCount:
        Number(
          payload.created_count ||
          payload.createdCount ||
          0
        ),

      cancelledCount:
        Number(
          payload.cancelled_count ||
          payload.cancelledCount ||
          0
        ),

      rows:
        Array.isArray(
          payload.rows
        )
          ? payload.rows.map(
              (row) =>
                camel<CoreScheduleException>(
                  row as Record<string, unknown>
                )
            )
          : [],

      overrides:
        Array.isArray(
          payload.overrides
        )
          ? payload.overrides
          : [],
    };
  },
  async resolveEmployeeShift(employeeId: string, date: string) {
    const row = await coreApiRequest<Record<string, unknown>>(`/api/core/hr/employees/${encodeURIComponent(employeeId)}/resolved-shift`, { query: { date } });
    return camel<CoreResolvedShift>(row);
  },

  async resolveMyShiftsRange(input: {
    dateFrom: string;
    dateTo: string;
  }): Promise<CoreResolvedShiftRangeResult> {
    const payload =
      await coreApiRequest<
        Record<string, unknown>
      >(
        "/api/core/hr/employee-portal/resolved-shifts",
        {
          query: {
            dateFrom:
              input.dateFrom,
            dateTo:
              input.dateTo,
          },
        }
      );

    const expectedDates = new Set(buildDateKeysInRange(input.dateFrom, input.dateTo));
    const dateFrom = payload?.date_from ?? payload?.dateFrom;
    const dateTo = payload?.date_to ?? payload?.dateTo;
    if (
      !Array.isArray(payload?.rows) || !expectedDates.size ||
      dateFrom !== input.dateFrom || dateTo !== input.dateTo ||
      (payload.employees_count ?? payload.employeesCount) !== 1 ||
      (payload.days_count ?? payload.daysCount) !== expectedDates.size
    ) throw new Error("core_hr:resolved_shift_scope_mismatch");

    const employees = new Set<string>();
    const rows = payload.rows.map(raw => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error("core_hr:invalid_resolved_shift_row");
      }
      const row = camel<CoreResolvedShift>(raw);
      if (!row.employeeId || !expectedDates.delete(row.date)) {
        throw new Error("core_hr:resolved_shift_row_scope_mismatch");
      }
      employees.add(row.employeeId);
      return row;
    });
    if (employees.size !== 1 || expectedDates.size) {
      throw new Error("core_hr:resolved_shift_incomplete_result");
    }
    return { dateFrom, dateTo, employeesCount: 1, daysCount: rows.length, rows };
  },

  async resolveEmployeeShiftsBatch(input: {
    employeeIds: string[];
    dateFrom: string;
    dateTo: string;
  }) {
    const payload = await coreApiRequest<Record<string, unknown>>(
      "/api/core/hr/resolved-shifts/batch",
      {
        method: "POST",
        body: {
          employeeIds: input.employeeIds,
          dateFrom: input.dateFrom,
          dateTo: input.dateTo,
        },
      }
    );

    if (!payload || !Array.isArray(payload.rows)) {
      throw new Error("core_hr:invalid_resolved_shift_rows");
    }

    const dateFrom = payload.date_from ?? payload.dateFrom;
    const dateTo = payload.date_to ?? payload.dateTo;
    const employeesCount = payload.employees_count ?? payload.employeesCount;
    const daysCount = payload.days_count ?? payload.daysCount;

    const expectedIds = new Set(input.employeeIds);
    const expectedDates = new Set(
      buildDateKeysInRange(input.dateFrom, input.dateTo)
    );

    if (
      dateFrom !== input.dateFrom ||
      dateTo !== input.dateTo ||
      employeesCount !== expectedIds.size ||
      daysCount !== expectedDates.size
    ) {
      throw new Error("core_hr:resolved_shift_scope_mismatch");
    }

    const rows = payload.rows.map((raw) => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new Error("core_hr:invalid_resolved_shift_row");
      }

      return camel<CoreResolvedShift>(
        raw as Record<string, unknown>
      );
    });

    const seen = new Set<string>();

    for (const row of rows) {
      const evidence = row as unknown as Record<string, unknown>;
      const employeeId = evidence.employeeId;
      const date = evidence.date ?? evidence.workDate;

      if (
        typeof employeeId !== "string" ||
        typeof date !== "string" ||
        !expectedIds.has(employeeId) ||
        !expectedDates.has(date)
      ) {
        throw new Error("core_hr:resolved_shift_row_scope_mismatch");
      }

      const key = JSON.stringify([employeeId, date]);

      if (seen.has(key)) {
        throw new Error("core_hr:resolved_shift_duplicate_row");
      }

      seen.add(key);
    }

    if (seen.size !== expectedIds.size * expectedDates.size) {
      throw new Error("core_hr:resolved_shift_incomplete_result");
    }

    return {
      dateFrom,
      dateTo,
      employeesCount,
      daysCount,
      rows,
    };
  },
  async resolveEmployeeShiftsRange(input: {
    employeeIds: string[];
    dateFrom: string;
    dateTo: string;
  }): Promise<CoreResolvedShiftRangeResult> {
    const employeeIds =
      normalizeResolvedShiftEmployeeIds(
        input.employeeIds
      );

    const dateKeys =
      buildDateKeysInRange(
        input.dateFrom,
        input.dateTo
      );

    if (!dateKeys.length) {
      throw new Error(
        "core_hr:invalid_resolved_shift_range"
      );
    }

    const dateFrom = dateKeys[0];
    const dateTo =
      dateKeys[dateKeys.length - 1];

    if (!employeeIds.length) {
      return {
        dateFrom,
        dateTo,
        employeesCount: 0,
        daysCount: dateKeys.length,
        rows: [] as CoreResolvedShift[],
      };
    }

    const expectedUser = auth.currentUser;
    const expectedGeneration = getAuthSessionGeneration();
    assertResolvedShiftRequestSession(expectedUser, expectedGeneration);

    const requestEpoch = resolvedShiftRangeCacheEpoch;

    const assertCurrentRange = () => {
      assertResolvedShiftRequestSession(expectedUser, expectedGeneration);

      if (requestEpoch !== resolvedShiftRangeCacheEpoch) {
        throw new Error("core_hr:resolved_shift_range_invalidated");
      }
    };

    const promise = (async () => {
      const rows: CoreResolvedShift[] = [];

      /*
       * Core Worker hard limits:
       * - maximum 100 employees/request
       * - maximum 62 days/request
       * - maximum 5000 employee-days/request
       *
       * Keep this orchestration here so consumers never
       * implement their own scheduling batch policy.
       */
      for (
        let dateOffset = 0;
        dateOffset < dateKeys.length;
        dateOffset += 62
      ) {
        assertCurrentRange();

        const rangeKeys =
          dateKeys.slice(
            dateOffset,
            dateOffset + 62
          );

        const employeeChunkSize =
          Math.max(
            1,
            Math.min(
              100,
              Math.floor(
                5000 /
                  rangeKeys.length
              )
            )
          );

        const batches = [];

        for (
          let employeeOffset = 0;
          employeeOffset <
          employeeIds.length;
          employeeOffset +=
            employeeChunkSize
        ) {
          assertCurrentRange();

          batches.push(
            CoreHrService.resolveEmployeeShiftsBatch({
              employeeIds:
                employeeIds.slice(
                  employeeOffset,
                  employeeOffset +
                    employeeChunkSize
                ),
              dateFrom:
                rangeKeys[0],
              dateTo:
                rangeKeys[
                  rangeKeys.length - 1
                ],
            })
          );
        }

        const resolved =
          await Promise.all(
            batches
          );

        assertCurrentRange();

        rows.push(
          ...resolved.flatMap(
            (batch) =>
              batch.rows
          )
        );
      }

      const result: CoreResolvedShiftRangeResult = {
        dateFrom,
        dateTo,
        employeesCount:
          employeeIds.length,
        daysCount:
          dateKeys.length,
        rows,
      };

      assertCurrentRange();

      return result;
    })();

    return await promise;
  },

  invalidateResolvedShiftRangeCache(employeeId?: string) {
    invalidateResolvedShiftRangeCache(employeeId);
  },

  async previewShiftChange(input: Record<string, unknown>) {
    return camel<CoreShiftChangePreview>(await coreApiRequest<Record<string, unknown>>("/api/core/hr/shift-change-preview", { method: "POST", body: input }));
  },
  async listShiftPayrollAdjustments(query: { employeeId?: string } = {}) {
    const rows = await coreApiRequest<Record<string, unknown>[]>("/api/core/hr/shift-payroll-adjustments", { query });
    return rows.map((row) => camel<CoreShiftPayrollAdjustment>(row));
  },
  async listShiftPayrollPeriodLocks(query: { from?: string; to?: string } = {}) {
    const rows = await coreApiRequest<Record<string, unknown>[]>("/api/core/hr/shift-payroll-period-locks", { query });
    return rows.map((row) => camel<CoreShiftPayrollPeriodLock>(row));
  },
  async saveShiftPayrollPeriodLock(input: Record<string, unknown>) {
    return camel<CoreShiftPayrollPeriodLock>(await coreApiRequest<Record<string, unknown>>("/api/core/hr/shift-payroll-period-locks", { method: "POST", body: input }));
  },
  async listAttendance(query: { employeeId?: string; date?: string } = {}) {
    const rows = await coreApiRequest<Record<string, unknown>[]>("/api/core/hr/attendance", { query });
    return rows.map((row) => camel<CoreAttendanceRecord>(row));
  },
  async listMyLeaves(
    query: {
      status?: string;
    } = {}
  ) {
    const rows =
      await coreApiRequest<
        Record<string, unknown>[]
      >(
        "/api/core/hr/employee-portal/leaves",
        {
          query,
        }
      );

    return rows.map(
      (row) =>
        camel<CoreLeave>(row)
    );
  },
  async listLeaves(query: { employeeId?: string; status?: string } = {}) {
    const rows = await coreApiRequest<Record<string, unknown>[]>("/api/core/hr/leaves", { query });
    return rows.map((row) => camel<CoreLeave>(row));
  },
  async registerAdminDirectLeave(input: {
    operationId: string;
    employeeId: string;
    leaveType: string;
    startDate: string;
    endDate: string;
    reason: string;
    manualLeavePolicy?: {
      deductFromBalance: boolean;
      affectsPayroll: boolean;
    };
  }) {
    const result = camel<CoreLeave>(
      await coreApiRequest<Record<string, unknown>>(
        "/api/core/hr/leaves",
        {
          method: "POST",
          body: {
            ...input,
            source: "admin_direct",
            durationKind: "full_day",
          },
        }
      )
    );

    invalidateResolvedShiftRangeCache(input.employeeId);

    return result;
  },

  async createLeave(input: Record<string, unknown>) {
    const result = camel<CoreLeave>(await coreApiRequest<Record<string, unknown>>("/api/core/hr/leaves", { method: "POST", body: input }));
    invalidateResolvedShiftRangeCache();
    return result;
  },
  async decideLeave(id: string, status: "approved" | "rejected", hrNote?: string) {
    const action = status === "approved" ? "approve" : "reject";
    const result = camel<CoreLeave>(await coreApiRequest<Record<string, unknown>>(`/api/core/hr/leaves/${encodeURIComponent(id)}/${action}`, { method: "POST", body: { hrNote } }));
    invalidateResolvedShiftRangeCache();
    return result;
  },

  async getLeaveRestOverview(employeeId: string): Promise<CoreLeaveRestOverview> {
    const payload = await coreApiRequest<Record<string, unknown>>(
      `/api/core/hr/employees/${encodeURIComponent(employeeId)}/leave-rest-overview`
    );
    const weeklyRestRaw = (
      payload.weekly_rest ||
      payload.weeklyRest ||
      {}
    ) as Record<string, unknown>;
    const recallsRaw = (
      payload.annual_leave_recalls ||
      payload.annualLeaveRecalls ||
      []
    ) as unknown[];
    const assignmentsRaw = (
      weeklyRestRaw.assignments ||
      []
    ) as unknown[];
    const eventsRaw = (
      weeklyRestRaw.events ||
      []
    ) as unknown[];

    const historicalOpeningRaw =
      weeklyRestRaw.historical_opening ||
      weeklyRestRaw.historicalOpening ||
      null;

    return {
      employeeId: String(
        payload.employee_id ||
        payload.employeeId ||
        employeeId
      ),
      annualLeave: camelRecord(
        payload.annual_leave ||
        payload.annualLeave
      ) as CoreLeaveRestOverview["annualLeave"],
      annualLeaveRecalls: recallsRaw
        .filter((row) => row && typeof row === "object")
        .map((row) =>
          camel<CoreAnnualLeaveRecall>(
            row as Record<string, unknown>
          )
        ),
      weeklyRest: {
        dueMinutes: Number(
          weeklyRestRaw.due_minutes ??
          weeklyRestRaw.dueMinutes ??
          0
        ),
        dueDays: Number(
          weeklyRestRaw.due_days ??
          weeklyRestRaw.dueDays ??
          0
        ),
        historicalOpening:
          historicalOpeningRaw &&
          typeof historicalOpeningRaw === "object" &&
          !Array.isArray(
            historicalOpeningRaw
          )
            ? camelRecord(
                historicalOpeningRaw
              ) as CoreLeaveRestOverview[
                "weeklyRest"
              ]["historicalOpening"]
            : null,
        assignments: assignmentsRaw
          .filter((row) => row && typeof row === "object")
          .map((row) =>
            camel<CoreWeeklyRestWorkAssignment>(
              row as Record<string, unknown>
            )
          ),
        events: eventsRaw
          .filter((row) => row && typeof row === "object")
          .map((row) =>
            camelRecord(row)
          ),
      },
    };
  },

  async setAnnualLeaveOpeningBalance(
    employeeId: string,
    input: {
      historicalUsedDays: number;
      effectiveDate: string;
      reason: string;
      operationId: string;
    }
  ) {
    return coreApiRequest<Record<string, unknown>>(
      `/api/core/hr/employees/${encodeURIComponent(employeeId)}/leave-balance/opening-balance`,
      {
        method: "POST",
        body: input,
      }
    );
  },

  async adjustAnnualLeaveBalance(
    employeeId: string,
    input: {
      action: "add" | "deduct";
      days: number;
      effectiveDate: string;
      reason: string;
      operationId: string;
    }
  ) {
    const payload = await coreApiRequest<Record<string, unknown>>(
      `/api/core/hr/employees/${encodeURIComponent(
        employeeId
      )}/annual-leave/adjustments`,
      {
        method: "POST",
        body: input,
      }
    );

    return {
      entry: camelRecord(
        (payload.entry || {}) as Record<string, unknown>
      ),
      state: camelRecord(
        (payload.state || {}) as Record<string, unknown>
      ),
      idempotent: Boolean(payload.idempotent),
    };
  },
  async adjustWeeklyRestBalance(
    employeeId: string,
    input: {
      action: "credit" | "debit";
      days: number;
      effectiveDate: string;
      reason: string;
      operationId: string;
    }
  ) {
    const payload = await coreApiRequest<Record<string, unknown>>(
      `/api/core/hr/employees/${encodeURIComponent(
        employeeId
      )}/weekly-rest/adjustments`,
      {
        method: "POST",
        body: input,
      }
    );

    return {
      entry: camelRecord(
        (payload.entry || {}) as Record<string, unknown>
      ),
      state: camelRecord(
        (payload.state || {}) as Record<string, unknown>
      ),
      idempotent: Boolean(payload.idempotent),
    };
  },
  async setHistoricalWeeklyRestOpeningBalance(
    employeeId: string,
    input: {
      days: number;
      effectiveDate: string;
      reason: string;
    }
  ) {
    const payload =
      await coreApiRequest<
        Record<string, unknown>
      >(
        `/api/core/hr/employees/${encodeURIComponent(
          employeeId
        )}/weekly-rest/opening-balance`,
        {
          method: "POST",
          body: input,
        }
      );

    return {
      entry: camelRecord(
        payload.entry
      ),
      state: camelRecord(
        payload.state
      ),
      idempotent:
        payload.idempotent === true,
    };
  },

  async createAnnualLeaveRecall(
    leaveId: string,
    input: {
      recallDate: string;
      reason: string;
    }
  ) {
    const payload = await coreApiRequest<Record<string, unknown>>(
      `/api/core/hr/leaves/${encodeURIComponent(leaveId)}/recalls`,
      {
        method: "POST",
        body: input,
      }
    );
    invalidateResolvedShiftRangeCache();
    return {
      recall: camel<CoreAnnualLeaveRecall>(
        (payload.recall || {}) as Record<string, unknown>
      ),
      state: camelRecord(payload.state),
      idempotent: payload.idempotent === true,
    };
  },

  async cancelAnnualLeaveRecall(
    leaveId: string,
    recallId: string,
    reason: string
  ) {
    const payload = await coreApiRequest<Record<string, unknown>>(
      `/api/core/hr/leaves/${encodeURIComponent(leaveId)}/recalls/${encodeURIComponent(recallId)}/cancel`,
      {
        method: "POST",
        body: { reason },
      }
    );
    invalidateResolvedShiftRangeCache();
    return {
      recall: camel<CoreAnnualLeaveRecall>(
        (payload.recall || {}) as Record<string, unknown>
      ),
      state: camelRecord(payload.state),
      idempotent: payload.idempotent === true,
    };
  },

  async listWeeklyRestRescheduling(
    employeeId: string,
    query: {
      from?: string;
      to?: string;
      status?: "active" | "cancelled";
    } = {}
  ): Promise<CoreWeeklyRestRescheduling[]> {
    const payload = await coreApiRequest<unknown>(
      "/api/core/hr/weekly-rest/rescheduling",
      {
        query: {
          ...query,
          employeeId,
        },
      }
    );

    if (!Array.isArray(payload)) {
      throw new Error(
        "core_weekly_rest_rescheduling:invalid_list_response"
      );
    }

    return payload.map(row =>
      parseWeeklyRestRescheduling(
        row,
        employeeId
      )
    );
  },

  async createWeeklyRestRescheduling(
    input: CoreWeeklyRestReschedulingInput
  ): Promise<CoreWeeklyRestReschedulingResult> {
    const payload = await coreApiRequest<Record<string, unknown>>(
      "/api/core/hr/weekly-rest/rescheduling",
      {
        method: "POST",
        body: { ...input },
      }
    );

    invalidateResolvedShiftRangeCache(input.employeeId);

    const result = parseWeeklyRestReschedulingResult(
      payload,
      input.employeeId,
      input.id,
      "active"
    );

    if (
      result.operation.originalRestDate !== input.originalRestDate ||
      result.operation.replacementRestDate !== input.replacementRestDate ||
      result.operation.workStartTime !== input.startTime ||
      result.operation.workEndTime !== input.endTime
    ) {
      throw new Error(
        "core_weekly_rest_rescheduling:response_evidence_mismatch"
      );
    }

    return result;
  },

  async cancelWeeklyRestRescheduling(
    operationId: string,
    employeeId: string,
    reason: string
  ): Promise<CoreWeeklyRestReschedulingResult> {
    const payload = await coreApiRequest<Record<string, unknown>>(
      `/api/core/hr/weekly-rest/rescheduling/${encodeURIComponent(operationId)}/cancel`,
      {
        method: "POST",
        body: {
          employeeId,
          reason,
        },
      }
    );

    invalidateResolvedShiftRangeCache(employeeId);

    return parseWeeklyRestReschedulingResult(
      payload,
      employeeId,
      operationId,
      "cancelled"
    );
  },

  async createWeeklyRestWorkAssignment(input: {
    id?: string;
    employeeId: string;
    restDate: string;
    startTime: string;
    endTime: string;
    reason: string;
  }) {
    const payload = await coreApiRequest<Record<string, unknown>>(
      "/api/core/hr/weekly-rest/work-assignments",
      {
        method: "POST",
        body: input,
      }
    );
    invalidateResolvedShiftRangeCache(input.employeeId);
    return {
      assignment: camel<CoreWeeklyRestWorkAssignment>(
        (payload.assignment || {}) as Record<string, unknown>
      ),
      idempotent: payload.idempotent === true,
      assignmentStateFresh:
        payload.assignmentStateFresh === true,
      reconciliation: (() => {
        const value = payload.reconciliation;

        if (
          !value ||
          typeof value !== "object" ||
          Array.isArray(value)
        ) {
          return {
            status: "recovery_pending",
            fullyCompleted: false,
          };
        }

        const state = value as Record<string, unknown>;

        const status =
          typeof state.status === "string"
            ? state.status
            : "recovery_pending";

        return {
          status,
          fullyCompleted:
            payload.assignmentStateFresh === true &&
            status === "completed" &&
            state.fullyCompleted === true,
        };
      })(),
    };
  },

  async cancelWeeklyRestWorkAssignment(
    assignmentId: string,
    employeeId: string,
    reason: string
  ) {
    const payload = await coreApiRequest<Record<string, unknown>>(
      `/api/core/hr/weekly-rest/work-assignments/${encodeURIComponent(assignmentId)}/cancel`,
      {
        method: "POST",
        body: { reason },
      }
    );
    invalidateResolvedShiftRangeCache(employeeId);
    return {
      assignment: camel<CoreWeeklyRestWorkAssignment>(
        (payload.assignment || {}) as Record<string, unknown>
      ),
      idempotent: payload.idempotent === true,
    };
  },

  async getMyLeaveBalance() {
    return coreApiRequest<CoreMyLeaveBalanceState>(
      "/api/core/hr/employee-portal/leave-balance"
    );
  },
  async getLeaveBalance(
    employeeId: string,
    query: {
      includeDeleted?: boolean | string;
      includeReversals?: boolean | string;
      limit?: number;
    } = {}
  ) {
    return coreApiRequest<CoreLeaveBalanceState>(
      `/api/core/hr/employees/${encodeURIComponent(employeeId)}/leave-balance`,
      { query }
    );
  },

  async adjustLeaveBalance(
    employeeId: string,
    input: {
      actionType: "add" | "deduct";
      operationId: string;
      days: number;
      operationDate: string;
      note?: string;
    }
  ) {
    return coreApiRequest<CoreLeaveBalanceMutationResult>(
      `/api/core/hr/employees/${encodeURIComponent(employeeId)}/leave-balance/adjustments`,
      {
        method: "POST",
        body: input,
      }
    );
  },

  async deleteLeaveBalanceEntry(
    employeeId: string,
    entryId: string
  ) {
    return coreApiRequest<CoreLeaveBalanceMutationResult>(
      `/api/core/hr/employees/${encodeURIComponent(employeeId)}/leave-balance/entries/${encodeURIComponent(entryId)}`,
      {
        method: "DELETE",
      }
    );
  },

  async setLeaveEntitlementDate(
    employeeId: string,
    leaveEntitlementDate: string
  ) {
    return coreApiRequest<CoreLeaveBalanceState>(
      `/api/core/hr/employees/${encodeURIComponent(employeeId)}/leave-balance/entitlement-date`,
      {
        method: "PATCH",
        body: {
          leaveEntitlementDate,
        },
      }
    );
  },
  async listMyAbsences() {
    const rows =
      await coreApiRequest<
        Record<string, unknown>[]
      >(
        "/api/core/hr/employee-portal/absences"
      );

    return rows.map(
      (row) =>
        camel<CoreAbsence>(row)
    );
  },
  async listAbsences(query: { employeeId?: string } = {}) {
    const rows = await coreApiRequest<Record<string, unknown>[]>("/api/core/hr/absences", { query });
    return rows.map((row) => camel<CoreAbsence>(row));
  },
  async createAbsence(input: Record<string, unknown>) {
    const result = camel<CoreAbsence>(await coreApiRequest<Record<string, unknown>>("/api/core/hr/absences", { method: "POST", body: input }));
    invalidateResolvedShiftRangeCache();
    return result;
  },
  async deleteAbsence(id: string) {
    const result = await coreApiRequest<{ id: string; deleted: boolean }>(`/api/core/hr/absences/${encodeURIComponent(id)}`, { method: "DELETE" });
    invalidateResolvedShiftRangeCache();
    return result;
  },
  async listPayrollPeriods() {
    const rows = await coreApiRequest<Record<string, unknown>[]>("/api/core/hr/payroll-periods");
    return rows.map((row) => camel<CorePayrollPeriod>(row));
  },
  async savePayrollPeriod(input: Record<string, unknown>) {
    return camel<CorePayrollPeriod>(await coreApiRequest<Record<string, unknown>>("/api/core/hr/payroll-periods", { method: "POST", body: input }));
  },
  async listMyPayrollEntries() {
    const rows = await coreApiRequest<Record<string, unknown>[]>("/api/core/hr/payroll-entries/mine");
    return rows.map((row) => camel<CorePayrollEntry>(row));
  },

  async listPayrollEntries(query: { employeeId?: string; payrollMonth?: string; status?: string } = {}) {
    const rows = await coreApiRequest<Record<string, unknown>[]>("/api/core/hr/payroll-entries", { query });
    return rows.map((row) => camel<CorePayrollEntry>(row));
  },
  async listPayrollAdvanceDeductions(
    query: { employeeId?: string; payrollMonth?: string } = {}
  ) {
    query = {
      ...query,
      ...(query.employeeId
        ? { employeeId: normalizeEmployeeIdentityId(query.employeeId) }
        : {}),
    };
    const rows = await coreApiRequest<Record<string, unknown>[]>(
      "/api/core/hr/payroll-advance-deductions",
      { query }
    );
    return rows.map((row) =>
      camel<{
        employeeId: string;
        payrollMonth: string;
        amountHalalas: number;
      }>(row)
    );
  },
  async listSalaryAdvanceInstallments(
    query: { employeeId: string; payrollMonth?: string }
  ) {
    query = {
      ...query,
      employeeId: normalizeEmployeeIdentityId(query.employeeId),
    };
    const rows = await coreApiRequest<Record<string, unknown>[]>(
      "/api/core/hr/salary-advance-installments",
      { query }
    );
    return rows.map((row) =>
      camel<{
        id: string;
        advanceId: string;
        employeeId: string;
        installmentNumber: number;
        payrollMonth: string;
        amountHalalas: number;
        status: string;
        payrollEntryId: string | null;
        deductedAt: string | null;
        updatedAt: string | null;
        paymentStatus: string | null;
        firstDeductionMonth: string | null;
      }>(row)
    );
  },
  async listPayrollRecurringDeductions(
    query: { employeeId?: string; status?: string } = {}
  ) {
    const rows = await coreApiRequest<Record<string, unknown>[]>(
      "/api/core/hr/payroll-recurring-deductions",
      { query }
    );
    return rows.map((row) => camel<CorePayrollRecurringDeduction>(row));
  },
  async savePayrollRecurringDeduction(input: Record<string, unknown>) {
    const id = String(input.id || "").trim();
    const row = await coreApiRequest<Record<string, unknown>>(
      id
        ? `/api/core/hr/payroll-recurring-deductions/${encodeURIComponent(id)}`
        : "/api/core/hr/payroll-recurring-deductions",
      { method: id ? "PATCH" : "POST", body: input }
    );
    return camel<CorePayrollRecurringDeduction>(row);
  },
  async listPayrollObligations(
    query: { employeeId?: string; status?: string } = {}
  ) {
    const rows = await coreApiRequest<Record<string, unknown>[]>(
      "/api/core/hr/payroll-obligations",
      { query }
    );
    return rows.map((row) => camel<CorePayrollObligation>(row));
  },
  async createPayrollObligation(input: Record<string, unknown>) {
    const row = await coreApiRequest<Record<string, unknown>>(
      "/api/core/hr/payroll-obligations",
      { method: "POST", body: input }
    );
    return camel<CorePayrollObligation>(row);
  },
  async cancelPayrollObligation(id: string, reason: string) {
    const row = await coreApiRequest<Record<string, unknown>>(
      `/api/core/hr/payroll-obligations/${encodeURIComponent(id)}/cancel`,
      { method: "POST", body: { reason } }
    );
    return camel<CorePayrollObligation>(row);
  },
  async deferPayrollObligationInstallment(
    id: string,
    input: { targetPayrollMonth: string; reason: string; note?: string | null }
  ) {
    const row = await coreApiRequest<Record<string, unknown>>(
      `/api/core/hr/payroll-obligation-installments/${encodeURIComponent(id)}/defer`,
      { method: "POST", body: input }
    );
    return camel<CorePayrollObligation>(row);
  },
  async deferSalaryAdvanceInstallment(
    id: string,
    input: {
      targetPayrollMonth: string;
      reason: string;
      note?: string | null;
      idempotencyKey: string;
    }
  ) {
    const row = await coreApiRequest<Record<string, unknown>>(
      `/api/core/hr/salary-advance-installments/${encodeURIComponent(id)}/defer`,
      { method: "POST", body: input }
    );
    return camel<Record<string, unknown>>(row);
  },
  async listPayrollObligationDeductions(
    query: { employeeId?: string; payrollMonth: string }
  ) {
    const rows = await coreApiRequest<Record<string, unknown>[]>(
      "/api/core/hr/payroll-obligations/deductions",
      { query }
    );
    return rows.map((row) => camel<CorePayrollObligationDeduction>(row));
  },
  async listPayrollCarryovers(
    query: {
      employeeId?: string;
      targetPayrollMonth?: string;
      sourcePayrollMonth?: string;
      status?: string;
    } = {}
  ) {
    const rows = await coreApiRequest<Record<string, unknown>[]>(
      "/api/core/hr/payroll-carryovers",
      { query }
    );
    return rows.map((row) => camel<CorePayrollCarryoverAdjustment>(row));
  },
  async listPayrollHistoricalSettlements(
    query: {
      employeeId?: string;
      sourcePayrollMonth?: string;
      sourcePayrollEntryId?: string;
      status?: string;
    } = {}
  ) {
    const rows = await coreApiRequest<Record<string, unknown>[]>(
      "/api/core/hr/payroll-historical-settlements",
      { query }
    );
    return rows.map((row) => camel<CorePayrollHistoricalSettlement>(row));
  },
  async recordPayrollHistoricalSettlement(input: {
    sourcePayrollEntryId: string;
    direction: "addition" | "deduction";
    amountHalalas: number;
    settlementMethod: "cash" | "bank_transfer" | "other";
    settlementDate: string;
    reason: string;
    reference?: string | null;
    note?: string | null;
  }) {
    const row = await coreApiRequest<{
      settlement?: Record<string, unknown>;
      reconciliation?: Record<string, unknown>;
      replayed?: boolean;
    }>("/api/core/hr/payroll-historical-settlements", {
      method: "POST",
      body: input,
    });
    return {
      ...row,
      settlement: row.settlement
        ? camel<CorePayrollHistoricalSettlement>(row.settlement)
        : null,
      reconciliation: row.reconciliation
        ? camel<Record<string, unknown>>(row.reconciliation)
        : null,
    };
  },
  async voidPayrollHistoricalSettlement(
    id: string,
    reason: string
  ) {
    const row = await coreApiRequest<{
      settlement?: Record<string, unknown>;
      reconciliation?: Record<string, unknown>;
      replayed?: boolean;
    }>(
      `/api/core/hr/payroll-historical-settlements/${encodeURIComponent(id)}/void`,
      { method: "POST", body: { reason } }
    );
    return {
      ...row,
      settlement: row.settlement
        ? camel<CorePayrollHistoricalSettlement>(row.settlement)
        : null,
      reconciliation: row.reconciliation
        ? camel<Record<string, unknown>>(row.reconciliation)
        : null,
    };
  },
  async reconcilePayrollCarryoversBatch(input: {
    items: Array<{
      sourcePayrollEntryId: string;
      sourceDate?: string;
      reason?: string;
    }>;
  }) {
    const result = await coreApiRequest<{ results?: Array<Record<string, unknown>> }>(
      "/api/core/hr/payroll-reconciliations/batch",
      { method: "POST", body: input }
    );
    return {
      results: Array.isArray(result?.results)
        ? result.results.map((row) => camel<Record<string, unknown>>(row))
        : [],
    };
  },
  async getPayrollEntry(id: string) {
    const row = await coreApiRequest<Record<string, unknown>>(`/api/core/hr/payroll-entries/${encodeURIComponent(id)}`);
    return camel<CorePayrollEntry>(row);
  },
  async previewPayrollEntry(input: Record<string, unknown>) {
    return camel<CorePayrollEntry>(await coreApiRequest<Record<string, unknown>>("/api/core/hr/payroll-preview", { method: "POST", body: input }));
  },

  async deferPayrollDeductions(input: {
    employeeId: string;
    originalPayrollMonth: string;
    targetPayrollMonth: string;
    amountHalalas: number;
    requestKey: string;
    reason: string;
    note?: string;
  }) {
    const payload = await coreApiRequest<Record<string, unknown>>(
      "/api/core/hr/payroll-deduction-deferrals/defer",
      {
        method: "POST",
        body: input,
      }
    );

    return camelRecord(payload);
  },

  async deferAttendanceDeduction(input: {
    employeeId: string;
    originalPayrollMonth: string;
    targetPayrollMonth: string;
    reason: string;
    note?: string;
  }) {
    return coreApiRequest<Record<string, unknown>>(
      "/api/core/hr/payroll-attendance-deductions/defer",
      {
        method: "POST",
        body: input,
      }
    );
  },

  async savePayrollEntry(input: Record<string, unknown>) {
    return camel<CorePayrollEntry>(await coreApiRequest<Record<string, unknown>>("/api/core/hr/payroll-entries", { method: "POST", body: input }));
  },
  async updatePayrollEntryAdjustments(id: string, input: Record<string, unknown>) {
    const row = await coreApiRequest<Record<string, unknown>>(`/api/core/hr/payroll-entries/${encodeURIComponent(id)}/adjustments`, { method: "PATCH", body: input });
    return camel<CorePayrollEntry>(row);
  },
  async togglePayrollOvertime(id: string, input: Record<string, unknown>) {
    const row = await coreApiRequest<Record<string, unknown>>(`/api/core/hr/payroll-entries/${encodeURIComponent(id)}/overtime`, { method: "PATCH", body: input });
    return camel<CorePayrollEntry>(row);
  },
  async getPayrollPaymentPolicy() {
    return coreApiRequest<{ mode: "direct" | "two_step" }>("/api/core/hr/payroll-payment-policy", { method: "GET" });
  },
  async setPayrollPaymentPolicy(mode: "direct" | "two_step") {
    return coreApiRequest<{ mode: "direct" | "two_step" }>("/api/core/hr/payroll-payment-policy", { method: "PATCH", body: { mode } });
  },
  async recordDirectPayrollPayment(id: string, input: { expectedUpdatedAt: string; expectedPaymentDate: string; paidNetHalalas: number; reason: string }) {
    return camel<CorePayrollEntry>(await coreApiRequest<Record<string, unknown>>(`/api/core/hr/payroll-entries/${encodeURIComponent(id)}/direct-payment`, { method: "POST", body: input }));
  },
  async approvePayrollEntry(id: string) {
    const row = await coreApiRequest<Record<string, unknown>>(`/api/core/hr/payroll-entries/${encodeURIComponent(id)}/approve`, { method: "POST" });
    return camel<CorePayrollEntry>(row);
  },
  async recordLatePayrollApproval(
    id: string,
    input: {
      approvalDate: string;
      approvedNetHalalas: number;
      reason: string;
    }
  ) {
    const row = await coreApiRequest<Record<string, unknown>>(
      `/api/core/hr/payroll-entries/${encodeURIComponent(id)}/late-approve`,
      { method: "POST", body: input }
    );
    return camel<CorePayrollEntry>(row);
  },
  async markPayrollEntryPaid(id: string, historicalPayment?: { paymentDate: string; paidNetHalalas: number; reason: string }) {
    const row = await coreApiRequest<Record<string, unknown>>(`/api/core/hr/payroll-entries/${encodeURIComponent(id)}/paid`, { method: "POST", ...(historicalPayment ? { body: { historicalPayment } } : {}) });
    return camel<CorePayrollEntry>(row);
  },
  async reversePayrollEntryPayment(id: string, input: { reason: string }) {
    const row = await coreApiRequest<Record<string, unknown>>(
      `/api/core/hr/payroll-entries/${encodeURIComponent(id)}/unpay`,
      { method: "POST", body: input }
    );
    return camel<CorePayrollEntry>(row);
  },
  async reopenPayrollEntry(id: string, input: { reason: string; status?: "draft" | "reviewed" }) {
    const row = await coreApiRequest<Record<string, unknown>>(`/api/core/hr/payroll-entries/${encodeURIComponent(id)}/reopen`, { method: "POST", body: input });
    return camel<CorePayrollEntry>(row);
  },
};

export interface CoreWeeklyRestRescheduling {
  id: string;
  salonId: string;
  employeeId: string;
  originalRestDate: string;
  replacementRestDate: string;
  workStartTime: string;
  workEndTime: string;
  workExceptionId: string;
  restExceptionId: string;
  reason: string;
  status: "active" | "cancelled";
  createdByUid: string;
  createdAt: string;
  updatedAt: string;
  cancelledByUid?: string | null;
  cancelledAt?: string | null;
  cancellationReason?: string | null;
  financeOperationCount?: number;
  financeCompletedCount?: number;
  financeReviewCount?: number;
  restReviewChecked?: number;
  restReviewEventId?: string | null;
  restReviewStatus?: string | null;
  restReviewEventStatus?: string | null;
  restReviewWorkedMinutes?: number | null;
  restReviewSubstituteMinutes?: number | null;
}

export interface CoreWeeklyRestReschedulingInput {
  id: string;
  employeeId: string;
  originalRestDate: string;
  replacementRestDate: string;
  startTime: string;
  endTime: string;
  reason: string;
}

export interface CoreWeeklyRestReschedulingResult {
  operation: CoreWeeklyRestRescheduling;
  idempotent: boolean;
  operationStateFresh: boolean;
  reconciliation: {
    status: "completed" | "recovery_pending" | "needs_attention";
    financeCompleted: boolean;
    operationCount: number | null;
    completedCount: number | null;
  };
}


function validRestResponseIdentity(value: unknown): value is string {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= 512 &&
    value === value.trim();
}

function validRestResponseDate(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value)
  ) return false;

  const parsed = new Date(value + "T00:00:00.000Z");

  return Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0,10) === value;
}

function parseWeeklyRestRescheduling(
  raw: unknown,
  expectedEmployeeId: string,
  expectedOperationId?: string
): CoreWeeklyRestRescheduling {
  if (
    !raw ||
    typeof raw !== "object" ||
    Array.isArray(raw)
  ) {
    throw new Error("core_weekly_rest_rescheduling:invalid_response");
  }


  const rawRecord = raw as Record<string, unknown>;

  const evidenceAliases = [
    ["salon_id", "salonId"],
    ["employee_id", "employeeId"],
    ["original_rest_date", "originalRestDate"],
    ["replacement_rest_date", "replacementRestDate"],
    ["work_start_time", "workStartTime"],
    ["work_end_time", "workEndTime"],
    ["work_exception_id", "workExceptionId"],
    ["rest_exception_id", "restExceptionId"],
    ["finance_operation_count", "financeOperationCount"],
    ["finance_completed_count", "financeCompletedCount"],
    ["finance_review_count", "financeReviewCount"],
    ["rest_review_checked", "restReviewChecked"],
    ["rest_review_event_id", "restReviewEventId"],
    ["rest_review_status", "restReviewStatus"],
    ["rest_review_event_status", "restReviewEventStatus"],
    ["rest_review_worked_minutes", "restReviewWorkedMinutes"],
    ["rest_review_substitute_minutes", "restReviewSubstituteMinutes"],
    ["created_at", "createdAt"],
    ["updated_at", "updatedAt"],
    ["cancelled_at", "cancelledAt"]
  ];

  for (const [snake, camelKey] of evidenceAliases) {
    if (
      Object.prototype.hasOwnProperty.call(rawRecord, snake) &&
      Object.prototype.hasOwnProperty.call(rawRecord, camelKey) &&
      !Object.is(rawRecord[snake], rawRecord[camelKey])
    ) {
      throw new Error(
        "core_weekly_rest_rescheduling:conflicting_response_evidence"
      );
    }
  }

  const operation = camel<CoreWeeklyRestRescheduling>(
    rawRecord
  );

  if (
    !validRestResponseIdentity(operation.id) ||
    !validRestResponseIdentity(operation.employeeId) ||
    !validRestResponseIdentity(expectedEmployeeId) ||
    operation.employeeId !== expectedEmployeeId ||
    (
      expectedOperationId !== undefined &&
      operation.id !== expectedOperationId
    ) ||
    !["active", "cancelled"].includes(operation.status) ||
    !validRestResponseDate(operation.originalRestDate) ||
    !validRestResponseDate(operation.replacementRestDate) ||
    operation.originalRestDate === operation.replacementRestDate
  ) {
    throw new Error("core_weekly_rest_rescheduling:response_scope_mismatch");
  }

  const validMinutes = (
    value: unknown
  ): value is number =>
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0;

  const clearRestReview = (): CoreWeeklyRestRescheduling => ({
    ...operation,
    restReviewChecked: 0,
    restReviewEventId: null,
    restReviewStatus: null,
    restReviewEventStatus: null,
    restReviewWorkedMinutes: null,
    restReviewSubstituteMinutes: null,
  });

  if (
    operation.status !== "cancelled" ||
    operation.restReviewChecked !== 1
  ) {
    return clearRestReview();
  }

  if (
    operation.restReviewEventId === null &&
    operation.restReviewStatus === null &&
    operation.restReviewEventStatus === null &&
    operation.restReviewWorkedMinutes === null &&
    operation.restReviewSubstituteMinutes === null
  ) {
    return operation;
  }

  const validEvent =
    validRestResponseIdentity(operation.restReviewEventId) &&
    typeof operation.restReviewStatus === "string" &&
    [
      "pending_review",
      "owed",
      "scheduled",
      "fulfilled",
    ].includes(operation.restReviewStatus) &&
    typeof operation.restReviewEventStatus === "string" &&
    operation.restReviewEventStatus.trim().length > 0 &&
    validMinutes(operation.restReviewWorkedMinutes) &&
    validMinutes(operation.restReviewSubstituteMinutes);

  return validEvent ? operation : clearRestReview();
}

function parseWeeklyRestReschedulingResult(
  payload: Record<string, unknown>,
  employeeId: string,
  operationId: string,
  expectedStatus: "active" | "cancelled"
): CoreWeeklyRestReschedulingResult {
  if (
    !payload ||
    typeof payload !== "object" ||
    Array.isArray(payload) ||
    !validRestResponseIdentity(operationId)
  ) {
    throw new Error("core_weekly_rest_rescheduling:invalid_response");
  }

  const operation = parseWeeklyRestRescheduling(
    payload.operation,
    employeeId,
    operationId
  );

  const raw = payload.reconciliation;

  const state =
    raw &&
    typeof raw === "object" &&
    !Array.isArray(raw)
      ? raw as Record<string, unknown>
      : {};

  const operationStateFresh =
    payload.operationStateFresh === true;

  const operationCount =
    typeof state.operationCount === "number" &&
    Number.isSafeInteger(state.operationCount) &&
    state.operationCount >= 0
      ? state.operationCount
      : null;

  const completedCount =
    typeof state.completedCount === "number" &&
    Number.isSafeInteger(state.completedCount) &&
    state.completedCount >= 0
      ? state.completedCount
      : null;

  const expectedCount =
    expectedStatus === "cancelled" ? 4 : 2;

  const financeCompleted =
    operationStateFresh &&
    operation.status === expectedStatus &&
    state.status === "completed" &&
    state.financeCompleted === true &&
    operationCount === expectedCount &&
    completedCount === expectedCount;

  const inconsistentFinanceEvidence =
    operationCount === null ||
    completedCount === null ||
    operationCount !== expectedCount ||
    completedCount > operationCount ||
    !["completed", "recovery_pending", "needs_attention"]
      .includes(String(state.status)) ||
    typeof state.financeCompleted !== "boolean" ||
    (
      state.financeCompleted === true &&
      !financeCompleted
    ) ||
    (
      state.status === "completed" &&
      !financeCompleted
    ) ||
    (
      state.status === "recovery_pending" &&
      completedCount === expectedCount
    );

  const needsAttention =
    operation.status !== expectedStatus ||
    state.status === "needs_attention" ||
    (
      operationStateFresh &&
      inconsistentFinanceEvidence
    );

  return {
    operation: operationStateFresh &&
      operation.status === expectedStatus
      ? operation
      : {
          ...operation,
          restReviewChecked: 0,
          restReviewEventId: null,
          restReviewStatus: null,
          restReviewEventStatus: null,
          restReviewWorkedMinutes: null,
          restReviewSubstituteMinutes: null,
        },
    idempotent: payload.idempotent === true,
    operationStateFresh,
    reconciliation: {
      status: needsAttention
        ? "needs_attention"
        : financeCompleted
          ? "completed"
          : "recovery_pending",
      financeCompleted,
      operationCount,
      completedCount,
    },
  };
}
