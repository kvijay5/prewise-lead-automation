try {
  process.loadEnvFile?.();
} catch {
  // .env file is optional when environment variables are injected directly
}

import {
  normalizeInstagramPayload,
  normalizeWebsitePayload,
} from "../src/core/schemas/canonical-lead";
import { processLeadEvent } from "../src/core/workflow";
import { db } from "../src/lib/db";

async function seed() {
  const llmMode =
    process.env.GEMINI_API_KEY?.trim() && process.env.LLM_MODE !== "mock"
      ? "live"
      : "mock";

  const demoEvents = [
    normalizeWebsitePayload({
      externalEventId: "seed-hot-lead-1",
      fullName: "Aarav Mehta",
      email: "aarav@finpulse.example",
      phone: "9876501122",
      companyName: "FinPulse",
      location: "Bangalore",
      message:
        "Hi, I am the founder of FinPulse in Bangalore. We need a custom AI SaaS analytics platform built urgently this month. Our approved budget is INR 3.5L.",
    }),
    normalizeInstagramPayload({
      type: "dm",
      externalEventId: "seed-warm-lead-1",
      instagramHandle: "sneha.ops",
      fullName: "Sneha Kapoor",
      email: "sneha@retailstack.example",
      companyName: "RetailStack",
      message:
        "Hey, looking to build a web dashboard for our ops team in 2 months. Budget is around 1.5L, evaluating vendors right now.",
    }),
    normalizeInstagramPayload({
      type: "dm",
      externalEventId: "seed-cold-lead-1",
      instagramHandle: "rohan.builds",
      fullName: "Rohan Verma",
      email: "rohan.verma@student.example",
      message:
        "Bhai portfolio website bnwana h college project ke liye, budget 10k INR h no rush",
    }),
    normalizeWebsitePayload({
      externalEventId: "seed-legal-threat-1",
      fullName: "Vikram Rao",
      email: "vikram.rao@disputes.example",
      phone: "9811122233",
      companyName: "Rao Logistics",
      message:
        "Your team missed our escalation twice. If this is not resolved today I will instruct my lawyer to serve a legal notice and take legal action in consumer court.",
    }),
  ];

  const results = [];
  for (const event of demoEvents) {
    const result = await processLeadEvent(event, {
      llmMode,
      deliveryMode: "simulated",
    });
    results.push({
      sender: event.senderIdentity,
      channel: event.channel,
      leadId: result.leadId,
      score: result.score,
      status: result.status,
      routeTaken: result.routeTaken,
    });
  }

  console.log("Seed completed:", JSON.stringify(results, null, 2));
}

seed()
  .catch((error) => {
    console.error("Seed failed:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
  });
