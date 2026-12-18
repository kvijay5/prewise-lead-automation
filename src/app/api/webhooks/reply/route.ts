import { LeadChannel } from "@prisma/client";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  normalizeEmail,
  normalizeInstagramHandle,
  normalizePhone,
  type CanonicalLeadEvent,
} from "@/core/schemas/canonical-lead";
import { processLeadEvent } from "@/core/workflow";
import { jsonError, parseJsonBody } from "@/lib/api";
import { db } from "@/lib/db";

export const maxDuration = 60;

const replyWebhookSchema = z
  .object({
    leadId: z.string().trim().min(1).optional(),
    channel: z.enum(LeadChannel).optional(),
    email: z.string().trim().optional(),
    phone: z.string().trim().optional(),
    instagramHandle: z.string().trim().optional(),
    externalEventId: z.string().trim().min(1).optional(),
    message: z.string().trim().min(1, "Reply message is required"),
  })
  .refine(
    (data) =>
      Boolean(data.leadId || data.email || data.phone || data.instagramHandle),
    {
      message:
        "Provide leadId or at least one contact identifier (email, phone, or instagramHandle)",
    },
  );

export async function POST(req: Request): Promise<NextResponse> {
  const parsed = await parseJsonBody(req, replyWebhookSchema);
  if (!parsed.ok) return parsed.response;

  const body = parsed.data;
  const existingLead = body.leadId
    ? await db.lead.findUnique({ where: { id: body.leadId } })
    : null;

  if (body.leadId && !existingLead) {
    return jsonError(404, `Lead not found: ${body.leadId}`);
  }

  const email = normalizeEmail(body.email) ?? existingLead?.email ?? undefined;
  const phone = normalizePhone(body.phone) ?? existingLead?.phone ?? undefined;
  const instagramHandle =
    normalizeInstagramHandle(body.instagramHandle) ??
    existingLead?.instagramHandle ??
    undefined;

  const channel =
    body.channel ?? existingLead?.primarySource ?? LeadChannel.EMAIL;

  const senderIdentity =
    email ?? phone ?? instagramHandle ?? existingLead?.id ?? "anonymous";

  const event: CanonicalLeadEvent = {
    channel,
    externalEventId: body.externalEventId,
    senderIdentity,
    fullName: existingLead?.fullName ?? undefined,
    email,
    phone,
    instagramHandle,
    companyName: existingLead?.companyName ?? undefined,
    location: existingLead?.location ?? undefined,
    message: body.message,
    rawPayload: body as unknown as Record<string, unknown>,
  };

  try {
    const result = await processLeadEvent(event);
    const status = result.routeTaken === "IN_PROGRESS" ? 202 : 200;
    return NextResponse.json(result, { status });
  } catch (error) {
    return jsonError(
      500,
      error instanceof Error ? error.message : "Failed to process reply webhook",
    );
  }
}
