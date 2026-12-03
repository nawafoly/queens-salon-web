import { SA_LEAVE_TYPES } from "../helpers/hr/saLeaveEntitlements.js";
import {
  listEmployeeRequests as listCoreEmployeeRequests,
  type EmployeeRequest as CoreEmployeeRequest,
} from "./employeeRequests";

function cleanText(value: unknown) {
  return String(value || "").trim();
}

export type RecordedLeaveType =
  | (typeof SA_LEAVE_TYPES)[keyof typeof SA_LEAVE_TYPES]
  | "rest"
  | "other";

export type EmployeeLeaveRequest = {
  id: string;
  employeeUid: string;
  employeeId?: string;
  employeeName?: string;
  type?: RecordedLeaveType;
  rawLeaveType?: string;
  fromDate: string;
  toDate: string;
  days?: number;
  durationKind?: "full_day" | "partial";
  partialStartTime?: string;
  partialEndTime?: string;
  note?: string;
  status?: "pending" | "approved" | "rejected" | "cancelled";
  reviewerUid?: string;
  reviewerName?: string;
  createdByUid?: string;
  createdByName?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
  reviewedAt?: unknown;
  requestNumber?: string;
  coreStatus?: string;
  coreVersion?: number;
  coreLeaveId?: string;
};

function coreLeaveRequestStatus(status: unknown): EmployeeLeaveRequest["status"] {
  const normalized = cleanText(status).toLowerCase();
  if (normalized === "rejected") return "rejected";
  if (normalized === "cancelled") return "cancelled";
  if (["approved", "executing", "completed"].includes(normalized)) return "approved";
  return "pending";
}

const RECORDED_LEAVE_TYPES: ReadonlySet<string> = new Set([
  ...Object.values(SA_LEAVE_TYPES),
  "rest",
  "other",
]);

export function readRecordedLeaveType(
  payload: Record<string, unknown>
): string | undefined {
  const raw =
    payload.leaveType ??
    payload.leave_type ??
    payload.type;

  if (typeof raw !== "string") return undefined;

  return raw.trim() || undefined;
}

export function resolveRecordedLeaveType(
  payload: Record<string, unknown>
): RecordedLeaveType | undefined {
  const raw = readRecordedLeaveType(payload);

  if (!raw || !RECORDED_LEAVE_TYPES.has(raw)) {
    return undefined;
  }

  return raw as RecordedLeaveType;
}


export function mapCoreLeaveRequest(row: CoreEmployeeRequest): EmployeeLeaveRequest {
  const payload = row.payload && typeof row.payload === "object" ? row.payload : {};
  const fromDate = cleanText(payload.startDate || payload.fromDate);
  const toDate = cleanText(payload.endDate || payload.toDate) || fromDate;
  const explicitDays = Number(payload.days || payload.daysCount);
  let days = Number.isFinite(explicitDays) && explicitDays > 0 ? explicitDays : undefined;
  if (!days && fromDate && toDate) {
    const start = Date.parse(`${fromDate}T12:00:00Z`);
    const end = Date.parse(`${toDate}T12:00:00Z`);
    if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
      days = Math.floor((end - start) / 86400000) + 1;
    }
  }
  return {
    id: cleanText(row.id),
    employeeUid: cleanText(row.employee_uid || ""),
    employeeId: cleanText(row.employee_id || "") || undefined,
    employeeName: cleanText(row.employee_name_snapshot || "") || undefined,
    type: resolveRecordedLeaveType(payload),
    rawLeaveType: readRecordedLeaveType(payload),
    fromDate,
    toDate,
    days,
    durationKind: cleanText(payload.durationKind).toLowerCase() === "partial" ? "partial" : "full_day",
    partialStartTime: cleanText(payload.partialStartTime || "") || undefined,
    partialEndTime: cleanText(payload.partialEndTime || "") || undefined,
    note: cleanText(payload.reason || payload.note || "") || undefined,
    status: coreLeaveRequestStatus(row.status),
    createdAt: row.submitted_at,
    updatedAt: row.updated_at,
    reviewedAt: row.approved_at || row.rejected_at || undefined,
    requestNumber: cleanText(row.request_number || "") || undefined,
    coreStatus: cleanText(row.status || "") || undefined,
    coreVersion: Number.isInteger(Number(row.version)) ? Number(row.version) : undefined,
    coreLeaveId:
      cleanText(row.source_reference_type || "") === "employee_leave"
        ? cleanText(row.source_reference_id || "") || undefined
        : undefined,
  };
}



export async function listEmployeeLeaveRequests(limitCount = 80): Promise<EmployeeLeaveRequest[]> {
  const rows = await listCoreEmployeeRequests({ type: "leave", limit: Math.max(1, Number(limitCount || 80)) });
  return rows.map(mapCoreLeaveRequest);
}
