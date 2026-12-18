import { AuditStep, DeadLetterStatus, LeadChannel } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import { maskTextPii } from "@/core/guardrails/pii-masker";
import type { CanonicalLeadEvent } from "@/core/schemas/canonical-lead";
import {
  processLeadEvent,
  scoreAndRouteExistingLeadAfterTimeout,
  type WorkflowResult,
} from "@/core/workflow";
import { jsonError } from "@/lib/api";
import { db } from "@/lib/db";

export const maxDuration = 60;

const replayableCanonicalEventSchema = z.object({
  channel: z.enum(LeadChannel),
  externalEventId: z.string().optional(),
  senderIdentity: z.string().min(1),
  fullName: z.string().optional(),
  email: z.string().optional(),
  phone: z.string().optional(),
  instagramHandle: z.string().optional(),
  companyName: z.string().optional(),
  location: z.string().optional(),
  message: z.string().min(1),
  metadata: z.record(z.string(), z.unknown()).optional(),
  rawPayload: z.record(z.string(), z.unknown()).optional(),
});

export async function POST(
  _req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await context.params;

  const job = await db.deadLetterJob.findUnique({ where: { id } });
  if (!job) {
    return jsonError(404, `Dead-letter job not found: ${id}`);
  }

  if (job.status === DeadLetterStatus.RESOLVED) {
    return NextResponse.json({
      job,
      message: "Dead-letter job is already resolved",
    });
  }

  await db.deadLetterJob.update({
    where: { id: job.id },
    data: {
      status: DeadLetterStatus.RETRIED,
      retryCount: { increment: 1 },
      lastTriedAt: new Date(),
    },
  });

  let result: WorkflowResult;
  const parsedEvent = replayableCanonicalEventSchema.safeParse(job.payload);

  try {
    if (parsedEvent.success) {
      const event: CanonicalLeadEvent = {
        ...parsedEvent.data,
        rawPayload: parsedEvent.data.rawPayload ?? {},
      };
      result = await processLeadEvent(event, { skipIdempotency: true });
    } else if (job.leadId) {
      result = await scoreAndRouteExistingLeadAfterTimeout(job.leadId);
    } else {
      return jsonError(
        422,
        "Dead-letter job payload is missing replayable event fields or leadId",
      );
    }
  } catch (error) {
    const maskedErr = maskTextPii(
      error instanceof Error ? error.message : String(error),
    );
    const failedJob = await db.deadLetterJob.update({
      where: { id: job.id },
      data: {
        status: DeadLetterStatus.RETRIED,
        errorMessage: maskedErr,
      },
    });
    return jsonError(502, `DLQ retry failed: ${maskedErr}`, { job: failedJob });
  }

  if (result.routeTaken === "DLQ_HANDOVER") {
    const retriedJob = await db.deadLetterJob.findUniqueOrThrow({
      where: { id: job.id },
    });
    return NextResponse.json(
      { job: retriedJob, result },
      { status: 502 },
    );
  }

  const resolvedJob = await db.$transaction(async (tx) => {
    const updatedJob = await tx.deadLetterJob.update({
      where: { id: job.id },
      data: { status: DeadLetterStatus.RESOLVED },
    });

    await tx.auditLog.create({
      data: {
        leadId: result.leadId ?? job.leadId ?? null,
        step: AuditStep.DEAD_LETTER,
        decision: "DLQ_RETRY_RESOLVED",
        actionTaken: `jobId=${job.id}; routeTaken=${result.routeTaken}`,
      },
    });

    return updatedJob;
  });

  return NextResponse.json({ job: resolvedJob, result }, { status: 200 });
}
