import { auth, getAuthSessionGeneration } from "./firebase";
// CORE D1 ONLY — do not add Firestore fallback.
import { coreApiRequest } from "./coreApiClient";

export type CoreSetting<T = unknown> = {
  salon_id: string;
  setting_key: string;
  value_json: string;
  visibility: "public" | "private" | string;
  updated_by_uid?: string | null;
  updated_at: string;
  value: T;
};

const SETTINGS_READ_TTL_MS = 60_000;

type CachedSetting = {
  value: CoreSetting<unknown> | null;
  fetchedAt: number;
};

const settingCache = new Map<string, CachedSetting>();
const settingRequests = new Map<string, Promise<CoreSetting<unknown> | null>>();

let cacheUser = auth.currentUser;
let cacheGeneration = getAuthSessionGeneration();
let settingsCacheRevision = 0;

function captureSettingsContext() {
  const user = auth.currentUser;
  const generation = getAuthSessionGeneration();

  if (
    cacheUser !== user ||
    cacheGeneration !== generation
  ) {
    settingCache.clear();
    settingRequests.clear();

    settingsCacheRevision++;
    cacheUser = user;
    cacheGeneration = generation;
  }

  const revision = settingsCacheRevision;

  function assertCurrent() {
    if (
      auth.currentUser !== user ||
      getAuthSessionGeneration() !== generation
    ) {
      throw new Error("settings_session_changed");
    }
  }

  return {
    assertCurrent,

    canCache() {
      assertCurrent();
      return revision === settingsCacheRevision;
    },
  };
}

function cacheCanServeStale() {
  const pageIsInactive =
    typeof document !== "undefined" && document.visibilityState !== "visible";
  const browserIsOffline =
    typeof navigator !== "undefined" && navigator.onLine === false;
  return pageIsInactive || browserIsOffline;
}

function readCachedSetting<T>(key: string): CoreSetting<T> | null | undefined {
  const cached = settingCache.get(key);
  if (!cached) return undefined;
  const isFresh = Date.now() - cached.fetchedAt < SETTINGS_READ_TTL_MS;
  if (!isFresh && !cacheCanServeStale()) return undefined;
  return cached.value as CoreSetting<T> | null;
}

function cacheSetting<T>(key: string, value: CoreSetting<T> | null) {
  settingCache.set(key, {
    value: value as CoreSetting<unknown> | null,
    fetchedAt: Date.now(),
  });
}

export const CoreSettingsService = {
  list(prefix?: string) {
    const context = captureSettingsContext();

    return coreApiRequest<CoreSetting[]>(
      "/api/core/settings",
      { query: { prefix } }
    ).then(value => {
      context.assertCurrent();
      return value;
    });
  },
  get<T>(key: string): Promise<CoreSetting<T> | null> {
    const context = captureSettingsContext();
    const normalizedKey = String(key || "").trim();
    const cached = readCachedSetting<T>(normalizedKey);
    if (cached !== undefined) return Promise.resolve(cached);

    const existing = settingRequests.get(normalizedKey);
    if (existing) return existing as Promise<CoreSetting<T> | null>;

    const request = coreApiRequest<CoreSetting<T> | null>(
      `/api/core/settings/${encodeURIComponent(normalizedKey)}`
    )
      .then((value) => {
        context.assertCurrent();

        if (context.canCache()) {
          cacheSetting(normalizedKey, value);
        }

        return value;
      })
      .finally(() => {
        if (settingRequests.get(normalizedKey) === request) {
          settingRequests.delete(normalizedKey);
        }
      });

    settingRequests.set(
      normalizedKey,
      request as Promise<CoreSetting<unknown> | null>
    );
    return request;
  },
  save<T>(key: string, value: T, visibility: "public" | "private" = "private") {
    const context = captureSettingsContext();
    const normalizedKey = String(key || "").trim();
    return coreApiRequest<CoreSetting<T>>(
      `/api/core/settings/${encodeURIComponent(normalizedKey)}`,
      { method: "PATCH", body: { value, visibility } }
    ).then((saved) => {
      context.assertCurrent();

      if (context.canCache()) {
        settingsCacheRevision++;
        settingRequests.delete(normalizedKey);
        cacheSetting(normalizedKey, saved);
      }

      return saved;
    });
  },
  invalidate(key?: string) {
    captureSettingsContext();
    settingsCacheRevision++;

    const normalizedKey = String(key || "").trim();
    if (normalizedKey) {
      settingCache.delete(normalizedKey);
      settingRequests.delete(normalizedKey);
      return;
    }
    settingCache.clear();
    settingRequests.clear();
  },
};
