import { afterEach, describe, expect, it, vi } from "vitest";
import { LlmError, type GenerateJsonRequest } from "@/core/llm/client";
import {
  callStructuredWithRepair,
  isDailyQuotaError,
  isTransientRateOrUnavailableError,
  TRANSIENT_RETRY_DELAYS_MS,
} from "@/core/llm/repair";
import { buildVariants } from "../eval/run-eval";
import {
  scoringJsonSchema,
  scoringOutputSchema,
  type ScoringOutput,
} from "@/core/schemas/scoring";

const VALID_SCORE: ScoringOutput = {
  score: "HOT",
  confidence: 0.91,
  reason: "Explicit AI SaaS scope, 3L budget, immediate timeline, founder.",
  signals_used: [
    "Need: custom AI SaaS platform",
    "Budget: INR 3L (>= 1.5L floor)",
    "Timeline: this month",
    "Decision maker: founder",
  ],
  rubric_breakdown: {
    need_fit: 28,
    budget_signal: 24,
    timeline_urgency: 22,
    decision_authority: 18,
  },
  hot_adjacent_risk: false,
};

describe("callStructuredWithRepair", () => {
  it("repairs malformed JSON on attempt 2 with temperature 0 on primary model", async () => {
    const calls: GenerateJsonRequest[] = [];
    const generateFn = vi.fn(async (req: GenerateJsonRequest) => {
      calls.push(req);
      if (calls.length === 1) {
        return {
          rawText: "{not valid json",
          modelName: req.model,
          latencyMs: 12,
          inputTokens: 100,
          outputTokens: 20,
          estimatedCostUsd: 0.0001,
          mode: "mock" as const,
        };
      }

      return {
        rawText: JSON.stringify(VALID_SCORE),
        modelName: req.model,
        latencyMs: 8,
        inputTokens: 140,
        outputTokens: 60,
        estimatedCostUsd: 0.0002,
        mode: "mock" as const,
      };
    });

    const result = await callStructuredWithRepair({
      schema: scoringOutputSchema,
      responseJsonSchema: scoringJsonSchema,
      systemInstruction: "Score the lead.",
      prompt: "Lead details...",
      primaryModel: "gemini-4-hydrogen",
      fallbackModel: "gemini-3.5-flash-lite",
      generateFn,
    });

    expect(generateFn).toHaveBeenCalledTimes(2);
    expect(calls[0].model).toBe("gemini-4-hydrogen");
    expect(calls[1].model).toBe("gemini-4-hydrogen");
    expect(calls[1].temperature).toBe(0);
    expect(calls[1].purpose).toBe("repair");
    expect(calls[1].prompt).toContain("JSON syntax error");

    expect(result.data).toEqual(VALID_SCORE);
    expect(result.repaired).toBe(true);
    expect(result.usedFallback).toBe(false);
    expect(result.modelName).toBe("gemini-4-hydrogen");
    expect(result.inputTokens).toBe(240);
    expect(result.outputTokens).toBe(80);
  });

  it("repairs Zod schema violations on attempt 2 with exact Zod errors", async () => {
    const calls: GenerateJsonRequest[] = [];
    const generateFn = vi.fn(async (req: GenerateJsonRequest) => {
      calls.push(req);
      if (calls.length === 1) {
        return {
          rawText: JSON.stringify({ ...VALID_SCORE, confidence: 1.8 }),
          modelName: req.model,
          latencyMs: 10,
          inputTokens: 90,
          outputTokens: 40,
          estimatedCostUsd: 0.0001,
          mode: "mock" as const,
        };
      }
      return {
        rawText: JSON.stringify(VALID_SCORE),
        modelName: req.model,
        latencyMs: 10,
        inputTokens: 120,
        outputTokens: 50,
        estimatedCostUsd: 0.0001,
        mode: "mock" as const,
      };
    });

    const result = await callStructuredWithRepair({
      schema: scoringOutputSchema,
      responseJsonSchema: scoringJsonSchema,
      systemInstruction: "Score the lead.",
      prompt: "Lead details...",
      primaryModel: "gemini-4-hydrogen",
      fallbackModel: "gemini-3.5-flash-lite",
      generateFn,
    });

    expect(calls[1].temperature).toBe(0);
    expect(calls[1].prompt).toContain("confidence");
    expect(result.repaired).toBe(true);
    expect(result.usedFallback).toBe(false);
  });

  it("falls back to GEMINI_FALLBACK_MODEL when primary model times out", async () => {
    const calls: GenerateJsonRequest[] = [];
    const generateFn = vi.fn(async (req: GenerateJsonRequest) => {
      calls.push(req);
      if (req.model === "gemini-4-hydrogen") {
        throw new LlmError("LLM_TIMEOUT", "Primary timed out", {
          model: req.model,
        });
      }
      return {
        rawText: JSON.stringify(VALID_SCORE),
        modelName: req.model,
        latencyMs: 7,
        inputTokens: 100,
        outputTokens: 50,
        estimatedCostUsd: 0.00005,
        mode: "mock" as const,
      };
    });

    const result = await callStructuredWithRepair({
      schema: scoringOutputSchema,
      responseJsonSchema: scoringJsonSchema,
      systemInstruction: "Score the lead.",
      prompt: "Lead details...",
      primaryModel: "gemini-4-hydrogen",
      fallbackModel: "gemini-3.5-flash-lite",
      generateFn,
    });

    expect(calls.map((c) => c.model)).toEqual([
      "gemini-4-hydrogen",
      "gemini-3.5-flash-lite",
    ]);
    expect(result.data).toEqual(VALID_SCORE);
    expect(result.usedFallback).toBe(true);
    expect(result.modelName).toBe("gemini-3.5-flash-lite");
  });

  it("throws LLM_TIMEOUT when both primary and fallback time out", async () => {
    const generateFn = vi.fn(async (req: GenerateJsonRequest) => {
      throw new LlmError("LLM_TIMEOUT", `Timeout on ${req.model}`, {
        model: req.model,
      });
    });

    await expect(
      callStructuredWithRepair({
        schema: scoringOutputSchema,
        responseJsonSchema: scoringJsonSchema,
        systemInstruction: "Score the lead.",
        prompt: "Lead details...",
        primaryModel: "gemini-4-hydrogen",
        fallbackModel: "gemini-3.5-flash-lite",
        generateFn,
      }),
    ).rejects.toMatchObject({ code: "LLM_TIMEOUT" });
  });
});

describe("transient 503/429 retry and daily-quota fallback", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("retries transient 503 UNAVAILABLE up to 3 times with 1500/3000/6000ms backoff before falling back", async () => {
    vi.useFakeTimers();
    expect(TRANSIENT_RETRY_DELAYS_MS).toEqual([1500, 3000, 6000]);

    const calls: string[] = [];
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");

    const generateFn = vi.fn(async (req: GenerateJsonRequest) => {
      calls.push(req.model);
      if (req.model === "gemini-4-hydrogen") {
        throw new LlmError(
          "LLM_API_ERROR",
          '{"error":{"code":503,"message":"High demand","status":"UNAVAILABLE"}}',
          { model: req.model, statusCode: 503 },
        );
      }
      return {
        rawText: JSON.stringify(VALID_SCORE),
        modelName: req.model,
        latencyMs: 5,
        inputTokens: 100,
        outputTokens: 50,
        estimatedCostUsd: 0.0001,
        mode: "mock" as const,
      };
    });

    const promise = callStructuredWithRepair({
      schema: scoringOutputSchema,
      responseJsonSchema: scoringJsonSchema,
      systemInstruction: "Score the lead.",
      prompt: "Lead details...",
      primaryModel: "gemini-4-hydrogen",
      fallbackModel: "gemini-3.5-flash-lite",
      generateFn,
    });

    await vi.runAllTimersAsync();
    const result = await promise;

    expect(calls).toEqual([
      "gemini-4-hydrogen",
      "gemini-4-hydrogen",
      "gemini-4-hydrogen",
      "gemini-4-hydrogen",
      "gemini-3.5-flash-lite",
    ]);
    const backoffDelays = setTimeoutSpy.mock.calls
      .map((args) => args[1])
      .filter((ms): ms is number => typeof ms === "number" && ms > 0);
    expect(backoffDelays).toEqual([1500, 3000, 6000]);
    expect(result.usedFallback).toBe(true);
    expect(result.modelName).toBe("gemini-3.5-flash-lite");
    setTimeoutSpy.mockRestore();
  });

  it("retries transient 429 RPM error and succeeds on same model", async () => {
    let attempts = 0;
    const generateFn = vi.fn(async (req: GenerateJsonRequest) => {
      attempts += 1;
      if (attempts <= 2) {
        throw new LlmError(
          "LLM_API_ERROR",
          '{"error":{"code":429,"message":"Rate limit RPM exceeded","retryDelay":"4s"}}',
          { model: req.model, statusCode: 429 },
        );
      }
      return {
        rawText: JSON.stringify(VALID_SCORE),
        modelName: req.model,
        latencyMs: 5,
        inputTokens: 100,
        outputTokens: 50,
        estimatedCostUsd: 0.0001,
        mode: "mock" as const,
      };
    });

    const result = await callStructuredWithRepair({
      schema: scoringOutputSchema,
      responseJsonSchema: scoringJsonSchema,
      systemInstruction: "Score the lead.",
      prompt: "Lead details...",
      primaryModel: "gemini-4-hydrogen",
      fallbackModel: "gemini-3.5-flash-lite",
      retryDelaysMs: [1, 2, 4],
      generateFn,
    });

    expect(attempts).toBe(3);
    expect(result.usedFallback).toBe(false);
    expect(result.modelName).toBe("gemini-4-hydrogen");
  });

  it("immediately falls back without retrying on PerDay or >60s retryDelay quota errors", async () => {
    const perDayErr = new LlmError(
      "LLM_API_ERROR",
      'Quota exceeded for quotaMetric: GenerateRequestsPerDayPerProjectPerModel',
      { model: "gemini-4-hydrogen", statusCode: 429 },
    );
    const longDelayErr = new LlmError(
      "LLM_API_ERROR",
      '{"error":{"code":429,"details":[{"retryDelay":"120s"}]}}',
      { model: "gemini-4-hydrogen", statusCode: 429 },
    );

    expect(isDailyQuotaError(perDayErr)).toBe(true);
    expect(isTransientRateOrUnavailableError(perDayErr)).toBe(false);
    expect(isDailyQuotaError(longDelayErr)).toBe(true);
    expect(isTransientRateOrUnavailableError(longDelayErr)).toBe(false);

    const calls: string[] = [];
    const generateFn = vi.fn(async (req: GenerateJsonRequest) => {
      calls.push(req.model);
      if (req.model === "gemini-4-hydrogen") {
        throw perDayErr;
      }
      return {
        rawText: JSON.stringify(VALID_SCORE),
        modelName: req.model,
        latencyMs: 5,
        inputTokens: 100,
        outputTokens: 50,
        estimatedCostUsd: 0.0001,
        mode: "mock" as const,
      };
    });

    const result = await callStructuredWithRepair({
      schema: scoringOutputSchema,
      responseJsonSchema: scoringJsonSchema,
      systemInstruction: "Score the lead.",
      prompt: "Lead details...",
      primaryModel: "gemini-4-hydrogen",
      fallbackModel: "gemini-3.5-flash-lite",
      generateFn,
    });

    expect(calls).toEqual(["gemini-4-hydrogen", "gemini-3.5-flash-lite"]);
    expect(result.usedFallback).toBe(true);
  });

  it("deduplicates eval variants when primary and fallback models are identical", () => {
    expect(
      buildVariants("gemini-3.5-flash-lite", "gemini-3.5-flash-lite").map(
        (v) => v.variantId,
      ),
    ).toEqual(["baseline", "calibrated"]);

    expect(
      buildVariants("gemini-4-hydrogen", "gemini-3.5-flash-lite").map(
        (v) => v.variantId,
      ),
    ).toEqual(["baseline", "calibrated", "fast-tier"]);
  });
});
