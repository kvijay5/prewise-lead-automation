import { qualifyPromptV1 } from "./qualify.v1";
import { qualifyPromptV2 } from "./qualify.v2";
import { scorePromptV1 } from "./score.v1";
import { scorePromptV2 } from "./score.v2";
import type {
  PromptDefinition,
  QualifyPromptInput,
  ScorePromptInput,
} from "./types";

const QUALIFY_PROMPTS: Record<string, PromptDefinition<QualifyPromptInput>> = {
  v1: qualifyPromptV1,
  v2: qualifyPromptV2,
};

const SCORE_PROMPTS: Record<string, PromptDefinition<ScorePromptInput>> = {
  v1: scorePromptV1,
  v2: scorePromptV2,
};

function resolvePromptVersion(version?: string): string {
  const candidate = version?.trim() || process.env.PROMPT_VERSION?.trim() || "v2";
  return candidate;
}

export function getQualifyPrompt(
  version?: string,
): PromptDefinition<QualifyPromptInput> {
  const resolved = resolvePromptVersion(version);
  const prompt = QUALIFY_PROMPTS[resolved];
  if (!prompt) {
    throw new Error(`Unsupported qualify prompt version: ${resolved}`);
  }
  return prompt;
}

export function getScorePrompt(
  version?: string,
): PromptDefinition<ScorePromptInput> {
  const resolved = resolvePromptVersion(version);
  const prompt = SCORE_PROMPTS[resolved];
  if (!prompt) {
    throw new Error(`Unsupported score prompt version: ${resolved}`);
  }
  return prompt;
}
