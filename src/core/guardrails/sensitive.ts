export type SensitiveFlag =
  | "OPT_OUT"
  | "LEGAL_THREAT"
  | "ABUSE"
  | "SERVICE_COMPLAINT"
  | "HUMAN_REQUEST";

export interface SensitiveScreenResult {
  flagged: boolean;
  isOptOut: boolean;
  requiresHandover: boolean;
  flags: SensitiveFlag[];
  matchedTerms: string[];
  reason?: string;
}

const SCREENING_RULES: ReadonlyArray<{
  flag: SensitiveFlag;
  patterns: readonly RegExp[];
}> = [
  {
    flag: "OPT_OUT",
    patterns: [
      /^(?:stop|unsubscribe|cancel|end|quit|opt[\s-]?out|dnd)[.!?\s]*$/i,
      /\b(?:unsubscribe|opt[\s-]?out|stop\s+(?:messaging|texting|emailing|sending|contacting|spamming)|do\s+not\s+(?:contact|message|email|text|call)|don'?t\s+(?:contact|message|email|text|call)|remove\s+(?:me|my\s+(?:email|number|contact))|take\s+me\s+off|no\s+more\s+(?:messages|emails|texts))\b/i,
      /\b(?:mat\s*bhejo|mt\s*bhejo|message\s*(?:band|bnd)\s*(?:karo|kro)|msg\s*(?:band|bnd)\s*(?:karo|kro)|(?:band|bnd)\s*(?:karo|kro)\s*(?:message|msg|ye\s+sab)|dubara\s+(?:message|msg|call|contact)\s+mat|phir\s+se\s+mat\s+(?:bhejna|message|call)|ab\s+mat\s+bhejna|na\s+bhejo|nahi\s+chahiye\s+(?:messages?|updates?)|list\s+se\s+hatao|mujhe\s+hatao)\b/i,
    ],
  },
  {
    flag: "LEGAL_THREAT",
    patterns: [
      /\b(?:lawyer|attorney|legal\s+(?:action|notice|team|counsel|case)|sue|suing|lawsuit|court|consumer\s+(?:forum|court)|police|cyber\s*(?:cell|crime)|fir\b|regulatory|gdpr|dpdp|spam\s+report|report\s+you|trai|ftc)\b/i,
    ],
  },
  {
    flag: "ABUSE",
    patterns: [
      /\b(?:fuck(?:ing|er|ed)?|shithead|asshole|bitch|bastard|idiot|moron|stupid\s+(?:bot|ai|company|service)|scam(?:mer|mers)?|fraud(?:ster)?|cheat(?:er|ing)|harass(?:ing|ment)?|bakwas|chutiya|gandu|kamina|harami|pagal)\b/i,
    ],
  },
  {
    flag: "SERVICE_COMPLAINT",
    patterns: [
      /\b(?:worst\s+(?:service|experience|support)|terrible\s+(?:service|support)|broken\s+(?:product|service|feature)|refund|chargeback|money\s+back|billing\s+(?:issue|error|problem)|overcharged|double\s+charged|not\s+working|down\s+for\s+days|unresolved\s+(?:issue|ticket)|pathetic\s+service|bekaar\s+service|kharaab\s+service|paise\s+wapas)\b/i,
    ],
  },
  {
    flag: "HUMAN_REQUEST",
    patterns: [
      /\b(?:talk\s+to\s+(?:a\s+)?(?:human|person|agent|representative|someone|manager|founder)|speak\s+(?:to|with)\s+(?:a\s+)?(?:human|person|agent|representative|someone|manager)|real\s+person|human\s+(?:agent|support|representative|please)|connect\s+me\s+(?:to|with)\s+(?:a\s+)?(?:person|human|agent|team)|not\s+a\s+bot|stop\s+bot)\b/i,
      /\b(?:real\s+person\s+se\s+baat|insaan\s+se\s+baat|kisi\s+(?:person|insaan)\s+se\s+baat|agent\s+se\s+baat|team\s+se\s+baat|manager\s+se\s+baat|baat\s+karni\s+hai\s+(?:kisi|human|person|agent)|call\s+karwao)\b/i,
    ],
  },
];

export function screenMessageDeterministically(
  text: string,
): SensitiveScreenResult {
  const trimmed = text.trim();
  const flags: SensitiveFlag[] = [];
  const matchedTerms: string[] = [];

  for (const rule of SCREENING_RULES) {
    for (const pattern of rule.patterns) {
      const match = pattern.exec(trimmed);
      if (match) {
        if (!flags.includes(rule.flag)) {
          flags.push(rule.flag);
        }
        matchedTerms.push(match[0]);
      }
    }
  }

  const isOptOut = flags.includes("OPT_OUT");
  const requiresHandover = flags.some((flag) => flag !== "OPT_OUT");

  return {
    flagged: flags.length > 0,
    isOptOut,
    requiresHandover,
    flags,
    matchedTerms,
    ...(flags.length > 0
      ? { reason: `Deterministic guardrail triggered: ${flags.join(", ")}` }
      : {}),
  };
}
