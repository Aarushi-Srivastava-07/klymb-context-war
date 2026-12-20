// backend/src/engine/groqClient.ts
import Groq from "groq-sdk";
import "dotenv/config";

const MODELS = Array.from(
  new Set([
    process.env.GROQ_MODEL || "openai/gpt-oss-120b",
    "openai/gpt-oss-20b",
    "qwen/qwen3.8-27b",
  ])
);

function getApiKeys(): string[] {
  const multi = process.env.GROQ_API_KEYS
    ?.split(",")
    .map((k: string) => k.trim())
    .filter(Boolean);
  if (multi && multi.length > 0) return multi;

  const single = process.env.GROQ_API_KEY?.trim();
  if (single) return [single];

  throw new Error("Missing GROQ_API_KEY (or GROQ_API_KEYS) in environment.");
}

const clientsByKey = new Map<string, Groq>();
const cooldownUntil = new Map<string, number>();

function getClient(apiKey: string): Groq {
  let client = clientsByKey.get(apiKey);
  if (!client) {
    client = new Groq({ apiKey, maxRetries: 0, timeout: 20000 });
    clientsByKey.set(apiKey, client);
  }
  return client;
}

function extractJsonObject(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;

  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start !== -1 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error(`Failed to parse JSON from Groq: ${trimmed.slice(0, 180)}`);
  }
}

function parseRetryAfterMs(err: unknown): number {
  const defaultMs = 15_000;
  const safetyBufferMs = 1_500;
  if (!err || typeof err !== "object") return defaultMs;

  const maybeErr = err as {
    headers?: { get?: (k: string) => string | null } | Record<string, string>;
    message?: string;
  };

  let headerVal: string | null = null;
  if (maybeErr.headers) {
    if (typeof maybeErr.headers.get === "function") {
      headerVal = maybeErr.headers.get("retry-after");
    } else if ("retry-after" in maybeErr.headers) {
      headerVal = maybeErr.headers["retry-after"] ?? null;
    }
  }
  if (headerVal) {
    const sec = Number(headerVal);
    if (!Number.isNaN(sec) && sec > 0) {
      return Math.min(Math.ceil(sec * 1000) + safetyBufferMs, 35_000);
    }
  }

  const msg = maybeErr.message ?? "";
  const secMatch = msg.match(/try again in\s+([\d.]+)s/i);
  if (secMatch) {
    return Math.min(Math.ceil(Number(secMatch[1]) * 1000) + safetyBufferMs, 35_000);
  }
  const msMatch = msg.match(/try again in\s+([\d.]+)ms/i);
  if (msMatch) {
    return Math.min(Math.ceil(Number(msMatch[1])) + safetyBufferMs, 35_000);
  }

  return defaultMs;
}

function isJsonValidationError(err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  const msg = String((err as { message?: string })?.message ?? "").toLowerCase();
  return (
    status === 400 &&
    (msg.includes("json_validate_failed") ||
      msg.includes("failed to generate json") ||
      msg.includes("json_object"))
  );
}

async function sendCompletion(
  client: Groq,
  model: string,
  systemPrompt: string,
  userPrompt: string,
  useStrictJsonFormat: boolean
): Promise<GroqJsonResult> {
  const maxTokens = model.startsWith("qwen/qwen3.8") ? 950 : 3072;

  const requestBody: Record<string, unknown> = {
    model,
    temperature: 0,
    max_completion_tokens: maxTokens,
    messages: [
      { role: "system", content: systemPrompt },
      { role: "user", content: userPrompt },
    ],
  };

  if (useStrictJsonFormat) {
    requestBody.response_format = { type: "json_object" };
  }

  if (model === "openai/gpt-oss-120b" || model.startsWith("qwen/qwen3.8")) {
    requestBody.reasoning_effort = "low";
  } else if (model.startsWith("openai/gpt-oss")) {
    requestBody.reasoning_effort = "medium";
  }

  const completion = await client.chat.completions.create(
    requestBody as unknown as Parameters<
      typeof client.chat.completions.create
    >[0]
  );

  if (!("choices" in completion)) {
    throw new Error(`Unexpected stream response from ${model}`);
  }

  const content = completion.choices[0]?.message?.content;
  if (!content) {
    throw new Error(`Empty response from ${model}`);
  }

  return {
    data: extractJsonObject(content),
    modelUsed: model,
  };
}

export interface GroqJsonResult {
  data: unknown;
  modelUsed: string;
}

export async function callGroqJson(
  systemPrompt: string,
  userPrompt: string
): Promise<GroqJsonResult> {
  const keys = getApiKeys();
  const candidates: Array<{ key: string; model: string; slotId: string }> = [];

  for (const model of MODELS) {
    for (let i = 0; i < keys.length; i++) {
      candidates.push({ key: keys[i], model, slotId: `${i}:${model}` });
    }
  }

  let lastError: unknown;
  const deadline = Date.now() + 45_000;

  while (Date.now() < deadline) {
    const now = Date.now();
    const fresh = candidates.filter(
      (c) => (cooldownUntil.get(c.slotId) ?? 0) <= now
    );

    let queue: typeof candidates;
    if (fresh.length > 0) {
      queue = fresh;
    } else {
      const nextReady = candidates
        .filter((c) => {
          const until = cooldownUntil.get(c.slotId) ?? 0;
          return until > now && until - now <= 40_000 && until < deadline;
        })
        .sort(
          (a, b) =>
            (cooldownUntil.get(a.slotId) ?? 0) -
            (cooldownUntil.get(b.slotId) ?? 0)
        )[0];

      if (!nextReady) break;

      const waitMs = Math.max(0, (cooldownUntil.get(nextReady.slotId) ?? 0) - Date.now());
      if (waitMs > 0) {
        await new Promise((r) => setTimeout(r, waitMs));
      }
      queue = [nextReady];
    }

    for (const { key, model, slotId } of queue) {
      if (Date.now() >= deadline) break;

      const client = getClient(key);
      try {
        return await sendCompletion(client, model, systemPrompt, userPrompt, true);
      } catch (err: unknown) {
        lastError = err;

        if (isJsonValidationError(err)) {
          try {
            return await sendCompletion(
              client,
              model,
              systemPrompt,
              `${userPrompt}\n\nIMPORTANT: Return ONLY a raw valid JSON object with no markdown or extra commentary.`,
              false
            );
          } catch (retryErr: unknown) {
            lastError = retryErr;
            const retryStatus = (retryErr as { status?: number })?.status;
            if (retryStatus === 429) {
              cooldownUntil.set(slotId, Date.now() + parseRetryAfterMs(retryErr));
            } else {
              cooldownUntil.set(slotId, Date.now() + 10_000);
            }
            continue;
          }
        }

        const status = (err as { status?: number })?.status;
        if (status === 429) {
          cooldownUntil.set(slotId, Date.now() + parseRetryAfterMs(err));
        } else if (status === 404) {
          cooldownUntil.set(slotId, Date.now() + 120_000);
        } else {
          cooldownUntil.set(slotId, Date.now() + 10_000);
        }
      }
    }
  }

  throw new Error(
    `All Groq model slots failed. Last error: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`
  );
}
