import { createRemoteJWKSet, jwtVerify } from "jose";
import { handleAttendanceRequest, recoverPendingAttendanceOperations } from "./attendance-worker.js";
import {
  assertAccountCanAuthenticate,
  getAccountByFirebaseUid,
  getActiveEmployeeLink,
  getEffectivePermissions,
} from "./core/repositories/accounts.js";

const DEFAULT_FIREBASE_PROJECT_ID = "waves-hotel-dashboard";
const DEFAULT_SALON_ID = "main";

const FIREBASE_JWKS = createRemoteJWKSet(
  new URL(
    "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"
  )
);

const DEFAULT_ALLOWED_ORIGINS = new Set([
  "http://localhost",
  "https://localhost",
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:5174",
  "http://127.0.0.1:5174",
  "http://localhost:4173",
  "http://127.0.0.1:4173",
  "https://queens-salon-web.vercel.app",
  "capacitor://localhost",
  "ionic://localhost",
  "https://queens-salon-web-gnxk.vercel.app",
]);

const DEFAULT_ALLOWED_ORIGIN_PATTERNS = [
  /^http:\/\/localhost:\d+$/i,
  /^http:\/\/127\.0\.0\.1:\d+$/i,
  /^https:\/\/queens-salon-web(?:-[a-z0-9-]+)?\.vercel\.app$/i,
];

const KNOWN_ROLES = new Set([
  "owner",
  "admin",
  "hr",
  "reception",
  "accountant",
  "staff",
  "client",
  "guest",
]);

const ROLE_ALIASES = {
  user: "client",
  employee: "staff",
  receptionist: "reception",
  human_resources: "hr",
  "human-resources": "hr",
  "human resources": "hr",
  administrator: "admin",
  super_admin: "admin",
  "super-admin": "admin",
};


const ACTIVE_TRUE_VALUES = new Set([
  "active",
  "enabled",
  "true",
  "1",
  "yes",
]);

const ACTIVE_FALSE_VALUES = new Set([
  "inactive",
  "disabled",
  "archived",
  "deleted",
  "pending",
  "false",
  "0",
  "no",
  "blocked",
]);

const PRIVILEGED_STATUS_FALLBACK_ROLES = new Set(["owner", "admin"]);

const PERMISSION_SCHEMA_VERSION = 3;
const PERMISSION_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

const ATTENDANCE_PERMISSION_KEYS = new Set([
  "attendance.own.view",
  "attendance.view",
  "attendance.records.create",
  "attendance.records.update",
  "attendance.records.delete",
  "attendance.absences.manage",
  "attendance.leaves.manage",
  "attendance.export",
  "attendance.settings.manage",
]);

const ROLE_ATTENDANCE_PERMISSIONS = {
  owner: [...ATTENDANCE_PERMISSION_KEYS],
  admin: [
    "attendance.own.view",
    "attendance.view",
    "attendance.records.create",
    "attendance.records.update",
    "attendance.absences.manage",
    "attendance.leaves.manage",
    "attendance.export",
    "attendance.settings.manage",
  ],
  hr: [
    "attendance.own.view",
    "attendance.view",
    "attendance.records.create",
    "attendance.records.update",
    "attendance.absences.manage",
    "attendance.leaves.manage",
    "attendance.export",
  ],
  reception: ["attendance.own.view", "attendance.view"],
  accountant: ["attendance.view", "attendance.export"],
  staff: ["attendance.own.view"],
  client: [],
  guest: [],
};

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(recoverPendingAttendanceOperations(env.ATTENDANCE_DB,env.CORE_DB));
  },
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return withCors(new Response(null, { status: 204 }), request, env);
    }

    const url = new URL(request.url);

    if (url.pathname === "/health") {
      return withCors(
        json(200, {
          ok: true,
          service: "malikat-attendance",
          firebaseProjectId: getExpectedProjectId(env),
          salonId: getSalonId(env),
          databaseReady: Boolean(env?.ATTENDANCE_DB),
          coreDatabaseReady: Boolean(env?.CORE_DB),
        }),
        request,
        env
      );
    }

    if (!url.pathname.startsWith("/attendance/")) {
      return withCors(
        json(404, {
          ok: false,
          message: "not_found",
        }),
        request,
        env
      );
    }

    if (!env?.ATTENDANCE_DB) {
      return withCors(
        json(500, {
          ok: false,
          message: "missing_attendance_d1_binding",
        }),
        request,
        env
      );
    }

    const boundSalonId = cleanText(env.ATTENDANCE_DB_SALON_ID);
    if (boundSalonId && boundSalonId !== getSalonId(env)) {
      return withCors(json(503, { ok: false, message: "attendance_binding_tenant_mismatch" }), request, env);
    }
    if (!boundSalonId && url.searchParams.get("snapshot") === "required") {
      return withCors(json(503, { ok: false, message: "attendance_binding_tenant_unconfigured" }), request, env);
    }

    try {
      const response = await handleAttendanceRequest({
        request,
        url,
        db: env.ATTENDANCE_DB,
        directoryDb: env.CORE_DB || null,
        salonId: getSalonId(env),
        resolveRequesterContext: currentRequest =>
          resolveRequesterContext(currentRequest, env, env.ATTENDANCE_DB),
      });

      return withCors(response, request, env);
    } catch (error) {
      console.error("[attendance] unhandled worker error", error);
      return withCors(
        json(500, {
          ok: false,
          message: "attendance_worker_unhandled_error",
        }),
        request,
        env
      );
    }
  },
};

// ATTENDANCE_CORE_D1_AUTHORITY_V3
async function resolveRequesterContext(request, env, db) {
  const idToken = readBearerToken(request);

  if (!idToken) {
    return {
      ok: false,
      response: json(401, {
        ok: false,
        message: "missing_firebase_id_token",
      }),
    };
  }

  const verifiedToken =
    await verifyFirebaseIdToken(idToken, env);

  if (!verifiedToken.ok) {
    return {
      ok: false,
      response: json(401, {
        ok: false,
        message: "invalid_firebase_id_token",
        detail: verifiedToken.error || null,
      }),
    };
  }

  const uid = verifiedToken.uid;
  const tokenEmail = verifiedToken.email;
  const salonId = getSalonId(env);
  const coreDb = env?.CORE_DB || null;

  if (!coreDb) {
    return {
      ok: false,
      response: json(503, {
        ok: false,
        message: "missing_core_d1_binding",
      }),
    };
  }

  let account;

  try {
    account = await getAccountByFirebaseUid(
      coreDb,
      salonId,
      uid
    );

    assertAccountCanAuthenticate(account);
  } catch (error) {
    const code = cleanText(
      error?.code ||
      error?.message ||
      "ACCOUNT_ACCESS_DENIED"
    );

    const message =
      code === "ACCOUNT_NOT_PROVISIONED"
        ? "account_not_provisioned"
        : code === "ACCOUNT_PENDING"
          ? "account_pending"
          : code === "ACCOUNT_DISABLED"
            ? "account_disabled"
            : code === "ACCOUNT_DELETED"
              ? "account_deleted"
              : "account_access_denied";

    return {
      ok: false,
      response: json(403, {
        ok: false,
        message,
        code,
      }),
    };
  }

  const [
    effectivePermissions,
    employeeLink,
  ] = await Promise.all([
    getEffectivePermissions(
      coreDb,
      salonId,
      account
    ),

    getActiveEmployeeLink(
      coreDb,
      salonId,
      account.id
    ),
  ]);

  const role = normalizeRole(
    account.primary_role
  );

  const attendancePermissions =
    normalizeAttendancePermissions(
      effectivePermissions
    );

  const runtime = {
    role,
    isActive: true,
    permissionVersion:
      PERMISSION_SCHEMA_VERSION,

    permissions:
      attendancePermissions,

    permissionsAllow:
      attendancePermissions,

    permissionsDeny: [],

    sources: {
      coreD1: true,
      firebaseIdentity: true,
    },
  };

  const linkedEmployeeId = firstText(employeeLink?.employee_id);
  const employeeProfileEnabled = Boolean(linkedEmployeeId);

  const identityData = {
    uid,
    firebaseUid: uid,

    email: firstText(
      account.email,
      tokenEmail
    ),

    displayName: firstText(
      account.display_name,
      account.email
    ),

    role,
    primaryRole: role,

    active: true,
    status: "active",

    employeeProfileEnabled,

    linkedEmployeeId,
    employeeId: linkedEmployeeId,
  };

  return {
    ok: true,

    idToken,
    uid,

    email:
      identityData.email,

    runtime,

    userData:
      identityData,

    adminUserData: null,

    authSource:
      "firebase_jwt+core_d1",

    permissionCache: {
      hit: false,
      expiresAt: null,
    },

  };
}

function createVerifiedTokenRuntime(role) {
  const normalizedRole = normalizeRole(role);
  const effectivePermissions = resolveAttendancePermissions({
    role: normalizedRole,
    permissions: [],
    permissionOverrides: null,
    permissionVersion: 0,
  });

  return {
    role: normalizedRole,
    isActive: true,
    permissionVersion: 0,
    permissions: effectivePermissions,
    permissionsAllow: effectivePermissions,
    permissionsDeny: [],
    sources: {
      token: true,
    },
  };
}

async function verifyFirebaseIdToken(idToken, env) {
  const expectedProjectId = getExpectedProjectId(env);

  try {
    const { payload } = await jwtVerify(idToken, FIREBASE_JWKS, {
      algorithms: ["RS256"],
      audience: expectedProjectId,
      issuer: `https://securetoken.google.com/${expectedProjectId}`,
    });

    const uid = cleanText(payload?.user_id || payload?.sub);
    const email = cleanText(payload?.email).toLowerCase();
    const issuedAt = Number(payload?.iat || 0);
    const authTime = Number(payload?.auth_time || 0);
    const nowSeconds = Math.floor(Date.now() / 1000);

    if (
      !uid ||
      uid.length > 128 ||
      !Number.isFinite(issuedAt) ||
      issuedAt > nowSeconds + 60 ||
      (authTime && (!Number.isFinite(authTime) || authTime > nowSeconds + 60))
    ) {
      return {
        ok: false,
        error: "invalid_firebase_token_claims",
      };
    }

    return {
      ok: true,
      payload,
      projectId: expectedProjectId,
      uid,
      email,
    };
  } catch (error) {
    return {
      ok: false,
      error: cleanText(error?.code || error?.message) || "firebase_token_verification_failed",
    };
  }
}

async function loadRequesterAttendanceIdentity(db, uid) {
  const cleanUid = cleanText(uid);

  if (!db || !cleanUid) {
    return {
      employeeDocId: "",
      lastZoneId: "",
    };
  }

  try {
    const state = await db
      .prepare(
        `
        SELECT employee_doc_id, last_zone_id
        FROM attendance_state
        WHERE employee_uid = ?
        LIMIT 1
      `
      )
      .bind(cleanUid)
      .first();

    const latestRecord = await db
      .prepare(
        `
        SELECT employee_doc_id, zone_id
        FROM attendance_records
        WHERE employee_uid = ?
        ORDER BY server_time DESC, id DESC
        LIMIT 1
      `
      )
      .bind(cleanUid)
      .first();

    return {
      employeeDocId: firstText(
        state?.employee_doc_id,
        latestRecord?.employee_doc_id
      ),
      lastZoneId: firstText(
        state?.last_zone_id,
        latestRecord?.zone_id
      ),
    };
  } catch (error) {
    console.warn("[attendance] D1 requester identity lookup failed", error);
    return {
      employeeDocId: "",
      lastZoneId: "",
    };
  }
}

async function loadPermissionCache(db, uid) {
  const cleanUid = cleanText(uid);
  if (!db || !cleanUid) return null;

  try {
    const row = await db
      .prepare(
        `
        SELECT uid, email, role, active, permission_version,
               permissions_json, overrides_enabled_json,
               overrides_disabled_json, effective_permissions_json,
               source, cached_at, expires_at
        FROM attendance_permission_cache
        WHERE uid = ?
        LIMIT 1
      `
      )
      .bind(cleanUid)
      .first();

    if (!row) return null;

    const expiresAt = cleanText(row.expires_at);
    if (!expiresAt || Date.parse(expiresAt) <= Date.now()) {
      await deletePermissionCache(db, cleanUid);
      return null;
    }

    const role = normalizeRole(row.role);
    const cachedEffectivePermissions = normalizeAttendancePermissions(
      safeJsonArray(row.effective_permissions_json)
    );
    const permissions =
      role === "owner" || !cachedEffectivePermissions.length
        ? resolveAttendancePermissions({
            role,
            permissions: safeJsonArray(row.permissions_json),
            permissionOverrides: {
              enabled: safeJsonArray(row.overrides_enabled_json),
              disabled: safeJsonArray(row.overrides_disabled_json),
            },
            permissionVersion: Number(row.permission_version || 0) || 0,
          })
        : cachedEffectivePermissions;

    return {
      role,
      isActive:
        Number(row.active) === 1 ||
        PRIVILEGED_STATUS_FALLBACK_ROLES.has(role),
      permissionVersion: Number(row.permission_version || 0) || 0,
      permissions,
      permissionsAllow: permissions,
      permissionsDeny: normalizeAttendancePermissions(
        safeJsonArray(row.overrides_disabled_json)
      ),
      cachedAt: cleanText(row.cached_at) || null,
      expiresAt,
      sources: {
        permissionCache: true,
        cacheSource: cleanText(row.source) || "core_d1",
      },
    };
  } catch (error) {
    console.warn("[attendance] permission cache lookup failed", error);
    return null;
  }
}

async function savePermissionCache(db, { uid, email, runtime, source }) {
  const cleanUid = cleanText(uid);
  if (!db || !cleanUid || !runtime) return;

  const now = new Date();
  const expiresAt = new Date(
    now.getTime() + PERMISSION_CACHE_TTL_MS
  ).toISOString();

  try {
    await db
      .prepare(
        `
        INSERT INTO attendance_permission_cache (
          uid, email, role, active, permission_version, permissions_json,
          overrides_enabled_json, overrides_disabled_json,
          effective_permissions_json, source, cached_at, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(uid) DO UPDATE SET
          email = excluded.email,
          role = excluded.role,
          active = excluded.active,
          permission_version = excluded.permission_version,
          permissions_json = excluded.permissions_json,
          overrides_enabled_json = excluded.overrides_enabled_json,
          overrides_disabled_json = excluded.overrides_disabled_json,
          effective_permissions_json = excluded.effective_permissions_json,
          source = excluded.source,
          cached_at = excluded.cached_at,
          expires_at = excluded.expires_at
      `
      )
      .bind(
        cleanUid,
        cleanText(email) || null,
        normalizeRole(runtime.role),
        runtime.isActive ? 1 : 0,
        Number(runtime.permissionVersion || 0) || 0,
        JSON.stringify(normalizeAttendancePermissions(runtime.permissions)),
        "[]",
        JSON.stringify(
          normalizeAttendancePermissions(runtime.permissionsDeny)
        ),
        JSON.stringify(
          normalizeAttendancePermissions(runtime.permissionsAllow)
        ),
        cleanText(source) || "core_d1",
        now.toISOString(),
        expiresAt
      )
      .run();
  } catch (error) {
    console.warn("[attendance] permission cache write failed", error);
  }
}

async function deletePermissionCache(db, uid) {
  const cleanUid = cleanText(uid);
  if (!db || !cleanUid) return;

  try {
    await db
      .prepare("DELETE FROM attendance_permission_cache WHERE uid = ?")
      .bind(cleanUid)
      .run();
  } catch (error) {
    console.warn("[attendance] permission cache delete failed", error);
  }
}

function safeJsonArray(value) {
  try {
    const parsed = JSON.parse(cleanText(value) || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const AUTHORITY_ROLE_WEIGHT = {
  owner: 700,
  admin: 600,
  hr: 500,
  reception: 400,
  accountant: 350,
  staff: 300,
  client: 200,
  guest: 100,
};

function selectAuthoritativePermissionProfile({ userData, adminData }) {
  const candidates = [
    userData ? { data: userData, source: "users" } : null,
    adminData ? { data: adminData, source: "admin_users" } : null,
  ].filter(Boolean);

  if (!candidates.length) return null;

  return candidates.sort((left, right) => {
    const leftRole = normalizeRole(left.data?.role || left.data?.roleKey);
    const rightRole = normalizeRole(right.data?.role || right.data?.roleKey);
    const roleDiff =
      (AUTHORITY_ROLE_WEIGHT[rightRole] || 0) -
      (AUTHORITY_ROLE_WEIGHT[leftRole] || 0);

    if (roleDiff !== 0) return roleDiff;

    const versionDiff =
      (Number(right.data?.permissionVersion || 0) || 0) -
      (Number(left.data?.permissionVersion || 0) || 0);

    if (versionDiff !== 0) return versionDiff;

    // admin_users is the transitional authority for privileged internal accounts.
    return right.source === "admin_users" ? 1 : -1;
  })[0];
}

function createRuntime(data) {
  if (!data || typeof data !== "object") {
    return {
      role: "guest",
      isActive: false,
      permissionVersion: 0,
      permissions: [],
      permissionsAllow: [],
      permissionsDeny: [],
      sources: { profile: false },
    };
  }

  const role = normalizeRole(data.role || data.roleKey);
  const permissionVersion = Number(data.permissionVersion || 0) || 0;
  const permissionOverrides = normalizePermissionOverridesObject(
    data.permissionOverrides
  );
  const permissions = resolveAttendancePermissions({
    role,
    permissions: data.permissions,
    permissionOverrides,
    permissionVersion,
    legacyAllow: data.permissionsAllow,
    legacyDeny: data.permissionsDeny,
  });

  return {
    role,
    isActive: resolveActive(data, role),
    permissionVersion,
    permissions,
    permissionsAllow: permissions,
    permissionsDeny: uniqueStrings(
      ...permissionOverrides.disabled,
      ...normalizeStringArray(data.permissionsDeny)
    ),
    sources: { profile: true },
  };
}

function resolveAttendancePermissions({
  role,
  permissions,
  permissionOverrides,
  permissionVersion,
  legacyAllow,
  legacyDeny,
}) {
  const normalizedRole = normalizeRole(role);

  if (normalizedRole === "owner") {
    return [...ATTENDANCE_PERMISSION_KEYS];
  }

  const base = new Set(
    ROLE_ATTENDANCE_PERMISSIONS[normalizedRole] || []
  );
  const stored = normalizeAttendancePermissions(permissions);
  const overrides = normalizePermissionOverridesObject(permissionOverrides);
  const version = Number(permissionVersion || 0) || 0;

  if (
    normalizedRole !== "admin" &&
    version >= PERMISSION_SCHEMA_VERSION &&
    Array.isArray(permissions) &&
    !overrides.enabled.length &&
    !overrides.disabled.length
  ) {
    base.clear();
    stored.forEach(permission => base.add(permission));
  } else {
    overrides.enabled.forEach(permission => base.add(permission));
    overrides.disabled.forEach(permission => base.delete(permission));
  }

  normalizeAttendancePermissions(legacyAllow).forEach(permission =>
    base.add(permission)
  );
  normalizeAttendancePermissions(legacyDeny).forEach(permission =>
    base.delete(permission)
  );

  return [...ATTENDANCE_PERMISSION_KEYS].filter(permission =>
    base.has(permission)
  );
}

function normalizeAttendancePermissions(input) {
  return normalizeStringArray(input).filter(permission =>
    ATTENDANCE_PERMISSION_KEYS.has(permission)
  );
}

function normalizePermissionOverridesObject(input) {
  const value = input && typeof input === "object" ? input : {};
  return {
    enabled: normalizeAttendancePermissions(
      value.enabled || value.added || value.add
    ),
    disabled: normalizeAttendancePermissions(
      value.disabled || value.removed || value.remove
    ),
  };
}

function normalizeRole(value) {
  const role = cleanText(value).toLowerCase();

  if (KNOWN_ROLES.has(role)) {
    return role;
  }

  return ROLE_ALIASES[role] || "guest";
}

function hasExplicitInactiveStatus(data) {
  const status = cleanText(data?.status || data?.accountStatus).toLowerCase();

  return (
    status === "disabled" ||
    status === "archived" ||
    status === "deleted" ||
    status === "pending" ||
    status === "blocked" ||
    data?.disabled === true ||
    data?.archived === true ||
    data?.deleted === true ||
    Boolean(data?.deletedAt) ||
    Boolean(data?.deleted_at)
  );
}

function resolveActive(data, role = "guest") {
  const normalizedRole = normalizeRole(role);
  const status = cleanText(data?.status || data?.accountStatus).toLowerCase();

  if (hasExplicitInactiveStatus(data)) {
    return false;
  }

  if (
    PRIVILEGED_STATUS_FALLBACK_ROLES.has(normalizedRole) &&
    !status
  ) {
    return true;
  }

  for (const value of [
    data?.active,
    data?.isActive,
    data?.status,
  ]) {
    const parsed = parseActiveValue(value);

    if (parsed !== null) {
      return parsed;
    }
  }

  return true;
}

function parseActiveValue(value) {
  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value === "number") {
    if (value === 1) return true;
    if (value === 0) return false;
  }

  const normalized = cleanText(value).toLowerCase();

  if (!normalized) return null;
  if (ACTIVE_TRUE_VALUES.has(normalized)) return true;
  if (ACTIVE_FALSE_VALUES.has(normalized)) return false;

  return null;
}

function readBearerToken(request) {
  const header = cleanText(
    request.headers.get("Authorization")
  );

  if (!header.toLowerCase().startsWith("bearer ")) {
    return "";
  }

  return header.slice(7).trim();
}

function decodeJwtPayload(token) {
  try {
    const encodedPayload =
      String(token || "").split(".")[1] || "";

    const normalized = encodedPayload
      .replace(/-/g, "+")
      .replace(/_/g, "/");

    const padding =
      normalized.length % 4 === 0
        ? ""
        : "=".repeat(4 - (normalized.length % 4));

    return JSON.parse(atob(normalized + padding));
  } catch {
    return null;
  }
}

function getExpectedProjectId(env) {
  if (getSalonId(env) === "staging" && !cleanText(env?.FIREBASE_PROJECT_ID)) {
    throw new Error("staging_firebase_project_required");
  }
  return (
    cleanText(env?.FIREBASE_PROJECT_ID) ||
    DEFAULT_FIREBASE_PROJECT_ID
  );
}

function getSalonId(env) {
  return cleanText(env?.SALON_ID) || DEFAULT_SALON_ID;
}

function getAllowedOrigins(env) {
  const configured = cleanText(env?.CORS_ALLOWED_ORIGINS)
    .split(",")
    .map(value => value.trim())
    .filter(Boolean);

  if (getSalonId(env) === "staging") return new Set(configured);
  return new Set([
    ...DEFAULT_ALLOWED_ORIGINS,
    ...configured,
  ]);
}

function resolveCorsOrigin(request, env) {
  const origin = cleanText(request.headers.get("Origin"));

  if (!origin) return "";

  if (getAllowedOrigins(env).has(origin)) {
    return origin;
  }
  if (getSalonId(env) === "staging") return "";

  return DEFAULT_ALLOWED_ORIGIN_PATTERNS.some(pattern =>
    pattern.test(origin)
  )
    ? origin
    : "";
}

function withCors(response, request, env) {
  const headers = new Headers(response.headers);
  const origin = resolveCorsOrigin(request, env);

  if (origin) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.append("Vary", "Origin");
  }

  headers.set(
    "Access-Control-Allow-Methods",
    "GET,POST,PATCH,DELETE,OPTIONS"
  );

  headers.set(
    "Access-Control-Allow-Headers",
    "Content-Type,Authorization,Accept"
  );

  headers.set("Access-Control-Max-Age", "86400");

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function normalizeStringArray(value) {
  return Array.isArray(value)
    ? value.map(cleanText).filter(Boolean)
    : [];
}

function uniqueStrings(...values) {
  return Array.from(
    new Set(values.map(cleanText).filter(Boolean))
  );
}

function firstText(...values) {
  for (const value of values) {
    const text = cleanText(value);

    if (text) return text;
  }

  return "";
}

function cleanText(value) {
  return String(value ?? "").trim();
}

function json(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
