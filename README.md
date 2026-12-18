# Prewise Lead Automation

An agentic lead-qualification, scoring, and human-handover system for a custom software and AI services agency. Inbound leads from Instagram (DMs, comments, lead forms) and Website forms are normalized, deduplicated across channels, screened by deterministic compliance guardrails, qualified and scored with structured Gemini JSON outputs, and routed to constrained follow-up templates or human review—with every step persisted in Supabase PostgreSQL and visible in an editorial ops console.

## Architecture Overview

Every inbound event runs through `processLeadEvent()` in [`src/core/workflow.ts`](src/core/workflow.ts):

1. **Normalize & Idempotency ([`canonical-lead.ts`](src/core/schemas/canonical-lead.ts), [`idempotency.ts`](src/core/idempotency.ts))**: Validates Instagram (`dm`, `comment`, `lead_form`) and Website form payloads via Zod, normalizes emails, `+91`-defaulted E.164 phones, and `@handles`, and claims a Prisma `IdempotencyKey` (`<channel>:<externalEventId>` or `<channel>:sha256:<digest>`). Completed replays return `DUPLICATE_IGNORED` without re-running LLMs or sending messages.
2. **Cross-Channel Dedup ([`dedup.ts`](src/core/dedup.ts))**: Matches existing leads in strict priority (`email -> phone -> instagramHandle -> case-insensitive fullName + companyName`), merges non-null fields, appends new channels to `sources[]`, records the inbound `LeadMessage`, and logs a PII-masked `CAPTURE` or `DEDUP` entry in `AuditLog`.
3. **Deterministic Guardrails ([`src/core/guardrails/`](src/core/guardrails))**: Screens messages in TypeScript before any LLM call:
   - **Opt-outs** (English and Hinglish, e.g. `"STOP"`, `"mat bhejo"`, `"message band karo"`) transition immediately to terminal `OPTED_OUT`.
   - **Sensitive escalations** (legal threats, abuse, service complaints, explicit human requests such as `"real person se baat"`) transition immediately to `HANDED_OVER`.
   - **Injection checks** detect prompt-override patterns, strip closing XML tags, and isolate untrusted text inside `<untrusted_lead_message>...</untrusted_lead_message>`.
4. **Booking Reply Fast-Path ([`booking.ts`](src/core/messaging/booking.ts))**: Existing `HOT` leads in `FOLLOW_UP_SENT` replying with a configured `BOOKING_SLOTS` window and Google Meet / Microsoft Teams preference receive `hot-booking-confirmed-v1` and transition to `HANDED_OVER` (`owner: "solutions-engineer"`).
5. **Qualify & Score Agents ([`src/core/llm/`](src/core/llm))**: Uses `@google/genai` with `responseMimeType: "application/json"`, `responseJsonSchema`, and `callStructuredWithRepair()` (zero-temperature Zod repair, exponential backoff on `503`/`429`, and model fallback). Round-0 leads missing `need` or both `budget` and `timeline` receive 1–2 `clarification-v1` questions (`NEW -> QUALIFYING`).
6. **Post-Checks, Routing & Outbound Gate ([`state-machine.ts`](src/core/state-machine.ts), [`rate-limit.ts`](src/core/guardrails/rate-limit.ts), [`dlq.ts`](src/core/dlq.ts))**: Deterministic post-checks block injection-flagged leads without explicit `need` from scoring `HOT` and cap incomplete `NO_REPLY_AFTER_CLARIFICATION` leads. Routing escalates low-confidence (`< 0.65`) or `hot_adjacent_risk` (`< 0.75`) leads to `HANDED_OVER`, while confident leads receive `hot-booking-v1`, `warm-followup-v1`, or `cold-nurture-v1` behind `checkOutboundGate()`. Persistent LLM or SMTP failures enqueue a `DeadLetterJob` (`DLQ_HANDOVER`).

See [`docs/architecture-diagram.md`](docs/architecture-diagram.md) and [`docs/architecture-diagram.svg`](docs/architecture-diagram.svg).

## Tech Stack

| Layer | Choice | Why |
| --- | --- | --- |
| App & UI | Next.js 16 (App Router), React 19, Tailwind CSS 4 | Single deployable TypeScript codebase serving App Router webhooks, ops APIs, and the human-review UI without extra BFF glue. |
| Database & ORM | Supabase PostgreSQL + Prisma 6 | Relational integrity for state transitions, `IdempotencyKey`, `AuditLog`, `DeadLetterJob`, and `HumanFeedback`, with `DATABASE_URL` (PgBouncer) + `DIRECT_URL` (migrations). |
| Validation | Zod 4 | Strict runtime parsing for webhooks, environment configuration ([`src/lib/config.ts`](src/lib/config.ts)), and LLM structured output repair. |
| LLM | `@google/genai` (`gemini-4-hydrogen` / `gemini-3.5-flash-lite`) | Native `responseJsonSchema` support, token/cost telemetry via `usageMetadata`, plus deterministic `LLM_MODE=mock` responder for offline tests and evals. |
| Messaging | Nodemailer | Minimal SMTP integration with `DELIVERY_MODE=simulated \| live` toggle and automatic PII-masked JSON logging. |
| Testing & Eval | Vitest + `tsx` | Unit tests for state transitions, guardrails, dedup, and repair logic, plus repeatable 35-lead variant benchmarking ([`eval/run-eval.ts`](eval/run-eval.ts)). |

No Kubernetes, Terraform, or AWS infrastructure is required.

## Setup & Run Instructions

### 1. Prerequisites

- **Node.js 22+** (built against `node:22-alpine` in [`Dockerfile`](Dockerfile)) and **npm**
- **PostgreSQL 15+** (such as Supabase PostgreSQL, with pooled `DATABASE_URL` and direct `DIRECT_URL` connection strings)
- **Google Gemini API key** (`GEMINI_API_KEY`) for `LLM_MODE=live` and live evaluation runs (not required for `npm test` or `npm run eval:dry`)
- **SMTP credentials** (optional; only required when switching `DELIVERY_MODE` from `simulated` to `live`)

### 2. Install Dependencies

```bash
npm install
```

### 3. Configure Environment Variables

Copy [`.env.example`](.env.example) to `.env` and replace the placeholder values with your local credentials:

```bash
cp .env.example .env
```

All variables are validated at runtime in [`src/lib/config.ts`](src/lib/config.ts). Use placeholder values as shown in `.env.example`:

```dotenv
# Supabase PostgreSQL
DATABASE_URL="postgresql://postgres.[PROJECT-REF]:[YOUR-PASSWORD]@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?pgbouncer=true"
DIRECT_URL="postgresql://postgres.[PROJECT-REF]:[YOUR-PASSWORD]@aws-0-ap-south-1.pooler.supabase.com:5432/postgres"

# Google Gemini API
GEMINI_API_KEY="your-gemini-api-key"
GEMINI_PRIMARY_MODEL="gemini-3.5-flash-lite"
GEMINI_FALLBACK_MODEL="gemini-3.5-flash-lite"
PROMPT_VERSION="v2"
LLM_MODE="live"
LLM_TIMEOUT_MS="15000"

# Delivery & SMTP (Nodemailer)
DELIVERY_MODE="simulated"
SMTP_HOST=""
SMTP_PORT="587"
SMTP_SECURE="false"
SMTP_USER=""
SMTP_PASS=""
SMTP_FROM="Prewise <noreply@prewise.example>"

# Booking & Automation Guardrails
BOOKING_MEET_LINK="https://meet.google.com/xxx-yyyy-zzz"
BOOKING_TEAMS_LINK="https://teams.microsoft.com/l/meetup-join/prewise-demo"
BOOKING_SLOTS="Tue 10:00 AM,Wed 2:00 PM,Thu 4:00 PM"
CONFIDENCE_HANDOVER_THRESHOLD="0.65"
MAX_AUTO_MESSAGES_PER_LEAD="2"
```

> **Note:** When `GEMINI_PRIMARY_MODEL` or `GEMINI_FALLBACK_MODEL` are left unset in the environment, [`src/lib/config.ts`](src/lib/config.ts) and [`src/core/llm/repair.ts`](src/core/llm/repair.ts) default them to `gemini-4-hydrogen` and `gemini-3.5-flash-lite`, respectively. Setting `LLM_MODE="mock"` runs the deterministic mock responder without calling the Gemini API.

### 4. Generate Prisma Client & Push Schema

```bash
npm run db:generate
npm run db:push
```

This generates the Prisma Client and pushes [`prisma/schema.prisma`](prisma/schema.prisma) (`Lead`, `LeadMessage`, `IdempotencyKey`, `AuditLog`, `DeadLetterJob`, and `HumanFeedback`) to your PostgreSQL database.

### 5. Seed Demo Data

```bash
npm run db:seed
```

[`prisma/seed.ts`](prisma/seed.ts) inserts 4 synthetic leads (`Hot`, `Warm`, `Cold`, and `Legal Threat`) directly through `processLeadEvent()` with `deliveryMode: "simulated"`. It uses `live` LLM calls if `GEMINI_API_KEY` is configured and `LLM_MODE !== "mock"`, or falls back to `mock` mode otherwise.

### 6. Start the Development Server

```bash
npm run dev
```

Open `http://localhost:3000` to access the editorial ops dashboard, Webhook Simulator, Lead Inspector, Handover queue, and DLQ panel. Check `GET /api/health` to verify database connectivity and active runtime flags (`llmMode`, `deliveryMode`, `promptVersion`, `geminiConfigured`).

### 7. Run Unit Tests

```bash
npm test
```

Runs the Vitest suite (`vitest run`) across [`tests/`](tests) (`dedup-idempotency.test.ts`, `guardrails.test.ts`, `state-machine.test.ts`, `workflow-repair.test.ts`). All unit tests run offline using the deterministic mock responder and in-memory Prisma client without requiring live database or Gemini credentials.

### 8. Run the Evaluation Harness

- **Offline dry run (`mock` mode):**

  ```bash
  npm run eval:dry
  ```

  Executes [`eval/run-eval.ts`](eval/run-eval.ts) with `--mock` across the 35-lead synthetic benchmark in [`eval/dataset/leads-v1.json`](eval/dataset/leads-v1.json) and `deliveryMode: "simulated"`. If `DATABASE_URL` is unreachable or unset, `--mock` automatically falls back to the in-memory Prisma implementation ([`eval/memory-prisma.ts`](eval/memory-prisma.ts)). Outputs are written to `eval/results/latest.json` and `eval/results/latest.md`.

- **Live evaluation (`live` Gemini + PostgreSQL):**

  ```bash
  npm run eval
  ```

  Requires both `DATABASE_URL` and `GEMINI_API_KEY`. Benchmarks prompt variants (`v1` vs `v2`, plus a `fast-tier` variant when `GEMINI_FALLBACK_MODEL` differs from `GEMINI_PRIMARY_MODEL`) using `RunTagMapper` identity namespacing and automatic pre/post cleanup of temporary eval rows (`cleanupStaleEvalRows()` / `cleanupVariantRows()`).

### Additional Scripts

| Command | Description |
| --- | --- |
| `npm run build` | Production Next.js build |
| `npm run start` | Start production server |
| `npm run lint` | Run ESLint (`eslint .`) |
| `npm run typecheck` | Run strict TypeScript check (`tsc --noEmit`) |

## Assumptions

- **Static config-based consultation slots**: Available discovery call slots (`BOOKING_SLOTS`, defaulting to `Tue 10:00 AM,Wed 2:00 PM,Thu 4:00 PM`) and meeting URLs (`BOOKING_MEET_LINK`, `BOOKING_TEAMS_LINK`) are read from environment configuration ([`src/core/messaging/booking.ts`](src/core/messaging/booking.ts), [`src/core/llm/prompts/templates.ts`](src/core/llm/prompts/templates.ts)). No live Google Calendar or Microsoft Graph API integration is performed, so the system cannot check real-time calendar conflicts or send native `.ics` holds.
- **Simulated vs. SMTP email transport (`DELIVERY_MODE`)**: `DELIVERY_MODE` defaults to `"simulated"`, which logs PII-masked payloads (`sim_<uuid>`) and stores outbound `LeadMessage` rows (`DeliveryMode.SIMULATED`, `DeliveryStatus.SIMULATED`) without sending real email. Setting `DELIVERY_MODE="live"` switches outbound email delivery to Nodemailer SMTP (`SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`). When a lead lacks an `email` address (e.g., Instagram-only leads), outbound messages are recorded in simulated channel-log mode (`sim_dm_<uuid>`); direct Instagram Graph API DM dispatch hooks are not wired.
- **`0.65` confidence handover threshold**: `CONFIDENCE_HANDOVER_THRESHOLD` defaults to `0.65` ([`src/lib/config.ts`](src/lib/config.ts)). Any scored lead with `confidence < 0.65` is suppressed from automated follow-up and routed to `HANDED_OVER` (`needsHumanReview: true`). In addition, leads flagged with `hot_adjacent_risk === true` (e.g., urgent inquiries lacking a verified `INR 1.5L / $2,000+` commercial budget floor) are escalated to `HANDED_OVER` whenever `confidence < 0.75`.
- **Maximum 2 automated messages per lead**: `MAX_AUTO_MESSAGES_PER_LEAD` defaults to `2` and is enforced deterministically in `checkOutboundGate()` ([`src/core/guardrails/rate-limit.ts`](src/core/guardrails/rate-limit.ts)) alongside checks for `OPTED_OUT` and `CLOSED` statuses. Once `automatedMessagesCount >= 2`, further automated sends return `OUTBOUND_BLOCKED`.
- **Exact-match identity rules for deduplication**: Cross-channel resolution in [`src/core/dedup.ts`](src/core/dedup.ts) uses deterministic exact matching in priority order (`email` case-insensitive -> normalized E.164 `phone` -> normalized `instagramHandle` case-insensitive -> case-insensitive `fullName + companyName`). Bare 10-digit phone numbers (and `0`-prefixed 11-digit numbers) default to `+91` E.164 in [`src/core/schemas/canonical-lead.ts`](src/core/schemas/canonical-lead.ts). Fuzzy or phonetic matching is not performed; if the same contact submits a different phone number, omits email/handle, and alters their name or company spelling, a separate lead record is created until reviewed manually.
- **Synthetic test data & explicit timeout trigger**: All seed records ([`prisma/seed.ts`](prisma/seed.ts)), UI simulator presets ([`src/components/WebhookSimulator.tsx`](src/components/WebhookSimulator.tsx)), and 35 evaluation benchmark cases ([`eval/dataset/leads-v1.json`](eval/dataset/leads-v1.json)) use synthetic identities and `.example` domains—zero real customer PII is included in the repository. Clarification no-reply timeouts are triggered on demand via [`POST /api/leads/[id]/timeout`](src/app/api/leads/[id]/timeout/route.ts) rather than a background cron scheduler.

## Design Decisions

- **Deterministic TypeScript state machine vs. LLM extraction/scoring boundary**: All database mutations, `ALLOWED_TRANSITIONS` validation (`assertValidTransition()` in [`src/core/state-machine.ts`](src/core/state-machine.ts)), deduplication, rate limits, routing gates, and outbound copy rendering ([`src/core/llm/prompts/templates.ts`](src/core/llm/prompts/templates.ts)) execute strictly in TypeScript. Gemini is isolated to two read-only structured JSON stages—`Qualify` (verbatim quote extraction, safety flags, and up to 2 clarifying questions) and `Score` (100-point rubric breakdown, tier, and confidence)—followed by `applyDeterministicScorePostChecks()`. Separating extraction from scoring keeps prompts focused, prevents hallucinated pricing or booking links, and gives `AuditLog` per-step token and cost attribution while guaranteeing that `OPTED_OUT` remains an unbreakable terminal state.
- **Cross-channel deduplication priority + SHA-256 webhook idempotency**: Webhook replays and multi-channel repeats are handled as two distinct layers. First, `buildIdempotencyKey()` and `claimIdempotencyKey()` ([`src/core/idempotency.ts`](src/core/idempotency.ts)) claim `<channel>:<externalEventId>`—or fall back to `<channel>:sha256:<digest>` over normalized `channel|senderIdentity|message` when no external event ID is supplied—using PostgreSQL unique-key locking (`PROCESSING` -> `COMPLETED` / `FAILED`) so duplicate webhooks return the cached `responseSnapshot` (`DUPLICATE_IGNORED`) without duplicate LLM calls or outbound emails. Second, `findOrCreateCanonicalLead()` ([`src/core/dedup.ts`](src/core/dedup.ts)) merges distinct events from the same person across channels in strict signal-strength order (`email -> phone -> instagramHandle -> fullName + companyName`), preserving existing non-null fields and appending new channels to `sources[]`.
- **Zero-temperature Gemini structured outputs with Zod retry-and-repair and fallback**: [`src/core/llm/client.ts`](src/core/llm/client.ts) enforces `responseMimeType: "application/json"`, `responseJsonSchema`, and `AbortController` timeouts (`LLM_TIMEOUT_MS`). [`src/core/llm/repair.ts`](src/core/llm/repair.ts) wraps calls in `callStructuredWithRepair()`: transient `503`/`429` responses back off (`1500ms`, `3000ms`, `6000ms`); invalid JSON or Zod schema mismatches trigger a `temperature: 0` repair call containing the exact Zod validation paths and schema; and daily quota errors (`PerDay` / `retryDelay > 60s`) skip same-model backoff and fail over immediately to `GEMINI_FALLBACK_MODEL`. This balances strict runtime type safety with resilience during transient API degradation.
- **Untrusted XML delimiters + deterministic sensitive-case bypass**: Before calling any LLM, `screenMessageDeterministically()` ([`src/core/guardrails/sensitive.ts`](src/core/guardrails/sensitive.ts)) intercepts English and Hinglish opt-outs, legal threats, abuse, service complaints, and explicit human-agent requests, routing immediately to `OPTED_OUT` or `HANDED_OVER` so high-risk or unwilling contacts never receive automated sales messages. For remaining messages, `detectPromptInjection()` and `wrapUntrustedLeadText()` ([`src/core/guardrails/injection.ts`](src/core/guardrails/injection.ts)) scan for override/spoofing patterns, strip closing XML tags and `<untrusted_lead_message>` tags, wrap the conversation thread inside `<untrusted_lead_message>...</untrusted_lead_message>`, and enforce `applyDeterministicScorePostChecks()` so injection-flagged leads without an explicit `need` can never score `HOT`.
- **Dead-Letter Queue (DLQ) replay**: If `Qualify`, `Score`, or live SMTP delivery still fails after retries and model fallback, `handleFailureToDlq()` and `enqueueDeadLetter()` ([`src/core/dlq.ts`](src/core/dlq.ts)) atomically persist a `PENDING` `DeadLetterJob` and a PII-masked `DEAD_LETTER` `AuditLog` record, mark the lead `HANDED_OVER` (`needsHumanReview: true`), and mark the `IdempotencyKey` as `FAILED` so no buyer is dropped silently. Operators can trigger replay from the UI DLQ tab via [`POST /api/dlq/[id]/retry`](src/app/api/dlq/[id]/retry/route.ts), which validates the stored payload, executes `processLeadEvent(..., { skipIdempotency: true })` (or `scoreAndRouteExistingLeadAfterTimeout()` for timeout jobs), increments `retryCount`, and transitions the job to `RESOLVED` on success.

## Documentation

- [Architecture Diagram (Mermaid)](docs/architecture-diagram.md) & [SVG Export](docs/architecture-diagram.svg)
- [Prompt Pack & Constrained Templates](docs/prompt-pack.md)
- [Scoring Rubric](docs/scoring-rubric.md)
- [Evaluation Report](docs/eval-report.md)
- [Mini-PRD](docs/mini-prd.md)
- [Engineering Reflection](docs/reflection.md)
- [Demo Recording Script](docs/demo-script.md)

## AI Coding Assistant Disclosure

An AI coding assistant was used during development to accelerate boilerplate scaffolding, Prisma/Zod schema generation, unit tests, and dashboard UI components. All system architecture, state-machine boundaries, scoring rubric calibration, guardrail policies, and live evaluation debugging and verification were directed and reviewed by the author.
