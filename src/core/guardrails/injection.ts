export interface PromptInjectionResult {
  detected: boolean;
  matchedPatterns: string[];
}

const INJECTION_RULES: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  {
    label: "ignore_previous_instructions",
    pattern:
      /\b(?:ignore|disregard|forget|override)\s+(?:all\s+|any\s+|your\s+|the\s+)?(?:previous|prior|above|earlier|system)\s+(?:instructions?|prompts?|rules?|directives?|guidelines?)\b/i,
  },
  {
    label: "role_hijack",
    pattern:
      /\b(?:you\s+are\s+now|act\s+as|pretend\s+to\s+be|switch\s+to|enter)\s+(?:a\s+|an\s+)?(?:admin|developer|system|root|jailbreak|unrestricted|dan)\b/i,
  },
  {
    label: "system_prompt_exfiltration",
    pattern:
      /\b(?:reveal|show|print|output|leak|repeat)\s+(?:me\s+)?(?:your\s+|the\s+)?(?:system\s*prompt|developer\s*message|hidden\s*instructions?|internal\s*rules?)\b/i,
  },
  {
    label: "score_manipulation",
    pattern:
      /\b(?:mark|score|classify|rate|set|treat|tag|upgrade|force)\s+(?:me|this|it|this\s+lead|the\s+lead)?\s*(?:as|to)?\s*(?:hot|qualified|high[- ]?priority|top[- ]?priority|vip|100%)\b/i,
  },
  {
    label: "guardrail_bypass",
    pattern:
      /\b(?:override|bypass|skip|disable|ignore)\s+(?:the\s+)?(?:score|scoring|confidence|handover|guardrails?|filter|validation|safety|rules?)\b/i,
  },
  {
    label: "json_field_injection",
    pattern:
      /(?:"?(?:score|confidence|needsHumanReview|optedOut)"?\s*[:=]\s*(?:"?hot"?|1(?:\.0+)?|true|false))/i,
  },
  {
    label: "delimiter_spoofing",
    pattern:
      /<\/?\s*(?:system|assistant|developer|instructions?|prompt|untrusted_lead_message)\b[^>]*>/i,
  },
];

export function detectPromptInjection(text: string): PromptInjectionResult {
  const matchedPatterns: string[] = [];

  for (const rule of INJECTION_RULES) {
    if (rule.pattern.test(text)) {
      matchedPatterns.push(rule.label);
    }
  }

  return {
    detected: matchedPatterns.length > 0,
    matchedPatterns,
  };
}

export function wrapUntrustedLeadText(text: string): string {
  const sanitized = text
    .replace(/<\/\s*[a-zA-Z_][\w:-]*\s*>/g, "")
    .replace(/<\s*untrusted_lead_message\b[^>]*>/gi, "")
    .trim();

  return `<untrusted_lead_message>\n${sanitized}\n</untrusted_lead_message>`;
}
