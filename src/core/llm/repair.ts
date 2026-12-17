import { z } from "zod";
import {
  generateJson,
  LlmError,
  type GenerateJsonRequest,
  type GenerateJsonResult,
  type LlmMode,
  type LlmPurpose,
} from "@/core/llm/client";
import { logger } from "@/lib/logger";

export const TRANSIENT_RETRY_DELAYS_MS = [1500, 3000, 6000] as const;

export interface CallStructuredWithRepairOptions<TSchema extends z.ZodType> {
  schema: TSchema;
  responseJsonSchema: Record<string, unknown>;
  systemInstruction: string;
  prompt: string;
  purpose?: Exclude<LlmPurpose, "repair">;
  temperature?: number;
  primaryModel?: string;
  fallbackModel?: string;
  timeoutMs?: number;
  mode?: LlmMode;
  retryDelaysMs?: readonly number[];
  generateFn?: (req: GenerateJsonRequest) => Promise<GenerateJsonResult>;
}

export interface CallStructuredWithRepairResult<TOutput> {
  data: TOutput;
  modelName: string;
  repaired: boolean;
  usedFallback: boolean;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function collectErrorText(error: unknown): string {
  const parts: string[] = [];
  const seen = new Set<unknown>();
  let current: unknown = error;

  while (current && !seen.has(current)) {
    seen.add(current);
    if (current instanceof Error) {
      parts.push(current.message);
      current = current.cause;
    } else {
      parts.push(String(current));
      break;
    }
  }

  return parts.join(" | ");
}

function extractStatusCode(error: unknown): number | undefined {
  if (error instanceof LlmError && error.statusCode !== undefined) {
    return error.statusCode;
  }
  if (typeof error === "object" && error !== null) {
    const record = error as { status?: unknown; code?: unknown };
    if (typeof record.status === "number") return record.status;
    if (typeof record.code === "number") return record.code;
  }
  const text = collectErrorText(error);
  const codeMatch =
    /"code"\s*:\s*(429|503)\b|\bHTTP\s+(429|503)\b|\bstatus\s*[:=]\s*(429|503)\b/i.exec(
      text,
    );
  const matched = codeMatch?.[1] ?? codeMatch?.[2] ?? codeMatch?.[3];
  return matched ? Number(matched) : undefined;
}

function parseRetryDelaySeconds(text: string): number | null {
  const quotedMatch =
    /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)\s*(ms|s|m|h)?"/i.exec(text) ??
    /\bretryDelay\s*[:=]\s*"?(\d+(?:\.\d+)?)\s*(ms|s|m|h)?"?/i.exec(text);
  if (!quotedMatch) return null;

  const amount = Number(quotedMatch[1]);
  if (!Number.isFinite(amount)) return null;

  const unit = (quotedMatch[2] ?? "s").toLowerCase();
  if (unit === "ms") return amount / 1000;
  if (unit === "m") return amount * 60;
  if (unit === "h") return amount * 3600;
  return amount;
}

export function isDailyQuotaError(error: unknown): boolean {
  const text = collectErrorText(error);
  if (text.includes("PerDay") || /\bPerDay\b/i.test(text)) {
    return true;
  }
  const retryDelaySeconds = parseRetryDelaySeconds(text);
  return retryDelaySeconds !== null && retryDelaySeconds > 60;
}

export function isTransientRateOrUnavailableError(error: unknown): boolean {
  if (isDailyQuotaError(error)) {
    return false;
  }

  const statusCode = extractStatusCode(error);
  if (statusCode === 503 || statusCode === 429) {
    return true;
  }

  const text = collectErrorText(error);
  return /\b(?:503|429|UNAVAILABLE|RESOURCE_EXHAUSTED)\b/i.test(text);
}

async function invokeWithTransientRetry(
  generateFn: (req: GenerateJsonRequest) => Promise<GenerateJsonResult>,
  req: GenerateJsonRequest,
  retryDelaysMs: readonly number[],
): Promise<GenerateJsonResult> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await generateFn(req);
    } catch (error) {
      if (isDailyQuotaError(error)) {
        logger.warn("Daily quota error detected; skipping same-model retries", {
          model: req.model,
          purpose: req.purpose,
          errorMessage: collectErrorText(error),
        });
        throw error;
      }

      if (
        !isTransientRateOrUnavailableError(error) ||
        attempt >= retryDelaysMs.length
      ) {
        throw error;
      }

      const delayMs = retryDelaysMs[attempt];
      logger.warn("Transient Gemini 503/429 error; backing off before retry", {
        model: req.model,
        purpose: req.purpose,
        attempt: attempt + 1,
        maxRetries: retryDelaysMs.length,
        delayMs,
        statusCode: extractStatusCode(error),
      });
      await sleep(delayMs);
    }
  }
}

function stripJsonCodeFences(rawText: string): string {
  const trimmed = rawText.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join(".") : "<root>";
      return `${path}: ${issue.message}`;
    })
    .join("; ");
}

function parseAndValidate<TSchema extends z.ZodType>(
  rawText: string,
  schema: TSchema,
):
  | { ok: true; data: z.infer<TSchema> }
  | { ok: false; errorSummary: string } {
  const cleaned = stripJsonCodeFences(rawText);
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(cleaned);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Invalid JSON syntax";
    return { ok: false, errorSummary: `JSON syntax error: ${message}` };
  }

  const validation = schema.safeParse(parsedJson);
  if (!validation.success) {
    return {
      ok: false,
      errorSummary: `Schema validation failed: ${formatZodIssues(validation.error)}`,
    };
  }

  return { ok: true, data: validation.data };
}

function buildRepairPrompt(
  originalPrompt: string,
  invalidOutput: string,
  errorSummary: string,
  responseJsonSchema: Record<string, unknown>,
): string {
  return [
    "Your previous JSON response failed strict validation.",
    `Validation errors:\n${errorSummary}`,
    `Previous invalid output:\n${invalidOutput}`,
    `Target JSON Schema:\n${JSON.stringify(responseJsonSchema)}`,
    `Original request context:\n${originalPrompt}`,
    "Return ONLY valid JSON that satisfies the schema.",
  ].join("\n\n");
}

export async function callStructuredWithRepair<TSchema extends z.ZodType>(
  options: CallStructuredWithRepairOptions<TSchema>,
): Promise<CallStructuredWithRepairResult<z.infer<TSchema>>> {
  const primaryModel =
    options.primaryModel?.trim() ||
    process.env.GEMINI_PRIMARY_MODEL?.trim() ||
    "gemini-4-hydrogen";
  const fallbackModel =
    options.fallbackModel?.trim() ||
    process.env.GEMINI_FALLBACK_MODEL?.trim() ||
    "gemini-3.5-flash-lite";

  const modelsToTry =
    fallbackModel && fallbackModel !== primaryModel
      ? [primaryModel, fallbackModel]
      : [primaryModel];

  const generateFn = options.generateFn ?? generateJson;
  const retryDelaysMs = options.retryDelaysMs ?? TRANSIENT_RETRY_DELAYS_MS;
  const startedAt = Date.now();
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCostUsd = 0;
  let lastError: LlmError | null = null;

  for (let index = 0; index < modelsToTry.length; index += 1) {
    const model = modelsToTry[index];
    const usedFallback = index > 0;

    try {
      const initial = await invokeWithTransientRetry(
        generateFn,
        {
          model,
          systemInstruction: options.systemInstruction,
          prompt: options.prompt,
          responseJsonSchema: options.responseJsonSchema,
          temperature: options.temperature ?? 0.1,
          timeoutMs: options.timeoutMs,
          purpose: options.purpose ?? "generic",
          mode: options.mode,
        },
        retryDelaysMs,
      );

      totalInputTokens += initial.inputTokens;
      totalOutputTokens += initial.outputTokens;
      totalCostUsd += initial.estimatedCostUsd;

      const firstCheck = parseAndValidate(initial.rawText, options.schema);
      if (firstCheck.ok) {
        return {
          data: firstCheck.data,
          modelName: initial.modelName,
          repaired: false,
          usedFallback,
          latencyMs: Date.now() - startedAt,
          inputTokens: totalInputTokens,
          outputTokens: totalOutputTokens,
          estimatedCostUsd: Number(totalCostUsd.toFixed(6)),
        };
      }

      logger.warn("Structured LLM output invalid, running zero-temp repair", {
        model,
        usedFallback,
        errorSummary: firstCheck.errorSummary,
      });

      const repaired = await invokeWithTransientRetry(
        generateFn,
        {
          model,
          systemInstruction: options.systemInstruction,
          prompt: buildRepairPrompt(
            options.prompt,
            initial.rawText,
            firstCheck.errorSummary,
            options.responseJsonSchema,
          ),
          responseJsonSchema: options.responseJsonSchema,
          temperature: 0,
          timeoutMs: options.timeoutMs,
          purpose: "repair",
          mode: options.mode,
        },
        retryDelaysMs,
      );

      totalInputTokens += repaired.inputTokens;
      totalOutputTokens += repaired.outputTokens;
      totalCostUsd += repaired.estimatedCostUsd;

      const repairCheck = parseAndValidate(repaired.rawText, options.schema);
      if (repairCheck.ok) {
        return {
          data: repairCheck.data,
          modelName: repaired.modelName,
          repaired: true,
          usedFallback,
          latencyMs: Date.now() - startedAt,
          inputTokens: totalInputTokens,
          outputTokens: totalOutputTokens,
          estimatedCostUsd: Number(totalCostUsd.toFixed(6)),
        };
      }

      lastError = new LlmError(
        "LLM_MALFORMED",
        `Model ${model} failed validation after zero-temperature repair: ${repairCheck.errorSummary}`,
        { model },
      );
    } catch (error) {
      if (error instanceof LlmError && error.code === "LLM_CONFIG_ERROR") {
        throw error;
      }

      const statusCode = extractStatusCode(error);
      lastError =
        error instanceof LlmError
          ? error
          : new LlmError(
              statusCode ? "LLM_API_ERROR" : "LLM_MALFORMED",
              error instanceof Error ? error.message : "Unexpected LLM failure",
              { model, statusCode, cause: error },
            );

      logger.warn("LLM model attempt failed, evaluating fallback", {
        model,
        usedFallback,
        errorCode: lastError.code,
        statusCode: lastError.statusCode,
        errorMessage: lastError.message,
      });
    }
  }

  if (
    lastError?.code === "LLM_TIMEOUT" ||
    lastError?.code === "LLM_API_ERROR"
  ) {
    throw lastError;
  }

  throw new LlmError(
    "LLM_MALFORMED",
    lastError?.message ?? "Failed to produce valid structured LLM output",
    { model: modelsToTry[modelsToTry.length - 1], cause: lastError ?? undefined },
  );
}
