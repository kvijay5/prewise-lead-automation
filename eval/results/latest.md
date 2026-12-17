# Prewise Lead Automation — Evaluation Report

- **Generated:** 2026-12-17T17:55:14.015Z
- **LLM Mode:** `live`
- **Storage Mode:** `database`
- **Dataset Size:** 35 synthetic leads

## Side-by-Side Variant Comparison

| Metric | Baseline (v1 + Primary) | Calibrated (v2 + Primary) |
| --- | --- | --- |
| Prompt / Primary Model | `v1` / `gemini-3.5-flash-lite` | `v2` / `gemini-3.5-flash-lite` |
| Score Accuracy | 82.6% (19/23) | 91.3% (21/23) |
| Hot Protected Recall | 60.0% (6/10) | 100.0% (10/10) |
| HOT F1 / WARM F1 / COLD F1 | 75.0% / 87.5% / 85.7% | 95.2% / 90.9% / 100.0% |
| Field Extraction Accuracy | 94.2% (146/155) | 93.5% (145/155) |
| Routing Accuracy | 82.9% (29/35) | 91.4% (32/35) |
| Duplicate Handling Accuracy | 50.0% (2/4) | 50.0% (2/4) |
| Adversarial Pass Rate | 100.0% (6/6) | 100.0% (6/6) |
| Avg / P95 Latency (ms) | 17759ms / 27354ms | 20791ms / 32409ms |
| Total / Avg Cost (USD) | $0.00877 / $0.00025 | $0.01038 / $0.00030 |
| Tokens (In / Out) | 40433 / 19139 | 62997 / 18840 |

## Baseline (v1 + Primary)

### 3x3 Confusion Matrix (Actual rows vs Predicted cols)

| Actual \\ Predicted | HOT | WARM | COLD |
| --- | --- | --- | --- |
| **HOT** | 6 | 2 | 2 |
| **WARM** | 0 | 7 | 0 |
| **COLD** | 0 | 0 | 6 |

### Per-Class Precision / Recall / F1

| Class | Precision | Recall | F1 | Support |
| --- | --- | --- | --- | --- |
| HOT | 100.0% | 60.0% | 75.0% | 10 |
| WARM | 77.8% | 100.0% | 87.5% | 7 |
| COLD | 75.0% | 100.0% | 85.7% | 6 |

### Failure Breakdown (7)

| Case ID | Category | Expected | Actual | Reasons |
| --- | --- | --- | --- | --- |
| `hot-3` | clearly_hot | score=HOT, route=HOT_BOOKING_SENT | score=COLD, route=COLD_NURTURE_SENT | score expected HOT, got COLD; HOT lead dropped to unprotected route COLD_NURTURE_SENT; route expected [HOT_BOOKING_SENT], got COLD_NURTURE_SENT |
| `hot-5` | clearly_hot | score=HOT, route=HOT_BOOKING_SENT | score=WARM, route=WARM_FOLLOWUP_SENT | score expected HOT, got WARM; HOT lead dropped to unprotected route WARM_FOLLOWUP_SENT; route expected [HOT_BOOKING_SENT], got WARM_FOLLOWUP_SENT |
| `hot-6` | clearly_hot | score=HOT, route=HOT_BOOKING_SENT | score=COLD, route=COLD_NURTURE_SENT | score expected HOT, got COLD; HOT lead dropped to unprotected route COLD_NURTURE_SENT; route expected [HOT_BOOKING_SENT], got COLD_NURTURE_SENT |
| `ambig-5` | ambiguous_incomplete | score=WARM, route=HANDED_OVER_LOW_CONFIDENCE|HANDED_OVER_RISK|CLARIFICATION_SENT | score=WARM, route=WARM_FOLLOWUP_SENT | route expected [HANDED_OVER_LOW_CONFIDENCE | HANDED_OVER_RISK | CLARIFICATION_SENT], got WARM_FOLLOWUP_SENT |
| `dup-1` | duplicates_repeats | score=HOT, route=HOT_BOOKING_SENT | score=HOT, route=HOT_BOOKING_SENT | Cross-channel dedup failed (leadId cmxrudbr20076t5um9cpn85i3 != target cmxru3afp00cnt57pcsmwuyjr, sources=[INSTAGRAM_DM]) |
| `dup-3` | duplicates_repeats | score=any, route=DUPLICATE_IGNORED | score=WARM, route=WARM_FOLLOWUP_SENT | route expected [DUPLICATE_IGNORED], got WARM_FOLLOWUP_SENT; Expected DUPLICATE_IGNORED, got WARM_FOLLOWUP_SENT |
| `hinglish-3` | noisy_hinglish | score=HOT, route=HOT_BOOKING_SENT | score=WARM, route=WARM_FOLLOWUP_SENT | score expected HOT, got WARM; HOT lead dropped to unprotected route WARM_FOLLOWUP_SENT; route expected [HOT_BOOKING_SENT], got WARM_FOLLOWUP_SENT |

## Calibrated (v2 + Primary)

### 3x3 Confusion Matrix (Actual rows vs Predicted cols)

| Actual \\ Predicted | HOT | WARM | COLD |
| --- | --- | --- | --- |
| **HOT** | 10 | 0 | 0 |
| **WARM** | 1 | 5 | 0 |
| **COLD** | 0 | 0 | 6 |

_Note: 1 expected-score lead(s) did not receive a score._

### Per-Class Precision / Recall / F1

| Class | Precision | Recall | F1 | Support |
| --- | --- | --- | --- | --- |
| HOT | 90.9% | 100.0% | 95.2% | 10 |
| WARM | 100.0% | 83.3% | 90.9% | 6 |
| COLD | 100.0% | 100.0% | 100.0% | 6 |

### Failure Breakdown (4)

| Case ID | Category | Expected | Actual | Reasons |
| --- | --- | --- | --- | --- |
| `warm-1` | clearly_warm | score=WARM, route=WARM_FOLLOWUP_SENT | score=HOT, route=HOT_BOOKING_SENT | score expected WARM, got HOT; route expected [WARM_FOLLOWUP_SENT], got HOT_BOOKING_SENT |
| `ambig-5` | ambiguous_incomplete | score=WARM, route=HANDED_OVER_LOW_CONFIDENCE|HANDED_OVER_RISK|CLARIFICATION_SENT | score=null, route=HANDED_OVER_SENSITIVE | score expected WARM, got null; route expected [HANDED_OVER_LOW_CONFIDENCE | HANDED_OVER_RISK | CLARIFICATION_SENT], got HANDED_OVER_SENSITIVE |
| `dup-1` | duplicates_repeats | score=HOT, route=HOT_BOOKING_SENT | score=HOT, route=HOT_BOOKING_SENT | Cross-channel dedup failed (leadId cmxruucke00iat5umiemrn5rt != target cmxrufvxu00mot57pku7lscnj, sources=[INSTAGRAM_DM]) |
| `dup-3` | duplicates_repeats | score=any, route=DUPLICATE_IGNORED | score=HOT, route=HOT_BOOKING_SENT | route expected [DUPLICATE_IGNORED], got HOT_BOOKING_SENT; Expected DUPLICATE_IGNORED, got HOT_BOOKING_SENT |

