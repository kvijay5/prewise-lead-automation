import {
  AuditLog,
  AuditStep,
  DeadLetterJob,
  DeadLetterStatus,
  PrismaClient,
} from "@prisma/client";
import { db } from "@/lib/db";
import { toPrismaJson } from "@/lib/json";
import { logger } from "@/lib/logger";
import type { DbClient } from "@/core/idempotency";
import { maskObjectPii, maskTextPii } from "@/core/guardrails/pii-masker";

export interface EnqueueDeadLetterInput {
  leadId?: string | null;
  eventKey: string;
  failedStep: AuditStep;
  payload: unknown;
  error: unknown;
}

export interface EnqueueDeadLetterResult {
  job: DeadLetterJob;
  auditLog: AuditLog;
}

function formatErrorMessage(error: unknown): string {
  const raw =
    error instanceof Error ? error.message : typeof error === "string" ? error : String(error);
  return maskTextPii(raw || "Unknown error");
}

function isPrismaClient(client: DbClient): client is PrismaClient {
  return "$transaction" in client && typeof client.$transaction === "function";
}

async function writeDeadLetterEntries(
  tx: DbClient,
  input: EnqueueDeadLetterInput,
): Promise<EnqueueDeadLetterResult> {
  const errorMessage = formatErrorMessage(input.error);
  const payload = toPrismaJson(input.payload);
  const inputMasked = toPrismaJson(maskObjectPii(input.payload));

  const job = await tx.deadLetterJob.create({
    data: {
      leadId: input.leadId ?? null,
      eventKey: input.eventKey,
      failedStep: input.failedStep,
      payload,
      errorMessage,
      status: DeadLetterStatus.PENDING,
    },
  });

  const auditLog = await tx.auditLog.create({
    data: {
      leadId: input.leadId ?? null,
      step: AuditStep.DEAD_LETTER,
      inputMasked,
      decision: `ENQUEUE_DLQ:${input.failedStep}`,
      actionTaken: errorMessage,
    },
  });

  return { job, auditLog };
}

export async function enqueueDeadLetter(
  input: EnqueueDeadLetterInput,
  prismaClient: DbClient = db,
): Promise<EnqueueDeadLetterResult> {
  const result = isPrismaClient(prismaClient)
    ? await prismaClient.$transaction((tx) => writeDeadLetterEntries(tx, input))
    : await writeDeadLetterEntries(prismaClient, input);

  logger.error("Dead-letter job enqueued", {
    deadLetterJobId: result.job.id,
    auditLogId: result.auditLog.id,
    leadId: input.leadId ?? undefined,
    eventKey: input.eventKey,
    failedStep: input.failedStep,
    errorMessage: result.job.errorMessage,
  });

  return result;
}
