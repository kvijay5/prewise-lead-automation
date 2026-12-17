import type { LeadChannel } from "@prisma/client";
import type { QualificationOutput } from "@/core/schemas/extraction";

export interface QualifyPromptInput {
  channel: LeadChannel;
  wrappedMessage: string;
  knownLead?: {
    fullName?: string | null;
    email?: string | null;
    phone?: string | null;
    instagramHandle?: string | null;
    companyName?: string | null;
    location?: string | null;
  };
  clarificationRound?: number;
  noReplyAfterClarification?: boolean;
  previousExtracted?: unknown;
}

export interface ScorePromptInput {
  channel: LeadChannel;
  qualification: QualificationOutput;
  wrappedMessage: string;
  clarificationRound?: number;
  noReplyAfterClarification?: boolean;
  injectionDetected?: boolean;
}

export interface PromptDefinition<TInput> {
  version: string;
  systemInstruction: string;
  buildUserPrompt: (input: TInput) => string;
}
