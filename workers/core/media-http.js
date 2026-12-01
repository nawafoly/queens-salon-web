import { readAuthorizedMedia } from "./repositories/media-read.js";
import { requireAuthenticatedUser } from "./auth-context.js";
import { uploadAuthorizedMedia } from "./repositories/media-upload.js";

const ROUTE =
  /^\/api\/core\/media\/upload\/(client-avatar|employee-avatar|booking-hair-guide)$/;

export function isMediaRequest(request) {
  return new URL(request.url).pathname.startsWith(
    "/api/core/media/"
  );
}

function responseHeaders(request, env) {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Vary": "Origin",
  });

  const origin = request.headers.get("Origin");

  const allowedOrigins = String(env?.ALLOWED_ORIGINS || "")
    .split(",")
    .map(value => value.trim())
    .filter(Boolean);

  if (origin && allowedOrigins.includes(origin)) {
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    headers.set(
      "Access-Control-Allow-Headers",
      "Authorization, Content-Type"
    );
  }

  return headers;
}

function json(request, env, status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: responseHeaders(request, env),
  });
}

export async function handleMediaRequest(
  request,
  env,
  dependencies = {}
) {
  const path = new URL(request.url).pathname;
  const route = ROUTE.exec(path);

  const readRoute =
    /^\/api\/core\/media\/read\/(client-avatar|employee-avatar|booking-hair-guide)\/([0-9a-f-]+\.(?:jpg|png|webp))$/i.exec(path);

  if (!route && !readRoute) {
    return json(request, env, 404, {
      ok: false,
      error: "media_upload:not_found",
    });
  }

  const origin = request.headers.get("Origin");

  if (
    origin &&
    !responseHeaders(request, env).has("Access-Control-Allow-Origin")
  ) {
    return json(request, env, 403, {
      ok: false,
      error: "media_upload:origin_forbidden",
    });
  }

  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: responseHeaders(request, env),
    });
  }

  if (
    (route && request.method !== "POST") ||
    (readRoute && request.method !== "GET")
  ) {
    return json(request, env, 405, {
      ok: false,
      error: "media_upload:method_not_allowed",
    });
  }

  try {
    const authenticate =
      dependencies.authenticate || requireAuthenticatedUser;

    const upload =
      dependencies.upload || uploadAuthorizedMedia;

    if (readRoute) {
      const purpose = readRoute[1];
      const fileName = readRoute[2];

      const isPublic = purpose === "booking-hair-guide";

      const ctx = isPublic
        ? null
        : await authenticate(request, env);

      const salonId = isPublic
        ? String(env.SALON_ID || "").trim()
        : ctx?.salonId;

      if (!salonId) {
        return json(request, env, 503, {
          ok: false,
          error: "media_read:tenant_not_configured",
        });
      }

      const response = await readAuthorizedMedia({
        ctx,
        purpose,
        fileName,
        salonId,
      }, env);

      const headers = new Headers(response.headers);
      const corsHeaders = responseHeaders(request, env);

      for (const [key, value] of corsHeaders) {
        if (
          key.toLowerCase().startsWith("access-control-") ||
          key.toLowerCase() === "vary"
        ) {
          headers.set(key, value);
        }
      }

      return new Response(response.body, {
        status: response.status,
        headers,
      });
    }

    const ctx = await authenticate(request, env);

    const purpose = route[1];

    const bucket = purpose === "booking-hair-guide"
      ? env.PUBLIC_MEDIA_BUCKET
      : env.PRIVATE_MEDIA_BUCKET;

    if (!bucket) {
      return json(request, env, 503, {
        ok: false,
        error: "media_upload:storage_not_configured",
      });
    }

    if (
      env.PUBLIC_MEDIA_BUCKET &&
      env.PRIVATE_MEDIA_BUCKET &&
      env.PUBLIC_MEDIA_BUCKET === env.PRIVATE_MEDIA_BUCKET
    ) {
      return json(request, env, 503, {
        ok: false,
        error: "media_upload:storage_isolation_required",
      });
    }

    const data = await upload(ctx, purpose, request, {
      FILES_BUCKET: bucket,
    });

    return json(request, env, 201, {
      ok: true,
      data,
    });
  } catch (error) {
    const status =
      Number.isInteger(error?.status) &&
      error.status >= 400 &&
      error.status < 500
        ? error.status
        : 503;

    const code =
      status < 500 && typeof error?.code === "string"
        ? error.code
        : "media_upload:service_unavailable";

    return json(request, env, status, {
      ok: false,
      error: code,
    });
  }
}