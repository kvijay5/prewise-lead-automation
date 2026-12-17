"use client";

export function StudioIllustration() {
  return (
    <div className="rounded-2xl border border-[#141414] bg-[#F5F3EE] p-5">
      <div className="mb-3 flex items-center justify-between font-mono text-[11px] uppercase tracking-[0.14em] text-[#141414]/70">
        <span>PIPELINE // AGENTIC WORKFLOW</span>
        <span>DETERMINISTIC + GEMINI</span>
      </div>

      <svg
        viewBox="0 0 640 180"
        className="h-auto w-full"
        role="img"
        aria-label="Minimalist pipeline diagram showing 01 Capture, 02 Qualify, 03 Score, and 04 Act"
      >
        {/* Subtle studio registration marks */}
        <line x1="8" y1="12" x2="22" y2="12" stroke="#141414" strokeWidth="1" />
        <line x1="12" y1="8" x2="12" y2="22" stroke="#141414" strokeWidth="1" />
        <line x1="618" y1="168" x2="632" y2="168" stroke="#141414" strokeWidth="1" />
        <line x1="628" y1="158" x2="628" y2="172" stroke="#141414" strokeWidth="1" />

        {/* Connectors */}
        <g stroke="#141414" strokeWidth="1.25" fill="none">
          <line x1="138" y1="74" x2="170" y2="74" />
          <polyline points="164,69 170,74 164,79" />

          <line x1="296" y1="74" x2="328" y2="74" />
          <polyline points="322,69 328,74 322,79" />

          <line x1="454" y1="74" x2="486" y2="74" />
          <polyline points="480,69 486,74 480,79" />

          {/* Guardrail feedback / escalation rail */}
          <path
            d="M 550 116 L 550 144 L 74 144 L 74 120"
            strokeDasharray="4 4"
            strokeWidth="1"
          />
          <polyline points="69,126 74,120 79,126" strokeWidth="1" />
        </g>

        {/* Step 01: CAPTURE */}
        <g transform="translate(14, 28)">
          <rect
            x="0"
            y="0"
            width="124"
            height="88"
            rx="10"
            fill="#FFFFFF"
            stroke="#141414"
            strokeWidth="1.25"
          />
          <text
            x="12"
            y="21"
            fill="#141414"
            fontFamily="var(--font-ibm-plex-mono), monospace"
            fontSize="10"
            letterSpacing="1.2"
          >
            01
          </text>
          <rect
            x="88"
            y="11"
            width="24"
            height="16"
            rx="2"
            fill="none"
            stroke="#141414"
            strokeWidth="1.2"
          />
          <polyline
            points="88,12 100,21 112,12"
            fill="none"
            stroke="#141414"
            strokeWidth="1.2"
          />
          <text
            x="12"
            y="54"
            fill="#141414"
            fontFamily="var(--font-space-grotesk), sans-serif"
            fontSize="14"
            fontWeight="700"
          >
            CAPTURE
          </text>
          <text
            x="12"
            y="72"
            fill="#141414"
            opacity="0.65"
            fontFamily="var(--font-ibm-plex-mono), monospace"
            fontSize="9.5"
          >
            DEDUP + MASK
          </text>
        </g>

        {/* Step 02: QUALIFY */}
        <g transform="translate(172, 28)">
          <rect
            x="0"
            y="0"
            width="124"
            height="88"
            rx="10"
            fill="#FFFFFF"
            stroke="#141414"
            strokeWidth="1.25"
          />
          <text
            x="12"
            y="21"
            fill="#141414"
            fontFamily="var(--font-ibm-plex-mono), monospace"
            fontSize="10"
            letterSpacing="1.2"
          >
            02
          </text>
          <circle
            cx="96"
            cy="19"
            r="6.5"
            fill="none"
            stroke="#141414"
            strokeWidth="1.2"
          />
          <line
            x1="101"
            y1="24"
            x2="108"
            y2="31"
            stroke="#141414"
            strokeWidth="1.2"
          />
          <text
            x="12"
            y="54"
            fill="#141414"
            fontFamily="var(--font-space-grotesk), sans-serif"
            fontSize="14"
            fontWeight="700"
          >
            QUALIFY
          </text>
          <text
            x="12"
            y="72"
            fill="#141414"
            opacity="0.65"
            fontFamily="var(--font-ibm-plex-mono), monospace"
            fontSize="9.5"
          >
            EVIDENCE JSON
          </text>
        </g>

        {/* Step 03: SCORE */}
        <g transform="translate(330, 28)">
          <rect
            x="0"
            y="0"
            width="124"
            height="88"
            rx="10"
            fill="#FFFFFF"
            stroke="#141414"
            strokeWidth="1.25"
          />
          <text
            x="12"
            y="21"
            fill="#141414"
            fontFamily="var(--font-ibm-plex-mono), monospace"
            fontSize="10"
            letterSpacing="1.2"
          >
            03
          </text>
          <path
            d="M 88 26 A 11 11 0 0 1 110 26"
            fill="none"
            stroke="#141414"
            strokeWidth="1.2"
          />
          <line
            x1="99"
            y1="26"
            x2="106"
            y2="16"
            stroke="#141414"
            strokeWidth="1.2"
          />
          <text
            x="12"
            y="54"
            fill="#141414"
            fontFamily="var(--font-space-grotesk), sans-serif"
            fontSize="14"
            fontWeight="700"
          >
            SCORE
          </text>
          <text
            x="12"
            y="72"
            fill="#141414"
            opacity="0.65"
            fontFamily="var(--font-ibm-plex-mono), monospace"
            fontSize="9.5"
          >
            RUBRIC / 0.65
          </text>
        </g>

        {/* Step 04: ACT */}
        <g transform="translate(488, 28)">
          <rect
            x="0"
            y="0"
            width="124"
            height="88"
            rx="10"
            fill="#141414"
            stroke="#141414"
            strokeWidth="1.25"
          />
          <text
            x="12"
            y="21"
            fill="#F5F3EE"
            fontFamily="var(--font-ibm-plex-mono), monospace"
            fontSize="10"
            letterSpacing="1.2"
          >
            04
          </text>
          <polyline
            points="92,16 108,16 108,28"
            fill="none"
            stroke="#F5F3EE"
            strokeWidth="1.2"
          />
          <line
            x1="92"
            y1="30"
            x2="108"
            y2="16"
            stroke="#F5F3EE"
            strokeWidth="1.2"
          />
          <text
            x="12"
            y="54"
            fill="#FFFFFF"
            fontFamily="var(--font-space-grotesk), sans-serif"
            fontSize="14"
            fontWeight="700"
          >
            ACT
          </text>
          <text
            x="12"
            y="72"
            fill="#F5F3EE"
            opacity="0.8"
            fontFamily="var(--font-ibm-plex-mono), monospace"
            fontSize="9.5"
          >
            BOOK / HANDOVER
          </text>
        </g>

        {/* Bottom rail annotation */}
        <rect x="218" y="135" width="204" height="18" rx="9" fill="#F5F3EE" />
        <text
          x="320"
          y="147"
          textAnchor="middle"
          fill="#141414"
          fontFamily="var(--font-ibm-plex-mono), monospace"
          fontSize="9.5"
          letterSpacing="0.8"
        >
          AUDIT LOG · GUARDRAILS · DLQ
        </text>
      </svg>
    </div>
  );
}
