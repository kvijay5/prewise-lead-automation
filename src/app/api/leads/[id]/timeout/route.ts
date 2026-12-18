import { NextResponse } from "next/server";
import {
  LeadNotFoundError,
  scoreAndRouteExistingLeadAfterTimeout,
} from "@/core/workflow";
import { jsonError } from "@/lib/api";

export const maxDuration = 60;

export async function POST(
  _req: Request,
  context: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await context.params;

  try {
    const result = await scoreAndRouteExistingLeadAfterTimeout(id);
    return NextResponse.json(result, { status: 200 });
  } catch (error) {
    if (error instanceof LeadNotFoundError) {
      return jsonError(404, error.message);
    }
    return jsonError(
      500,
      error instanceof Error
        ? error.message
        : "Failed to execute timeout scoring",
    );
  }
}
