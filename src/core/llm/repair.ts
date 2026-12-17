import { z } from "zod";
import {
  generateJson,
  LlmError,
  type GenerateJsonResult,
  type LlmMode,
  type LlmPurpose,
} from "@/core/llm/client";
import { logger } from "@/lib/logger";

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
  generateFn?: (
    req: Parameters<typeof generateJson>[0],
  ) => Promise<GenerateJsonResult>;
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
  const startedAt = Date.now();
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCostUsd = 0;
  let lastError: LlmError | null = null;

  for (let index = 0; index < modelsToTry.length; index += 1) {
    const model = modelsToTry[index];
    const usedFallback = index > 0;

    try {
      const initial = await generateFn({
        model,
        systemInstruction: options.systemInstruction,
        prompt: options.prompt,
        responseJsonSchema: options.responseJsonSchema,
        temperature: options.temperature ?? 0.1,
        timeoutMs: options.timeoutMs,
        purpose: options.purpose ?? "generic",
        mode: options.mode,
      });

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

      const repaired = await generateFn({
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
      });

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

      lastError =
        error instanceof LlmError
          ? error
          : new LlmError(
              "LLM_MALFORMED",
              error instanceof Error ? error.message : "Unexpected LLM failure",
              { model, cause: error },
            );

      logger.warn("LLM model attempt failed, evaluating fallback", {
        model,
        usedFallback,
        errorCode: lastError.code,
        errorMessage: lastError.message,
      });
    }
  }

  if (lastError?.code === "LLM_TIMEOUT") {
    throw lastError;
  }

  throw new LlmError(
    "LLM_MALFORMED",
    lastError?.message ?? "Failed to produce valid structured LLM output",
    { model: modelsToTry[modelsToTry.length - 1], cause: lastError ?? undefined },
  );
}
