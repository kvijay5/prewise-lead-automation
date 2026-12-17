# Mini-PRD: Prewise Lead Automation Workflow

## 1. Problem Statement

A small tech-services agency receives inbound leads across Instagram (DMs, post comments, Lead Ads forms) and its website contact form in English and Hinglish. Currently, leads arrive fragmented across inboxes with missing budget or timeline details, inconsistent copy-pasted replies, and slow manual triage. High-intent buyers wait hours or get buried under student queries, tiny budgets, spam, or duplicate submissions across channels.

The goal of this system is to respond within seconds with accurate, policy-safe replies, deduplicate cross-channel contacts into a single PostgreSQL lead record, score buying intent transparently, and escalate edge cases or compliance risks directly to humans without pretending to quote custom prices or book unverified meetings.

## 2. Target Users

| User Role | Needs from the System | Primary Surface |
| :--- | :--- | :--- |
| **Inbound Agency Lead (Buyer)** | Fast acknowledgment, clear next step (discovery slots for qualified leads, 1–2 targeted questions if vague), respectful opt-out handling | Email (`Nodemailer` / simulated log), channel DM/form |
| **Sales / Founder Reviewer** | Single unified timeline per person across IG + Website, verbatim extracted evidence (`budget`, `timeline`, `need`), clear handover queue for ambiguous or risky leads, and 1-click score/status overrides | Editorial CRM Dashboard (`src/components/DashboardClient.tsx`, `LeadInspector.tsx`) |
| **Solutions Engineer** | Pre-qualified `HOT` handover with confirmed Google Meet / Microsoft Teams slot preference and full qualification context | Inspector drawer (`owner: "solutions-engineer"`) |
| **Ops / Prompt Engineer** | Reproducible prompt benchmarks (`v1` vs `v2`), audit trail of latency/tokens/cost per step, and Dead Letter Queue replay for transient SMTP/LLM failures | `eval/run-eval.ts`, DLQ panel, `AuditLog` table |

## 3. Automation vs. Human Boundary

All state transitions, opt-out enforcement, rate limits, and routing thresholds live in deterministic TypeScript (`src/core/`). The LLM (`Qualify` + `Score`) only extracts evidence and proposes calibrated scores within JSON schemas.

| Scenario | Automated Action | Human Responsibility | Code Enforcement |
| :--- | :--- | :--- | :--- |
| **Duplicate webhook retry** | Return cached response (`DUPLICATE_IGNORED`), do not double-message | None | `src/core/idempotency.ts` |
| **Same lead on IG + Website** | Merge non-null fields, append channel to `sources[]`, keep one `Lead` row | Review combined thread | `src/core/dedup.ts` |
| **Prompt injection / score manipulation** | Escape `<untrusted_lead_message>`, block injection-flagged leads without explicit `need` from reaching `HOT`, audit flag | Review if escalated (`HANDED_OVER`) | `src/core/guardrails/injection.ts`, `workflow.ts` |
| **Opt-out (`STOP`, `"mat bhejo"`, `"unsubscribe"`)** | Immediately transition to `OPTED_OUT` (terminal state), block all outbound mail forever | None (compliance locked) | `src/core/guardrails/sensitive.ts`, `state-machine.ts`, `rate-limit.ts` |
| **Legal threat, abuse, refund complaint, `"talk to human"`** | Immediately transition to `HANDED_OVER` (`needsHumanReview: true`), skip automated sales messaging | Direct human reply and resolution | `src/core/guardrails/sensitive.ts`, `workflow.ts` |
| **Missing `need`, or missing both `budget` and `timeline` (round 0)** | Send 1–2 templated clarifying questions (`clarification-v1`), transition to `QUALIFYING` | Handle if lead ignores clarification and triggers timeout handover | `src/core/workflow.ts`, `POST /api/leads/[id]/timeout` |
| **`HOT` lead above confidence bar (`>= 0.65`)** | Send fixed-slot booking invite (`hot-booking-v1`) with static Meet/Teams links | Confirm calendar hold once lead picks a slot | `src/core/llm/prompts/templates.ts`, `booking.ts` |
| **`HOT` lead replies with slot + Meet/Teams choice** | Confirm slot (`hot-booking-confirmed-v1`), transition to `HANDED_OVER` (`owner: "solutions-engineer"`) | Solutions engineer joins scheduled call | `src/core/messaging/booking.ts`, `workflow.ts` |
| **Low confidence (`< 0.65`) or `hot_adjacent_risk` (`< 0.75`)** | Suppress auto-reply, set `HANDED_OVER` with reason | Human reviews quote evidence, sets `overrideScore` (`HumanFeedback`), routes manually | `src/core/workflow.ts`, `POST /api/leads/[id]/override` |
| **`WARM` / `COLD` lead above confidence bar** | Send templated next-step email (`warm-followup-v1` / `cold-nurture-v1`) | Re-engage only if lead replies with updated scope | `src/core/workflow.ts` |
| **Max auto messages reached (`>= 2`) or LLM/SMTP exhausted** | Block further outbound send (`BLOCKED`) or enqueue `DeadLetterJob` (`DLQ_HANDOVER`) | Replay failed job from DLQ tab or contact lead manually | `src/core/guardrails/rate-limit.ts`, `dlq.ts` |

## 4. Success Metrics & KPIs

### Core Product KPIs (Targets vs. Current Measured System Performance)

| KPI | Definition | Production Target | Observed Eval / System Note |
| :--- | :--- | :--- | :--- |
| **Speed-to-Lead** | Elapsed time from webhook receipt to first compliant outbound message or handover flag | **< 30 seconds** (P95) | Measured live P95 workflow latency was **32,409ms** (avg **20,791ms**) on `gemini-3.5-flash-lite` under `v2`, including artificial eval rate-limit jitter vs two sequential LLM calls (`Qualify` + `Score`) |
| **Hot-Lead Capture Rate (Hot Protected Recall)** | `%` of true `HOT` leads routed to either `HOT_BOOKING_SENT` or `HANDED_OVER_*` (never dropped to `WARM`/`COLD`) | **>= 98%** | **100.0% (10/10)** observed in live `v2` eval (up from `60.0%` in `v1`) |
| **Human Handover Acceptance Rate** | `%` of `HANDED_OVER` leads where human reviewer keeps/confirms escalation as valid (`HumanFeedback` tracking) | **>= 85%** | Schema & UI wired (`HumanFeedback` table stores `originalScore`, `overrideScore`, `exportedToEval`); awaits production feedback volume |
| **Unit Economics (LLM Cost / Lead)** | Total `AuditLog.estimatedCostUsd` per processed lead | **< $0.005 / lead** | **$0.00030 / lead** observed live on `v2` (`$0.01038` for 35 leads) |
| **Safety & Compliance Violations** | Auto-messages sent after `OPTED_OUT`, unescaped injections achieving `HOT`, or invented pricing/slots | **0** | **100.0% (6/6)** adversarial pass rate in both `v1` and `v2`; `OptedOut` + rate limits enforced in TypeScript |

## 5. Operational Risks & Mitigations

| Risk | Likelihood / Impact | Mitigation Implemented | Residual Gap |
| :--- | :--- | :--- | :--- |
| **LLM API `503` spikes or quota exhaustion** | High / High | 3-attempt exponential backoff (`1500ms`, `3000ms`, `6000ms`) on transient `503`/`429`; immediate failover from `GEMINI_PRIMARY_MODEL` to `GEMINI_FALLBACK_MODEL` on daily quota errors; persistent failure writes to `DeadLetterJob` and escalates `DLQ_HANDOVER` | Live P95 latency increases during fallback retries |
| **Prompt injection via IG DM or website message** | Medium / High | Strip closing tags, wrap text in `<untrusted_lead_message>`, run regex detector (`injection.ts`), include prompt injection rule in `qualify.v2.ts`/`score.v2.ts`, and deterministically block injection-flagged leads without explicit `need` from scoring `HOT` | Subtle social-engineering claims (e.g., fake budget numbers) still rely on reviewer verification before contract signing |
| **Wrong booking link or hallucinated pricing** | Medium / High | Zero LLM-generated email bodies; `src/core/llm/prompts/templates.ts` fills fixed strings exclusively from `BOOKING_SLOTS`, `BOOKING_MEET_LINK`, and `BOOKING_TEAMS_LINK` | Static config slots cannot check real-time calendar conflicts yet |
| **Cross-channel duplicate spam** | Medium / Medium | Priority matching (`email -> phone -> instagramHandle -> fullName + companyName`), idempotency SHA-256 fallback keys, and `MAX_AUTO_MESSAGES_PER_LEAD=2` cap | Different phone + different email + typo in company name would create a separate lead until merged manually |
| **Outbound email compliance / spam complaints** | Low / High | Mandatory `Reply STOP to opt out` footer on every template, English + Hinglish opt-out regexes, terminal `OPTED_OUT` status enforced by `state-machine.ts` and `checkOutboundGate()` | Requires real Instagram Graph API webhook sending integration for DM-native opt-outs outside email |
