type VercelResponse = {
  setHeader(name: string, value: string): void;
  status(code: number): VercelResponse;
  json(body: unknown): VercelResponse;
};

export default function handler(
  _request: unknown,
  response: VercelResponse
) {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");

  return response.status(410).json({
    ok: false,
    error: "r2_presign:retired",
  });
}