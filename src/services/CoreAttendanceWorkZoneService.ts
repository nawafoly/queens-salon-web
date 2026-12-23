import { auth, getAuthSessionGeneration } from "./firebase";
import { getAttendanceWorkerBaseUrl } from "./attendanceEndpoint";



export type CoreAttendanceWorkZone = {
  id: string;
  name: string;
  lat: number;
  lng: number;
  radiusMeters: number;
  ipRestricted?: boolean;
  active: boolean;
  createdAt?: string | null;
  updatedAt?: string | null;
};

function cleanText(value: unknown) {
  return String(value ?? "").trim();
}

function workerBaseUrl() {
  return getAttendanceWorkerBaseUrl();
}

async function request<T>(pathname: string, init: RequestInit = {}): Promise<T> {
  const user = auth.currentUser;
  const generation = getAuthSessionGeneration();

  if (!user || user.isAnonymous) {
    throw new Error("attendance_auth_required");
  }

  const assertSession = () => {
    if (
      auth.currentUser !== user ||
      getAuthSessionGeneration() !== generation
    ) {
      throw new Error("attendance_auth_session_changed");
    }
  };

  const url = `${workerBaseUrl()}${pathname}`;

  assertSession();

  const token = await user.getIdToken();

  assertSession();

  const headers = new Headers(init.headers);

  headers.set("Accept", "application/json");
  headers.set("Authorization", `Bearer ${token}`);

  if (init.body) {
    headers.set("Content-Type", "application/json");
  }

  const response = await fetch(url, {
    ...init,
    headers,
    cache: "no-store",
    redirect: "error",
  });

  assertSession();

  const payload = await response.json().catch(() => null);

  assertSession();

  if (!response.ok || !payload ||
      typeof payload !== "object" ||
      Array.isArray(payload) ||
      payload.ok === false) {

    const error = new Error(
      cleanText(payload?.message || payload?.detail) ||
      `attendance_worker_${response.status}`
    ) as Error & { status?: number };

    error.status = response.status;

    throw error;
  }

  return payload as T;
}

function normalizeZone(raw: any): CoreAttendanceWorkZone {
  return {
    id: cleanText(raw?.id),
    name: cleanText(raw?.name || raw?.id),
    lat: Number(raw?.center?.lat ?? raw?.lat ?? 0),
    lng: Number(raw?.center?.lng ?? raw?.lng ?? 0),
    radiusMeters: Math.max(10, Number(raw?.radiusMeters ?? raw?.radius_meters ?? 100) || 100),
    ipRestricted: Boolean(cleanText(raw?.officeIp ?? raw?.office_ip)),
    active: raw?.active !== false && raw?.active !== 0,
    createdAt: cleanText(raw?.createdAt ?? raw?.created_at) || null,
    updatedAt: cleanText(raw?.updatedAt ?? raw?.updated_at) || null,
  };
}

export async function listCoreAttendanceWorkZones(): Promise<CoreAttendanceWorkZone[]> {
  const payload = await request<{ zones?: any[] }>("/attendance/work-zones");
  return (Array.isArray(payload?.zones) ? payload.zones : [])
    .map(normalizeZone)
    .filter((zone) => zone.id)
    .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name, "ar"));
}

export async function getCoreAttendanceWorkZone(id: string): Promise<CoreAttendanceWorkZone | null> {
  const cleanId = cleanText(id);
  if (!cleanId) return null;
  return (await listCoreAttendanceWorkZones()).find((zone) => zone.id === cleanId) || null;
}

export async function saveCoreAttendanceWorkZone(zone: CoreAttendanceWorkZone): Promise<CoreAttendanceWorkZone> {
  const id = cleanText(zone.id);
  if (!id) throw new Error("معرف نطاق الحضور مطلوب.");
  const payload = await request<{ zone?: any }>("/attendance/work-zones", {
    method: "POST",
    body: JSON.stringify({
      id,
      name: cleanText(zone.name) || id,
      type: "radius",
      center: { lat: Number(zone.lat), lng: Number(zone.lng) },
      radiusMeters: Number(zone.radiusMeters),
      active: zone.active !== false,
    }),
  });
    if (
    !payload?.zone ||
    typeof payload.zone !== "object" ||
    Array.isArray(payload.zone) ||
    cleanText(payload.zone.id) !== id
  ) {
    throw new Error("attendance_work_zone_unconfirmed");
  }

  return normalizeZone(payload.zone);
}

export async function deleteCoreAttendanceWorkZone(id: string) {
  const cleanId = cleanText(id);
  if (!cleanId) return;
  try {
    await request(`/attendance/work-zones/${encodeURIComponent(cleanId)}`, { method: "DELETE" });
  } catch (error) {
    if (Number((error as any)?.status) === 404) return;
    throw error;
  }
}
