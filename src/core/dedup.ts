import { Lead, LeadStatus, Prisma } from "@prisma/client";
import { db } from "@/lib/db";
import type { DbClient } from "@/core/idempotency";
import type { CanonicalLeadEvent } from "@/core/schemas/canonical-lead";

export type DedupMatchReason =
  | "email"
  | "phone"
  | "instagramHandle"
  | "fullName_companyName";

export interface DedupLeadResult {
  lead: Lead;
  created: boolean;
  matchedBy: DedupMatchReason | null;
}

const MERGEABLE_FIELDS = [
  "fullName",
  "email",
  "phone",
  "instagramHandle",
  "companyName",
  "location",
] as const;

async function findMatchingLead(
  event: CanonicalLeadEvent,
  prismaClient: DbClient,
): Promise<{ lead: Lead; matchedBy: DedupMatchReason } | null> {
  if (event.email) {
    const byEmail = await prismaClient.lead.findFirst({
      where: { email: { equals: event.email, mode: "insensitive" } },
      orderBy: { createdAt: "asc" },
    });
    if (byEmail) return { lead: byEmail, matchedBy: "email" };
  }

  if (event.phone) {
    const byPhone = await prismaClient.lead.findFirst({
      where: { phone: event.phone },
      orderBy: { createdAt: "asc" },
    });
    if (byPhone) return { lead: byPhone, matchedBy: "phone" };
  }

  if (event.instagramHandle) {
    const byHandle = await prismaClient.lead.findFirst({
      where: {
        instagramHandle: { equals: event.instagramHandle, mode: "insensitive" },
      },
      orderBy: { createdAt: "asc" },
    });
    if (byHandle) return { lead: byHandle, matchedBy: "instagramHandle" };
  }

  if (event.fullName && event.companyName) {
    const byNameAndCompany = await prismaClient.lead.findFirst({
      where: {
        fullName: { equals: event.fullName, mode: "insensitive" },
        companyName: { equals: event.companyName, mode: "insensitive" },
      },
      orderBy: { createdAt: "asc" },
    });
    if (byNameAndCompany) {
      return { lead: byNameAndCompany, matchedBy: "fullName_companyName" };
    }
  }

  return null;
}

export async function findOrCreateCanonicalLead(
  event: CanonicalLeadEvent,
  prismaClient: DbClient = db,
): Promise<DedupLeadResult> {
  const match = await findMatchingLead(event, prismaClient);

  if (match) {
    const { lead: existing, matchedBy } = match;
    const updateData: Prisma.LeadUpdateInput = {};

    for (const field of MERGEABLE_FIELDS) {
      const incoming = event[field];
      if (incoming && !existing[field]) {
        updateData[field] = incoming;
      }
    }

    if (!existing.sources.includes(event.channel)) {
      updateData.sources = [...existing.sources, event.channel];
    }

    const lead =
      Object.keys(updateData).length > 0
        ? await prismaClient.lead.update({
            where: { id: existing.id },
            data: updateData,
          })
        : existing;

    return { lead, created: false, matchedBy };
  }

  const lead = await prismaClient.lead.create({
    data: {
      primarySource: event.channel,
      sources: [event.channel],
      fullName: event.fullName ?? null,
      email: event.email ?? null,
      phone: event.phone ?? null,
      instagramHandle: event.instagramHandle ?? null,
      companyName: event.companyName ?? null,
      location: event.location ?? null,
      status: LeadStatus.NEW,
    },
  });

  return { lead, created: true, matchedBy: null };
}
