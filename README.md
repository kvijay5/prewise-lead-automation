# Prewise Lead Automation

An agentic lead-qualification, scoring, and human-handover system for a custom software and AI services agency. Inbound leads from Instagram (DMs, comments, lead forms) and Website forms are normalized, deduplicated across channels, screened by deterministic compliance guardrails, qualified and scored with structured Gemini JSON outputs, and routed to constrained follow-up templates or human review—with every step persisted in Supabase PostgreSQL and visible in an editorial ops console.

## Architecture Overview

Every inbound event runs through `processLeadEvent()` in [`src/core/workflow.ts`](src/core/workflow.ts):

1. **Normalize & Idempotency (`src/core/schemas/canonical-lead.ts`, `src/core/idempotency.ts`)**: Validates Instagram (`dm`, `comment`, `lead_form`) and Website form payloads via Zod, normalizes emails, `+91`-defaulted E.164 phones, and `@handles`, and claims a Prisma `IdempotencyKey` (`channel:externalEventId` or SHA-256 hash). Replays of completed events return `DUPLICATE_IGNORED` without re-running LLMs or sending messages.
2. **Cross-Channel Dedup (`src/core/dedup.ts`)**: Matches existing leads in strict priority (`email -> phone -> instagramHandle -> case-insensitive fullName + companyName`), merges non-null fields, appends new channels to `sources[]`, stores the inbound `LeadMessage`, and logs a PII-masked `CAPTURE` or `DEDUP` entry to `AuditLog`.
3. **Deterministic Guardrails (`src/core/guardrails/`)**: Screens messages in pure TypeScript before any LLM call:
   - **Opt-outs** (English and Hinglish, e.g. `"STOP"`, `"mat bhejo"`, `"message band karo"`) transition immediately to `OPTED_OUT`.
   - **Sensitive escalations** (legal threats, abuse, service complaints, explicit human requests like `"real person se baat"`) transition immediately to `HANDED_OVER`.
   - **Injection checks** detect prompt overrides and strip closing XML tags, wrapping untrusted text inside `<untrusted_lead_message>...</untrusted_lead_message>`.
4. **Booking Reply Fast-Path (`src/core/messaging/booking.ts`)**: Existing `HOT` leads in `FOLLOW_UP_SENT` replying with a configured `BOOKING_SLOTS` time and Google Meet / Microsoft Teams preference receive `hot-booking-confirmed-v1` and transition to `HANDED_OVER` (`owner: "solutions-engineer"`).
5. **Qualify & Score Agents (`src/core/llm/`)**: Uses `@google/genai` with `responseMimeType: "application/json"`, `responseJsonSchema`, and `callStructuredWithRepair()` (zero-temperature Zod repair + exponential backoff on 503/429 + immediate fallback on daily quota errors). Round-0 leads missing `need` or both `budget` and `timeline` receive 1–2 `clarification-v1` questions (`NEW -> QUALIFYING`).
6. **Post-Checks, Routing & Outbound Gate (`src/core/state-machine.ts`, `src/core/guardrails/rate-limit.ts`, `src/core/dlq.ts`)**: Deterministic post-checks block injection-flagged leads without explicit need from becoming `HOT` and cap incomplete `NO_REPLY_AFTER_CLARIFICATION` leads. Routing sends low-confidence (`< 0.65`) or `hot_adjacent_risk` (`< 0.75`) leads to `HANDED_OVER`, while confident leads receive `hot-booking-v1`, `warm-followup-v1`, or `cold-nurture-v1` behind `checkOutboundGate()`. Persistent LLM or SMTP failures enqueue a `DeadLetterJob` (`DLQ_HANDOVER`).

See [`docs/architecture-diagram.md`](docs/architecture-diagram.md) and [`docs/architecture-diagram.svg`](docs/architecture-diagram.svg).

## Tech Stack Justification

| Layer | Choice | Why |
| --- | --- | --- |
| App & UI | Next.js 16 (App Router), React 19, Tailwind CSS 4 | Single deployable TypeScript codebase serving App Router webhooks, ops APIs, and the human-review UI without extra BFF glue. |
| Database & ORM | Supabase PostgreSQL + Prisma 6 | Relational integrity for state transitions, `IdempotencyKey`, `AuditLog`, `DeadLetterJob`, and `HumanFeedback`, with `DATABASE_URL` (PgBouncer) + `DIRECT_URL` (migrations). |
| Validation | Zod 4 | Strict runtime parsing for webhooks, env vars (`src/lib/config.ts`), and LLM structured output repair. |
| LLM | `@google/genai` (`gemini-4-hydrogen` / `gemini-3.5-flash-lite`) | Native `responseJsonSchema` support, token/cost telemetry via `usageMetadata`, plus deterministic `LLM_MODE=mock` responder for offline tests and CI. |
| Messaging | Nodemailer | Minimal SMTP integration with `DELIVERY_MODE=simulated \| live` toggle and automatic PII-masked JSON logging. |
| Testing & Eval | Vitest + `tsx` | Fast unit tests for state transitions, guardrails, dedup, and repair logic, plus repeatable 35-lead variant benchmarking (`eval/run-eval.ts`). |

No Kubernetes, Terraform, or AWS infrastructure is used.

## Setup

### 1. Install Dependencies & Generate Prisma Client

```bash
npm install
npx prisma generate
```

### 2. Configure Environment

Copy `.env.example` to `.env` and populate your Supabase PostgreSQL and Gemini API credentials:

```bash
cp .env.example .env
```

Key environment variables (validated in [`src/lib/config.ts`](src/lib/config.ts)):
- `DATABASE_URL`, `DIRECT_URL`: Supabase pooled and direct PostgreSQL connection strings.
- `GEMINI_API_KEY`, `GEMINI_PRIMARY_MODEL`, `GEMINI_FALLBACK_MODEL`, `PROMPT_VERSION`, `LLM_MODE`, `LLM_TIMEOUT_MS`.
- `DELIVERY_MODE` (`simulated` by default; `live` requires `SMTP_*` variables).
- `BOOKING_MEET_LINK`, `BOOKING_TEAMS_LINK`, `BOOKING_SLOTS`.
- `CONFIDENCE_HANDOVER_THRESHOLD` (`0.65`), `MAX_AUTO_MESSAGES_PER_LEAD` (`2`).

### 3. Push Schema & Seed Demo Data

```bash
npm run db:push
npm run db:seed
```

`prisma/seed.ts` seeds 4 synthetic leads (Hot, Warm, Cold, and Legal Threat) directly through `processLeadEvent()`.

## Commands

| Command | Description |
| --- | --- |
| `npm run dev` | Start Next.js 16 development server |
| `npm run build` | Production Next.js build |
| `npm run start` | Start production server |
| `npm run lint` | Run ESLint (`eslint .`) |
| `npm run typecheck` | Run strict TypeScript check (`tsc --noEmit`) |
| `npm test` | Run Vitest unit suite (`tests/*.test.ts`) |
| `npm run db:generate` | Generate Prisma Client |
| `npm run db:push` | Push `prisma/schema.prisma` to PostgreSQL |
| `npm run db:seed` | Seed 4 demo leads via `prisma/seed.ts` |
| `npm run eval:dry` | Run 35-lead evaluation harness in `mock` mode (`eval/results/latest.{json,md}`) |
| `npm run eval` | Run 35-lead evaluation harness against live Gemini & Supabase |

## Explicit Assumptions & Guardrails

| Setting / Rule | Value / Behavior | Rationale |
| --- | --- | --- |
| `CONFIDENCE_HANDOVER_THRESHOLD` | `0.65` (plus `hot_adjacent_risk && confidence < 0.75`) | Avoids misrouting ambiguous or risky leads without human verification. |
| `MAX_AUTO_MESSAGES_PER_LEAD` | `2` automated outbound messages | Prevents spam loops; enforced deterministically in `checkOutboundGate()` before every send. |
| Booking Slots & Links | Static env config (`BOOKING_SLOTS`, `BOOKING_MEET_LINK`, `BOOKING_TEAMS_LINK`) | Eliminates calendar-hallucination risk; no live calendar OAuth required for v1. |
| Delivery Mode | `DELIVERY_MODE="simulated"` default (`live` via Nodemailer SMTP) | Safe by default in dev/eval; logs PII-masked payloads and records `LeadMessage` rows identically. |
| Phone Normalization | 10-digit numbers default to `+91` E.164 | Prewise's primary inbound DM market uses Indian 10-digit mobile numbers; `+` prefixes are preserved. |
| Clarification Timeout | Manual/API trigger (`POST /api/leads/[id]/timeout`) | Keeps the deployment single-process without background cron infrastructure; scores conservatively on no-reply. |

## Documentation

- [Architecture Diagram (Mermaid)](docs/architecture-diagram.md) & [SVG Export](docs/architecture-diagram.svg)
- [Prompt Pack & Constrained Templates](docs/prompt-pack.md)
- [Scoring Rubric](docs/scoring-rubric.md)
- [Evaluation Report](docs/eval-report.md)
- [Mini-PRD](docs/mini-prd.md)
- [Engineering Reflection](docs/reflection.md)
- [Demo Recording Script](docs/demo-script.md)

## AI Coding Assistant Disclosure

An AI coding assistant was used during development to help scaffold the Next.js/Prisma project structure, draft deterministic normalizers/guardrail regexes, implement the workflow orchestration, build the evaluation harness and unit tests, and draft documentation. All architecture boundaries, schema invariants, state transitions, PII-masking rules, and evaluation metrics were verified by running TypeScript strict checks (`npm run typecheck`), ESLint (`npm run lint`), Vitest (`npm test`), Next.js production builds (`npm run build`), and Supabase-backed evaluation runs (`npm run eval:dry` and `npm run eval`).
