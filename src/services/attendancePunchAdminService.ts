import { getAttendanceWorkerBaseUrl } from "./attendanceEndpoint";
import { auth, getAuthSessionGeneration } from "./firebase";
import { attendanceOperationRequest, type AttendanceOperationResult } from "./attendanceOperationClient";



function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function getWorkerBaseUrl() {
  return getAttendanceWorkerBaseUrl();
}

type SelectiveClearResponse = AttendanceOperationResult & {
  ok?: boolean;
  action?: string;
  date?: string;
  clearedRecords?: number;
  message?: string;
  detail?: string;
};

async function postSelectiveClear(body: Record<string, unknown>) {
  const currentUser = auth.currentUser;
  const expectedGeneration = getAuthSessionGeneration();
  if (!currentUser || currentUser.isAnonymous) {
    throw new Error("يجب تسجيل الدخول قبل تعديل سجل الحضور.");
  }
  const requestUrl = getWorkerBaseUrl() + "/attendance/admin-adjustment";
  const mutation = await attendanceOperationRequest(currentUser.uid,body);

  const assertCurrentSession = () => {
    if (auth.currentUser !== currentUser || getAuthSessionGeneration() !== expectedGeneration) {
      throw new Error("attendance_auth_session_changed");
    }
  };
  const execute = async (forceRefreshToken: boolean) => {
    assertCurrentSession();
    const idToken = await currentUser.getIdToken(forceRefreshToken);
    assertCurrentSession();
    const response = await fetch(
      requestUrl,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${idToken}`,
          "Content-Type": "application/json",
        },
        cache: "no-store",
        redirect: "error",
        body: JSON.stringify(mutation.body),
      }
    );
    const payload = (await response.json().catch(() => null)) as SelectiveClearResponse | null;
    assertCurrentSession();
    return { response, payload };
  };

  let result;
  try { result = await execute(false); }
  catch {
    throw new Error(`انقطع الاتصال قبل تأكيد النتيجة؛ قد يكون الحضور محفوظًا. أعد المحاولة بنفس معرّف العملية: ${mutation.body.operationId}. Connection lost before confirmation; attendance may be saved. Retry the same operation.`);
  }
  if (result.response.status === 401 || result.response.status === 403) {
    result = await execute(true);
  }

  const { response, payload } = result;
  if (!response.ok || payload?.ok !== true) {
    throw new Error(
      cleanText(payload?.message || payload?.detail) ||
        `attendance_worker_request_failed_${response.status}`
    );
  }

  mutation.finish(payload);
  return payload;
}

export async function clearAttendancePunchTimeFromWorker(input: {
  employeeUid: string;
  employeeId: string;
  date: string;
  recordIds?: string[];
  serverTimes?: string[];
  note?: string;
}) {
  const recordIds = Array.from(
    new Set((input.recordIds || []).map(cleanText).filter(Boolean))
  );
  const serverTimes = Array.from(
    new Set((input.serverTimes || []).map(cleanText).filter(Boolean))
  );

  if (!cleanText(input.employeeId) || !cleanText(input.date)) {
    throw new Error("تعذر تحديد الموظفة أو تاريخ البصمة.");
  }
  if (!recordIds.length && !serverTimes.length) {
    throw new Error("تعذر تحديد سجل الوقت المطلوب مسحه.");
  }

  return postSelectiveClear({
    ...(cleanText(input.employeeUid) ? { employeeUid: cleanText(input.employeeUid) } : {}),
    employeeDocId: cleanText(input.employeeId),
    date: cleanText(input.date),
    action: "clear",
    clear: true,
    recordIds,
    serverTimes,
    note: cleanText(input.note),
  });
}
