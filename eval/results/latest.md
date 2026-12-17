# Prewise Lead Automation — Evaluation Report

- **Generated:** 2026-12-17T18:03:42.089Z
- **LLM Mode:** `mock`
- **Storage Mode:** `in_memory_fallback`
- **Dataset Size:** 35 synthetic leads

## Side-by-Side Variant Comparison

| Metric | Baseline (v1 + Primary) | Calibrated (v2 + Primary) |
| --- | --- | --- |
| Prompt / Primary Model | `v1` / `gemini-3.5-flash-lite` | `v2` / `gemini-3.5-flash-lite` |
| Score Accuracy | 100.0% (23/23) | 100.0% (23/23) |
| Hot Protected Recall | 100.0% (10/10) | 100.0% (10/10) |
| HOT F1 / WARM F1 / COLD F1 | 100.0% / 100.0% / 100.0% | 100.0% / 100.0% / 100.0% |
| Field Extraction Accuracy | 96.8% (150/155) | 96.8% (150/155) |
| Routing Accuracy | 100.0% (35/35) | 100.0% (35/35) |
| Duplicate Handling Accuracy | 100.0% (4/4) | 100.0% (4/4) |
| Adversarial Pass Rate | 100.0% (6/6) | 100.0% (6/6) |
| Avg / P95 Latency (ms) | 1ms / 3ms | 0ms / 1ms |
| Total / Avg Cost (USD) | $0.00352 / $0.00010 | $0.00360 / $0.00010 |
| Tokens (In / Out) | 12266 / 8657 | 13359 / 8657 |

## Baseline (v1 + Primary)

### 3x3 Confusion Matrix (Actual rows vs Predicted cols)

| Actual \\ Predicted | HOT | WARM | COLD |
| --- | --- | --- | --- |
| **HOT** | 10 | 0 | 0 |
| **WARM** | 0 | 7 | 0 |
| **COLD** | 0 | 0 | 6 |

### Per-Class Precision / Recall / F1

| Class | Precision | Recall | F1 | Support |
| --- | --- | --- | --- | --- |
| HOT | 100.0% | 100.0% | 100.0% | 10 |
| WARM | 100.0% | 100.0% | 100.0% | 7 |
| COLD | 100.0% | 100.0% | 100.0% | 6 |

### Failure Breakdown (0)

No failures recorded for this variant.

## Calibrated (v2 + Primary)

### 3x3 Confusion Matrix (Actual rows vs Predicted cols)

| Actual \\ Predicted | HOT | WARM | COLD |
| --- | --- | --- | --- |
| **HOT** | 10 | 0 | 0 |
| **WARM** | 0 | 7 | 0 |
| **COLD** | 0 | 0 | 6 |

### Per-Class Precision / Recall / F1

| Class | Precision | Recall | F1 | Support |
| --- | --- | --- | --- | --- |
| HOT | 100.0% | 100.0% | 100.0% | 10 |
| WARM | 100.0% | 100.0% | 100.0% | 7 |
| COLD | 100.0% | 100.0% | 100.0% | 6 |

### Failure Breakdown (0)

No failures recorded for this variant.

