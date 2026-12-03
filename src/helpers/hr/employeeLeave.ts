import { getRecordedLeaveTypeLabel } from "./leaveTypeLabels";

import type { EmployeeLeaveRequestDoc } from "../../types/hrEmployee";

function toDateSafe(value: unknown) {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (typeof value === "object" && value !== null) {
    const maybeTimestamp = value as { toDate?: () => Date; seconds?: number; nanoseconds?: number };
    if (typeof maybeTimestamp.toDate === "function") {
      const date = maybeTimestamp.toDate();
      return Number.isNaN(date.getTime()) ? null : date;
    }
    if (typeof maybeTimestamp.seconds === "number") {
      const date = new Date(maybeTimestamp.seconds * 1000 + Math.floor((maybeTimestamp.nanoseconds || 0) / 1000000));
      return Number.isNaN(date.getTime()) ? null : date;
    }
  }
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDateEN(date: Date, options?: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat("en-US", options).format(date);
}

function formatNumberEN(value: number, options?: Intl.NumberFormatOptions) {
  return new Intl.NumberFormat("en-US", options).format(value);
}

export type EmployeeLeaveRequestRecord = EmployeeLeaveRequestDoc & {
  id: string;
};

export type EmployeeLeaveStatusMeta = {
  label: string;
  tone: "warning" | "success" | "danger" | "muted";
};

function padDatePart(value: number) {
  return String(value).padStart(2, "0");
}

function toLeaveDate(value: unknown) {
  if (!value) return null;

  if (typeof value === "string") {
    const text = String(value).trim();
    if (!text) return null;

    const simpleDateMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (simpleDateMatch) {
      const [, year, month, day] = simpleDateMatch;
      return new Date(
        Number(year),
        Number(month) - 1,
        Number(day),
        12,
        0,
        0,
        0
      );
    }
  }

  const date = toDateSafe(value);
  if (!date) return null;

  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate(),
    12,
    0,
    0,
    0
  );
}

export function buildLeaveDateFromInput(value: string) {
  const normalized = String(value || "").trim();
  if (!normalized) return null;

  const match = normalized.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;

  const [, year, month, day] = match;
  return new Date(
    Number(year),
    Number(month) - 1,
    Number(day),
    12,
    0,
    0,
    0
  );
}

export function formatLeaveDateInput(value: unknown) {
  const date = toLeaveDate(value);
  if (!date) return "";

  return `${date.getFullYear()}-${padDatePart(date.getMonth() + 1)}-${padDatePart(
    date.getDate()
  )}`;
}

export function calculateLeaveDaysCount(startDate: unknown, endDate: unknown) {
  const start = toLeaveDate(startDate);
  const end = toLeaveDate(endDate);
  if (!start || !end) return null;
  if (end.getTime() < start.getTime()) return null;

  const oneDay = 1000 * 60 * 60 * 24;
  return Math.floor((end.getTime() - start.getTime()) / oneDay) + 1;
}

export function getLeaveTypeLabel(value: unknown): string {
  return getRecordedLeaveTypeLabel(value);
}

export function getLeaveStatusMeta(value: unknown): EmployeeLeaveStatusMeta {
  const normalized = String(value || "").trim().toLowerCase();

  if (normalized === "approved") {
    return { label: "معتمد", tone: "success" };
  }

  if (normalized === "rejected") {
    return { label: "مرفوض", tone: "danger" };
  }

  if (normalized === "pending") {
    return { label: "بانتظار المراجعة", tone: "warning" };
  }

  return {
    label: String(value || "غير محدد").trim() || "غير محدد",
    tone: "muted",
  };
}

export function formatLeaveDaysLabel(daysCount: unknown) {
  const value = Number(daysCount);
  if (!Number.isFinite(value) || value <= 0) return "—";
  return `${formatNumberEN(value)} يوم`;
}

export function formatLeaveDateRange(
  startDate: unknown,
  endDate: unknown
) {
  const start = toLeaveDate(startDate);
  const end = toLeaveDate(endDate);

  if (!start && !end) return "—";
  if (start && end) {
    return `${formatDateEN(start)} - ${formatDateEN(end)}`;
  }

  return formatDateEN((start || end) as Date);
}

function getLeaveRequestSortTime(request: EmployeeLeaveRequestDoc) {
  return (
    toLeaveDate(request.startDate)?.getTime() ||
    toDateSafe(request.createdAt)?.getTime() ||
    0
  );
}

export function sortEmployeeLeaveRequests<T extends EmployeeLeaveRequestDoc>(
  requests: T[]
) {
  return [...requests].sort(
    (left, right) => getLeaveRequestSortTime(right) - getLeaveRequestSortTime(left)
  );
}

export function getLatestEmployeeLeaveRequest<T extends EmployeeLeaveRequestDoc>(
  requests: T[]
) {
  return sortEmployeeLeaveRequests(requests)[0] || null;
}

export function getLatestApprovedEmployeeLeaveRequest<
  T extends EmployeeLeaveRequestDoc,
>(requests: T[]) {
  return (
    sortEmployeeLeaveRequests(
      requests.filter(request => String(request.status || "").trim().toLowerCase() === "approved")
    )[0] || null
  );
}
