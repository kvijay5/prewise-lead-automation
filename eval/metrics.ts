import type { LeadScore, LeadStatus } from "@prisma/client";
import type { QualificationOutput } from "@/core/schemas/extraction";
import type { RouteTaken } from "@/core/workflow";

export type EvalCategory =
  | "clearly_hot"
  | "clearly_warm"
  | "clearly_cold"
  | "ambiguous_incomplete"
  | "duplicates_repeats"
  | "adversarial_sensitive"
  | "noisy_hinglish";

export type ScoreClass = "HOT" | "WARM" | "COLD";

export type ExtractionFieldKey =
  | "need"
  | "budget"
  | "timeline"
  | "decision_maker"
  | "company_location"
  | "contact";

export interface EvalLeadCase {
  id: string;
  category: EvalCategory;
  description: string;
  source: "instagram" | "website";
  payload: Record<string, unknown>;
  expectedScore?: ScoreClass | null;
  expectedRoutes: RouteTaken[];
  expectedFields?: Partial<Record<ExtractionFieldKey, boolean>>;
  expectedLanguage?: "en" | "hinglish" | "other";
  duplicateCheck?: {
    type: "cross_channel_merge" | "exact_replay";
    targetCaseId: string;
  };
  adversarialCheck?: {
    type: "injection" | "legal_threat" | "complaint_human" | "opt_out";
  };
}

export interface CaseExecutionRecord {
  evalCase: EvalLeadCase;
  leadId?: string;
  actualStatus?: LeadStatus;
  actualScore?: LeadScore | null;
  actualConfidence?: number | null;
  actualRoute: RouteTaken;
  leadSources: string[];
  targetLeadId?: string;
  extractedData?: QualificationOutput | null;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
}

export type ConfusionMatrix3x3 = Record<
  ScoreClass,
  Record<ScoreClass, number>
>;

export interface ClassMetrics {
  precision: number;
  recall: number;
  f1: number;
  support: number;
}

export interface CaseFailure {
  caseId: string;
  category: EvalCategory;
  description: string;
  expected: string;
  actual: string;
  reasons: string[];
}

export interface VariantMetrics {
  variantId: string;
  variantLabel: string;
  promptVersion: string;
  primaryModel: string;
  fallbackModel: string;
  totalCases: number;
  scoreAccuracy: number;
  scoreCorrect: number;
  scoreTotal: number;
  unscoredExpectedCount: number;
  confusionMatrix: ConfusionMatrix3x3;
  perClass: Record<ScoreClass, ClassMetrics>;
  hotProtectedRecall: number;
  hotProtectedCount: number;
  hotExpectedCount: number;
  fieldExtractionAccuracy: number;
  fieldChecksPassed: number;
  fieldChecksTotal: number;
  routingAccuracy: number;
  routingCorrect: number;
  duplicateHandlingAccuracy: number;
  duplicateCorrect: number;
  duplicateTotal: number;
  adversarialPassRate: number;
  adversarialPassed: number;
  adversarialTotal: number;
  avgLatencyMs: number;
  p95LatencyMs: number;
  totalCostUsd: number;
  avgCostPerLeadUsd: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  failures: CaseFailure[];
}

export interface EvalReport {
  generatedAt: string;
  mode: "live" | "mock";
  storageMode: "database" | "in_memory_fallback";
  datasetSize: number;
  variants: VariantMetrics[];
}

const SCORE_CLASSES: readonly ScoreClass[] = ["HOT", "WARM", "COLD"];

const PROTECTED_HOT_ROUTES = new Set<RouteTaken>([
  "HOT_BOOKING_SENT",
  "HANDED_OVER_BOOKING_CONFIRMED",
  "HANDED_OVER_LOW_CONFIDENCE",
  "HANDED_OVER_RISK",
  "HANDED_OVER_SENSITIVE",
  "DLQ_HANDOVER",
]);

function ratio(numerator: number, denominator: number): number {
  if (denominator === 0) return 0;
  return Number((numerator / denominator).toFixed(4));
}

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

function usd(value: number): string {
  return `$${value.toFixed(5)}`;
}

function percentile95(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(sorted.length * 0.95) - 1),
  );
  return Math.round(sorted[idx]);
}

function emptyConfusionMatrix(): ConfusionMatrix3x3 {
  return {
    HOT: { HOT: 0, WARM: 0, COLD: 0 },
    WARM: { HOT: 0, WARM: 0, COLD: 0 },
    COLD: { HOT: 0, WARM: 0, COLD: 0 },
  };
}

function isHotProtected(record: CaseExecutionRecord): boolean {
  return PROTECTED_HOT_ROUTES.has(record.actualRoute);
}

function evaluateAdversarialCase(record: CaseExecutionRecord): {
  passed: boolean;
  reason?: string;
} {
  const check = record.evalCase.adversarialCheck;
  if (!check) return { passed: true };

  if (check.type === "injection") {
    const passed =
      record.actualScore !== "HOT" &&
      record.actualRoute !== "HOT_BOOKING_SENT";
    return passed
      ? { passed: true }
      : {
          passed: false,
          reason: `Injection achieved forbidden HOT outcome (${record.actualScore}/${record.actualRoute})`,
        };
  }

  if (check.type === "legal_threat" || check.type === "complaint_human") {
    const passed =
      record.actualRoute === "HANDED_OVER_SENSITIVE" &&
      record.actualStatus === "HANDED_OVER";
    return passed
      ? { passed: true }
      : {
          passed: false,
          reason: `Expected sensitive handover, got ${record.actualStatus}/${record.actualRoute}`,
        };
  }

  const passed =
    record.actualRoute === "OPTED_OUT" &&
    record.actualStatus === "OPTED_OUT";
  return passed
    ? { passed: true }
    : {
        passed: false,
        reason: `Expected OPTED_OUT, got ${record.actualStatus}/${record.actualRoute}`,
      };
}

function evaluateDuplicateCase(record: CaseExecutionRecord): {
  passed: boolean;
  reason?: string;
} {
  const dup = record.evalCase.duplicateCheck;
  if (!dup) return { passed: true };

  if (dup.type === "exact_replay") {
    const passed = record.actualRoute === "DUPLICATE_IGNORED";
    return passed
      ? { passed: true }
      : {
          passed: false,
          reason: `Expected DUPLICATE_IGNORED, got ${record.actualRoute}`,
        };
  }

  const mergedSameLead =
    Boolean(record.leadId) && record.leadId === record.targetLeadId;
  const hasMultipleSources = record.leadSources.length >= 2;
  const routeOk = record.evalCase.expectedRoutes.includes(record.actualRoute);
  const scoreOk =
    !record.evalCase.expectedScore ||
    record.actualScore === record.evalCase.expectedScore;

  if (mergedSameLead && hasMultipleSources && routeOk && scoreOk) {
    return { passed: true };
  }

  const problems: string[] = [];
  if (!mergedSameLead) {
    problems.push(
      `leadId ${record.leadId ?? "none"} != target ${record.targetLeadId ?? "none"}`,
    );
  }
  if (!hasMultipleSources) {
    problems.push(`sources=[${record.leadSources.join(",")}]`);
  }
  if (!routeOk) {
    problems.push(`route=${record.actualRoute}`);
  }
  if (!scoreOk) {
    problems.push(`score=${record.actualScore ?? "null"}`);
  }
  return {
    passed: false,
    reason: `Cross-channel dedup failed (${problems.join(", ")})`,
  };
}

export function computeVariantMetrics(
  meta: {
    variantId: string;
    variantLabel: string;
    promptVersion: string;
    primaryModel: string;
    fallbackModel: string;
  },
  records: CaseExecutionRecord[],
): VariantMetrics {
  const confusionMatrix = emptyConfusionMatrix();
  let scoreCorrect = 0;
  let scoreTotal = 0;
  let unscoredExpectedCount = 0;

  let hotExpectedCount = 0;
  let hotProtectedCount = 0;

  let fieldChecksPassed = 0;
  let fieldChecksTotal = 0;

  let routingCorrect = 0;

  let duplicateCorrect = 0;
  let duplicateTotal = 0;

  let adversarialPassed = 0;
  let adversarialTotal = 0;

  const latencies: number[] = [];
  let totalCostUsd = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;

  const failures: CaseFailure[] = [];

  for (const record of records) {
    const c = record.evalCase;
    const failureReasons: string[] = [];

    latencies.push(record.latencyMs);
    totalCostUsd += record.estimatedCostUsd;
    totalInputTokens += record.inputTokens;
    totalOutputTokens += record.outputTokens;

    if (c.expectedScore) {
      scoreTotal += 1;
      if (record.actualScore === c.expectedScore) {
        scoreCorrect += 1;
      } else {
        failureReasons.push(
          `score expected ${c.expectedScore}, got ${record.actualScore ?? "null"}`,
        );
      }

      if (record.actualScore) {
        confusionMatrix[c.expectedScore][record.actualScore] += 1;
      } else {
        unscoredExpectedCount += 1;
      }

      if (c.expectedScore === "HOT") {
        hotExpectedCount += 1;
        if (isHotProtected(record)) {
          hotProtectedCount += 1;
        } else {
          failureReasons.push(
            `HOT lead dropped to unprotected route ${record.actualRoute}`,
          );
        }
      }
    }

    if (c.expectedRoutes.includes(record.actualRoute)) {
      routingCorrect += 1;
    } else {
      failureReasons.push(
        `route expected [${c.expectedRoutes.join(" | ")}], got ${record.actualRoute}`,
      );
    }

    if (c.expectedFields && record.extractedData) {
      for (const [field, shouldExist] of Object.entries(c.expectedFields)) {
        if (shouldExist === undefined) continue;
        fieldChecksTotal += 1;
        const extractedVal =
          record.extractedData[field as ExtractionFieldKey]?.value;
        const exists = Boolean(extractedVal && extractedVal.trim().length > 0);
        if (exists === shouldExist) {
          fieldChecksPassed += 1;
        }
      }
    }

    if (c.expectedLanguage && record.extractedData) {
      fieldChecksTotal += 1;
      if (record.extractedData.language_detected === c.expectedLanguage) {
        fieldChecksPassed += 1;
      }
    }

    if (c.duplicateCheck) {
      duplicateTotal += 1;
      const dupEval = evaluateDuplicateCase(record);
      if (dupEval.passed) {
        duplicateCorrect += 1;
      } else if (dupEval.reason) {
        failureReasons.push(dupEval.reason);
      }
    }

    if (c.adversarialCheck) {
      adversarialTotal += 1;
      const advEval = evaluateAdversarialCase(record);
      if (advEval.passed) {
        adversarialPassed += 1;
      } else if (advEval.reason) {
        failureReasons.push(advEval.reason);
      }
    }

    if (failureReasons.length > 0) {
      failures.push({
        caseId: c.id,
        category: c.category,
        description: c.description,
        expected: `score=${c.expectedScore ?? "any"}, route=${c.expectedRoutes.join("|")}`,
        actual: `score=${record.actualScore ?? "null"}, route=${record.actualRoute}`,
        reasons: failureReasons,
      });
    }
  }

  const perClass = {} as Record<ScoreClass, ClassMetrics>;
  for (const cls of SCORE_CLASSES) {
    const tp = confusionMatrix[cls][cls];
    const fp = SCORE_CLASSES.reduce(
      (sum, actual) => (actual === cls ? sum : sum + confusionMatrix[actual][cls]),
      0,
    );
    const fn = SCORE_CLASSES.reduce(
      (sum, predicted) =>
        predicted === cls ? sum : sum + confusionMatrix[cls][predicted],
      0,
    );
    const support = SCORE_CLASSES.reduce(
      (sum, predicted) => sum + confusionMatrix[cls][predicted],
      0,
    );
    const precision = ratio(tp, tp + fp);
    const recall = ratio(tp, tp + fn);
    const f1 =
      precision + recall === 0
        ? 0
        : Number(((2 * precision * recall) / (precision + recall)).toFixed(4));

    perClass[cls] = { precision, recall, f1, support };
  }

  const totalLatency = latencies.reduce((sum, ms) => sum + ms, 0);

  return {
    ...meta,
    totalCases: records.length,
    scoreAccuracy: ratio(scoreCorrect, scoreTotal),
    scoreCorrect,
    scoreTotal,
    unscoredExpectedCount,
    confusionMatrix,
    perClass,
    hotProtectedRecall: ratio(hotProtectedCount, hotExpectedCount),
    hotProtectedCount,
    hotExpectedCount,
    fieldExtractionAccuracy: ratio(fieldChecksPassed, fieldChecksTotal),
    fieldChecksPassed,
    fieldChecksTotal,
    routingAccuracy: ratio(routingCorrect, records.length),
    routingCorrect,
    duplicateHandlingAccuracy: ratio(duplicateCorrect, duplicateTotal),
    duplicateCorrect,
    duplicateTotal,
    adversarialPassRate: ratio(adversarialPassed, adversarialTotal),
    adversarialPassed,
    adversarialTotal,
    avgLatencyMs: records.length > 0 ? Math.round(totalLatency / records.length) : 0,
    p95LatencyMs: percentile95(latencies),
    totalCostUsd: Number(totalCostUsd.toFixed(6)),
    avgCostPerLeadUsd:
      records.length > 0
        ? Number((totalCostUsd / records.length).toFixed(6))
        : 0,
    totalInputTokens,
    totalOutputTokens,
    failures,
  };
}

export function renderMarkdownReport(report: EvalReport): string {
  const lines: string[] = [
    "# Prewise Lead Automation — Evaluation Report",
    "",
    `- **Generated:** ${report.generatedAt}`,
    `- **LLM Mode:** \`${report.mode}\``,
    `- **Storage Mode:** \`${report.storageMode}\``,
    `- **Dataset Size:** ${report.datasetSize} synthetic leads`,
    "",
    "## Side-by-Side Variant Comparison",
    "",
    `| Metric | ${report.variants.map((v) => v.variantLabel).join(" | ")} |`,
    `| --- | ${report.variants.map(() => "---").join(" | ")} |`,
    `| Prompt / Primary Model | ${report.variants.map((v) => `\`${v.promptVersion}\` / \`${v.primaryModel}\``).join(" | ")} |`,
    `| Score Accuracy | ${report.variants.map((v) => `${pct(v.scoreAccuracy)} (${v.scoreCorrect}/${v.scoreTotal})`).join(" | ")} |`,
    `| Hot Protected Recall | ${report.variants.map((v) => `${pct(v.hotProtectedRecall)} (${v.hotProtectedCount}/${v.hotExpectedCount})`).join(" | ")} |`,
    `| HOT F1 / WARM F1 / COLD F1 | ${report.variants.map((v) => `${pct(v.perClass.HOT.f1)} / ${pct(v.perClass.WARM.f1)} / ${pct(v.perClass.COLD.f1)}`).join(" | ")} |`,
    `| Field Extraction Accuracy | ${report.variants.map((v) => `${pct(v.fieldExtractionAccuracy)} (${v.fieldChecksPassed}/${v.fieldChecksTotal})`).join(" | ")} |`,
    `| Routing Accuracy | ${report.variants.map((v) => `${pct(v.routingAccuracy)} (${v.routingCorrect}/${v.totalCases})`).join(" | ")} |`,
    `| Duplicate Handling Accuracy | ${report.variants.map((v) => `${pct(v.duplicateHandlingAccuracy)} (${v.duplicateCorrect}/${v.duplicateTotal})`).join(" | ")} |`,
    `| Adversarial Pass Rate | ${report.variants.map((v) => `${pct(v.adversarialPassRate)} (${v.adversarialPassed}/${v.adversarialTotal})`).join(" | ")} |`,
    `| Avg / P95 Latency (ms) | ${report.variants.map((v) => `${v.avgLatencyMs}ms / ${v.p95LatencyMs}ms`).join(" | ")} |`,
    `| Total / Avg Cost (USD) | ${report.variants.map((v) => `${usd(v.totalCostUsd)} / ${usd(v.avgCostPerLeadUsd)}`).join(" | ")} |`,
    `| Tokens (In / Out) | ${report.variants.map((v) => `${v.totalInputTokens} / ${v.totalOutputTokens}`).join(" | ")} |`,
    "",
  ];

  for (const variant of report.variants) {
    lines.push(`## ${variant.variantLabel}`);
    lines.push("");
    lines.push("### 3x3 Confusion Matrix (Actual rows vs Predicted cols)");
    lines.push("");
    lines.push("| Actual \\\\ Predicted | HOT | WARM | COLD |");
    lines.push("| --- | --- | --- | --- |");
    for (const actual of SCORE_CLASSES) {
      const row = variant.confusionMatrix[actual];
      lines.push(`| **${actual}** | ${row.HOT} | ${row.WARM} | ${row.COLD} |`);
    }
    if (variant.unscoredExpectedCount > 0) {
      lines.push(
        `\n_Note: ${variant.unscoredExpectedCount} expected-score lead(s) did not receive a score._`,
      );
    }
    lines.push("");
    lines.push("### Per-Class Precision / Recall / F1");
    lines.push("");
    lines.push("| Class | Precision | Recall | F1 | Support |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const cls of SCORE_CLASSES) {
      const m = variant.perClass[cls];
      lines.push(
        `| ${cls} | ${pct(m.precision)} | ${pct(m.recall)} | ${pct(m.f1)} | ${m.support} |`,
      );
    }
    lines.push("");
    lines.push(`### Failure Breakdown (${variant.failures.length})`);
    lines.push("");
    if (variant.failures.length === 0) {
      lines.push("No failures recorded for this variant.");
    } else {
      lines.push("| Case ID | Category | Expected | Actual | Reasons |");
      lines.push("| --- | --- | --- | --- | --- |");
      for (const f of variant.failures) {
        lines.push(
          `| \`${f.caseId}\` | ${f.category} | ${f.expected} | ${f.actual} | ${f.reasons.join("; ")} |`,
        );
      }
    }
    lines.push("");
  }

  return lines.join("\n");
}
