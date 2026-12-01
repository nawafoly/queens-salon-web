export function validateAttendanceEndpoint(
  configured: unknown,
  allowLocalHttp = false
): string {
  const value = typeof configured === "string"
    ? configured.trim()
    : "";

  if (!value) {
    throw new Error("attendance_worker_url_missing");
  }

  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw new Error("attendance_worker_url_invalid");
  }

  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  ) {
    throw new Error("attendance_worker_url_invalid");
  }

  const loopback = [
    "localhost",
    "127.0.0.1",
    "[::1]"
  ].includes(url.hostname);

  if (url.protocol !== "https:" &&
      !(allowLocalHttp && loopback && url.protocol === "http:")) {
    throw new Error("attendance_worker_url_insecure");
  }

  if (loopback && !allowLocalHttp) {
    throw new Error("attendance_worker_url_local_forbidden");
  }

  return url.origin;
}

export function getAttendanceWorkerBaseUrl(): string {
  return validateAttendanceEndpoint(
    import.meta.env.VITE_ATTENDANCE_WORKER_URL,
    import.meta.env.DEV === true
  );
}