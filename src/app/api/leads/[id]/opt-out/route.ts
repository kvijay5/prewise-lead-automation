import { AuditStep, LeadStatus } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  assertValidTransition,
  InvalidStateTransitionError,
} from "@/core/state-machine";
import { jsonError } from "@/lib/api";
import { db } from "@/lib/db";

const optOutBodySchema = z.object({
  reason: z.string().trim().optional(),
  actor: z.string().trim().optional(),
});

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await context.params;

  let bodyData: z.infer<typeof optOutBodySchema> = {};
  const rawText = await req.text();
  if (rawText.trim()) {
    try {
      const parsed = optOutBodySchema.safeParse(JSON.parse(rawText));
      if (!parsed.success) {
        return jsonError(400, "Invalid opt-out payload", z.flattenError(parsed.error));
      }
      bodyData = parsed.data;
    } catch {
      return jsonError(400, "Invalid JSON request body");
    }
  }

  const existing = await db.lead.findUnique({ where: { id } });
  if (!existing) {
    return jsonError(404, `Lead not found: ${id}`);
  }

  if (existing.status !== LeadStatus.OPTED_OUT) {
    try {
      assertValidTransition(existing.status, LeadStatus.OPTED_OUT);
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

  const reason = bodyData.reason ?? "Manual opt-out requested";
  const actor = bodyData.actor ?? "operator";

  const lead = await db.$transaction(async (tx) => {
    const updatedLead = await tx.lead.update({
      where: { id: existing.id },
      data: {
        optedOut: true,
        status: LeadStatus.OPTED_OUT,
        needsHumanReview: false,
        handoverReason: null,
      },
    });

    await tx.auditLog.create({
      data: {
        leadId: existing.id,
        step: AuditStep.OPT_OUT_CHECK,
        decision: "MANUAL_OPT_OUT",
        actionTaken: `actor=${actor}; reason=${reason}`,
      },
    });

    return updatedLead;
  });

  return NextResponse.json({ lead }, { status: 200 });
}
