import type { PromptDefinition, ScorePromptInput } from "./types";

const SYSTEM_INSTRUCTION = `You score inbound B2B tech-services leads as HOT, WARM, or COLD using the provided qualification extraction.
Return JSON matching the provided schema strictly.
Score rubric_breakdown within bounds:
- need_fit: 0..30
- budget_signal: 0..25
- timeline_urgency: 0..25
- decision_authority: 0..20
Set confidence in 0..1, signals_used (1..6 concise strings), reason, and hot_adjacent_risk.`;

export const scorePromptV1: PromptDefinition<ScorePromptInput> = {
  version: "v1",
  systemInstruction: SYSTEM_INSTRUCTION,
  buildUserPrompt(input) {
    return [
      `Channel: ${input.channel}`,
      `Qualification JSON:\n${JSON.stringify(input.qualification, null, 2)}`,
      "Lead message:",
      input.wrappedMessage,
    ].join("\n\n");
  },
};
