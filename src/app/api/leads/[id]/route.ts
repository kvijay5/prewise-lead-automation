import { NextResponse } from "next/server";
import { jsonError } from "@/lib/api";
import { db } from "@/lib/db";

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await context.params;

  const lead = await db.lead.findUnique({
    where: { id },
    include: {
      messages: { orderBy: { createdAt: "asc" } },
      auditLogs: { orderBy: { createdAt: "desc" } },
      humanFeedbacks: { orderBy: { createdAt: "desc" } },
      deadLetterJobs: { orderBy: { createdAt: "desc" } },
    },
  });

  if (!lead) {
    return jsonError(404, `Lead not found: ${id}`);
  }

  return NextResponse.json({
    lead,
    messages: lead.messages,
    audits: lead.auditLogs,
    feedbacks: lead.humanFeedbacks,
    deadLetterJobs: lead.deadLetterJobs,
  });
}
