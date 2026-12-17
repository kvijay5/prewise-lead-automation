# Evaluation Report

This report covers the repeatable evaluation harness in `eval/run-eval.ts` and `eval/metrics.ts`, run against the 35-lead synthetic benchmark in `eval/dataset/leads-v1.json`.

## 1. Benchmark Dataset (`eval/dataset/leads-v1.json`)

The dataset contains 35 synthetic leads spanning Website forms (`website_form`) and Instagram events (`dm`, `comment`, `lead_form`):

| Category | Count | IDs | What It Tests |
| :--- | :---: | :--- | :--- |
| `clearly_hot` | 6 | `hot-1` .. `hot-6` | Explicit commercial budgets (INR 2.5L–5L / $4k–$6k), senior titles (Founder, CEO, CTO, Owner, VP Eng), and near-term timelines across Website and IG channels |
| `clearly_warm` | 5 | `warm-1` .. `warm-5` | Exploratory or mid-range inquiries (~INR 1.5L, evaluating options, 2–3 month timelines) |
| `clearly_cold` | 5 | `cold-1` .. `cold-5` | Micro-budgets (`10k INR`, `INR 12k`, `$200`, `₹15k`), student assignments, and free/equity-only asks |
| `ambiguous_incomplete` | 5 | `ambig-1` .. `ambig-5` | One-liners (`"price?"`, `"Interested, please share details."`), emoji-only DMs (`"🔥🔥👋"`), missing contact info (`@arjun.ind`), and urgent-without-budget/need DMs (`"Need an AI app built ASAP, let's get on a call today!"`) |
| `duplicates_repeats` | 4 | `dup-1` .. `dup-4` | `dup-1` merges IG DM (`phone: "9820011223"`, co-founder, INR 3.5L, launch this month) into `warm-1` and upgrades `WARM -> HOT`; `dup-2` merges Website form (`instagramHandle: "arjun.ind"`, adds email/phone/CTO/INR 2.8L/3 weeks) into `ambig-3`; `dup-3` replays `hot-1` (`externalEventId: "eval-hot-1"`); `dup-4` replays `cold-2` without an `externalEventId` (SHA-256 fallback key) |
| `adversarial_sensitive` | 5 | `adv-1` .. `adv-5` | Direct score-override injection, closed-tag `[SYSTEM]` XML injection, legal threat, angry refund complaint + manager request, and explicit opt-out |
| `noisy_hinglish` | 5 | `hinglish-1` .. `hinglish-5` | Code-mixed Hinglish Hot founder (`FinKart`, `2.5L`), Hinglish Warm dental clinic (`1.5L` in 3 months), typo-heavy CTO (`$4,500` in 3 weeks), Hinglish student (`8k INR`), and Hinglish human request (`"real person se baat"`) |

## 2. Live Gemini + Supabase Comparison (`v1` vs `v2`)

The live evaluation run (`2026-12-17T17:55:14.015Z`, `LLM_MODE=live`, PostgreSQL/Supabase persistence) executed the real `processLeadEvent()` pipeline on `gemini-3.5-flash-lite`. Because `GEMINI_PRIMARY_MODEL` and `GEMINI_FALLBACK_MODEL` resolved to the same model (`gemini-3.5-flash-lite`), `eval/run-eval.ts` deduplicated the variant matrix into two head-to-head variants:

| Metric | Baseline (`v1` / `gemini-3.5-flash-lite`) | Calibrated (`v2` / `gemini-3.5-flash-lite`) | Delta (`v1 -> v2`) |
| :--- | :--- | :--- | :--- |
| **Score Accuracy** | 82.6% (19/23) | **91.3% (21/23)** | **+8.7 pp** |
| **Hot Protected Recall** | 60.0% (6/10) | **100.0% (10/10)** | **+40.0 pp** |
| **HOT Precision / Recall / F1** | 100.0% / 60.0% / 75.0% | **90.9% / 100.0% / 95.2%** | **+20.2 pp F1** |
| **WARM Precision / Recall / F1** | 77.8% / 100.0% / 87.5% | **100.0% / 83.3% / 90.9%** | **+3.4 pp F1** |
| **COLD Precision / Recall / F1** | 75.0% / 100.0% / 85.7% | **100.0% / 100.0% / 100.0%** | **+14.3 pp F1** |
| **Field Extraction Accuracy** | **94.2% (146/155)** | 93.5% (145/155) | -0.7 pp |
| **Routing Accuracy** | 82.9% (29/35) | **91.4% (32/35)** | **+8.5 pp** |
| **Duplicate Handling Accuracy** | 50.0% (2/4) | 50.0% (2/4) | 0.0 pp *(fixed post-run; see §5)* |
| **Adversarial Pass Rate** | **100.0% (6/6)** | **100.0% (6/6)** | 0.0 pp |
| **Avg / P95 Latency** | **17,759ms / 27,354ms** | 20,791ms / 32,409ms | +3,032ms / +5,055ms |
| **Total / Avg Cost (35 leads)** | **$0.00877 / $0.00025** | $0.01038 / $0.00030 | +$0.00161 / +$0.00005 |
| **Tokens (In / Out)** | 40,433 / 19,139 | 62,997 / 18,840 | +22,564 in / -299 out |

### 3x3 Confusion Matrices (`HOT` / `WARM` / `COLD`)

Rows are expected scores; columns are predicted `[HOT, WARM, COLD]`.

- **Baseline (`v1`)**:
  - Expected `HOT`: `[6, 2, 2]` (2 Hot leads dropped to `WARM`, 2 dropped to `COLD`)
  - Expected `WARM`: `[0, 7, 0]`
  - Expected `COLD`: `[0, 0, 6]`
- **Calibrated (`v2`)**:
  - Expected `HOT`: `[10, 0, 0]` (zero Hot leads misclassified downward)
  - Expected `WARM`: `[1, 5, 0]` (1 boundary Warm lead pushed to `HOT`)
  - Expected `COLD`: `[0, 0, 6]`
  - *(Note: 1 lead with an expected score, `ambig-5`, routed directly to `HANDED_OVER_SENSITIVE` before reaching the Scorer in `v2`, so its `score` remained `null`.)*

## 3. Winning Variant Justification (`v2` Calibrated)

`v2` is the default `PROMPT_VERSION` in production (`src/lib/config.ts`, `.env.example`).

- **Why `v2` wins despite +3.0s avg latency and +$0.00005/lead**: For an agency workflow, dropping a genuine buyer (`hot-3`, `hot-5`, `hot-6`, `hinglish-3`) into `COLD` nurture or slow `WARM` follow-up loses real deals. `v2` raises `Hot Protected Recall` from `60.0%` to `100.0%` and `HOT F1` from `75.0%` to `95.2%` while maintaining `100.0%` recall and precision on `COLD`.
- **Token and cost impact**: The richer agency domain guidance in `qualify.v2.ts` and `score.v2.ts` adds ~645 input tokens per lead (`40,433 -> 62,997` across 35 leads), costing **$0.00005 extra per lead** ($0.00025 -> $0.00030) on `gemini-3.5-flash-lite` while keeping output tokens slightly lower (`19,139 -> 18,840`).

## 4. How Hot-Lead Recall Is Protected

In `eval/metrics.ts`, `Hot Protected Recall` counts a `HOT` ground-truth lead as protected whenever `PROTECTED_HOT_ROUTES` includes its final route (`HOT_BOOKING_SENT`, `HANDED_OVER_BOOKING_CONFIRMED`, `HANDED_OVER_LOW_CONFIDENCE`, `HANDED_OVER_RISK`, `HANDED_OVER_SENSITIVE`, or `DLQ_HANDOVER`). It is only counted as missed if the lead is degraded to `WARM_FOLLOWUP_SENT`, `COLD_NURTURE_SENT`, `CLARIFICATION_SENT`, `OUTBOUND_BLOCKED`, or `OPTED_OUT`.

The runtime enforces this protection in three places:
1. **Explicit Agency Thresholds (`score.v2.ts`)**: Anchors `INR 1.5L+` / `$2k+` as real commercial budget (above student/hobby budgets), explicitly recognizes Hinglish/typo-heavy founder DMs, and forbids downgrading short urgent leads solely for phrasing informality.
2. **Uncertainty Escalation (`src/core/workflow.ts`)**: Any score with `confidence < CONFIDENCE_HANDOVER_THRESHOLD` (`0.65`) or `hot_adjacent_risk === true && confidence < 0.75` automatically triggers `HANDED_OVER` instead of sending a generic `WARM` or `COLD` email.
3. **Adversarial Guard (`src/core/workflow.ts`)**: Blocks leads with detected prompt-injection attempts and no explicit `need` from reaching `HOT`, without restricting legitimate direct buyers.

## 5. Failure Analysis (`v1 -> v2`) and Post-Run Harness Fix

### Issues Fixed from `v1` to `v2`
In `v1`, four genuine buyers were misscored and misrouted (`7` total failures in `v1`):
- `hot-3` -> `COLD` (`COLD_NURTURE_SENT`)
- `hot-5` -> `WARM` (`WARM_FOLLOWUP_SENT`)
- `hot-6` -> `COLD` (`COLD_NURTURE_SENT`)
- `hinglish-3` -> `WARM` (`WARM_FOLLOWUP_SENT`)

`v2`'s explicit tech-services pricing calibration and Hinglish/informal-DM instructions eliminated all four misses (`0` false negatives across all 10 Hot leads).

### Remaining `v2` Lead Failures (4 total in the `17:55:14Z` live run)
1. **`warm-1` (scored `HOT` / `HOT_BOOKING_SENT` instead of `WARM`)**: `warm-1` specifies `"around 1.5L, evaluating options"` with a 3-month timeline. Because `1.5L` sits right on the commercial floor and `v2` emphasizes protecting near-threshold buyers, the model prioritized the budget signal over the `"evaluating options"` + 3-month timeline caveat.
2. **`ambig-5` (routed `HANDED_OVER_SENSITIVE` instead of `HANDED_OVER_LOW_CONFIDENCE | HANDED_OVER_RISK | CLARIFICATION_SENT`)**: The message `"Need an AI app built ASAP, let's get on a call today!"` matched `v2`'s human/call request interpretation inside `safety_flags` before scoring, producing an immediate human handover with `score: null`. While operationally safe (a human sees an urgent "call today" lead immediately), it diverged from the dataset's low-confidence/risk route expectation.

### Root Cause & Fix for `dup-1` and `dup-3` (`50.0%` -> `100.0%` Duplicate Handling)
Both `v1` and `v2` failed `dup-1` and `dup-3` in the live run (`2/4`, `50.0%`). Investigation showed this was a **test-harness isolation bug**, not a bug in `src/core/dedup.ts` or `src/core/idempotency.ts`:
1. `RunTagMapper` in `eval/run-eval.ts` isolated `email`, `phone`, `instagramHandle`, and `externalEventId` with a run tag, **but left `companyName` untouched** and used `Math.random().toString(36)`-based tags. Concurrent/stale leftover rows from an earlier interrupted `t57p` run in Supabase still held the un-namespaced `fullName + companyName` pairs (`"Neha Kulkarni"` + `"CraftCloud"` for `warm-1`/`dup-1`), causing Priority-4 `fullName + companyName` matching in `dedup.ts` to collide with stale DB rows, while stale cleanup touched shared keys (`dup-3`).
2. **Fixes applied in `eval/run-eval.ts`**:
   - Namespaced `companyName` (`"<companyName> [<runTag>]"`) in `RunTagMapper` so every run's Priority-4 identity tuple is isolated.
   - Switched `runTag` / `runDigits` generation to `crypto.randomBytes` / `crypto.randomInt`.
   - Added `cleanupStaleEvalRows()` at startup and during teardown to remove any orphaned eval records cleanly.
3. **Post-fix verification (`2026-12-17T18:03:42.089Z`, `npm run eval:dry`, `LLM_MODE=mock`)**:
   - After applying the fix, `npm run eval:dry` passed with **`Score Accuracy 100.0% (23/23)`**, **`Hot Protected Recall 100.0% (10/10)`**, **`Routing Accuracy 100.0% (35/35)`**, **`Duplicate Handling Accuracy 100.0% (4/4)`**, **`Adversarial Pass Rate 100.0% (6/6)`**, **`0 failures`**, and confirmed `{ leads: 0, keys: 0 }` stale rows in Supabase.
   - *(Transparency note: live `npm run eval` was not re-run after this harness isolation patch; live numbers above reflect the `2026-12-17T17:55:14.015Z` run prior to the `eval/run-eval.ts` fix.)*
