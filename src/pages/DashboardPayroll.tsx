import { readCorePayrollAccrual, corePayrollEarnedAmountOrNull, corePayrollAccrualUnavailableReason } from "../helpers/hr/corePayrollAccrualView";
import HistoricalPayrollSettingsModal from "./payroll/HistoricalPayrollSettingsModal";
import { deductionReview, evidenceHalalas, payrollPaymentReview } from "../helpers/hr/payrollReview";
import HistoricalPaymentDateField from "./HistoricalPaymentDateField";
import DashboardNumberInputV2 from "../components/dashboard-v2/DashboardNumberInputV2";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  FiAlertTriangle,
  FiCheckCircle,
  FiClock,
  FiDollarSign,
  FiDownload,
  FiEdit3,
  FiEye,
  FiFileText,
  FiPlus,
  FiRefreshCw,
  FiSave,
  FiShield,
  FiSliders,
  FiTarget,
  FiUnlock,
  FiX,
} from "react-icons/fi";
import {
  DashboardActionFeedbackV2,
  DashboardDatePickerV2,
  DashboardSelectV2,
  DashboardToastProviderV2,
  useDashboardToastV2,
} from "../components/dashboard-v2";
import { usePermissions } from "../security/PermissionContext";
import { CoreHrService } from "../services/CoreHrService";
import { knownPayrollErrorCode, payrollActionErrorMessage } from "../services/coreErrorMessages";
import PayrollComplianceWorkspace from "./payroll/PayrollComplianceWorkspace";
import {
  matchesHistoricalPayrollWageVersion,
  approvePayrollEntry,
  ensurePayrollPeriod,
  generatePayrollEntries,
  isEmployeePayrollEligible,
  loadPayrollMonth,
  markPayrollEntryPaid,
  reversePayrollEntryPayment,
  payrollMonthBounds,
  payrollAccrualPeriodStatus,
  payrollEntryCarryoverNetHalalas,
  reconcilePreviousPayrollCarryovers,
  recordLatePayrollApproval,
  recordDirectPayrollPayment,
  reopenPayrollEntry,
  savePayrollDrafts,
  updatePayrollEntryAdjustments,
  previewPayrollEntrySnapshot,
  type PayrollEntryView,
} from "../services/CorePayrollService";
import type {
  CoreHrEmployee,
  CorePayrollCarryoverAdjustment,
  CorePayrollHistoricalSettlement,
} from "../types/hrCoreApi";
import {
  assertManualPayrollItem,
  formatPayrollMoney,
  isPayrollSnapshotLocked,
  riyalsToHalalas,
  type PayrollManualItem,
  type PayrollManualItemKind,
  type PayrollSetupMissingKey,
  type PayrollStatus,
} from "../helpers/hr/payrollCalculations";
import { payrollActionVisibility } from "../helpers/hr/payrollActions";
import { formatAttendanceHours } from "../helpers/hr/attendanceDiscipline";
import {
  payrollApprovalReadiness,
  payrollAttendanceReadiness,
} from "../helpers/hr/payrollReadiness.js";
import { isPayrollCarryoverItem } from "../helpers/hr/payrollCarryoverPolicy.js";
import { expectedPayrollNetFromDisplayedLines } from "../helpers/hr/payrollCarryoverReconciliation.js";
import {
  payrollAttendanceObligationDeductionTotal,
  payrollObligationDeductionTotal,
  payrollOtherObligationDeductionTotal,
} from "../helpers/hr/payrollObligationPolicy.js";
import {
  payrollExportExclusionReason,
} from "../helpers/reports/exportPayrollReport";
import {
  exportPayrollPayslipExcelV2,
  exportPayrollPayslipMobileExcelV2,
  exportPayrollPayslipPdfV2,
  exportPayrollReportExcelV2,
  exportPayrollReportMobileExcelV2,
  exportPayrollReportPdfV2,
  payrollLeaveCompensationHalalas,
  payrollOrdinaryAdditionsHalalas,
} from "../helpers/reports/exportPayrollReportV2";

type AdjustmentMode = "addition" | "deduction";

type AdjustmentDraft = {
  mode: AdjustmentMode;
  entry: PayrollEntryView;
  kind: PayrollManualItemKind;
  amount: string;
  reason: string;
  note: string;
};

type AttendanceDeferralDraft = {
  entry: PayrollEntryView;
  targetPayrollMonth: string;
  reason: string;
  note: string;
};

type PartialDeductionDeferralDraft = {
  entry: PayrollEntryView;
  amountRiyals: string;
  targetPayrollMonth: string;
  requestKey: string;
  reason: string;
  note: string;
};

type PayrollApprovalConfirmationDraft = {
  entry: PayrollEntryView;
  expectedNetHalalas: number;
};

type ReopenPayrollDraft = {
  entry: PayrollEntryView;
  reason: string;
};

type PayrollLateApprovalDraft = {
  employeeId: string;
  approvalDate: string;
  approvedAmountRiyals: string;
  reason: string;
};

type PayrollLateApprovalComplianceItem = {
  label: string;
  amount: string;
  issue: string;
};

type PayrollLateApprovalErrors = {
  approvalDate?: string;
  approvedAmountRiyals?: string;
  reason?: string;
  form?: string;
  complianceItems?: PayrollLateApprovalComplianceItem[];
};



function lateApprovalComplianceItems(
  entry: PayrollEntryView,
  error: unknown
): PayrollLateApprovalComplianceItem[] {
  const code = knownPayrollErrorCode(error);

  const validClasses = new Set([
    "employer_loan",
    "judicial_debt",
    "thrift_fund",
    "housing_or_benefit_installment",
    "disciplinary_fine",
    "damage_recovery",
    "other_with_written_consent",
    "deferred_time_not_worked_adjustment",
  ]);

  const evidenceClasses = new Set([
    "employer_loan",
    "thrift_fund",
    "housing_or_benefit_installment",
    "disciplinary_fine",
    "damage_recovery",
  ]);

  return (entry.deductions || [])
    .filter((item) => !isPayrollCarryoverItem(item))
    .map((item) => {
      const raw =
        item as unknown as Record<string, unknown>;

      const text = (...keys: string[]) => {
        for (const key of keys) {
          const value = String(raw[key] ?? "").trim();
          if (value) return value;
        }
        return "";
      };

      const sourceType =
        text("sourceType", "source_type");

      const kind =
        text("kind");

      const isObligation =
        sourceType === "payroll_obligation" ||
        kind === "payroll_obligation";

      const amountHalalas = Math.max(
        0,
        Number(
          raw["amountHalalas"] ??
            raw["amount_halalas"] ??
            raw["amount"] ??
            0
        )
      );

      if (amountHalalas <= 0) {
        return null;
      }

      const laborClass =
        text(
          "laborDeductionClass",
          "labor_deduction_class"
        );

      const evidenceReference =
        text(
          "evidenceReference",
          "evidence_reference",
          "sourceRef",
          "source_ref"
        );

      const writtenConsentReference =
        text(
          "writtenConsentReference",
          "written_consent_reference"
        );

      const label =
        text(
          "label",
          "reason",
          "note",
          "obligationKind",
          "obligation_kind"
        ) || "خصم مالي";

      let issue = "";

      if (
        code ===
          "core_payroll:deduction_legal_class_required" &&
        !isObligation &&
        !validClasses.has(laborClass)
      ) {
        issue =
          "التصنيف النظامي لهذا الخصم غير مكتمل.";
      }

      if (
        code ===
          "core_payroll:deduction_evidence_reference_required" &&
        !isObligation &&
        evidenceClasses.has(laborClass) &&
        !evidenceReference
      ) {
        issue =
          "المستند أو مرجع الإثبات لهذا الخصم غير مكتمل.";
      }

      if (
        code ===
          "core_payroll:written_consent_reference_required" &&
        !isObligation &&
        laborClass ===
          "other_with_written_consent" &&
        !writtenConsentReference
      ) {
        issue =
          "مرجع الموافقة الخطية لهذا الخصم غير مكتمل.";
      }

      if (
        code ===
          "core_payroll:obligation_deduction_class_required" &&
        isObligation
      ) {
        issue =
          "تصنيف هذا الالتزام المالي غير مكتمل.";
      }

      if (
        code ===
          "core_payroll:obligation_deduction_evidence_required" &&
        isObligation
      ) {
        issue =
          "هذا الالتزام يحتاج استكمال المستند أو المرجع النظامي.";
      }

      if (!issue) {
        return null;
      }

      return {
        label,
        amount: formatPayrollMoney(amountHalalas),
        issue,
      };
    })
    .filter(
      (
        item
      ): item is PayrollLateApprovalComplianceItem =>
        Boolean(item)
    );
}

function focusFirstLateApprovalError() {
  window.requestAnimationFrame(() => {
    const field =
      document.querySelector<HTMLElement>(
        '.payroll-late-approval-modal [aria-invalid="true"]'
      );

    if (!field) return;

    field.scrollIntoView({
      behavior: "smooth",
      block: "center",
    });

    field.focus?.();
  });
}

type PayrollRowFeedback = {
  employeeId: string;
  payrollMonth: string;
  tone: "success" | "danger";
  title: string;
  message: string;
} | null;

type PayrollPaymentControlDraft = {
  mode: "pay-batch" | "pay-history" | "unpay-batch" | "unpay-one";
  paymentDate?: string;
  paidAmountRiyals?: string;
  entry: PayrollEntryView | null;
  reason: string;
};

type PayrollHistoricalSettlementDraft = {
  entry: PayrollEntryView;
  direction: "addition" | "deduction";
  amountRiyals: string;
  settlementMethod: "cash" | "bank_transfer" | "other";
  settlementDate: string;
  reason: string;
  reference: string;
  note: string;
};

type PayrollHistoricalSettlementVoidDraft = {
  settlement: CorePayrollHistoricalSettlement;
  reason: string;
};

type PayrollAttendanceDeferralSnapshot = PayrollEntryView["attendanceSummary"] & {
  attendanceDeferredMissingHoursDeductionHalalas?: number | null;
  attendanceDeductionDeferral?: {
    targetPayrollMonth?: string | null;
    amountHalalas?: number | null;
    status?: string | null;
  } | null;
};

const UNDEFINED_VALUE_LABEL = "غير محدد";

const STATUS_LABELS: Record<string, string> = {
  all: "كل الحالات",
  draft: "مسودة",
  reviewed: "تمت المراجعة",
  approved: "معتمد",
  paid: "مدفوع",
};

const PAYROLL_MONTH_OPTIONS = [
  "يناير",
  "فبراير",
  "مارس",
  "أبريل",
  "مايو",
  "يونيو",
  "يوليو",
  "أغسطس",
  "سبتمبر",
  "أكتوبر",
  "نوفمبر",
  "ديسمبر",
].map((label, index) => ({ value: String(index + 1), label }));

const SETUP_MISSING_LABELS: Record<PayrollSetupMissingKey, string> = {
  employeeId: "معرف الموظفة غير محدد",
  baseSalary: "الراتب الأساسي غير محدد",
  workDays: "أيام العمل غير محددة",
  monthlyHours: "ساعات الفترة غير محددة",
  overtimeMultiplier: "معامل الأوفر تايم غير محدد",
  gosiConfiguration: "إعداد التأمينات للفترة يحتاج مراجعة",
  previewUnavailable: "تعذر معاينة المسير — راجع سبب الخطأ",
};

const ADDITION_KINDS: Array<{ value: PayrollManualItemKind; label: string }> = [
  { value: "bonus", label: "مكافأة" },
  { value: "allowance", label: "بدل" },
  { value: "commission", label: "عمولة" },
  { value: "manual_addition", label: "إضافة يدوية" },
];

const DEDUCTION_KINDS: Array<{ value: PayrollManualItemKind; label: string }> = [
  { value: "penalty", label: "جزاء" },
  { value: "manual_deduction", label: "خصم يدوي" },
  { value: "other_deduction", label: "استقطاع آخر" },
];

function currentYearMonth() {
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() + 1 };
}

function riyadhTodayDateKey() {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const read = (type: string) =>
    parts.find((part) => part.type === type)?.value || "";
  return `${read("year")}-${read("month")}-${read("day")}`;
}

function shiftDateKey(dateKey: string, days: number) {
  const [dateYear, dateMonth, dateDay] = dateKey.split("-").map(Number);
  const date = new Date(Date.UTC(dateYear, dateMonth - 1, dateDay + days));
  return date.toISOString().slice(0, 10);
}


function replaceEntry(list: PayrollEntryView[], next: PayrollEntryView) {
  const key = `${next.employeeId}:${next.payrollMonth}`;
  const replaced = list.map((entry) =>
    `${entry.employeeId}:${entry.payrollMonth}` === key ? next : entry
  );
  if (replaced.some((entry) => `${entry.employeeId}:${entry.payrollMonth}` === key)) {
    return replaced;
  }
  return [...list, next];
}

function statusClass(status: string) {
  if (status === "paid") return "is-paid";
  if (status === "approved") return "is-approved";
  return "is-draft";
}

function itemKindLabel(kind: string) {
  if (kind === "payroll_obligation") return "التزام مالي مجدول";
  return [...ADDITION_KINDS, ...DEDUCTION_KINDS].find((item) => item.value === kind)?.label || kind;
}

function payrollItemLabel(item: PayrollManualItem) {
  const type = String(item.type || item.sourceType || "").toLowerCase();
  const label = String(item.label || "");
  if (type === "exceptional_financial_payment" || type === "employee_financial_payment" || label.includes("تعويض مالي بدل إجازة")) {
    return "تعويض رصيد الإجازات";
  }
  return itemKindLabel(item.kind);
}

function carryoverDeductionHalalas(entry: PayrollEntryView) {
  return (entry.deductions || [])
    .filter(isPayrollCarryoverItem)
    .reduce((sum, item) => sum + Math.max(0, Number(item.amountHalalas || 0)), 0);
}

function ordinaryManualDeductionsHalalas(entry: PayrollEntryView) {
  return Math.max(
    0,
    Number(entry.manualDeductionsHalalas || 0) -
      carryoverDeductionHalalas(entry) -
      payrollObligationDeductionTotal(entry.deductions || [])
  );
}

function setupMissingLabels(entry: PayrollEntryView) {
  return entry.payrollSetupMissing.map((key) => SETUP_MISSING_LABELS[key] || key);
}

function setupMissing(entry: PayrollEntryView, key: PayrollSetupMissingKey) {
  return entry.payrollSetupMissing.includes(key);
}

function formatBaseSalary(entry: PayrollEntryView) {
  return setupMissing(entry, "baseSalary")
    ? "بيانات الراتب غير مكتملة"
    : formatPayrollMoney(entry.baseSalaryHalalas);
}

function formatSetupMoney(entry: PayrollEntryView, value: unknown) {
  return entry.payrollSetupComplete ? formatPayrollMoney(value) : UNDEFINED_VALUE_LABEL;
}

function formatMonthlyHours(entry: PayrollEntryView) {
  if (entry.attendanceSummary.attendancePayrollMode === "exempt") {
    return "غير مطلوبة — معفى من الحضور";
  }
  return entry.monthlyHours > 0 ? formatAttendanceHours(entry.monthlyHours) : "ساعات الفترة غير محددة";
}

function employeePayrollPath(entry: PayrollEntryView) {
  return `/dashboard/employees/${encodeURIComponent(entry.employeeId)}/payroll#payroll-settings`;
}

function employeeTargetPath(entry: PayrollEntryView) {
  return `/dashboard/employee-targets?employee=${encodeURIComponent(entry.employeeId)}&payrollMonth=${encodeURIComponent(entry.payrollMonth)}`;
}

function attendanceDeductionBlocked(entry: PayrollEntryView) {
  return entry.attendanceSummary.attendanceDeductionEligible === false;
}

function attendanceDeductionMessage(entry: PayrollEntryView) {
  if (
    entry.attendanceSummary.attendancePayrollMode ===
    "exempt"
  ) {
    const reason =
      entry.attendanceSummary
        .attendancePayrollExemptionReason || "";
    return reason
      ? `معفى من البصمة للراتب: ${reason}`
      : "معفى من البصمة للراتب.";
  }
  return entry.attendanceSummary.attendanceDeductionNote || "لم يتم تطبيق خصم الحضور لأن ربط البصمات غير مكتمل أو غير مؤكد.";
}

function attendancePayrollExempt(entry: PayrollEntryView) {
  return (
    entry.attendanceSummary.attendancePayrollMode === "exempt" ||
    entry.attendanceSummary.attendanceLinkStatus === "exempt"
  );
}

function attendanceLinkLabel(entry: PayrollEntryView) {
  if (attendancePayrollExempt(entry)) return "معفى من البصمة";

  const status = entry.attendanceSummary.attendanceLinkStatus;
  if (status === "confirmed") {
    return entry.attendanceSummary.incompleteDays > 0 ? "مؤكد - سجل حضور غير مكتمل" : "مؤكد";
  }
  if (status === "not_ready") return "غير جاهز";
  return "غير مربوط";
}
function formatAttendanceDeduction(entry: PayrollEntryView) {
  if (attendancePayrollExempt(entry)) return "معفى من الحضور والانصراف";
  if (!entry.payrollSetupComplete) return UNDEFINED_VALUE_LABEL;
  if (attendanceDeductionBlocked(entry)) return "لم يطبق";
  return formatPayrollMoney(entry.missingHoursDeductionHalalas);
}

function attendanceDeferralSnapshot(entry: PayrollEntryView) {
  return entry.attendanceSummary as PayrollAttendanceDeferralSnapshot;
}

function attendanceDeferredAmountHalalas(entry: PayrollEntryView) {
  const snapshot = attendanceDeferralSnapshot(entry);
  return Math.max(
    0,
    Number(
      snapshot.attendanceDeferredMissingHoursDeductionHalalas ??
        snapshot.attendanceDeductionDeferral?.amountHalalas ??
        0
    ) || 0
  );
}

function attendanceDeferralTargetMonth(entry: PayrollEntryView) {
  return String(attendanceDeferralSnapshot(entry).attendanceDeductionDeferral?.targetPayrollMonth || "").trim();
}

function shiftPayrollMonth(monthKey: string, offset = 1) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(monthKey || "").trim());
  if (!match) return monthKey;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1 + offset, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function futurePayrollMonthOptions(monthKey: string, count = 12) {
  return Array.from({ length: count }, (_, index) => {
    const value = shiftPayrollMonth(monthKey, index + 1);
    return { value, label: value };
  });
}

function payrollPartialDeferralRequestKey() {
  const random =
    typeof globalThis.crypto !== "undefined" &&
    typeof globalThis.crypto.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  return `payroll-ui:${random}`;
}

function formatPreviousPeriodAdjustment(entry: PayrollEntryView) {
  const signed = payrollEntryCarryoverNetHalalas(entry);
  if (!signed) return "لا يوجد";
  return signed > 0
    ? `إضافة ${formatPayrollMoney(signed)}`
    : `خصم ${formatPayrollMoney(Math.abs(signed))}`;
}

function hasManualAdjustments(entry: PayrollEntryView) {
  return entry.additions.length > 0 || entry.deductions.length > 0;
}

const payrollOfficialExclusionReason = payrollExportExclusionReason;

function isPayrollOfficialExportEligible(entry: PayrollEntryView) {
  return !payrollOfficialExclusionReason(entry);
}


function DashboardPayrollContent() {
  const { pushToast } = useDashboardToastV2();
  const { hasPermission, role } = usePermissions();
  const canManage = hasPermission("payroll.manage");
  const canRecordLateApproval =
    canManage &&
    ["owner", "admin", "hr"].includes(
      String(role || "").trim().toLowerCase()
    );
  const [paymentMode, setPaymentMode] = useState<"direct" | "two_step" | null>(null);
  const [directEntry, setDirectEntry] = useState<PayrollEntryView | null>(null);
  const [directDay, setDirectDay] = useState("");
  const [policyFailed, setPolicyFailed] = useState(false);
  const [policyReload, setPolicyReload] = useState(0);
  const [nextMode, setNextMode] = useState<"two_step" | "direct" | null>(null);
  const policyLock = useRef(false);
  const [directReason, setDirectReason] = useState("");
  const [directError, setDirectError] = useState("");
  const directLock = useRef(false);
  const canDirect = canManage && ["owner", "admin", "hr", "accountant"].includes(String(role || "").trim().toLowerCase());
  const canSetPaymentMode = canManage && ["owner", "admin"].includes(String(role || "").trim().toLowerCase());
  useEffect(() => {
    let active = true;
    setPaymentMode(null);
    setNextMode(null);
    setPolicyFailed(false);
    CoreHrService.getPayrollPaymentPolicy().then((policy) => {
      if (!active) return;
      if (policy?.mode === "direct" || policy?.mode === "two_step") setPaymentMode(policy.mode);
      else setPolicyFailed(true);
    }).catch(() => { if (active) setPolicyFailed(true); });
    return () => { active = false; };
  }, [role, canManage, policyReload]);
  const initial = currentYearMonth();
  const [year, setYear] = useState(initial.year);
  const [month, setMonth] = useState(initial.month);
  const [employeeFilter, setEmployeeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [reviewRequest, setReviewRequest] = useState({ employeeId: "", sequence: 0 });
  const openDeductionReview = (employeeId: string) => {
    setReviewRequest(old => ({employeeId, sequence: old.sequence + 1}));
    setWorkspaceTab("compliance");
  };
  const [workspaceTab, setWorkspaceTab] = useState<"payroll" | "readiness" | "compliance">("payroll");
  const [payrollSort, setPayrollSort] = useState("original");
  const [employees, setEmployees] = useState<CoreHrEmployee[]>([]);
  const [entries, setEntries] = useState<PayrollEntryView[]>([]);
  const [selectedEntry, setSelectedEntry] = useState<PayrollEntryView | null>(null);

  const [historicalSettingsEntry, setHistoricalSettingsEntry] =
    useState<PayrollEntryView | null>(null);

  const canCorrectHistoricalSettings =
    canManage &&
    ["owner", "admin", "hr", "accountant"].includes(
      String(role || "").trim().toLowerCase()
    );

  const [adjustment, setAdjustment] = useState<AdjustmentDraft | null>(null);
  const [partialDeductionDeferral, setPartialDeductionDeferral] =
    useState<PartialDeductionDeferralDraft | null>(null);
  const [attendanceDeferral, setAttendanceDeferral] = useState<AttendanceDeferralDraft | null>(null);
  const [approvalConfirmation, setApprovalConfirmation] =
    useState<PayrollApprovalConfirmationDraft | null>(null);
  const [approvalConfirmationError, setApprovalConfirmationError] = useState("");
  const [lateApproval, setLateApproval] =
    useState<PayrollLateApprovalDraft | null>(null);
  const [lateApprovalErrors, setLateApprovalErrors] =
    useState<PayrollLateApprovalErrors>({});
  const [lateApprovalLauncherFeedback, setLateApprovalLauncherFeedback] =
    useState("");
  const [payrollRowFeedback, setPayrollRowFeedback] =
    useState<PayrollRowFeedback>(null);
  const [reopenDraft, setReopenDraft] = useState<ReopenPayrollDraft | null>(null);
  const [paymentControl, setPaymentControl] =
    useState<PayrollPaymentControlDraft | null>(null);
  const [sourceCarryovers, setSourceCarryovers] =
    useState<CorePayrollCarryoverAdjustment[]>([]);
  const [historicalSettlements, setHistoricalSettlements] =
    useState<CorePayrollHistoricalSettlement[]>([]);
  const [historicalSettlementDraft, setHistoricalSettlementDraft] =
    useState<PayrollHistoricalSettlementDraft | null>(null);
  const [historicalSettlementVoidDraft, setHistoricalSettlementVoidDraft] =
    useState<PayrollHistoricalSettlementVoidDraft | null>(null);
  const [actionMenu, setActionMenu] = useState<{
    entry: PayrollEntryView;
    top: number;
    left: number;
    placement: "above" | "below";
  } | null>(null);
  const [includeIncompleteExport, setIncludeIncompleteExport] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  // Page feedback is delivered through the dashboard-wide toast design system.
  // Passive initial-load counters stay in the readiness overview instead of
  // creating a popup on every visit or period/filter refresh.
  useEffect(() => {
    if (!error) return;
    pushToast({
      id: "payroll-action-error",
      tone: error.startsWith("لم تُحفظ مسودات") ? "warning" : "danger",
      title: error.startsWith("لم تُحفظ مسودات") ? "مسودات تحتاج استكمال بيانات" : "تعذرت العملية",
      description: error,
      duration: 12000,
    });
  }, [error, pushToast]);

  useEffect(() => {
    if (!message || message.startsWith("تم تحميل")) return;
    pushToast({
      id: "payroll-action-success",
      tone: "success",
      title: "إدارة الرواتب",
      description: message,
      duration: 7000,
    });
  }, [message, pushToast]);

  const loadGenerationRef = useRef(0);
  const historicalPreviewLock = useRef(false);
  const historicalCorrectionLock = useRef(false);
  const [historicalPreviewPending, setHistoricalPreviewPending] =
    useState(false);

  const payrollBounds = payrollMonthBounds(year, month);
  const payrollMonth = payrollBounds.payrollMonth;

  const currentPeriod = currentYearMonth();
  const currentPayrollMonth =
    String(currentPeriod.year) +
    "-" +
    String(currentPeriod.month).padStart(2, "0");

  const isFuturePayrollPeriod = payrollMonth > currentPayrollMonth;

  const refreshHistoricalSettlementState = async (
    entry: PayrollEntryView | null
  ) => {
    if (
      !entry?.id ||
      !["approved", "paid"].includes(String(entry.status || ""))
    ) {
      setSourceCarryovers([]);
      setHistoricalSettlements([]);
      return;
    }

    const [settlements, carryovers] = await Promise.all([
      CoreHrService.listPayrollHistoricalSettlements({
        sourcePayrollEntryId: entry.id,
      }),
      CoreHrService.listPayrollCarryovers({
        employeeId: entry.employeeId,
        sourcePayrollMonth: entry.payrollMonth,
      }),
    ]);

    setHistoricalSettlements(
      settlements.filter(
        (row) => row.sourcePayrollEntryId === entry.id
      )
    );
    setSourceCarryovers(
      carryovers.filter(
        (row) => row.sourcePayrollEntryId === entry.id
      )
    );
  };

  const futureExportExclusionReason = (entry: PayrollEntryView) => {
    if (!entry.payrollSetupComplete) {
      return "إعداد الراتب غير مكتمل.";
    }

    const gosi = entry.gosiSnapshot as any;
    if (!gosi?.policyVersion || !gosi?.insuranceCategory) {
      return "إعداد GOSI غير مكتمل أو غير ساري على الفترة.";
    }

    return "";
  };

  const selectedPeriodExportExclusionReason = (entry: PayrollEntryView) =>
    isFuturePayrollPeriod
      ? futureExportExclusionReason(entry)
      : payrollOfficialExclusionReason(entry);

  const isSelectedPeriodExportEligible = (entry: PayrollEntryView) =>
    !selectedPeriodExportExclusionReason(entry);

  const openPayrollActionMenu = (event: any, entry: PayrollEntryView) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const width = 260;
    const estimatedHeight = 360;
    const gap = 8;
    const edge = 12;

    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    const placement: "above" | "below" =
      spaceBelow >= estimatedHeight + gap || spaceBelow >= spaceAbove
        ? "below"
        : "above";

    const top = placement === "below" ? rect.bottom + gap : rect.top - gap;

    const left = Math.max(
      edge,
      Math.min(
        rect.right - width,
        window.innerWidth - width - edge
      )
    );

    setActionMenu({ entry, top, left, placement });
  };

  const load = async () => {
    if (
      historicalCorrectionLock.current ||
      historicalPreviewLock.current
    ) return;

    const generation = ++loadGenerationRef.current;
    const requestedYear = year;
    const requestedMonth = month;
    const requestIsCurrent = () => generation === loadGenerationRef.current;

    setLoading(true);
    setError("");
    try {
      const [employeeRows, payroll] = await Promise.all([
        CoreHrService.listEmployees({ status: "active" }),
        loadPayrollMonth({ year: requestedYear, month: requestedMonth }),
      ]);
      const eligibleEmployeeRows = employeeRows.filter(isEmployeePayrollEligible);
      const incompleteEmployeeCount = employeeRows.length - eligibleEmployeeRows.length;
      const previewEntries = await generatePayrollEntries({
        year: requestedYear,
        month: requestedMonth,
        currentEntries: payroll.entries,
      });
      if (!requestIsCurrent()) return;
      const savedCount = previewEntries.filter((entry) => entry.saved).length;
      const previewCount = previewEntries.length - savedCount;

      setEmployees(employeeRows);
      setEntries(previewEntries);
      setMessage(
        previewEntries.length
          ? `تم تحميل ${previewEntries.length} سجل مسير: ${savedCount} محفوظ و${previewCount} معاينة دون حفظ.${incompleteEmployeeCount ? ` ${incompleteEmployeeCount} حساب/موظفة نشطة تحتاج استكمال إعدادات الراتب.` : ""}`
          : incompleteEmployeeCount
            ? `تم تحميل الموظفات النشطات، لكن ${incompleteEmployeeCount} حساب/موظفة تحتاج استكمال إعدادات الراتب.`
            : "لا توجد موظفات نشطات مطابقة لهذا الشهر."
      );
    } catch (loadError: any) {
      if (!requestIsCurrent()) return;
      setError(payrollActionErrorMessage(loadError, "تعذر تحميل إدارة الرواتب."));
    } finally {
      if (requestIsCurrent()) setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    return () => {
      loadGenerationRef.current += 1;
    };
  }, [year, month]);

  useEffect(() => {
    let cancelled = false;

    if (
      !selectedEntry?.id ||
      !["approved", "paid"].includes(String(selectedEntry.status || ""))
    ) {
      setSourceCarryovers([]);
      setHistoricalSettlements([]);
      return () => {
        cancelled = true;
      };
    }

    Promise.all([
      CoreHrService.listPayrollHistoricalSettlements({
        sourcePayrollEntryId: selectedEntry.id,
      }),
      CoreHrService.listPayrollCarryovers({
        employeeId: selectedEntry.employeeId,
        sourcePayrollMonth: selectedEntry.payrollMonth,
      }),
    ])
      .then(([settlements, carryovers]) => {
        if (cancelled) return;
        setHistoricalSettlements(
          settlements.filter(
            (row) => row.sourcePayrollEntryId === selectedEntry.id
          )
        );
        setSourceCarryovers(
          carryovers.filter(
            (row) => row.sourcePayrollEntryId === selectedEntry.id
          )
        );
      })
      .catch((settlementError: any) => {
        if (cancelled) return;
        setError(
          payrollActionErrorMessage(settlementError, "تعذر تحميل تسويات الفترة المقفلة.")
        );
      });

    return () => {
      cancelled = true;
    };
  }, [selectedEntry?.id, selectedEntry?.status]);

  const visibleEntries = useMemo(
    () =>
      entries.filter((entry) => {
        if (entry.payrollMonth !== payrollMonth) return false;
        if (employeeFilter !== "all" && entry.employeeId !== employeeFilter) return false;
        if (statusFilter !== "all" && entry.status !== statusFilter) return false;
        return true;
      }),
    [employeeFilter, entries, payrollMonth, statusFilter]
  );

  const orderedPayrollEntries = useMemo(() => {
    const rows = [...visibleEntries];
    if (payrollSort === "name") rows.sort((a, b) => a.employeeName.localeCompare(b.employeeName, "ar"));
    if (payrollSort === "net") rows.sort((a, b) => Number(b.netSalaryHalalas || 0) - Number(a.netSalaryHalalas || 0));
    if (payrollSort === "deductions") rows.sort((a, b) => Number(b.totalDeductionsHalalas || 0) - Number(a.totalDeductionsHalalas || 0));
    return rows;
  }, [visibleEntries, payrollSort]);

  const lateApprovalCandidates = useMemo(
    () =>
      entries.filter(
        (entry) =>
          entry.payrollMonth === payrollMonth &&
          !["approved", "paid"].includes(entry.status)
      ),
    [entries, payrollMonth]
  );

  const selectedLateApprovalEntry = lateApproval
    ? lateApprovalCandidates.find(
        (entry) => entry.employeeId === lateApproval.employeeId
      ) || null
    : null;

  const lateApprovalMaxDate = (() => {
    const yesterday = shiftDateKey(riyadhTodayDateKey(), -1);
    return payrollBounds.monthEnd < yesterday
      ? payrollBounds.monthEnd
      : yesterday;
  })();

  const approvedPaymentEntries = useMemo(
    () =>
      entries.filter(
        (entry) =>
          entry.payrollMonth === payrollMonth &&
          entry.status === "approved"
      ),
    [entries, payrollMonth]
  );

  const paidPaymentEntries = useMemo(
    () =>
      entries.filter(
        (entry) =>
          entry.payrollMonth === payrollMonth &&
          entry.status === "paid"
      ),
    [entries, payrollMonth]
  );

  const paymentControlTargets = paymentControl
    ? paymentControl.mode === "pay-batch"
      ? approvedPaymentEntries
      : paymentControl.mode === "unpay-batch"
        ? paidPaymentEntries
        : paymentControl.entry
          ? [paymentControl.entry]
          : []
    : [];

  const paymentControlTotalHalalas = paymentControlTargets.reduce(
    (total, entry) => total + Math.max(0, Number(entry.netSalaryHalalas || 0)),
    0
  );

  const summary = useMemo(() => {
    return visibleEntries.reduce(
      (acc, entry) => {
        const attendanceReadiness = payrollAttendanceReadiness(entry.attendanceSummary);
        const approvalReadiness = payrollApprovalReadiness(
          entry as unknown as Record<string, unknown>
        );
        const exportEligible = isSelectedPeriodExportEligible(entry);

        acc.count += 1;
        if (entry.saved) acc.saved += 1;
        else acc.preview += 1;
        if (attendancePayrollExempt(entry)) acc.exempt += 1;
        if (exportEligible) acc.exportReady += 1;

        if (entry.payrollSetupComplete) {
          acc.complete += 1;
          acc.base += entry.baseSalaryHalalas;
          acc.allowances += entry.allowancesHalalas;
          acc.additions += payrollOrdinaryAdditionsHalalas(entry);
          acc.overtime += entry.overtimeValueHalalas;
          acc.leaveCompensation += payrollLeaveCompensationHalalas(entry);
          acc.carryover += payrollEntryCarryoverNetHalalas(entry);
          acc.carryoverDeductions += carryoverDeductionHalalas(entry);
          acc.deductions += entry.totalDeductionsHalalas;
          acc.net += entry.netSalaryHalalas;
          const earnedAmount = corePayrollEarnedAmountOrNull(entry);
          if (earnedAmount !== null) acc.earned += earnedAmount;
          else acc.earnedUnavailable += 1;
          if (isFuturePayrollPeriod) {
            if (!exportEligible && entry.payrollSetupComplete) {
              acc.gosiReview += 1;
            }
          } else if (!attendanceReadiness.ready) {
            acc.attendanceReview += 1;
          } else if (!approvalReadiness.ready && approvalReadiness.stage === "gosi") {
            acc.gosiReview += 1;
          }
        } else {
          acc.incomplete += 1;
          const earnedAmount = corePayrollEarnedAmountOrNull(entry);
          if (earnedAmount !== null) acc.earned += earnedAmount;
          else acc.earnedUnavailable += 1;
        }
        if (entry.status === "draft") acc.drafts += 1;
        if (entry.status === "approved") acc.approved += 1;
        if (entry.status === "paid") acc.paid += 1;
        return acc;
      },
      {
        count: 0,
        complete: 0,
        incomplete: 0,
        exportReady: 0,
        attendanceReview: 0,
        gosiReview: 0,
        exempt: 0,
        saved: 0,
        preview: 0,
        base: 0,
        allowances: 0,
        additions: 0,
        overtime: 0,
        leaveCompensation: 0,
        carryover: 0,
        carryoverDeductions: 0,
        deductions: 0,
        net: 0,
        earned: 0, earnedUnavailable: 0,
        drafts: 0,
        approved: 0,
        paid: 0,
      }
    );
  }, [visibleEntries, isFuturePayrollPeriod]);

  // Carryover deductions already belong to totalDeductions; subtract them
  // from that subtotal when reconciling the signed carryover separately.
  // Core clamps each employee's net to zero independently.
  const expectedNetFromVisibleLines = visibleEntries
    .filter((entry) => entry.payrollSetupComplete)
    .reduce(
      (total, entry) =>
        total +
        expectedPayrollNetFromDisplayedLines({
          base: entry.baseSalaryHalalas,
          allowances: entry.allowancesHalalas,
          additions: payrollOrdinaryAdditionsHalalas(entry),
          overtime: entry.overtimeValueHalalas,
          leaveCompensation: payrollLeaveCompensationHalalas(entry),
          signedCarryover: payrollEntryCarryoverNetHalalas(entry),
          carryoverDeductions: carryoverDeductionHalalas(entry),
          totalDeductions: entry.totalDeductionsHalalas,
        }),
      0
    );
  const historicalVariance = visibleEntries.reduce((total, entry) => {
    if (!entry.payrollSetupComplete) return total;
    const approved = evidenceHalalas(payrollPaymentReview(entry).late?.approvedNetHalalas);
    if (approved === null) return total;
    return total + approved - Math.max(0, entry.grossSalaryHalalas - entry.totalDeductionsHalalas);
  }, 0);
  const netReconciliationDifference = summary.net - historicalVariance - expectedNetFromVisibleLines;

  const selectedEmployeeName =
    employeeFilter === "all"
      ? "كل الموظفات"
      : employees.find((employee) => employee.id === employeeFilter)?.name || employeeFilter;
  const selectedStatusLabel = STATUS_LABELS[statusFilter] || statusFilter;
  const officialExportableCount = visibleEntries.filter(
    isPayrollOfficialExportEligible
  ).length;

  const periodExportableCount = visibleEntries.filter(
    isSelectedPeriodExportEligible
  ).length;

  const exportableEntries = includeIncompleteExport
    ? visibleEntries
    : visibleEntries.filter(isSelectedPeriodExportEligible);

  const exportableCount = exportableEntries.length;

  const payrollCycleLabel =
    "فترة الاحتساب: " +
    payrollBounds.monthStart +
    " إلى " +
    payrollBounds.monthEnd +
    " · الصرف المتوقع: " +
    payrollBounds.payDate;

  const payrollPeriodStatus = payrollAccrualPeriodStatus(payrollMonth);

  const payrollPartialLabel = isFuturePayrollPeriod
    ? "فترة مستقبلية — معاينة تقديرية غير معتمدة"
    : payrollPeriodStatus.isPartial
      ? "مسيرة جزئية محسوبة حتى " +
        (payrollPeriodStatus.completedThroughDate || "لم تبدأ الفترة")
      : "مسيرة مكتملة / نهائية";

  const payrollReportInput = () => {
    const exportedEntries = exportableEntries;
    const excludedRows = includeIncompleteExport
      ? []
      : visibleEntries
          .filter((entry) => !isSelectedPeriodExportEligible(entry))
          .map((entry) => ({
            employeeName: entry.employeeName || entry.employeeId || "غير متوفر",
            reason:
              selectedPeriodExportExclusionReason(entry) ||
              "غير قابل للتصدير",
          }));

    return {
      entries: exportedEntries,
      includeIncomplete: includeIncompleteExport,
      isForecast: isFuturePayrollPeriod,
      originalCount: visibleEntries.length,
      excludedRows,
      filters: {
        year,
        month,
        employeeName: selectedEmployeeName,
        statusLabel: selectedStatusLabel,
        periodStartDate: payrollBounds.monthStart,
        periodEndDate: payrollBounds.monthEnd,
        payDate: payrollBounds.payDate,
      },
    };
  };

  const handleExportPayrollPdf = () => {
    exportPayrollReportPdfV2(payrollReportInput());
  };

  const handleExportPayrollExcel = () => {
    exportPayrollReportExcelV2(payrollReportInput());
  };

  const handleExportPayrollMobileExcel = () => {
    exportPayrollReportMobileExcelV2(payrollReportInput());
  };

  const handleGenerate = async (recalculate = false) => {
    if (
      historicalSettingsEntry ||
      historicalCorrectionLock.current ||
      historicalPreviewLock.current
    ) return;
    if (!canManage) return;
    setBusy(recalculate ? "recalculate" : "generate");
    setError("");
    try {
      const carryoverSync = await reconcilePreviousPayrollCarryovers({
        year,
        month,
        employeeId: employeeFilter === "all" ? undefined : employeeFilter,
      });
      const period = await ensurePayrollPeriod(year, month);
      const generated = await generatePayrollEntries({
        year,
        month,
        employeeId: employeeFilter === "all" ? undefined : employeeFilter,
        status: statusFilter === "all" ? undefined : statusFilter,
        currentEntries: entries,
      });
      const withPeriod = generated.map((entry) => ({ ...entry, periodId: entry.periodId || period.id }));
      setEntries((current) => {
        let next = current.filter(
          (entry) =>
            entry.payrollMonth !== payrollMonth ||
            !withPeriod.some((draft) => draft.employeeId === entry.employeeId)
        );
        next = [...next, ...withPeriod];
        return next;
      });
      const carryoverCount = Array.isArray(carryoverSync.results)
        ? carryoverSync.results.filter((row: any) => Number(row?.residualSignedHalalas || 0) !== 0).length
        : 0;
      setMessage(
        (recalculate
          ? `تمت إعادة الحساب للفترة ${period.monthStart} إلى ${period.monthEnd}.`
          : `تم توليد مسيرة الشهر للفترة ${period.monthStart} إلى ${period.monthEnd} كمسودات جاهزة للحفظ.`) +
          (carryoverCount ? ` تمت مزامنة ${carryoverCount} تسوية من الفترة السابقة.` : "")
      );
    } catch (actionError: any) {
      setError(payrollActionErrorMessage(actionError, "تعذر توليد مسيرة الرواتب."));
    } finally {
      setBusy("");
    }
  };

  const handleSaveDrafts = async () => {
    if (
      historicalSettingsEntry ||
      historicalCorrectionLock.current || historicalPreviewLock.current
    ) return;
    if (!canManage) return;
    setBusy("save");
    setError("");
    setMessage("");
    try {
      const candidates = visibleEntries.filter((entry) => !isPayrollSnapshotLocked(entry.status));
      if (!candidates.length) {
        setMessage("لا توجد مسودات قابلة للحفظ ضمن الموظفات المعروضات.");
        return;
      }

      const ready = candidates.filter((entry) => entry.payrollSetupComplete);
      const rejected = candidates
        .filter((entry) => !entry.payrollSetupComplete)
        .map((entry) => ({
          name: entry.employeeName,
          reason: setupMissingLabels(entry).join("، ") || "إعداد الراتب غير مكتمل",
        }));

      const saved: PayrollEntryView[] = [];
      if (ready.length) {
        const period = await ensurePayrollPeriod(year, month);
        for (const entry of ready) {
          try {
            const persisted = await savePayrollDrafts([{ ...entry, periodId: entry.periodId || period.id }]);
            if (persisted.length !== 1) {
              throw new Error("لم يتم حفظ المسودة.");
            }
            saved.push(persisted[0]);
            // Preserve successful writes even if a later employee fails.
            setEntries((current) => replaceEntry(current, persisted[0]));
          } catch (actionError: any) {
            rejected.push({
              name: entry.employeeName,
              reason: payrollActionErrorMessage(actionError, "تعذر حفظ المسودة."),
            });
          }
        }
      }

      setMessage(`تم حفظ ${saved.length} مسودة في نظام الرواتب.`);
      if (rejected.length) {
        setError(`لم تُحفظ مسودات ${rejected.length} موظفة: ${rejected.map((item) => `${item.name} (${item.reason})`).join("؛ ")}.`);
      }
    } catch (actionError: any) {
      setError(payrollActionErrorMessage(actionError, "تعذر حفظ مسودات الرواتب."));
    } finally {
      setBusy("");
    }
  };

  const openBatchPaymentControl = (
    mode: "pay-batch" | "unpay-batch"
  ) => {
    const targets =
      mode === "pay-batch" ? approvedPaymentEntries : paidPaymentEntries;

    if (!targets.length) {
      setError(
        mode === "pay-batch"
          ? "لا توجد رواتب معتمدة جاهزة لتسجيل الدفع."
          : "لا توجد رواتب مسجلة كمدفوعة لإلغاء تسجيلها."
      );
      return;
    }

    setError("");
    setPaymentControl({
      mode,
      entry: null,
      reason: "",
    });
  };

  const openSinglePaymentReversal = (entry: PayrollEntryView) => {
    setError("");
    setPaymentControl({
      mode: "unpay-one",
      entry,
      reason: "",
    });
  };

  const openHistoricalPayment = (entry: PayrollEntryView) => {
    setError("");
    setPaymentControl({ mode: "pay-history", entry, reason: "", paymentDate: "", paidAmountRiyals: "" });
  };

  const historicalPaymentAmount = paymentControl?.mode === "pay-history" &&
    /^\d+(?:\.\d{1,2})?$/.test(paymentControl.paidAmountRiyals || "")
      ? Math.round(Number(paymentControl.paidAmountRiyals) * 100)
      : null;
  const historicalPaymentReady = paymentControl?.mode === "pay-history" &&
    Boolean(paymentControl.paymentDate && paymentControl.reason.trim()) &&
    paymentControl.paymentDate! >= (paymentControl.entry?.payrollMonth || "") + "-01" &&
    paymentControl.paymentDate! <= riyadhTodayDateKey() &&
    historicalPaymentAmount !== null &&
    historicalPaymentAmount === paymentControl.entry?.netSalaryHalalas;

  const submitPaymentControl = async () => {
    if (
      historicalSettingsEntry ||
      historicalCorrectionLock.current ||
      historicalPreviewLock.current
    ) return;
    if (!paymentControl || !canManage || !paymentControlTargets.length) {
      return;
    }

    const history = paymentControl.mode === "pay-history";
    const reversing = paymentControl.mode === "unpay-batch" || paymentControl.mode === "unpay-one";
    if (history && !historicalPaymentReady) return;
    const reason = paymentControl.reason.trim();

    if (reversing && !reason) {
      setError("سبب إلغاء تسجيل الدفع مطلوب.");
      return;
    }

    setBusy(
      paymentControl.mode === "pay-batch"
        ? "pay-batch"
        : paymentControl.mode === "unpay-batch"
          ? "unpay-batch"
          : `${history ? "pay-history" : "unpay"}:${paymentControl.entry?.employeeId || "entry"}`
    );
    setError("");

    let nextEntries = entries;
    let successCount = 0;
    const failures: string[] = [];

    for (const target of paymentControlTargets) {
      try {
        const saved = reversing
          ? await reversePayrollEntryPayment(target, reason)
          : await markPayrollEntryPaid(target, history ? {
              paymentDate: paymentControl.paymentDate!,
              paidNetHalalas: historicalPaymentAmount!,
              reason,
            } : undefined);
        nextEntries = replaceEntry(nextEntries, saved);
        successCount += 1;
      } catch (actionError: any) {
        failures.push(
          `${target.employeeName || target.employeeId}: ${payrollActionErrorMessage(
            actionError,
            reversing
              ? "تعذر إلغاء تسجيل الدفع."
              : "تعذر تسجيل الدفع."
          )}`
        );
      }
    }

    setEntries(nextEntries);
    setPaymentControl(null);

    if (successCount > 0) {
      setMessage(
        reversing
          ? `تم إلغاء تسجيل الدفع عن ${successCount} مسير.`
          : `تم تسجيل ${successCount} مسير كمدفوع.`
      );
    }

    if (failures.length) {
      setError(
        `تم تنفيذ ${successCount} من ${paymentControlTargets.length}. تعذر: ${failures.join(
          " | "
        )}`
      );
    }

    setBusy("");
  };

  const openLateApproval = () => {
    if (!canRecordLateApproval) return;

    const preferred =
      employeeFilter !== "all"
        ? lateApprovalCandidates.find(
            (entry) => entry.employeeId === employeeFilter
          )
        : lateApprovalCandidates[0];

    if (!preferred) {
      setLateApprovalLauncherFeedback(
        "لا توجد مسيرة غير معتمدة لهذه الفترة."
      );
      return;
    }

    setLateApprovalLauncherFeedback("");
    setLateApprovalErrors({});
    setLateApproval({
      employeeId: preferred.employeeId,
      approvalDate: "",
      approvedAmountRiyals: (
        Number(preferred.netSalaryHalalas || 0) / 100
      ).toFixed(2),
      reason: "تم اعتماد المسيرة سابقًا ولم يتم تسجيلها في النظام.",
    });
  };

  const submitLateApproval = async () => {
    if (
      historicalSettingsEntry ||
      historicalCorrectionLock.current ||
      historicalPreviewLock.current
    ) return;
    if (!lateApproval || !selectedLateApprovalEntry || !canRecordLateApproval) {
      return;
    }

    const nextErrors: PayrollLateApprovalErrors = {};
    if (!lateApproval.approvalDate) {
      nextErrors.approvalDate = "اختر تاريخ الاعتماد الفعلي.";
    }

    const amountRaw = lateApproval.approvedAmountRiyals.trim();
    const amountRiyals = Number(amountRaw);
    if (!amountRaw || !Number.isFinite(amountRiyals) || amountRiyals < 0) {
      nextErrors.approvedAmountRiyals = "أدخل المبلغ الذي تم اعتماده فعليًا.";
    }

    const reason = lateApproval.reason.trim();
    if (!reason) {
      nextErrors.reason = "سبب التسجيل المتأخر مطلوب.";
    }

    if (Object.keys(nextErrors).length) {
      nextErrors.form =
        "أكمل الحقول المطلوبة الموضحة باللون الأحمر ثم أعد المحاولة.";
      setLateApprovalErrors(nextErrors);
      focusFirstLateApprovalError();
      return;
    }

    setBusy(`late-approve:${selectedLateApprovalEntry.employeeId}`);
    setLateApprovalErrors({});
    try {
      let approvalEntry = selectedLateApprovalEntry;

      if (!approvalEntry.saved) {
        const period = await ensurePayrollPeriod(year, month);
        const persisted = await savePayrollDrafts([
          {
            ...approvalEntry,
            periodId: approvalEntry.periodId || period.id,
          },
        ]);
        approvalEntry = persisted[0] || approvalEntry;
        if (!approvalEntry.saved || !approvalEntry.id) {
          throw new Error("payroll_late_approval_entry_must_be_saved");
        }
        setEntries((current) => replaceEntry(current, approvalEntry));
      }

      const saved = await recordLatePayrollApproval(
        approvalEntry,
        {
          approvalDate: lateApproval.approvalDate,
          approvedNetHalalas: Math.round(amountRiyals * 100),
          reason,
        }
      );
      setEntries((current) => replaceEntry(current, saved));
      setSelectedEntry((current) =>
        current?.employeeId === saved.employeeId ? saved : current
      );
      setPayrollRowFeedback({
        employeeId: saved.employeeId,
        payrollMonth: saved.payrollMonth,
        tone: "success",
        title: "تم تسجيل الاعتماد المتأخر",
        message: `تم تسجيل اعتماد ${saved.employeeName} بأثر فعلي بتاريخ ${lateApproval.approvalDate}. وقت تسجيل العملية الحالي محفوظ في سجل التدقيق.`,
      });
      setLateApprovalErrors({});
      setLateApproval(null);
    } catch (actionError: any) {
      const complianceItems =
        lateApprovalComplianceItems(
          selectedLateApprovalEntry,
          actionError
        );

      setLateApprovalErrors({
        form: payrollActionErrorMessage(
          actionError,
          "تعذر تسجيل الاعتماد المتأخر."
        ),
        complianceItems:
          complianceItems.length > 0
            ? complianceItems
            : undefined,
      });
    } finally {
      setBusy("");
    }
  };

  const refreshHistoricalPayrollPreview = async (
    entry: PayrollEntryView
  ): Promise<PayrollEntryView> => {
    if (!canCorrectHistoricalSettings || isPayrollSnapshotLocked(entry.status)) {
      throw new Error("لا يمكن إعادة معاينة هذه المسيرة.");
    }

    const next = await previewPayrollEntrySnapshot(entry);

    if (
      next.employeeId !== entry.employeeId ||
      next.payrollMonth !== entry.payrollMonth ||
      isPayrollSnapshotLocked(next.status)
    ) {
      throw new Error("تعذر التحقق من نطاق معاينة الراتب.");
    }

    return next;
  };

  const handleRecalculateEntry = async (entry: PayrollEntryView) => {
    if (
      historicalSettingsEntry ||
      historicalCorrectionLock.current || historicalPreviewLock.current
    ) return;
    if (!canManage || isPayrollSnapshotLocked(entry.status)) return;
    setBusy(`recalc:${entry.employeeId}`);
    try {
      const generated = await generatePayrollEntries({
        year,
        month,
        employeeId: entry.employeeId,
        currentEntries: entries,
      });
      const recalculated = generated[0] || entry;
      const saved = recalculated.id
        ? (await savePayrollDrafts([{ ...recalculated, periodId: recalculated.periodId || entry.periodId }]))[0] || recalculated
        : recalculated;
      const next = saved;
      setEntries((current) => replaceEntry(current, next));
      setSelectedEntry((current) => (current?.employeeId === next.employeeId ? next : current));
      setMessage("تمت إعادة حساب السجل.");
    } catch (actionError: any) {
      setError(payrollActionErrorMessage(actionError, "تعذرت إعادة حساب السجل."));
    } finally {
      setBusy("");
    }
  };

  const openAdjustment = (entry: PayrollEntryView, mode: AdjustmentMode) => {
    setAdjustment({
      mode,
      entry,
      kind: mode === "addition" ? "bonus" : "manual_deduction",
      amount: "",
      reason: "",
      note: "",
    });
  };

  const submitAdjustment = async () => {
    if (
      historicalSettingsEntry ||
      historicalCorrectionLock.current || historicalPreviewLock.current
    ) return;
    if (!adjustment || !canManage || isPayrollSnapshotLocked(adjustment.entry.status)) return;
    const item: PayrollManualItem = {
      id: `manual_${Date.now()}`,
      direction: adjustment.mode,
      kind: adjustment.kind,
      amountHalalas: riyalsToHalalas(adjustment.amount),
      reason: adjustment.reason.trim(),
      note: adjustment.note.trim() || undefined,
      addedBy: "الإدارة",
      addedAt: new Date().toISOString(),
    };
    try {
      assertManualPayrollItem(item);
      const next = {
        ...adjustment.entry,
        additions: adjustment.mode === "addition" ? [...adjustment.entry.additions, item] : adjustment.entry.additions,
        deductions: adjustment.mode === "deduction" ? [...adjustment.entry.deductions, item] : adjustment.entry.deductions,
      };
      setBusy("adjustment");
      const saved = next.id
        ? await updatePayrollEntryAdjustments(next)
        : await previewPayrollEntrySnapshot(next);
      setEntries((current) => replaceEntry(current, saved));
      setSelectedEntry((current) => (current?.employeeId === saved.employeeId ? saved : current));
      setAdjustment(null);
      setMessage("تمت إضافة البند اليدوي.");
    } catch (actionError: any) {
      setError(
        payrollActionErrorMessage(actionError, "تعذر حفظ البند اليدوي.")
      );
    } finally {
      setBusy("");
    }
  };

  const openPartialDeductionDeferral = (
    entry: PayrollEntryView
  ) => {
    if (
      !canManage ||
      isPayrollSnapshotLocked(entry.status)
    ) {
      return;
    }

    const visibleNonStatutoryHalalas = Math.max(
      0,
      Number(entry.totalDeductionsHalalas || 0) -
        Number(entry.insuranceDeductionHalalas || 0) -
        carryoverDeductionHalalas(entry)
    );

    if (visibleNonStatutoryHalalas <= 0) {
      setError(
        "لا توجد خصومات حالية ظاهرة قابلة للتأجيل في هذه المسيرة."
      );
      return;
    }

    setError("");
    setPartialDeductionDeferral({
      entry,
      amountRiyals: "",
      targetPayrollMonth: shiftPayrollMonth(
        entry.payrollMonth,
        1
      ),
      requestKey: payrollPartialDeferralRequestKey(),
      reason: "",
      note: "",
    });
  };

  const submitPartialDeductionDeferral = async () => {
    if (
      historicalSettingsEntry ||
      historicalCorrectionLock.current ||
      historicalPreviewLock.current
    ) return;
    if (
      !partialDeductionDeferral ||
      !canManage ||
      isPayrollSnapshotLocked(
        partialDeductionDeferral.entry.status
      )
    ) {
      return;
    }

    const amountHalalas = riyalsToHalalas(
      partialDeductionDeferral.amountRiyals
    );

    if (amountHalalas <= 0) {
      setError(
        "أدخل مبلغ التأجيل ويجب أن يكون أكبر من صفر."
      );
      return;
    }

    const reason =
      partialDeductionDeferral.reason.trim();

    if (!reason) {
      setError("سبب تأجيل الخصم مطلوب.");
      return;
    }

    if (
      partialDeductionDeferral.targetPayrollMonth <=
      partialDeductionDeferral.entry.payrollMonth
    ) {
      setError(
        "شهر التحصيل يجب أن يكون بعد شهر المسيرة الحالية."
      );
      return;
    }

    setBusy("partial-deduction-deferral");
    setError("");

    try {
      const result =
        await CoreHrService.deferPayrollDeductions({
          employeeId:
            partialDeductionDeferral.entry.employeeId,
          originalPayrollMonth:
            partialDeductionDeferral.entry.payrollMonth,
          targetPayrollMonth:
            partialDeductionDeferral.targetPayrollMonth,
          amountHalalas,
          requestKey:
            partialDeductionDeferral.requestKey,
          reason,
          note:
            partialDeductionDeferral.note.trim() ||
            undefined,
        });

      const [entryYear, entryMonth] =
        partialDeductionDeferral.entry.payrollMonth
          .split("-")
          .map(Number);

      const generated =
        await generatePayrollEntries({
          year: entryYear,
          month: entryMonth,
          employeeId:
            partialDeductionDeferral.entry.employeeId,
          currentEntries: entries,
        });

      const recalculated =
        generated[0] ||
        partialDeductionDeferral.entry;

      const next = recalculated.id
        ? (
            await savePayrollDrafts([
              {
                ...recalculated,
                periodId:
                  recalculated.periodId ||
                  partialDeductionDeferral.entry
                    .periodId,
              },
            ])
          )[0] || recalculated
        : recalculated;

      setEntries((current) =>
        replaceEntry(current, next)
      );

      setSelectedEntry((current) =>
        current?.employeeId === next.employeeId
          ? next
          : current
      );

      const targetMonth =
        partialDeductionDeferral.targetPayrollMonth;

      const remainingHalalas = Math.max(
        0,
        Number(
          result.remainingEligibleAfterHalalas || 0
        )
      );

      setPartialDeductionDeferral(null);

      setMessage(
        `تم تأجيل ${formatPayrollMoney(
          amountHalalas
        )} من خصومات ${next.employeeName} إلى ${targetMonth}.${
          remainingHalalas > 0
            ? ` المتبقي القابل للتأجيل حسب Core: ${formatPayrollMoney(
                remainingHalalas
              )}.`
            : ""
        }`
      );
    } catch (actionError: any) {
      setError(
        payrollActionErrorMessage(
          actionError,
          "تعذر تأجيل جزء من الخصومات."
        )
      );
    } finally {
      setBusy("");
    }
  };

  const openAttendanceDeferral = (entry: PayrollEntryView) => {
    if (
      !canManage ||
      isPayrollSnapshotLocked(entry.status) ||
      Number(entry.missingHoursDeductionHalalas || 0) <= 0
    ) {
      return;
    }
    setAttendanceDeferral({
      entry,
      targetPayrollMonth: shiftPayrollMonth(entry.payrollMonth, 1),
      reason: "",
      note: "",
    });
  };

  const submitAttendanceDeferral = async () => {
    if (
      historicalSettingsEntry ||
      historicalCorrectionLock.current ||
      historicalPreviewLock.current
    ) return;
    if (!attendanceDeferral || !canManage || isPayrollSnapshotLocked(attendanceDeferral.entry.status)) return;
    const reason = attendanceDeferral.reason.trim();
    if (!reason) {
      setError("سبب التأجيل مطلوب.");
      return;
    }
    if (attendanceDeferral.targetPayrollMonth <= attendanceDeferral.entry.payrollMonth) {
      setError("شهر التحصيل يجب أن يكون بعد شهر الخصم الأصلي.");
      return;
    }

    setBusy("attendance-deferral");
    setError("");
    try {
      await CoreHrService.deferAttendanceDeduction({
        employeeId: attendanceDeferral.entry.employeeId,
        originalPayrollMonth: attendanceDeferral.entry.payrollMonth,
        targetPayrollMonth: attendanceDeferral.targetPayrollMonth,
        reason,
        note: attendanceDeferral.note.trim() || undefined,
      });

      const [entryYear, entryMonth] = attendanceDeferral.entry.payrollMonth.split("-").map(Number);
      const generated = await generatePayrollEntries({
        year: entryYear,
        month: entryMonth,
        employeeId: attendanceDeferral.entry.employeeId,
        currentEntries: entries,
      });
      const recalculated = generated[0] || attendanceDeferral.entry;
      const next = recalculated.id
        ? (await savePayrollDrafts([{ ...recalculated, periodId: recalculated.periodId || attendanceDeferral.entry.periodId }]))[0] || recalculated
        : recalculated;
      setEntries((current) => replaceEntry(current, next));
      setSelectedEntry((current) => (current?.employeeId === next.employeeId ? next : current));
      const targetMonth = attendanceDeferral.targetPayrollMonth;
      setAttendanceDeferral(null);
      setMessage(`تم تأجيل خصم الحضور إلى ${targetMonth} مع حفظ سبب القرار وسجل الالتزام.`);
    } catch (actionError: any) {
      setError(payrollActionErrorMessage(actionError, "تعذر تأجيل خصم الحضور."));
    } finally {
      setBusy("");
    }
  };

  const handleApprove = async (entry: PayrollEntryView) => {
    if (
      historicalSettingsEntry ||
      historicalCorrectionLock.current || historicalPreviewLock.current
    ) return;
    if (!canManage || paymentMode !== "two_step" || entry.status === "paid") return;
    const approvalReadiness = payrollApprovalReadiness(
      entry as unknown as Record<string, unknown>
    );
    if (!approvalReadiness.ready) {
      setPayrollRowFeedback({
        employeeId: entry.employeeId,
        payrollMonth: entry.payrollMonth,
        tone: "danger",
        title: "تعذر اعتماد الراتب",
        message: approvalReadiness.message,
      });
      return;
    }

    setPayrollRowFeedback((current) =>
      current?.employeeId === entry.employeeId && current.payrollMonth === entry.payrollMonth
        ? null
        : current
    );
    setBusy(`approve:${entry.employeeId}`);
    try {
      await reconcilePreviousPayrollCarryovers({
        year,
        month,
        employeeId: entry.employeeId,
      });
      const regenerated = await generatePayrollEntries({
        year,
        month,
        employeeId: entry.employeeId,
        currentEntries: entries,
      });
      const approvalEntry = regenerated[0] || entry;
      const payrollMoney = readCorePayrollAccrual(approvalEntry);
      if (!payrollMoney.accrualAvailable) throw new Error("نتيجة الاستحقاق من الخادم غير متاحة. أعد تحميل المسير.");
      if (payrollMoney.isPartial) {
        setApprovalConfirmationError("");
        setApprovalConfirmation({
          entry: approvalEntry,
          expectedNetHalalas: payrollMoney.expectedNetHalalas,
        });
        return;
      }
      const saved = await approvePayrollEntry(approvalEntry);
      setEntries((current) => replaceEntry(current, saved));
      setPayrollRowFeedback({
        employeeId: saved.employeeId,
        payrollMonth: saved.payrollMonth,
        tone: "success",
        title: "تم اعتماد الراتب",
        message: `تم اعتماد مسيرة ${saved.employeeName} بنجاح.`,
      });
    } catch (actionError: any) {
      setPayrollRowFeedback({
        employeeId: entry.employeeId,
        payrollMonth: entry.payrollMonth,
        tone: "danger",
        title: "تعذر اعتماد الراتب",
        message: payrollActionErrorMessage(actionError, "تعذر اعتماد الراتب."),
      });
    } finally {
      setBusy("");
    }
  };

  const submitApprovalConfirmation = async () => {
    if (
      historicalSettingsEntry ||
      historicalCorrectionLock.current || historicalPreviewLock.current
    ) return;
    if (!approvalConfirmation || !canManage || paymentMode !== "two_step") return;
    const entry = approvalConfirmation.entry;
    setBusy(`approve:${entry.employeeId}`);
    setApprovalConfirmationError("");
    try {
      const saved = await approvePayrollEntry(entry);
      setEntries((current) => replaceEntry(current, saved));
      setSelectedEntry((current) =>
        current?.employeeId === saved.employeeId ? saved : current
      );
      setApprovalConfirmation(null);
      setApprovalConfirmationError("");
      setPayrollRowFeedback({
        employeeId: saved.employeeId,
        payrollMonth: saved.payrollMonth,
        tone: "success",
        title: "تم اعتماد الراتب",
        message: `تم اعتماد مسيرة ${saved.employeeName} بنجاح.`,
      });
    } catch (actionError: any) {
      setApprovalConfirmationError(
        payrollActionErrorMessage(actionError, "تعذر اعتماد الراتب.")
      );
    } finally {
      setBusy("");
    }
  };

  const handlePaid = async (entry: PayrollEntryView) => {
    if (
      historicalSettingsEntry ||
      historicalCorrectionLock.current || historicalPreviewLock.current
    ) return;
    if (!canManage) return;
    if (!entry.payrollSetupComplete) {
      setError("لا يمكن تسجيل الراتب كمدفوع قبل إكمال بيانات الراتب.");
      return;
    }
    const attendanceReadiness = payrollAttendanceReadiness(
      entry.attendanceSummary
    );
    if (!attendanceReadiness.ready) {
      setError(attendanceReadiness.message);
      return;
    }
    if (entry.status !== "approved") {
      setError("لا يمكن تسجيل الراتب كمدفوع قبل اعتماده.");
      return;
    }
    setBusy(`paid:${entry.employeeId}`);
    try {
      const saved = await markPayrollEntryPaid(entry);
      setEntries((current) => replaceEntry(current, saved));
      setMessage("تم تسجيل الراتب كمدفوع.");
    } catch (actionError: any) {
      setError(payrollActionErrorMessage(actionError, "تعذر تسجيل الدفع."));
    } finally {
      setBusy("");
    }
  };

  const openHistoricalSettlement = (entry: PayrollEntryView) => {
    if (!canManage || !entry.id) return;

    const pending = sourceCarryovers.find(
      (row) => row.status === "pending"
    );
    if (!pending) {
      setError(
        "لا يوجد فرق مالي معلّق لهذه الفترة. التعديلات غير المالية لا تنشئ مبالغ للترحيل."
      );
      return;
    }

    setError("");
    setHistoricalSettlementDraft({
      entry,
      direction: pending.direction,
      amountRiyals: (
        Math.max(0, Number(pending.amountHalalas || 0)) / 100
      ).toFixed(2),
      settlementMethod: "bank_transfer",
      settlementDate: riyadhTodayDateKey(),
      reason: pending.reason || "تسوية مباشرة لفرق فترة مقفلة.",
      reference: "",
      note: "",
    });
  };

  const submitHistoricalSettlement = async () => {
    if (
      historicalSettingsEntry ||
      historicalCorrectionLock.current ||
      historicalPreviewLock.current
    ) return;
    if (!historicalSettlementDraft || !canManage) return;
    const amountRiyals = Number(
      historicalSettlementDraft.amountRiyals
    );
    if (!Number.isFinite(amountRiyals) || amountRiyals <= 0) {
      setError("مبلغ التسوية يجب أن يكون أكبر من صفر.");
      return;
    }
    if (!historicalSettlementDraft.reason.trim()) {
      setError("سبب التسوية اللاحقة مطلوب.");
      return;
    }

    setBusy("historical-settlement");
    setError("");
    try {
      await CoreHrService.recordPayrollHistoricalSettlement({
        sourcePayrollEntryId:
          historicalSettlementDraft.entry.id!,
        direction: historicalSettlementDraft.direction,
        amountHalalas: Math.round(amountRiyals * 100),
        settlementMethod:
          historicalSettlementDraft.settlementMethod,
        settlementDate:
          historicalSettlementDraft.settlementDate,
        reason: historicalSettlementDraft.reason.trim(),
        reference:
          historicalSettlementDraft.reference.trim() || null,
        note: historicalSettlementDraft.note.trim() || null,
      });

      await refreshHistoricalSettlementState(
        historicalSettlementDraft.entry
      );
      setHistoricalSettlementDraft(null);
      setMessage(
        "تم تسجيل التسوية على الفترة الأصلية بدون تغيير الراتب المقفل، وتم تحديث أي مبلغ متبقٍ للترحيل."
      );
    } catch (actionError: any) {
      setError(
        payrollActionErrorMessage(
          actionError,
          "تعذر تسجيل التسوية اللاحقة."
        )
      );
    } finally {
      setBusy("");
    }
  };

  const submitHistoricalSettlementVoid = async () => {
    if (
      historicalSettingsEntry ||
      historicalCorrectionLock.current ||
      historicalPreviewLock.current
    ) return;
    if (!historicalSettlementVoidDraft || !canManage) return;
    const reason =
      historicalSettlementVoidDraft.reason.trim();
    if (!reason) {
      setError("سبب إلغاء التسوية مطلوب.");
      return;
    }

    setBusy("historical-settlement-void");
    setError("");
    try {
      await CoreHrService.voidPayrollHistoricalSettlement(
        historicalSettlementVoidDraft.settlement.id,
        reason
      );
      await refreshHistoricalSettlementState(selectedEntry);
      setHistoricalSettlementVoidDraft(null);
      setMessage(
        "تم إلغاء تسجيل التسوية وإعادة احتساب الفرق المتبقي للترحيل."
      );
    } catch (actionError: any) {
      setError(
        payrollActionErrorMessage(
          actionError,
          "تعذر إلغاء التسوية."
        )
      );
    } finally {
      setBusy("");
    }
  };

  const handleReopen = (entry: PayrollEntryView) => {
    const visibility = payrollActionVisibility({
      status: entry.status,
      payrollSetupComplete: entry.payrollSetupComplete,
      canManage,
      role,
    });
    if (!visibility.canReopen) return;
    setReopenDraft({
      entry,
      reason: "إعادة احتساب الحضور بعد تحديث سياسة الغياب",
    });
  };

  const submitReopen = async () => {
    if (
      historicalSettingsEntry ||
      historicalCorrectionLock.current ||
      historicalPreviewLock.current
    ) return;
    if (!reopenDraft) return;
    const reason = reopenDraft.reason.trim();
    if (!reason) {
      setError("سبب إعادة فتح الراتب مطلوب.");
      return;
    }

    const entry = reopenDraft.entry;
    setBusy(`reopen:${entry.employeeId}`);
    setError("");
    try {
      const saved = await reopenPayrollEntry(entry, {
        reason,
        status: "draft",
      });
      setEntries((current) => replaceEntry(current, saved));
      setSelectedEntry((current) =>
        current?.employeeId === saved.employeeId ? saved : current
      );
      setReopenDraft(null);
      setMessage(
        "تمت إعادة فتح الراتب. يمكنك الآن إعادة الحساب ثم الاعتماد من جديد."
      );
    } catch (actionError: any) {
      setError(
        payrollActionErrorMessage(actionError, "تعذرت إعادة فتح الراتب.")
      );
    } finally {
      setBusy("");
    }
  };

  return (
    <section className="dsv2-page dsv2-payroll-page payroll-page payroll-workspace-v4" dir="rtl">
      <header className="dsv2-page-head payroll-page-head">
        <div className="payroll-page-heading">
          <span className="dsv2-badge dsv2-badge--gold">نظام الرواتب</span>
          <h1 className="dsv2-page-title">إدارة الرواتب</h1>
          <p className="dsv2-page-subtitle">إنشاء ومراجعة واعتماد مسيرات الرواتب الشهرية للموظفات.</p>
        </div>
        <button
          type="button"
          className="dsv2-btn dsv2-btn--secondary"
          onClick={() => void load()}
          disabled={loading || Boolean(historicalSettingsEntry) || historicalPreviewPending}
        >
          <FiRefreshCw className={loading ? "is-spinning" : ""} />
          تحديث البيانات
        </button>
      </header>

      <div className="payroll-v4-kpis">
        <article><span>الرواتب الأساسية</span><strong>{formatPayrollMoney(summary.base)}</strong><small>{summary.count} موظف بالمسير</small></article>
        <article><span>الخصومات</span><strong>{formatPayrollMoney(summary.deductions)}</strong><small>إجمالي خصومات الفترة</small></article>
        <article><span>المستحق حتى اليوم</span><strong>{summary.earnedUnavailable > 0 ? "غير مكتمل" : formatPayrollMoney(summary.earned)}</strong><small>{summary.earnedUnavailable > 0 ? `بيانات غير متاحة لـ ${summary.earnedUnavailable} موظفة` : "حسب الفترة المحددة"}</small></article>
        <article className="is-net"><span>الصافي المتوقع</span><strong>{formatPayrollMoney(summary.net)}</strong><small>{summary.exportReady} جاهز للتصدير</small></article>
      </div>
      <section className="dsv2-card dsv2-card--padded payroll-control-panel">
        <div className="payroll-filter-grid">
          <label className="dsv2-field">
            <span className="dsv2-field__label">الشهر</span>
            <DashboardSelectV2
              value={String(month)}
              options={PAYROLL_MONTH_OPTIONS}
              onChange={(value) => {
                if (historicalSettingsEntry || historicalCorrectionLock.current || historicalPreviewLock.current) return;
                setMonth(Number(value));
              }}
            />
          </label>
          <label className="dsv2-field">
            <span className="dsv2-field__label">السنة</span>
            <DashboardNumberInputV2
              className="dsv2-input"
              min="2020"
              max="2100"
              value={year}
              onChange={(event) => {
                if (historicalSettingsEntry || historicalCorrectionLock.current || historicalPreviewLock.current) return;
                setYear(Number(event.target.value));
              }}
            />
          </label>
          <label className="dsv2-field">
            <span className="dsv2-field__label">الموظفة</span>
            <DashboardSelectV2
              value={employeeFilter}
              options={[
                { value: "all", label: "كل الموظفات" },
                ...employees.map((employee) => ({
                  value: employee.id,
                  label: employee.name || employee.id,
                })),
              ]}
              onChange={setEmployeeFilter}
            />
          </label>
          <label className="dsv2-field">
            <span className="dsv2-field__label">حالة الراتب</span>
            <DashboardSelectV2
              value={statusFilter}
              options={Object.entries(STATUS_LABELS).map(([value, label]) => ({ value, label }))}
              onChange={setStatusFilter}
            />
          </label>
        </div>

        <section className="payroll-payment-policy" aria-label="سياسة تسجيل الرواتب">
          <div>
            <strong>سياسة تسجيل الرواتب</strong>
            <span aria-live="polite">{paymentMode === "direct" ? "اعتماد وصرف مباشر" : paymentMode === "two_step" ? "اعتماد ثم صرف" : policyFailed ? "تعذّر تحميل سياسة الصرف" : "جارٍ تحميل السياسة…"}</span>
          </div>
          {policyFailed ? (
            <button type="button" className="dsv2-btn dsv2-btn--secondary" disabled={Boolean(busy)}
              onClick={() => setPolicyReload(n => n + 1)}>إعادة المحاولة</button>
          ) : null}
          {canSetPaymentMode && paymentMode && !nextMode ? (
            <button type="button" className="dsv2-btn dsv2-btn--secondary" disabled={Boolean(busy)}
              onClick={() => setNextMode(paymentMode === "direct" ? "two_step" : "direct")}>تغيير السياسة</button>
          ) : null}
          {canSetPaymentMode && paymentMode && nextMode ? (
            <div className="payroll-policy-review" role="group" aria-label="تأكيد تغيير سياسة الرواتب">
              <p>{nextMode === "direct"
                ? "تفعيل الاعتماد وتسجيل الصرف بخطوة واحدة لكل مسودة محفوظة في هذه المنشأة؟"
                : "تفعيل الاعتماد أولًا، ثم تسجيل الصرف في خطوة مستقلة لهذه المنشأة؟"}
                {" "}يبقى الاعتماد المتأخر متاحًا، ولا يتغير أي راتب سابق.</p>
              <button type="button" className="dsv2-btn dsv2-btn--secondary" disabled={Boolean(busy)}
                onClick={() => setNextMode(null)}>إلغاء</button>
              <button type="button" className="dsv2-btn dsv2-btn--primary" disabled={Boolean(busy)}
                onClick={async () => {
                  if (policyLock.current || !canSetPaymentMode || !nextMode) return;
                  policyLock.current = true;
                  setBusy("payment-policy");
                  setError("");
                  setMessage("");
                  try {
                    const savedPolicy = await CoreHrService.setPayrollPaymentPolicy(nextMode);
                    setPaymentMode(savedPolicy.mode);
                    setNextMode(null);
                    setMessage("تم تحديث سياسة تسجيل الرواتب للمنشأة.");
                  } catch (e) {
                    setError(payrollActionErrorMessage(e, "تعذّر تعديل سياسة الصرف."));
                    setPolicyReload(n => n + 1);
                  } finally {
                    policyLock.current = false;
                    setBusy("");
                  }
                }}>تأكيد تغيير السياسة</button>
            </div>
          ) : null}
        </section>
        <div className="payroll-actions-bar">
          <div className="payroll-actions-group payroll-actions-group--workflow">
            <button
              type="button"
              className="dsv2-btn dsv2-btn--secondary"
              onClick={() => void handleGenerate(false)}
              disabled={!canManage || Boolean(busy)}
            >
              <FiSliders /> تحديث المعاينة
            </button>
            <button
              type="button"
              className="dsv2-btn dsv2-btn--secondary"
              onClick={() => void handleGenerate(true)}
              disabled={!canManage || Boolean(busy)}
            >
              <FiRefreshCw /> إعادة الحساب
            </button>
            <button
              type="button"
              className="dsv2-btn dsv2-btn--primary"
              onClick={() => void handleSaveDrafts()}
              disabled={!canManage || Boolean(busy)}
            >
              <FiSave /> {busy === "save" ? "جاري حفظ المسودات..." : "حفظ المسودات"}
            </button>
            <button
              type="button"
              className="dsv2-btn dsv2-btn--secondary"
              onClick={openLateApproval}
              disabled={
                !canRecordLateApproval ||
                Boolean(busy) ||
                isFuturePayrollPeriod
              }
              title="لتوثيق اعتماد تم فعليًا في تاريخ سابق ولم يُسجل وقتها"
            >
              <FiClock /> تسجيل اعتماد متأخر
            </button>
            <button
              type="button"
              className="dsv2-btn dsv2-btn--secondary"
              onClick={() => openBatchPaymentControl("pay-batch")}
              disabled={
                !canManage ||
                Boolean(busy) ||
                approvedPaymentEntries.length === 0
              }
              title="يسجل كل الرواتب المعتمدة في المسيرة كمدفوعة"
            >
              <FiDollarSign /> تسجيل دفع المسيرة
            </button>

            <button
              type="button"
              className="dsv2-btn dsv2-btn--secondary"
              onClick={() => openBatchPaymentControl("unpay-batch")}
              disabled={
                !canManage ||
                Boolean(busy) ||
                paidPaymentEntries.length === 0
              }
              title="يرجع الرواتب المسجلة كمدفوعة إلى حالة معتمد مع عكس آثار الدفع"
            >
              <FiUnlock /> إلغاء تسجيل دفع المسيرة
            </button>
          </div>

          {lateApprovalLauncherFeedback ? (
            <DashboardActionFeedbackV2
              compact
              revealOnMount
              tone="danger"
              title="تعذر فتح الاعتماد المتأخر"
              description={lateApprovalLauncherFeedback}
            />
          ) : null}

          <div className="payroll-actions-group payroll-actions-group--exports">
            <button
              type="button"
              className="dsv2-btn dsv2-btn--secondary"
              onClick={handleExportPayrollPdf}
              disabled={loading}
            >
              <FiFileText /> PDF
            </button>
            <button
              type="button"
              className="dsv2-btn dsv2-btn--secondary"
              onClick={handleExportPayrollExcel}
              disabled={loading}
            >
              <FiDownload /> Excel
            </button>
            <button
              type="button"
              className="dsv2-btn dsv2-btn--secondary"
              onClick={handleExportPayrollMobileExcel}
              disabled={loading}
              title="نسخة Excel رأسية ومضبوطة للعرض على الجوال"
            >
              <FiDownload /> Excel جوال
            </button>
          </div>

          <div className="payroll-export-meta">
            <span className="dsv2-badge dsv2-badge--success">
              {isFuturePayrollPeriod
                ? "معاينة مستقبلية: قابل للتصدير " +
                  periodExportableCount +
                  " من " +
                  visibleEntries.length +
                  " — غير معتمدة"
                : includeIncompleteExport
                  ? "مراجعة داخلية: سيتم تصدير " +
                    exportableCount +
                    " · الجاهز رسميًا " +
                    officialExportableCount
                  : "جاهز للتصدير الرسمي " +
                    officialExportableCount +
                    " من " +
                    visibleEntries.length}
            </span>
            <label className="payroll-export-option">
              <input
                type="checkbox"
                checked={includeIncompleteExport}
                onChange={(event) => setIncludeIncompleteExport(event.target.checked)}
              />
              <span>تضمين غير الجاهز للمراجعة الداخلية</span>
            </label>
          </div>
        </div>
      </section>

      <div className="payroll-period-banner">
        <FiClock />
        <span>{payrollCycleLabel}</span>
        <strong>{payrollPartialLabel}</strong>
      </div>



      {!canManage ? <div className="payroll-alert is-readonly">وضع قراءة فقط: يمكنك مراجعة الرواتب دون تعديلها.</div> : null}

      {summary.incomplete > 0 || summary.gosiReview > 0 ? (
        <div className="payroll-alert is-warning payroll-setup-warning" role="status">
          <FiAlertTriangle />
          <div>
            <strong>يوجد موظفون يحتاجون استكمال إعداد الراتب أو GOSI قبل الاعتماد أو التصدير الرسمي.</strong>
            <small>سبب النقص ظاهر داخل كل صف. الموظف المعفى من الحضور لا يحتاج ساعات شهر أو ساعات يومية.</small>
          </div>
        </div>
      ) : null}

      <details className="payroll-v4-financial-details"><summary>تفاصيل الملخص المالي ومطابقة المسيرة</summary>
      <section className="dsv2-card payroll-financial-summary">
        <div className="payroll-financial-head">
          <div>
            <span className="payroll-overview-eyebrow">الملخص المالي</span>
            <h2>أرقام الفترة الحالية</h2>
          </div>
          <span className="dsv2-badge">{payrollMonth}</span>
        </div>
        <div className="payroll-financial-grid">
          <div className="payroll-financial-item"><span>إجمالي الرواتب الأساسية</span><strong>{formatPayrollMoney(summary.base)}</strong></div>
          <div className="payroll-financial-item"><span>البدلات التعاقدية</span><strong>{formatPayrollMoney(summary.allowances)}</strong></div>
          <div className="payroll-financial-item is-positive"><span>الإضافات والمكافآت</span><strong>{formatPayrollMoney(summary.additions)}</strong></div>
          <div className="payroll-financial-item is-positive"><span>الأوفر تايم</span><strong>{formatPayrollMoney(summary.overtime)}</strong></div>
          <div className="payroll-financial-item"><span>تعويض رصيد الإجازات</span><strong>{formatPayrollMoney(summary.leaveCompensation)}</strong></div>
          <div className="payroll-financial-item"><span>تسويات فترات سابقة (صافي)</span><strong>{summary.carryover > 0 ? "+" : summary.carryover < 0 ? "−" : ""}{formatPayrollMoney(Math.abs(summary.carryover))}</strong></div>
          <div className="payroll-financial-item is-negative"><span>الخصومات</span><strong>{formatPayrollMoney(summary.deductions)}</strong></div>
          <div className="payroll-financial-item is-accrued"><span>المستحق حتى اليوم</span><strong>{summary.earnedUnavailable > 0 ? "غير مكتمل" : formatPayrollMoney(summary.earned)}</strong></div>
          <div className="payroll-financial-item is-net"><span>الصافي المتوقع</span><strong>{formatPayrollMoney(summary.net)}</strong></div>
        </div>
        <p className="small text-muted">التسويات الموجبة تضاف للمستحقات، والتسويات السالبة مدرجة ضمن إجمالي الخصومات؛ لا تُخصم مرتين.</p>
        {historicalVariance !== 0 ? (
          <p>الاعتماد المتأخر {historicalVariance > 0 ? "أعلى" : "أقل"} من صافي الإجماليات المسجلة بمقدار {formatPayrollMoney(Math.abs(historicalVariance))}. راجع التسويات في تفاصيل الموظفة قبل اتخاذ أي إجراء.</p>
        ) : null}
        {Math.abs(netReconciliationDifference) > 0 ? (
          <div className="payroll-alert is-warning" role="alert">تعذر مطابقة صافي المسيرة مع البنود الظاهرة؛ فرق المطابقة: {formatPayrollMoney(Math.abs(netReconciliationDifference))}. يلزم فحص مصدر البنود قبل الاعتماد.</div>
        ) : null}
        <div className="payroll-status-strip" aria-label="حالات المسيرات">
          <span>المسودات <strong>{summary.drafts}</strong></span>
          <span>المعتمدة <strong>{summary.approved}</strong></span>
          <span>المدفوعة <strong>{summary.paid}</strong></span>
        </div>
      </section>

      </details>
      <div className="payroll-v4-tabs" aria-label="أقسام إدارة الرواتب">
        <button type="button" aria-pressed={workspaceTab === "payroll"} onClick={() => setWorkspaceTab("payroll")}>مسيرات الرواتب <span>{summary.count}</span></button>
        <button type="button" aria-pressed={workspaceTab === "readiness"} onClick={() => setWorkspaceTab("readiness")}>الجاهزية والمراجعة <span>{summary.count - summary.exportReady}</span></button>
        <button type="button" aria-pressed={workspaceTab === "compliance"} onClick={() => setWorkspaceTab("compliance")}>الامتثال والسلف</button>
      </div>
      <div hidden={workspaceTab !== "readiness"}>
      <section className="payroll-readiness-overview" aria-label="حالة جاهزية الرواتب">
        <div className="payroll-overview-head">
          <div>
            <span className="payroll-overview-eyebrow">جاهزية المسيرة</span>
            <h2>صورة واضحة قبل الاعتماد والتصدير</h2>
          </div>
          <div className="payroll-overview-source">
            <span>{summary.saved} محفوظ</span>
            <span>{summary.preview} معاينة غير محفوظة</span>
          </div>
        </div>
        <div className="payroll-readiness-grid">
          <article className="payroll-readiness-card is-total">
            <span>الموظفون بالمسير</span>
            <strong>{summary.count}</strong>
            <small>المؤهلون حاليًا مع حفظ السجلات التاريخية المقفلة</small>
          </article>
          <article className="payroll-readiness-card is-ready">
            <span>
              {isFuturePayrollPeriod ? "جاهزون للمعاينة" : "جاهزون للتصدير"}
            </span>
            <strong>{summary.exportReady}</strong>
            <small>
              {isFuturePayrollPeriod
                ? "إعداد الراتب وGOSI جاهزان؛ الحضور يبدأ مع الفترة"
                : "الراتب والحضور وGOSI جاهزة"}
            </small>
          </article>
          <article className="payroll-readiness-card is-setup">
            <span>يحتاج إعداد راتب</span>
            <strong>{summary.incomplete}</strong>
            <small>حقول مالية أساسية ناقصة</small>
          </article>
          <article className="payroll-readiness-card is-attendance">
            <span>يحتاج مراجعة حضور</span>
            <strong>{summary.attendanceReview}</strong>
            <small>الإعداد المالي مكتمل لكن الحضور غير جاهز</small>
          </article>
          <article className="payroll-readiness-card is-setup">
            <span>يحتاج إعداد GOSI</span>
            <strong>{summary.gosiReview}</strong>
            <small>الراتب والحضور جاهزان لكن التأمينات غير مكتملة للفترة</small>
          </article>
          <article className="payroll-readiness-card is-exempt">
            <span>معفون من البصمة</span>
            <strong>{summary.exempt}</strong>
            <small>راتب شهري مستقل عن الحضور والانصراف</small>
          </article>
        </div>
      </section>
      <section className="dsv2-table-card payroll-table-section" aria-label="مركز معالجة جاهزية الرواتب">
        <header className="payroll-table-section__head">
          <div>
            <h2 className="dsv2-section-title">مركز معالجة جاهزية الرواتب</h2>
            <p className="dsv2-section-caption">الفترة: {payrollMonth} — تظهر أول مشكلة مانعة لكل مسودة أو معاينة. لا تتغير المسيرات المقفلة من هنا.</p>
          </div>
          <button type="button" disabled={loading || Boolean(busy) || Boolean(historicalSettingsEntry) || historicalPreviewPending} onClick={() => void load()}>إعادة فحص الجاهزية</button>
        </header>
        {entries.filter(entry => entry.payrollMonth === payrollMonth && !isPayrollSnapshotLocked(entry.status) && !payrollApprovalReadiness(entry as unknown as Record<string, unknown>).ready).map(entry => {
          const issue = payrollApprovalReadiness(entry as unknown as Record<string, unknown>);
          return (
            <article className="payroll-readiness-card is-setup" key={`${entry.employeeId}:${entry.payrollMonth}`}>
              <strong>{entry.employeeName}</strong>
              <small>{issue.message}</small>
              <small>{issue.stage === "setup" || issue.stage === "gosi" ? "راجع تاريخ سريان الإعدادات للفترة المحددة، ولا تفترض أن الإعداد الحالي صالح للأشهر السابقة." : issue.stage === "attendance" ? "راجع ربط الحضور والسجلات للفترة المحددة." : "راجع مصدر الخصم ومستنداته قبل التصنيف أو التسوية."}</small>
              <div className="payroll-row-badges">
                <button type="button" onClick={() => setSelectedEntry(entry)}>عرض التفاصيل</button>
                {canManage && (issue.stage === "setup" || issue.stage === "gosi") ? <a className="payroll-action-link" href={employeePayrollPath(entry)}>فتح إعدادات الراتب</a> : null}
                {canCorrectHistoricalSettings &&
                issue.stage === "setup" &&
                !isPayrollSnapshotLocked(entry.status) ? (
                  <button
                    type="button"
                    disabled={
                      loading ||
                      Boolean(busy) ||
                      Boolean(historicalSettingsEntry) ||
                      historicalPreviewPending
                    }
                    onClick={() => {
                      if (
                        loading ||
                        busy ||
                        historicalSettingsEntry ||
                        historicalCorrectionLock.current || historicalPreviewLock.current ||
                        !canCorrectHistoricalSettings ||
                        isPayrollSnapshotLocked(entry.status)
                      ) return;

                      setSelectedEntry(null);
                      setActionMenu(null);
                      setHistoricalSettingsEntry(entry);
                    }}
                  >
                    تصحيح راتب هذا الشهر
                  </button>
                ) : null}
                {canManage && issue.stage === "attendance" ? <a className="payroll-action-link" href={`/dashboard/employees/${encodeURIComponent(entry.employeeId)}/attendance`}>فتح ملف الحضور</a> : null}
                {canManage && issue.stage === "deduction" ? <button type="button" onClick={() => openDeductionReview(entry.employeeId)}>فتح الامتثال والسلف</button> : null}
              </div>
            </article>
          );
        })}
        {!loading && !entries.some(entry => entry.payrollMonth === payrollMonth && !isPayrollSnapshotLocked(entry.status) && !payrollApprovalReadiness(entry as unknown as Record<string, unknown>).ready) ? <p className="dsv2-section-caption">لا توجد عوائق جاهزية في المسودات والمعاينات المحملة.</p> : null}
      </section>

      </div>
      <div hidden={workspaceTab !== "compliance"}>
      <PayrollComplianceWorkspace
        key={JSON.stringify([payrollMonth, reviewRequest.sequence])}
        initialEmployeeId={reviewRequest.employeeId}
        onClassified={() => void load()}
        employees={employees}
        payrollMonth={payrollMonth}
        canManage={canManage}
      />      </div>
      <div hidden={workspaceTab !== "payroll"} className="payroll-v4-table-panel">
      <section className="dsv2-table-card payroll-table-section">
        <header className="payroll-table-section__head">
          <div>
            <span className="payroll-overview-eyebrow">تفاصيل الموظفين</span>
            <h2 className="dsv2-section-title">مسيرات الموظفات</h2>
            <p className="dsv2-section-caption">تظهر المسيرات للموظفين المؤهلين حاليًا، وتبقى السجلات المعتمدة/المدفوعة التاريخية ظاهرة حتى بعد إيقاف الموظف. السجل غير المحفوظ يظهر كمعاينة آمنة حتى تضغط حفظ المسودات.</p>
          </div>
          <div className="payroll-table-counts">
            <label className="payroll-v3-sort">ترتيب العرض
              <DashboardSelectV2 value={payrollSort} onChange={setPayrollSort} options={[{value: "original", label: "الترتيب الأصلي"}, {value: "name", label: "الاسم"}, {value: "net", label: "الصافي المتوقع (الأعلى)"}, {value: "deductions", label: "الخصومات (الأعلى)"}]} />
            </label>
            <span className="dsv2-badge">{visibleEntries.length} سجل</span>
            <span className="dsv2-badge dsv2-badge--success">
              {summary.exportReady}{" "}
              {isFuturePayrollPeriod ? "جاهز للمعاينة" : "جاهز للتصدير"}
            </span>
          </div>
        </header>
        <div className="dsv2-table-scroll payroll-table-wrap">
          <table className="dsv2-table payroll-table payroll-v3-grid">
          <thead>
            <tr>
              <th>الموظف</th>
              <th>الراتب الأساسي</th>
              <th>الاستحقاقات الإضافية</th>
              <th>الخصومات</th>
              <th>تسويات فترات سابقة</th>
              <th>المستحق / المتوقع</th>
              <th>الجاهزية</th>
              <th>الحالة</th>
              <th>الإجراءات</th>
            </tr>
          </thead>
          <tbody>
            {orderedPayrollEntries.map((entry) => {
              const approvalReadiness = payrollApprovalReadiness(
                entry as unknown as Record<string, unknown>
              );
              const exportEligible = isSelectedPeriodExportEligible(entry);
              const attendanceReadiness = payrollAttendanceReadiness(entry.attendanceSummary);
              const payrollExempt = attendancePayrollExempt(entry);
              const setupBlocked = !entry.payrollSetupComplete;
              const attendanceReview =
                !isFuturePayrollPeriod &&
                entry.payrollSetupComplete &&
                !attendanceReadiness.ready;
              const gosiReview =
                entry.payrollSetupComplete &&
                (isFuturePayrollPeriod
                  ? !isSelectedPeriodExportEligible(entry)
                  : attendanceReadiness.ready &&
                    !approvalReadiness.ready &&
                    approvalReadiness.stage === "gosi");
              const exclusionReason = exportEligible
                ? ""
                : selectedPeriodExportExclusionReason(entry);
              const manualAdjustments = hasManualAdjustments(entry);
              const payrollMoney = readCorePayrollAccrual(entry);
              const rowState =
                isFuturePayrollPeriod && exportEligible
                  ? "is-future"
                  : exportEligible
                    ? "is-ready"
                    : setupBlocked
                  ? "is-setup-blocked"
                  : attendanceReview
                    ? "is-attendance-review"
                    : "is-blocked";
              return (
                <tr className={`payroll-row ${rowState}`} key={`${entry.employeeId}:${entry.payrollMonth}`}>
                  <td className="payroll-employee-cell">
                    <button type="button" className="payroll-v3-name" onClick={() => setSelectedEntry(entry)}>{entry.employeeName}</button>
                    {entry.jobTitle ? <small>{entry.jobTitle}</small> : null}
                    <div className="payroll-row-badges">
                      <span className={`payroll-mini-badge ${entry.saved ? "is-saved" : "is-preview"}`}>
                        {entry.saved ? "محفوظ" : "معاينة غير محفوظة"}
                      </span>
                      {manualAdjustments ? <span className="payroll-mini-badge is-manual">بنود يدوية</span> : null}
                    </div>
                    {payrollRowFeedback?.employeeId === entry.employeeId &&
                    payrollRowFeedback.payrollMonth === entry.payrollMonth ? (
                      <DashboardActionFeedbackV2
                        compact
                        tone={payrollRowFeedback.tone}
                        title={payrollRowFeedback.title}
                        description={payrollRowFeedback.message}
                        className="payroll-row-feedback"
                      />
                    ) : null}
                  </td>
                  <td className="payroll-money-cell">
                    <strong>{formatBaseSalary(entry)}</strong>
                    {!entry.payrollSetupComplete ? (
                      <small><a href={employeePayrollPath(entry)}>إعداد الراتب</a></small>
                    ) : null}
                  </td>
                  <td className="payroll-money-cell is-positive">
                    <button type="button" className="payroll-v3-amount" onClick={() => setSelectedEntry(entry)}>
                      {formatPayrollMoney(Number(entry.allowancesHalalas || 0) + payrollOrdinaryAdditionsHalalas(entry) + Number(entry.overtimeValueHalalas || 0) + payrollLeaveCompensationHalalas(entry) )}
                    </button>
                    <small>تفاصيل الاستحقاقات</small>
                  </td>
                  <td className="payroll-money-cell is-negative">
                    <button type="button" className="payroll-v3-amount" onClick={() => setSelectedEntry(entry)}>{formatPayrollMoney(Math.max(0, entry.totalDeductionsHalalas - carryoverDeductionHalalas(entry)))}</button>
                    <small>دون تسويات الفترات السابقة</small>
                  </td>
                  <td className="payroll-money-cell">
                    <strong>{formatPreviousPeriodAdjustment(entry)}</strong>
                  </td>
                  <td className="payroll-net-cell">
                    <button type="button" className="payroll-v3-amount" onClick={() => setSelectedEntry(entry)}>{payrollMoney.accrualAvailable ? formatPayrollMoney(payrollMoney.earnedToDateHalalas) : corePayrollAccrualUnavailableReason(entry, payrollMoney)}</button>
                    {entry.payrollSetupComplete && approvalReadiness.stage === "gosi" ? (
          <div className="payroll-alert is-warning">
            <FiAlertTriangle />
            <div>
              <strong>إعداد GOSI غير جاهز لهذه الفترة.</strong>
              <small>{approvalReadiness.message}</small>
            </div>
          </div>
        ) : null}

        {entry.payrollSetupComplete && payrollMoney.isPartial ? (
                      <>
                        <small>المتوقع {formatPayrollMoney(payrollMoney.expectedNetHalalas)}</small>
                        <small>حتى {payrollMoney.completedThroughDate || "لم تبدأ الفترة"}</small>
                      </>
                    ) : null}
                  </td>
                  <td className="payroll-readiness-cell">
                    <span
                      className={
                        "payroll-readiness-badge " +
                        (isFuturePayrollPeriod && exportEligible
                          ? "is-future"
                          : exportEligible
                            ? "is-ready"
                            : setupBlocked || gosiReview
                              ? "is-setup"
                              : "is-attendance")
                      }
                    >
                      {isFuturePayrollPeriod && exportEligible
                        ? "معاينة مستقبلية"
                        : exportEligible
                          ? "جاهز للتصدير"
                          : setupBlocked
                            ? "يحتاج إعداد راتب"
                            : gosiReview
                              ? "يحتاج إعداد GOSI"
                              : attendanceReview ? "يحتاج مراجعة حضور" : "يحتاج مراجعة"}
                    </span>
                    {payrollExempt ? <span className="payroll-mini-badge is-exempt">معفى من البصمة</span> : null}
                    {isFuturePayrollPeriod && exportEligible ? (
                      <small className="payroll-readiness-reason">
                        الحضور لم يبدأ بعد؛ الكشف تقديري حتى بدء الفترة.
                      </small>
                    ) : null}
                    {attendanceReview ? (
                      <>
                        <small className="payroll-readiness-reason">{attendanceReadiness.message || attendanceLinkLabel(entry)}</small>
                        <small className="payroll-readiness-reason">
                          {entry.payrollMonth} · {attendanceLinkLabel(entry)} · البصمات المرتبطة {entry.attendanceSummary.attendanceRecordCount ?? 0}
                        </small>
                        {canManage && <a className="payroll-action-link" href={`/dashboard/employees/${encodeURIComponent(entry.employeeId)}/attendance`}>فتح ملف الحضور</a>}
                      </>
                    ) : null}
                    {!exportEligible && !attendanceReview && exclusionReason ? (
                      <>
                        <small className="payroll-readiness-reason">{exclusionReason}</small>
                        {canManage && approvalReadiness.stage === "deduction" && (
                          <button type="button" className="payroll-action-link" onClick={() => openDeductionReview(entry.employeeId)}>
                            مراجعة خصومات {entry.payrollMonth}
                          </button>
                        )}
                      </>
                    ) : null}
                  </td>
                  <td><span className={`payroll-status ${statusClass(entry.status)}`}>{STATUS_LABELS[entry.status] || entry.status}</span></td>
                  <td>
                    <button
                      type="button"
                      className="payroll-actions-trigger"
                      onClick={(event) => openPayrollActionMenu(event, entry)}
                    >
                      الإجراءات
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
          </table>
          {loading ? <p className="payroll-empty">جاري تحميل الموظفين وحساب معاينة المسيرة...</p> : null}
          {!loading && !visibleEntries.length ? (
            <p className="payroll-empty">لا توجد موظفات نشطات مطابقة للفلاتر الحالية.</p>
          ) : null}
        </div>
      </section>

      </div>

      {actionMenu
        ? createPortal(
            <div
              className="dashboard-v2 payroll-actions-layer"
              dir="rtl"
              onMouseDown={() => setActionMenu(null)}
            >
              <div
                className="payroll-actions-popover"
                role="menu"
                style={{
                  top: actionMenu.top,
                  left: actionMenu.left,
                  transform:
                    actionMenu.placement === "above"
                      ? "translateY(-100%)"
                      : undefined,
                  transformOrigin:
                    actionMenu.placement === "above"
                      ? "bottom right"
                      : "top right",
                }}
                onMouseDown={(event) => event.stopPropagation()}
              >
                {(() => {
                  const entry = actionMenu.entry;
                  const actions = payrollActionVisibility({
                    status: entry.status,
                    payrollSetupComplete: entry.payrollSetupComplete,
                    canManage,
                    role,
                  });

                  const deferredAttendanceHalalas =
                    attendanceDeferredAmountHalalas(entry);

                  const deferredAttendanceTarget =
                    attendanceDeferralTargetMonth(entry);

                  const approvalReadiness = payrollApprovalReadiness(
                    entry as unknown as Record<string, unknown>
                  );

                  return (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setActionMenu(null);
                          setSelectedEntry(entry);
                        }}
                      >
                        <FiEye /> عرض التفاصيل
                      </button>

                      {canCorrectHistoricalSettings &&
                      !isPayrollSnapshotLocked(entry.status) ? (
                        <button
                          type="button"
                          disabled={
                            loading ||
                            Boolean(busy) ||
                            Boolean(historicalSettingsEntry) ||
                            historicalPreviewPending
                          }
                          onClick={() => {
                            if (
                              loading ||
                              busy ||
                              historicalSettingsEntry ||
                              historicalCorrectionLock.current || historicalPreviewLock.current ||
                              !canCorrectHistoricalSettings ||
                              isPayrollSnapshotLocked(entry.status)
                            ) return;

                            setActionMenu(null);
                            setSelectedEntry(null);
                            setHistoricalSettingsEntry(entry);
                          }}
                        >
                          تصحيح إعدادات راتب الشهر
                        </button>
                      ) : null}

                      <button
                        type="button"
                        disabled={!actions.canRecalculate}
                        onClick={() => {
                          setActionMenu(null);
                          void handleRecalculateEntry(entry);
                        }}
                      >
                        إعادة الحساب
                      </button>

                      <button
                        type="button"
                        disabled={!actions.canEditAdjustments}
                        onClick={() => {
                          setActionMenu(null);
                          openAdjustment(entry, "deduction");
                        }}
                      >
                        إضافة خصم
                      </button>

                      <button
                        type="button"
                        disabled={!actions.canEditAdjustments}
                        onClick={() => {
                          setActionMenu(null);
                          openAdjustment(entry, "addition");
                        }}
                      >
                        إضافة استحقاق
                      </button>

                      {Math.max(
                        0,
                        Number(entry.totalDeductionsHalalas || 0) -
                          Number(entry.insuranceDeductionHalalas || 0) -
                          carryoverDeductionHalalas(entry)
                      ) > 0 &&
                      !isPayrollSnapshotLocked(entry.status) ? (
                        <button
                          type="button"
                          disabled={
                            !actions.canEditAdjustments ||
                            busy ===
                              "partial-deduction-deferral"
                          }
                          onClick={() => {
                            setActionMenu(null);
                            openPartialDeductionDeferral(entry);
                          }}
                        >
                          <FiClock /> تأجيل جزء من الخصومات
                        </button>
                      ) : null}

                      {deferredAttendanceHalalas > 0 ? (
                        <span className="payroll-action-help">
                          <small>
                            خصم حضور مؤجل (لا يخصم هذه الفترة) — التحصيل في{" "}
                            {deferredAttendanceTarget || "شهر لاحق"}
                          </small>
                          <a
                            className="payroll-action-link"
                            href={employeePayrollPath(entry)}
                            onClick={() => setActionMenu(null)}
                          >
                            إدارة الالتزام
                          </a>
                        </span>
                      ) : Number(entry.missingHoursDeductionHalalas || 0) > 0 &&
                        !isPayrollSnapshotLocked(entry.status) ? (
                        <button
                          type="button"
                          disabled={
                            !actions.canEditAdjustments ||
                            busy === "attendance-deferral"
                          }
                          onClick={() => {
                            setActionMenu(null);
                            openAttendanceDeferral(entry);
                          }}
                        >
                          تأجيل خصم الحضور
                        </button>
                      ) : null}

                      {actions.showApprove && paymentMode === "direct" && canDirect ? (
                        <button type="button" disabled={!actions.canApprove || !approvalReadiness.ready || !entry.saved || !entry.paymentRevision || Boolean(busy)} onClick={() => {
                          setActionMenu(null);
                          setDirectDay(riyadhTodayDateKey());
                          setDirectEntry(entry);
                          setDirectReason("");
                          setDirectError("");
                        }}>{!entry.saved || !entry.paymentRevision ? "احفظ المسودة قبل الصرف" : "اعتماد وتسجيل الصرف"}</button>
                      ) : null}
                      {actions.showApprove && paymentMode === "two_step" ? (
                        <button
                          type="button"
                          disabled={
                            !actions.canApprove ||
                            !approvalReadiness.ready
                          }
                          onClick={() => {
                            setActionMenu(null);
                            void handleApprove(entry);
                          }}
                        >
                          اعتماد
                        </button>
                      ) : null}

                      {actions.showMarkPaid ? (
                        <button
                          type="button"
                          disabled={!actions.canMarkPaid}
                          onClick={() => {
                            setActionMenu(null);
                            void handlePaid(entry);
                          }}
                        >
                          تسجيل كمدفوع
                        </button>
                      ) : null}

                      {actions.showMarkPaid && ["owner", "admin", "hr", "accountant"].includes(String(role || "").trim().toLowerCase()) ? (
                        <button
                          type="button"
                          disabled={!actions.canMarkPaid}
                          onClick={() => {
                            setActionMenu(null);
                            openHistoricalPayment(entry);
                          }}
                        >
                          تسجيل صرف سابق
                        </button>
                      ) : null}

                      {actions.showReopen ? (
                        <button
                          type="button"
                          disabled={!actions.canReopen}
                          onClick={() => {
                            setActionMenu(null);
                            handleReopen(entry);
                          }}
                        >
                          <FiUnlock /> إعادة فتح الراتب
                        </button>
                      ) : null}
                    </>
                  );
                })()}
              </div>
            </div>,
            document.body
          )
        : null}

      {historicalSettingsEntry &&
      canCorrectHistoricalSettings &&
      !isPayrollSnapshotLocked(historicalSettingsEntry.status) ? (
        <HistoricalPayrollSettingsModal
          key={`${historicalSettingsEntry.employeeId}:${historicalSettingsEntry.payrollMonth}`}
          employeeId={historicalSettingsEntry.employeeId}
          employeeName={historicalSettingsEntry.employeeName}
          payrollMonth={historicalSettingsEntry.payrollMonth}
          baselineBaseSalaryHalalas={
            historicalSettingsEntry.baseSalaryHalalas
          }
          baselineAllowancesHalalas={
            historicalSettingsEntry.allowancesHalalas
          }
          onClose={() => {
            if (
              historicalCorrectionLock.current ||
              historicalPreviewLock.current
            ) return;
            setHistoricalSettingsEntry(null);
          }}
          onBeforeSave={() => {
            if (
              historicalCorrectionLock.current ||
              historicalPreviewLock.current ||
              loading ||
              busy ||
              !canCorrectHistoricalSettings ||
              isPayrollSnapshotLocked(historicalSettingsEntry.status)
            ) {
              throw new Error("توجد عملية مالية أخرى قيد التنفيذ.");
            }

            historicalCorrectionLock.current = true;
            setHistoricalPreviewPending(true);
            loadGenerationRef.current += 1;

            setSelectedEntry(null);
            setActionMenu(null);
            setApprovalConfirmation(null);
            setDirectEntry(null);
            setLateApproval(null);
            setAdjustment(null);
            setPaymentControl(null);
            setPartialDeductionDeferral(null);
            setAttendanceDeferral(null);
            setHistoricalSettlementDraft(null);
            setHistoricalSettlementVoidDraft(null);
            setReopenDraft(null);
          }}
          onSaveNotSent={() => {
            if (historicalPreviewLock.current) {
              throw new Error("core_payroll:historical_preview_in_progress");
            }

            historicalCorrectionLock.current = false;
            setHistoricalPreviewPending(false);
          }}
          onSaved={async (expected) => {
            if (
              !historicalCorrectionLock.current ||
              historicalPreviewLock.current
            ) {
              throw new Error("إعادة المعاينة قيد التنفيذ.");
            }

            const correctedEntry = historicalSettingsEntry;

            historicalPreviewLock.current = true;
            setHistoricalPreviewPending(true);

            // Cancel the authority of any older load request.
            loadGenerationRef.current += 1;
            setLoading(false);

            // Discard dialogs holding obsolete financial snapshots.
            setSelectedEntry(null);
            setActionMenu(null);
            setApprovalConfirmation(null);
            setDirectEntry(null);
            setLateApproval(null);
            setAdjustment(null);
            setPaymentControl(null);

            try {

              // Invalidate the previous financial preview.
              setEntries((current) =>
                current.map((row) =>
                  row.employeeId === correctedEntry.employeeId &&
                  row.payrollMonth === correctedEntry.payrollMonth &&
                  !isPayrollSnapshotLocked(row.status)
                    ? {
                        ...row,
                        payrollSetupComplete: false,
                        paymentRevision: undefined,
                      }
                    : row
                )
              );

              const next = await refreshHistoricalPayrollPreview(
                correctedEntry
              );

              if (
                next.employeeId !== expected.employeeId ||
                next.payrollMonth !== expected.payrollMonth ||
                next.baseSalaryHalalas !== expected.baseSalaryHalalas ||
                next.allowancesHalalas !== expected.allowancesHalalas ||
                !matchesHistoricalPayrollWageVersion(
                  next.wageSourceUpdatedAt,
                  expected.payrollMonth,
                  expected.expectedRevision
                )
              ) {
                throw new Error("core_payroll:historical_preview_mismatch");
              }

              // Replace only the existing employee/month row.
              // Preserve approved and paid financial snapshots.
              setEntries((current) =>
                current.map((row) =>
                  row.employeeId === next.employeeId &&
                  row.payrollMonth === next.payrollMonth &&
                  !isPayrollSnapshotLocked(row.status)
                    ? next
                    : row
                )
              );

              setMessage(
                expected.reconciledConflict
                  ? "تمت مزامنة أحدث إعداد مالي محفوظ. لم يتم تأكيد تنفيذ التصحيح المطلوب."
                  : "تم تحديث معاينة الراتب."
              );

              return next;
            } finally {
              historicalPreviewLock.current = false;

            }
          }}
          onCompleted={() => {
            historicalCorrectionLock.current = false;
            setHistoricalPreviewPending(false);
            setHistoricalSettingsEntry(null);
          }}
        />
      ) : null}

      {selectedEntry ? (
        <PayrollDetailsModal
          entry={selectedEntry}
          onClose={() => setSelectedEntry(null)}
          onAdd={(mode) => openAdjustment(selectedEntry, mode)}
          canManage={canManage}
          sourceCarryovers={sourceCarryovers}
          historicalSettlements={historicalSettlements}
          onRecordHistoricalSettlement={() =>
            openHistoricalSettlement(selectedEntry)
          }
          onVoidHistoricalSettlement={(settlement) =>
            setHistoricalSettlementVoidDraft({
              settlement,
              reason: "",
            })
          }
          onExportPayslipPdf={async () => {
            try {
              const exclusionReason = selectedPeriodExportExclusionReason(selectedEntry);
              if (isFuturePayrollPeriod && exclusionReason) throw new Error(exclusionReason);
              await exportPayrollPayslipPdfV2({
                entry: selectedEntry,
                sourceCarryovers,
                payrollBounds,
                isForecast: isFuturePayrollPeriod,
                allowReview: true,
              });
            } catch (exportError) {
              pushToast({
                id: "payroll-payslip-export-error",
                tone: "danger",
                title: "تعذر تصدير كشف الراتب",
                description: payrollActionErrorMessage(exportError, "تعذر إنشاء الملف."),
                duration: 12000,
              });
            }
          }}
          onExportPayslipExcel={async () => {
            try {
              const exclusionReason = selectedPeriodExportExclusionReason(selectedEntry);
              if (isFuturePayrollPeriod && exclusionReason) throw new Error(exclusionReason);
              await exportPayrollPayslipExcelV2({
                entry: selectedEntry,
                sourceCarryovers,
                payrollBounds,
                isForecast: isFuturePayrollPeriod,
                allowReview: true,
              });
            } catch (exportError) {
              pushToast({
                id: "payroll-payslip-export-error",
                tone: "danger",
                title: "تعذر تصدير كشف الراتب",
                description: payrollActionErrorMessage(exportError, "تعذر إنشاء الملف."),
                duration: 12000,
              });
            }
          }}
          onExportPayslipMobileExcel={async () => {
            try {
              const exclusionReason = selectedPeriodExportExclusionReason(selectedEntry);
              if (isFuturePayrollPeriod && exclusionReason) throw new Error(exclusionReason);
              await exportPayrollPayslipMobileExcelV2({
                entry: selectedEntry,
                sourceCarryovers,
                payrollBounds,
                isForecast: isFuturePayrollPeriod,
                allowReview: true,
              });
            } catch (exportError) {
              pushToast({
                id: "payroll-payslip-export-error",
                tone: "danger",
                title: "تعذر تصدير كشف الراتب",
                description: payrollActionErrorMessage(exportError, "تعذر إنشاء الملف."),
                duration: 12000,
              });
            }
          }}
          payrollBounds={payrollBounds}
        />
      ) : null}

      {historicalSettlementDraft ? createPortal(
        <div
          className="dashboard-v2 payroll-modal-backdrop"
          role="presentation"
          onMouseDown={() => setHistoricalSettlementDraft(null)}
        >
          <aside
            className="payroll-modal payroll-adjustment-modal dsv2-workflow-reference"
            role="dialog"
            aria-modal="true"
            aria-label="تسجيل تسوية لاحقة"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header>
              <div>
                <span>تسوية بعد إقفال الفترة</span>
                <h2>{historicalSettlementDraft.entry.employeeName}</h2>
                <p>
                  الراتب الأصلي لن يتغير. سيتم فقط توثيق الدفع/التحصيل
                  وتخفيض الفرق المعلّق.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setHistoricalSettlementDraft(null)}
                aria-label="إغلاق"
              >
                <FiX />
              </button>
            </header>

            <label>
              <span>نوع التسوية</span>
              <input
                readOnly
                value={
                  historicalSettlementDraft.direction === "addition"
                    ? "دفع فرق للموظفة"
                    : "تحصيل فرق من الموظفة"
                }
              />
            </label>

            <label>
              <span>المبلغ</span>
              <DashboardNumberInputV2
                min="0.01"
                step="0.01"
                value={historicalSettlementDraft.amountRiyals}
                onChange={(event) =>
                  setHistoricalSettlementDraft({
                    ...historicalSettlementDraft,
                    amountRiyals: event.target.value,
                  })
                }
              />
            </label>

            <label>
              <span>طريقة التسوية</span>
              <DashboardSelectV2
                value={historicalSettlementDraft.settlementMethod}
                options={[
                  { value: "bank_transfer", label: "تحويل بنكي" },
                  { value: "cash", label: "نقدًا" },
                  { value: "other", label: "طريقة أخرى" },
                ]}
                onChange={(value) =>
                  setHistoricalSettlementDraft({
                    ...historicalSettlementDraft,
                    settlementMethod:
                      value as PayrollHistoricalSettlementDraft["settlementMethod"],
                  })
                }
              />
            </label>

            <label>
              <span>تاريخ الدفع/التحصيل</span>
              <DashboardDatePickerV2
                value={historicalSettlementDraft.settlementDate}
                max={riyadhTodayDateKey()}
                onChange={(value) =>
                  setHistoricalSettlementDraft({
                    ...historicalSettlementDraft,
                    settlementDate: value,
                  })
                }
                clearable={false}
              />
            </label>

            <label>
              <span>السبب</span>
              <textarea
                value={historicalSettlementDraft.reason}
                onChange={(event) =>
                  setHistoricalSettlementDraft({
                    ...historicalSettlementDraft,
                    reason: event.target.value,
                  })
                }
              />
            </label>

            <label>
              <span>مرجع التحويل / السند</span>
              <input
                value={historicalSettlementDraft.reference}
                onChange={(event) =>
                  setHistoricalSettlementDraft({
                    ...historicalSettlementDraft,
                    reference: event.target.value,
                  })
                }
              />
            </label>

            <label>
              <span>ملاحظة اختيارية</span>
              <textarea
                value={historicalSettlementDraft.note}
                onChange={(event) =>
                  setHistoricalSettlementDraft({
                    ...historicalSettlementDraft,
                    note: event.target.value,
                  })
                }
              />
            </label>

            <footer>
              <button
                type="button"
                onClick={() => setHistoricalSettlementDraft(null)}
              >
                إلغاء
              </button>
              <button
                type="button"
                className="is-primary"
                disabled={busy === "historical-settlement"}
                onClick={() => void submitHistoricalSettlement()}
              >
                تسجيل التسوية
              </button>
            </footer>
          </aside>
        </div>,
        document.body
      ) : null}

      {historicalSettlementVoidDraft ? createPortal(
        <div
          className="dashboard-v2 payroll-modal-backdrop"
          role="presentation"
          onMouseDown={() => setHistoricalSettlementVoidDraft(null)}
        >
          <aside
            className="payroll-modal payroll-adjustment-modal dsv2-workflow-reference"
            role="dialog"
            aria-modal="true"
            aria-label="إلغاء تسوية لاحقة"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header>
              <div>
                <span>تصحيح سجل التسوية</span>
                <h2>إلغاء التسوية</h2>
              </div>
              <button
                type="button"
                onClick={() => setHistoricalSettlementVoidDraft(null)}
                aria-label="إغلاق"
              >
                <FiX />
              </button>
            </header>
            <label>
              <span>سبب الإلغاء</span>
              <textarea
                value={historicalSettlementVoidDraft.reason}
                onChange={(event) =>
                  setHistoricalSettlementVoidDraft({
                    ...historicalSettlementVoidDraft,
                    reason: event.target.value,
                  })
                }
              />
            </label>
            <footer>
              <button
                type="button"
                onClick={() => setHistoricalSettlementVoidDraft(null)}
              >
                رجوع
              </button>
              <button
                type="button"
                className="is-primary"
                disabled={busy === "historical-settlement-void"}
                onClick={() => void submitHistoricalSettlementVoid()}
              >
                تأكيد الإلغاء
              </button>
            </footer>
          </aside>
        </div>,
        document.body
      ) : null}

      {directEntry ? createPortal(
        <div className="dashboard-v2 payroll-modal-backdrop" dir="rtl"
          onKeyDown={e => { if (e.key === "Escape" && !busy) setDirectEntry(null); }}>
          <aside className="payroll-modal payroll-payment-control-modal dsv2-workflow-reference payroll-direct-modal" role="dialog" aria-modal="true" aria-label="تأكيد الاعتماد والصرف">
            <header><div><span>اعتماد وتسجيل صرف فعلي</span><h2>{directEntry.employeeName} — <bdi dir="ltr">{directEntry.payrollMonth}</bdi></h2></div></header>
            <div className="payroll-direct-summary">
              <div>الإجمالي <strong>{formatPayrollMoney(directEntry.grossSalaryHalalas)}</strong></div>
              <div>إجمالي الخصومات <strong>{formatPayrollMoney(directEntry.totalDeductionsHalalas)}</strong></div>
              <div>السلف (ضمن الخصومات) <strong>{formatPayrollMoney(directEntry.advancesHalalas)}</strong></div>
              <div>الالتزامات (ضمن الخصومات) <strong>{formatPayrollMoney(payrollObligationDeductionTotal(directEntry.deductions || []))}</strong></div>
              <div className="payroll-direct-net">صافي الصرف <strong>{formatPayrollMoney(directEntry.netSalaryHalalas)}</strong></div>
              <div>تاريخ الاعتماد والصرف <strong dir="ltr">{directDay}</strong></div>
            </div>
            <p>سجّل فقط إذا سلّمت المبلغ اليوم بتوقيت الرياض. هذا الإجراء يوثّق الصرف ولا ينفّذ تحويلًا بنكيًا.</p>
            {directEntry.payrollMonth < directDay.slice(0, 7) ? (
              <p className="payroll-direct-warning">هذه مسيرة شهر سابق. إذا تم الصرف سابقًا، استخدم الاعتماد المتأخر وتسجيل صرف سابق بالتواريخ الفعلية.</p>
            ) : (
              <p>يشمل الاعتماد الشهر كاملًا. أي فرق حضور بعد الصرف يُراجع كتسوية مستقلة للفترة التالية.</p>
            )}
            <label className="payroll-payment-control-reason"><span>مرجع الصرف أو إثباته</span><textarea autoFocus maxLength={1000} placeholder="رقم الحوالة أو مرجع سند الصرف" disabled={Boolean(busy)} value={directReason} onChange={(e) => setDirectReason(e.target.value)} /></label>
            {directError ? <p role="alert">{directError}</p> : null}
            <footer><button type="button" disabled={Boolean(busy)} onClick={() => setDirectEntry(null)}>إلغاء</button>
              <button type="button" className="is-primary" disabled={Boolean(busy) || !directReason.trim() || paymentMode !== "direct"} onClick={async () => {
                if (directLock.current || !canDirect || paymentMode !== "direct" || !directReason.trim()) return;
                if (directDay !== riyadhTodayDateKey()) {
                  setDirectError("تغيّر اليوم بتوقيت الرياض. أغلق النافذة وراجع تاريخ الصرف الفعلي.");
                  return;
                }
                directLock.current = true; setBusy("direct-payment"); setDirectError(""); setError(""); setMessage("");
                try {
                  const saved = await recordDirectPayrollPayment(directEntry, directReason.trim(), directDay);
                  setEntries((current) => replaceEntry(current, saved));
                  setSelectedEntry((current) => current?.id === saved.id ? saved : current);
                  setDirectEntry(null); setMessage("تم اعتماد الراتب وتسجيل صرفه.");
                } catch (e) { setDirectError(payrollActionErrorMessage(e, "تعذر تسجيل الصرف. تحقق من حالة المسيرة قبل إعادة المحاولة.")); }
                finally { directLock.current = false; setBusy(""); }
              }}>تأكيد الاعتماد والصرف</button></footer>
          </aside>
        </div>, document.body
      ) : null}

      {paymentControl ? createPortal(
        <div
          className="dashboard-v2 payroll-modal-backdrop"
          role="presentation"
          onMouseDown={() => setPaymentControl(null)}
        >
          <aside
            className={"payroll-modal payroll-payment-control-modal dsv2-workflow-reference" + (paymentControl.mode === "pay-history" ? " payroll-history-v2" : "")}
            role="dialog"
            aria-modal="true"
            aria-label="إدارة تسجيل الدفع"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header>
              <div>
                <span>
                  {paymentControl.mode === "pay-history"
                    ? "توثيق صرف تم بالفعل"
                    : paymentControl.mode === "pay-batch"
                    ? "تأكيد تنفيذ الدفع"
                    : "تصحيح تسجيل الدفع"}
                </span>
                <h2>
                  {paymentControl.mode === "pay-history"
                    ? `تسجيل صرف سابق — ${paymentControl.entry?.employeeName || ""}`
                    : paymentControl.mode === "pay-batch"
                    ? "تسجيل دفع المسيرة"
                    : paymentControl.mode === "unpay-batch"
                      ? "إلغاء تسجيل دفع المسيرة"
                      : `إلغاء تسجيل دفع ${paymentControl.entry?.employeeName || ""}`}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setPaymentControl(null)}
                aria-label="إغلاق"
              >
                <FiX />
              </button>
            </header>

            <div
              className={
                "payroll-payment-control-summary " +
                (paymentControl.mode === "pay-batch" || paymentControl.mode === "pay-history"
                  ? "is-pay"
                  : "is-reversal")
              }
            >
              {paymentControl.mode === "pay-batch" || paymentControl.mode === "pay-history" ? (
                <FiDollarSign />
              ) : (
                <FiUnlock />
              )}
              <div>
                <strong>
                  {paymentControlTargets.length}{" "}
                  {paymentControlTargets.length === 1 ? "مسير" : "مسيرات"}
                </strong>
                <span>
                  الإجمالي:{" "}
                  {formatPayrollMoney(paymentControlTotalHalalas)}
                </span>
              </div>
            </div>

            {paymentControl.mode === "pay-history" ? (
              <>
                <div className="payroll-payment-control-note">
                  <FiAlertTriangle />
                  <p>سجل بيانات التحويل الفعلي فقط. يجب أن يطابق المبلغ صافي الراتب المعتمد. لا ينفذ هذا الإجراء تحويلًا جديدًا.</p>
                </div>
                <label className="payroll-payment-control-reason">
                  <span>تاريخ الصرف الفعلي</span>
                  <HistoricalPaymentDateField
                    value={paymentControl.paymentDate || ""}
                    min={(paymentControl.entry?.payrollMonth || "") + "-01"}
                    max={riyadhTodayDateKey()}
                    onChange={(paymentDate) => setPaymentControl({ ...paymentControl, paymentDate })}
                  />
                </label>
                <label className="payroll-payment-control-reason">
                  <span>المبلغ المحول فعليًا (ر.س)</span>
                  <input type="text" inputMode="decimal" dir="ltr" placeholder="0.00" className={paymentControl.paidAmountRiyals ? (historicalPaymentAmount === paymentControl.entry?.netSalaryHalalas ? "is-amount-matched" : "is-amount-mismatch") : ""}
                    value={paymentControl.paidAmountRiyals || ""}
                    onChange={(event) => setPaymentControl({ ...paymentControl, paidAmountRiyals: event.target.value })} />
                  {paymentControl.paidAmountRiyals && historicalPaymentAmount !== paymentControl.entry?.netSalaryHalalas
                    ? <small>المبلغ لا يطابق صافي المسيرة المعتمدة.</small> : null}
                </label>
                <label className="payroll-payment-control-reason">
                  <span>سبب التسجيل ومرجع التحويل أو إثبات الصرف</span>
                  <textarea rows={3} maxLength={1000} value={paymentControl.reason}
                    onChange={(event) => setPaymentControl({ ...paymentControl, reason: event.target.value })} />
                </label>
              </>
            ) : paymentControl.mode === "pay-batch" ? (
              <div className="payroll-payment-control-note">
                <FiAlertTriangle />
                <p>
                  استخدم هذا الإجراء بعد تنفيذ التحويلات فعليًا. تصدير ملف
                  الرواتب وحده لا يعني أن الرواتب دُفعت.
                </p>
              </div>
            ) : (
              <>
                <div className="payroll-payment-control-note is-warning">
                  <FiAlertTriangle />
                  <p>
                    هذا الإجراء لتصحيح تسجيل تم بالخطأ فقط. إذا وصلت الأموال
                    فعليًا للموظفة ثم تم استردادها، فلا تستخدم إلغاء التسجيل
                    كبديل عن حركة استرداد مالية.
                  </p>
                </div>

                <label className="payroll-payment-control-reason">
                  <span>سبب إلغاء تسجيل الدفع</span>
                  <textarea
                    rows={3}
                    value={paymentControl.reason}
                    onChange={(event) =>
                      setPaymentControl({
                        ...paymentControl,
                        reason: event.target.value,
                      })
                    }
                    placeholder="مثال: تم تسجيل الدفع بالخطأ قبل تنفيذ التحويل البنكي"
                  />
                </label>
              </>
            )}

            <footer>
              <button
                type="button"
                onClick={() => setPaymentControl(null)}
              >
                إلغاء
              </button>
              <button
                type="button"
                className="is-primary"
                disabled={
                  Boolean(busy) ||
                  paymentControlTargets.length === 0 ||
                  (paymentControl.mode === "pay-history"
                    ? !historicalPaymentReady
                    : paymentControl.mode !== "pay-batch" && !paymentControl.reason.trim())
                }
                onClick={() => void submitPaymentControl()}
              >
                {paymentControl.mode === "pay-history"
                  ? "تأكيد توثيق الصرف السابق"
                  : paymentControl.mode === "pay-batch"
                  ? "تأكيد تسجيل الدفع"
                  : "تأكيد إلغاء تسجيل الدفع"}
              </button>
            </footer>
          </aside>
        </div>,
        document.body
      ) : null}

      {lateApproval ? createPortal(
        <div
          className="dashboard-v2 payroll-modal-backdrop"
          role="presentation"
          onMouseDown={() => {
            if (!busy.startsWith("late-approve:")) setLateApproval(null);
          }}
        >
          <aside
            className="payroll-modal payroll-late-approval-modal dsv2-workflow-reference"
            role="dialog"
            aria-modal="true"
            aria-label="تسجيل اعتماد متأخر"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header>
              <div>
                <span>توثيق عملية حدثت سابقًا</span>
                <h2>تسجيل اعتماد متأخر</h2>
                <p>سجّل تاريخ ومبلغ الاعتماد الذي تم فعليًا ولم يُوثق وقتها.</p>
              </div>
              <button
                type="button"
                className="payroll-late-approval-close"
                onClick={() => setLateApproval(null)}
                disabled={busy.startsWith("late-approve:")}
                aria-label="إغلاق"
              >
                <FiX />
              </button>
            </header>

            <div className="payroll-late-approval-note is-warning">
              <FiAlertTriangle />
              <div>
                <strong>لن نعيد حساب الماضي من بيانات اليوم.</strong>
                <small>
                  المبلغ الذي تدخله هو المبلغ الذي تم اعتماده فعليًا، وهو
                  مرجع التسوية اللاحقة.
                </small>
              </div>
            </div>

            <div className="payroll-late-approval-fields">
              <label>
                <span>الموظفة</span>
                <DashboardSelectV2
                  value={lateApproval.employeeId}
                  options={lateApprovalCandidates.map((entry) => ({
                    value: entry.employeeId,
                    label: entry.employeeName || entry.employeeId,
                  }))}
                  disabled={busy.startsWith("late-approve:")}
                  onChange={(employeeId) => {
                    const nextEntry = lateApprovalCandidates.find(
                      (entry) => entry.employeeId === employeeId
                    );
                    setLateApprovalErrors({});
                    setLateApproval({
                      ...lateApproval,
                      employeeId,
                      approvedAmountRiyals: (
                        Number(nextEntry?.netSalaryHalalas || 0) / 100
                      ).toFixed(2),
                    });
                  }}
                />
              </label>

              <label>
                <span>مسيرة الراتب</span>
                <input
                  className="dsv2-input"
                  readOnly
                  dir="ltr"
                  value={payrollMonth}
                />
              </label>

              <label>
                <span>تاريخ الاعتماد الفعلي</span>
                <DashboardDatePickerV2
                  value={lateApproval.approvalDate}
                  min={payrollBounds.monthStart}
                  max={lateApprovalMaxDate}
                  clearable={false}
                  disabled={busy.startsWith("late-approve:")}
                  placeholder="اختر التاريخ"
                  aria-invalid={Boolean(lateApprovalErrors.approvalDate)}
                  aria-describedby={lateApprovalErrors.approvalDate ? "payroll-late-approval-date-error" : undefined}
                  onChange={(approvalDate) => {
                    setLateApprovalErrors((current) => ({ ...current, approvalDate: undefined, form: undefined, complianceItems: undefined }));
                    setLateApproval({ ...lateApproval, approvalDate });
                  }}
                />
                {lateApprovalErrors.approvalDate ? (
                  <small id="payroll-late-approval-date-error" className="dsv2-field__error" role="alert">
                    {lateApprovalErrors.approvalDate}
                  </small>
                ) : null}
              </label>

              <label>
                <span>المبلغ المعتمد فعليًا</span>
                <div className="payroll-late-approval-amount-wrap">
                  <DashboardNumberInputV2
                    className="dsv2-input payroll-late-approval-amount"
                    min="0"
                    step="0.01"
                    inputMode="decimal"
                    value={lateApproval.approvedAmountRiyals}
                    disabled={busy.startsWith("late-approve:")}
                    aria-invalid={Boolean(lateApprovalErrors.approvedAmountRiyals)}
                    aria-describedby={lateApprovalErrors.approvedAmountRiyals ? "payroll-late-approval-amount-error" : undefined}
                    onChange={(event) => {
                      setLateApprovalErrors((current) => ({ ...current, approvedAmountRiyals: undefined, form: undefined, complianceItems: undefined }));
                      setLateApproval({
                        ...lateApproval,
                        approvedAmountRiyals: event.target.value,
                      });
                    }}
                    placeholder="3610.00"
                  />
                  <span className="payroll-late-approval-currency">SAR</span>
                </div>
                {lateApprovalErrors.approvedAmountRiyals ? (
                  <small id="payroll-late-approval-amount-error" className="dsv2-field__error" role="alert">
                    {lateApprovalErrors.approvedAmountRiyals}
                  </small>
                ) : null}
                {selectedLateApprovalEntry ? (
                  <small>
                    تم تعبئة المبلغ تلقائيًا من حساب النظام. عدله فقط إذا كان
                    المبلغ الذي تم اعتماده فعليًا وقتها مختلفًا.
                  </small>
                ) : null}
              </label>

              <label className="payroll-late-approval-reason">
                <span>سبب التسجيل المتأخر</span>
                <textarea
                  className="dsv2-textarea"
                  rows={2}
                  value={lateApproval.reason}
                  disabled={busy.startsWith("late-approve:")}
                  aria-invalid={Boolean(lateApprovalErrors.reason)}
                  aria-describedby={lateApprovalErrors.reason ? "payroll-late-approval-reason-error" : undefined}
                  onChange={(event) => {
                    setLateApprovalErrors((current) => ({ ...current, reason: undefined, form: undefined, complianceItems: undefined }));
                    setLateApproval({
                      ...lateApproval,
                      reason: event.target.value,
                    });
                  }}
                />
                {lateApprovalErrors.reason ? (
                  <small id="payroll-late-approval-reason-error" className="dsv2-field__error" role="alert">
                    {lateApprovalErrors.reason}
                  </small>
                ) : null}
              </label>
            </div>

            <div className="payroll-late-approval-audit">
              <FiClock />
              <div>
                <strong>
                  تاريخ الاعتماد الفعلي:{" "}
                  {lateApproval.approvalDate || "لم يُحدد"}
                </strong>
                <small>
                  تاريخ إدخال السجل في النظام يبقى وقت اليوم الحقيقي لأغراض
                  التدقيق.
                </small>
              </div>
            </div>

            {lateApprovalErrors.form ? (
              <DashboardActionFeedbackV2
                revealOnMount
                focusOnMount
                tone="danger"
                title="تعذر تسجيل الاعتماد المتأخر"
                description={lateApprovalErrors.form}
              />
            ) : null}

            {lateApprovalErrors.complianceItems?.length ? (
              <section
                className="payroll-late-approval-compliance-list"
                aria-label="الخصومات التي تحتاج استكمال"
              >
                <div className="payroll-late-approval-compliance-head">
                  <strong>الخصومات التي تمنع الاعتماد</strong>
                  <small>
                    أكمل بيانات هذه الخصومات ثم أعد المحاولة.
                  </small>
                </div>

                <div className="payroll-late-approval-compliance-items">
                  {lateApprovalErrors.complianceItems.map(
                    (item, index) => (
                      <article
                        className="payroll-late-approval-compliance-item"
                        key={`${item.label}:${item.amount}:${index}`}
                      >
                        <div>
                          <strong>{item.label}</strong>
                          <small>{item.issue}</small>
                        </div>

                        <b>{item.amount}</b>
                      </article>
                    )
                  )}
                </div>
              </section>
            ) : null}

            <footer>
              <button
                type="button"
                disabled={busy.startsWith("late-approve:")}
                onClick={() => setLateApproval(null)}
              >
                إلغاء
              </button>
              <button
                type="button"
                className="is-primary"
                disabled={
                  busy.startsWith("late-approve:") ||
                  !selectedLateApprovalEntry
                }
                onClick={() => void submitLateApproval()}
              >
                تسجيل الاعتماد المتأخر
              </button>
            </footer>
          </aside>
        </div>,
        document.body
      ) : null}

      {approvalConfirmation ? createPortal(
        <div
          className="dashboard-v2 payroll-modal-backdrop"
          role="presentation"
          onMouseDown={() => setApprovalConfirmation(null)}
        >
          <aside
            className="payroll-modal payroll-adjustment-modal dsv2-workflow-reference"
            role="dialog"
            aria-modal="true"
            aria-label="تأكيد اعتماد الراتب الجزئي"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header>
              <div>
                <span>تأكيد الاعتماد</span>
                <h2>{approvalConfirmation.entry.employeeName}</h2>
              </div>
              <button type="button" onClick={() => setApprovalConfirmation(null)} aria-label="إغلاق">
                <FiX />
              </button>
            </header>

            <div className="payroll-alert is-warning">
              <FiAlertTriangle />
              <div>
                <strong>
                  سيتم اعتماد راتب {approvalConfirmation.entry.payrollMonth} الكامل المتوقع،
                  وليس راتب الأيام المنقضية فقط.
                </strong>
                <small>
                  راتب الشهر الكامل المتوقع للاعتماد:{" "}
                  {formatPayrollMoney(approvalConfirmation.expectedNetHalalas)}
                </small>
                <small>
                  المستحق المكتسب حتى{" "}
                  {readCorePayrollAccrual(approvalConfirmation.entry)
                    .completedThroughDate || "آخر يوم مكتمل"}:{" "}
                  {(() => {
                    const amount = corePayrollEarnedAmountOrNull(approvalConfirmation.entry);
                    return amount === null
                      ? corePayrollAccrualUnavailableReason(approvalConfirmation.entry)
                      : formatPayrollMoney(amount);
                  })()}{" "}
                  — للمراجعة فقط
                </small>
              </div>
            </div>

            <p>
              تاريخ الاعتماد المبكر لا يغيّر فترة الراتب: الاعتماد يخص راتب
              الشهر كاملًا. أي فرق يظهر لاحقًا خلال بقية الشهر، مثل الغياب أو
              نقص الساعات أو الإجازة بدون راتب، سيُرحّل تلقائيًا كتسوية إلى
              أول مسيرة لاحقة قبل اعتمادها.
            </p>

            {approvalConfirmationError ? (
              <DashboardActionFeedbackV2
                revealOnMount
                focusOnMount
                tone="danger"
                title="تعذر اعتماد الراتب"
                description={approvalConfirmationError}
              />
            ) : null}

            <footer>
              <button type="button" onClick={() => { setApprovalConfirmation(null); setApprovalConfirmationError(""); }}>
                إلغاء
              </button>
              <button
                type="button"
                className="is-primary"
                disabled={busy.startsWith("approve:")}
                onClick={() => void submitApprovalConfirmation()}
              >
                تأكيد الاعتماد
              </button>
            </footer>
          </aside>
        </div>,
        document.body
      ) : null}

      {reopenDraft ? createPortal(
        <div
          className="dashboard-v2 payroll-modal-backdrop"
          role="presentation"
          onMouseDown={() => setReopenDraft(null)}
        >
          <aside
            className="payroll-modal payroll-adjustment-modal dsv2-workflow-reference"
            role="dialog"
            aria-modal="true"
            aria-label="إعادة فتح الراتب"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <header>
              <div>
                <span>إعادة فتح الراتب</span>
                <h2>{reopenDraft.entry.employeeName}</h2>
              </div>
              <button type="button" onClick={() => setReopenDraft(null)} aria-label="إغلاق">
                <FiX />
              </button>
            </header>

            <div className="payroll-alert is-warning">
              <FiAlertTriangle />
              <div>
                <strong>سيعود الراتب المعتمد إلى مسودة قابلة لإعادة الحساب.</strong>
                <small>لن يتم تعديل الراتب تلقائيًا حتى تنفيذ إعادة الحساب.</small>
              </div>
            </div>

            <label>
              <span>سبب إعادة الفتح</span>
              <textarea
                rows={3}
                value={reopenDraft.reason}
                onChange={(event) =>
                  setReopenDraft({
                    ...reopenDraft,
                    reason: event.target.value,
                  })
                }
              />
            </label>

            <footer>
              <button type="button" onClick={() => setReopenDraft(null)}>
                إلغاء
              </button>
              <button
                type="button"
                className="is-primary"
                disabled={busy.startsWith("reopen:")}
                onClick={() => void submitReopen()}
              >
                تأكيد إعادة الفتح
              </button>
            </footer>
          </aside>
        </div>,
        document.body
      ) : null}

      {partialDeductionDeferral ? createPortal(
        <div
          className="dashboard-v2 payroll-modal-backdrop"
          role="presentation"
          onMouseDown={() =>
            setPartialDeductionDeferral(null)
          }
        >
          <aside
            className="payroll-modal payroll-adjustment-modal dsv2-workflow-reference"
            role="dialog"
            aria-modal="true"
            aria-label="تأجيل جزء من الخصومات"
            onMouseDown={(event) =>
              event.stopPropagation()
            }
          >
            <header>
              <div>
                <span>إدارة خصومات المسيرة</span>
                <h2>
                  تأجيل جزء من الخصومات —{" "}
                  {
                    partialDeductionDeferral.entry
                      .employeeName
                  }
                </h2>
              </div>

              <button
                type="button"
                onClick={() =>
                  setPartialDeductionDeferral(null)
                }
                aria-label="إغلاق"
              >
                <FiX />
              </button>
            </header>

            <div className="payroll-alert is-warning">
              <FiAlertTriangle />
              <div>
                <strong>
                  التأجيل يغيّر شهر التحصيل فقط.
                </strong>
                <small>
                  GOSI والاستقطاعات النظامية لا يمكن
                  تأجيلها. الـCore يتحقق من المبلغ
                  القابل للتأجيل قبل الحفظ، لذلك لا
                  يمكن تجاوز الخصومات المؤهلة.
                </small>
              </div>
            </div>

            <label>
              <span>إجمالي خصومات المسيرة الحالية</span>
              <input
                readOnly
                value={formatPayrollMoney(
                  partialDeductionDeferral.entry
                    .totalDeductionsHalalas
                )}
              />
            </label>

            <label>
              <span>من شهر</span>
              <input
                readOnly
                dir="ltr"
                value={
                  partialDeductionDeferral.entry
                    .payrollMonth
                }
              />
            </label>

            <label>
              <span>المبلغ المراد تأجيله</span>
              <DashboardNumberInputV2
                min="0.01"
                step="0.01"
                inputMode="decimal"
                value={
                  partialDeductionDeferral.amountRiyals
                }
                onChange={(event) =>
                  setPartialDeductionDeferral({
                    ...partialDeductionDeferral,
                    amountRiyals: event.target.value,
                  })
                }
                placeholder="مثال: 300.00"
              />
            </label>

            <label>
              <span>إلى شهر</span>
              <DashboardSelectV2
                value={
                  partialDeductionDeferral.targetPayrollMonth
                }
                options={futurePayrollMonthOptions(
                  partialDeductionDeferral.entry
                    .payrollMonth
                )}
                onChange={(value) =>
                  setPartialDeductionDeferral({
                    ...partialDeductionDeferral,
                    targetPayrollMonth: value,
                  })
                }
              />
            </label>

            <label>
              <span>سبب التأجيل</span>
              <input
                value={partialDeductionDeferral.reason}
                onChange={(event) =>
                  setPartialDeductionDeferral({
                    ...partialDeductionDeferral,
                    reason: event.target.value,
                  })
                }
                placeholder="مثال: ظرف الموظفة — بموافقة الإدارة"
              />
            </label>

            <label>
              <span>ملاحظة اختيارية</span>
              <textarea
                value={partialDeductionDeferral.note}
                onChange={(event) =>
                  setPartialDeductionDeferral({
                    ...partialDeductionDeferral,
                    note: event.target.value,
                  })
                }
              />
            </label>

            <footer>
              <button
                type="button"
                onClick={() =>
                  setPartialDeductionDeferral(null)
                }
              >
                إلغاء
              </button>

              <button
                type="button"
                className="is-primary"
                disabled={
                  busy ===
                    "partial-deduction-deferral" ||
                  !partialDeductionDeferral
                    .amountRiyals ||
                  !partialDeductionDeferral.reason.trim()
                }
                onClick={() =>
                  void submitPartialDeductionDeferral()
                }
              >
                تأكيد تأجيل المبلغ
              </button>
            </footer>
          </aside>
        </div>,
        document.body
      ) : null}

      {attendanceDeferral ? createPortal(
        <div className="dashboard-v2 payroll-modal-backdrop" role="presentation" onMouseDown={() => setAttendanceDeferral(null)}>
          <aside className="payroll-modal payroll-adjustment-modal" role="dialog" aria-modal="true" onMouseDown={(event) => event.stopPropagation()}>
            <header>
              <div>
                <span>تأجيل خصم الحضور</span>
                <h2>{attendanceDeferral.entry.employeeName}</h2>
              </div>
              <button type="button" onClick={() => setAttendanceDeferral(null)}><FiX /></button>
            </header>
            <label>
              <span>خصم الحضور الحالي</span>
              <input readOnly value={(Number(attendanceDeferral.entry.missingHoursDeductionHalalas || 0) / 100).toFixed(2)} />
            </label>
            <label>
              <span>شهر الخصم الأصلي</span>
              <input readOnly value={attendanceDeferral.entry.payrollMonth} />
            </label>
            <label>
              <span>شهر التحصيل الجديد</span>
              <DashboardSelectV2
                value={attendanceDeferral.targetPayrollMonth}
                options={futurePayrollMonthOptions(
                  attendanceDeferral.entry.payrollMonth
                )}
                onChange={(value) =>
                  setAttendanceDeferral({
                    ...attendanceDeferral,
                    targetPayrollMonth: value,
                  })
                }
              />
            </label>
            <label>
              <span>سبب التأجيل</span>
              <input
                value={attendanceDeferral.reason}
                onChange={(event) => setAttendanceDeferral({ ...attendanceDeferral, reason: event.target.value })}
                placeholder="مثال: ظرف الموظفة — بموافقة الإدارة"
              />
            </label>
            <label>
              <span>ملاحظة اختيارية</span>
              <textarea value={attendanceDeferral.note} onChange={(event) => setAttendanceDeferral({ ...attendanceDeferral, note: event.target.value })} />
            </label>
            <footer>
              <button type="button" onClick={() => setAttendanceDeferral(null)}>إلغاء</button>
              <button type="button" className="is-primary" disabled={busy === "attendance-deferral"} onClick={() => void submitAttendanceDeferral()}>تأكيد التأجيل</button>
            </footer>
          </aside>
        </div>,
        document.body
      ) : null}

      {adjustment ? createPortal(
        <div className="dashboard-v2 payroll-modal-backdrop" role="presentation" onMouseDown={() => setAdjustment(null)}>
          <aside className="payroll-modal payroll-adjustment-modal" role="dialog" aria-modal="true" onMouseDown={(event) => event.stopPropagation()}>
            <header>
              <div>
                <span>{adjustment.mode === "addition" ? "إضافة استحقاق" : "إضافة خصم"}</span>
                <h2>{adjustment.entry.employeeName}</h2>
              </div>
              <button type="button" onClick={() => setAdjustment(null)}><FiX /></button>
            </header>
            <label>
              <span>النوع</span>
              <DashboardSelectV2
                value={adjustment.kind}
                options={adjustment.mode === "addition" ? ADDITION_KINDS : DEDUCTION_KINDS}
                onChange={(value) =>
                  setAdjustment({ ...adjustment, kind: value as PayrollManualItemKind })
                }
              />
            </label>
            <label>
              <span>المبلغ</span>
              <DashboardNumberInputV2 min="0" step="0.01" value={adjustment.amount} onChange={(event) => setAdjustment({ ...adjustment, amount: event.target.value })} />
            </label>
            <label>
              <span>السبب</span>
              <input value={adjustment.reason} onChange={(event) => setAdjustment({ ...adjustment, reason: event.target.value })} />
            </label>
            <label>
              <span>ملاحظة اختيارية</span>
              <textarea value={adjustment.note} onChange={(event) => setAdjustment({ ...adjustment, note: event.target.value })} />
            </label>
            <footer>
              <button type="button" onClick={() => setAdjustment(null)}>إلغاء</button>
              <button type="button" className="is-primary" disabled={busy === "adjustment"} onClick={() => void submitAdjustment()}>حفظ البند</button>
            </footer>
          </aside>
        </div>,
        document.body
      ) : null}
    </section>
  );
}

function PayrollDetailsModal({
  entry,
  onClose,
  onAdd,
  canManage,
  sourceCarryovers,
  historicalSettlements,
  onRecordHistoricalSettlement,
  onVoidHistoricalSettlement,
  onExportPayslipPdf,
  onExportPayslipExcel,
  onExportPayslipMobileExcel,
  payrollBounds,
}: {
  entry: PayrollEntryView;
  onClose: () => void;
  onAdd: (mode: AdjustmentMode) => void;
  canManage: boolean;
  sourceCarryovers: CorePayrollCarryoverAdjustment[];
  historicalSettlements: CorePayrollHistoricalSettlement[];
  onRecordHistoricalSettlement: () => void;
  onVoidHistoricalSettlement: (
    settlement: CorePayrollHistoricalSettlement
  ) => void;
  onExportPayslipPdf: () => void;
  onExportPayslipExcel: () => void;
  onExportPayslipMobileExcel: () => void;
  payrollBounds: { monthStart: string; monthEnd: string; payDate: string; payrollMonth: string };
}) {
  const missingLabels = setupMissingLabels(entry);
  const payment = payrollPaymentReview(entry);
  const payrollMoney = readCorePayrollAccrual(entry);
  const approvalReadiness = payrollApprovalReadiness(
    entry as unknown as Record<string, unknown>
  );
  const deferredAttendanceHalalas = attendanceDeferredAmountHalalas(entry);
  const deferredAttendanceTarget = attendanceDeferralTargetMonth(entry);
  const carriedAttendanceDeductionHalalas =
    payrollAttendanceObligationDeductionTotal(entry.deductions || []);
  const otherScheduledDeductionHalalas =
    payrollOtherObligationDeductionTotal(entry.deductions || []);
  const displayedDeductionsHalalas = Number(entry.absenceDeductionHalalas || 0) +
    Number(entry.missingHoursDeductionHalalas || 0) + Number(entry.insuranceDeductionHalalas || 0) +
    Number(entry.advancesHalalas || 0) + carriedAttendanceDeductionHalalas + otherScheduledDeductionHalalas +
    ordinaryManualDeductionsHalalas(entry) + carryoverDeductionHalalas(entry);
  const review = deductionReview(entry, displayedDeductionsHalalas, entry.totalDeductionsHalalas);
  const deductionDifferenceHalalas = review.difference;
  const calculatedNetHalalas = Math.max(0, entry.grossSalaryHalalas - entry.totalDeductionsHalalas);
  const actualPaymentHalalas = payment.actualHalalas;
  const hasActualPayment = typeof actualPaymentHalalas === "number" && Number.isSafeInteger(actualPaymentHalalas) && actualPaymentHalalas >= 0;
  return createPortal(
    <div className="dashboard-v2 payroll-modal-backdrop payroll-v3-drawer-layer" dir="rtl" role="presentation" onMouseDown={onClose}>
      <aside className="payroll-modal payroll-detail-modal dsv2-workflow-reference dsv2-workflow-reference--wide" role="dialog" aria-modal="true" onMouseDown={(event) => event.stopPropagation()}>
        <header>
          <div>
            <span>{entry.payrollMonth}</span>
            <h2>{entry.employeeName}</h2>
            <p>{entry.jobTitle || "موظفة"} · {STATUS_LABELS[entry.status] || entry.status}</p>
            {payment.approvalDate ? (
              <p>تاريخ الاعتماد <bdi>{payment.approvalDate}</bdi>
                {payment.approvalRegistered && payment.approvalRegistered !== payment.approvalDate
                  ? <> · تسجيل الاعتماد <bdi>{payment.approvalRegistered}</bdi></> : null}</p>
            ) : null}
            {entry.status === "paid" ? (
              <p>تاريخ الصرف الفعلي <bdi>{payment.actualDate || "غير موثق"}</bdi> · تسجيل الصرف <bdi>{payment.registered || "غير موثق"}</bdi></p>
            ) : null}
          </div>
          <div className="payroll-modal-actions">
            <a className="payroll-action-link" href={employeeTargetPath(entry)}><FiTarget />تارقت الموظفة</a>
            <button type="button" onClick={onExportPayslipPdf} aria-label="تصدير كشف راتب PDF" title="تصدير كشف راتب PDF"><FiFileText aria-hidden="true" /><span>PDF</span></button>
            <button type="button" onClick={onExportPayslipExcel} aria-label="تصدير كشف راتب Excel" title="تصدير كشف راتب Excel"><FiDownload aria-hidden="true" /><span>Excel</span></button>
            <button type="button" onClick={onExportPayslipMobileExcel} aria-label="تصدير كشف راتب Excel جوال" title="تصدير كشف راتب Excel جوال"><FiDownload aria-hidden="true" /><span>Excel جوال</span></button>
            <button type="button" onClick={onClose} aria-label="إغلاق"><FiX /></button>
          </div>
        </header>

        {!entry.payrollSetupComplete ? (
          <div className="payroll-alert is-warning">
            <FiAlertTriangle />
            <div>
              <strong>لا يمكن اعتماد هذا الراتب لأن بيانات الراتب غير مكتملة.</strong>
              <small>{missingLabels.join("، ")}</small>
            </div>
          </div>
        ) : null}

        {entry.payrollSetupComplete && payrollMoney.isPartial ? (
          <div className="payroll-alert is-warning">
            <FiAlertTriangle />
            <div>
              <strong>هذه مسيرة جزئية وليست راتبًا نهائيًا.</strong>
              <small>
                محسوبة حتى {payrollMoney.completedThroughDate || "لم تبدأ الفترة"} من فترة {payrollBounds.monthStart} إلى {payrollBounds.monthEnd}.
              </small>
            </div>
          </div>
        ) : null}

        {attendanceDeductionBlocked(entry) ? (
          <div className="payroll-alert is-warning">
            <FiAlertTriangle />
            <div>
              <strong>{attendanceDeductionMessage(entry)}</strong>
              <small>نقص الساعات ظاهر للمراجعة فقط ولن يتحول إلى خصم مالي تلقائي.</small>
            </div>
          </div>
        ) : null}

        <div className="payroll-detail-grid">
          <section>
            <h3>إعدادات الراتب</h3>
            <dl>
              <div><dt>حالة الإعداد</dt><dd>{entry.payrollSetupComplete ? "مكتمل" : "غير مكتمل"}</dd></div>
              <div><dt>الراتب الأساسي</dt><dd>{formatBaseSalary(entry)}</dd></div>
              <div><dt>عدد أيام العمل</dt><dd>{setupMissing(entry, "workDays") ? UNDEFINED_VALUE_LABEL : entry.workDays}</dd></div>
              <div><dt>ساعات الفترة</dt><dd>{formatMonthlyHours(entry)}</dd></div>
              <div><dt>ساعات اليوم المعتمدة</dt><dd>{attendancePayrollExempt(entry) ? "غير مطلوبة — معفى من الحضور" : entry.dailyScheduledHours > 0 ? formatAttendanceHours(entry.dailyScheduledHours) : UNDEFINED_VALUE_LABEL}</dd></div>
              <div><dt>راتب اليوم</dt><dd>{formatSetupMoney(entry, entry.dailyRateHalalas)}</dd></div>
              <div><dt>راتب الساعة</dt><dd>{formatSetupMoney(entry, entry.hourlyRateHalalas)}</dd></div>
              <div><dt>معامل الأوفر تايم</dt><dd>{entry.overtimeMultiplier}</dd></div>
              <div><dt>مصدر الساعات</dt><dd>{entry.monthlyHoursSource === "not_required_attendance_exempt" ? "غير مطلوبة — معفى من الحضور" : entry.monthlyHoursSource === "configured_monthly_hours" ? "ساعات شهر محددة" : entry.monthlyHoursSource === "configured_daily_hours" ? "دوام يومي معتمد" : entry.monthlyHoursSource === "saved_snapshot" ? "Snapshot محفوظ" : "غير محدد"}</dd></div>
            </dl>
            {!entry.payrollSetupComplete ? (
              <a className="payroll-action-link payroll-action-link--inline" href={employeePayrollPath(entry)}><FiEdit3 />فتح ملف الموظفة</a>
            ) : null}
          </section>

          <section>
            <h3>ملخص الحضور</h3>
            <dl>
              <div><dt>أيام الحضور</dt><dd>{entry.attendanceSummary.attendanceDays}</dd></div>
              <div><dt>حالة ربط الحضور</dt><dd>{attendanceLinkLabel(entry)}</dd></div>
              <div><dt>عدد البصمات المرتبطة</dt><dd>{entry.attendanceSummary.attendanceRecordCount || 0}</dd></div>
              <div><dt>أيام الغياب</dt><dd>{entry.attendanceSummary.absentDays}</dd></div>
              <div><dt>أيام الإجازة المعتمدة</dt><dd>{entry.attendanceSummary.approvedLeaveDays || 0}</dd></div>
              <div><dt>أيام الغياب/الاستثناء المعتمد</dt><dd>{entry.attendanceSummary.approvedAbsenceDays || 0}</dd></div>
              <div><dt>إجمالي ساعات الدوام المطلوبة</dt><dd>{formatAttendanceHours(entry.attendanceSummary.totalScheduledHours)}</dd></div>
              <div><dt>إجمالي ساعات العمل الفعلية</dt><dd>{formatAttendanceHours(entry.attendanceSummary.totalActualWorkedHours)}</dd></div>
              <div><dt>إجمالي التأخير الفعلي</dt><dd>{formatAttendanceHours(entry.attendanceSummary.totalLateHours)}</dd></div>
              <div><dt>إجمالي الانصراف المبكر</dt><dd>{formatAttendanceHours(entry.attendanceSummary.totalEarlyLeaveHours || 0)}</dd></div>
              <div><dt>إجمالي التعويض بعد الدوام</dt><dd>{formatAttendanceHours(entry.attendanceSummary.totalCompensatedLateHours)}</dd></div>
              <div><dt>إجمالي نقص الساعات</dt><dd>{formatAttendanceHours(entry.attendanceSummary.totalMissingHours)}</dd></div>
              <div><dt>أيام ناقصة البصمة</dt><dd>{entry.attendanceSummary.incompleteDays}</dd></div>
              <div><dt>إجمالي الساعات الزائدة المكتشفة</dt><dd>{formatAttendanceHours(entry.detectedExtraHours)}</dd></div>
            </dl>
          </section>

          {(entry.attendanceSummary.attendanceNotes || []).length ? (
            <section>
              <h3>ملاحظات الحضور</h3>
              <div className="payroll-attendance-note-list">
                {entry.attendanceSummary.attendanceNotes!.map((note, index) => (
                  <span key={`${note}:${index}`}>{note === "Canonical Core D1 attendance summary." ? "ملخص الحضور المعتمد من النظام" : note}</span>
                ))}
              </div>
            </section>
          ) : null}

          <section>
            <h3>الاستحقاقات</h3>
            <dl>
              <div><dt>الراتب الأساسي</dt><dd>{formatBaseSalary(entry)}</dd></div>
              <div><dt>البدلات</dt><dd>{formatPayrollMoney(entry.allowancesHalalas)}</dd></div>
              <div><dt>المكافآت والإضافات</dt><dd>{formatPayrollMoney(Math.max(0, entry.manualAdditionsHalalas - payrollLeaveCompensationHalalas(entry)))}</dd></div>
              <div><dt>تعويض رصيد الإجازات</dt><dd>{formatPayrollMoney(payrollLeaveCompensationHalalas(entry))}</dd></div>
              <div><dt>الساعات الزائدة المكتشفة</dt><dd>{formatAttendanceHours(entry.detectedExtraHours)}</dd></div>
              <div><dt>احتساب الأوفر تايم</dt><dd>{entry.overtimeEnabled ? "مفعل" : "غير مفعل"}</dd></div>
              <div><dt>قيمة الأوفر تايم</dt><dd>{formatSetupMoney(entry, entry.overtimeValueHalalas)}</dd></div>
            </dl>
            {canManage && !isPayrollSnapshotLocked(entry.status) ? (
              <button type="button" onClick={() => onAdd("addition")}><FiPlus />إضافة استحقاق</button>
            ) : null}
          </section>

          <section>
            <h3>الخصومات</h3>
            <dl>
              <div><dt>خصم الغياب</dt><dd>{formatPayrollMoney(entry.absenceDeductionHalalas)}</dd></div>
              <div><dt>خصم حضور هذه الفترة (نقص ساعات / تأخير / خروج مبكر)</dt><dd>{formatAttendanceDeduction(entry)}</dd></div>
              {deferredAttendanceHalalas > 0 ? (
                <div><dt>خصم حضور مؤجل (لا يخصم هذه الفترة)</dt><dd>{formatPayrollMoney(deferredAttendanceHalalas)} · التحصيل في {deferredAttendanceTarget || "شهر لاحق"}</dd></div>
              ) : null}
              <div><dt>خصم التأمينات الاجتماعية (GOSI)</dt><dd>{formatPayrollMoney(entry.insuranceDeductionHalalas)}</dd></div>
              {carriedAttendanceDeductionHalalas > 0 ? (
                <div>
                  <dt>خصم حضور (لم يخصم في الفترة السابقة)</dt>
                  <dd>{formatPayrollMoney(carriedAttendanceDeductionHalalas)}</dd>
                </div>
              ) : null}
              <div>
                <dt>استقطاعات مجدولة أخرى</dt>
                <dd>{formatPayrollMoney(otherScheduledDeductionHalalas)}</dd>
              </div>
              <div><dt>تسويات فترات سابقة</dt><dd>{formatPreviousPeriodAdjustment(entry)}</dd></div>
              <div><dt>السلف</dt><dd>{formatPayrollMoney(entry.advancesHalalas)}</dd></div>
              <div><dt>خصومات يدوية وجزاءات أخرى</dt><dd>{formatPayrollMoney(ordinaryManualDeductionsHalalas(entry))}</dd></div>
              <div><dt>مجموع بنود الخصومات المعروضة</dt><dd>{formatSetupMoney(entry, displayedDeductionsHalalas)}</dd></div>
              {review.deferred > 0 ? (
                <div><dt>تأجيل جزئي نشط <small>مستبعد من خصومات هذه الفترة</small></dt>
                  <dd>{formatPayrollMoney(review.deferred)} <small>{review.targets}</small></dd></div>
              ) : null}
              <div><dt>إجمالي الخصومات المسجل</dt><dd>{formatSetupMoney(entry, entry.totalDeductionsHalalas)}</dd></div>
              {entry.payrollSetupComplete && deductionDifferenceHalalas !== 0 ? (
                <div className="payroll-alert is-warning" role="alert">
                  <dt>{deductionDifferenceHalalas < 0 ? "خصومات أخرى غير مصنفة" : "فرق مطابقة الخصومات"}</dt>
                  <dd>{formatPayrollMoney(Math.abs(deductionDifferenceHalalas))} — {deductionDifferenceHalalas > 0 ? "البنود أعلى من المسجل" : "المسجل أعلى من البنود"}. {review.known ? "راجع تفاصيل الفترة." : "سجل التأجيل غير متاح."}</dd>
                </div>
              ) : null}
              <div><dt>مساهمة المنشأة في GOSI</dt><dd>{formatPayrollMoney(entry.employerGosiContributionHalalas)} <small>تكلفة على المنشأة ولا تخصم من صافي الموظفة.</small></dd></div>
            </dl>
            {canManage && !isPayrollSnapshotLocked(entry.status) ? (
              <button type="button" onClick={() => onAdd("deduction")}><FiPlus />إضافة خصم</button>
            ) : null}
          </section>
        </div>

        <section className="payroll-net-panel">
          <div><span>إجمالي الاستحقاقات (شامل البدلات والإضافات)</span><strong>{formatSetupMoney(entry, entry.grossSalaryHalalas)}</strong></div>
          <div><span>البدلات التعاقدية</span><strong>{formatPayrollMoney(entry.allowancesHalalas)}</strong></div>
          <div><span>الإضافات والمكافآت</span><strong>{formatPayrollMoney(payrollOrdinaryAdditionsHalalas(entry))}</strong></div>
          <div><span>الأوفر تايم</span><strong>{formatPayrollMoney(entry.overtimeValueHalalas)}</strong></div>
          <div><span>تعويض رصيد الإجازات</span><strong>{formatPayrollMoney(payrollLeaveCompensationHalalas(entry))}</strong></div>
          <div><span>إجمالي الخصومات</span><strong>{formatSetupMoney(entry, entry.totalDeductionsHalalas)}</strong></div>
          {!payrollMoney.isPartial && ["approved", "paid"].includes(entry.status) ? (
            <div className="payroll-calculated-net"><span>الصافي المحتسب من الإجماليات المسجلة</span><strong>{formatSetupMoney(entry, calculatedNetHalalas)}</strong></div>
          ) : null}
          {entry.status === "paid" ? (
            <div className="payroll-actual-payment"><span>مبلغ الصرف الفعلي الموثق</span><strong>{hasActualPayment ? formatPayrollMoney(Number(actualPaymentHalalas)) : "غير موثق بمبلغ مستقل"}</strong></div>
          ) : null}
          <div className="is-net">
            <span>{payrollMoney.isPartial ? "المستحق حتى اليوم" : ["approved", "paid"].includes(entry.status) ? "صافي الراتب المعتمد" : "صافي الراتب النهائي"}</span>
            <strong>{payrollMoney.accrualAvailable ? formatPayrollMoney(payrollMoney.earnedToDateHalalas) : corePayrollAccrualUnavailableReason(entry, payrollMoney)}</strong>
          </div>
          {payrollMoney.isPartial ? (
            <div>
              <span>الصافي المتوقع نهاية الفترة</span>
              <strong>{formatSetupMoney(entry, payrollMoney.expectedNetHalalas)}</strong>
            </div>
          ) : null}
        </section>

        {["approved", "paid"].includes(entry.status) ? (
          <section className="payroll-adjustment-list">
            <h3>تسويات بعد إقفال هذه الفترة</h3>

            {sourceCarryovers.some((row) => row.status === "pending") ? (
              sourceCarryovers
                .filter((row) => row.status === "pending")
                .map((row) => (
                  <article key={row.id}>
                    <strong>
                      {row.direction === "addition"
                        ? "فرق مستحق للموظفة"
                        : "فرق مستحق على الموظفة"}
                    </strong>
                    <span>{formatPayrollMoney(row.amountHalalas)}</span>
                    <small>
                      سيترحل إلى {row.targetPayrollMonth} إذا لم تتم تسويته مباشرة.
                    </small>
                  </article>
                ))
            ) : (
              <p>لا يوجد فرق مالي معلّق للترحيل من هذه الفترة.</p>
            )}

            {historicalSettlements.length ? (
              historicalSettlements.map((settlement) => (
                <article key={settlement.id}>
                  <strong>
                    {settlement.direction === "addition"
                      ? "تم دفع فرق للموظفة"
                      : "تم تحصيل فرق من الموظفة"}
                    {settlement.status === "void" ? " — ملغاة" : ""}
                  </strong>
                  <span>
                    {formatPayrollMoney(settlement.amountHalalas)}
                  </span>
                  <small>
                    {settlement.settlementDate} · {settlement.reason}
                    {settlement.reference
                      ? ` · مرجع: ${settlement.reference}`
                      : ""}
                  </small>
                  {canManage && settlement.status === "recorded" ? (
                    <button
                      type="button"
                      onClick={() =>
                        onVoidHistoricalSettlement(settlement)
                      }
                    >
                      إلغاء تسجيل التسوية
                    </button>
                  ) : null}
                </article>
              ))
            ) : null}

            {canManage &&
            sourceCarryovers.some((row) => row.status === "pending") ? (
              <button
                type="button"
                onClick={onRecordHistoricalSettlement}
              >
                <FiDollarSign /> تسجيل دفع/تحصيل الفرق مباشرة
              </button>
            ) : null}

            <small>
              الراتب المعتمد أو المدفوع نفسه يبقى كما هو. هذه السجلات
              توثق فقط الفروقات التي ظهرت بعد الإقفال.
            </small>
          </section>
        ) : null}

        <section className="payroll-adjustment-list">
          <h3>البنود اليدوية</h3>
          {[...entry.additions, ...entry.deductions].length ? (
            [...entry.additions, ...entry.deductions].map((item) => (
              <article key={item.id}>
                <strong>{payrollItemLabel(item)}</strong>
                <span>{formatPayrollMoney(item.amountHalalas)}</span>
                <small>{item.reason}{item.note ? ` · ${item.note}` : ""}</small>
              </article>
            ))
          ) : (
            <p>لا توجد بنود يدوية.</p>
          )}
        </section>


      </aside>
    </div>,
    document.body
  );
}

export default function DashboardPayroll() {
  return (
    <DashboardToastProviderV2 position="top-center">
      <DashboardPayrollContent />
    </DashboardToastProviderV2>
  );
}
