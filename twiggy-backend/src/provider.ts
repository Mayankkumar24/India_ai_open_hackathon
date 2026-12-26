import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";

export const key = () => process.env.SARVAM_API_KEY?.trim();
export const model = () =>
  process.env.SARVAM_LLM_MODEL?.trim() || "deepseekv4.1-flash-1214";
export const embeddingModel = "embeddinggemma-2";
export class ProviderError extends Error {
  constructor(
    message: string,
    readonly code = "configuration",
    readonly retry = false,
    readonly delay = 0,
  ) {
    super(message);
  }
}
export const measurement = z.object({
  operation: z.enum(["plan", "narrate", "embed"]),
  model: z.string(),
  attempt: z.number(),
  ms: z.number(),
  status: z.string(),
  input: z.number().optional(),
  output: z.number().optional(),
  estimatedINR: z.number().optional(),
});
type Metric = z.infer<typeof measurement>;
export const telemetry = new AsyncLocalStorage<(m: Metric) => void>();
function failure(e: unknown) {
  if (e instanceof ProviderError) return e;
  if (e instanceof Error && ["TimeoutError", "AbortError"].includes(e.name))
    return new ProviderError("Sarvam timed out. Try again.", "timeout", true);
  if (e instanceof SyntaxError)
    return new ProviderError(
      "Sarvam returned incomplete JSON. Please retry.",
      "invalid_json",
      true,
    );
  if (e instanceof z.ZodError)
    return new ProviderError(
      "The response did not match the expected schema. Please rephrase.",
      "invalid_schema",
      true,
    );
  if (e instanceof TypeError)
    return new ProviderError(
      "Could not reach Sarvam. Check the backend connection.",
      "network",
      true,
    );
  return new ProviderError(
    "Provider response could not be processed.",
    "response",
  );
}
export async function request<T>(
  operation: Metric["operation"],
  payload: (attempt: number) => Record<string, unknown>,
  read: (r: Response, meter: (usage: any) => void) => Promise<T>,
) {
  const token = key();
  if (!token) throw new ProviderError("Sarvam is not configured.");
  const embed = operation === "embed",
    chosen = embed ? embeddingModel : model();
  for (let attempt = 1; ; attempt++) {
    const start = Date.now();
    const m: Metric = {
      operation,
      model: chosen,
      attempt,
      ms: 0,
      status: "ok",
    };
    const meter = (u: any) => {
      if (!Number.isFinite(u?.prompt_tokens)) return;
      m.input = u.prompt_tokens;
      m.output = embed ? 0 : u.completion_tokens;
      const cached = Math.min(
        u.prompt_tokens,
        u.prompt_tokens_details?.cached_tokens ?? 0,
      );
      if (embed) m.estimatedINR = (u.prompt_tokens * 2) / 1e6;
      else if (
        chosen === "deepseekv4.1-flash-1214" &&
        Number.isFinite(m.output)
      )
        m.estimatedINR =
          ((u.prompt_tokens - cached) * 14 + cached * 0.25 + m.output! * 55) /
          1e6;
    };
    let delay = 0;
    try {
      const response = await fetch(
        "https://api.sarvam.ai/v2/" +
          (embed ? "embeddings" : "chat/completions"),
        {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(
            embed ? 6000 : operation === "plan" ? 25000 : 18000,
          ),
          headers: {
            "api-subscription-key": token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ model: chosen, ...payload(attempt) }),
        },
      );
      if (!response.ok) {
        const status = response.status;
        const retryAfter = Number(response.headers.get("retry-after")) * 1000;
        await response.body?.cancel();
        const reason =
          status === 402
            ? "Sarvam credits are exhausted."
            : status === 429
              ? "Sarvam rate limit reached. Please retry later."
              : [401, 403].includes(status)
                ? "Sarvam rejected the server key or model access."
                : "Sarvam request failed (HTTP " + status + ").";
        throw new ProviderError(
          reason,
          "http_" + status,
          [408, 429, 500, 502, 503, 504].includes(status) && retryAfter <= 2000,
          retryAfter,
        );
      }
      return await read(response, meter);
    } catch (e) {
      const err = failure(e);
      m.status = err.code;
      if (!err.retry || attempt >= 2 || operation === "narrate") throw err;
      delay = Math.max(err.delay, 250 + Math.floor(Math.random() * 150));
    } finally {
      m.ms = Date.now() - start;
      telemetry.getStore()?.(m);
      if (process.env.SARVAM_DEBUG === "true" || m.status !== "ok")
        console.info(JSON.stringify({ provider: "sarvam", ...m }));
    }
    await new Promise((r) => setTimeout(r, delay));
  }
}
