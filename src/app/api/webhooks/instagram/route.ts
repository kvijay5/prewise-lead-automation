import { NextResponse } from "next/server";
import { z } from "zod";
import { normalizeInstagramPayload } from "@/core/schemas/canonical-lead";
import { processLeadEvent } from "@/core/workflow";
import { jsonError, readJsonBody } from "@/lib/api";

export const maxDuration = 60;

export async function POST(req: Request): Promise<NextResponse> {
  const raw = await readJsonBody(req);
  if (!raw.ok) return raw.response;

  try {
    const event = normalizeInstagramPayload(raw.data);
    const result = await processLeadEvent(event);
    const status = result.routeTaken === "IN_PROGRESS" ? 202 : 200;
    return NextResponse.json(result, { status });
  } catch (error) {
    if (error instanceof z.ZodError) {
      return jsonError(400, "Invalid Instagram payload", z.flattenError(error));
    }
    return jsonError(
      500,
      error instanceof Error ? error.message : "Failed to process Instagram webhook",
    );
  }
}
