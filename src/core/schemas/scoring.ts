import { z } from "zod";

export const rubricBreakdownSchema = z.object({
  need_fit: z.number().min(0).max(30),
  budget_signal: z.number().min(0).max(25),
  timeline_urgency: z.number().min(0).max(25),
  decision_authority: z.number().min(0).max(20),
});

export const scoringOutputSchema = z.object({
  score: z.enum(["HOT", "WARM", "COLD"]),
  confidence: z.number().min(0).max(1),
  reason: z.string().trim().min(1),
  signals_used: z.array(z.string().trim().min(1)).min(1).max(6),
  rubric_breakdown: rubricBreakdownSchema,
  hot_adjacent_risk: z.boolean(),
});

export type ScoringRubricBreakdown = z.infer<typeof rubricBreakdownSchema>;
export type ScoringOutput = z.infer<typeof scoringOutputSchema>;

export const scoringJsonSchema: Record<string, unknown> = {
  type: "object",
  properties: {
    score: {
      type: "string",
      enum: ["HOT", "WARM", "COLD"],
    },
    confidence: {
      type: "number",
      minimum: 0,
      maximum: 1,
    },
    reason: {
      type: "string",
    },
    signals_used: {
      type: "array",
      items: { type: "string" },
      minItems: 1,
      maxItems: 6,
    },
    rubric_breakdown: {
      type: "object",
      properties: {
        need_fit: { type: "number", minimum: 0, maximum: 30 },
        budget_signal: { type: "number", minimum: 0, maximum: 25 },
        timeline_urgency: { type: "number", minimum: 0, maximum: 25 },
        decision_authority: { type: "number", minimum: 0, maximum: 20 },
      },
      required: [
        "need_fit",
        "budget_signal",
        "timeline_urgency",
        "decision_authority",
      ],
      additionalProperties: false,
    },
    hot_adjacent_risk: {
      type: "boolean",
    },
  },
  required: [
    "score",
    "confidence",
    "reason",
    "signals_used",
    "rubric_breakdown",
    "hot_adjacent_risk",
  ],
  additionalProperties: false,
};
