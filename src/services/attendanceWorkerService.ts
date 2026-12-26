import { getAttendanceWorkerBaseUrl } from "./attendanceEndpoint";
import { auth, getAuthSessionGeneration } from "./firebase";
import { attendanceOperationRequest, type AttendanceOperationResult } from "./attendanceOperationClient";
import {
  getBrowserPosition,
  type AttendanceLocation,
  type WorkZone,
} from "./attendanceSettingsService";
import type {
  AttendanceRawRecord,
  AttendanceVerification,
  StaffAttendanceToday,
  StaffAttendanceWithId,
} from "./attendanceTypes";



const ATTENDANCE_DEVICE_ID_STORAGE_KEY =
  "malikat_attendance_device_id";

const ATTENDANCE_DEVICE_ID_PREFIX =
  "malikat-web-v2-";

export type AttendanceWorkerType =
  | "check_in"
  | "check_out";

export type AttendanceWorkerResult =
  | "allowed"
  | "rejected";

export type AttendanceWorkerResponse = AttendanceOperationResult & {
  ok: boolean;
  id: string;
  result: AttendanceWorkerResult;
  type: AttendanceWorkerType;
  rejectionReason?: string | null;
  accuracy?: number | null;
  zoneId?: string | null;
  distanceMeters?: number | null;
  allowedRadiusMeters?: number | null;
  previousStatus?: string | null;
  currentStatus?: string | null;
  debug?: Record<string, unknown> | null;
};

export type AttendanceWorkerRecord = {
  id: string;
  employeeUid: string;
  employeeDocId: string;
  employeeName?: string | null;
  type: AttendanceWorkerType;
  result: AttendanceWorkerResult;
  serverTime: string;
  clientTime?: string | null;
  workDate?: string | null;
  location: {
    lat: number;
    lng: number;
    accuracy: number;
  };
  zoneId?: string | null;
  zoneName?: string | null;
  zoneType?: string | null;
  distanceMeters?: number | null;
  rejectionReason?: string | null;
  administrativelyExcluded?: boolean;
  accuracyAccepted?: boolean;
  deviceInfo?: Record<string, unknown>;
  createdByEmail?: string | null;
  createdByRole?: string | null;
};

type AttendanceWorkerState = {
  status: "checked_in" | "checked_out";
  workDate?: string | null;
  shiftEndAt?: string | null;
  checkoutDeadlineAt?: string | null;
  expiredIncomplete?: boolean;
};

type AttendanceRecordsResponse = {
  ok?: boolean;
  records?: AttendanceWorkerRecord[];
  state?: AttendanceWorkerState | null;
  total?: number;
  snapshot?: string;
  employee?: { employeeUid: string; employeeDocId: string } | null;
  page?: number;
  limit?: number;
  nextCursor?: string | null;
  message?: string;
  detail?: string;
};

type AttendanceWorkerZoneResponse = {
  ok?: boolean;
  zone?: unknown;
  id?: string;
  message?: string;
};

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function isAttendanceDebugEnabled() {
  return Boolean((import.meta as any).env?.DEV);
}

function attendanceDebug(...args: unknown[]) {
  if (!isAttendanceDebugEnabled()) return;
  console.info("[attendance-debug]", ...args);
}

function getWorkerBaseUrl() {
  return getAttendanceWorkerBaseUrl();
}

function buildWorkerUrl(
  pathname: string,
  params?: Record<string, string | undefined>
) {
  const baseUrl = getWorkerBaseUrl();
  const cleanPath = pathname.startsWith("/")
    ? pathname
    : `/${pathname}`;

  const url = new URL(`${baseUrl}${cleanPath}`);

  for (const [key, value] of Object.entries(
    params || {}
  )) {
    if (cleanText(value)) {
      url.searchParams.set(key, cleanText(value));
    }
  }

  return url.toString();
}

function createRequestId() {
  const randomPart =
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);

  return `malikat-attendance-${Date.now().toString(
    36
  )}-${randomPart}`;
}

function createDeviceId() {
  const randomPart =
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(
          36
        )}-${Math.random()
          .toString(36)
          .slice(2)}`;

  return `${ATTENDANCE_DEVICE_ID_PREFIX}${randomPart}`;
}

export function getAttendanceDeviceId() {
  if (typeof window === "undefined") {
    return "";
  }

  try {
    const existing = cleanText(
      window.localStorage.getItem(
        ATTENDANCE_DEVICE_ID_STORAGE_KEY
      )
    );

    if (
      existing &&
      existing.startsWith(
        ATTENDANCE_DEVICE_ID_PREFIX
      )
    ) {
      return existing;
    }
  } catch {
    // التخزين قد يكون معطلاً في وضع الخصوصية.
  }

  const deviceId = createDeviceId();

  try {
    window.localStorage.setItem(
      ATTENDANCE_DEVICE_ID_STORAGE_KEY,
      deviceId
    );
  } catch {
    // نستخدم المعرف في الطلب الحالي حتى لو تعذر حفظه.
  }

  return deviceId;
}

export async function upsertWorkZoneInAttendanceWorker(zone: WorkZone) {
  const id = cleanText(zone.id);

  if (!id) {
    throw new Error("معرف نطاق الحضور مطلوب لمزامنة خادم الحضور.");
  }

  return requestAttendanceWorker<AttendanceWorkerZoneResponse>(
    "/attendance/work-zones",
    {
      method: "POST",
      body: JSON.stringify({
        id,
        name: cleanText(zone.name) || id,
        type: "radius",
        center: {
          lat: Number(zone.lat),
          lng: Number(zone.lng),
        },
        radiusMeters: Number(zone.radiusMeters),
        active: zone.active !== false,
      }),
    }
  );
}

export async function deleteWorkZoneFromAttendanceWorker(id: string) {
  const cleanId = cleanText(id);

  if (!cleanId) {
    return { ok: true, id: "" };
  }

  try {
    return await requestAttendanceWorker<AttendanceWorkerZoneResponse>(
      `/attendance/work-zones/${encodeURIComponent(cleanId)}`,
      { method: "DELETE" }
    );
  } catch (error) {
    const status = Number((error as { status?: number })?.status);
    const message = cleanText((error as { message?: string })?.message);

    if (status === 404 || message === "work_zone_not_found") {
      return { ok: true, id: cleanId };
    }

    throw error;
  }
}

function getDeviceInfo() {
  const standalone =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function"
      ? window.matchMedia("(display-mode: standalone)").matches
      : false;
  const screenSize =
    typeof window !== "undefined" && window.screen
      ? `${window.screen.width}x${window.screen.height}`
      : "";

  return {
    deviceId: getAttendanceDeviceId(),
    userAgent:
      typeof navigator !== "undefined"
        ? navigator.userAgent || ""
        : "",
    platform:
      typeof navigator !== "undefined"
        ? navigator.platform || ""
        : "",
    language:
      typeof navigator !== "undefined"
        ? navigator.language || ""
        : "",
    timeZone:
      typeof Intl !== "undefined"
        ? Intl.DateTimeFormat("ar-SA-u-nu-latn").resolvedOptions()
            .timeZone || ""
        : "",
    appVariant: cleanText((import.meta as any).env?.VITE_APP_VARIANT || "web"),
    appVersion: cleanText((import.meta as any).env?.VITE_APP_VERSION),
    screenSize,
    standalone,
    touchPoints:
      typeof navigator !== "undefined"
        ? Number(navigator.maxTouchPoints || 0)
        : 0,
  };
}

function assertAttendanceRequestSession(
  expectedUser: typeof auth.currentUser,
  expectedGeneration: number
) {
  if (!expectedUser || expectedUser.isAnonymous || auth.currentUser !== expectedUser || getAuthSessionGeneration() !== expectedGeneration) {
    throw new Error("attendance_auth_session_changed");
  }
}

async function requestAttendanceWorker<T>(
  pathname: string,
  init: RequestInit = {},
  params?: Record<string, string | undefined>
): Promise<T> {
  const currentUser = auth.currentUser;
  const expectedGeneration = getAuthSessionGeneration();

  if (!currentUser || currentUser.isAnonymous) {
    throw new Error(
      "يجب تسجيل الدخول قبل استخدام نظام الحضور."
    );
  }

  const requestUrl = buildWorkerUrl(pathname, params);
  const requestBody = typeof init.body === "string" ? JSON.parse(init.body) : null;
  const mutation = pathname === "/attendance/admin-adjustment" && requestBody
    ? await attendanceOperationRequest(currentUser.uid,requestBody)
    : pathname === "/attendance/record" && requestBody
      ? await attendanceOperationRequest(currentUser.uid,{employeeId:requestBody.employeeId,type:requestBody.type,
          date:new Date().toLocaleDateString("en-CA",{timeZone:"Asia/Riyadh"})}) : null;
  if (mutation) init = {...init,body:JSON.stringify({...requestBody,operationId:mutation.body.operationId})};

type WorkerPayload = T & {
    message?: string;
    detail?: string;
    requiredPermission?: string;
  };

  let sent = false;
  const executeRequest = async (
    forceRefreshToken: boolean
  ): Promise<{
    response: Response;
    payload: WorkerPayload | null;
  }> => {
    assertAttendanceRequestSession(currentUser, expectedGeneration);

    const idToken = await currentUser.getIdToken(
      forceRefreshToken
    );

    assertAttendanceRequestSession(currentUser, expectedGeneration);

    sent = true;
    const response = await fetch(
      requestUrl,
      {
        ...init,
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${idToken}`,
          ...(init.body
            ? { "Content-Type": "application/json" }
            : {}),
          ...(init.headers || {}),
        },
        cache: "no-store",
        redirect: "error",
      }
    );

    const payload = (await response
      .json()
      .catch(() => null)) as WorkerPayload | null;

    assertAttendanceRequestSession(currentUser, expectedGeneration);

    return { response, payload };
  };

  let result: {
    response: Response;
    payload: WorkerPayload | null;
  };

  try {
    result = await executeRequest(false);

    const authFailureMessage = cleanText(
      result.payload?.message || result.payload?.detail
    );
    const shouldRefreshToken =
      result.response.status === 401 ||
      (result.response.status === 403 &&
        [
          "attendance_records_forbidden",
          "attendance_management_forbidden",
          "attendance_permission_forbidden",
          "inactive_account",
          "invalid_firebase_id_token",
        ].includes(authFailureMessage));

    // Firebase caches ID tokens. When an account role/custom claim changes,
    // refresh once and retry before surfacing a permission error.
    if (shouldRefreshToken) {
      result = await executeRequest(true);
    }
  } catch (cause) {
    if (
      cause instanceof Error &&
      cause.message === "attendance_auth_session_changed" && !(mutation && sent)
    ) {
      throw cause;
    }

    const networkMessage =
      pathname === "/attendance/records" ||
      pathname === "/attendance/monthly-summaries"
        ? "تعذر الاتصال بخادم الحضور أثناء تحميل السجل. تحقق من الاتصال أو إعدادات CORS الخاصة بـ Cloudflare Worker."
        : "تعذر الاتصال بخادم الحضور. تحقق من اتصال الإنترنت وإعدادات CORS الخاصة بـ Cloudflare Worker.";
    const error = new Error(
      networkMessage
    ) as Error & {
      cause?: unknown;
      status?: number;
      code?: string;
      endpoint?: string;
    };

    error.cause = cause;
    error.status = 0;
    error.code = "attendance_worker_network_error";
    error.endpoint = pathname;
    if (mutation) error.message = `انقطع الاتصال قبل تأكيد النتيجة؛ قد يكون الحضور محفوظًا. أعد المحاولة للتحقق بنفس معرّف العملية: ${mutation.body.operationId}. Connection lost before confirmation; attendance may be saved. Retry to check the same operation.`;
    throw error;
  }

  assertAttendanceRequestSession(currentUser, expectedGeneration);

  const { response, payload } = result;
  if (response.ok && payload) mutation?.finish(payload as AttendanceOperationResult);

  if (!response.ok || !payload) {
    const rawMessage = cleanText(
      payload?.message ||
        payload?.detail ||
        `attendance_worker_request_failed_${response.status}`
    );
    const requiredPermission = cleanText(
      payload?.requiredPermission
    );
    const displayMessage =
      rawMessage === "attendance_permission_forbidden"
        ? requiredPermission
          ? `لا تملك صلاحية الحضور المطلوبة: ${requiredPermission}`
          : "لا تملك صلاحية تنفيذ هذا الإجراء في نظام الحضور."
        : rawMessage;

    const error = new Error(displayMessage) as Error & {
      status?: number;
      payload?: unknown;
    };

    error.status = response.status;
    error.payload = payload;
    throw error;
  }

  return payload;
}
function normalizeLocation(
  location: AttendanceLocation
) {
  const lat = Number(location?.lat);
  const lng = Number(location?.lng);
  const accuracy = Math.max(
    0,
    Math.round(Number(location?.accuracy || 0))
  );

  if (
    !Number.isFinite(lat) ||
    lat < -90 ||
    lat > 90 ||
    !Number.isFinite(lng) ||
    lng < -180 ||
    lng > 180
  ) {
    throw new Error(
      "تعذر الحصول على إحداثيات موقع صحيحة."
    );
  }

  return {
    lat,
    lng,
    accuracy,
  };
}

export async function submitAttendanceToWorker(input: {
  employeeUid?: string;
  employeeId: string;
  attendanceZoneId?: string;
  type: AttendanceWorkerType;
  location?: AttendanceLocation;
}) {
  const expectedUser = auth.currentUser;
  const expectedGeneration = getAuthSessionGeneration();

  assertAttendanceRequestSession(expectedUser, expectedGeneration);

  getAttendanceWorkerBaseUrl();
  const requestId = createRequestId();

  const location = normalizeLocation(
    input.location ||
      (await getBrowserPosition({
        enableHighAccuracy: true,
        maximumAge: 8000,
        timeout: 12000,
        targetAccuracyMeters: 50,
        acceptableAccuracyMeters: 150,
        acceptableReadingDelayMs: 400,
        acceptFirstUsableReading: true,
        freshCacheMaxAgeMs: 8000,
      }))
  );

  assertAttendanceRequestSession(expectedUser, expectedGeneration);

  return requestAttendanceWorker<AttendanceWorkerResponse>(
    "/attendance/record",
    {
      method: "POST",
      body: JSON.stringify({
        employeeUid: cleanText(input.employeeUid),
        employeeId: cleanText(input.employeeId),
        attendanceZoneId: cleanText(input.attendanceZoneId),
        type: input.type,
        clientTime: new Date().toISOString(),
        location,
        deviceInfo: getDeviceInfo(),
        debug: {
          enabled: true,
          requestId,
          startedAt: new Date().toISOString(),
          pageUrl:
            typeof window !== "undefined"
              ? window.location.href
              : null,
        },
      }),
    }
  );
}

export async function fetchAttendanceRecordsFromWorker(
  input: {
    employeeUid: string;
    employeeDocId?: string;
    fromDate?: string;
    toDate?: string;
    result?: AttendanceWorkerResult;
    type?: AttendanceWorkerType;
    limit?: number;
    cursor?: string;
    consistent?: boolean;
  }
) {
  attendanceDebug(
    `worker-request employeeUid=${cleanText(input.employeeUid) || "(empty)"}`,
    `employeeDocId=${cleanText(input.employeeDocId) || "(empty)"}`,
    `from=${cleanText(input.fromDate) || "(none)"}`,
    `to=${cleanText(input.toDate) || "(none)"}`,
    `result=${input.result || "(any)"}`
  );

  const payload =
    await requestAttendanceWorker<AttendanceRecordsResponse>(
      "/attendance/records",
      { method: "GET" },
      {
        employeeUid: cleanText(input.employeeUid),
        employeeDocId: cleanText(input.employeeDocId),
        fromDate: cleanText(input.fromDate),
        toDate: cleanText(input.toDate),
        result: input.result,
        type: input.type,
        limit: String(
          Math.min(
            200,
            Math.max(1, Number(input.limit || 200))
          )
        ),
        cursor: cleanText(input.cursor),
        snapshot: input.consistent ? "required" : undefined,
      }
    );

  if (
    payload.ok !== true ||
    !Array.isArray(payload.records)
  ) {
    throw new Error(
      cleanText(
        payload.message ||
          payload.detail ||
          "تعذر تحميل سجلات الحضور."
      )
    );
  }

  const records = payload.records;
  attendanceDebug(
    `records=${records.length}`,
    `dates=${JSON.stringify(
      Array.from(
        new Set(
          records
            .map((record) => toRiyadhDateKey(record.serverTime))
            .filter(Boolean)
        )
      ).sort()
    )}`
  );

  if (
    typeof payload.total !== "number" ||
    !Number.isSafeInteger(payload.total) ||
    payload.total < 0 ||
    payload.total < records.length
  ) {
    throw new Error("attendance_records_invalid_total");
  }

  if (
    payload.nextCursor !== null &&
    payload.nextCursor !== undefined &&
    typeof payload.nextCursor !== "string"
  ) {
    throw new Error("attendance_records_invalid_cursor");
  }

  return {
    records,
    state: payload.state || null,
    total: payload.total,
    nextCursor: cleanText(payload.nextCursor) || null,
    snapshot: cleanText(payload.snapshot),
    employee: payload.employee ?? null,
  };
}

const ATTENDANCE_COMPLETE_PAGE_SIZE = 200;
const ATTENDANCE_COMPLETE_MAX_RECORDS = 100_000;
const ATTENDANCE_COMPLETE_MAX_PAGES = 1_000;

export async function fetchCompleteAttendanceRecordsFromWorker(
  input: {
    employeeUid: string;
    employeeDocId?: string;
    fromDate?: string;
    toDate?: string;
    result?: AttendanceWorkerResult;
    type?: AttendanceWorkerType;
  }
) {
  const expectedUser = auth.currentUser;
  const expectedGeneration = getAuthSessionGeneration();

  assertAttendanceRequestSession(expectedUser, expectedGeneration);

  const records: AttendanceWorkerRecord[] = [];
  const seenRecordIds = new Set<string>();
  const seenCursors = new Set<string>();
  let cursor = "";
  let expectedTotal: number | null = null;
  let expectedSnapshot = "";
  let verifiedEmployee: AttendanceRecordsResponse["employee"] = null;
  let state: AttendanceRecordsResponse["state"] = null;

  for (let pageNumber = 1; pageNumber <= ATTENDANCE_COMPLETE_MAX_PAGES; pageNumber += 1) {
    assertAttendanceRequestSession(expectedUser, expectedGeneration);

    const page = await fetchAttendanceRecordsFromWorker({
      ...input,
      limit: ATTENDANCE_COMPLETE_PAGE_SIZE,
      consistent: true,
      cursor,
    });

    assertAttendanceRequestSession(expectedUser, expectedGeneration);

    if (!Number.isSafeInteger(page.total) || page.total < 0) {
      throw new Error("attendance_records_invalid_total");
    }
    if (page.total > ATTENDANCE_COMPLETE_MAX_RECORDS) {
      throw new Error("attendance_records_bounded_limit_exceeded");
    }
    if (expectedTotal === null) expectedTotal = page.total;
    if (page.total !== expectedTotal) {
      throw new Error("attendance_records_total_changed_during_pagination");
    }
    if (!page.snapshot) throw new Error("attendance_snapshot_unavailable");
    const scoped = Boolean(input.employeeDocId || input.employeeUid);
    if (
      (scoped && (
        !page.employee || !page.employee.employeeDocId ||
        (input.employeeDocId && page.employee.employeeDocId !== input.employeeDocId) ||
        (input.employeeUid && page.employee.employeeUid !== input.employeeUid)
      )) ||
      (!scoped && page.employee)
    ) {
      throw new Error("attendance_record_scope_mismatch");
    }
    if (pageNumber === 1) {
      state = page.state || null;
      expectedSnapshot = page.snapshot;
      verifiedEmployee = page.employee;
    } else if (page.snapshot !== expectedSnapshot) {
      throw new Error("attendance_snapshot_changed");
    }

    for (const record of page.records) {
      if (
        !record ||
        typeof record !== "object" ||
        Array.isArray(record) ||
        typeof record.id !== "string"
      ) {
        throw new Error("attendance_records_invalid_record");
      }

      if (record.serverTime !== undefined && (
        typeof record.serverTime !== "string" || !Number.isFinite(Date.parse(record.serverTime)) ||
        !["check_in", "check_out"].includes(record.type) || !["allowed", "rejected"].includes(record.result)
      )) throw new Error("attendance_records_invalid_record");
      if (verifiedEmployee) {
        const ids = [record.employeeUid, record.employeeDocId].map(cleanText).filter(Boolean);
        const aliases = [verifiedEmployee.employeeUid, verifiedEmployee.employeeDocId].filter(Boolean);
        if (!ids.length || ids.some(id => !aliases.includes(id))) {
          throw new Error("attendance_record_ownership_conflict");
        }
      }
      const recordId = cleanText(record.id);
      if (!recordId) throw new Error("attendance_records_missing_record_id");
      if (seenRecordIds.has(recordId)) {
        throw new Error("attendance_records_duplicate_across_pages");
      }
      seenRecordIds.add(recordId);
      records.push(record);

      if (
        records.length > expectedTotal ||
        records.length > ATTENDANCE_COMPLETE_MAX_RECORDS
      ) {
        throw new Error("attendance_records_unexpected_extra_records");
      }
    }

    const nextCursor = cleanText(page.nextCursor);
    if (!nextCursor) {
      if (records.length !== expectedTotal) {
        throw new Error("attendance_records_incomplete_result");
      }
      return {
        records,
        state,
        total: expectedTotal,
        employee: verifiedEmployee,
        nextCursor: null,
      };
    }
    if (!page.records.length) {
      throw new Error("attendance_records_empty_page_with_cursor");
    }

    if (records.length >= expectedTotal) {
      throw new Error("attendance_records_unexpected_cursor");
    }
    if (nextCursor === cursor || seenCursors.has(nextCursor)) {
      throw new Error("attendance_records_repeated_cursor");
    }
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  throw new Error("attendance_records_page_limit_exceeded");
}

function toRiyadhDateKey(value: string) {
  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return "";
  }

  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Riyadh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);

  const values = Object.fromEntries(
    parts.map((part) => [
      part.type,
      part.value,
    ])
  );

  return `${values.year}-${values.month}-${values.day}`;
}

function recordWorkDate(record: AttendanceWorkerRecord) {
  return cleanText(record.workDate) || toRiyadhDateKey(record.serverTime);
}

function recordVerification(
  record?: AttendanceWorkerRecord
): AttendanceVerification | undefined {
  if (!record) return undefined;

  return {
    location: record.location,
    workZoneId:
      cleanText(record.zoneId) || undefined,
    workZoneName:
      cleanText(record.zoneName) || undefined,
    distanceMeters:
      record.distanceMeters == null
        ? undefined
        : Math.max(
            0,
            Math.round(
              Number(record.distanceMeters)
            )
          ),
  };
}

function recordMatchesEmployee(
  record: AttendanceWorkerRecord,
  employeeUid: string,
  employeeId: string
) {
  const recordUid = cleanText(record.employeeUid);
  const recordDocId = cleanText(record.employeeDocId);
  const aliases = new Set([employeeUid, employeeId].map(cleanText).filter(Boolean));
  const hasMatch = aliases.has(recordUid) || aliases.has(recordDocId);
  if (hasMatch && ((recordUid && !aliases.has(recordUid)) || (recordDocId && !aliases.has(recordDocId)))) {
    throw new Error("attendance_record_ownership_conflict");
  }
  return hasMatch;
}

function toAttendanceRawRecord(record: AttendanceWorkerRecord): AttendanceRawRecord {
  return {
    id: record.id,
    type: record.type,
    result: record.result,
    serverTime: record.serverTime,
    clientTime: record.clientTime || null,
    location: record.location,
    zoneId: record.zoneId || null,
    zoneName: record.zoneName || null,
    distanceMeters:
      record.distanceMeters == null
        ? null
        : Number(record.distanceMeters),
  };
}

function getRecordDateKeysInRange(
  records: AttendanceWorkerRecord[],
  fromDate: string,
  toDate: string
) {
  const dates = new Set<string>();

  for (const record of records) {
    const date = recordWorkDate(record);

    if (date && date >= fromDate && date <= toDate) {
      dates.add(date);
    }
  }

  return Array.from(dates).sort();
}

function buildAttendanceDay(
  records: AttendanceWorkerRecord[],
  employeeId: string,
  date: string
): StaffAttendanceToday {
  const allowed = records
    .filter(
      (record) =>
        record.result === "allowed" &&
        recordWorkDate(record) === date
    )
    .sort(
      (left, right) =>
        Date.parse(left.serverTime) -
        Date.parse(right.serverTime)
    );

  const checkIn = allowed.find(
    (record) => record.type === "check_in"
  );

  const checkOut = [...allowed]
    .reverse()
    .find(
      (record) => record.type === "check_out"
    );

  const status =
    checkOut
      ? "checked_out"
      : checkIn
        ? "checked_in"
        : "not_started";

  return {
    id: date,
    employeeId,
    date,
    status,
    checkInAtClient:
      checkIn?.serverTime || undefined,
    checkOutAtClient:
      checkOut?.serverTime || undefined,
    checkInVerification:
      recordVerification(checkIn),
    checkOutVerification:
      recordVerification(checkOut),
    records: allowed.map(toAttendanceRawRecord),
  };
}

export async function getAttendanceForDateFromWorker(
  input: {
    employeeUid: string;
    employeeId: string;
    date: string;
  }
) {
  const result =
    await fetchCompleteAttendanceRecordsFromWorker({
      employeeUid: input.employeeUid,
      employeeDocId: input.employeeId,
      fromDate: input.date,
      toDate: input.date,
      result: "allowed",
    });

  const activeWorkDate =
    result.state?.status === "checked_in"
      ? cleanText(result.state.workDate)
      : "";

  if (activeWorkDate && activeWorkDate !== input.date) {
    const activeResult =
      await fetchCompleteAttendanceRecordsFromWorker({
        employeeUid: input.employeeUid,
        employeeDocId: input.employeeId,
        fromDate: activeWorkDate,
        toDate: activeWorkDate,
        result: "allowed",
      });

    return buildAttendanceDay(
      activeResult.records,
      input.employeeId,
      activeWorkDate
    );
  }

  const day = buildAttendanceDay(
    result.records,
    input.employeeId,
    input.date
  );

  if (
    result.state?.expiredIncomplete === true &&
    cleanText(result.state.workDate) === input.date &&
    day.status === "checked_in"
  ) {
    return {
      ...day,
      status: "incomplete" as const,
    };
  }

  return day;
}

export async function listAttendanceByDateRangeFromWorker(
  input: {
    employeeUid: string;
    employeeId: string;
    fromDate: string;
    toDate: string;
  }
): Promise<StaffAttendanceWithId[]> {
  const result =
    await fetchCompleteAttendanceRecordsFromWorker({
      employeeUid: input.employeeUid,
      employeeDocId: input.employeeId,
      fromDate: input.fromDate,
      toDate: input.toDate,
      result: "allowed",
    });

  const dates = new Set<string>();

  for (const record of result.records) {
    const date = recordWorkDate(record);

    if (
      date &&
      date >= input.fromDate &&
      date <= input.toDate
    ) {
      dates.add(date);
    }
  }

  return Array.from(dates)
    .sort()
    .map((date) =>
      buildAttendanceDay(
        result.records,
        input.employeeId,
        date
      )
    );
}

export type AttendanceWorkerEmployeeRef = {
  employeeUid: string;
  employeeId: string;
};

export async function listAttendanceForEmployeesDateFromWorker(
  input: {
    employees: AttendanceWorkerEmployeeRef[];
    date: string;
  }
): Promise<StaffAttendanceToday[]> {
  const date = cleanText(input.date);
  const employees: AttendanceWorkerEmployeeRef[] = [];
  const seenEmployeeIds = new Set<string>();

  for (
    const rawEmployee of Array.isArray(input.employees)
      ? input.employees
      : []
  ) {
    const employeeUid = cleanText(rawEmployee?.employeeUid);
    const employeeId = cleanText(rawEmployee?.employeeId);

    if (!employeeId || seenEmployeeIds.has(employeeId)) {
      continue;
    }

    seenEmployeeIds.add(employeeId);
    employees.push({
      employeeUid,
      employeeId,
    });
  }

  if (!date || !employees.length) {
    return [];
  }

  // Load the entire team's records for the selected day in one paginated request
  // instead of issuing one HTTP request per employee.
  const complete = await fetchCompleteAttendanceRecordsFromWorker({
    employeeUid: "",
    employeeDocId: "",
    fromDate: date,
    toDate: date,
    result: "allowed",
  });
  const allRecords = complete.records;

  attendanceDebug(
    `team-batch date=${date}`,
    `employees=${employees.length}`,
    `records=${allRecords.length}`
  );

  return employees.map((employee) => {
    const employeeRecords = allRecords.filter((record) =>
      recordMatchesEmployee(
        record,
        employee.employeeUid,
        employee.employeeId
      )
    );

    return buildAttendanceDay(
      employeeRecords,
      employee.employeeId,
      date
    );
  });
}

export async function listAttendanceByDateRangeForEmployeeFromWorker(
  input: {
    employeeUid?: string;
    employeeId: string;
    employeeDocId?: string;
    employeeIds?: unknown[];
    fromDate: string;
    toDate: string;
  }
): Promise<StaffAttendanceWithId[]> {
  const employeeUid = cleanText(input.employeeUid);
  const employeeId = cleanText(input.employeeId);
  const employeeDocId = cleanText(input.employeeDocId) || employeeId;
  const fromDate = cleanText(input.fromDate);
  const toDate = cleanText(input.toDate);

  if (!employeeDocId || employeeDocId !== employeeId || !fromDate || !toDate) {
    throw new Error("attendance_employee_identity_unavailable");
  }

  attendanceDebug(
    `employeeUid=${employeeUid}`,
    `employeeId=${employeeDocId}`,
    `range=${fromDate}..${toDate}`
  );

  const result = await fetchCompleteAttendanceRecordsFromWorker({
    employeeUid,
    employeeDocId,
    fromDate,
    toDate,
    result: "allowed",
  });

  const employeeRecords = result.records;
  if (employeeRecords.some(record => !recordMatchesEmployee(record, result.employee?.employeeUid || "", employeeDocId))) {
    throw new Error("attendance_record_ownership_conflict");
  }

  const dates = getRecordDateKeysInRange(employeeRecords, fromDate, toDate);

  attendanceDebug(
    `matched-records=${employeeRecords.length}`,
    `dates=${JSON.stringify(dates)}`
  );

  return dates.map((date) =>
      buildAttendanceDay(
        employeeRecords,
        employeeId,
        date
      )
    );
}


export type AttendanceAdminAdjustmentResponse = import("./attendanceOperationClient").AttendanceOperationResult & {
  ok: boolean;
  action?: string;
  date?: string;
  clearedRecords?: number;
  records?: Array<{
    id: string;
    type: AttendanceWorkerType;
    action: "created" | "updated" | "excluded" | "restored";
    serverTime: string;
  }>;
  message?: string;
  detail?: string;
};

export async function adjustAttendanceDayFromWorker(
  input: {
    employeeUid: string;
    employeeId: string;
    date: string;
    checkInTime?: string;
    checkOutTime?: string;
    clearCheckIn?: boolean;
    clearCheckOut?: boolean;
    note?: string;
  }
) {
  const payload =
    await requestAttendanceWorker<AttendanceAdminAdjustmentResponse>(
      "/attendance/admin-adjustment",
      {
        method: "POST",
        body: JSON.stringify({
          employeeUid: cleanText(input.employeeUid),
          employeeDocId: cleanText(input.employeeId),
          date: cleanText(input.date),
          checkInTime: cleanText(input.checkInTime),
          checkOutTime: cleanText(input.checkOutTime),
          clearCheckIn: input.clearCheckIn === true,
          clearCheckOut: input.clearCheckOut === true,
          note: cleanText(input.note),
        }),
      }
    );

  if (payload.ok !== true) {
    throw new Error(
      cleanText(
        payload.message ||
          payload.detail ||
          "تعذر تعديل بصمة الموظفة."
      )
    );
  }

  return payload;
}

export async function reviewAttendancePunchFromWorker(input: {
  employeeUid: string;
  employeeId: string;
  date: string;
  recordId: string;
  expectedServerTime: string;
  action: "exclude_record" | "restore_record" | "correct_record_time";
  correctedDate?: string;
  correctedTime?: string;
  note: string;
}) {
  const payload = await requestAttendanceWorker<AttendanceAdminAdjustmentResponse>(
    "/attendance/admin-adjustment", {
      method: "POST",
      body: JSON.stringify({
        employeeUid: cleanText(input.employeeUid),
        employeeDocId: cleanText(input.employeeId),
        date: cleanText(input.date),
        recordId: cleanText(input.recordId),
        expectedServerTime: cleanText(input.expectedServerTime),
        action: input.action,
        ...(input.action === "correct_record_time" ? { correctedDate: cleanText(input.correctedDate), correctedTime: cleanText(input.correctedTime) } : {}),
        note: cleanText(input.note),
      }),
    }
  );
  if (payload.ok !== true) throw new Error(cleanText(payload.message || payload.detail || "attendance_review_failed"));
  return payload;
}

export async function clearAttendanceDayFromWorker(
  input: {
    employeeUid: string;
    employeeId: string;
    date: string;
    note?: string;
  }
) {
  const payload =
    await requestAttendanceWorker<AttendanceAdminAdjustmentResponse>(
      "/attendance/admin-adjustment",
      {
        method: "POST",
        body: JSON.stringify({
          employeeUid: cleanText(input.employeeUid),
          employeeDocId: cleanText(input.employeeId),
          date: cleanText(input.date),
          action: "clear",
          clear: true,
          note: cleanText(input.note),
        }),
      }
    );

  if (payload.ok !== true) {
    throw new Error(
      cleanText(
        payload.message ||
          payload.detail ||
          "تعذر مسح بصمة الموظفة."
      )
    );
  }

  return payload;
}

export function getAttendanceWorkerMessage(
  response: AttendanceWorkerResponse
) {
  if (response.result === "allowed") {
    return response.type === "check_in"
      ? "تم تسجيل الحضور بنجاح"
      : "تم تسجيل الانصراف بنجاح";
  }

  if (response.rejectionReason === "outside_zone") {
    return [
      "أنت خارج نطاق العمل",
      response.distanceMeters != null
        ? `المسافة الفعلية ${Math.round(response.distanceMeters)} م`
        : "",
      response.allowedRadiusMeters != null
        ? `نصف القطر المسموح ${Math.round(response.allowedRadiusMeters)} م`
        : "",
    ].filter(Boolean).join(" · ") + ". تأكدي من تفعيل الموقع الدقيق، ثم اضغطي البصمة مجددًا لإعادة قياس GPS. لن تُقبل البصمة ما دمت خارج النطاق.";
  }

  if (response.rejectionReason === "zone_not_assigned") {
    return "نطاق الحضور غير معيّن لهذه الموظفة. يرجى تحديد نطاق الحضور من ملف الموظفة.";
  }

  if (response.rejectionReason === "attendance_zone_mismatch") {
    return "نطاق الحضور المرسل لا يطابق النطاق المعيّن للموظفة.";
  }

  if (response.rejectionReason === "zone_not_found") {
    return "النطاق المعيّن للموظفة غير موجود أو لم تتم مزامنته مع خادم الحضور.";
  }

  switch (response.rejectionReason) {
    case "poor_accuracy":
      return `دقة الموقع ضعيفة${
        response.accuracy != null
          ? ` (${Math.round(
              response.accuracy
            )} م)`
          : ""
      }. فعّل الموقع الدقيق وWi-Fi ثم حاول مرة أخرى.`;

    case "outside_zone":
      return `أنت خارج نطاق العمل${
        response.distanceMeters != null
          ? ` · المسافة ${Math.round(
              response.distanceMeters
            )} م`
          : ""
      }.`;

    case "office_ip_mismatch":
      return "يجب الاتصال بشبكة الإنترنت الخاصة بالفرع.";

    case "office_ip_unavailable":
      return "تعذر التحقق من شبكة الفرع.";

    case "duplicate_check_in":
      return "تم تسجيل الحضور لهذا اليوم بالفعل.";

    case "not_checked_in":
      return "يجب تسجيل الحضور قبل تسجيل الانصراف.";

    case "check_in_window_closed":
      return "انتهت مهلة تسجيل الحضور. تم إغلاق بصمة الحضور، ويرجى مراجعة الإدارة.";

    case "not_scheduled_workday":
      return "اليوم راحة أسبوعية أو غير مجدول للعمل، لذلك لا تتوفر بصمة الحضور.";

    case "zone_not_found":
      return "لم يتم العثور على نطاق حضور مرتبط بالموظفة.";

    case "zone_invalid":
      return "إعدادات نطاق الحضور غير مكتملة.";

    default:
      return "تعذر قبول عملية الحضور الآن.";
  }
}

export type AttendanceSecuritySummary = {
  date: string;
  punchesToday: number;
  checkInsToday: number;
  checkOutsToday: number;
  rejectedToday: number;
  checkedInNow: number;
  newDevicesToday: number;
  sharedDevices: number;
  openAlerts: number;
  averageAccuracy: number | null;
};

export type AttendanceDeviceAssignment = {
  employeeUid: string;
  employeeDocId?: string | null;
  employeeName?: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  recordsCount: number;
  allowedCount: number;
  rejectedCount: number;
  isPrimary: boolean;
};

export type AttendanceSecurityDevice = {
  deviceId: string;
  firstSeenAt: string;
  lastSeenAt: string;
  firstSeenEmployeeUid?: string | null;
  lastSeenEmployeeUid?: string | null;
  platform?: string | null;
  userAgent?: string | null;
  language?: string | null;
  timeZone?: string | null;
  appVariant?: string | null;
  appVersion?: string | null;
  screenSize?: string | null;
  standalone?: boolean;
  totalRecords: number;
  allowedRecords: number;
  rejectedRecords: number;
  trustStatus: "new" | "trusted" | "blocked";
  notes?: string | null;
  trustedByUid?: string | null;
  trustedAt?: string | null;
  blockedByUid?: string | null;
  blockedAt?: string | null;
  assignments: AttendanceDeviceAssignment[];
};

export type AttendanceSecurityEvent = {
  id: string;
  eventType:
    | "new_device"
    | "device_changed"
    | "shared_device"
    | "blocked_device_attempt"
    | "rejected_punch"
    | "poor_accuracy";
  severity: "info" | "warning" | "critical";
  employeeUid: string;
  employeeDocId?: string | null;
  employeeName?: string | null;
  deviceId?: string | null;
  recordId?: string | null;
  title: string;
  detail?: string | null;
  metadata?: Record<string, unknown>;
  status: "open" | "resolved" | "ignored";
  resolvedByUid?: string | null;
  resolvedAt?: string | null;
  createdAt: string;
  updatedAt: string;
};

export type AttendanceSecurityDashboard = {
  summary: AttendanceSecuritySummary;
  records: AttendanceWorkerRecord[];
  devices: AttendanceSecurityDevice[];
  alerts: AttendanceSecurityEvent[];
  zones: WorkZone[];
};

export async function fetchAttendanceSecurityDashboard(input: {
  employeeUid?: string;
  fromDate?: string;
  toDate?: string;
  result?: AttendanceWorkerResult;
  type?: AttendanceWorkerType;
  deviceId?: string;
  alertStatus?: "open" | "resolved" | "ignored";
  limit?: number;
} = {}): Promise<AttendanceSecurityDashboard> {
  const payload = await requestAttendanceWorker<{
    ok?: boolean;
    summary?: AttendanceSecuritySummary;
    records?: AttendanceWorkerRecord[];
    devices?: AttendanceSecurityDevice[];
    alerts?: AttendanceSecurityEvent[];
    zones?: unknown[];
    message?: string;
    detail?: string;
  }>(
    "/attendance/admin/dashboard",
    { method: "GET" },
    {
      employeeUid: cleanText(input.employeeUid),
      fromDate: cleanText(input.fromDate),
      toDate: cleanText(input.toDate),
      result: input.result,
      type: input.type,
      deviceId: cleanText(input.deviceId),
      alertStatus: input.alertStatus || "open",
      limit: String(Math.min(200, Math.max(1, Number(input.limit || 100)))),
    }
  );

  if (payload.ok !== true || !payload.summary) {
    throw new Error(
      cleanText(payload.message || payload.detail) ||
        "تعذر تحميل مركز متابعة البصمة."
    );
  }

  return {
    summary: payload.summary,
    records: Array.isArray(payload.records) ? payload.records : [],
    devices: Array.isArray(payload.devices) ? payload.devices : [],
    alerts: Array.isArray(payload.alerts) ? payload.alerts : [],
    zones: Array.isArray(payload.zones)
      ? payload.zones.map((raw: any) => ({
          id: cleanText(raw?.id),
          name: cleanText(raw?.name || raw?.title || raw?.id),
          lat: Number(raw?.lat ?? raw?.center?.lat ?? raw?.center_lat ?? 0),
          lng: Number(raw?.lng ?? raw?.center?.lng ?? raw?.center_lng ?? 0),
          radiusMeters: Math.max(0, Number(raw?.radiusMeters ?? raw?.radius_meters ?? 0)),
          active: raw?.active !== false && Number(raw?.active ?? 1) !== 0,
          createdAt: raw?.createdAt ?? raw?.created_at,
          updatedAt: raw?.updatedAt ?? raw?.updated_at,
        }))
      : [],
  };
}

export async function updateAttendanceDeviceStatus(input: {
  deviceId: string;
  trustStatus: "new" | "trusted" | "blocked";
  notes?: string;
}) {
  const deviceId = cleanText(input.deviceId);
  if (!deviceId) throw new Error("معرف الجهاز غير موجود.");
  return requestAttendanceWorker<{
    ok: boolean;
    deviceId: string;
    trustStatus: "new" | "trusted" | "blocked";
    notes?: string | null;
  }>(`/attendance/admin/devices/${encodeURIComponent(deviceId)}`, {
    method: "PATCH",
    body: JSON.stringify({
      trustStatus: input.trustStatus,
      notes: cleanText(input.notes),
    }),
  });
}

export async function updateAttendanceSecurityEventStatus(input: {
  eventId: string;
  status: "open" | "resolved" | "ignored";
}) {
  const eventId = cleanText(input.eventId);
  if (!eventId) throw new Error("معرف التنبيه غير موجود.");
  return requestAttendanceWorker<{
    ok: boolean;
    id: string;
    status: "open" | "resolved" | "ignored";
  }>(`/attendance/admin/security-events/${encodeURIComponent(eventId)}`, {
    method: "PATCH",
    body: JSON.stringify({ status: input.status }),
  });
}
