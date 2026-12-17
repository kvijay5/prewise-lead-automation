import { AuditStep, LeadScore, LeadStatus } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  assertValidTransition,
  InvalidStateTransitionError,
} from "@/core/state-machine";
import { jsonError, parseJsonBody } from "@/lib/api";
import { db } from "@/lib/db";

const overrideSchema = z.object({
  overrideScore: z.enum(LeadScore),
  newStatus: z.enum(LeadStatus).optional(),
  owner: z.string().trim().min(1).optional(),
  reviewerNote: z.string().trim().optional(),
  reviewedBy: z.string().trim().min(1).default("human-reviewer"),
  clearHandover: z.boolean().optional(),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await context.params;
  const parsed = await parseJsonBody(req, overrideSchema);
  if (!parsed.ok) return parsed.response;

  const existing = await db.lead.findUnique({ where: { id } });
  if (!existing) {
    return jsonError(404, `Lead not found: ${id}`);
  }

  const { overrideScore, newStatus, owner, reviewerNote, reviewedBy, clearHandover } =
    parsed.data;

  const targetStatus = newStatus ?? existing.status;
  if (targetStatus !== existing.status) {
    try {
      assertValidTransition(existing.status, targetStatus);
    } catch (error) {
      if (error instanceof InvalidStateTransitionError) {
        return jsonError(409, error.message, {
          from: error.from,
          to: error.to,
        });
      }
      throw error;
    }
  }

  const updated = await db.$transaction(async (tx) => {
    const feedback = await tx.humanFeedback.create({
      data: {
        leadId: existing.id,
        originalScore: existing.score,
        overrideScore,
        reviewerNote: reviewerNote ?? null,
        reviewedBy,
      },
    });

    const lead = await tx.lead.update({
      where: { id: existing.id },
      data: {
        score: overrideScore,
        status: targetStatus,
        ...(owner !== undefined ? { owner } : {}),
        ...(targetStatus === LeadStatus.OPTED_OUT ? { optedOut: true } : {}),
        ...(clearHandover
          ? { needsHumanReview: false, handoverReason: null }
          : {}),
      },
    });

    await tx.auditLog.create({
      data: {
        leadId: existing.id,
        step: AuditStep.HUMAN_OVERRIDE,
        decision: `OVERRIDE_SCORE:${overrideScore}`,
        actionTaken: [
          `reviewedBy=${reviewedBy}`,
          `status=${existing.status}->${targetStatus}`,
          owner ? `owner=${owner}` : null,
          reviewerNote ? `note=${reviewerNote}` : null,
        ]
          .filter(Boolean)
          .join("; "),
      },
    });

    return { lead, feedback };
  });

  return NextResponse.json(updated, { status: 200 });
}
