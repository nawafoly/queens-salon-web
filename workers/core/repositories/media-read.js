import { AppError } from "../errors.js";
import { authorizeMediaPurpose } from "./media-upload.js";

const IMAGE_TYPES = new Map([
  ["jpg", "image/jpeg"],
  ["png", "image/png"],
  ["webp", "image/webp"],
]);

const FILE_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp)$/i;

function fail(status, code) {
  throw new AppError(status, code);
}

function safeSegment(value) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > 256
  ) {
    fail(403, "media_read:invalid_identity");
  }

  return encodeURIComponent(value.trim());
}

export function resolveMediaReadPolicy({
  ctx,
  purpose,
  fileName,
  salonId,
}) {
  if (
    typeof fileName !== "string" ||
    !FILE_PATTERN.test(fileName)
  ) {
    fail(400, "media_read:invalid_file_name");
  }

  const extension = fileName.split(".").pop().toLowerCase();

  if (purpose === "booking-hair-guide") {
    return {
      storageKey:
        `managed-media/v1/${safeSegment(salonId)}/booking-hair-guide/${fileName}`,
      visibility: "public",
      contentType: IMAGE_TYPES.get(extension),
    };
  }

  if (
    purpose !== "client-avatar" &&
    purpose !== "employee-avatar"
  ) {
    fail(400, "media_read:invalid_purpose");
  }

  if (!ctx || ctx.salonId !== salonId) {
    fail(403, "media_read:tenant_mismatch");
  }

  const policy = authorizeMediaPurpose(ctx, purpose);

  return {
    storageKey: `${policy.prefix}/${fileName}`,
    visibility: "private",
    contentType: IMAGE_TYPES.get(extension),
  };
}

export async function readAuthorizedMedia(input, env) {
  const policy = resolveMediaReadPolicy(input);

  if (
    env?.PUBLIC_MEDIA_BUCKET &&
    env?.PRIVATE_MEDIA_BUCKET &&
    env.PUBLIC_MEDIA_BUCKET === env.PRIVATE_MEDIA_BUCKET
  ) {
    fail(503, "media_read:storage_isolation_required");
  }

  const bucket = policy.visibility === "public"
    ? env?.PUBLIC_MEDIA_BUCKET
    : env?.PRIVATE_MEDIA_BUCKET;

  if (!bucket) {
    fail(503, "media_read:storage_not_configured");
  }

  const object = await bucket.get(policy.storageKey);

  if (!object) {
    fail(404, "media_read:not_found");
  }

  if (
    object.customMetadata?.purpose !== input.purpose ||
    object.customMetadata?.visibility !== policy.visibility ||
    object.httpMetadata?.contentType !== policy.contentType
  ) {
    fail(404, "media_read:invalid_object");
  }

  if (!object.body) {
    fail(404, "media_read:not_found");
  }

  const headers = new Headers({
    "Content-Type": policy.contentType,
    "Content-Disposition": "inline",
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": policy.visibility === "public"
      ? "public, max-age=300"
      : "private, no-store",
    "Content-Security-Policy": "default-src 'none'; sandbox",
  });

  return new Response(object.body, {
    status: 200,
    headers,
  });
}