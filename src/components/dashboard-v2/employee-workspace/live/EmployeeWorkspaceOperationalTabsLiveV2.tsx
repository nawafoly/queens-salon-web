import DashboardNumberInputV2 from "../../DashboardNumberInputV2";
import { useEffect, useState, type ReactNode } from "react";
import type { AttendanceSpecialDay } from "../../../../helpers/hr/attendanceCalendarData";
import { compactAttendanceStatus } from "../../../../helpers/hr/compactAttendanceStatus";

import {
  DashboardDrawerV2,
  DashboardDatePickerV2,
  DashboardFieldV2,
  DashboardSelectV2,
  DashboardSkeletonV2,
} from "../../index";
import {
  WorkspaceCardV2,
  WorkspaceHelpButtonV2,
  WorkspaceHelpDrawerV2,
  WorkspaceMetricV2,
  WorkspaceNoticeV2,
  WorkspaceStatusBadgeV2,
  type WorkspaceHelpTopicV2,
  WorkspaceSwitchV2,
  WorkspaceTableV2,
  WorkspaceTabHeaderV2,
} from "../EmployeeWorkspacePrimitivesV2";
import { useEmployeeLanguage } from "../../../../pages/dashboardEmployees/employeeLanguage";

function cleanText(value: unknown) {
  return String(value || "").trim();
}

function formatNumber(value: unknown) {
  const number = Number(value || 0);
  return Number.isFinite(number) ? number.toLocaleString("ar-SA-u-nu-latn") : "0";
}

function positivePayrollAmount(value: unknown) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function formatPayrollMoney(value: unknown) {
  const amount = Number(value || 0);
  const safe = Number.isFinite(amount) ? amount : 0;
  return `${safe.toLocaleString("ar-SA-u-nu-latn", { maximumFractionDigits: 2 })} ر.س`;
}

function safeMonthKey(value: string) {
  const clean = cleanText(value);
  return /^\d{4}-\d{2}$/.test(clean) ? clean : new Date().toISOString().slice(0, 7);
}

function safeDateKey(value: unknown) {
  const clean = cleanText(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(clean) ? clean : "";
}

function getLocalDateKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

const AR_WEEKDAY_SHORT = ["ح", "ن", "ث", "ر", "خ", "ج", "س"];
const AR_MONTH_NAMES = [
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
];

function shiftMonthKey(monthKey: string, offset: number) {
  const normalized = safeMonthKey(monthKey);
  const year = Number(normalized.slice(0, 4));
  const monthIndex = Number(normalized.slice(5, 7)) - 1;
  const date = new Date(Date.UTC(year, monthIndex + offset, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

function formatMonthLabel(monthKey: string) {
  const normalized = safeMonthKey(monthKey);
  const year = normalized.slice(0, 4);
  const monthIndex = Number(normalized.slice(5, 7)) - 1;
  return `${AR_MONTH_NAMES[monthIndex] || normalized} ${year}`;
}

function buildMonthOptions(monthKey: string) {
  const normalized = safeMonthKey(monthKey);
  const values = Array.from({ length: 16 }, (_, index) => shiftMonthKey(normalized, 3 - index));
  return values.map((value) => ({
    value,
    label: formatMonthLabel(value),
  }));
}

function monthKeyFromDate(value: unknown) {
  const date = safeDateKey(value);
  return date ? date.slice(0, 7) : "";
}

function clampMonthKeyToEmployment(monthKey: string, startDate: unknown, endDate: unknown) {
  const normalized = safeMonthKey(monthKey);
  const todayMonth = getLocalDateKey().slice(0, 7);
  const minMonth = monthKeyFromDate(startDate);
  const maxMonth = monthKeyFromDate(endDate) || todayMonth;
  if (minMonth && normalized < minMonth) return minMonth;
  if (maxMonth && normalized > maxMonth) return maxMonth;
  return normalized;
}

function firstServiceDateForMonth(monthKey: string, startDate: unknown, endDate: unknown) {
  const normalized = safeMonthKey(monthKey);
  const start = safeDateKey(startDate);
  const end = safeDateKey(endDate);
  const first = `${normalized}-01`;
  const last = `${normalized}-${String(daysInMonthKey(normalized)).padStart(2, "0")}`;
  const boundedStart = start && start > first ? start : first;
  const boundedEnd = end && end < last ? end : last;
  return boundedStart <= boundedEnd ? boundedStart : boundedStart;
}

function daysInMonthKey(monthKey: string) {
  const normalized = safeMonthKey(monthKey);
  return new Date(
    Number(normalized.slice(0, 4)),
    Number(normalized.slice(5, 7)),
    0
  ).getDate();
}

function coerceDateToMonth(dateKey: string, monthKey: string) {
  const normalized = safeMonthKey(monthKey);
  const cleanDate = cleanText(dateKey);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(cleanDate)
    ? Number(cleanDate.slice(8, 10))
    : 1;
  const safeDay = Math.min(Math.max(day || 1, 1), daysInMonthKey(normalized));
  return `${normalized}-${String(safeDay).padStart(2, "0")}`;
}

type AttendanceCalendarDayLiveV2 = {
  date: string;
  dayNumber: number;
  status: string;
  timeLabel: string;
  employmentState: "in_service" | "pre_employment" | "post_employment";
  interactive: boolean;
  row?: EmployeeAttendanceRowLiveV2;
  specialDay?: AttendanceSpecialDay;
};

function formatAttendanceTime(value: unknown) {
  const clean = cleanText(value);
  if (!clean) return "";
  if (/^\d{2}:\d{2}/.test(clean)) return clean.slice(0, 5);
  const date = new Date(clean);
  if (Number.isNaN(date.getTime())) return clean;
  return new Intl.DateTimeFormat("ar-SA-u-nu-latn", {
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

function formatAttendanceDate(value: unknown) {
  const clean = cleanText(value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return clean || "-";
  const [year, month, day] = clean.split("-");
  return new Intl.DateTimeFormat("ar-SA-u-nu-latn", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(new Date(Number(year), Number(month) - 1, Number(day)));
}

function attendanceRowStatus(row?: EmployeeAttendanceRowLiveV2 | null) {
  if (!row) return "";
  if (row.evidenceIssue) return "غير مكتمل";
  const type = cleanText(row.type).toLowerCase();
  const rawStatus = cleanText(row.status).toLowerCase();
  if (type === "leave") return "إجازة";
  if (type === "absent" || row.absentFullDay || rawStatus === "absent") return "غياب";
  if (rawStatus === "partial" || rawStatus === "incomplete") return "غير مكتمل";

  const late = Number(row.lateMinutes || 0) > 0;
  const early = Number(row.earlyLeaveMinutes || 0) > 0;
  const missing = Number(row.missingMinutes || 0) > 0;
  const issues = [
    late ? "تأخير" : "",
    early ? "خروج مبكر" : "",
    missing ? "نقص ساعات" : "",
  ].filter(Boolean);

  if (issues.length) return issues.join(" / ");
  if (cleanText(row.checkInAtClient || row.checkOutAtClient)) return "حضور";
  if (rawStatus === "checked_in" || rawStatus === "checked_out") return "حضور";
  return cleanText(row.status) || "حضور";
}

function attendanceStatusTone(status: string): "default" | "gold" | "success" | "danger" {
  if (status === "حضور") return "success";
  if (status.startsWith("استئذان")) return "gold";
  if (status.includes("نقص ساعات") && !status.includes("تأخير") && !status.includes("غياب")) return "gold";
  if (status.includes("تأخير") || status.includes("خروج مبكر")) return "gold";
  if (status.includes("نقص ساعات")) return "gold";
  if (status === "غياب") return "danger";
  return "default";
}

function attendanceSurfaceTone(status: string): "neutral" | "gold" | "success" | "danger" {
  const tone = attendanceStatusTone(status);
  if (tone === "default") return "neutral";
  return tone;
}

function attendanceReviewText(status: string, row?: EmployeeAttendanceRowLiveV2 | null) {
  if (row?.evidenceIssue === "duplicate") return "بصمات متعددة — يجب مراجعة السجل قبل اعتماد الراتب";
  if (row?.evidenceIssue === "late_checkout") return "الانصراف بعد انتهاء مهلة الدوام — يلزم مراجعة البصمة";
  if (row?.evidenceIssue === "invalid_duration") return "مدة حضور غير صالحة — يلزم مراجعة البصمة";
  if (status === "غياب") return "يحتاج مراجعة";
  if (status === "غير مكتمل") return "لم تُسجّل بصمة الخروج — يجب مراجعة السجل قبل اعتماد الراتب";
  if (status.includes("تأخير") || status.includes("خروج مبكر") || status.includes("نقص ساعات")) {
    const details = [
      Number(row?.lateMinutes || 0) > 0 ? `تأخير ${formatNumber(row?.lateMinutes)} دقيقة` : "",
      Number(row?.earlyLeaveMinutes || 0) > 0 ? `خروج مبكر ${formatNumber(row?.earlyLeaveMinutes)} دقيقة` : "",
      Number(row?.missingMinutes || 0) > 0 ? `نقص ساعات ${formatNumber(row?.missingMinutes)} دقيقة` : "",
    ].filter(Boolean);
    return details.join(" • ");
  }
  if (status === "راحة") return "راحة معتمدة";
  if (status === "إجازة أسبوعية") return "إجازة أسبوعية حسب الجدول";
  if (status === "راحة أسبوعية") return "راحة أسبوعية حسب جدول الدوام";
  if (status === "راحة أسبوعية مؤقتة") return "راحة أسبوعية منقولة مؤقتًا لهذا اليوم";
  if (status === "يوم راحة استثنائي") return "يوم مغلق باستثناء معتمد";
  if (status === "عمل استثنائي في يوم الراحة") return "تكليف عمل مع إبقاء أصل اليوم راحة أسبوعية";
  if (status === "راحة / يوم استثنائي") return "راحة بسبب استثناء اليوم";
  if (status.startsWith("استئذان")) return "استئذان معتمد — الفترة فقط محجوبة";
  if (status === "إجازة") return "إجازة معتمدة";
  if (status === "حضور") return "مكتمل ومطابق";
  return "لا توجد بيانات";
}

function attendanceCalendarLeaveType(day: AttendanceCalendarDayLiveV2) {
  const kind = day.specialDay?.kind;
  if (kind === "weekly_off") return "weekly_rest";
  if (kind !== "leave") return "";

  const type = cleanText(day.specialDay?.type).toLowerCase();
  if (type === "weekly_rest_substitute_use") return "compensatory";
  if (type === "annual") return "annual";
  if (type === "unpaid") return "exceptional";
  if (type === "emergency") return "emergency";
  if (type === "sick") return "sick";
  return "";
}

function attendanceCalendarLeaveLabel(day: AttendanceCalendarDayLiveV2) {
  switch (attendanceCalendarLeaveType(day)) {
    case "weekly_rest": return "راحة أسبوعية";
    case "compensatory": return "إجازة تعويضية";
    case "annual": return "إجازة سنوية";
    case "exceptional": return "إجازة استثنائية";
    case "emergency": return "إجازة اضطرارية";
    case "sick": return "إجازة مرضية";
    default: return "";
  }
}

function attendanceCalendarDisplayStatus(day: AttendanceCalendarDayLiveV2) {
  if (day.employmentState === "pre_employment") return "قبل المباشرة";
  if (day.employmentState === "post_employment") return "بعد انتهاء الخدمة";
  const visualState = attendanceCalendarVisualState(day);

  // MALIKAT_REST_ASSIGNMENT_CALENDAR_V1
  if (visualState === "rest_assignment") {
    return day.specialDay?.label || "تكليف يوم الراحة";
  }
  if (visualState === "rest_work") return "دوام في راحة أسبوعية";
  if (visualState === "partial") return "غير مكتمل";
  if (visualState === "absent") return "غياب";
  if (visualState === "exempt") return "معفى من البصمة";

  const leaveType = attendanceCalendarLeaveType(day);
  const leaveLabel =
    leaveType === "weekly_rest" ? "راحة أسبوعية" :
    leaveType === "compensatory" ? "إجازة تعويضية" :
    leaveType === "annual" ? "إجازة سنوية" :
    leaveType === "exceptional" ? "إجازة استثنائية" :
    leaveType === "emergency" ? "إجازة اضطرارية" :
    leaveType === "sick" ? "إجازة مرضية" : "";
  const hasPunch = Boolean(day.row?.checkInAtClient || day.row?.checkOutAtClient);
  if (leaveLabel && hasPunch) return "دوام في " + leaveLabel;
  if (leaveLabel) return leaveLabel;
  return day.status;
}

/**
 * Compact seven-column month view only. Full statuses, time ranges and leave
 * details remain accessible in the selected-day card and day-detail drawer.
 * Status is derived from the same canonical day record as desktop.
 */
function attendanceCalendarVisualState(day: AttendanceCalendarDayLiveV2) {
  if (!day.interactive) return "outside_service";

  const kind = day.specialDay?.kind;
  const status = day.status;
  const hasIn = Boolean(day.row?.checkInAtClient);
  const hasOut = Boolean(day.row?.checkOutAtClient);

  if (kind === "leave" || status === "إجازة") return "leave";
  if (status === "غياب") return "absent";

  if (kind === "weekly_off" || kind === "weekly_rest_work") {
    if (day.row?.weeklyRestTone === "rest-work") return "rest_work";
    if (day.row?.weeklyRestTone === "partial" || hasIn || hasOut) {
      return "partial";
    }
    return kind === "weekly_off" ? "rest" : "rest_assignment";
  }

  if (kind === "rest" || kind === "exception_off") return "rest";

  if (status === "معفى من البصمة") return "exempt";
  if (status === "غير مكتمل") return "partial";
  if (status.includes("نقص ساعات")) return "shortage";

  if (status.includes("تأخير") || status.includes("خروج مبكر")) {
    return "late";
  }

  if (status === "حضور") return "present";
  if (kind === "partial_leave") return "leave";

  return "neutral";
}

function attendanceCalendarCompactStatus(day: AttendanceCalendarDayLiveV2) {
  if (attendanceCalendarVisualState(day) === "rest_assignment") {
    return "تكليف";
  }
  return compactAttendanceStatus(
    attendanceCalendarDisplayStatus(day),
    day.interactive,
    day.specialDay?.kind === "partial_leave"
  );
}

function attendancePartialLeaveInterval(specialDay?: AttendanceSpecialDay | null) {
  if (specialDay?.kind !== "partial_leave") return "";
  return [specialDay.partialStartTime, specialDay.partialEndTime].filter(Boolean).join(" – ");
}

function attendanceCalendarTimeLabel(input: {
  status: string;
  specialDay?: AttendanceSpecialDay;
  checkIn: string;
  checkOut: string;
}) {
  if (input.status === "\u0642\u0628\u0644 \u0627\u0644\u0645\u0628\u0627\u0634\u0631\u0629") return "\u0644\u0627 \u064a\u062f\u062e\u0644 \u0636\u0645\u0646 \u0627\u0644\u062d\u0636\u0648\u0631 \u0623\u0648 \u0627\u0644\u063a\u064a\u0627\u0628";
  if (input.status === "\u0628\u0639\u062f \u0627\u0646\u062a\u0647\u0627\u0621 \u0627\u0644\u062e\u062f\u0645\u0629") return "\u062e\u0627\u0631\u062c \u0641\u062a\u0631\u0629 \u0627\u0644\u0639\u0645\u0644";

  const punchLabel = [input.checkIn, input.checkOut]
    .filter(Boolean)
    .join(" – ");

  if (punchLabel) return punchLabel;

  const specialKind = input.specialDay?.kind;
  if (specialKind === "leave") return "إجازة معتمدة — لا تتطلب بصمة";
  if (specialKind === "rest") return "راحة معتمدة — لا تتطلب بصمة";
  if (specialKind === "weekly_off") return "راحة أسبوعية — لا تتطلب بصمة";
  if (specialKind === "exception_off") return "يوم مغلق — لا تتطلب بصمة";
  if (input.status === "معفى من البصمة") return "لا يتطلب تسجيل بصمة";
  if (input.status === "غياب") return "لم تسجل بصمة دخول أو خروج";
  if (input.status === "غير مصنف") return "لا توجد بيانات بصمة أو حالة معتمدة";

  return "لا توجد بيانات بصمة";
}
function buildAttendanceCalendar(
  monthKey: string,
  rows: EmployeeAttendanceRowLiveV2[],
  approvedLeaveDateKeys: readonly string[],
  absenceDateKeys: readonly string[],
  scheduledWorkDateKeys: readonly string[],
  specialDays: readonly AttendanceSpecialDay[] = [],
  employmentStartDate = "",
  employmentEndDate = ""
): AttendanceCalendarDayLiveV2[] {
  const normalized =
    safeMonthKey(monthKey);

  const todayKey =
    getLocalDateKey();

  const year =
    Number(
      normalized.slice(0, 4)
    );

  const month =
    Number(
      normalized.slice(5, 7)
    );

  const daysInMonth =
    new Date(
      year,
      month,
      0
    ).getDate();

  const leaveDates =
    new Set(
      approvedLeaveDateKeys
        .map(cleanText)
        .filter(Boolean)
    );

  const absenceDates =
    new Set(
      absenceDateKeys
        .map(cleanText)
        .filter(Boolean)
    );

  const workDates =
    new Set(
      scheduledWorkDateKeys
        .map(cleanText)
        .filter(Boolean)
    );

  const specialByDate =
    new Map(
      specialDays
        .map(
          (day) =>
            [
              cleanText(
                day.date
              ),
              day,
            ] as const
        )
        .filter(
          ([date]) =>
            Boolean(date)
        )
    );

  const byDate =
    new Map<
      string,
      EmployeeAttendanceRowLiveV2
    >();

  rows.forEach((row) => {
    const date =
      cleanText(
        row.date
      );

    if (date) {
      byDate.set(
        date,
        row
      );
    }
  });

  return Array.from(
    {
      length:
        daysInMonth,
    },
    (_, index) => {
      const dayNumber =
        index + 1;

      const date =
        `${normalized}-${String(
          dayNumber
        ).padStart(
          2,
          "0"
        )}`;

      const row =
        byDate.get(
          date
        );

      const startDate =
        safeDateKey(
          employmentStartDate
        );

      const endDate =
        safeDateKey(
          employmentEndDate
        );

      if (
        startDate &&
        date < startDate
      ) {
        return {
          date,
          dayNumber,
          row,
          employmentState: "pre_employment",
          interactive: false,
          status: "\u0642\u0628\u0644 \u0627\u0644\u0645\u0628\u0627\u0634\u0631\u0629",
          timeLabel: "\u0644\u0627 \u064a\u062f\u062e\u0644 \u0636\u0645\u0646 \u0627\u0644\u062d\u0636\u0648\u0631 \u0623\u0648 \u0627\u0644\u063a\u064a\u0627\u0628",
        };
      }

      if (
        endDate &&
        date > endDate
      ) {
        return {
          date,
          dayNumber,
          row,
          employmentState: "post_employment",
          interactive: false,
          status: "\u0628\u0639\u062f \u0627\u0646\u062a\u0647\u0627\u0621 \u0627\u0644\u062e\u062f\u0645\u0629",
          timeLabel: "\u062e\u0627\u0631\u062c \u0641\u062a\u0631\u0629 \u0627\u0644\u0639\u0645\u0644",
        };
      }

      const checkIn =
        formatAttendanceTime(
          row?.checkInAtClient
        );

      const checkOut =
        formatAttendanceTime(
          row?.checkOutAtClient
        );

      const hasPunch =
        Boolean(
          checkIn ||
          checkOut
        );

      const hasScheduledWork =
        workDates.has(
          date
        );

      const hasLeave =
        leaveDates.has(
          date
        );

      const hasAbsence =
        absenceDates.has(
          date
        );

      const specialDay =
        specialByDate.get(
          date
        );

      const rowStatus =
        attendanceRowStatus(
          row
        );

      const reliableRowStatus =
        rowStatus &&
        (
          hasPunch ||
          [
            "غياب",
            "إجازة",
            "غير مكتمل",
            "تأخير",
            "خروج مبكر",
            "نقص ساعات",
            "تأخير / نقص ساعات",
            "تأخير / خروج مبكر",
            "خروج مبكر / نقص ساعات",
            "تأخير / خروج مبكر / نقص ساعات",
          ].includes(
            rowStatus
          )
        )
          ? rowStatus
          : "";

      const isPastScheduledNoPunch =
        hasScheduledWork &&
        date < todayKey &&
        !hasPunch &&
        !hasLeave &&
        !hasAbsence &&
        (
          !specialDay ||
          specialDay.kind ===
            "weekly_rest_work" ||
          specialDay.kind ===
            "partial_leave"
        );

      const status =
        specialDay?.kind === "weekly_rest_work" ||
        specialDay?.kind === "partial_leave"
          ? reliableRowStatus ||
            (
              hasAbsence ||
              isPastScheduledNoPunch
                ? "\u063a\u064a\u0627\u0628"
                : specialDay.label
            )
          : specialDay?.label ||
            (
              hasLeave
                ? "\u0625\u062c\u0627\u0632\u0629"
                : hasAbsence
                  ? "\u063a\u064a\u0627\u0628"
                  : reliableRowStatus ||
                    (
                      isPastScheduledNoPunch
                        ? "\u063a\u064a\u0627\u0628"
                        : "غير مصنف"
                    )
            );

      return {
        date,
        dayNumber,
        row,
        specialDay,
        employmentState: "in_service",
        interactive: true,
        status,
        timeLabel:
          attendanceCalendarTimeLabel({
            status,
            specialDay,
            checkIn,
            checkOut,
          }),
      };
    }
  );
}

type WorkingDayLiveV2 = {
  key: string;
  label: string;
  enabled: boolean;
  shiftTemplateId: string;
  shiftName?: string;
  start: string;
  end: string;
};

type ScheduleShiftTemplateLiveV2 = {
  id: string;
  name: string;
  startTime?: string | null;
  endTime?: string | null;
  lateGraceMinutes?: number | null;
  attendanceLockEnabled?: boolean | number | null;
  attendanceLockAfterMinutes?: number | null;
};

const EMPLOYEE_SCHEDULE_HELP_TOPICS = {
  overview: {
    title: "الدوام والشفتات",
    description: "شرح العلاقة بين قالب الشفت، أيام العمل، الراحة الأسبوعية، ونطاق الحضور.",
    purpose: "هذا التبويب يحدد الخطة الأسبوعية الفعلية للموظفة. أنت لا تكتب وقت الحضور والانصراف لكل يوم يدويًا؛ بل تختار قالب شفت جاهزًا يحتوي الوقت وسياسات التأخير وإغلاق البصمة، ثم توزعه على أيام العمل. كما تحدد من هنا أيام الراحة الأسبوعية والموقع الذي يسمح للموظفة بالبصمة منه.",
    useWhen: "تريد إنشاء جدول أسبوعي ثابت لموظفة جديدة، تغيير يوم راحتها، نقلها من شفت إلى شفت آخر، أو ربطها بفرع حضور محدد.",
    notFor: "إجازة سنوية أو مرضية، تغيير يوم واحد فقط، دوام رمضان المؤقت، أو إغلاق استثنائي؛ هذه الحالات تُدار من الإجازات أو الاستثناءات.",
    example: {
      title: "موظفة تعمل ستة أيام",
      situation: "الموظفة تعمل من السبت إلى الخميس على الشفت المسائي 3:00 م إلى 11:00 م، ويوم الجمعة راحة أسبوعية.",
      action: "فعّل أيام السبت إلى الخميس، اختر قالب «الشفت المسائي» لكل يوم، عطّل يوم الجمعة ليصبح راحة، ثم حدد تاريخ بدء التطبيق واحفظ.",
      result: "يعرف الحضور والراتب أن السبت إلى الخميس أيام عمل حسب سياسة الشفت المسائي، وأن الجمعة راحة أسبوعية لا تُحسب غيابًا ولا تحتاج بصمة.",
    },
    steps: [
      { title: "جهّز قالب الشفت", description: "أنشئ وقت البداية والنهاية وسياسة التأخير وإغلاق بصمة الحضور من قسم قوالب الشفتات." },
      { title: "وزّع الشفت", description: "اختر لكل يوم شفتًا جاهزًا أو حوّله إلى راحة أسبوعية." },
      { title: "حدد بداية التطبيق", description: "اختر التاريخ الذي يبدأ منه الجدول الجديد حتى لا يُطبق بأثر رجعي دون قصد." },
      { title: "احفظ ملف الموظفة", description: "راجع أيام العمل والراحة والنطاق ثم احفظ التغييرات." },
    ],
    important: "وقت الدوام وسياسات التأخير لا تُعدل من بطاقات الأيام؛ تُسحب دائمًا من قالب الشفت المختار.",
  },
  scheduleSettings: {
    title: "إعدادات الجدول",
    description: "تحديد تاريخ بدء الجدول وتوثيق سبب تغييره.",
    purpose: "يستخدم النظام تاريخ بدء التطبيق لمعرفة أي نسخة من جدول الموظفة كانت فعالة في كل يوم. هذا يمنع خلط الجدول الجديد بسجلات حضور قديمة، ويساعد عند مراجعة الرواتب أو معرفة سبب انتقال الموظفة من أيام أو شفتات سابقة إلى جدول جديد.",
    useWhen: "تنشئ أول جدول للموظفة، تغيّر يوم الراحة، تبدّل الشفت، أو تسجل تاريخًا رسميًا لانتهاء التوظيف.",
    notFor: "تعديل ساعات يوم واحد أو فترة مؤقتة؛ استخدم استثناءات الدوام بدل تغيير تاريخ الجدول الأساسي.",
    example: {
      title: "تغيير الجدول بداية الأسبوع القادم",
      situation: "الجدول الحالي مستمر حتى 9 أغسطس، ومن 10 أغسطس ستصبح الجمعة راحة ويُستخدم شفت جديد.",
      action: "اختر «تطبيق الجدول من: 10/08/2026» واكتب السبب «تغيير يوم الراحة والشفت». لا تستخدم تاريخًا أقدم من يوم التغيير الحقيقي.",
      result: "تبقى سجلات الأيام السابقة مرتبطة بالجدول القديم، ويبدأ الجدول الجديد فقط من 10 أغسطس، فتكون مراجعة الحضور والراتب واضحة.",
    },
    steps: [
      { title: "تطبيق الجدول من", description: "اختر أول يوم فعلي يبدأ فيه الجدول الجديد." },
      { title: "نهاية التوظيف", description: "استخدمها فقط عند وجود تاريخ رسمي لانتهاء عمل الموظفة؛ بعده لا يُتوقع دوام جديد." },
      { title: "سبب التغيير", description: "اكتب سببًا واضحًا مثل أول نسخة، تغيير شفت، نقل فرع، أو تعديل يوم الراحة." },
    ],
    important: "لا ترجع بتاريخ التطبيق إلى فترة رواتب مقفلة إلا بعد مراجعة الأثر؛ ذلك قد يغير تفسير الحضور القديم.",
  },
  attendanceZone: {
    title: "نطاق الحضور",
    description: "اختيار الموقع الجغرافي الذي يسمح للموظفة بتسجيل البصمة داخله.",
    purpose: "يربط هذا القسم الموظفة بفرع أو نطاق جغرافي معتمد. عند تسجيل الحضور يتحقق النظام من موقع الجهاز ودقة الموقع، ثم يقارنها بالنطاق المحدد. الغرض هو منع البصمة من المنزل أو من فرع غير مصرح به مع إبقاء سياسة الموقع واضحة لكل موظفة.",
    useWhen: "تعمل الموظفة في فرع محدد، انتقلت إلى فرع آخر، أو تريد تقييد بصمتها بموقع العمل المعتمد.",
    notFor: "تحديد أوقات الدوام أو أيام الراحة؛ النطاق يحدد مكان البصمة فقط ولا يحدد متى تعمل الموظفة.",
    example: {
      title: "موظفة في الفرع الرئيسي",
      situation: "الموظفة يجب أن تبصم فقط داخل نطاق الفرع الرئيسي المحدد في النظام.",
      action: "اضغط «تحديث النطاقات»، ثم اختر «الفرع الرئيسي» من قائمة نطاق الحضور واحفظ ملف الموظفة.",
      result: "تُقبل بصمتها داخل النطاق المعتمد حسب سياسة الدقة، وتُرفض محاولة البصمة من موقع خارج النطاق برسالة توضح السبب.",
    },
    steps: [
      { title: "حدّث النطاقات", description: "اجلب أحدث الفروع والمواقع المحفوظة قبل الاختيار." },
      { title: "اختر النطاق", description: "حدد الفرع أو الموقع الذي تعمل فيه الموظفة فعليًا." },
      { title: "احفظ واختبر", description: "احفظ الملف ثم اختبر البصمة من الموقع الصحيح للتأكد من ربط الموظفة بالنطاق." },
    ],
    important: "ترك النطاق بدون تحديد قد يجعل سياسة الموقع غير مخصصة لهذه الموظفة؛ لا تعتمد عليه إلا إذا كانت هذه هي السياسة المقصودة.",
  },
  operationalWeek: {
    title: "الأسبوع التشغيلي",
    description: "توزيع قوالب الشفتات والراحة الأسبوعية على أيام الأسبوع.",
    purpose: "هذا القسم يجيب عن سؤالين لكل يوم: هل هذا اليوم يوم عمل أم راحة أسبوعية؟ وإذا كان يوم عمل، فما قالب الشفت الذي يحكم وقته وسياساته؟ عند اختيار القالب يسحب النظام وقت البداية والنهاية وفترة سماح التأخير وإغلاق بصمة الحضور تلقائيًا.",
    useWhen: "تريد تحديد جدول ثابت يتكرر أسبوعيًا، مثل ستة أيام عمل ويوم راحة، أو شفت صباحي في بعض الأيام ومسائي في أيام أخرى.",
    notFor: "إجازة فعلية، تدريب ليوم واحد، مناسبة خاصة، أو تعديل ساعات فترة محددة؛ هذه استثناءات وليست جزءًا من الأسبوع الثابت.",
    example: {
      title: "شفتان خلال الأسبوع",
      situation: "السبت إلى الثلاثاء شفت مسائي، الأربعاء والخميس شفت صباحي، والجمعة راحة أسبوعية.",
      action: "فعّل أيام السبت إلى الخميس، اختر الشفت المناسب لكل مجموعة أيام، وعطّل الجمعة. استخدم «نسخ الشفت لكل أيام العمل» فقط عندما تريد نفس الشفت لبقية الأيام المفتوحة.",
      result: "يطبق النظام الشفت الصحيح لكل يوم، ويحسب الجمعة راحة أسبوعية، بينما أي إجازة أو استثناء لاحق يتقدم على هذا الجدول خلال مدته فقط.",
    },
    steps: [
      { title: "حدد يوم العمل", description: "فعّل اليوم إذا كانت الموظفة مطالبة بالدوام، أو عطّله ليصبح راحة أسبوعية." },
      { title: "اختر الشفت", description: "في يوم العمل اختر قالب الشفت؛ ستظهر أسفله معاينة الوقت وسياسة الحضور." },
      { title: "انسخ عند الحاجة", description: "استخدم النسخ عندما تكون جميع أيام العمل على الشفت نفسه لتقليل التكرار." },
      { title: "راجع قبل الحفظ", description: "تأكد من عدد أيام العمل والراحة وعدم وجود يوم عمل بدون شفت." },
    ],
    important: "الإجازة السنوية أو المرضية لا تُسجل هنا. تعطيل اليوم هنا يعني راحة أسبوعية ثابتة تتكرر كل أسبوع.",
  },
} satisfies Record<string, WorkspaceHelpTopicV2>;

export type EmployeeScheduleTabLiveV2Props = {
  readOnly: boolean;
  loading: boolean;
  employmentEndDate: string;
  useCustomWorkingHours: boolean;
  workingDays: WorkingDayLiveV2[];
  shiftTemplates: ScheduleShiftTemplateLiveV2[];
  shiftTemplatesLoading?: boolean;
  shiftTemplatesError?: string;
  attendanceZones: Array<{ id: string; name?: string; label?: string }>;
  attendanceZonesLoading: boolean;
  selectedAttendanceZoneId: string;
  scheduleEffectiveFrom: string;
  scheduleChangeReason: string;
  onEmploymentEndDateChange: (value: string) => void;
  onUseCustomWorkingHoursChange: (value: boolean) => void;
  onWorkingDayChange: (dayKey: string, patch: Partial<WorkingDayLiveV2>) => void;
  onCopyWorkingDayToAll: (dayKey: string) => void;
  onSelectedAttendanceZoneIdChange: (value: string) => void;
  onScheduleEffectiveFromChange: (value: string) => void;
  onScheduleChangeReasonChange: (value: string) => void;
  onReloadAttendanceZones: () => void;
};

export function EmployeeScheduleTabLiveV2({
  readOnly,
  loading,
  employmentEndDate,
  workingDays,
  shiftTemplates,
  shiftTemplatesLoading = false,
  shiftTemplatesError = "",
  attendanceZones,
  attendanceZonesLoading,
  selectedAttendanceZoneId,
  scheduleEffectiveFrom,
  scheduleChangeReason,
  onEmploymentEndDateChange,
  onUseCustomWorkingHoursChange,
  onWorkingDayChange,
  onCopyWorkingDayToAll,
  onSelectedAttendanceZoneIdChange,
  onScheduleEffectiveFromChange,
  onScheduleChangeReasonChange,
  onReloadAttendanceZones,
}: EmployeeScheduleTabLiveV2Props) {
  const { language, t, tr } = useEmployeeLanguage();
  const [helpTopic, setHelpTopic] = useState<WorkspaceHelpTopicV2 | null>(null);
  const openDays = workingDays.filter((day) => day.enabled).length;
  const closedDays = workingDays.length - openDays;
  const templateOptions = shiftTemplates.map((template) => ({
    value: template.id,
    label: `${template.name} — ${cleanText(template.startTime) || "--:--"} ${language === "en" ? "to" : "إلى"} ${cleanText(template.endTime) || "--:--"}`,
  }));

  return (
    <div className="dsv2-ew-tab-panel">
      <WorkspaceTabHeaderV2
        title="جدول الدوام الأسبوعي"
        description="اختر لكل يوم قالب شفت أو راحة أسبوعية. أوقات وسياسات الدوام تُسحب تلقائيًا من القالب الموجود في نفس الصفحة."
        badge={
          <div className="dsv2-cluster">
            <WorkspaceStatusBadgeV2 tone="success">{tr("مرتبط بالشفتات", "Linked to shifts")}</WorkspaceStatusBadgeV2>
            <WorkspaceHelpButtonV2 label="شرح الدوام والشفتات" onClick={() => setHelpTopic(EMPLOYEE_SCHEDULE_HELP_TOPICS.overview)} />
          </div>
        }
      />

      <div className="dsv2-ew-metrics">
        <WorkspaceMetricV2 label={t("أيام العمل")} value={openDays} tone="success" />
        <WorkspaceMetricV2 label="أيام الراحة الأسبوعية" value={closedDays} tone={closedDays ? "gold" : "neutral"} />
        <WorkspaceMetricV2 label="قوالب الشفتات" value={shiftTemplates.length} tone={shiftTemplates.length ? "success" : "danger"} />
        <WorkspaceMetricV2 label="نطاق الحضور" value={selectedAttendanceZoneId ? "محدد" : "غير محدد"} tone={selectedAttendanceZoneId ? "success" : "danger"} />
      </div>

      <div className="dsv2-ew-grid dsv2-ew-grid--2">
        <WorkspaceCardV2
          title="إعدادات الجدول"
          description="تاريخ بدء التطبيق وسبب تغيير جدول الموظفة."
          actions={<WorkspaceHelpButtonV2 label="شرح إعدادات الجدول" onClick={() => setHelpTopic(EMPLOYEE_SCHEDULE_HELP_TOPICS.scheduleSettings)} />}
        >
          <WorkspaceNoticeV2
            title="الشفت هو مصدر الوقت والسياسة"
            description="لا يمكن تعديل بداية أو نهاية الدوام من جدول الأسبوع. عدّل قالب الشفت من قسم قوالب الشفتات في نفس الصفحة، أو استخدم استثناءً ليوم محدد."
            tone="neutral"
          />

          <div className="dsv2-ew-form-grid dsv2-ew-form-grid--2">
            <DashboardFieldV2 id="employee-live-v2-schedule-effective-from" label="تطبيق الجدول من">
              <DashboardDatePickerV2
                id="employee-live-v2-schedule-effective-from"
                value={scheduleEffectiveFrom}
                disabled={readOnly}
                clearable
                onChange={onScheduleEffectiveFromChange}
              />
            </DashboardFieldV2>
            <DashboardFieldV2 id="employee-live-v2-employment-end" label="تاريخ نهاية التوظيف">
              <DashboardDatePickerV2
                id="employee-live-v2-employment-end"
                value={employmentEndDate}
                disabled={readOnly}
                clearable
                onChange={onEmploymentEndDateChange}
              />
            </DashboardFieldV2>
          </div>

          <DashboardFieldV2 id="employee-live-v2-schedule-reason" label="سبب تغيير الجدول">
            <textarea
              id="employee-live-v2-schedule-reason"
              className="dsv2-textarea"
              rows={3}
              value={scheduleChangeReason}
              disabled={readOnly}
              onChange={(event) => onScheduleChangeReasonChange(event.target.value)}
            />
          </DashboardFieldV2>
        </WorkspaceCardV2>

        <WorkspaceCardV2
          title="نطاق الحضور"
          description="اختيار موقع أو نطاق يسمح بالبصمة."
          actions={
            <>
              <WorkspaceHelpButtonV2 label="شرح نطاق الحضور" onClick={() => setHelpTopic(EMPLOYEE_SCHEDULE_HELP_TOPICS.attendanceZone)} />
              <button type="button" className="dsv2-btn dsv2-btn--secondary dsv2-btn--sm" disabled={attendanceZonesLoading} onClick={onReloadAttendanceZones}>
                {t("تحديث النطاقات")}
              </button>
            </>
          }
        >
          <DashboardFieldV2 id="employee-live-v2-attendance-zone" label="نطاق الحضور">
            <DashboardSelectV2
              id="employee-live-v2-attendance-zone"
              value={selectedAttendanceZoneId || ""}
              disabled={readOnly || attendanceZonesLoading}
              placeholder={attendanceZonesLoading ? t("جاري التحميل") : t("اختر النطاق")}
              options={[
                { value: "", label: t("بدون نطاق محدد") },
                ...attendanceZones.map((zone) => ({
                  value: zone.id,
                  label: cleanText(zone.name || zone.label || zone.id),
                })),
              ]}
              onChange={onSelectedAttendanceZoneIdChange}
            />
          </DashboardFieldV2>

          {!selectedAttendanceZoneId ? (
            <WorkspaceNoticeV2
              title="لا يوجد نطاق حضور"
              description="تحديد النطاق يقلل أخطاء البصمة خارج الموقع."
              tone="gold"
            />
          ) : null}
        </WorkspaceCardV2>
      </div>

      <WorkspaceCardV2
        title="الأسبوع التشغيلي"
        description="لكل يوم: شفت من القوالب أو راحة أسبوعية."
        actions={<WorkspaceHelpButtonV2 label="شرح الأسبوع التشغيلي" onClick={() => setHelpTopic(EMPLOYEE_SCHEDULE_HELP_TOPICS.operationalWeek)} />}
      >
        {shiftTemplatesError ? (
          <WorkspaceNoticeV2
            title="تعذر تحميل قوالب الشفتات"
            description={shiftTemplatesError}
            tone="danger"
          />
        ) : !shiftTemplatesLoading && !shiftTemplates.length ? (
          <WorkspaceNoticeV2
            title="لا توجد قوالب شفتات"
            description="أنشئ قالب شفت واحدًا على الأقل من قسم قوالب الشفتات والاستثناءات الموجود أسفل هذه الصفحة، ثم ارجع لتوزيعه على أيام العمل."
            tone="danger"
          />
        ) : null}
        <div className="dsv2-ew-week-grid">
          {workingDays.map((day) => {
            const selectedTemplate = shiftTemplates.find((template) => template.id === day.shiftTemplateId) || null;
            return (
              <article key={day.key} className="dsv2-ew-week-card" data-open={day.enabled ? "true" : "false"}>
                <header>
                  <strong>{day.label}</strong>
                  <WorkspaceStatusBadgeV2 tone={day.enabled ? "success" : "gold"}>{day.enabled ? t("يوم عمل") : t("راحة أسبوعية")}</WorkspaceStatusBadgeV2>
                </header>
                <WorkspaceSwitchV2
                  checked={day.enabled}
                  disabled={readOnly}
                  label={t("يوم عمل")}
                  onChange={(checked) => {
                    onUseCustomWorkingHoursChange(true);
                    onWorkingDayChange(day.key, { enabled: checked });
                  }}
                />
                <DashboardFieldV2 id={`employee-live-v2-${day.key}-shift`} label={t("الشفت")}>
                  <DashboardSelectV2
                    id={`employee-live-v2-${day.key}-shift`}
                    value={day.shiftTemplateId}
                    options={templateOptions}
                    placeholder={shiftTemplatesLoading ? t("جاري تحميل الشفتات") : t("اختر الشفت")}
                    disabled={readOnly || !day.enabled || shiftTemplatesLoading || !shiftTemplates.length}
                    onChange={(shiftTemplateId) => {
                      const template = shiftTemplates.find((item) => item.id === shiftTemplateId);
                      onUseCustomWorkingHoursChange(true);
                      onWorkingDayChange(day.key, {
                        shiftTemplateId,
                        shiftName: template?.name || "",
                        start: cleanText(template?.startTime),
                        end: cleanText(template?.endTime),
                      });
                    }}
                  />
                </DashboardFieldV2>
                {day.enabled && selectedTemplate ? (
                  <WorkspaceNoticeV2
                    title={`${cleanText(selectedTemplate.startTime) || "--:--"} ${language === "en" ? "to" : "إلى"} ${cleanText(selectedTemplate.endTime) || "--:--"}`}
                    description={tr(`مرونة الحضور ${Number(selectedTemplate.lateGraceMinutes || 0)} دقيقة. ${selectedTemplate.attendanceLockEnabled ? `تُغلق بصمة الحضور بعد ${Number(selectedTemplate.attendanceLockAfterMinutes || 0)} دقيقة.` : "إغلاق البصمة غير مفعّل."}`, `Late grace ${Number(selectedTemplate.lateGraceMinutes || 0)} min. ${selectedTemplate.attendanceLockEnabled ? `Attendance locks after ${Number(selectedTemplate.attendanceLockAfterMinutes || 0)} min.` : "Attendance lock is disabled."}`)}
                    tone="neutral"
                  />
                ) : null}
                {day.enabled ? (
                  <button type="button" className="dsv2-btn dsv2-btn--secondary dsv2-btn--sm" disabled={readOnly || !day.shiftTemplateId} onClick={() => onCopyWorkingDayToAll(day.key)}>
                    {tr("نسخ الشفت لكل أيام العمل", "Copy shift to all working days")}
                  </button>
                ) : null}
              </article>
            );
          })}
        </div>
      </WorkspaceCardV2>

      <WorkspaceHelpDrawerV2
        open={Boolean(helpTopic)}
        topic={helpTopic}
        onClose={() => setHelpTopic(null)}
      />
    </div>
  );
}

export type EmployeeAttendanceShiftInfoLiveV2 = {
  dateKey?: string;
  lateGraceMinutes?: number | null;
  sourceLabel: string;
  sourceDetail?: string;
  timeLabel: string;
  statusLabel: string;
  tone?: "neutral" | "gold" | "success" | "danger" | "default";
};

export type EmployeeAttendanceRowLiveV2 = {
  weeklyRestTone?: "rest-work" | "partial" | null;
  date?: string;
  type?: string;
  status?: string;
  absentFullDay?: boolean;
  checkInAtClient?: string;
  checkOutAtClient?: string;
  lateMinutes?: number;
  pendingCompensationMinutes?: number;
  earlyLeaveMinutes?: number;
  missingMinutes?: number;
  shiftName?: string;
  shiftSourceLabel?: string;
  shiftStatusLabel?: string;
  scheduledStartTime?: string;
  scheduledEndTime?: string;
  lateGraceMinutes?: number;
  earlyLeaveGraceMinutes?: number;
  notes?: string;
  recordCount?: number;
  punchEvents?: { type: string; time: string; zone: string }[];
  evidenceIssue?: "duplicate" | "invalid_duration" | "late_checkout" | null;
  workZoneName?: string;
};

export type EmployeeAttendanceTabLiveV2Props = {
  readOnly: boolean;
  loading: boolean;
  error?: string;
  rows: EmployeeAttendanceRowLiveV2[];
  renderPunchReview?: (date: string) => ReactNode;
  monthKey: string;
  selectedDate: string;
  employmentStartDate?: string;
  employmentEndDate?: string;
  approvedLeaveDateKeys?: string[];
  absenceDateKeys?: string[];
  exemptDateKeys?: string[];
  scheduledWorkDateKeys?: string[];
  specialDays?: AttendanceSpecialDay[];
  effectiveShiftInfo?: EmployeeAttendanceShiftInfoLiveV2 | null;
  canEdit: boolean;
  canDelete: boolean;
  canCreateEmergencyLeave?: boolean;
  canCancelLeave?: boolean;
  onMonthChange: (value: string) => void;
  onSelectedDateChange: (value: string) => void;
  onReload: () => void;
  onEditPunch: (dateKey: string) => void;
  onDeletePunch: (dateKey: string) => void;
  onCreateEmergencyLeave?: (dateKey: string) => void;
  onCancelLeave?: (dateKey: string) => void;
};

export function EmployeeAttendanceTabLiveV2({
  readOnly,
  loading,
  error = "",
  rows,
  renderPunchReview,
  monthKey,
  selectedDate,
  employmentStartDate = "",
  employmentEndDate = "",
  approvedLeaveDateKeys = [],
  absenceDateKeys = [],
  exemptDateKeys = [],
  scheduledWorkDateKeys = [],
  specialDays = [],
  effectiveShiftInfo = null,
  canEdit,
  canDelete,
  canCreateEmergencyLeave = false,
  canCancelLeave = false,
  onMonthChange,
  onSelectedDateChange,
  onReload,
  onEditPunch,
  onDeletePunch,
  onCreateEmergencyLeave,
  onCancelLeave,
}: EmployeeAttendanceTabLiveV2Props) {
  const { language, t, tr } = useEmployeeLanguage();
  const [detailDrawerDate, setDetailDrawerDate] = useState("");
  const normalizedMonth = clampMonthKeyToEmployment(monthKey, employmentStartDate, employmentEndDate);
  const todayKey = getLocalDateKey();
  const firstSelectableDate = firstServiceDateForMonth(normalizedMonth, employmentStartDate, employmentEndDate);
  const cleanSelectedDate = safeDateKey(selectedDate);
  const activeSelectedDate = cleanSelectedDate.startsWith(normalizedMonth) &&
    (!safeDateKey(employmentStartDate) || cleanSelectedDate >= safeDateKey(employmentStartDate)) &&
    (!safeDateKey(employmentEndDate) || cleanSelectedDate <= safeDateKey(employmentEndDate))
    ? cleanSelectedDate
    : firstSelectableDate;
  useEffect(() => {
    if (normalizedMonth !== safeMonthKey(monthKey)) {
      onMonthChange(normalizedMonth);
      onSelectedDateChange(firstSelectableDate);
      setDetailDrawerDate("");
      return;
    }
    if (activeSelectedDate !== cleanText(selectedDate)) {
      onSelectedDateChange(activeSelectedDate);
    }
  }, [activeSelectedDate, firstSelectableDate, monthKey, normalizedMonth, onMonthChange, onSelectedDateChange, selectedDate]);
  const normalizedRows = rows.filter((row) => cleanText(row.date).startsWith(normalizedMonth));
  const monthLeaveDates =
    approvedLeaveDateKeys.filter(
      (date) =>
        cleanText(date)
          .startsWith(
            normalizedMonth
          )
    );

  const monthAbsenceDates =
    absenceDateKeys.filter(
      (date) =>
        cleanText(date)
          .startsWith(
            normalizedMonth
          )
    );

  const canInferScheduledAbsence =
    !loading &&
    !cleanText(error);

  const monthScheduledWorkDates =
    canInferScheduledAbsence
      ? scheduledWorkDateKeys.filter(
          (date) =>
            cleanText(date)
              .startsWith(
                normalizedMonth
              )
        )
      : [];

  const monthSpecialDays =
    specialDays.filter(
      (day) =>
        cleanText(
          day.date
        ).startsWith(
          normalizedMonth
        )
    );

  const exemptionDates = new Set(exemptDateKeys);
  const explicitAbsenceDates = new Set(monthAbsenceDates);
  const explicitLeaveDates = new Set(monthLeaveDates);

  const calendarDays =
    buildAttendanceCalendar(
      normalizedMonth,
      normalizedRows,
      monthLeaveDates,
      monthAbsenceDates,
      monthScheduledWorkDates.filter(
        date => !exemptionDates.has(date)
      ),
      monthSpecialDays,
      employmentStartDate,
      employmentEndDate
    ).map(day => {
      if (
        loading ||
        cleanText(error) ||
        !day.interactive ||
        !exemptionDates.has(day.date) ||
        explicitAbsenceDates.has(day.date) ||
        explicitLeaveDates.has(day.date) ||
        day.specialDay ||
        cleanText(day.row?.checkInAtClient) ||
        cleanText(day.row?.checkOutAtClient)
      ) {
        return day;
      }

      return {
        ...day,
        status: "معفى من البصمة",
        timeLabel: tr(
          "لا يتطلب تسجيل بصمة",
          "Attendance not required"
        ),
      };
    });

  const selectedDay = calendarDays.find((day) => day.date === activeSelectedDate) || null;
  const selectedRow = selectedDay?.row || null;
  const selectedGrace = selectedRow?.lateGraceMinutes ??
    (effectiveShiftInfo?.dateKey === activeSelectedDate
      ? effectiveShiftInfo?.lateGraceMinutes
      : null);
  const selectedSpecialDay = selectedDay?.specialDay || null;
  const selectedStatus = selectedDay?.status && selectedDay.status !== "—"
    ? attendanceCalendarDisplayStatus(selectedDay)
    : selectedRow
      ? attendanceRowStatus(selectedRow)
      : "لا يوجد";
  const selectedHasApprovedLeave = approvedLeaveDateKeys.includes(activeSelectedDate) || selectedSpecialDay?.kind === "leave" || selectedSpecialDay?.kind === "rest" || selectedSpecialDay?.kind === "partial_leave";
  const selectedHasPunch = Boolean(selectedRow?.checkInAtClient || selectedRow?.checkOutAtClient);
  const effectiveShiftTone: "neutral" | "gold" | "success" | "danger" | "dark" =
    !effectiveShiftInfo?.tone || effectiveShiftInfo.tone === "default" ? "neutral" : effectiveShiftInfo.tone;
  const selectedShiftWindow = selectedRow?.scheduledStartTime || selectedRow?.scheduledEndTime
    ? `${selectedRow?.scheduledStartTime || "-"} - ${selectedRow?.scheduledEndTime || "-"}`
    : cleanText(effectiveShiftInfo?.timeLabel);
  const selectedShiftSource = cleanText(selectedRow?.shiftSourceLabel || effectiveShiftInfo?.sourceLabel);
  const selectedShiftStatus = cleanText(selectedRow?.shiftStatusLabel || effectiveShiftInfo?.statusLabel);
  const presentRows = rows.filter((row) => cleanText(row.checkInAtClient || row.checkOutAtClient)).length;
  const lateTotal = rows.reduce((sum, row) => sum + Number(row.lateMinutes || 0), 0);
  const leaveDays = calendarDays.filter((day) => day.status === "إجازة" || day.status === "راحة" || day.status === "إجازة أسبوعية" || day.status === "راحة / يوم استثنائي").length;
  const monthOptions = buildMonthOptions(normalizedMonth)
    .filter((option) => option.value === clampMonthKeyToEmployment(option.value, employmentStartDate, employmentEndDate))
    .map((option) => ({
      ...option,
      label: language === "en"
        ? new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${option.value}-01T00:00:00.000Z`))
        : option.label,
    }));
  const serviceStartDate = safeDateKey(employmentStartDate);
  const serviceEndDate = safeDateKey(employmentEndDate);
  const serviceBoundaryLoadedCount = serviceStartDate || serviceEndDate ? 1 : 0;
  const loadedDataCount =
    normalizedRows.length +
    monthLeaveDates.length +
    monthScheduledWorkDates.length +
    monthSpecialDays.length +
    serviceBoundaryLoadedCount;
  const viewState: "loading" | "error" | "empty" | "data" = loading && !loadedDataCount
    ? "loading"
    : cleanText(error) && !loadedDataCount
      ? "error"
      : loadedDataCount
        ? "data"
        : "empty";
  const badgeTone = viewState === "error"
    ? "danger"
    : viewState === "loading"
      ? "gold"
      : viewState === "empty"
        ? "default"
        : "success";
  const badgeLabel = viewState === "loading"
    ? "تحميل"
    : viewState === "error"
      ? "تعذر التحميل"
      : viewState === "empty"
        ? "لا توجد سجلات"
      : "بيانات محملة";
  const drawerDate = cleanText(detailDrawerDate) || activeSelectedDate;
  const drawerDay = calendarDays.find((day) => day.date === drawerDate) || null;
  const drawerRow = drawerDay?.row || null;
  const drawerGrace = drawerRow?.lateGraceMinutes ??
    (effectiveShiftInfo?.dateKey === drawerDate
      ? effectiveShiftInfo?.lateGraceMinutes
      : null);
  const drawerStatus = drawerDay?.status && drawerDay.status !== "—"
    ? attendanceCalendarDisplayStatus(drawerDay)
    : drawerRow
      ? attendanceRowStatus(drawerRow)
      : "لا يوجد";
  const drawerShiftWindow = drawerRow?.scheduledStartTime || drawerRow?.scheduledEndTime
    ? `${drawerRow?.scheduledStartTime || "-"} - ${drawerRow?.scheduledEndTime || "-"}`
    : drawerDate === activeSelectedDate ? cleanText(effectiveShiftInfo?.timeLabel) : "";
  const drawerShiftSource = cleanText(drawerRow?.shiftSourceLabel || (drawerDate === activeSelectedDate ? effectiveShiftInfo?.sourceLabel : ""));
  const drawerShiftStatus = cleanText(drawerRow?.shiftStatusLabel || (drawerDate === activeSelectedDate ? effectiveShiftInfo?.statusLabel : ""));
  const handleMonthChange = (nextMonthKey: string) => {
    const normalizedNextMonth = clampMonthKeyToEmployment(nextMonthKey, employmentStartDate, employmentEndDate);
    const serviceDefaultDate = firstServiceDateForMonth(normalizedNextMonth, employmentStartDate, employmentEndDate);
    const nextSelectedDate = normalizedNextMonth === todayKey.slice(0, 7) &&
      (!safeDateKey(employmentStartDate) || todayKey >= safeDateKey(employmentStartDate)) &&
      (!safeDateKey(employmentEndDate) || todayKey <= safeDateKey(employmentEndDate))
      ? todayKey
      : serviceDefaultDate;
    onMonthChange(normalizedNextMonth);
    onSelectedDateChange(nextSelectedDate);
    setDetailDrawerDate("");
  };
  const handleSelectedDateChange = (nextDate: string) => {
    const cleanDate = cleanText(nextDate);
    const day = calendarDays.find((item) => item.date === cleanDate);
    if (day && !day.interactive) return;
    if (/^\d{4}-\d{2}-\d{2}$/.test(cleanDate) && !cleanDate.startsWith(normalizedMonth)) {
      onMonthChange(clampMonthKeyToEmployment(cleanDate.slice(0, 7), employmentStartDate, employmentEndDate));
    }
    onSelectedDateChange(cleanDate);
  };
  const selectCalendarDay = (nextDate: string) => {
    handleSelectedDateChange(nextDate);
    // Keep the calendar compact on iPhone. A single tap reveals the existing
    // full canonical day card without requiring a second tap or a double click.
    if (typeof window !== "undefined" && window.matchMedia?.("(max-width: 767px)").matches) {
      window.requestAnimationFrame(() => {
        document.querySelector<HTMLElement>(".dsv2-ew-attendance-detail-card")?.scrollIntoView({
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
          block: "start",
        });
      });
    }
  };
  const openDayDetails = (nextDate: string) => {
    const cleanDate = cleanText(nextDate);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) return;
    const day = calendarDays.find((item) => item.date === cleanDate);
    if (day && !day.interactive) return;
    handleSelectedDateChange(cleanDate);
    setDetailDrawerDate(cleanDate);
  };
  const todayTargetDate =
    (!safeDateKey(employmentStartDate) || todayKey >= safeDateKey(employmentStartDate)) &&
    (!safeDateKey(employmentEndDate) || todayKey <= safeDateKey(employmentEndDate))
      ? todayKey
      : firstSelectableDate;
  const goToToday = () => handleSelectedDateChange(todayTargetDate);
  const openTodayDetails = () => openDayDetails(todayTargetDate);
  const closeDetailDrawer = () => setDetailDrawerDate("");

  return (
    <div className="dsv2-ew-tab-panel">
      <WorkspaceTabHeaderV2
        title="الحضور"
        description="عرض وتعديل سجل الحضور من مكوّن V2 مستقل."
        badge={<WorkspaceStatusBadgeV2 tone={badgeTone}>{t(badgeLabel)}</WorkspaceStatusBadgeV2>}
      />

      <div className="dsv2-ew-metrics">
        <WorkspaceMetricV2 label="أيام الشهر" value={calendarDays.length} />
        <WorkspaceMetricV2 label="أيام عليها بصمة" value={presentRows} tone="success" />
        <WorkspaceMetricV2 label="دقائق التأخير" value={lateTotal} tone={lateTotal ? "gold" : "neutral"} />
        <WorkspaceMetricV2 label="أيام الإجازة" value={leaveDays} tone={leaveDays ? "gold" : "neutral"} />
      </div>

      {cleanText(error) && loadedDataCount ? (
        <WorkspaceNoticeV2
          title="تعذر تحديث سجل الحضور"
          description={t(error)}
          tone="danger"
          action={<button type="button" className="dsv2-btn dsv2-btn--secondary dsv2-btn--sm" disabled={loading} onClick={onReload}>{t("إعادة المحاولة")}</button>}
        />
      ) : null}

      {serviceStartDate ? (
        <WorkspaceNoticeV2
          title={tr(
            `فترة الخدمة المعروضة تبدأ من ${formatAttendanceDate(serviceStartDate)}`,
            `Displayed service period starts on ${formatAttendanceDate(serviceStartDate)}`
          )}
          description={serviceEndDate
            ? tr(
                `الأيام السابقة لتاريخ المباشرة والأيام بعد ${formatAttendanceDate(serviceEndDate)} خارج نطاق الحضور والغياب.`,
                `Days before the employment start date and after ${formatAttendanceDate(serviceEndDate)} are outside attendance and absence calculations.`
              )
            : t("الأيام السابقة لتاريخ المباشرة لا تدخل في الحضور أو الغياب.")}
          tone="neutral"
        />
      ) : null}

      <WorkspaceCardV2
        title="فلتر الحضور"
        description="اختر الشهر، ثم اضغط على أي يوم من التقويم لعرض تفاصيله."
      >
        <div className="dsv2-ew-form-grid">
          <DashboardFieldV2 id="employee-live-v2-attendance-month" label={t("الشهر")}>
            <DashboardSelectV2
              id="employee-live-v2-attendance-month"
              value={normalizedMonth}
              disabled={readOnly || loading}
              options={monthOptions}
              onChange={handleMonthChange}
            />
          </DashboardFieldV2>
        </div>
      </WorkspaceCardV2>

      <WorkspaceCardV2
        title="الشفت المطبق اليوم"
        description="المصدر الفعلي حسب أولوية: إجازة، استثناء، شفت محدد، جدول الموظفة، ثم دوام الصالون."
      >
        <div className="dsv2-ew-metrics">
          <WorkspaceMetricV2 label="المصدر" value={effectiveShiftInfo?.sourceLabel ? t(effectiveShiftInfo.sourceLabel) : t("غير محدد")} note={effectiveShiftInfo?.sourceDetail ? t(effectiveShiftInfo.sourceDetail) : t("يتم تحديده تلقائياً من البيانات")} tone={effectiveShiftTone} />
          <WorkspaceMetricV2 label="الوقت الفعلي" value={effectiveShiftInfo?.timeLabel || "-"} tone="dark" />
          <WorkspaceMetricV2 label="الحالة" value={effectiveShiftInfo?.statusLabel ? t(effectiveShiftInfo.statusLabel) : t("غير محدد")} tone={effectiveShiftTone} />
        </div>
      </WorkspaceCardV2>

      {viewState === "loading" ? (
        <WorkspaceCardV2 title="جاري تحميل الحضور" description="يتم تحميل سجلات الحضور الفعلية لهذا الشهر.">
          <article className="dsv2-ew-skeleton" aria-label={t("جاري تحميل سجل حضور الموظفة")}>
            <DashboardSkeletonV2 variant="title" width="46%" />
            <DashboardSkeletonV2 lines={3} />
            <DashboardSkeletonV2 variant="block" height={140} />
          </article>
        </WorkspaceCardV2>
      ) : viewState === "error" ? (
        <WorkspaceNoticeV2
          title="تعذر تحميل سجل الحضور"
          description={error ? t(error) : t("تعذر تحميل سجل حضور الموظفة. أعد المحاولة بعد التحقق من الاتصال.")}
          tone="danger"
          action={<button type="button" className="dsv2-btn dsv2-btn--danger dsv2-btn--sm" disabled={loading} onClick={onReload}>{t("إعادة المحاولة")}</button>}
        />
      ) : viewState === "empty" ? (
        <WorkspaceCardV2
          title={tr(`تقويم ${formatMonthLabel(normalizedMonth)}`, `Calendar — ${monthOptions.find((option) => option.value === normalizedMonth)?.label || normalizedMonth}`)}
          description="لا توجد بصمات أو إجازات معتمدة في الشهر المحدد."
          actions={
            <div className="dsv2-cluster">
              <button type="button" className="dsv2-btn dsv2-btn--secondary dsv2-btn--sm" disabled={loading} onClick={goToToday} onDoubleClick={openTodayDetails}>{tr("اليوم", "Today")}</button>
              <button type="button" className="dsv2-btn dsv2-btn--secondary dsv2-btn--sm" disabled={loading} onClick={onReload}>{t("تحديث")}</button>
            </div>
          }
          className="dsv2-ew-attendance-calendar-card"
        >
          <div className="dsv2-ew-inline-empty dsv2-ew-inline-empty--large">
            <strong>{t("لا توجد سجلات لهذا الشهر")}</strong>
            <span>{t("ستظهر البصمات والإجازات تلقائياً عند توفرها من نظام الحضور.")}</span>
          </div>
        </WorkspaceCardV2>
      ) : null}

      {viewState === "data" ? (
        <>
          <div className="dsv2-ew-attendance-board">
            <WorkspaceCardV2
              title={tr(`تقويم ${formatMonthLabel(normalizedMonth)}`, `Calendar — ${monthOptions.find((option) => option.value === normalizedMonth)?.label || normalizedMonth}`)}
              description="اضغطي على أي يوم مسجل لفتح تفاصيله."
              actions={
                <div className="dsv2-cluster">
                  <button type="button" className="dsv2-btn dsv2-btn--secondary dsv2-btn--sm" disabled={loading} onClick={goToToday} onDoubleClick={openTodayDetails}>{tr("اليوم", "Today")}</button>
                  <button type="button" className="dsv2-btn dsv2-btn--secondary dsv2-btn--sm" disabled={loading} onClick={onReload}>{t("تحديث")}</button>
                </div>
              }
              className="dsv2-ew-attendance-calendar-card"
            >
              <div className="dsv2-ew-calendar-legend" aria-label={t("دليل ألوان التقويم")}>
                <span data-status="حضور" data-attendance-state="present"><i />{t("الحضور")}</span>
                <span data-status="تأخير" data-attendance-state="late"><i />{t("تأخير")}</span>
                <span data-status="نقص ساعات" data-attendance-state="shortage"><i />{t("نقص ساعات")}</span>
                <span data-status="غير مكتمل" data-attendance-state="partial"><i />{t("غير مكتمل")}</span>
                <span data-status="غياب" data-attendance-state="absent"><i />{t("غياب")}</span>
                <span data-attendance-state="exempt"><i />{t("معفى من البصمة")}</span>
                <span data-attendance-state="rest_assignment"><i />{tr("تكليف", "Assigned")}</span>
                <span data-status="دوام في راحة أسبوعية" data-attendance-state="rest_work"><i />{t("دوام في راحة")}</span>
                <span data-leave-type="weekly_rest" data-attendance-state="rest"><i />{t("راحة أسبوعية")}</span>
                <span data-leave-type="compensatory" data-attendance-state="leave"><i />{t("إجازة تعويضية")}</span>
                <span data-leave-type="annual" data-attendance-state="leave"><i />{t("إجازة سنوية")}</span>
                <span data-leave-type="exceptional" data-attendance-state="leave"><i />{t("إجازة استثنائية")}</span>
              </div>
              <p className="dsv2-ew-calendar-mobile-hint">
                {tr("اختاري تاريخًا لعرض الحالة والبصمات والتفاصيل كاملة أسفل التقويم.", "Select a date to see full attendance details below the calendar.")}
              </p>
              <div className="dsv2-ew-calendar-head" aria-hidden="true">
                {(language === "en" ? ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] : AR_WEEKDAY_SHORT).map((day) => <span key={day}>{day}</span>)}
              </div>
              <div className="dsv2-ew-calendar dsv2-ew-attendance-month-grid">
                {calendarDays.map((day) => (
                  <button
                    key={day.date}
                    type="button"
                    className="dsv2-ew-calendar__day"
                    data-status={day.status}
                    data-attendance-state={attendanceCalendarVisualState(day)}
                    style={
                      day.status === "معفى من البصمة"
                        ? {
                            backgroundColor: "#ede9fe",
                            borderColor: "#8b5cf6",
                            color: "#5b21b6",
                          }
                        : undefined
                    }
                    data-employment-state={day.employmentState}
                    aria-disabled={!day.interactive}
                    disabled={!day.interactive}
                    data-special={day.specialDay?.kind || ""}
                    data-leave-type={attendanceCalendarLeaveType(day)}
                    data-selected={activeSelectedDate === day.date ? "true" : "false"}
                    data-today={todayKey === day.date ? "true" : "false"}
                    aria-label={tr(
                      `${formatAttendanceDate(day.date)}: ${attendanceCalendarDisplayStatus(day)}، ${day.timeLabel}${attendancePartialLeaveInterval(day.specialDay) ? `، ${attendancePartialLeaveInterval(day.specialDay)}` : ""}`,
                      `${day.date}: ${t(attendanceCalendarDisplayStatus(day))}, ${day.timeLabel}${attendancePartialLeaveInterval(day.specialDay) ? `, ${attendancePartialLeaveInterval(day.specialDay)}` : ""}`
                    )}
                    onClick={() => day.interactive && selectCalendarDay(day.date)}
                    onDoubleClick={() => day.interactive && openDayDetails(day.date)}
                  >
                    <strong>{day.dayNumber}</strong>
                    <span className="dsv2-ew-calendar__full-status">{attendanceCalendarDisplayStatus(day) ? t(attendanceCalendarDisplayStatus(day)) : "-"}</span>
                    <span className="dsv2-ew-calendar__mobile-summary" aria-hidden="true">
                      <i className="dsv2-ew-calendar__mobile-dot" />
                      <span>{t(attendanceCalendarCompactStatus(day))}</span>
                    </span>
                    {day.specialDay?.kind === "partial_leave" ? (
                      <em className="dsv2-ew-calendar__special">
                        {attendancePartialLeaveInterval(day.specialDay) || t("فترة الاستئذان")}
                      </em>
                    ) : day.specialDay && day.specialDay.label !== day.status ? (
                      <em className="dsv2-ew-calendar__special">{t(day.specialDay.label)}</em>
                    ) : null}
                    <small>{day.timeLabel}</small>
                  </button>
                ))}
              </div>
            </WorkspaceCardV2>

            <WorkspaceCardV2
              title="تفاصيل اليوم المحدد"
              description={formatAttendanceDate(activeSelectedDate)}
              className="dsv2-ew-attendance-detail-card"
            >
              <div className="dsv2-ew-day-detail">
                <div className="dsv2-ew-day-detail__status">
                  <span>{t(attendanceReviewText(selectedStatus, selectedRow))}</span>
                  <WorkspaceStatusBadgeV2 tone={attendanceStatusTone(selectedStatus)}>
                    {selectedStatus === "معفى من البصمة"
                      ? tr("معفى من البصمة", "Attendance exempt")
                      : t(selectedStatus)}
                  </WorkspaceStatusBadgeV2>
                  {selectedSpecialDay && selectedSpecialDay.label !== selectedStatus ? (
                    <WorkspaceStatusBadgeV2 tone="gold">
                      {t(selectedSpecialDay.label)}
                    </WorkspaceStatusBadgeV2>
                  ) : null}
                </div>

                <dl className="dsv2-ew-day-fields">
                  {selectedSpecialDay?.kind === "partial_leave" ? (
                    <div>
                      <dt>{t("فترة الاستئذان")}</dt>
                      <dd dir="ltr">{attendancePartialLeaveInterval(selectedSpecialDay) || "-"}</dd>
                    </div>
                  ) : null}
                  <div>
                    <dt>{t("وقت الدخول")}</dt>
                    <dd>{formatAttendanceTime(selectedRow?.checkInAtClient) || "-"}</dd>
                  </div>
                  <div>
                    <dt>{t("وقت الخروج")}</dt>
                    <dd>{formatAttendanceTime(selectedRow?.checkOutAtClient) || "-"}</dd>
                  </div>
                  <div>
                    <dt>{t("الشفت الفعلي")}</dt>
                    <dd>
                      {selectedShiftWindow || "-"}
                      {selectedRow?.shiftName ? ` · ${selectedRow.shiftName}` : ""}
                    </dd>
                  </div>
                  <div>
                    <dt>{t("مصدر الشفت")}</dt>
                    <dd>{selectedShiftSource || "-"}</dd>
                  </div>
                  <div>
                    <dt>{t("حالة الشفت")}</dt>
                    <dd>{selectedShiftStatus || "-"}</dd>
                  </div>
                  <div>
                    <dt>{t("سماحية التأخير")}</dt>
                    <dd>{typeof selectedGrace === "number" && Number.isFinite(selectedGrace) ? `${formatNumber(selectedGrace)} \u062f` : "-"}</dd>
                  </div>
                  <div>
                    <dt>{t("الموقع")}</dt>
                    <dd>{cleanText(selectedRow?.workZoneName) || "-"}</dd>
                  </div>
                  <div>
                    <dt>{t("السجلات")}</dt>
                    <dd>{selectedRow?.recordCount ? `${formatNumber(selectedRow.recordCount)} بصمة` : "-"}</dd>
                  </div>
                  <div>
                    <dt>{t("الملاحظات")}</dt>
                    <dd>{cleanText(selectedRow?.notes) || "-"}</dd>
                  </div>
                </dl>

                <div className="dsv2-ew-action-grid">
                  <button type="button" className="dsv2-btn dsv2-btn--primary" disabled={readOnly || !canEdit || !activeSelectedDate} onClick={() => activeSelectedDate && onEditPunch(activeSelectedDate)}>
                    {t("تعديل البصمة")}
                  </button>
                  <button type="button" className="dsv2-btn dsv2-btn--danger" disabled={readOnly || !canDelete || !selectedRow?.date || !selectedHasPunch} onClick={() => selectedRow?.date && selectedHasPunch && onDeletePunch(selectedRow.date)}>
                    {t("حذف البصمة")}
                  </button>
                  {selectedHasApprovedLeave ? (
                    <button type="button" className="dsv2-btn dsv2-btn--secondary" disabled={readOnly || !canCancelLeave || !activeSelectedDate} onClick={() => activeSelectedDate && onCancelLeave?.(activeSelectedDate)}>
                      {selectedSpecialDay?.kind === "partial_leave" ? t("إلغاء الاستئذان") : t("إلغاء الإجازة")}
                    </button>
                  ) : (
                    <button type="button" className="dsv2-btn dsv2-btn--secondary" disabled={readOnly || !canCreateEmergencyLeave || !activeSelectedDate || selectedHasPunch} onClick={() => activeSelectedDate && onCreateEmergencyLeave?.(activeSelectedDate)}>
                      {t("تسجيل إجازة أو استئذان")}
                    </button>
                  )}
                </div>
              </div>
            </WorkspaceCardV2>
          </div>

          <DashboardDrawerV2
            open={Boolean(detailDrawerDate)}
            onClose={closeDetailDrawer}
            title={t("تفاصيل يوم الحضور")}
            description={t("عرض البصمات والشفت والموقع والمراجعات.")}
            eyebrow={formatAttendanceDate(drawerDate)}
            size="md"
            side="end"
            tone={attendanceStatusTone(drawerStatus)}
            footer={
              <>
                <button type="button" className="dsv2-btn dsv2-btn--primary" disabled={readOnly || !canEdit || !drawerDate} onClick={() => drawerDate && onEditPunch(drawerDate)}>
                  {t("تعديل البصمة")}
                </button>
                <button
                  type="button"
                  className="dsv2-btn dsv2-btn--danger"
                  disabled={readOnly || !canDelete || !drawerDate || !(drawerRow?.checkInAtClient || drawerRow?.checkOutAtClient || Number(drawerRow?.recordCount || 0) > 0)}
                  onClick={() => drawerDate && onDeletePunch(drawerDate)}
                >
                  {t("حذف البصمة")}
                </button>
                {drawerDay?.specialDay?.kind === "partial_leave" || approvedLeaveDateKeys.includes(drawerDate) ? (
                  <button type="button" className="dsv2-btn dsv2-btn--secondary" disabled={readOnly || !canCancelLeave || !drawerDate} onClick={() => drawerDate && onCancelLeave?.(drawerDate)}>
                    {t("إلغاء الإجازة أو الاستئذان")}
                  </button>
                ) : (
                  <button type="button" className="dsv2-btn dsv2-btn--secondary" disabled={readOnly || !canCreateEmergencyLeave || !drawerDate || Boolean(drawerRow?.checkInAtClient || drawerRow?.checkOutAtClient)} onClick={() => drawerDate && onCreateEmergencyLeave?.(drawerDate)}>
                    {t("تسجيل إجازة أو استئذان")}
                  </button>
                )}
<button type="button" className="dsv2-btn dsv2-btn--secondary" onClick={closeDetailDrawer}>
                  {t("إغلاق")}
                </button>
              </>
            }
          >
            <div className="dsv2-ew-drawer-content">
              <div className="dsv2-ew-metrics">
                <WorkspaceMetricV2 label="الدخول" value={formatAttendanceTime(drawerRow?.checkInAtClient) || "-"} tone={attendanceSurfaceTone(drawerStatus)} />
                <WorkspaceMetricV2 label="الخروج" value={formatAttendanceTime(drawerRow?.checkOutAtClient) || "-"} tone={drawerRow?.evidenceIssue ? "gold" : drawerRow?.checkOutAtClient ? "success" : "neutral"} />
              </div>

              <WorkspaceTableV2
                headers={["الحدث", "الوقت", "المصدر", "الحالة"]}
                rows={drawerRow?.punchEvents?.length ? drawerRow.punchEvents.map(event => [
                  t(event.type === "check_in" ? "دخول" : event.type === "check_out" ? "خروج" : event.type),
                  event.time ? new Date(event.time).toLocaleString("ar-SA-u-nu-latn", { timeZone: "Asia/Riyadh", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "-",
                  event.zone || "-",
                  t(drawerRow.evidenceIssue ? "يحتاج مراجعة" : "مسجل"),
                ]) : [
                  [t("دخول"), formatAttendanceTime(drawerRow?.checkInAtClient) || "-", cleanText(drawerRow?.workZoneName) || "-", <WorkspaceStatusBadgeV2 key="in-status" tone={attendanceStatusTone(drawerStatus)}>{t(drawerStatus)}</WorkspaceStatusBadgeV2>],
                  [t("خروج"), formatAttendanceTime(drawerRow?.checkOutAtClient) || "-", cleanText(drawerRow?.workZoneName) || "-", <WorkspaceStatusBadgeV2 key="out-status" tone={drawerRow?.checkOutAtClient ? "success" : "default"}>{drawerRow?.checkOutAtClient ? t("مكتمل") : t("غير مسجل")}</WorkspaceStatusBadgeV2>],
                ]}
              />

              {detailDrawerDate && renderPunchReview?.(drawerDate)}

              <dl className="dsv2-ew-day-fields">
                {drawerDay?.specialDay?.kind === "partial_leave" ? (
                  <div>
                    <dt>{t("فترة الاستئذان")}</dt>
                    <dd dir="ltr">{attendancePartialLeaveInterval(drawerDay.specialDay) || "-"}</dd>
                  </div>
                ) : null}
                <div>
                  <dt>{t("الشفت الفعلي")}</dt>
                  <dd>
                    {drawerShiftWindow || "-"}
                    {drawerRow?.shiftName ? ` · ${drawerRow.shiftName}` : ""}
                  </dd>
                </div>
                <div>
                  <dt>{t("مصدر الشفت")}</dt>
                  <dd>{drawerShiftSource || "-"}</dd>
                </div>
                <div>
                  <dt>{t("حالة الشفت")}</dt>
                  <dd>{drawerShiftStatus || "-"}</dd>
                </div>
                <div>
                  <dt>{t("سماحية التأخير")}</dt>
                  <dd>{typeof drawerGrace === "number" && Number.isFinite(drawerGrace) ? `${formatNumber(drawerGrace)} \u062f` : "-"}</dd>
                </div>
                <div>
                  <dt>{t("الخروج المبكر")}</dt>
                  <dd>{t("يُحسب من أول دقيقة")}</dd>
                </div>
                <div>
                  <dt>{t("الموقع")}</dt>
                  <dd>{cleanText(drawerRow?.workZoneName) || "-"}</dd>
                </div>
                <div>
                  <dt>{t("السجلات")}</dt>
                  <dd>{drawerRow?.recordCount ? `${formatNumber(drawerRow.recordCount)} بصمة` : "-"}</dd>
                </div>
                <div>
                  <dt>{t("الملاحظات")}</dt>
                  <dd>{cleanText(drawerRow?.notes) || "-"}</dd>
                </div>
              </dl>

              <WorkspaceNoticeV2
                title="ملاحظة المراجعة"
                description={t(attendanceReviewText(drawerStatus, drawerRow))}
                tone={attendanceSurfaceTone(drawerStatus)}
              />
            </div>
          </DashboardDrawerV2>

          <WorkspaceCardV2 title="سجل الشهر" description="السجلات المحملة للموظفة في الشهر الحالي.">
            <WorkspaceTableV2
              headers={["اليوم", "الحالة", "الحضور", "الانصراف", "الشفت", "التأخير", "إجراء"]}
              rows={normalizedRows.map((row) => {
                const date = cleanText(row.date);
                return [
                  date || "-",
                  attendanceRowStatus(row) ? t(attendanceRowStatus(row)) : "-",
                  formatAttendanceTime(row.checkInAtClient) || "-",
                  formatAttendanceTime(row.checkOutAtClient) || "-",
                  [cleanText(row.shiftSourceLabel), cleanText(row.scheduledStartTime || row.scheduledEndTime ? `${row.scheduledStartTime || "-"} - ${row.scheduledEndTime || "-"}` : "")].filter(Boolean).join(" · ") || "-",
                  Number(row.lateMinutes || 0) ? `${formatNumber(row.lateMinutes)} د` : "-",
                  <div className="dsv2-cluster" key={`${date}-actions`}>
                    <button type="button" className="dsv2-btn dsv2-btn--secondary dsv2-btn--sm" disabled={readOnly || !canEdit || !date} onClick={() => onEditPunch(date)}>{t("تعديل")}</button>
                    <button type="button" className="dsv2-btn dsv2-btn--danger dsv2-btn--sm" disabled={readOnly || !canDelete || !date} onClick={() => onDeletePunch(date)}>{t("حذف")}</button>
                  </div>,
                ];
              })}
              emptyText="لا توجد سجلات حضور في هذا الشهر."
            />
          </WorkspaceCardV2>
        </>
      ) : null}
    </div>
  );
}

export type EmployeePayrollTabLiveV2Props = {
  readOnly: boolean;
  monthlySalary: string;
  housingAllowance: string;
  transportationAllowance: string;
  otherAllowances: string;
  socialInsuranceCategory: "" | "saudi_existing" | "saudi_new" | "gcc" | "non_saudi";
  socialInsuranceEffectiveFrom: string;
  socialInsuranceClassificationNote: string;
  gosiWageMode: "derived" | "override";
  gosiContributoryWageOverride: string;
  gosiContributoryWageOverrideReason: string;
  gccHomeCountryCode: string;
  workDays: string;
  dailyHours: string;
  monthlyHours: string;
  overtimeEnabled: boolean;
  overtimeMultiplier: string;
  deductionMethod: string;
  payrollEligible: boolean;
  onPayrollEligibleChange: (value: boolean) => void;
  attendancePayrollMode: "required" | "exempt";
  attendancePayrollExemptionReason: string;
  savingSettings: boolean;
  saveNotice: { tone: "success" | "danger"; text: string } | null;
  onMonthlySalaryChange: (value: string) => void;
  onHousingAllowanceChange: (value: string) => void;
  onTransportationAllowanceChange: (value: string) => void;
  onOtherAllowancesChange: (value: string) => void;
  onSocialInsuranceCategoryChange: (value: string) => void;
  onSocialInsuranceEffectiveFromChange: (value: string) => void;
  onSocialInsuranceClassificationNoteChange: (value: string) => void;
  onGosiWageModeChange: (value: string) => void;
  onGosiContributoryWageOverrideChange: (value: string) => void;
  onGosiContributoryWageOverrideReasonChange: (value: string) => void;
  onGccHomeCountryCodeChange: (value: string) => void;
  onWorkDaysChange: (value: string) => void;
  onDailyHoursChange: (value: string) => void;
  onMonthlyHoursChange: (value: string) => void;
  onOvertimeEnabledChange: (value: boolean) => void;
  onOvertimeMultiplierChange: (value: string) => void;
  onDeductionMethodChange: (value: string) => void;
  onAttendancePayrollModeChange: (
    value: "required" | "exempt"
  ) => void;
  onAttendancePayrollExemptionReasonChange: (
    value: string
  ) => void;
  onSaveSettings: () => void;
};

export function EmployeePayrollTabLiveV2({
  readOnly,
  monthlySalary,
  housingAllowance,
  transportationAllowance,
  otherAllowances,
  socialInsuranceCategory,
  socialInsuranceEffectiveFrom,
  socialInsuranceClassificationNote,
  gosiWageMode,
  gosiContributoryWageOverride,
  gosiContributoryWageOverrideReason,
  gccHomeCountryCode,
  workDays,
  dailyHours,
  monthlyHours,
  overtimeEnabled,
  overtimeMultiplier,
  deductionMethod,
  payrollEligible,
  onPayrollEligibleChange,
  attendancePayrollMode,
  attendancePayrollExemptionReason,
  savingSettings,
  saveNotice,
  onMonthlySalaryChange,
  onHousingAllowanceChange,
  onTransportationAllowanceChange,
  onOtherAllowancesChange,
  onSocialInsuranceCategoryChange,
  onSocialInsuranceEffectiveFromChange,
  onSocialInsuranceClassificationNoteChange,
  onGosiWageModeChange,
  onGosiContributoryWageOverrideChange,
  onGosiContributoryWageOverrideReasonChange,
  onGccHomeCountryCodeChange,
  onWorkDaysChange,
  onDailyHoursChange,
  onMonthlyHoursChange,
  onOvertimeEnabledChange,
  onOvertimeMultiplierChange,
  onDeductionMethodChange,
  onAttendancePayrollModeChange,
  onAttendancePayrollExemptionReasonChange,
  onSaveSettings,
}: EmployeePayrollTabLiveV2Props) {
  const { language, t } = useEmployeeLanguage();
  const contractedMonthlySalary =
    positivePayrollAmount(monthlySalary) +
    positivePayrollAmount(housingAllowance) +
    positivePayrollAmount(transportationAllowance) +
    positivePayrollAmount(otherAllowances);
  const gosiSetupIncomplete =
    !cleanText(socialInsuranceCategory) ||
    !cleanText(socialInsuranceEffectiveFrom) ||
    (gosiWageMode === "override" &&
      (positivePayrollAmount(gosiContributoryWageOverride) <= 0 ||
        !cleanText(gosiContributoryWageOverrideReason))) ||
    (socialInsuranceCategory === "gcc" && !cleanText(gccHomeCountryCode));

  return (
    <div className="dsv2-ew-tab-panel">
      <WorkspaceTabHeaderV2
        title="سجل الرواتب"
        description="هيكل الراتب، إعدادات الدوام، وتصنيف التأمينات التي يستخدمها مسير الرواتب."
        badge={<WorkspaceStatusBadgeV2 tone={overtimeEnabled ? "success" : "gold"}>{overtimeEnabled ? t("الإضافي مفعّل") : t("الإضافي متوقف")}</WorkspaceStatusBadgeV2>}
      />

      <div className="dsv2-cluster">
        <button
          type="button"
          className="dsv2-btn dsv2-btn--primary"
          disabled={readOnly || savingSettings}
          onClick={onSaveSettings}
        >
          {savingSettings ? t("جاري الحفظ...") : t("حفظ إعدادات الراتب والتأمينات")}
        </button>
      </div>

      {saveNotice ? (
        <div
          role={saveNotice.tone === "danger" ? "alert" : "status"}
          aria-live={saveNotice.tone === "danger" ? "assertive" : "polite"}
          className={`dsv2-ew-payroll-save-feedback dsv2-ew-payroll-save-feedback--${saveNotice.tone}`}
        >
          {t(saveNotice.text)}
        </div>
      ) : savingSettings ? (
        <div className="dsv2-ew-payroll-save-feedback" role="status" aria-live="polite">
          {t("جاري حفظ إعدادات الراتب والتأمينات...")}
        </div>
      ) : null}

      <WorkspaceCardV2 title="الخضوع لنظام الرواتب" description="مستقل عن البصمة وصلاحيات الحساب. تبقى الرواتب المعتمدة والمدفوعة محفوظة.">
        <DashboardFieldV2 id="employee-payroll-eligibility" label={t("أهلية الرواتب")}>
          <DashboardSelectV2 id="employee-payroll-eligibility" value={payrollEligible ? "enabled" : "disabled"} disabled={readOnly || savingSettings} options={[{value: "enabled", label: t("خاضع للرواتب")}, {value: "disabled", label: t("غير خاضع للرواتب") }]} onChange={value => onPayrollEligibleChange(value === "enabled")} />
        </DashboardFieldV2>
      </WorkspaceCardV2>
      <WorkspaceCardV2
        title="هيكل الراتب والدوام"
        description="الراتب الأساسي والبدلات محفوظة كعناصر مستقلة؛ إجمالي الراتب التعاقدي يُحسب تلقائيًا من مجموعها."
      >
        <div className="dsv2-ew-form-grid dsv2-ew-form-grid--3">
          <DashboardFieldV2 id="employee-live-v2-salary" label={t("الراتب الأساسي")}>
            <DashboardNumberInputV2 id="employee-live-v2-salary" className="dsv2-input" min="0" value={monthlySalary} disabled={readOnly} onChange={(event) => onMonthlySalaryChange(event.target.value)} />
          </DashboardFieldV2>
          <DashboardFieldV2 id="employee-live-v2-housing-allowance" label={t("بدل السكن")}>
            <DashboardNumberInputV2 id="employee-live-v2-housing-allowance" className="dsv2-input" min="0" value={housingAllowance} disabled={readOnly} onChange={(event) => onHousingAllowanceChange(event.target.value)} />
          </DashboardFieldV2>
          <DashboardFieldV2 id="employee-live-v2-transportation-allowance" label={t("بدل النقل")}>
            <DashboardNumberInputV2 id="employee-live-v2-transportation-allowance" className="dsv2-input" min="0" value={transportationAllowance} disabled={readOnly} onChange={(event) => onTransportationAllowanceChange(event.target.value)} />
          </DashboardFieldV2>
          <DashboardFieldV2 id="employee-live-v2-other-allowances" label={t("بدلات أخرى")}>
            <DashboardNumberInputV2 id="employee-live-v2-other-allowances" className="dsv2-input" min="0" value={otherAllowances} disabled={readOnly} onChange={(event) => onOtherAllowancesChange(event.target.value)} />
          </DashboardFieldV2>
          <DashboardFieldV2 id="employee-live-v2-work-days" label={t("أيام الاحتساب المالي الشهرية")}>
            <DashboardNumberInputV2 id="employee-live-v2-work-days" className="dsv2-input" min="0" value={workDays} disabled={readOnly} onChange={(event) => onWorkDaysChange(event.target.value)} />
          </DashboardFieldV2>
          <DashboardFieldV2 id="employee-live-v2-daily-hours" label={t("ساعات اليوم")}>
            <DashboardNumberInputV2 id="employee-live-v2-daily-hours" className="dsv2-input" min="0" value={dailyHours} disabled={readOnly} onChange={(event) => onDailyHoursChange(event.target.value)} />
          </DashboardFieldV2>
          <DashboardFieldV2 id="employee-live-v2-monthly-hours" label={t("ساعات الشهر")}>
            <DashboardNumberInputV2 id="employee-live-v2-monthly-hours" className="dsv2-input" min="0" value={monthlyHours} disabled={readOnly} onChange={(event) => onMonthlyHoursChange(event.target.value)} />
          </DashboardFieldV2>
          <DashboardFieldV2 id="employee-live-v2-overtime-multiplier" label={t("معامل الإضافي")}>
            <DashboardNumberInputV2 id="employee-live-v2-overtime-multiplier" className="dsv2-input" min="0" step="0.1" value={overtimeMultiplier} disabled={readOnly || !overtimeEnabled} onChange={(event) => onOvertimeMultiplierChange(event.target.value)} />
          </DashboardFieldV2>
          <DashboardFieldV2
            id="employee-live-v2-attendance-payroll-mode"
            label={t("سياسة الحضور للراتب")}
          >
            <DashboardSelectV2
              id="employee-live-v2-attendance-payroll-mode"
              value={attendancePayrollMode}
              disabled={readOnly}
              options={[
                {
                  value: "required",
                  label: t("يعتمد على البصمة"),
                },
                {
                  value: "exempt",
                  label: t("معفى من البصمة — راتب حسب الجدول"),
                },
              ]}
              onChange={(value) =>
                onAttendancePayrollModeChange(
                  value === "exempt"
                    ? "exempt"
                    : "required"
                )
              }
            />
          </DashboardFieldV2>

          {attendancePayrollMode === "exempt" ? (
            <DashboardFieldV2
              id="employee-live-v2-attendance-exemption-reason"
              label={t("سبب الإعفاء")}
            >
              <input
                id="employee-live-v2-attendance-exemption-reason"
                className="dsv2-input"
                value={attendancePayrollExemptionReason}
                disabled={readOnly}
                placeholder={t("مثال: موظف إداري / إدارة")}
                onChange={(event) =>
                  onAttendancePayrollExemptionReasonChange(
                    event.target.value
                  )
                }
              />
            </DashboardFieldV2>
          ) : null}

          {attendancePayrollMode === "exempt" ? (
            <div data-payroll-attendance-exempt-notice="true">
              <WorkspaceNoticeV2
                title="معفى من البصمة — الجدول يبقى معتمدًا"
                description="الإعفاء يلغي شرط البصمة والتأخير والخروج المبكر من الراتب فقط. جدول الدوام الرسمي يبقى مصدر أيام وساعات العمل والفترة والإجازات والغياب المسجل."
                tone="gold"
              />
            </div>
          ) : null}

          <DashboardFieldV2 id="employee-live-v2-deduction" label={t("طريقة الخصم")}>
            <DashboardSelectV2
              id="employee-live-v2-deduction"
              value={deductionMethod}
              disabled={readOnly}
              options={[
                { value: "daily", label: t("حسب اليوم") },
                { value: "hourly", label: t("حسب الساعة") },
                { value: "none", label: t("بدون خصم تلقائي") },
              ]}
              onChange={onDeductionMethodChange}
            />
          </DashboardFieldV2>
        </div>

        <div className="dsv2-ew-metrics">
          <WorkspaceMetricV2
            label="إجمالي الراتب التعاقدي"
            value={`${contractedMonthlySalary.toLocaleString(language === "en" ? "en-US" : "ar-SA-u-nu-latn", { maximumFractionDigits: 2 })} ${language === "en" ? "SAR" : "ر.س"}`}
            tone={contractedMonthlySalary > 0 ? "success" : "neutral"}
          />
          <WorkspaceMetricV2
            label="مكونات الراتب"
            value={t("أساسي + سكن + نقل + بدلات أخرى")}
          />
        </div>

        <WorkspaceSwitchV2
          checked={overtimeEnabled}
          disabled={readOnly}
          label="تفعيل احتساب الإضافي"
          description="يعتمد على إعدادات الراتب والشفتات الحالية."
          onChange={onOvertimeEnabledChange}
        />

      </WorkspaceCardV2>

      <WorkspaceCardV2
        title="التأمينات الاجتماعية (GOSI)"
        description="التصنيف والسياسة محفوظان مع تاريخ السريان؛ الحساب المالي نفسه ينفذه محرك GOSI المركزي عند إنشاء المسير."
      >
        <div className="dsv2-ew-form-grid dsv2-ew-form-grid--3">
          <DashboardFieldV2 id="employee-live-v2-social-insurance-category" label={t("تصنيف التأمينات")}>
            <DashboardSelectV2
              id="employee-live-v2-social-insurance-category"
              value={socialInsuranceCategory}
              disabled={readOnly}
              options={[
                { value: "", label: t("غير محدد") },
                { value: "saudi_existing", label: t("سعودي — مشترك بالنظام القائم") },
                { value: "saudi_new", label: t("سعودي — النظام الجديد") },
                { value: "gcc", label: t("خليجي — مد الحماية") },
                { value: "non_saudi", label: t("غير سعودي") },
              ]}
              onChange={onSocialInsuranceCategoryChange}
            />
          </DashboardFieldV2>

          <DashboardFieldV2 id="employee-live-v2-social-insurance-effective-from" label={t("تاريخ سريان التصنيف")}>
            <DashboardDatePickerV2
              id="employee-live-v2-social-insurance-effective-from"
              value={socialInsuranceEffectiveFrom}
              disabled={readOnly}
              clearable
              onChange={onSocialInsuranceEffectiveFromChange}
            />
          </DashboardFieldV2>

          <DashboardFieldV2 id="employee-live-v2-social-insurance-note" label={t("سبب / ملاحظة التصنيف")}>
            <input
              id="employee-live-v2-social-insurance-note"
              className="dsv2-input"
              value={socialInsuranceClassificationNote}
              disabled={readOnly}
              placeholder={t("مثال: حسب سجل الاشتراك أو مستند الموظفة")}
              onChange={(event) => onSocialInsuranceClassificationNoteChange(event.target.value)}
            />
          </DashboardFieldV2>

          <DashboardFieldV2 id="employee-live-v2-gosi-wage-mode" label={t("طريقة أجر الاشتراك")}>
            <DashboardSelectV2
              id="employee-live-v2-gosi-wage-mode"
              value={gosiWageMode}
              disabled={readOnly}
              options={[
                { value: "derived", label: t("تلقائي من العناصر النظامية") },
                { value: "override", label: t("أجر اشتراك معتمد يدويًا") },
              ]}
              onChange={onGosiWageModeChange}
            />
          </DashboardFieldV2>

          {gosiWageMode === "override" ? (
            <>
              <DashboardFieldV2 id="employee-live-v2-gosi-wage-override" label={t("أجر الاشتراك المعتمد")}>
                <DashboardNumberInputV2
                  id="employee-live-v2-gosi-wage-override"
                  className="dsv2-input"
                  min="0"
                  value={gosiContributoryWageOverride}
                  disabled={readOnly}
                  onChange={(event) => onGosiContributoryWageOverrideChange(event.target.value)}
                />
              </DashboardFieldV2>
              <DashboardFieldV2 id="employee-live-v2-gosi-wage-override-reason" label={t("سبب الأجر المعتمد")}>
                <input
                  id="employee-live-v2-gosi-wage-override-reason"
                  className="dsv2-input"
                  value={gosiContributoryWageOverrideReason}
                  disabled={readOnly}
                  placeholder={t("لماذا يختلف عن الاحتساب التلقائي؟")}
                  onChange={(event) => onGosiContributoryWageOverrideReasonChange(event.target.value)}
                />
              </DashboardFieldV2>
            </>
          ) : null}

          {socialInsuranceCategory === "gcc" ? (
            <DashboardFieldV2 id="employee-live-v2-gcc-country" label={t("دولة الموظفة الخليجية")}>
              <input
                id="employee-live-v2-gcc-country"
                className="dsv2-input"
                value={gccHomeCountryCode}
                disabled={readOnly}
                placeholder={t("مثال: KW / AE / BH / OM / QA")}
                onChange={(event) => onGccHomeCountryCodeChange(event.target.value)}
              />
            </DashboardFieldV2>
          ) : null}
        </div>

        {gosiSetupIncomplete ? (
          <WorkspaceNoticeV2
            title="إعداد التأمينات غير مكتمل"
            description="لن يمكن اعتماد مسير الراتب حتى يكتمل تصنيف التأمينات وتاريخ السريان وأي بيانات مطلوبة لأجر الاشتراك."
            tone="danger"
          />
        ) : (
          <WorkspaceNoticeV2
            title="إعداد التأمينات مكتمل"
            description="بيانات التصنيف وأجر الاشتراك جاهزة للحساب المركزي عند إنشاء مسير الرواتب."
            tone="success"
          />
        )}

        {gosiWageMode === "derived" ? (
          <WorkspaceNoticeV2
            title="أجر الاشتراك يُحسب تلقائيًا"
            description="لا تدخل نسبة Pension أو SANED يدويًا. محرك GOSI المركزي يحدد السياسة الفعالة حسب تصنيف الموظفة وتاريخ المسير، ويحتفظ بالـSnapshot المستخدم."
            tone="neutral"
          />
        ) : (
          <WorkspaceNoticeV2
            title="Override موثق"
            description="استخدم الأجر المعتمد يدويًا فقط عندما يكون لديك أجر اشتراك موثق مختلف، ويجب تسجيل السبب حتى يمكن فهم الحركة مستقبلًا."
            tone="gold"
          />
        )}

        {socialInsuranceCategory === "gcc" ? (
          <WorkspaceNoticeV2
            title="الخليجي مستقل عن غير السعودي"
            description="لن يحوله النظام إلى Non-Saudi تلقائيًا. يبقى اعتماد الراتب متوقفًا حتى تكتمل بيانات وسياسة مد الحماية."
            tone="gold"
          />
        ) : null}
      </WorkspaceCardV2>
    </div>
  );
}

export type EmployeeLinkedModuleTabLiveV2Props = {
  title: string;
  description: string;
  moduleLabel: string;
  actionLabel: string;
  actionHref: string;
  notes?: string[];
};

export function EmployeeLinkedModuleTabLiveV2({
  title,
  description,
  moduleLabel,
  actionLabel,
  actionHref,
  notes = [],
}: EmployeeLinkedModuleTabLiveV2Props) {
  const { t } = useEmployeeLanguage();
  return (
    <div className="dsv2-ew-tab-panel">
      <WorkspaceTabHeaderV2
        title={t(title)}
        description={t(description)}
        badge={<WorkspaceStatusBadgeV2 tone="gold">{t(moduleLabel)}</WorkspaceStatusBadgeV2>}
      />

      <WorkspaceCardV2
        title={t(moduleLabel)}
        description={t("يرتبط هذا التبويب بوحدة تشغيل مستقلة داخل النظام.")}
        actions={<a className="dsv2-btn dsv2-btn--primary dsv2-btn--sm" href={actionHref}>{t(actionLabel)}</a>}
      >
        {notes.length ? (
          <div className="dsv2-ew-note-list">
            {notes.map((note) => <span key={note}>{t(note)}</span>)}
          </div>
        ) : (
          <WorkspaceNoticeV2 title={t("لا توجد ملاحظات إضافية")} description={t("سيتم عرض البيانات عند ربط الوحدة المباشرة بهذا التبويب.")} tone="neutral" />
        )}
      </WorkspaceCardV2>
    </div>
  );
}
