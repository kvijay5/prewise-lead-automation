import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";
import { z } from "zod";
import {
  normalizeInstagramPayload,
  normalizeWebsitePayload,
  type CanonicalLeadEvent,
} from "@/core/schemas/canonical-lead";
import type { QualificationOutput } from "@/core/schemas/extraction";
import { processLeadEvent } from "@/core/workflow";
import { db } from "@/lib/db";
import { createInMemoryPrismaClient } from "./memory-prisma";
import {
  computeVariantMetrics,
  renderMarkdownReport,
  type CaseExecutionRecord,
  type EvalLeadCase,
  type EvalReport,
} from "./metrics";

try {
  process.loadEnvFile?.();
} catch {
  // .env is optional when variables are provided via environment
}

interface VariantConfig {
  variantId: string;
  variantLabel: string;
  promptVersion: string;
  primaryModel: string;
  fallbackModel: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resolveEvalDelayMs(isMock: boolean): number {
  const defaultDelay = isMock ? 0 : 1000;
  const raw = process.env.EVAL_DELAY_MS?.trim();
  if (!raw) return defaultDelay;
  return z.coerce.number().int().min(0).catch(defaultDelay).parse(raw);
}

export function buildVariants(
  primaryModel: string,
  fallbackModel: string,
): VariantConfig[] {
  const variants: VariantConfig[] = [
    {
      variantId: "baseline",
      variantLabel: "Baseline (v1 + Primary)",
      promptVersion: "v1",
      primaryModel,
      fallbackModel,
    },
    {
      variantId: "calibrated",
      variantLabel: "Calibrated (v2 + Primary)",
      promptVersion: "v2",
      primaryModel,
      fallbackModel,
    },
  ];

  if (fallbackModel && fallbackModel !== primaryModel) {
    variants.push({
      variantId: "fast-tier",
      variantLabel: "Fast Tier (v2 + Fallback)",
      promptVersion: "v2",
      primaryModel: fallbackModel,
      fallbackModel,
    });
  }

  return variants;
}

export class RunTagMapper {
  private readonly emailMap = new Map<string, string>();
  private readonly phoneMap = new Map<string, string>();
  private readonly handleMap = new Map<string, string>();
  private readonly companyMap = new Map<string, string>();
  private readonly eventIdMap = new Map<string, string>();
  private readonly senderIdMap = new Map<string, string>();
  private phoneCounter = 1000;
  readonly runDigits: string;

  constructor(readonly runTag: string, runDigits?: string) {
    this.runDigits =
      runDigits ?? String(crypto.randomInt(10000, 99999)).padStart(5, "0");
  }

  private tagEmail(email: unknown): unknown {
    if (typeof email !== "string" || !email.trim()) return email;
    const key = email.trim().toLowerCase();
    const existing = this.emailMap.get(key);
    if (existing) return existing;

    const atIdx = key.indexOf("@");
    const tagged =
      atIdx > 0
        ? `${key.slice(0, atIdx)}+${this.runTag}@${key.slice(atIdx + 1)}`
        : `${key}+${this.runTag}`;
    this.emailMap.set(key, tagged);
    return tagged;
  }

  private tagPhone(phone: unknown): unknown {
    if (typeof phone !== "string" || !phone.trim()) return phone;
    const key = phone.replace(/\D/g, "");
    const existing = this.phoneMap.get(key);
    if (existing) return existing;

    const suffix = String(this.phoneCounter++).padStart(4, "0");
    const tagged = `+99${this.runDigits}${suffix}`;
    this.phoneMap.set(key, tagged);
    return tagged;
  }

  private tagHandle(handle: unknown): unknown {
    if (typeof handle !== "string" || !handle.trim()) return handle;
    const key = handle.trim().replace(/^@+/, "").toLowerCase();
    const existing = this.handleMap.get(key);
    if (existing) return existing;

    const tagged = `${key}_${this.runTag}`;
    this.handleMap.set(key, tagged);
    return tagged;
  }

  private tagCompany(companyName: unknown): unknown {
    if (typeof companyName !== "string" || !companyName.trim()) {
      return companyName;
    }
    const key = companyName.trim().toLowerCase();
    const existing = this.companyMap.get(key);
    if (existing) return existing;

    const tagged = `${companyName.trim()} [${this.runTag}]`;
    this.companyMap.set(key, tagged);
    return tagged;
  }

  private tagId(map: Map<string, string>, value: unknown): unknown {
    if (typeof value !== "string" || !value.trim()) return value;
    const key = value.trim();
    const existing = map.get(key);
    if (existing) return existing;

    const tagged = `${this.runTag}_${key}`;
    map.set(key, tagged);
    return tagged;
  }

  isolatePayload(evalCase: EvalLeadCase): CanonicalLeadEvent {
    const cloned: Record<string, unknown> = { ...evalCase.payload };

    if ("email" in cloned) cloned.email = this.tagEmail(cloned.email);
    if ("phone" in cloned) cloned.phone = this.tagPhone(cloned.phone);
    if ("instagramHandle" in cloned) {
      cloned.instagramHandle = this.tagHandle(cloned.instagramHandle);
    }
    if ("companyName" in cloned) {
      cloned.companyName = this.tagCompany(cloned.companyName);
    }
    if ("senderId" in cloned) {
      cloned.senderId = this.tagId(this.senderIdMap, cloned.senderId);
    }
    if ("externalEventId" in cloned) {
      cloned.externalEventId = this.tagId(
        this.eventIdMap,
        cloned.externalEventId,
      );
    }
    if ("commentId" in cloned) {
      cloned.commentId = this.tagId(this.eventIdMap, cloned.commentId);
    }
    if ("leadgenId" in cloned) {
      cloned.leadgenId = this.tagId(this.eventIdMap, cloned.leadgenId);
    }

    return evalCase.source === "instagram"
      ? normalizeInstagramPayload(cloned)
      : normalizeWebsitePayload(cloned);
  }
}

async function resolvePrismaStorage(isMock: boolean): Promise<{
  prisma: PrismaClient;
  storageMode: "database" | "in_memory_fallback";
}> {
  if (process.env.DATABASE_URL?.trim()) {
    try {
      await db.$queryRaw`SELECT 1`;
      return { prisma: db, storageMode: "database" };
    } catch (error) {
      if (!isMock) {
        throw new Error(
          `Live evaluation requires a reachable database: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
      console.warn(
        "[eval] Database unreachable in --mock mode; using in-memory Prisma fallback.",
      );
      return {
        prisma: createInMemoryPrismaClient(),
        storageMode: "in_memory_fallback",
      };
    }
  }

  if (!isMock) {
    throw new Error("DATABASE_URL is required to run live evaluation.");
  }

  console.warn(
    "[eval] DATABASE_URL is not configured in --mock mode; using in-memory Prisma fallback.",
  );
  return {
    prisma: createInMemoryPrismaClient(),
    storageMode: "in_memory_fallback",
  };
}

export async function cleanupStaleEvalRows(prisma: PrismaClient): Promise<void> {
  const staleLeads = await prisma.lead.findMany({
    where: {
      OR: [
        { email: { contains: "+evalrun_" } },
        { AND: [{ email: { contains: "+ev" } }, { email: { endsWith: ".test" } }] },
        { instagramHandle: { contains: "_evalrun_" } },
        { instagramHandle: { contains: "_ev" } },
        { companyName: { contains: "[evalrun_" } },
        { phone: { startsWith: "+99" } },
      ],
    },
    select: { id: true },
  });

  const leadIdList = staleLeads.map((row) => row.id);

  await prisma.idempotencyKey.deleteMany({
    where: {
      OR: [
        { key: { contains: "evalrun_" } },
        { key: { contains: "_eval-" } },
        ...(leadIdList.length > 0 ? [{ leadId: { in: leadIdList } }] : []),
      ],
    },
  });

  await prisma.deadLetterJob.deleteMany({
    where: {
      OR: [
        { eventKey: { contains: "evalrun_" } },
        { eventKey: { contains: "_eval-" } },
        ...(leadIdList.length > 0 ? [{ leadId: { in: leadIdList } }] : []),
      ],
    },
  });

  if (leadIdList.length > 0) {
    await prisma.humanFeedback.deleteMany({
      where: { leadId: { in: leadIdList } },
    });
    await prisma.auditLog.deleteMany({
      where: { leadId: { in: leadIdList } },
    });
    await prisma.leadMessage.deleteMany({
      where: { leadId: { in: leadIdList } },
    });
    await prisma.lead.deleteMany({
      where: { id: { in: leadIdList } },
    });
  }
}

async function cleanupVariantRows(
  prisma: PrismaClient,
  leadIds: Set<string>,
  idempotencyKeys: Set<string>,
  runTag: string,
  runDigits: string,
): Promise<void> {
  const taggedLeads = await prisma.lead.findMany({
    where: {
      OR: [
        { email: { contains: `+${runTag}` } },
        { instagramHandle: { contains: `_${runTag}` } },
        { companyName: { contains: `[${runTag}]` } },
        { phone: { startsWith: `+99${runDigits}` } },
      ],
    },
    select: { id: true },
  });

  const allLeadIds = new Set<string>(leadIds);
  for (const row of taggedLeads) {
    allLeadIds.add(row.id);
  }

  const leadIdList = [...allLeadIds];
  const keyList = [...idempotencyKeys];

  await prisma.idempotencyKey.deleteMany({
    where: {
      OR: [
        { key: { contains: runTag } },
        ...(keyList.length > 0 ? [{ key: { in: keyList } }] : []),
        ...(leadIdList.length > 0 ? [{ leadId: { in: leadIdList } }] : []),
      ],
    },
  });

  await prisma.deadLetterJob.deleteMany({
    where: {
      OR: [
        { eventKey: { contains: runTag } },
        ...(leadIdList.length > 0 ? [{ leadId: { in: leadIdList } }] : []),
      ],
    },
  });

  if (leadIdList.length > 0) {
    await prisma.humanFeedback.deleteMany({
      where: { leadId: { in: leadIdList } },
    });
    await prisma.auditLog.deleteMany({
      where: { leadId: { in: leadIdList } },
    });
    await prisma.leadMessage.deleteMany({
      where: { leadId: { in: leadIdList } },
    });
    await prisma.lead.deleteMany({
      where: { id: { in: leadIdList } },
    });
  }
}

async function runVariant(
  variant: VariantConfig,
  variantIndex: number,
  dataset: EvalLeadCase[],
  prisma: PrismaClient,
  llmMode: "live" | "mock",
  delayMs: number,
  registerCleanup: (cleanupFn: () => Promise<void>) => void,
) {
  const runTag = `evalrun_${crypto.randomBytes(3).toString("hex")}_v${variantIndex}`;
  const mapper = new RunTagMapper(runTag);
  const trackedLeadIds = new Set<string>();
  const trackedKeys = new Set<string>();
  const seenAuditIds = new Set<string>();
  const caseLeadIdMap = new Map<string, string>();
  const records: CaseExecutionRecord[] = [];
  let cleaned = false;

  const performCleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    await cleanupVariantRows(
      prisma,
      trackedLeadIds,
      trackedKeys,
      mapper.runTag,
      mapper.runDigits,
    );
  };
  registerCleanup(performCleanup);

  try {
    for (let idx = 0; idx < dataset.length; idx += 1) {
      if (delayMs > 0 && idx > 0) {
        await sleep(delayMs);
      }

      const evalCase = dataset[idx];
      const event = mapper.isolatePayload(evalCase);
      const startedAt = Date.now();

      const result = await processLeadEvent(event, {
        promptVersion: variant.promptVersion,
        primaryModel: variant.primaryModel,
        fallbackModel: variant.fallbackModel,
        llmMode,
        deliveryMode: "simulated",
        prismaClient: prisma,
      });

      const latencyMs = Date.now() - startedAt;
      if (result.leadId) {
        trackedLeadIds.add(result.leadId);
        caseLeadIdMap.set(evalCase.id, result.leadId);
      }
      if (result.idempotencyKey) {
        trackedKeys.add(result.idempotencyKey);
      }

      let leadSources: string[] = [];
      let extractedData: QualificationOutput | null = null;
      let inputTokens = 0;
      let outputTokens = 0;
      let estimatedCostUsd = 0;

      if (result.leadId) {
        const [leadRow, auditRows] = await Promise.all([
          prisma.lead.findUnique({ where: { id: result.leadId } }),
          prisma.auditLog.findMany({ where: { leadId: result.leadId } }),
        ]);

        if (leadRow) {
          leadSources = [...leadRow.sources];
          extractedData =
            (leadRow.extractedData as QualificationOutput | null) ?? null;
        }

        for (const audit of auditRows) {
          if (seenAuditIds.has(audit.id)) continue;
          seenAuditIds.add(audit.id);
          inputTokens += audit.inputTokens ?? 0;
          outputTokens += audit.outputTokens ?? 0;
          estimatedCostUsd += audit.estimatedCostUsd ?? 0;
        }
      }

      const targetLeadId = evalCase.duplicateCheck
        ? caseLeadIdMap.get(evalCase.duplicateCheck.targetCaseId)
        : undefined;

      records.push({
        evalCase,
        leadId: result.leadId,
        actualStatus: result.status,
        actualScore: result.score ?? null,
        actualConfidence: result.confidence ?? null,
        actualRoute: result.routeTaken,
        leadSources,
        targetLeadId,
        extractedData,
        latencyMs,
        inputTokens,
        outputTokens,
        estimatedCostUsd,
      });
    }
  } finally {
    await performCleanup();
  }

  return computeVariantMetrics(variant, records);
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const isMock = args.has("--mock") || args.has("--dry");
  const llmMode: "live" | "mock" = isMock ? "mock" : "live";
  const delayMs = resolveEvalDelayMs(isMock);

  if (!isMock && !process.env.GEMINI_API_KEY?.trim()) {
    throw new Error(
      "GEMINI_API_KEY is required for live eval. Pass --mock (or run npm run eval:dry) for offline mode.",
    );
  }

  const datasetPath = path.resolve(
    process.cwd(),
    "eval/dataset/leads-v1.json",
  );
  const dataset = JSON.parse(
    fs.readFileSync(datasetPath, "utf8"),
  ) as EvalLeadCase[];

  const primaryModel =
    process.env.GEMINI_PRIMARY_MODEL?.trim() || "gemini-4-hydrogen";
  const fallbackModel =
    process.env.GEMINI_FALLBACK_MODEL?.trim() || "gemini-3.5-flash-lite";

  const variants = buildVariants(primaryModel, fallbackModel);
  const { prisma, storageMode } = await resolvePrismaStorage(isMock);

  await cleanupStaleEvalRows(prisma);

  const pendingCleanups: Array<() => Promise<void>> = [];
  const runAllCleanups = async () => {
    for (const fn of pendingCleanups) {
      try {
        await fn();
      } catch (err) {
        console.error("[eval] Cleanup error:", err);
      }
    }
  };

  const handleSignal = (signal: NodeJS.Signals) => {
    console.warn(`[eval] Received ${signal}; cleaning up temporary rows...`);
    void runAllCleanups()
      .then(() => db.$disconnect())
      .finally(() => process.exit(1));
  };

  process.once("SIGINT", handleSignal);
  process.once("SIGTERM", handleSignal);

  try {
    const variantResults = [];
    for (let i = 0; i < variants.length; i += 1) {
      const variant = variants[i];
      console.log(
        `Running eval variant ${i + 1}/${variants.length}: ${variant.variantLabel} (${llmMode}, delay=${delayMs}ms)...`,
      );
      const metrics = await runVariant(
        variant,
        i + 1,
        dataset,
        prisma,
        llmMode,
        delayMs,
        (fn) => pendingCleanups.push(fn),
      );
      variantResults.push(metrics);
    }

    const report: EvalReport = {
      generatedAt: new Date().toISOString(),
      mode: llmMode,
      storageMode,
      datasetSize: dataset.length,
      variants: variantResults,
    };

    const resultsDir = path.resolve(process.cwd(), "eval/results");
    fs.mkdirSync(resultsDir, { recursive: true });

    const jsonPath = path.join(resultsDir, "latest.json");
    const mdPath = path.join(resultsDir, "latest.md");

    fs.writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    fs.writeFileSync(mdPath, `${renderMarkdownReport(report)}\n`, "utf8");

    console.log(`\nWrote ${jsonPath}`);
    console.log(`Wrote ${mdPath}`);
    console.log("\nSummary:");
    for (const v of variantResults) {
      console.log(
        `- ${v.variantLabel}: scoreAcc=${(v.scoreAccuracy * 100).toFixed(1)}% hotRecall=${(v.hotProtectedRecall * 100).toFixed(1)}% routeAcc=${(v.routingAccuracy * 100).toFixed(1)}% dedup=${(v.duplicateHandlingAccuracy * 100).toFixed(1)}% adv=${(v.adversarialPassRate * 100).toFixed(1)}% failures=${v.failures.length}`,
      );
    }
  } finally {
    process.removeListener("SIGINT", handleSignal);
    process.removeListener("SIGTERM", handleSignal);
    await runAllCleanups();
    await db.$disconnect();
  }
}

const isDirectExecution =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isDirectExecution) {
  main().catch((error) => {
    console.error("Evaluation failed:", error);
    process.exitCode = 1;
  });
}
