import { LeadScore, LeadStatus, Prisma } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { jsonError } from "@/lib/api";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

const leadsQuerySchema = z.object({
  score: z.enum(LeadScore).optional(),
  status: z.enum(LeadStatus).optional(),
  handover: z.enum(["true", "false"]).optional(),
  q: z.string().trim().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export async function GET(req: NextRequest): Promise<NextResponse> {
  const sp = req.nextUrl.searchParams;
  const parsed = leadsQuerySchema.safeParse({
    score: sp.get("score") || undefined,
    status: sp.get("status") || undefined,
    handover: sp.get("handover") || undefined,
    q: sp.get("q") || undefined,
    limit: sp.get("limit") || undefined,
    offset: sp.get("offset") || undefined,
  });

  if (!parsed.success) {
    return jsonError(400, "Invalid query parameters", z.flattenError(parsed.error));
  }

  const { score, status, handover, q, limit, offset } = parsed.data;
  const where: Prisma.LeadWhereInput = {};

  if (score) where.score = score;
  if (status) where.status = status;
  if (handover === "true") where.needsHumanReview = true;
  if (handover === "false") where.needsHumanReview = false;

  if (q) {
    where.OR = [
      { fullName: { contains: q, mode: "insensitive" } },
      { email: { contains: q, mode: "insensitive" } },
      { phone: { contains: q, mode: "insensitive" } },
      { instagramHandle: { contains: q, mode: "insensitive" } },
      { companyName: { contains: q, mode: "insensitive" } },
      { location: { contains: q, mode: "insensitive" } },
    ];
  }

  const [
    leads,
    filteredTotal,
    totalLeads,
    needsHumanReviewCount,
    optedOutCount,
    scoreGroups,
    statusGroups,
  ] = await Promise.all([
    db.lead.findMany({
      where,
      orderBy: [{ needsHumanReview: "desc" }, { updatedAt: "desc" }],
      take: limit,
      skip: offset,
    }),
    db.lead.count({ where }),
    db.lead.count(),
    db.lead.count({ where: { needsHumanReview: true } }),
    db.lead.count({ where: { optedOut: true } }),
    db.lead.groupBy({ by: ["score"], _count: { _all: true } }),
    db.lead.groupBy({ by: ["status"], _count: { _all: true } }),
  ]);

  const byScore = {
    HOT: 0,
    WARM: 0,
    COLD: 0,
    UNSCORED: 0,
  };
  for (const row of scoreGroups) {
    if (row.score) {
      byScore[row.score] = row._count._all;
    } else {
      byScore.UNSCORED = row._count._all;
    }
  }

  const byStatus: Record<LeadStatus, number> = {
    NEW: 0,
    QUALIFYING: 0,
    SCORED: 0,
    FOLLOW_UP_SENT: 0,
    HANDED_OVER: 0,
    CLOSED: 0,
    OPTED_OUT: 0,
  };
  for (const row of statusGroups) {
    byStatus[row.status] = row._count._all;
  }

  return NextResponse.json({
    leads,
    pagination: {
      total: filteredTotal,
      limit,
      offset,
    },
    counts: {
      total: totalLeads,
      needsHumanReview: needsHumanReviewCount,
      optedOut: optedOutCount,
      byScore,
      byStatus,
    },
  });
}
