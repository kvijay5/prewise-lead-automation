import type { LeadStatus } from "@prisma/client";
import { DashboardClient } from "@/components/DashboardClient";
import type {
  DlqJobRecord,
  HealthSnapshot,
  LeadCounts,
  LeadRecord,
} from "@/components/types";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

const EMPTY_COUNTS: LeadCounts = {
  total: 0,
  needsHumanReview: 0,
  optedOut: 0,
  byScore: { HOT: 0, WARM: 0, COLD: 0, UNSCORED: 0 },
  byStatus: {
    NEW: 0,
    QUALIFYING: 0,
    SCORED: 0,
    FOLLOW_UP_SENT: 0,
    HANDED_OVER: 0,
    CLOSED: 0,
    OPTED_OUT: 0,
  },
};

export default async function HomePage() {
  let initialLeads: LeadRecord[] = [];
  let initialCounts: LeadCounts = EMPTY_COUNTS;
  let initialDlqJobs: DlqJobRecord[] = [];
  let databaseStatus = "disconnected";

  try {
    const [
      leads,
      totalLeads,
      needsHumanReviewCount,
      optedOutCount,
      scoreGroups,
      statusGroups,
      dlqJobs,
    ] = await Promise.all([
      db.lead.findMany({
        orderBy: [{ needsHumanReview: "desc" }, { updatedAt: "desc" }],
        take: 50,
      }),
      db.lead.count(),
      db.lead.count({ where: { needsHumanReview: true } }),
      db.lead.count({ where: { optedOut: true } }),
      db.lead.groupBy({ by: ["score"], _count: { _all: true } }),
      db.lead.groupBy({ by: ["status"], _count: { _all: true } }),
      db.deadLetterJob.findMany({
        orderBy: { createdAt: "desc" },
        take: 50,
        include: {
          lead: {
            select: {
              id: true,
              fullName: true,
              email: true,
              instagramHandle: true,
              status: true,
              score: true,
            },
          },
        },
      }),
    ]);

    databaseStatus = "connected";

    const byScore = { HOT: 0, WARM: 0, COLD: 0, UNSCORED: 0 };
    for (const row of scoreGroups) {
      if (row.score) byScore[row.score] = row._count._all;
      else byScore.UNSCORED = row._count._all;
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

    initialCounts = {
      total: totalLeads,
      needsHumanReview: needsHumanReviewCount,
      optedOut: optedOutCount,
      byScore,
      byStatus,
    };

    initialLeads = leads.map((lead) => ({
      ...lead,
      extractedData: lead.extractedData as LeadRecord["extractedData"],
      signalsUsed: lead.signalsUsed as LeadRecord["signalsUsed"],
      createdAt: lead.createdAt.toISOString(),
      updatedAt: lead.updatedAt.toISOString(),
    }));

    initialDlqJobs = dlqJobs.map((job) => ({
      ...job,
      createdAt: job.createdAt.toISOString(),
      lastTriedAt: job.lastTriedAt ? job.lastTriedAt.toISOString() : null,
    }));
  } catch {
    databaseStatus = "disconnected";
  }

  const initialHealth: HealthSnapshot = {
    status: databaseStatus === "connected" ? "ok" : "degraded",
    database: databaseStatus,
    llmMode: process.env.LLM_MODE?.trim() || "live",
    deliveryMode: process.env.DELIVERY_MODE?.trim() || "simulated",
    promptVersion: process.env.PROMPT_VERSION?.trim() || "v2",
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
  };

  return (
    <DashboardClient
      initialLeads={initialLeads}
      initialCounts={initialCounts}
      initialDlqJobs={initialDlqJobs}
      initialHealth={initialHealth}
    />
  );
}
