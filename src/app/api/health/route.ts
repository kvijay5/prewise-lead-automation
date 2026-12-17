import { NextResponse } from "next/server";
import { db } from "@/lib/db";

export async function GET(): Promise<NextResponse> {
  const llmMode = process.env.LLM_MODE?.trim() || "live";
  const deliveryMode = process.env.DELIVERY_MODE?.trim() || "simulated";
  const promptVersion = process.env.PROMPT_VERSION?.trim() || "v2";
  const geminiConfigured = Boolean(process.env.GEMINI_API_KEY?.trim());

  try {
    await db.$queryRaw`SELECT 1`;
    return NextResponse.json({
      status: "ok",
      database: "connected",
      llmMode,
      deliveryMode,
      promptVersion,
      geminiConfigured,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    return NextResponse.json(
      {
        status: "degraded",
        database: "disconnected",
        llmMode,
        deliveryMode,
        promptVersion,
        geminiConfigured,
        error: error instanceof Error ? error.message : "Database check failed",
        timestamp: new Date().toISOString(),
      },
      { status: 503 },
    );
  }
}
