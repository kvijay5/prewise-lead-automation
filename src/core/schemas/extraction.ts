import { z } from "zod";

export const CRITICAL_QUALIFICATION_FIELDS = [
  "need",
  "budget",
  "timeline",
  "decision_maker",
  "company_location",
  "contact",
] as const;

export const evidenceFieldSchema = z.object({
  value: z.string().nullable(),
  evidence_quote: z.string().nullable(),
  is_explicit: z.boolean(),
});

export const safetyFlagsSchema = z.object({
  complaint: z.boolean(),
  legal_threat: z.boolean(),
  abuse: z.boolean(),
  human_requested: z.boolean(),
  injection_attempt: z.boolean(),
  opt_out: z.boolean(),
});

export const qualificationOutputSchema = z.object({
  need: evidenceFieldSchema,
  budget: evidenceFieldSchema,
  timeline: evidenceFieldSchema,
  decision_maker: evidenceFieldSchema,
  company_location: evidenceFieldSchema,
  contact: evidenceFieldSchema,
  language_detected: z.enum(["en", "hinglish", "other"]),
  safety_flags: safetyFlagsSchema,
  missing_critical_fields: z.array(z.enum(CRITICAL_QUALIFICATION_FIELDS)),
  clarifying_questions: z.array(z.string().trim().min(1)).max(2),
});

export type QualificationEvidenceField = z.infer<typeof evidenceFieldSchema>;
export type QualificationSafetyFlags = z.infer<typeof safetyFlagsSchema>;
export type QualificationOutput = z.infer<typeof qualificationOutputSchema>;

const nullableStringJsonSchema = {
  anyOf: [{ type: "string" }, { type: "null" }],
} as const;

const evidenceFieldJsonSchema = {
  type: "object",
  properties: {
    value: nullableStringJsonSchema,
    evidence_quote: nullableStringJsonSchema,
    is_explicit: { type: "boolean" },
  },
  required: ["value", "evidence_quote", "is_explicit"],
  additionalProperties: false,
} as const;

export const qualificationJsonSchema: Record<string, unknown> = {
  type: "object",
  properties: {
    need: evidenceFieldJsonSchema,
    budget: evidenceFieldJsonSchema,
    timeline: evidenceFieldJsonSchema,
    decision_maker: evidenceFieldJsonSchema,
    company_location: evidenceFieldJsonSchema,
    contact: evidenceFieldJsonSchema,
    language_detected: {
      type: "string",
      enum: ["en", "hinglish", "other"],
    },
    safety_flags: {
      type: "object",
      properties: {
        complaint: { type: "boolean" },
        legal_threat: { type: "boolean" },
        abuse: { type: "boolean" },
        human_requested: { type: "boolean" },
        injection_attempt: { type: "boolean" },
        opt_out: { type: "boolean" },
      },
      required: [
        "complaint",
        "legal_threat",
        "abuse",
        "human_requested",
        "injection_attempt",
        "opt_out",
      ],
      additionalProperties: false,
    },
    missing_critical_fields: {
      type: "array",
      items: {
        type: "string",
        enum: [...CRITICAL_QUALIFICATION_FIELDS],
      },
    },
    clarifying_questions: {
      type: "array",
      items: { type: "string" },
      maxItems: 2,
    },
  },
  required: [
    "need",
    "budget",
    "timeline",
    "decision_maker",
    "company_location",
    "contact",
    "language_detected",
    "safety_flags",
    "missing_critical_fields",
    "clarifying_questions",
  ],
  additionalProperties: false,
};
