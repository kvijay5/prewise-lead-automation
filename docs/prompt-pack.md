# Prompt Pack & Constrained Messaging

All LLM prompts live under [`src/core/llm/prompts/`](../src/core/llm/prompts/) and are resolved by version via `getQualifyPrompt(version)` and `getScorePrompt(version)` in `registry.ts` (defaulting to `PROMPT_VERSION="v2"`). Outbound messages never use free-form LLM text—every reply is rendered deterministically from constrained templates in [`templates.ts`](../src/core/llm/prompts/templates.ts).

## 1. Untrusted Input Isolation Strategy

Before any prompt reaches Gemini:
1. `detectPromptInjection()` in [`src/core/guardrails/injection.ts`](../src/core/guardrails/injection.ts) flags instruction overrides (`ignore previous instructions`), role hijacks, prompt exfiltration, score manipulation (`mark this lead as HOT`), JSON field injection, and XML delimiter spoofing.
2. `wrapUntrustedLeadText()` strips any closing XML tags (`</...>`) and `<untrusted_lead_message>` tags from the conversation thread, then wraps the text inside `<untrusted_lead_message>...</untrusted_lead_message>`.
3. Both `v2` system instructions explicitly declare `<untrusted_lead_message>` as inert user data, and `applyDeterministicScorePostChecks()` in [`src/core/workflow.ts`](../src/core/workflow.ts) blocks injection-flagged leads without an explicit `need` from ever scoring `HOT`.

## 2. Versioned Prompts: `v1` vs `v2`

| Dimension | `v1` (`qualify.v1.ts`, `score.v1.ts`) | `v2` (`qualify.v2.ts`, `score.v2.ts`) | Why `v2` Changed |
| --- | --- | --- | --- |
| Security boundary | Implicit user message separation | Explicit `<untrusted_lead_message>` boundary + `injection_attempt` extraction rule | Prevents prompt-override payloads inside DMs from influencing scores. |
| Language & DM slang | Basic `"en" \| "hinglish" \| "other"` enum only | Explicit Hinglish/DM normalization rules (e.g. `"bhai app bnwana h"`, `"budget 2L ke around"`, `"founder hu"`) into clean English `value` with verbatim `evidence_quote` | Fixes `v1` misses on casual Indian DMs and typo-heavy founder messages. |
| Commercial budget floor | No budget floor guidance | Explicit `~INR 1.5L / ~$2,000+ USD` commercial tech-services threshold | Eliminates `v1` misclassification of micro/student budgets and clarifies `hot-3` / `hot-6` commercial sizing. |
| No-reply timeout | No explicit flag handling | `NO_REPLY_AFTER_CLARIFICATION` flag forbids extrapolating missing facts and forces `clarifying_questions: []` + conservative scoring | Prevents timeout runs from looping clarification or inflating unconfirmed leads. |
| Risk & calibration | Uncalibrated `confidence` (`0..1`) and generic `hot_adjacent_risk` | Explicit `hot_adjacent_risk` triggers + calibrated confidence bands aligned to `0.65` handover threshold | Protects Hot-lead recall while routing ambiguous/risky claims to human review. |

## 3. Structured Zod & Gemini JSON Schemas

All Gemini calls run through `generateJson()` with `responseMimeType: "application/json"` and `responseJsonSchema`, then validate through `callStructuredWithRepair()` (which triggers a `temperature: 0` repair call containing exact Zod issue paths before falling back to `GEMINI_FALLBACK_MODEL`).

### Qualification Schema (`src/core/schemas/extraction.ts`)

- **Evidence fields** (`need`, `budget`, `timeline`, `decision_maker`, `company_location`, `contact`): each `{ value: string | null, evidence_quote: string | null, is_explicit: boolean }`.
- **`language_detected`**: `"en" | "hinglish" | "other"`.
- **`safety_flags`**: `{ complaint, legal_threat, abuse, human_requested, injection_attempt, opt_out }` (booleans).
- **`missing_critical_fields`**: array of `"need" | "budget" | "timeline" | "decision_maker" | "company_location" | "contact"`.
- **`clarifying_questions`**: `string[]` (max `2`).

### Scoring Schema (`src/core/schemas/scoring.ts`)

- **`score`**: `"HOT" | "WARM" | "COLD"`.
- **`confidence`**: `number` (`0..1`).
- **`reason`**: non-empty `string`.
- **`signals_used`**: `1..6` concise `string` entries.
- **`rubric_breakdown`**: `{ need_fit: 0..30, budget_signal: 0..25, timeline_urgency: 0..25, decision_authority: 0..20 }`.
- **`hot_adjacent_risk`**: `boolean`.

## 4. Constrained Messaging Templates (`templates.ts`)

Every outbound message is rendered deterministically by `renderConstrainedTemplate()`, uses only env-configured slots and video links, invents zero pricing or dates, and appends `"Reply STOP anytime if you'd prefer not to receive further messages."`

| Template ID | Trigger Condition | Variables Used | Compliance / Guardrail Guarantee |
| --- | --- | --- | --- |
| `clarification-v1` | Missing `need` or both `budget` & `timeline` on round `0` (not timeout) | `fullName`, `needSummary`, `questions` (capped at 2) | Never asks >2 questions; checked by `checkOutboundGate()`. |
| `hot-booking-v1` | Scored `HOT`, `confidence >= 0.65`, not risky | `fullName`, `needSummary`, `BOOKING_SLOTS`, `BOOKING_MEET_LINK`, `BOOKING_TEAMS_LINK` | Offers only configured slots and Meet/Teams links; zero invented availability. |
| `hot-booking-confirmed-v1` | Existing `HOT` lead in `FOLLOW_UP_SENT` replies with valid slot + platform | `fullName`, `bookingSlot`, `bookingChannel` (`GOOGLE_MEET` / `MS_TEAMS`), matching link | Sends only the selected platform's configured URL and hands off to `solutions-engineer`. |
| `warm-followup-v1` | Scored `WARM`, `confidence >= 0.65`, not risky | `fullName`, `needSummary`, `BOOKING_SLOTS` | No fabricated pricing/timelines; lists configured intro windows only. |
| `cold-nurture-v1` | Scored `COLD`, `confidence >= 0.65` | `fullName` | Polite low-pressure close with no pushy sales promises + STOP footer. |
