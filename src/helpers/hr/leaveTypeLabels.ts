import { SA_LEAVE_TYPES } from "./saLeaveEntitlements.js";

type CentralLeaveType =
  (typeof SA_LEAVE_TYPES)[keyof typeof SA_LEAVE_TYPES];

type LeaveLabel = readonly [string, string];

export const LEAVE_TYPE_LABELS = {
  "annual": ["إجازة سنوية","Annual leave"],
  "sick": ["إجازة مرضية","Sick leave"],
  "emergency": ["إجازة اضطرارية","Emergency leave"],
  "unpaid": ["إجازة بدون راتب","Unpaid leave"],
  "marriage": ["إجازة زواج","Marriage leave"],
  "bereavement_spouse_ascendant_descendant": ["إجازة وفاة الزوج أو أحد الأصول أو الفروع","Family bereavement leave"],
  "bereavement_sibling": ["إجازة وفاة أخ أو أخت","Sibling bereavement leave"],
  "newborn": ["إجازة مولود","Newborn leave"],
  "hajj": ["إجازة حج","Hajj leave"],
  "exam": ["إجازة اختبارات","Examination leave"],
  "maternity": ["إجازة وضع","Maternity leave"],
  "child_medical_care": ["إجازة رعاية طفل مريض","Child medical care leave"],
  "widow_muslim": ["إجازة عدة وفاة الزوج - مسلمة","Widow leave - Muslim"],
  "widow_non_muslim": ["إجازة وفاة الزوج - غير مسلمة","Widow leave - Non-Muslim"],
  "overtime_comp_time_use": ["إجازة من رصيد الأوفرتايم","Overtime compensatory leave"],
  "weekly_rest_substitute_use": ["راحة أسبوعية تعويضية","Compensatory weekly rest"],
  "other_hr_review": ["إجازة أخرى تتطلب مراجعة الموارد البشرية","Other leave requiring HR review"],
} as const satisfies Record<CentralLeaveType, LeaveLabel>;

const LEGACY_LABELS = {
  rest: ["راحة", "Rest"],
  other: ["إجازة أخرى", "Other leave"],
} as const;

const CENTRAL_TYPES: ReadonlySet<string> =
  new Set(Object.values(SA_LEAVE_TYPES));

export function getRecordedLeaveTypeLabel(
  value: unknown,
  language: "ar" | "en" = "ar"
): string {
  const raw = typeof value === "string" ? value.trim() : "";
  const index = language === "en" ? 1 : 0;

  if (!raw) {
    return language === "en"
      ? "Leave type not specified"
      : "نوع الإجازة غير محدد";
  }

  if (raw === "rest" || raw === "other") {
    return LEGACY_LABELS[raw][index];
  }

  if (CENTRAL_TYPES.has(raw)) {
    return LEAVE_TYPE_LABELS[raw as CentralLeaveType][index];
  }

  return language === "en"
    ? "Unknown leave type: " + raw
    : "نوع غير معروف: " + raw;
}
