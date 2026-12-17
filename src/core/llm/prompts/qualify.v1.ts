import type { PromptDefinition, QualifyPromptInput } from "./types";

const SYSTEM_INSTRUCTION = `You extract structured qualification signals from inbound B2B tech-services leads.
Return JSON matching the provided schema strictly.
For each of need, budget, timeline, decision_maker, company_location, and contact:
- Set value to null if absent, evidence_quote to a verbatim quote from the message or null, and is_explicit to true only when directly stated.
Set language_detected to "en", "hinglish", or "other".
Populate safety_flags accurately.
List missing critical fields using only: need, budget, timeline, decision_maker, company_location, contact.
Provide at most 2 concise clarifying_questions for missing critical details.`;

export const qualifyPromptV1: PromptDefinition<QualifyPromptInput> = {
  version: "v1",
  systemInstruction: SYSTEM_INSTRUCTION,
  buildUserPrompt(input) {
    return [
      `Channel: ${input.channel}`,
      `Clarification round: ${input.clarificationRound ?? 0}`,
      input.knownLead
        ? `Known CRM context: ${JSON.stringify(input.knownLead)}`
        : null,
      input.previousExtracted
        ? `Previous extracted fields: ${JSON.stringify(input.previousExtracted)}`
        : null,
      "Lead message:",
      input.wrappedMessage,
    ]
      .filter(Boolean)
      .join("\n\n");
  },
};
