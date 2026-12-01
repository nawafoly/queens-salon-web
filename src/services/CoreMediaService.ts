import { captureAuthSession } from "./authSessionGuard";
import { requireCoreWorkerUrl } from "../config/dataSourceFlags";

export type MediaPurpose =
  | "client-avatar"
  | "employee-avatar"
  | "booking-hair-guide";

export type PrivateMediaPurpose =
  | "client-avatar"
  | "employee-avatar";

export type MediaReceipt = {
  storageKey: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  purpose: MediaPurpose;
  visibility: "public" | "private";
};

type AuthSession = ReturnType<typeof captureAuthSession>;

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const FILE_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(jpg|png|webp)$/i;

const IMAGE_TYPES = new Map([
  ["jpg", "image/jpeg"],
  ["png", "image/png"],
  ["webp", "image/webp"],
]);

function validatePurpose(purpose: MediaPurpose) {
  if (
    ![
      "client-avatar",
      "employee-avatar",
      "booking-hair-guide",
    ].includes(purpose)
  ) {
    throw new Error("media_client:invalid_purpose");
  }
}

function validateFileName(fileName: string) {
  if (
    typeof fileName !== "string" ||
    !FILE_PATTERN.test(fileName)
  ) {
    throw new Error("media_client:invalid_file_name");
  }

  return fileName;
}

function baseUrl() {
  return requireCoreWorkerUrl().replace(/\/+$/, "");
}

function readPath(
  purpose: MediaPurpose,
  fileName: string
) {
  validatePurpose(purpose);
  validateFileName(fileName);

  return `${baseUrl()}/api/core/media/read/${purpose}/${fileName}`;
}

function contentTypeFor(fileName: string) {
  return IMAGE_TYPES.get(
    fileName.split(".").pop()?.toLowerCase() || ""
  );
}

async function readError(response: Response) {
  const payload = await response.json().catch(() => null);

  return new Error(
    typeof payload?.error === "string"
      ? payload.error
      : `media_client:http_${response.status}`
  );
}

export async function uploadCoreMedia(
  purpose: MediaPurpose,
  file: Blob,
  session: AuthSession = captureAuthSession()
): Promise<MediaReceipt> {
  session.assertCurrent();

  validatePurpose(purpose);

  if (!file || file.size <= 0) {
    throw new Error("media_client:empty_image");
  }

  if (file.size > MAX_IMAGE_BYTES) {
    throw new Error("media_client:image_too_large");
  }

  if (
    !["image/jpeg", "image/png", "image/webp"].includes(file.type)
  ) {
    throw new Error("media_client:unsupported_image_type");
  }

  const url = `${baseUrl()}/api/core/media/upload/${purpose}`;

  const token = await session.getToken();

  session.assertCurrent();

  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": file.type,
      Accept: "application/json",
    },
    body: file,
    cache: "no-store",
    redirect: "error",
    credentials: "omit",
  });

  session.assertCurrent();

  if (!response.ok) {
    const error = await readError(response);
    session.assertCurrent();
    throw error;
  }

  const payload = await response.json();

  session.assertCurrent();

  const data = payload?.data;

  if (
    response.status !== 201 ||
    payload?.ok !== true ||
    !data ||
    typeof data.storageKey !== "string" ||
    data.purpose !== purpose ||
    data.contentType !== file.type ||
    data.sizeBytes !== file.size
  ) {
    throw new Error("media_client:upload_unconfirmed");
  }

  const expectedVisibility =
    purpose === "booking-hair-guide"
      ? "public"
      : "private";

  const parts = data.storageKey.split("/");

  const expectedLength =
    expectedVisibility === "public" ? 5 : 6;

  if (
    data.visibility !== expectedVisibility ||
    parts.length !== expectedLength ||
    parts[0] !== "managed-media" ||
    parts[1] !== "v1" ||
    !parts[2] ||
    parts[3] !== purpose
  ) {
    throw new Error("media_client:invalid_storage_receipt");
  }

  if (
    purpose === "client-avatar" &&
    parts[4] !== encodeURIComponent(session.uid)
  ) {
    throw new Error("media_client:owner_mismatch");
  }

  const fileName = validateFileName(
    parts[parts.length - 1]
  );

  if (contentTypeFor(fileName) !== file.type) {
    throw new Error("media_client:invalid_storage_receipt");
  }

  return {
    storageKey: data.storageKey,
    fileName,
    contentType: data.contentType,
    sizeBytes: data.sizeBytes,
    purpose,
    visibility: expectedVisibility,
  };
}

export function getPublicMediaUrl(fileName: string) {
  return readPath("booking-hair-guide", fileName);
}

export async function readPrivateMedia(
  purpose: PrivateMediaPurpose,
  fileName: string,
  session: AuthSession = captureAuthSession()
): Promise<Blob> {
  session.assertCurrent();

  if (
    purpose !== "client-avatar" &&
    purpose !== "employee-avatar"
  ) {
    throw new Error("media_client:invalid_private_purpose");
  }

  const url = readPath(purpose, fileName);

  const token = await session.getToken();

  session.assertCurrent();

  const response = await fetch(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${token}`,
    },
    cache: "no-store",
    redirect: "error",
    credentials: "omit",
  });

  session.assertCurrent();

  if (!response.ok) {
    const error = await readError(response);
    session.assertCurrent();
    throw error;
  }

  if (
    response.headers.get("Content-Type") !==
    contentTypeFor(fileName)
  ) {
    throw new Error("media_client:unexpected_content_type");
  }

  const blob = await response.blob();

  session.assertCurrent();

  if (
    !blob.size ||
    blob.size > MAX_IMAGE_BYTES ||
    blob.type !== contentTypeFor(fileName)
  ) {
    throw new Error("media_client:invalid_image_response");
  }

  return blob;
}