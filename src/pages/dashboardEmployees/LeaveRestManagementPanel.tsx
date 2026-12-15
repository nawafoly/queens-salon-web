import { useDashboardToastV2 } from "../../components/dashboard-v2";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DashboardSelectBridgeV2 } from "../../components/dashboard-v2";
import { useEmployeeLanguage } from "./employeeLanguage";
import {
  DashboardDatePickerV2,
  DashboardFieldV2,
  DashboardTimePickerV2,
} from "../../components/dashboard-v2";
import {
  WorkspaceCardV2,
  WorkspaceMetricV2,
  WorkspaceNoticeV2,
  WorkspaceStatusBadgeV2,
  WorkspaceTableV2,
} from "../../components/dashboard-v2/employee-workspace/EmployeeWorkspacePrimitivesV2";
import {
  CoreHrService,
  type CoreAnnualLeaveRecall,
  type CoreLeaveRestOverview,
  type CoreWeeklyRestWorkAssignment,
} from "../../services/CoreHrService";
import type { CoreLeave } from "../../types/hrCoreApi";
import { calculateAnnualLeaveAccrualRange } from "../../helpers/hr/saLeaveEntitlements.js";
import {
  WEEKDAY_OPTIONS,
  fmtIsoDate,
  type WeekdayKey,
} from "./shared";

type LeaveRestManagementPanelProps = {
  employeeId: string;
  readOnly: boolean;
  weeklyRestWeekdays: WeekdayKey[];
};

function riyadhToday() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function clean(value: unknown) {
  return String(value || "").trim();
}

function previousIsoDate(value: unknown) {
  const raw = clean(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return "";
  const date = new Date(`${raw}T12:00:00Z`);
  if (!Number.isFinite(date.getTime())) return "";
  date.setUTCDate(date.getUTCDate() - 1);
  return date.toISOString().slice(0, 10);
}

function numberLabel(value: unknown, suffix = "", language: "ar" | "en" = "ar") {
  const number = Number(value);
  if (!Number.isFinite(number)) return language === "en" ? "Unavailable" : "غير متوفر";
  const localized = number.toLocaleString(language === "en" ? "en-US" : "ar-SA-u-nu-latn");
  if (language === "en" && suffix.trim() === "يوم") return `${localized} day(s)`;
  return `${localized}${suffix}`;
}

function annualReviewReasonLabel(value: unknown) {
  const reason = clean(value);
  if (reason === "service_start_date_required") {
    return "تاريخ بداية الخدمة غير محدد";
  }
  if (reason === "service_start_date_invalid") {
    return "تاريخ بداية الخدمة غير صالح";
  }
  if (reason === "opening_balance_required") {
    return "يحتاج رصيدًا افتتاحيًا قبل اعتماده";
  }
  if (reason === "as_of_before_service_start") {
    return "تاريخ الحساب قبل بداية الخدمة";
  }
  return reason || "يحتاج مراجعة من الموارد البشرية";
}

const annualAccruedLabel = "\u0627\u0644\u0645\u0643\u062a\u0633\u0628 \u062d\u062a\u0649 \u0627\u0644\u0622\u0646";

function annualDurationLabel(value: unknown, language: "ar" | "en" = "ar") {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return language === "en" ? "Unavailable" : "\u063a\u064a\u0631 \u0645\u062a\u0648\u0641\u0631";
  }

  const sign = number < 0 ? "-" : "";
  const totalHours = Math.floor(Math.abs(number) * 24);
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  if (language === "en") {
    return `${sign}${days} day(s) and ${hours} hour(s)`;
  }
  const dayUnit =
    days === 1
      ? "\u064a\u0648\u0645"
      : "\u0623\u064a\u0627\u0645";

  return `${sign}${days} ${dayUnit} \u0648${hours} \u0633\u0627\u0639\u0629`;
}

function annualBalanceValue(
  value: unknown,
  reviewRequired = false,
  language: "ar" | "en" = "ar"
) {
  if (reviewRequired) {
    return language === "en" ? "Needs review" : "\u064a\u062d\u062a\u0627\u062c \u0645\u0631\u0627\u062c\u0639\u0629";
  }
  return annualDurationLabel(value, language);
}

function statusLabel(value: unknown) {
  const status = clean(value).toLowerCase();
  if (status === "active") return "فعال";
  if (status === "assigned") return "مكلفة";
  if (status === "completed") return "مكتمل";
  if (status === "cancelled") return "ملغي";
  return clean(value) || "غير محدد";
}

function formatTime12Hour(value: unknown, language: "ar" | "en" = "ar") {
  const raw = clean(value);
  const match = /^(\d{1,2}):(\d{2})$/.exec(raw);
  if (!match) return raw || "—";

  const hour24 = Number(match[1]);
  const minute = Number(match[2]);
  if (
    !Number.isInteger(hour24) ||
    hour24 < 0 ||
    hour24 > 23 ||
    !Number.isInteger(minute) ||
    minute < 0 ||
    minute > 59
  ) {
    return raw;
  }

  const hour12 = hour24 % 12 || 12;
  const period = language === "en" ? (hour24 >= 12 ? "PM" : "AM") : (hour24 >= 12 ? "م" : "ص");
  return `${hour12}:${match[2]} ${period}`;
}

function humanError(error: unknown) {
  const raw =
    error instanceof Error
      ? error.message
      : String(error || "");

  if (raw.includes("not_weekly_rest_day")) {
    return "التاريخ المحدد ليس يوم الراحة الأسبوعية لهذه الموظفة.";
  }
  if (raw.includes("approved_leave_conflict")) {
    return "يوجد في هذا اليوم إجازة معتمدة. عالجي الإجازة أولًا قبل تكليف يوم الراحة.";
  }
  if (raw.includes("recall_requires_approved_annual_leave")) {
    return "الاستدعاء متاح فقط لإجازة سنوية معتمدة.";
  }
  if (raw.includes("recall_date_outside_leave")) {
    return "تاريخ الاستدعاء يجب أن يكون داخل مدة الإجازة السنوية.";
  }
  if (raw.includes("future_recall_not_supported")) {
    return "الاستدعاء يسجل لليوم الحالي أو لتاريخ سابق فقط.";
  }
  if (raw.includes("opening_reason_required")) {
    return "سبب تسوية الرصيد الافتتاحي مطلوب.";
  }
  if (raw.includes("opening_balance_already_exists")) {
    return "تم تسجيل رصيد افتتاحي سابقًا لهذه الموظفة.";
  }
  if (raw.includes("opening_before_service_start")) {
    return "تاريخ سريان الرصيد لا يمكن أن يسبق تاريخ بداية الخدمة.";
  }
  if (raw.includes("opening_effective_date_in_future")) {
    return "تاريخ سريان الرصيد لا يمكن أن يكون في المستقبل.";
  }
  if (raw.includes("reason_required")) {
    return "السبب مطلوب.";
  }
  return raw || "تعذر تنفيذ العملية.";
}

function leaveCoversDate(
  leave: CoreLeave,
  date: string
) {
  return (
    clean(leave.status).toLowerCase() === "approved" &&
    clean(leave.leaveType).toLowerCase() === "annual" &&
    clean(leave.durationKind).toLowerCase() !== "partial" &&
    clean(leave.startDate) <= date &&
    clean(leave.endDate) >= date
  );
}

export default function LeaveRestManagementPanel({
  employeeId,
  readOnly,
  weeklyRestWeekdays,
}: LeaveRestManagementPanelProps) {
  const { language, t, tr } = useEmployeeLanguage();
  const today = useMemo(riyadhToday, []);
  const [overview, setOverview] =
    useState<CoreLeaveRestOverview | null>(null);
  const [approvedAnnualLeaves, setApprovedAnnualLeaves] =
    useState<CoreLeave[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const { pushToast } = useDashboardToastV2();

  function notifySaved(description: string) {
    setMessage("");
    pushToast({
      title: tr("\u062a\u0645\u062a \u0627\u0644\u0639\u0645\u0644\u064a\u0629 \u0628\u0646\u062c\u0627\u062d", "Operation completed successfully"),
      description,
      tone: "success",
    });
  }

  function notifyFailure(description: string) {
    setMessage("");
    pushToast({
      title: tr("\u062a\u0639\u0630\u0631 \u0625\u0643\u0645\u0627\u0644 \u0627\u0644\u0639\u0645\u0644\u064a\u0629", "Operation failed"),
      description,
      tone: "danger",
    });
  }


  // ANNUAL_LEAVE_SERVICE_START_GOSI_BRIDGE_V1
  // GOSI is an initial suggestion only.
  // employee_employment.start_date is canonical.
  const [
    persistedServiceStartDate,
    setPersistedServiceStartDate,
  ] = useState("");

  const [
    gosiEffectiveDate,
    setGosiEffectiveDate,
  ] = useState("");

  const [
    serviceStartDate,
    setServiceStartDate,
  ] = useState("");

  const [annualContractDays, setAnnualContractDays] =
    useState<number | null>(null);

  const [
    openingBalanceDays,
    setOpeningBalanceDays,
  ] = useState("");

  const [
    openingBalanceEffectiveDate,
    setOpeningBalanceEffectiveDate,
  ] = useState(today);

  const [
    openingBalanceReason,
    setOpeningBalanceReason,
  ] = useState("");

  const openingBalanceOperationIdRef =
    useRef("");

  const [
    weeklyRestOpeningDays,
    setWeeklyRestOpeningDays,
  ] = useState("");

  const [
    weeklyRestOpeningEffectiveDate,
    setWeeklyRestOpeningEffectiveDate,
  ] = useState(today);

  const [
    weeklyRestOpeningReason,
    setWeeklyRestOpeningReason,
  ] = useState("");

  const [
    annualAdjustmentAction,
    setAnnualAdjustmentAction,
  ] = useState<"add" | "deduct">("add");

  const [
    annualAdjustmentDays,
    setAnnualAdjustmentDays,
  ] = useState("");

  const [
    annualAdjustmentEffectiveDate,
    setAnnualAdjustmentEffectiveDate,
  ] = useState(today);

  const [
    annualAdjustmentReason,
    setAnnualAdjustmentReason,
  ] = useState("");

  const annualAdjustmentOperationIdRef =
    useRef("");

  const [
    weeklyRestAdjustmentAction,
    setWeeklyRestAdjustmentAction,
  ] = useState<"credit" | "debit">("credit");

  const [
    weeklyRestAdjustmentDays,
    setWeeklyRestAdjustmentDays,
  ] = useState("");

  const [
    weeklyRestAdjustmentEffectiveDate,
    setWeeklyRestAdjustmentEffectiveDate,
  ] = useState(today);

  const [
    weeklyRestAdjustmentReason,
    setWeeklyRestAdjustmentReason,
  ] = useState("");

  const weeklyRestAdjustmentOperationIdRef =
    useRef("");
  const [recallDate, setRecallDate] =
    useState(today);
  const [recallReason, setRecallReason] =
    useState("");

  const [restDate, setRestDate] =
    useState(today);
  const [restStartTime, setRestStartTime] =
    useState("");
  const [restEndTime, setRestEndTime] =
    useState("");
  const [restReason, setRestReason] =
    useState("");

  const weeklyRestWorkOperationRef = useRef<{
    fingerprint: string;
    id: string;
  } | null>(null);

  const weeklyRestWorkSubmittingRef = useRef(false);

  const load = useCallback(async () => {
    if (!employeeId) return;
    setLoading(true);
    setMessage("");
    try {
      const [
        nextOverview,
        leaves,
        employee,
      ] = await Promise.all([
        CoreHrService.getLeaveRestOverview(
          employeeId
        ),
        CoreHrService.listLeaves({
          employeeId,
          status: "approved",
        }),
        CoreHrService.getEmployee(
          employeeId
        ),
      ]);

      const employment =
        (employee.employment || {}) as Record<
          string,
          unknown
        >;

      const persistedStartDate = clean(
        employment.start_date ??
        employment.startDate
      );

      const insuranceDate = clean(
        employment.social_insurance_effective_from ??
        employment.socialInsuranceEffectiveFrom
      );

      const contractDays = Number(
        employment.annual_leave_contract_days ??
        employment.annualLeaveContractDays
      );
      setAnnualContractDays(
        Number.isFinite(contractDays) && contractDays > 0
          ? contractDays
          : null
      );

      setPersistedServiceStartDate(
        persistedStartDate
      );

      setGosiEffectiveDate(
        insuranceDate
      );

      setServiceStartDate(
        persistedStartDate ||
        insuranceDate
      );

      setOverview(nextOverview);
      setApprovedAnnualLeaves(
        leaves.filter(
          (leave) =>
            clean(leave.leaveType).toLowerCase() ===
              "annual" &&
            clean(leave.durationKind).toLowerCase() !==
              "partial"
        )
      );
    } catch (error) {
      setMessage(humanError(error));
    } finally {
      setLoading(false);
    }
  }, [employeeId]);

  useEffect(() => {
    void load();
  }, [load]);

  const recallLeave =
    approvedAnnualLeaves.find(
      (leave) =>
        leaveCoversDate(
          leave,
          recallDate
        )
    ) || null;

  const activeRecalls =
    (overview?.annualLeaveRecalls || [])
      .filter(
        (recall) =>
          clean(recall.status).toLowerCase() ===
          "active"
      )
      .slice(0, 8);

  const assignments =
    (overview?.weeklyRest.assignments || [])
      .slice(0, 8);

  const historicalWeeklyRestOpening =
    overview?.weeklyRest.historicalOpening ||
    null;

  const hasHistoricalWeeklyRestOpening =
    Boolean(
      historicalWeeklyRestOpening
    );

  const weeklyRestLabel =
    weeklyRestWeekdays.length
      ? weeklyRestWeekdays
          .map(
            (key) =>
              t(
                WEEKDAY_OPTIONS.find(
                  (day) => day.key === key
                )?.label || key
              )
          )
          .join(language === "en" ? ", " : "، ")
      : t("غير محددة");

  const annualLeave =
    overview?.annualLeave || {};
  const annualReviewRequired =
    Boolean(annualLeave.reviewRequired);
  const annualReviewDescription =
    annualReviewRequired
      ? tr(
          `الرصيد يحتاج مراجعة — ${annualReviewReasonLabel(annualLeave.reviewReason)}`,
          `Balance needs review — ${t(annualReviewReasonLabel(annualLeave.reviewReason))}`
        )
      : "";
  const annualAvailable =
    annualLeave.availableDays;

  const hasOpeningBalance =
    Boolean(
      annualLeave.openingBalance
    );

  const openingHistoricalUsedDays =
    openingBalanceDays === ""
      ? 0
      : Number(openingBalanceDays);

  // Non-authoritative preview only; Core recalculates on submission.
  const openingAccruedToEffectiveDate = useMemo(() => {
    if (
      !persistedServiceStartDate ||
      !openingBalanceEffectiveDate ||
      openingBalanceEffectiveDate < persistedServiceStartDate
    ) {
      return null;
    }

    try {
      const result = calculateAnnualLeaveAccrualRange({
        startDate: persistedServiceStartDate,
        asOfDate: openingBalanceEffectiveDate,
        contractAnnualDays: annualContractDays,
      }) as { accruedDays?: number };
      const value = Number(result.accruedDays);
      return Number.isFinite(value) ? value : null;
    } catch {
      return null;
    }
  }, [
    persistedServiceStartDate,
    openingBalanceEffectiveDate,
    annualContractDays,
  ]);

  const openingCalculatedRemainingDays =
    Number.isFinite(openingHistoricalUsedDays) &&
    openingAccruedToEffectiveDate !== null
      ? Math.max(
          0,
          Math.round(
            (openingAccruedToEffectiveDate -
              openingHistoricalUsedDays) *
              10000
          ) / 10000
        )
      : null;

  const serviceStartSourceLabel =
    persistedServiceStartDate
      ? gosiEffectiveDate &&
        persistedServiceStartDate ===
          gosiEffectiveDate
        ? "مطابق لتاريخ سريان التصنيف"
        : gosiEffectiveDate
          ? "معدل من الموارد البشرية"
          : "من ملف الموظفة"
      : gosiEffectiveDate
        ? "مقترح من تاريخ سريان التصنيف — غير محفوظ"
        : t("غير محدد");

  const nearbyApprovedAnnualLeaves =
    approvedAnnualLeaves
      .slice()
      .sort((left, right) => {
        const leftCovers = leaveCoversDate(left, recallDate);
        const rightCovers = leaveCoversDate(right, recallDate);
        if (leftCovers !== rightCovers) return leftCovers ? -1 : 1;
        const recallMs = Date.parse(`${recallDate}T00:00:00Z`);
        const leftMs = Date.parse(`${clean(left.startDate)}T00:00:00Z`);
        const rightMs = Date.parse(`${clean(right.startDate)}T00:00:00Z`);
        const leftDistance = Number.isFinite(leftMs) && Number.isFinite(recallMs)
          ? Math.abs(leftMs - recallMs)
          : Number.MAX_SAFE_INTEGER;
        const rightDistance = Number.isFinite(rightMs) && Number.isFinite(recallMs)
          ? Math.abs(rightMs - recallMs)
          : Number.MAX_SAFE_INTEGER;
        return leftDistance - rightDistance;
      })
      .slice(0, 3);
  const nearbyApprovedAnnualLeavesDescription =
    nearbyApprovedAnnualLeaves.length
      ? language === "en"
        ? `Current/nearby approved annual leave: ${nearbyApprovedAnnualLeaves
            .map(
              (leave) =>
                `${fmtIsoDate(leave.startDate)} to ${fmtIsoDate(leave.endDate)}`
            )
            .join(", ")}.`
        : `الإجازات السنوية المعتمدة الحالية/القريبة: ${nearbyApprovedAnnualLeaves
            .map(
              (leave) =>
                `${fmtIsoDate(leave.startDate)} إلى ${fmtIsoDate(leave.endDate)}`
            )
            .join("، ")}.`
      : language === "en"
        ? "There is no complete approved annual leave for this staff member in the current list."
        : "لا توجد إجازات سنوية معتمدة كاملة لهذا الموظف في القائمة الحالية.";

  const saveServiceStartDate =
    async () => {
      if (!serviceStartDate) {
        setMessage(
          "حدد تاريخ بداية الخدمة."
        );
        return;
      }

      setSaving(true);
      setMessage("");

      try {
        await CoreHrService.saveEmployee({
          id: employeeId,
          employment: {
            startDate:
              serviceStartDate,
          },
        });

        await load();

        notifySaved(
          "تم حفظ تاريخ بداية الخدمة وأصبح المرجع الموحد لحساب الإجازة السنوية."
        );
      } catch (error) {
        notifyFailure(
          humanError(error)
        );
      } finally {
        setSaving(false);
      }
    };

  const submitOpeningBalance =
    async () => {
      if (!persistedServiceStartDate) {
        setMessage(
          "احفظ تاريخ بداية الخدمة أولًا."
        );
        return;
      }

      const historicalUsedDays =
        openingBalanceDays === ""
          ? 0
          : Number(openingBalanceDays);

      if (
        !Number.isFinite(historicalUsedDays) ||
        historicalUsedDays < 0 ||
        Math.round(historicalUsedDays * 2) !==
          historicalUsedDays * 2
      ) {
        setMessage(
          "أدخل الأيام المستخدمة سابقًا بمضاعفات نصف يوم، مثل 0.5 أو 1 أو 1.5."
        );
        return;
      }

      if (
        openingAccruedToEffectiveDate === null ||
        openingCalculatedRemainingDays === null
      ) {
        setMessage(
          "تعذر احتساب الرصيد حتى تاريخ بدء النظام. تحقق من تاريخ بداية الخدمة وتاريخ السريان."
        );
        return;
      }

      if (
        historicalUsedDays >
        openingAccruedToEffectiveDate + 0.0001
      ) {
        setMessage(
          "الأيام المستخدمة سابقًا أكبر من الاستحقاق المكتسب حتى تاريخ بدء النظام."
        );
        return;
      }

      // Core independently computes and approves the opening balance.

      if (
        !openingBalanceEffectiveDate
      ) {
        setMessage(
          "حدد تاريخ سريان الرصيد."
        );
        return;
      }

      if (
        !openingBalanceReason.trim()
      ) {
        setMessage(
          "اكتب سبب التسوية."
        );
        return;
      }

      setSaving(true);
      setMessage("");

      try {
        if (!openingBalanceOperationIdRef.current) {
          openingBalanceOperationIdRef.current =
            `annual-opening-${employeeId}-${crypto.randomUUID()}`;
        }

        await CoreHrService
          .setAnnualLeaveOpeningBalance(
            employeeId,
            {
              historicalUsedDays,
              effectiveDate:
                openingBalanceEffectiveDate,
              reason:
                openingBalanceReason.trim() ||
                "تسوية استخدام سابق قبل بدء النظام",
              operationId:
                openingBalanceOperationIdRef.current,
            }
          );

        setOpeningBalanceDays("");
        setOpeningBalanceReason("");
        openingBalanceOperationIdRef.current = "";

        await load();

        notifySaved(
          "تم تسجيل الاستخدام السابق واحتساب الرصيد المتبقي تلقائيًا."
        );
      } catch (error) {
        notifyFailure(
          humanError(error)
        );
      } finally {
        setSaving(false);
      }
    };

  const submitHistoricalWeeklyRestOpening =
    async () => {
      const days =
        Number(weeklyRestOpeningDays);

      if (
        !Number.isInteger(days) ||
        days < 1 ||
        days > 366
      ) {
        setMessage(
          "أدخل عدد أيام صحيح من 1 إلى 366."
        );
        return;
      }

      if (
        !weeklyRestOpeningEffectiveDate
      ) {
        setMessage(
          "حدد تاريخ سريان الرصيد التاريخي."
        );
        return;
      }

      const reason =
        weeklyRestOpeningReason.trim();

      if (!reason) {
        setMessage(
          "اكتب سبب التسوية."
        );
        return;
      }

      setSaving(true);
      setMessage("");

      try {
        await CoreHrService
          .setHistoricalWeeklyRestOpeningBalance(
            employeeId,
            {
              days,
              effectiveDate:
                weeklyRestOpeningEffectiveDate,
              reason,
            }
          );

        setWeeklyRestOpeningDays("");
        setWeeklyRestOpeningReason("");

        await load();

        notifySaved(
          "تم تسجيل الرصيد التاريخي للراحة التعويضية في السجل الموحد."
        );
      } catch (error) {
        notifyFailure(
          humanError(error)
        );
      } finally {
        setSaving(false);
      }
    };

  const submitAnnualLeaveAdjustment =
    async () => {
      if (annualReviewRequired) {
        setMessage(
          "لا يمكن تسوية الرصيد السنوي قبل اكتمال مراجعة الرصيد واعتماد نقطة البداية."
        );
        return;
      }

      const days =
        Number(annualAdjustmentDays);

      if (
        !Number.isFinite(days) ||
        days < 0.5 ||
        days > 3650 ||
        Math.round(days * 2) !== days * 2
      ) {
        setMessage(
          "أدخل عدد أيام صحيح بمضاعفات نصف يوم، مثل 0.5 أو 1 أو 1.5."
        );
        return;
      }

      if (!annualAdjustmentEffectiveDate) {
        setMessage(
          "حدد تاريخ سريان التسوية."
        );
        return;
      }

      const reason =
        annualAdjustmentReason.trim();

      if (!reason) {
        setMessage(
          "اكتب سبب التسوية."
        );
        return;
      }

      setSaving(true);
      setMessage("");

      try {
        if (
          !annualAdjustmentOperationIdRef.current
        ) {
          annualAdjustmentOperationIdRef.current =
            `annual-adjustment-${employeeId}-${crypto.randomUUID()}`;
        }

        await CoreHrService
          .adjustAnnualLeaveBalance(
            employeeId,
            {
              action:
                annualAdjustmentAction,
              days,
              effectiveDate:
                annualAdjustmentEffectiveDate,
              reason,
              operationId:
                annualAdjustmentOperationIdRef.current,
            }
          );

        setAnnualAdjustmentDays("");
        setAnnualAdjustmentReason("");
        annualAdjustmentOperationIdRef.current =
          "";

        await load();

        notifySaved(
          annualAdjustmentAction === "add"
            ? "تمت إضافة التسوية إلى رصيد الإجازة السنوية."
            : "تم خصم التسوية من رصيد الإجازة السنوية."
        );
      } catch (error) {
        notifyFailure(
          humanError(error)
        );
      } finally {
        setSaving(false);
      }
    };

  const submitWeeklyRestAdjustment =
    async () => {
      const days =
        Number(weeklyRestAdjustmentDays);

      if (
        !Number.isInteger(days) ||
        days < 1 ||
        days > 366
      ) {
        setMessage(
          "أدخل عدد أيام صحيح من 1 إلى 366."
        );
        return;
      }

      if (
        !weeklyRestAdjustmentEffectiveDate
      ) {
        setMessage(
          "حدد تاريخ سريان التسوية."
        );
        return;
      }

      const reason =
        weeklyRestAdjustmentReason.trim();

      if (!reason) {
        setMessage(
          "اكتب سبب التسوية."
        );
        return;
      }

      setSaving(true);
      setMessage("");

      try {
        if (
          !weeklyRestAdjustmentOperationIdRef.current
        ) {
          weeklyRestAdjustmentOperationIdRef.current =
            `weekly-rest-adjustment-${employeeId}-${crypto.randomUUID()}`;
        }

        await CoreHrService
          .adjustWeeklyRestBalance(
            employeeId,
            {
              action:
                weeklyRestAdjustmentAction,
              days,
              effectiveDate:
                weeklyRestAdjustmentEffectiveDate,
              reason,
              operationId:
                weeklyRestAdjustmentOperationIdRef.current,
            }
          );

        setWeeklyRestAdjustmentDays("");
        setWeeklyRestAdjustmentReason("");
        weeklyRestAdjustmentOperationIdRef.current =
          "";

        await load();

        notifySaved(
          weeklyRestAdjustmentAction ===
            "credit"
            ? "تمت إضافة التسوية إلى رصيد الراحة التعويضية."
            : "تم خصم التسوية من رصيد الراحة التعويضية."
        );
      } catch (error) {
        notifyFailure(
          humanError(error)
        );
      } finally {
        setSaving(false);
      }
    };
  const submitRecall = async () => {
    if (!recallLeave) {
      setMessage(
        "لا توجد إجازة سنوية معتمدة تغطي تاريخ الاستدعاء المحدد."
      );
      return;
    }
    if (!recallReason.trim()) {
      setMessage("اكتب سبب الاستدعاء.");
      return;
    }

    setSaving(true);
    setMessage("");
    try {
      await CoreHrService.createAnnualLeaveRecall(
        recallLeave.id,
        {
          recallDate,
          reason: recallReason.trim(),
        }
      );
      setRecallReason("");
      notifySaved(
        "تم تسجيل الاستدعاء وإعادة يوم واحد إلى رصيد الإجازة السنوية."
      );
      await load();
    } catch (error) {
      notifyFailure(humanError(error));
    } finally {
      setSaving(false);
    }
  };

  const cancelRecall = async (
    recall: CoreAnnualLeaveRecall
  ) => {
    const reason = window.prompt(tr("سبب إلغاء الاستدعاء", "Reason for cancelling the recall"));
    if (!reason?.trim()) return;

    setSaving(true);
    setMessage("");
    try {
      await CoreHrService.cancelAnnualLeaveRecall(
        recall.leaveId,
        recall.id,
        reason.trim()
      );
      notifySaved("تم إلغاء الاستدعاء.");
      await load();
    } catch (error) {
      notifyFailure(humanError(error));
    } finally {
      setSaving(false);
    }
  };

  const submitWeeklyRestWork = async () => {
    if (
      readOnly ||
      saving ||
      weeklyRestWorkSubmittingRef.current
    ) {
      return;
    }

    if (
      !employeeId ||
      !restDate ||
      !restStartTime ||
      !restEndTime
    ) {
      setMessage(
        tr(
          "حدد الموظف والتاريخ ووقت بداية ونهاية التكليف.",
          "Select the employee, date, start time and end time."
        )
      );
      return;
    }

    if (restStartTime === restEndTime) {
      setMessage(
        tr(
          "يجب أن يختلف وقت بداية العمل عن وقت نهايته.",
          "Start and end times must be different."
        )
      );
      return;
    }

    const reason = restReason.trim();

    if (!reason) {
      setMessage(
        tr(
          "اكتب سبب التكليف.",
          "Enter the assignment reason."
        )
      );
      return;
    }

    const input = {
      employeeId,
      restDate,
      startTime: restStartTime,
      endTime: restEndTime,
      reason,
    };

    const fingerprint = JSON.stringify(input);

    if (
      !weeklyRestWorkOperationRef.current ||
      weeklyRestWorkOperationRef.current.fingerprint !== fingerprint
    ) {
      weeklyRestWorkOperationRef.current = {
        fingerprint,
        id: crypto.randomUUID(),
      };
    }

    const operationId =
      weeklyRestWorkOperationRef.current.id;

    weeklyRestWorkSubmittingRef.current = true;

    setSaving(true);
    setMessage("");

    try {
      const result =
        await CoreHrService.createWeeklyRestWorkAssignment({
          ...input,
          id: operationId,
        });

      if (
        result.assignment.id !== operationId ||
        result.assignment.employeeId !== employeeId
      ) {
        throw new Error(
          "weekly_rest_assignment_response_mismatch"
        );
      }

      let nextMessage: string;

      if (
        result.assignmentStateFresh &&
        result.assignment.status === "cancelled"
      ) {
        nextMessage = tr(
          "تم إلغاء التكليف. راجع حالة اليوم قبل تسجيل عملية جديدة.",
          "The assignment was cancelled. Review the day before creating another operation."
        );

        weeklyRestWorkOperationRef.current = null;
      } else if (result.reconciliation.fullyCompleted) {
        nextMessage = tr(
          "تم تسجيل التكليف وتسوية استحقاق الراحة التعويضية.",
          "The assignment was saved and the compensatory rest entitlement was reconciled."
        );

        weeklyRestWorkOperationRef.current = null;
        setRestReason("");
      } else if (
        result.reconciliation.status === "historical_review_required"
      ) {
        nextMessage = tr(
          "تم حفظ التكليف التاريخي، ويحتاج استحقاق التعويض إلى مراجعة إدارية.",
          "The historical assignment was saved. Its entitlement requires administrative review."
        );
      } else if (
        result.assignmentStateFresh &&
        result.assignment.status === "assigned" &&
        result.reconciliation.status === "awaiting_attendance_or_review"
      ) {
        nextMessage = tr(
          "تم تسجيل التكليف. سيجري احتساب الاستحقاق عند تحقق شروط الحضور، أو بعد المراجعة عند الحاجة.",
          "The assignment was saved. Entitlement will be reconciled once attendance requirements are met, or following review if needed."
        );
      } else {
        nextMessage = tr(
          "تم حفظ التكليف، لكن التسوية لم تكتمل. يمكنك إعادة محاولة العملية نفسها دون تكرار الاستحقاق.",
          "The assignment was saved, but reconciliation is pending. You can retry the same operation without duplicating entitlement."
        );
      }

      try {
        await load();
      } catch {
        nextMessage += tr(
          " تعذر تحديث بيانات العرض.",
          " The display could not be refreshed."
        );
      }

      if (
        result.assignmentStateFresh &&
        result.assignment.status !== "cancelled" &&
        (
          result.assignment.status === "assigned" ||
          result.reconciliation.fullyCompleted
        )
      ) {
        notifySaved(nextMessage);
      } else {
        setMessage(nextMessage);
      }

      window.dispatchEvent(
        new Event("queens:staff-updated")
      );
    } catch (error) {
      notifyFailure(humanError(error));
    } finally {
      weeklyRestWorkSubmittingRef.current = false;
      setSaving(false);
    }
  };

  const cancelAssignment = async (
    assignment: CoreWeeklyRestWorkAssignment
  ) => {
    const reason = window.prompt(tr("سبب إلغاء تكليف يوم الراحة", "Reason for cancelling the day-off work assignment"));
    if (!reason?.trim()) return;

    setSaving(true);
    setMessage("");
    try {
      await CoreHrService.cancelWeeklyRestWorkAssignment(
        assignment.id,
        employeeId,
        reason.trim()
      );
      notifySaved("تم إلغاء التكليف.");
      await load();
    } catch (error) {
      notifyFailure(humanError(error));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      {message ? (
        <WorkspaceNoticeV2
          title={
            message.startsWith("تم")
              ? t("تمت العملية")
              : t("تنبيه")
          }
          description={t(message)}
          tone={
            message.startsWith("تم")
              ? "success"
              : "gold"
          }
        />
      ) : null}

      {annualReviewRequired ? (
        <WorkspaceNoticeV2
          title={t("الرصيد يحتاج مراجعة")}
          description={annualReviewDescription}
          tone="gold"
        />
      ) : null}

      <WorkspaceCardV2
        title={t("الإجازة السنوية")}
        description={t("مرجع الخدمة والاستحقاق المكتسب والرصيد المتاح في مكان واحد. الاستحقاق السنوي هو معدل سنوي وليس الرصيد الحالي.")}
      >
        <div className="dsv2-ew-form-grid dsv2-ew-form-grid--2">
          <DashboardFieldV2
            id="employee-live-v2-service-start-date"
            label={t("تاريخ بداية الخدمة")}
          >
            <DashboardDatePickerV2
              id="employee-live-v2-service-start-date"
              value={serviceStartDate}
              max={today}
              disabled={readOnly || saving}
              onChange={setServiceStartDate}
            />
          </DashboardFieldV2>

          <DashboardFieldV2
            id="employee-live-v2-service-start-source"
            label={t("حالة المرجع")}
          >
            <input
              id="employee-live-v2-service-start-source"
              className="dsv2-input"
              value={t(serviceStartSourceLabel)}
              readOnly
            />
          </DashboardFieldV2>
        </div>

        <WorkspaceNoticeV2
          title={
            !persistedServiceStartDate &&
            gosiEffectiveDate
              ? t("اقتراح أولي من التأمينات")
              : t("مرجع احتساب الإجازة")
          }
          description={
            !persistedServiceStartDate &&
            gosiEffectiveDate
              ? t("تم اقتراح تاريخ سريان التصنيف لأن تاريخ بداية الخدمة غير محفوظ. احفظ التاريخ لتثبيته كمرجع الإجازة السنوية.")
              : t("الحساب يعتمد على تاريخ بداية الخدمة المحفوظ في Core. تعديل هذا التاريخ لا يغيّر تاريخ سريان التصنيف في التأمينات.")
          }
          tone={
            !persistedServiceStartDate &&
            gosiEffectiveDate
              ? "gold"
              : "neutral"
          }
        />

        <button
          type="button"
          className="dsv2-btn dsv2-btn--secondary"
          disabled={
            readOnly ||
            saving ||
            !serviceStartDate ||
            serviceStartDate ===
              persistedServiceStartDate
          }
          onClick={() =>
            void saveServiceStartDate()
          }
        >
          {t("حفظ تاريخ بداية الخدمة")}
        </button>

        <div className="dsv2-ew-metrics">
          <WorkspaceMetricV2
            label={t("الاستحقاق السنوي")}
            value={
              loading
                ? t("جاري التحميل...")
                : numberLabel(annualLeave.annualEntitlementDays, " يوم", language)
            }
          />

          <WorkspaceMetricV2
            label={t(annualAccruedLabel)}
            value={
              loading
                ? t("جاري التحميل...")
                : annualBalanceValue(
                    annualLeave.earnedCurrentServiceYearDays ??
                      annualLeave.accruedDays,
                    annualReviewRequired,
                    language
                  )
            }
            note={
              annualReviewRequired
                ? t(annualReviewReasonLabel(annualLeave.reviewReason))
                : undefined
            }
            tone={annualReviewRequired ? "gold" : "success"}
          />

          <WorkspaceMetricV2
            label={t("الرصيد الافتتاحي")}
            value={
              loading
                ? t("جاري التحميل...")
                : annualReviewRequired
                  ? t("يحتاج مراجعة")
                  : annualLeave.openingBalanceDays == null
                    ? t("غير متوفر")
                    : annualDurationLabel(
                        annualLeave.openingBalanceDays,
                        language
                      )
            }
            tone={annualReviewRequired ? "gold" : "neutral"}
          />

          <WorkspaceMetricV2
            label={t("المستخدم")}
            value={
              loading
                ? t("جاري التحميل...")
                : numberLabel(annualLeave.usedDays ?? 0, " يوم", language)
            }
          />
          <WorkspaceMetricV2
            label={t("المعاد/المسترجع")}
            value={
              loading
                ? t("جاري التحميل...")
                : numberLabel(annualLeave.reversedDays ?? 0, " يوم", language)
            }
          />
          <WorkspaceMetricV2
            label={t("الرصيد المتاح")}
            value={
              loading
                ? t("جاري التحميل...")
                : annualBalanceValue(
                    annualLeave.availableDays,
                    annualReviewRequired,
                    language
                  )
            }
            note={
              annualReviewRequired
                ? t(annualReviewReasonLabel(annualLeave.reviewReason))
                : undefined
            }
            tone={annualReviewRequired ? "gold" : "success"}
          />
          <WorkspaceMetricV2
            label={t("تاريخ مباشرة العمل")}
            value={
              loading
                ? t("جاري التحميل...")
                : annualLeave.startDate
                  ? fmtIsoDate(String(annualLeave.startDate))
                  : t("غير محدد")
            }
          />
          <WorkspaceMetricV2
            label={t("سنة الخدمة الحالية")}
            value={
              loading
                ? t("جاري التحميل...")
                : annualLeave.serviceYearStart && annualLeave.serviceYearEnd
                  ? `${fmtIsoDate(String(annualLeave.serviceYearStart))} — ${fmtIsoDate(previousIsoDate(annualLeave.serviceYearEnd))}`
                  : t("غير محددة")
            }
          />
          <WorkspaceMetricV2
            label={t("تاريخ إكمال سنة خدمة")}
            value={
              loading
                ? t("جاري التحميل...")
                : annualLeave.serviceYearEnd
                  ? fmtIsoDate(String(annualLeave.serviceYearEnd))
                  : t("غير محدد")
            }
          />
        </div>

      </WorkspaceCardV2>

      {!annualReviewRequired ? (
        <WorkspaceCardV2
          title={t("تسوية رصيد الإجازة السنوية")}
          description={t("استخدم هذه العملية لتصحيح رصيد مؤكد بعد اعتماد الرصيد السنوي. كل تسوية تسجل كحركة مستقلة ومدققة ولا تعدل الحركات السابقة.")}
        >
          <div className="dsv2-ew-metrics">
            <WorkspaceMetricV2
              label={t("الرصيد الحالي")}
              value={
                loading
                  ? t("جاري التحميل...")
                  : annualBalanceValue(
                      annualLeave.availableDays,
                      false,
                      language
                    )
              }
              note={t("الرصيد السنوي المتاح")}
              tone="success"
            />
          </div>

          <div className="dsv2-ew-form-grid dsv2-ew-form-grid--2">
            <DashboardFieldV2
              id="employee-live-v2-annual-adjustment-action"
              label={t("نوع التسوية")}
            >
              <DashboardSelectBridgeV2
                id="employee-live-v2-annual-adjustment-action"
                className="dsv2-input"
                value={annualAdjustmentAction}
                disabled={readOnly || saving}
                onChange={(event) =>
                  setAnnualAdjustmentAction(
                    event.target.value as
                      | "add"
                      | "deduct"
                  )
                }
              >
                <option value="add">
                  {t("إضافة إلى الرصيد")}
                </option>
                <option value="deduct">
                  {t("خصم من الرصيد")}
                </option>
              </DashboardSelectBridgeV2>
            </DashboardFieldV2>

            <DashboardFieldV2
              id="employee-live-v2-annual-adjustment-days"
              label={t("عدد الأيام")}
            >
              <input
                id="employee-live-v2-annual-adjustment-days"
                className="dsv2-input"
                inputMode="decimal"
                value={annualAdjustmentDays}
                disabled={readOnly || saving}
                placeholder={t("مثال: 0.5 أو 1 أو 1.5")}
                onChange={(event) =>
                  setAnnualAdjustmentDays(
                    event.target.value
                  )
                }
              />
            </DashboardFieldV2>

            <DashboardFieldV2
              id="employee-live-v2-annual-adjustment-effective-date"
              label={t("تاريخ سريان التسوية")}
            >
              <DashboardDatePickerV2
                id="employee-live-v2-annual-adjustment-effective-date"
                value={annualAdjustmentEffectiveDate}
                max={today}
                disabled={readOnly || saving}
                onChange={
                  setAnnualAdjustmentEffectiveDate
                }
              />
            </DashboardFieldV2>

            <DashboardFieldV2
              id="employee-live-v2-annual-adjustment-reason"
              label={t("سبب التسوية")}
            >
              <input
                id="employee-live-v2-annual-adjustment-reason"
                className="dsv2-input"
                value={annualAdjustmentReason}
                disabled={readOnly || saving}
                placeholder={t("مثال: تصحيح رصيد مؤكد بعد مراجعة السجل")}
                onChange={(event) =>
                  setAnnualAdjustmentReason(
                    event.target.value
                  )
                }
              />
            </DashboardFieldV2>
          </div>

          <WorkspaceNoticeV2
            title={t("حركة مدققة وليست تعديلًا مباشرًا")}
            description={t("الإضافة أو الخصم يسجلان كتصحيح يدوي في السجل الموحد للإجازة السنوية. لا يتم حذف الحركات السابقة أو تعديلها.")}
            tone="neutral"
          />

          <button
            type="button"
            className={
              annualAdjustmentAction === "deduct"
                ? "dsv2-btn dsv2-btn--danger"
                : "dsv2-btn dsv2-btn--success"
            }
            disabled={
              readOnly ||
              saving ||
              annualAdjustmentDays === "" ||
              !annualAdjustmentEffectiveDate ||
              !annualAdjustmentReason.trim()
            }
            onClick={() =>
              void submitAnnualLeaveAdjustment()
            }
          >
            {annualAdjustmentAction === "add"
              ? tr("إضافة التسوية", "Add adjustment")
              : tr("خصم التسوية", "Deduct adjustment")}
          </button>
        </WorkspaceCardV2>
      ) : null}

      <WorkspaceCardV2
        title={t("تسوية بدء النظام (اختيارية)")}
        description={t("إذا كانت الموظفة استخدمت إجازات قبل تشغيل النظام، أدخل فقط الأيام المستخدمة سابقًا. النظام يحسب الرصيد المتبقي تلقائيًا. إذا لم يوجد استخدام سابق فلا يلزم تسجيل أي تسوية.")}
      >
        <div className="dsv2-ew-form-grid dsv2-ew-form-grid--2">
          <DashboardFieldV2
            id="employee-live-v2-opening-balance-days"
            label={t("الأيام المستخدمة قبل بدء النظام")}
          >
            <input
              id="employee-live-v2-opening-balance-days"
              className="dsv2-input"
              inputMode="decimal"
              value={openingBalanceDays}
              disabled={
                readOnly ||
                saving ||
                hasOpeningBalance
              }
              placeholder={t("مثال: 2 أو 3.5 — اتركه فارغًا إذا لم يوجد استخدام سابق")}
              onChange={(event) =>
                setOpeningBalanceDays(
                  event.target.value
                )
              }
            />
          </DashboardFieldV2>

          <DashboardFieldV2
            id="employee-live-v2-opening-balance-effective-date"
            label={t("تاريخ بدء اعتماد النظام")}
          >
            <DashboardDatePickerV2
              id="employee-live-v2-opening-balance-effective-date"
              value={openingBalanceEffectiveDate}
              max={today}
              disabled={
                readOnly ||
                saving ||
                hasOpeningBalance
              }
              onChange={
                setOpeningBalanceEffectiveDate
              }
            />
          </DashboardFieldV2>

          <DashboardFieldV2
            id="employee-live-v2-opening-balance-reason"
            label={tr("سبب التسوية (إلزامي)", "Settlement reason (required)")}
          >
            <input
              id="employee-live-v2-opening-balance-reason"
              className="dsv2-input"
              value={openingBalanceReason}
              disabled={
                readOnly ||
                saving ||
                hasOpeningBalance
              }
              placeholder={t("مثال: استخدام سابق مثبت من سجل الموارد البشرية")}
              onChange={(event) =>
                setOpeningBalanceReason(
                  event.target.value
                )
              }
            />
          </DashboardFieldV2>
        </div>

        <div className="dsv2-ew-metrics">
          <WorkspaceMetricV2
            label={t("المكتسب حتى تاريخ بدء النظام")}
            value={
              openingAccruedToEffectiveDate === null
                ? t("غير متوفر")
                : annualDurationLabel(
                    openingAccruedToEffectiveDate,
                    language
                  )
            }
          />
          <WorkspaceMetricV2
            label={t("المستخدم سابقًا")}
            value={
              Number.isFinite(openingHistoricalUsedDays)
                ? numberLabel(
                    openingHistoricalUsedDays,
                    " يوم",
                    language
                  )
                : tr("غير صالح", "Invalid")
            }
          />
          <WorkspaceMetricV2
            label={tr("معاينة الرصيد المتبقي", "Estimated remaining balance")}
            value={
              openingCalculatedRemainingDays === null
                ? t("غير متوفر")
                : annualDurationLabel(
                    openingCalculatedRemainingDays,
                    language
                  )
            }
            tone="success"
          />
        </div>

        <WorkspaceNoticeV2
          title={
            hasOpeningBalance
              ? t("تسوية بدء النظام مثبتة")
              : openingBalanceDays === ""
                ? t("لا توجد تسوية مطلوبة")
                : t("معاينة قبل الاعتماد")
          }
          description={
            hasOpeningBalance
              ? t("تم تثبيت نقطة البداية في السجل الموحد، وتستمر الاستحقاقات والحركات التالية تلقائيًا من خلال Core.")
              : openingBalanceDays === ""
                ? t("اترك الحقل فارغًا إذا لم تستخدم الموظفة أي أيام قبل تشغيل النظام. الرصيد الحالي يُحتسب تلقائيًا ولا يحتاج رصيدًا افتتاحيًا إجباريًا.")
                : t("سيحفظ النظام الرصيد المتبقي الناتج من الاستحقاق المكتسب ناقص الأيام المستخدمة سابقًا.")
          }
          tone={hasOpeningBalance ? "success" : "neutral"}
        />

        <WorkspaceNoticeV2
          title={tr("التحقق من الاستخدام السابق", "Verify historical usage")}
          description={tr("إذا كان السجل السابق غير مكتمل فلا تخمّن الرصيد. إذا لم تعرف ما تم استخدامه سابقًا فلا تدخل رقمًا تقديريًا. المعاينة استرشادية ويعتمد Core الرصيد النهائي.", "Do not estimate historical usage from incomplete records. This preview is informational; Core calculates and approves the final balance.")}
          tone="neutral"
        />

        <button
          type="button"
          className="dsv2-btn dsv2-btn--success"
          disabled={
            readOnly ||
            saving ||
            hasOpeningBalance ||
            !openingBalanceReason.trim() ||
            !persistedServiceStartDate ||
            openingBalanceDays === "" ||
            !openingBalanceEffectiveDate
          }
          onClick={() =>
            void submitOpeningBalance()
          }
        >
          {t("اعتماد الاستخدام السابق")}
        </button>
      </WorkspaceCardV2>

      <WorkspaceCardV2
        title={t("الراحة الأسبوعية والتعويضية")}
        description={t("هذا القسم مستقل عن الإجازة السنوية: يوم الراحة من جدول الدوام، والرصيد التعويضي ينتج فقط عن العمل المعتمد في يوم الراحة.")}
      >
        <div className="dsv2-ew-metrics">
          <WorkspaceMetricV2
            label={t("يوم الراحة الأسبوعية")}
            value={weeklyRestLabel}
            note={t("من جدول الدوام")}
          />
          <WorkspaceMetricV2
            label={t("الرصيد التعويضي الحالي")}
            value={
              loading
                ? t("جاري التحميل...")
                : numberLabel(
                    overview?.weeklyRest.dueDays,
                    " يوم",
                    language
                  )
            }
            note={t("مستحق بسبب العمل في يوم الراحة")}
            tone={
              Number(overview?.weeklyRest.dueDays || 0) > 0
                ? "gold"
                : "neutral"
            }
          />
        </div>
      </WorkspaceCardV2>

      <WorkspaceCardV2
        title={t("الرصيد التاريخي للراحة التعويضية")}
        description={t("تسوية مرة واحدة لنقل الرصيد المؤكد المستحق قبل بدء الاعتماد الكامل على Core. لا تدخل رصيدا تقديريا.")}
      >
        {hasHistoricalWeeklyRestOpening ? (
          <WorkspaceNoticeV2
            title={t("الرصيد التاريخي مثبت")}
            description={tr(
              "الرصيد المسجل: " +
                numberLabel(historicalWeeklyRestOpening?.days, " يوم", language) +
                "، تاريخ السريان: " +
                (historicalWeeklyRestOpening?.effectiveDate
                  ? fmtIsoDate(String(historicalWeeklyRestOpening.effectiveDate))
                  : t("غير محدد")) +
                ".",
              "Recorded balance: " +
                numberLabel(historicalWeeklyRestOpening?.days, " يوم", language) +
                ", effective date: " +
                (historicalWeeklyRestOpening?.effectiveDate
                  ? fmtIsoDate(String(historicalWeeklyRestOpening.effectiveDate))
                  : t("غير محدد")) +
                "."
            )}
            tone="success"
          />
        ) : (
          <>
            <div className="dsv2-ew-form-grid dsv2-ew-form-grid--2">
              <DashboardFieldV2
                id="employee-live-v2-weekly-rest-opening-days"
                label={t("عدد الأيام المستحقة")}
              >
                <input
                  id="employee-live-v2-weekly-rest-opening-days"
                  className="dsv2-input"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  value={
                    weeklyRestOpeningDays
                  }
                  disabled={
                    readOnly || saving
                  }
                  placeholder="3"
                  onChange={(event) =>
                    setWeeklyRestOpeningDays(
                      event.target.value
                    )
                  }
                />
              </DashboardFieldV2>

              <DashboardFieldV2
                id="employee-live-v2-weekly-rest-opening-effective-date"
                label={t("تاريخ سريان الرصيد")}
              >
                <DashboardDatePickerV2
                  id="employee-live-v2-weekly-rest-opening-effective-date"
                  value={
                    weeklyRestOpeningEffectiveDate
                  }
                  max={today}
                  disabled={
                    readOnly || saving
                  }
                  onChange={
                    setWeeklyRestOpeningEffectiveDate
                  }
                />
              </DashboardFieldV2>

              <DashboardFieldV2
                id="employee-live-v2-weekly-rest-opening-reason"
                label={t("سبب التسوية")}
              >
                <input
                  id="employee-live-v2-weekly-rest-opening-reason"
                  className="dsv2-input"
                  value={
                    weeklyRestOpeningReason
                  }
                  maxLength={1500}
                  disabled={
                    readOnly || saving
                  }
                  placeholder={t("رصيد تاريخي مؤكد من الموارد البشرية")}
                  onChange={(event) =>
                    setWeeklyRestOpeningReason(
                      event.target.value
                    )
                  }
                />
              </DashboardFieldV2>
            </div>

            <WorkspaceNoticeV2
              title={t("تسوية انتقالية")}
              description={t("بعد اعتماد هذا الرصيد لا يتم استبداله أو حذفه. أي تصحيح لاحق يجب أن يكون حركة مستقلة ومدققة.")}
              tone="neutral"
            />

            <button
              type="button"
              className="dsv2-btn dsv2-btn--success"
              disabled={
                readOnly ||
                saving ||
                weeklyRestOpeningDays === "" ||
                !weeklyRestOpeningEffectiveDate ||
                !weeklyRestOpeningReason
                  .trim()
              }
              onClick={() =>
                void submitHistoricalWeeklyRestOpening()
              }
            >
              {t("اعتماد الرصيد التاريخي")}
            </button>
          </>
        )}
      </WorkspaceCardV2>

      <WorkspaceCardV2
        title={t("تسوية رصيد الراحة التعويضية")}
        description={t("استخدم هذه العملية لتصحيح رصيد مؤكد بعد بدء النظام. كل تسوية تسجل كحركة مستقلة ومدققة ولا تعدل الرصيد التاريخي.")}
      >
        <div className="dsv2-ew-metrics">
          <WorkspaceMetricV2
            label={t("الرصيد الحالي")}
            value={
              loading
                ? t("جاري التحميل...")
                : numberLabel(
                    overview?.weeklyRest.dueDays,
                    " يوم",
                    language
                  )
            }
            note={t("رصيد الراحة التعويضية")}
            tone={
              Number(
                overview?.weeklyRest.dueDays || 0
              ) > 0
                ? "gold"
                : "neutral"
            }
          />
        </div>

        <div className="dsv2-ew-form-grid dsv2-ew-form-grid--2">
          <DashboardFieldV2
            id="employee-live-v2-weekly-rest-adjustment-action"
            label={t("نوع التسوية")}
          >
            <DashboardSelectBridgeV2
              id="employee-live-v2-weekly-rest-adjustment-action"
              className="dsv2-input"
              value={
                weeklyRestAdjustmentAction
              }
              disabled={readOnly || saving}
              onChange={(event) =>
                setWeeklyRestAdjustmentAction(
                  event.target.value as
                    | "credit"
                    | "debit"
                )
              }
            >
              <option value="credit">
                {t("إضافة إلى الرصيد")}
              </option>
              <option value="debit">
                {t("خصم من الرصيد")}
              </option>
            </DashboardSelectBridgeV2>
          </DashboardFieldV2>

          <DashboardFieldV2
            id="employee-live-v2-weekly-rest-adjustment-days"
            label={t("عدد الأيام")}
          >
            <input
              id="employee-live-v2-weekly-rest-adjustment-days"
              className="dsv2-input"
              inputMode="numeric"
              pattern="[0-9]*"
              value={
                weeklyRestAdjustmentDays
              }
              disabled={readOnly || saving}
              placeholder="1"
              onChange={(event) =>
                setWeeklyRestAdjustmentDays(
                  event.target.value
                )
              }
            />
          </DashboardFieldV2>

          <DashboardFieldV2
            id="employee-live-v2-weekly-rest-adjustment-effective-date"
            label={t("تاريخ سريان التسوية")}
          >
            <DashboardDatePickerV2
              id="employee-live-v2-weekly-rest-adjustment-effective-date"
              value={
                weeklyRestAdjustmentEffectiveDate
              }
              max={today}
              disabled={readOnly || saving}
              onChange={
                setWeeklyRestAdjustmentEffectiveDate
              }
            />
          </DashboardFieldV2>

          <DashboardFieldV2
            id="employee-live-v2-weekly-rest-adjustment-reason"
            label={t("سبب التسوية")}
          >
            <input
              id="employee-live-v2-weekly-rest-adjustment-reason"
              className="dsv2-input"
              value={
                weeklyRestAdjustmentReason
              }
              maxLength={1500}
              disabled={readOnly || saving}
              placeholder={t("مثال: تصحيح استحقاق مؤكد من الموارد البشرية")}
              onChange={(event) =>
                setWeeklyRestAdjustmentReason(
                  event.target.value
                )
              }
            />
          </DashboardFieldV2>
        </div>

        <WorkspaceNoticeV2
          title={t("حركة مدققة وليست تعديلًا مباشرًا")}
          description={t("الإضافة أو الخصم يسجلان في السجل الموحد للراحة التعويضية. لا يتم حذف الرصيد التاريخي أو تعديل الحركات السابقة.")}
          tone="neutral"
        />

        <button
          type="button"
          className={
            weeklyRestAdjustmentAction ===
            "debit"
              ? "dsv2-btn dsv2-btn--danger"
              : "dsv2-btn dsv2-btn--success"
          }
          disabled={
            readOnly ||
            saving ||
            weeklyRestAdjustmentDays === "" ||
            !weeklyRestAdjustmentEffectiveDate ||
            !weeklyRestAdjustmentReason.trim()
          }
          onClick={() =>
            void submitWeeklyRestAdjustment()
          }
        >
          {weeklyRestAdjustmentAction ===
          "credit"
            ? tr("إضافة التسوية", "Add adjustment")
            : tr("خصم التسوية", "Deduct adjustment")}
        </button>
      </WorkspaceCardV2>
      <div className="dsv2-ew-grid dsv2-ew-grid--2">
        <WorkspaceCardV2
          title={t("استدعاء من الإجازة السنوية")}
          description={t("هذه العملية ليست لإضافة رصيد إجازة. تستخدم فقط عند استدعاء موظفة أثناء إجازة سنوية معتمدة قائمة.")}
        >
          <div className="dsv2-ew-form-grid dsv2-ew-form-grid--2">
            <DashboardFieldV2
              id="employee-live-v2-leave-recall-date"
              label={t("تاريخ الاستدعاء")}
            >
              <DashboardDatePickerV2
                id="employee-live-v2-leave-recall-date"
                value={recallDate}
                max={today}
                disabled={readOnly || saving}
                onChange={setRecallDate}
              />
            </DashboardFieldV2>

            <DashboardFieldV2
              id="employee-live-v2-leave-recall-reason"
              label={t("سبب الاستدعاء")}
            >
              <input
                id="employee-live-v2-leave-recall-reason"
                className="dsv2-input"
                value={recallReason}
                disabled={readOnly || saving}
                placeholder={t("مثال: احتياج تشغيلي طارئ")}
                onChange={(event) =>
                  setRecallReason(
                    event.target.value
                  )
                }
              />
            </DashboardFieldV2>
          </div>

          <WorkspaceNoticeV2
            title={
              recallLeave
                ? t("الإجازة السنوية المطابقة")
                : t("لا توجد إجازة مطابقة")
            }
            description={
              recallLeave
                ? tr(
                    `من ${fmtIsoDate(recallLeave.startDate)} إلى ${fmtIsoDate(recallLeave.endDate)}. سيتم استرجاع يوم واحد فقط.`,
                    `From ${fmtIsoDate(recallLeave.startDate)} to ${fmtIsoDate(recallLeave.endDate)}. Only one day will be restored.`
                  )
                : tr(
                    `اختر تاريخًا داخل إجازة سنوية معتمدة. ${nearbyApprovedAnnualLeavesDescription}`,
                    `Choose a date inside an approved annual leave. ${nearbyApprovedAnnualLeavesDescription}`
                  )
            }
            tone={
              recallLeave
                ? "neutral"
                : "gold"
            }
          />

          <button
            type="button"
            className="dsv2-btn dsv2-btn--success"
            disabled={
              readOnly ||
              saving ||
              !recallLeave
            }
            onClick={() => void submitRecall()}
          >
            {t("تسجيل الاستدعاء")}
          </button>
        </WorkspaceCardV2>

        <WorkspaceCardV2
          title={t("تكليف بالعمل في يوم الراحة")}
          description={t("يفتح البصمة والحجز لهذا اليوم فقط ولا يحول يوم الراحة الأصلي إلى يوم دوام دائم.")}
        >
          <div className="dsv2-ew-form-grid dsv2-ew-form-grid--2">
            <DashboardFieldV2
              id="employee-live-v2-weekly-rest-work-date"
              label={t("يوم الراحة")}
            >
              <DashboardDatePickerV2
                id="employee-live-v2-weekly-rest-work-date"
                value={restDate}
                disabled={readOnly || saving}
                onChange={setRestDate}
              />
            </DashboardFieldV2>

            <DashboardFieldV2
              id="employee-live-v2-weekly-rest-work-reason"
              label={t("سبب التكليف")}
            >
              <input
                id="employee-live-v2-weekly-rest-work-reason"
                className="dsv2-input"
                value={restReason}
                disabled={readOnly || saving}
                placeholder={t("مثال: ضغط حجوزات طارئ")}
                onChange={(event) =>
                  setRestReason(
                    event.target.value
                  )
                }
              />
            </DashboardFieldV2>

            <DashboardFieldV2
              id="employee-live-v2-weekly-rest-work-start"
              label={t("بداية العمل")}
            >
              <DashboardTimePickerV2
                id="employee-live-v2-weekly-rest-work-start"
                value={restStartTime}
                clock="12h"
                disabled={readOnly || saving}
                onChange={setRestStartTime}
              />
            </DashboardFieldV2>

            <DashboardFieldV2
              id="employee-live-v2-weekly-rest-work-end"
              label={t("نهاية العمل")}
            >
              <DashboardTimePickerV2
                id="employee-live-v2-weekly-rest-work-end"
                value={restEndTime}
                clock="12h"
                disabled={readOnly || saving}
                onChange={setRestEndTime}
              />
            </DashboardFieldV2>
          </div>

          <WorkspaceNoticeV2
            title={t("الراحة الأسبوعية الأصلية محفوظة")}
            description={t("بعد اكتمال الحضور الفعلي يُسجل استحقاق الراحة التعويضية في رصيد مستقل، ولا يضاف إلى رصيد الإجازة السنوية.")}
            tone="neutral"
          />

          <button
            type="button"
            className="dsv2-btn dsv2-btn--secondary"
            disabled={readOnly || saving}
            onClick={() =>
              void submitWeeklyRestWork()
            }
          >
            {t("تسجيل تكليف يوم الراحة")}
          </button>
        </WorkspaceCardV2>
      </div>

      <div className="dsv2-ew-grid dsv2-ew-grid--2">
        <WorkspaceCardV2
          title={t("استدعاءات الإجازة السنوية")}
          description={t("الاستدعاءات الفعالة المسجلة على الأيام السنوية.")}
        >
          <WorkspaceTableV2
            headers={[
              "التاريخ",
              "السبب",
              "الحالة",
              "إجراء",
            ]}
            rows={activeRecalls.map(
              (recall) => [
                fmtIsoDate(
                  recall.recallDate
                ),
                recall.reason || "—",
                <WorkspaceStatusBadgeV2
                  key={`${recall.id}-status`}
                  tone="success"
                >
                  {t(statusLabel(
                    recall.status
                  ))}
                </WorkspaceStatusBadgeV2>,
                <button
                  key={`${recall.id}-cancel`}
                  type="button"
                  className="dsv2-btn dsv2-btn--danger dsv2-btn--sm"
                  disabled={readOnly || saving}
                  onClick={() =>
                    void cancelRecall(
                      recall
                    )
                  }
                >
                  {t("إلغاء")}
                </button>,
              ]
            )}
            emptyText={
              loading
                ? t("جاري التحميل...")
                : "لا توجد استدعاءات فعالة."
            }
          />
        </WorkspaceCardV2>

        <WorkspaceCardV2
          title={t("تكليفات أيام الراحة")}
          description={t("آخر تكليفات العمل المسجلة على أيام الراحة الأسبوعية.")}
        >
          <WorkspaceTableV2
            headers={[
              "التاريخ",
              "الوقت",
              "الحالة",
              "إجراء",
            ]}
            rows={assignments.map(
              (assignment) => [
                fmtIsoDate(
                  assignment.restDate
                ),
                `${formatTime12Hour(assignment.startTime, language)} – ${formatTime12Hour(assignment.endTime, language)}`,
                <WorkspaceStatusBadgeV2
                  key={`${assignment.id}-status`}
                  tone={
                    assignment.status ===
                    "completed"
                      ? "success"
                      : assignment.status ===
                        "cancelled"
                      ? "danger"
                      : "gold"
                  }
                >
                  {t(statusLabel(
                    assignment.status
                  ))}
                </WorkspaceStatusBadgeV2>,
                assignment.status ===
                "assigned" ? (
                  <button
                    key={`${assignment.id}-cancel`}
                    type="button"
                    className="dsv2-btn dsv2-btn--danger dsv2-btn--sm"
                    disabled={readOnly || saving}
                    onClick={() =>
                      void cancelAssignment(
                        assignment
                      )
                    }
                  >
                    {t("إلغاء")}
                  </button>
                ) : (
                  "—"
                ),
              ]
            )}
            emptyText={
              loading
                ? t("جاري التحميل...")
                : "لا توجد تكليفات مسجلة."
            }
          />
        </WorkspaceCardV2>
      </div>
    </>
  );
}
