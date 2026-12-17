import { timingSafeEqual } from "node:crypto";

type Request = {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
};

type Response = {
  setHeader(name: string, value: string): void;
  status(code: number): Response;
  json(body: unknown): void;
};

function equal(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export default async function handler(req: Request, res: Response) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");

  const finish = (status: number, data: unknown) =>
    res.status(status).json(data);

  if (
    process.env.VERCEL_ENV !== "preview" ||
    process.env.VERCEL_GIT_COMMIT_REF !== "feat/malikat-assistant-v2-refinement"
  ) {
    console.warn("ASSISTANT_QA_ENV_CHECK", {
      preview: process.env.VERCEL_ENV === "preview",
      branchMatches: process.env.VERCEL_GIT_COMMIT_REF === "feat/malikat-assistant-v2-refinement",
      environmentPresent: Boolean(process.env.VERCEL_ENV),
      branchPresent: Boolean(process.env.VERCEL_GIT_COMMIT_REF)
    });

    return finish(404, { ok: false });
  }

  const token = process.env.ASSISTANT_AI_QA_TOKEN;
  const access = process.env.ASSISTANT_QA_ACCESS_CODE;

  if (!token || !access) {
    return finish(503, { ok: false });
  }

  if (req.method !== "POST") {
    return finish(405, { ok: false });
  }

  const supplied = req.headers["x-assistant-qa-access"];

  if (typeof supplied !== "string" || !equal(supplied, access)) {
    return finish(401, { ok: false });
  }

  try {
    const body = typeof req.body === "string"
      ? JSON.parse(req.body)
      : req.body as Record<string, unknown> | undefined;

    if (
      !body ||
      body.synthetic !== true ||
      typeof body.text !== "string" ||
      !body.text.trim() ||
      body.text.length > 500
    ) {
      return finish(400, { ok: false });
    }

    const payload = JSON.stringify({
      synthetic: true,
      text: body.text,
      history: body.history ?? [],
      catalog: body.catalog ?? []
    });

    if (Buffer.byteLength(payload) > 262144) {
      return finish(413, { ok: false });
    }

    const upstream = await fetch(
      "https://malikat-staging-core-api.maedin.workers.dev/api/core/assistant-ai/interpret",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json"
        },
        body: payload,
        signal: AbortSignal.timeout(15000),
        redirect: "error"
      }
    );

    if (!upstream.ok) {
      return finish(upstream.status, {
        ok: false,
        fallback: "v2"
      });
    }

    return finish(200, await upstream.json());

  } catch {
    return finish(503, {
      ok: false,
      fallback: "v2"
    });
  }
}