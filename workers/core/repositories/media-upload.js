import { AppError } from "../errors.js";
import { requirePermission } from "./accounts.js";

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const IMAGE_TYPES = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
]);

function fail(status, code) {
  throw new AppError(status, code);
}

function clean(value) {
  return typeof value === "string" ? value.trim() : "";
}

function safeSegment(value) {
  const segment = clean(value);

  if (!segment || segment.length > 256) {
    fail(403, "media_upload:invalid_identity");
  }

  return encodeURIComponent(segment);
}

export function authorizeMediaPurpose(ctx, purpose) {
  if (
    !ctx?.user ||
    ctx.guestAccess ||
    !clean(ctx.identity?.uid) ||
    ctx.identity?.claims?.firebase?.sign_in_provider === "anonymous"
  ) {
    fail(401, "media_upload:login_required");
  }

  if (
    ctx.user.status !== "active" ||
    ctx.user.deleted_at ||
    !ctx.salonId
  ) {
    fail(403, "media_upload:account_inactive");
  }

  const salon = safeSegment(ctx.salonId);

  switch (purpose) {
    case "client-avatar":
      if (ctx.role !== "client") {
        fail(403, "media_upload:client_role_required");
      }

      return {
        prefix: `managed-media/v1/${salon}/client-avatar/${safeSegment(ctx.identity.uid)}`,
        visibility: "private",
      };

    case "employee-avatar":
      requirePermission(ctx, "workspace.employee_portal.view");

      if (!clean(ctx.employeeId)) {
        fail(403, "media_upload:employee_link_required");
      }

      return {
        prefix: `managed-media/v1/${salon}/employee-avatar/${safeSegment(ctx.employeeId)}`,
        visibility: "private",
      };

    case "booking-hair-guide":
      if (!["owner", "admin"].includes(ctx.role)) {
        fail(403, "media_upload:admin_role_required");
      }

      requirePermission(ctx, "settings.booking.manage");

      return {
        prefix: `managed-media/v1/${salon}/booking-hair-guide`,
        visibility: "public",
      };

    default:
      fail(400, "media_upload:invalid_purpose");
  }
}

export function detectImageType(bytes) {
  if (!(bytes instanceof Uint8Array)) return "";

  if (
    bytes.length >= 4 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff &&
    bytes[bytes.length - 2] === 0xff &&
    bytes[bytes.length - 1] === 0xd9
  ) {
    return "image/jpeg";
  }

  const png = [137, 80, 78, 71, 13, 10, 26, 10];

  if (
    bytes.length >= 33 &&
    png.every((value, index) => bytes[index] === value) &&
    String.fromCharCode(...bytes.subarray(12, 16)) === "IHDR"
  ) {
    return "image/png";
  }

  if (
    bytes.length >= 20 &&
    String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF" &&
    String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP" &&
    ["VP8 ", "VP8L", "VP8X"].includes(
      String.fromCharCode(...bytes.subarray(12, 16))
    )
  ) {
    return "image/webp";
  }

  return "";
}

export async function readBoundedImage(request) {
  const declaredType = clean(
    request.headers.get("Content-Type")
  ).split(";")[0].toLowerCase();

  if (!IMAGE_TYPES.has(declaredType)) {
    fail(415, "media_upload:unsupported_image_type");
  }

  const length = request.headers.get("Content-Length");

  if (length !== null) {
    if (!/^\d+$/.test(length)) {
      fail(400, "media_upload:invalid_content_length");
    }

    if (Number(length) > MAX_IMAGE_BYTES) {
      fail(413, "media_upload:image_too_large");
    }
  }

  if (!request.body) {
    fail(400, "media_upload:empty_image");
  }

  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;

  try {
    while (true) {
      const result = await reader.read();

      if (result.done) break;

      size += result.value.byteLength;

      if (size > MAX_IMAGE_BYTES) {
        await reader.cancel().catch(() => {});
        fail(413, "media_upload:image_too_large");
      }

      chunks.push(result.value);
    }
  } finally {
    reader.releaseLock();
  }

  if (!size) {
    fail(400, "media_upload:empty_image");
  }

  const bytes = new Uint8Array(size);
  let offset = 0;

  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const detectedType = detectImageType(bytes);

  if (!detectedType || detectedType !== declaredType) {
    fail(415, "media_upload:image_signature_mismatch");
  }

  return {
    bytes,
    size,
    contentType: detectedType,
    extension: IMAGE_TYPES.get(detectedType),
  };
}

export async function uploadAuthorizedMedia(
  ctx,
  purpose,
  request,
  env
) {
  const policy = authorizeMediaPurpose(ctx, purpose);

  if (!env?.FILES_BUCKET) {
    fail(503, "media_upload:storage_not_configured");
  }

  const image = await readBoundedImage(request);

  const storageKey =
    `${policy.prefix}/${crypto.randomUUID()}.${image.extension}`;

  const stored = await env.FILES_BUCKET.put(
    storageKey,
    image.bytes,
    {
      onlyIf: {
        etagDoesNotMatch: "*",
      },
      httpMetadata: {
        contentType: image.contentType,
        cacheControl: "no-store",
      },
      customMetadata: {
        purpose,
        visibility: policy.visibility,
      },
    }
  );

  if (!stored) {
    fail(409, "media_upload:storage_conflict");
  }

  return {
    storageKey,
    contentType: image.contentType,
    sizeBytes: image.size,
    purpose,
    visibility: policy.visibility,
  };
}