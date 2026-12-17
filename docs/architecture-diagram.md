# Architecture Diagram

## End-to-End Lead Pipeline

```mermaid
flowchart TD
    IG["Instagram Webhook<br/>DM / Comment / Lead Form"] --> NORM["Canonical Normalizer<br/>Email, +91 E.164, Handle"]
    WEB["Website Form Webhook"] --> NORM
    REPLY["Reply / Timeout Controls<br/>API or Inspector UI"] --> NORM

    NORM --> IDEM{"IdempotencyKey<br/>Already COMPLETED?"}
    IDEM -- "Yes" --> DUP_RET["Return Cached Snapshot<br/>DUPLICATE_IGNORED"]
    IDEM -- "No (Claimed)" --> DEDUP["Cross-Channel Dedup<br/>email -> phone -> handle -> name+company"]

    DEDUP --> STORE_IN["Store Inbound LeadMessage<br/>+ Masked CAPTURE / DEDUP AuditLog"]
    STORE_IN --> GUARD{"Deterministic Guardrails<br/>Opt-out or Sensitive?"}

    GUARD -- "Opt-out (EN / Hinglish)" --> OPT_OUT["Transition -> OPTED_OUT<br/>Block All Future Outbound"]
    GUARD -- "Legal / Abuse / Complaint / Human" --> SENS_HO["Transition -> HANDED_OVER<br/>needsHumanReview = true"]
    GUARD -- "Clean" --> BOOK_CHECK{"HOT in FOLLOW_UP_SENT<br/>with Meet/Teams Slot?"}

    BOOK_CHECK -- "Yes" --> BOOK_CONF["Send hot-booking-confirmed-v1<br/>Transition -> HANDED_OVER<br/>owner = solutions-engineer"]
    BOOK_CHECK -- "No" --> QUALIFY["Qualify Agent (Gemini JSON + Repair)<br/>Full Thread in untrusted_lead_message"]

    QUALIFY -- "LLM Fail after Retry & Fallback" --> DLQ["Enqueue DeadLetterJob<br/>+ Masked DEAD_LETTER AuditLog<br/>Route: DLQ_HANDOVER"]
    QUALIFY -- "LLM Safety Flag" --> GUARD_LLM["Opt-Out or Sensitive Handover"]
    QUALIFY -- "Missing Need or Budget+Timeline<br/>(Round 0 & Not Timeout)" --> CLARIFY["Gate Check -> clarification-v1<br/>Transition NEW -> QUALIFYING"]
    QUALIFY -- "Ready to Score" --> SCORE["Score Agent (Gemini JSON + Repair)<br/>+ Deterministic Post-Checks"]

    SCORE -- "LLM Fail after Retry & Fallback" --> DLQ
    SCORE --> SCORED["Transition -> SCORED<br/>Save Score, Confidence, Signals"]

    SCORED --> CONF_GATE{"Confidence < 0.65 OR<br/>hot_adjacent_risk & < 0.75?"}
    CONF_GATE -- "Yes" --> RISK_HO["Transition -> HANDED_OVER<br/>needsHumanReview = true"]
    CONF_GATE -- "No" --> GATE{"checkOutboundGate()<br/>Not Opted-Out & Count < 2?"}

    GATE -- "Blocked" --> BLOCKED["Log OUTBOUND_BLOCKED"]
    GATE -- "Allowed" --> TPL["Render Constrained Template<br/>hot-booking / warm-followup / cold-nurture"]
    TPL --> MAILER["Mailer (Simulated or Live SMTP)"]
    MAILER -- "SMTP Failed" --> DLQ
    MAILER -- "Delivered / Simulated" --> FOLLOW_UP["Save Outbound LeadMessage<br/>Transition -> FOLLOW_UP_SENT"]

    DLQ --> REPLAY["POST /api/dlq/:id/retry"]
    REPLAY --> NORM

    OPT_OUT --> DB[("Supabase PostgreSQL<br/>Lead · LeadMessage · IdempotencyKey<br/>AuditLog · DeadLetterJob · HumanFeedback")]
    SENS_HO --> DB
    BOOK_CONF --> DB
    CLARIFY --> DB
    RISK_HO --> DB
    FOLLOW_UP --> DB
    DLQ --> DB

    DB --> UI["Human Review Studio UI<br/>Pipeline · Handover · DLQ · Inspector · Simulator"]
```

## Key Architectural Invariants

- **Deterministic control flow**: All state transitions (`assertValidTransition` in `src/core/state-machine.ts`), deduplication, idempotency, PII masking, rate limits, and routing decisions execute in TypeScript—never inside LLM calls.
- **Data isolation**: Inbound text is wrapped in `<untrusted_lead_message>...</untrusted_lead_message>` after stripping closing XML tags (`src/core/guardrails/injection.ts`).
- **Observability**: Every pipeline decision and LLM call logs to `AuditLog` with PII-masked payloads, model name, prompt version, latency, token counts, and `estimatedCostUsd`.

See the vector export in [`docs/architecture-diagram.svg`](architecture-diagram.svg).
