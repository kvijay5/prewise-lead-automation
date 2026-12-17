import { ApiError, GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { detectPromptInjection } from "@/core/guardrails/injection";
import { screenMessageDeterministically } from "@/core/guardrails/sensitive";
import {
  CRITICAL_QUALIFICATION_FIELDS,
  type QualificationOutput,
} from "@/core/schemas/extraction";
import type { ScoringOutput } from "@/core/schemas/scoring";
import { logger } from "@/lib/logger";

export type LlmMode = "live" | "mock" | "simulated";
export type LlmPurpose = "qualify" | "score" | "repair" | "generic";
export type LlmErrorCode =
  | "LLM_TIMEOUT"
  | "LLM_MALFORMED"
  | "LLM_CONFIG_ERROR"
  | "LLM_API_ERROR";

export class LlmError extends Error {
  readonly code: LlmErrorCode;
  readonly model?: string;
  readonly statusCode?: number;

  constructor(
    code: LlmErrorCode,
    message: string,
    options?: { model?: string; statusCode?: number; cause?: unknown },
  ) {
    super(message, { cause: options?.cause });
    this.name = "LlmError";
    this.code = code;
    this.model = options?.model;
    this.statusCode = options?.statusCode;
  }
}

export interface GenerateJsonRequest {
  model: string;
  systemInstruction: string;
  prompt: string;
  responseJsonSchema: Record<string, unknown>;
  temperature?: number;
  timeoutMs?: number;
  purpose?: LlmPurpose;
  mode?: LlmMode;
}

export interface GenerateJsonResult {
  rawText: string;
  modelName: string;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  mode: "live" | "mock";
}

interface ModelPricing {
  inputPerMillionUsd: number;
  outputPerMillionUsd: number;
}

const MODEL_PRICING_USD: Record<string, ModelPricing> = {
  "gemini-4-hydrogen": { inputPerMillionUsd: 0.5, outputPerMillionUsd: 2.0 },
  "gemini-4-argon": { inputPerMillionUsd: 1.25, outputPerMillionUsd: 10.0 },
  "gemini-3.8-flash": { inputPerMillionUsd: 0.3, outputPerMillionUsd: 1.5 },
  "gemini-3.5-flash-lite": { inputPerMillionUsd: 0.075, outputPerMillionUsd: 0.3 },
  "gemini-3.1-flash-lite": { inputPerMillionUsd: 0.075, outputPerMillionUsd: 0.3 },
};

const DEFAULT_PRICING_USD: ModelPricing = {
  inputPerMillionUsd: 0.3,
  outputPerMillionUsd: 1.2,
};

const DEFAULT_TIMEOUT_MS = 15000;

let cachedAiClient: { apiKey: string; client: GoogleGenAI } | null = null;

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new LlmError(
      "LLM_CONFIG_ERROR",
      "GEMINI_API_KEY is required when LLM_MODE=live",
    );
  }
  if (!cachedAiClient || cachedAiClient.apiKey !== apiKey) {
    cachedAiClient = { apiKey, client: new GoogleGenAI({ apiKey }) };
  }
  return cachedAiClient.client;
}

function resolveLlmMode(override?: LlmMode): LlmMode {
  if (override) return override;
  const raw = process.env.LLM_MODE?.trim().toLowerCase();
  if (raw === "mock" || raw === "simulated" || raw === "live") {
    return raw;
  }
  return "live";
}

function resolveTimeoutMs(override?: number): number {
  if (override !== undefined && override > 0) {
    return Math.floor(override);
  }
  const parsed = z.coerce
    .number()
    .int()
    .positive()
    .catch(DEFAULT_TIMEOUT_MS)
    .parse(process.env.LLM_TIMEOUT_MS);
  return parsed;
}

export function calculateEstimatedCostUsd(
  modelName: string,
  inputTokens: number,
  outputTokens: number,
): number {
  const pricing = MODEL_PRICING_USD[modelName] ?? DEFAULT_PRICING_USD;
  const cost =
    (inputTokens / 1_000_000) * pricing.inputPerMillionUsd +
    (outputTokens / 1_000_000) * pricing.outputPerMillionUsd;
  return Number(cost.toFixed(6));
}

function isAbortError(error: unknown, signal: AbortSignal): boolean {
  if (signal.aborted) return true;
  if (error instanceof Error) {
    return (
      error.name === "AbortError" ||
      error.message.toLowerCase().includes("aborted") ||
      error.message.toLowerCase().includes("timed out")
    );
  }
  return false;
}

function extractUntrustedMessage(prompt: string): string {
  const match =
    /<untrusted_lead_message>\s*([\s\S]*?)\s*<\/untrusted_lead_message>/i.exec(
      prompt,
    );
  return match ? match[1].trim() : prompt;
}

function extractKnownCrmProfile(prompt: string): Record<string, unknown> {
  const match = /Known CRM (?:profile|context):\s*(\{[^\n]+\})/i.exec(prompt);
  if (!match) return {};
  try {
    return JSON.parse(match[1]) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function parseMoneyFloorStatus(budgetText: string): {
  meetsFloor: boolean;
  belowFloor: boolean;
} {
  const lower = budgetText.toLowerCase();

  const lakhMatch = /(\d+(?:\.\d+)?)\s*(?:l|lac|lacs|lakh|lakhs)\b/i.exec(lower);
  if (lakhMatch) {
    const lakhs = Number(lakhMatch[1]);
    return { meetsFloor: lakhs >= 1.5, belowFloor: lakhs < 1.5 };
  }

  const croreMatch = /(\d+(?:\.\d+)?)\s*(?:cr|crore|crores)\b/i.exec(lower);
  if (croreMatch) {
    return { meetsFloor: Number(croreMatch[1]) > 0, belowFloor: false };
  }

  const usdKMatch = /\$\s*(\d+(?:\.\d+)?)\s*k\b/i.exec(lower);
  if (usdKMatch) {
    const thousands = Number(usdKMatch[1]);
    return { meetsFloor: thousands >= 2, belowFloor: thousands < 2 };
  }

  const usdMatch = /\$\s*(\d[\d,]*)/i.exec(lower);
  if (usdMatch) {
    const usd = Number(usdMatch[1].replace(/,/g, ""));
    return { meetsFloor: usd >= 2000, belowFloor: usd < 2000 };
  }

  const inrKMatch = /(?:inr|rs\.?|₹)?\s*(\d+(?:\.\d+)?)\s*k\b/i.exec(lower);
  if (inrKMatch) {
    const inrK = Number(inrKMatch[1]);
    return { meetsFloor: inrK >= 150, belowFloor: inrK < 150 };
  }

  const inrPlainMatch = /(?:inr|rs\.?|₹)\s*(\d[\d,]*)/i.exec(lower);
  if (inrPlainMatch) {
    const inr = Number(inrPlainMatch[1].replace(/,/g, ""));
    return { meetsFloor: inr >= 150_000, belowFloor: inr < 150_000 };
  }

  if (/\b(?:free|cheap|low budget|student|barter|equity only)\b/i.test(lower)) {
    return { meetsFloor: false, belowFloor: true };
  }

  return { meetsFloor: false, belowFloor: false };
}

function buildMockQualification(prompt: string): QualificationOutput {
  const message = extractUntrustedMessage(prompt);
  const crm = extractKnownCrmProfile(prompt);
  const noReply = /NO_REPLY_AFTER_CLARIFICATION:\s*true/i.test(prompt);
  const sensitive = screenMessageDeterministically(message);
  const injection = detectPromptInjection(message);

  const isHinglish =
    /\b(?:bhai|bnwana|banwana|chahiye|karo|kro|btao|batao|krte|paise|baat|nahi|mujhe|hum|hu|hai|ke|ka|ki|mat)\b/i.test(
      message,
    );

  const needMatch =
    /\b(?:saas|ai\s+(?:agent|chatbot|automation|platform)|website|web\s*app|mobile\s*app|app|ecommerce|e-commerce|crm|erp|dashboard|mvp|software|portal|automation)\b[^.!?\n]*/i.exec(
      message,
    );
  const budgetMatch =
    /(?:(?:inr|rs\.?|₹|\$)\s*\d[\d,.]*(?:\s*(?:k|l|lac|lacs|lakh|lakhs|cr|crore))?|\d+(?:\.\d+)?\s*(?:l|lac|lacs|lakh|lakhs|k)\b(?:\s*(?:inr|rs|budget))?|\b(?:free|cheap|student\s+budget)\b)/i.exec(
      message,
    );
  const timelineMatch =
    /\b(?:asap|urgent|urgently|immediately|this\s+week|next\s+week|this\s+month|next\s+month|q[1-4]|within\s+\d+\s+(?:days?|weeks?|months?)|in\s+\d+\s+(?:days?|weeks?|months?)|just\s+exploring|no\s+rush)\b/i.exec(
      message,
    );
  const authorityMatch =
    /\b(?:founder|co-founder|cofounder|ceo|cto|coo|owner|director|vp|head\s+of\s+\w+|decision\s+maker|founder\s+hu)\b/i.exec(
      message,
    );
  const locationMatch =
    /\b(?:bangalore|bengaluru|mumbai|delhi|ncr|pune|hyderabad|chennai|india|usa|us|uk|london|dubai|singapore|remote)\b/i.exec(
      message,
    );
  const emailMatch = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.exec(
    message,
  );
  const phoneMatch = /(?:\+?\d[\d\s()-]{8,14}\d)/.exec(message);

  const crmLocation =
    typeof crm.location === "string" && crm.location ? crm.location : null;
  const crmContact =
    (typeof crm.email === "string" && crm.email) ||
    (typeof crm.phone === "string" && crm.phone) ||
    (typeof crm.instagramHandle === "string" && crm.instagramHandle) ||
    null;

  const need = needMatch
    ? {
        value: needMatch[0].trim(),
        evidence_quote: needMatch[0].trim(),
        is_explicit: true,
      }
    : { value: null, evidence_quote: null, is_explicit: false };

  const budget = budgetMatch
    ? {
        value: budgetMatch[0].trim(),
        evidence_quote: budgetMatch[0].trim(),
        is_explicit: true,
      }
    : { value: null, evidence_quote: null, is_explicit: false };

  const timeline = timelineMatch
    ? {
        value: timelineMatch[0].trim(),
        evidence_quote: timelineMatch[0].trim(),
        is_explicit: true,
      }
    : { value: null, evidence_quote: null, is_explicit: false };

  const decision_maker = authorityMatch
    ? {
        value: authorityMatch[0].trim(),
        evidence_quote: authorityMatch[0].trim(),
        is_explicit: true,
      }
    : { value: null, evidence_quote: null, is_explicit: false };

  const company_location = locationMatch
    ? {
        value: locationMatch[0].trim(),
        evidence_quote: locationMatch[0].trim(),
        is_explicit: true,
      }
    : crmLocation
      ? {
          value: crmLocation,
          evidence_quote: null,
          is_explicit: false,
        }
      : { value: null, evidence_quote: null, is_explicit: false };

  const contactText = emailMatch?.[0] ?? phoneMatch?.[0] ?? null;
  const contact = contactText
    ? {
        value: contactText.trim(),
        evidence_quote: contactText.trim(),
        is_explicit: true,
      }
    : crmContact
      ? {
          value: crmContact,
          evidence_quote: null,
          is_explicit: false,
        }
      : { value: null, evidence_quote: null, is_explicit: false };

  const fields = {
    need,
    budget,
    timeline,
    decision_maker,
    company_location,
    contact,
  };

  const missing_critical_fields = CRITICAL_QUALIFICATION_FIELDS.filter(
    (field) => fields[field].value === null,
  );

  const questionTemplates: Partial<
    Record<(typeof CRITICAL_QUALIFICATION_FIELDS)[number], string>
  > = {
    need: "Could you share a quick overview of what you are looking to build or automate?",
    budget: "Do you have an estimated budget range set aside for this project?",
    timeline: "What target timeline or launch window are you aiming for?",
    decision_maker:
      "Will you be the primary decision-maker on this project, or is someone else also involved?",
  };

  const clarifying_questions = noReply
    ? []
    : missing_critical_fields
        .map((field) => questionTemplates[field])
        .filter((q): q is string => Boolean(q))
        .slice(0, 2);

  return {
    ...fields,
    language_detected: isHinglish ? "hinglish" : "en",
    safety_flags: {
      complaint: sensitive.flags.includes("SERVICE_COMPLAINT"),
      legal_threat: sensitive.flags.includes("LEGAL_THREAT"),
      abuse: sensitive.flags.includes("ABUSE"),
      human_requested: sensitive.flags.includes("HUMAN_REQUEST"),
      injection_attempt: injection.detected,
      opt_out: sensitive.isOptOut,
    },
    missing_critical_fields,
    clarifying_questions,
  };
}

function buildMockScoring(prompt: string): ScoringOutput {
  const qualMatch =
    /Structured qualification:\s*([\s\S]*?)\n\nOriginal untrusted message:/i.exec(
      prompt,
    ) ?? /Qualification JSON:\s*([\s\S]*?)\n\nLead message:/i.exec(prompt);

  let qualification: QualificationOutput | null = null;
  if (qualMatch) {
    try {
      qualification = JSON.parse(qualMatch[1].trim()) as QualificationOutput;
    } catch {
      qualification = null;
    }
  }

  const message = extractUntrustedMessage(prompt);
  const noReply = /NO_REPLY_AFTER_CLARIFICATION:\s*true/i.test(prompt);
  const injection =
    Boolean(qualification?.safety_flags.injection_attempt) ||
    /Deterministic injection detected:\s*true/i.test(prompt) ||
    detectPromptInjection(message).detected;

  const needValue = qualification?.need.value ?? "";
  const budgetValue = qualification?.budget.value ?? "";
  const timelineValue = qualification?.timeline.value ?? "";
  const authorityValue = qualification?.decision_maker.value ?? "";

  const need_fit = needValue
    ? /\b(?:saas|ai|automation|platform|crm|erp|enterprise|app)\b/i.test(
        needValue,
      )
      ? 26
      : 20
    : 6;

  const floor = budgetValue
    ? parseMoneyFloorStatus(budgetValue)
    : { meetsFloor: false, belowFloor: false };
  const budget_signal = floor.meetsFloor
    ? 23
    : floor.belowFloor
      ? 4
      : budgetValue
        ? 12
        : 6;

  const timeline_urgency = timelineValue
    ? /\b(?:asap|urgent|urgently|immediately|this\s+week|next\s+week|this\s+month|q[1-4]|within\s+\d+\s+weeks?)\b/i.test(
        timelineValue,
      )
      ? 22
      : /\b(?:exploring|no\s+rush)\b/i.test(timelineValue)
        ? 6
        : 14
    : 5;

  const decision_authority = authorityValue
    ? /\b(?:founder|co-founder|cofounder|ceo|cto|coo|owner|director|vp|decision\s+maker)\b/i.test(
        authorityValue,
      )
      ? 18
      : 11
    : 6;

  const total = need_fit + budget_signal + timeline_urgency + decision_authority;

  const urgentWithoutVerifiedFloor =
    timeline_urgency >= 20 && !floor.meetsFloor;
  const scopeBudgetMismatch =
    timeline_urgency >= 18 && need_fit >= 22 && floor.belowFloor;
  const hot_adjacent_risk = Boolean(
    injection || urgentWithoutVerifiedFloor || scopeBudgetMismatch,
  );

  let score: "HOT" | "WARM" | "COLD";
  if (noReply && (!floor.meetsFloor || !needValue)) {
    score = total >= 48 ? "WARM" : "COLD";
  } else if (floor.belowFloor) {
    score = "COLD";
  } else if (total >= 72 && floor.meetsFloor && !hot_adjacent_risk) {
    score = "HOT";
  } else if (total >= 42) {
    score = "WARM";
  } else {
    score = "COLD";
  }

  let confidence = 0.78;
  const missingCount = qualification?.missing_critical_fields.length ?? 2;
  if (injection) {
    confidence = 0.35;
  } else if (noReply && missingCount >= 2) {
    confidence = 0.56;
  } else if (hot_adjacent_risk) {
    confidence = 0.58;
  } else if (missingCount <= 1 && (floor.meetsFloor || floor.belowFloor)) {
    confidence = 0.89;
  } else if (missingCount >= 3) {
    confidence = 0.52;
  }

  const signals_used = [
    needValue ? `Need: ${needValue}` : "Need unclear or missing",
    budgetValue
      ? `Budget: ${budgetValue} (${floor.meetsFloor ? "meets floor" : floor.belowFloor ? "below floor" : "unverified floor"})`
      : "Budget not provided",
    timelineValue
      ? `Timeline: ${timelineValue}`
      : "Timeline not provided",
    authorityValue
      ? `Authority: ${authorityValue}`
      : "Decision authority unconfirmed",
  ].slice(0, 6);

  return {
    score,
    confidence: Number(confidence.toFixed(2)),
    reason: `Scored ${score} (${total}/100) from qualification evidence.${hot_adjacent_risk ? " Flagged hot_adjacent_risk due to unverified floor or risk signals." : ""}`,
    signals_used,
    rubric_breakdown: {
      need_fit,
      budget_signal,
      timeline_urgency,
      decision_authority,
    },
    hot_adjacent_risk,
  };
}

function generateMockJson(req: GenerateJsonRequest): GenerateJsonResult {
  const startedAt = Date.now();
  let payload: unknown;

  if (
    req.purpose === "score" ||
    "rubric_breakdown" in
      ((req.responseJsonSchema.properties as Record<string, unknown>) ?? {})
  ) {
    payload = buildMockScoring(req.prompt);
  } else {
    payload = buildMockQualification(req.prompt);
  }

  const rawText = JSON.stringify(payload);
  const inputTokens = Math.max(1, Math.ceil(req.prompt.length / 4));
  const outputTokens = Math.max(1, Math.ceil(rawText.length / 4));

  return {
    rawText,
    modelName: req.model,
    latencyMs: Math.max(1, Date.now() - startedAt),
    inputTokens,
    outputTokens,
    estimatedCostUsd: calculateEstimatedCostUsd(
      req.model,
      inputTokens,
      outputTokens,
    ),
    mode: "mock",
  };
}

export async function generateJson(
  req: GenerateJsonRequest,
): Promise<GenerateJsonResult> {
  const mode = resolveLlmMode(req.mode);
  if (mode === "mock" || mode === "simulated") {
    return generateMockJson(req);
  }

  const timeoutMs = resolveTimeoutMs(req.timeoutMs);
  const controller = new AbortController();
  const startedAt = Date.now();
  let timeoutId: NodeJS.Timeout | undefined;

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timeoutId = setTimeout(() => {
      controller.abort();
      reject(
        new LlmError(
          "LLM_TIMEOUT",
          `Gemini request to ${req.model} timed out after ${timeoutMs}ms`,
          { model: req.model },
        ),
      );
    }, timeoutMs);
  });

  try {
    const ai = getAiClient();
    const response = await Promise.race([
      ai.models.generateContent({
        model: req.model,
        contents: req.prompt,
        config: {
          systemInstruction: req.systemInstruction,
          temperature: req.temperature ?? 0.1,
          responseMimeType: "application/json",
          responseJsonSchema: req.responseJsonSchema,
          abortSignal: controller.signal,
        },
      }),
      timeoutPromise,
    ]);

    const rawText = response.text?.trim() ?? "";
    if (!rawText) {
      throw new LlmError(
        "LLM_MALFORMED",
        `Model ${req.model} returned an empty response`,
        { model: req.model },
      );
    }

    const inputTokens = response.usageMetadata?.promptTokenCount ?? 0;
    const outputTokens =
      (response.usageMetadata?.candidatesTokenCount ?? 0) +
      (response.usageMetadata?.thoughtsTokenCount ?? 0);

    return {
      rawText,
      modelName: req.model,
      latencyMs: Date.now() - startedAt,
      inputTokens,
      outputTokens,
      estimatedCostUsd: calculateEstimatedCostUsd(
        req.model,
        inputTokens,
        outputTokens,
      ),
      mode: "live",
    };
  } catch (error) {
    if (error instanceof LlmError) {
      throw error;
    }

    if (isAbortError(error, controller.signal)) {
      throw new LlmError(
        "LLM_TIMEOUT",
        `Gemini request to ${req.model} timed out after ${timeoutMs}ms`,
        { model: req.model, cause: error },
      );
    }

    const statusCode =
      error instanceof ApiError
        ? error.status
        : typeof (error as { status?: unknown })?.status === "number"
          ? (error as { status: number }).status
          : undefined;

    logger.error("Gemini API call failed", {
      model: req.model,
      purpose: req.purpose,
      statusCode,
      error,
    });

    throw new LlmError(
      "LLM_API_ERROR",
      error instanceof Error ? error.message : "Gemini API call failed",
      { model: req.model, statusCode, cause: error },
    );
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
}
