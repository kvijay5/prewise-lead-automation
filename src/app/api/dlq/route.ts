import { DeadLetterStatus } from "@prisma/client";
import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { jsonError } from "@/lib/api";
import { db } from "@/lib/db";

const dlqQuerySchema = z.object({
  status: z.enum(DeadLetterStatus).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export async function GET(req: NextRequest): Promise<NextResponse> {
  const sp = req.nextUrl.searchParams;
  const parsed = dlqQuerySchema.safeParse({
    status: sp.get("status") || undefined,
    limit: sp.get("limit") || undefined,
  });

  if (!parsed.success) {
    return jsonError(400, "Invalid DLQ query parameters", z.flattenError(parsed.error));
  }

  const jobs = await db.deadLetterJob.findMany({
    where: parsed.data.status ? { status: parsed.data.status } : undefined,
    orderBy: { createdAt: "desc" },
    take: parsed.data.limit,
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
  });

  return NextResponse.json({ jobs });
}
