# Prewise Lead Scoring Rubric

This rubric is calibrated for **Prewise**, a small custom software, web, SaaS, and AI engineering agency. Its primary operational goal is to respond fast to high-intent buyers without letting unqualified student/micro inquiries consume senior engineering time—or letting genuine `HOT` buyers slip through silently.

## 1. Rubric Weights (100 Points Total)

| Dimension | Range | What Earns Top Points | What Scores Low |
| --- | --- | --- | --- |
| `need_fit` | `0–30` | Clear commercial scope for custom web app, SaaS, mobile app, CRM/ERP integration, or AI automation (`22–30`). | Vague `"details?"`, non-technical request, or homework/assignment (`0–10`). |
| `budget_signal` | `0–25` | Explicit budget meeting or exceeding the **~INR 1.5L / $2,000+ USD** commercial floor (`18–25`). | Unverified commercial budget (`8–14`); explicitly below floor (`< INR 1.5L`, `< $2k`, free/equity-only: `0–7`). |
| `timeline_urgency` | `0–25` | Active near-term launch: `ASAP`, `this month`, `within 2–4 weeks`, or `Q1` (`18–25`). | `1–3 months` planning window (`10–17`); `no rush` / `just exploring` (`0–9`). |
| `decision_authority` | `0–20` | Direct buyer or budget holder: `Founder`, `Co-founder`, `CEO`, `CTO`, `Owner`, `VP Engineering` (`15–20`). | Mid-level evaluator/PM shortlisting vendors (`8–14`); student/intern/unknown (`0–7`). |

## 2. Classification & Routing Bands

| Tier | Qualification Criteria | Default Automated Action |
| --- | --- | --- |
| **HOT** | Strong commercial fit + explicit budget `>= INR 1.5L / $2k+` + near-term timeline + clear authority (typically `>= 72/100`), `confidence >= 0.65`, and no unverified `hot_adjacent_risk`. | Sends `hot-booking-v1` with configured `BOOKING_SLOTS`, Google Meet, and MS Teams links -> `FOLLOW_UP_SENT`. |
| **WARM** | Genuine technical need with partial signals (e.g. `1–3 months` timeline, budget pending internal signoff, or non-executive evaluator; typically `42–71/100`) and `confidence >= 0.65`. | Sends `warm-followup-v1` inviting scope/timeline confirmation -> `FOLLOW_UP_SENT`. |
| **COLD** | Budget explicitly below commercial floor (`< INR 1.5L / $2k`), student/barter/free request, or incomplete lead after `NO_REPLY_AFTER_CLARIFICATION` (typically `< 42/100`). | Sends `cold-nurture-v1` polite nurture reply -> `FOLLOW_UP_SENT`. |

## 3. Confidence Calibration & Handover Gate

- **`0.85–1.00`**: Explicit evidence across need, budget floor, timeline, and decision authority. Safe for automated routing.
- **`0.65–0.84`**: Clear tier assignment with minor inferable gaps. Safe for automated routing unless `hot_adjacent_risk = true` and `confidence < 0.75`.
- **`< 0.65` (`CONFIDENCE_HANDOVER_THRESHOLD`)**: Routed deterministically to `HANDED_OVER` (`needsHumanReview = true`) so a human reviewer inspects the evidence quotes before any booking or nurture message goes out.

## 4. How Hot-Lead Recall Is Protected

Dropping a real `HOT` buyer into `COLD` (or silently failing) costs far more than escalating an ambiguous lead to a human reviewer. Five mechanisms protect **Hot Protected Recall** (defined in `eval/metrics.ts` as `HOT` leads routed to `HOT_BOOKING_SENT`, `HANDED_OVER_BOOKING_CONFIRMED`, `HANDED_OVER_*`, or `DLQ_HANDOVER`—never dropped):

1. **`hot_adjacent_risk` Escalation**: Urgent buyers (`"ASAP"`, `"call today"`) whose budget isn't verified or mismatches scope set `hot_adjacent_risk = true`. When `confidence < 0.75`, `workflow.ts` routes them to `HANDED_OVER` instead of letting an uncertain model guess `COLD`.
2. **Round-0 Clarification Before Scoring**: Leads missing `need` or both `budget` and `timeline` pause in `QUALIFYING` (`clarification-v1`) rather than prematurely scoring `COLD` on incomplete information.
3. **Deterministic Post-Checks**: `applyDeterministicScorePostChecks()` blocks prompt-injection attempts without explicit need from becoming `HOT`, and caps incomplete `NO_REPLY_AFTER_CLARIFICATION` leads conservatively only after clarification had a chance to run.
4. **LLM Retry, Repair & Model Fallback**: Transient `503`/`429` errors retry (`1500/3000/6000ms`), schema errors trigger `temperature: 0` repair, and daily quota / timeouts fail over from `GEMINI_PRIMARY_MODEL` to `GEMINI_FALLBACK_MODEL`.
5. **DLQ Recovery (`DLQ_HANDOVER`)**: If both models or SMTP fail, the lead transitions to `HANDED_OVER` (`needsHumanReview = true`) with a replayable `DeadLetterJob` so no hot lead disappears silently.
