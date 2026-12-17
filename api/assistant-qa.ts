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

const stagingCore = "https://malikat-staging-core-api.maedin.workers.dev";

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

  // The switch and both secrets are scoped to the feature branch in Preview.
  // Vercel system metadata is optional on this project. Reject any conflict.
  const { VERCEL_ENV, VERCEL_TARGET_ENV, VERCEL_GIT_COMMIT_REF } = process.env;
  if (
    process.env.ASSISTANT_QA_ENABLED !== "true" ||
    req.headers.host !== "queens-salon-web-git-feat-malik-e0fdf3-nawafs-projects-05f9ecad.vercel.app" ||
    process.env.VITE_CORE_WORKER_URL !== stagingCore ||
    process.env.VITE_FIREBASE_PROJECT_ID !== "malikat-staging-tests-2026" ||
    (VERCEL_ENV !== undefined && VERCEL_ENV !== "preview") ||
    (VERCEL_TARGET_ENV !== undefined && VERCEL_TARGET_ENV !== "preview") ||
    (VERCEL_GIT_COMMIT_REF !== undefined && VERCEL_GIT_COMMIT_REF !== "feat/malikat-assistant-v2-refinement")
  ) {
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
      `${stagingCore}/api/core/assistant-ai/interpret`,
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