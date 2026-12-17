import { LeadStatus } from "@prisma/client";
import { z } from "zod";

const DEFAULT_MAX_AUTO_MESSAGES_PER_LEAD = 2;

export interface OutboundGateInput {
  optedOut: boolean;
  status: LeadStatus;
  automatedMessagesCount: number;
  maxAutoMessagesPerLead?: number;
}

export type OutboundGateReason =
  | "LEAD_OPTED_OUT"
  | "LEAD_CLOSED"
  | "MAX_AUTO_MESSAGES_REACHED";

export interface OutboundGateResult {
  allowed: boolean;
  reason?: OutboundGateReason;
  remainingMessages: number;
  limit: number;
}

function resolveLimit(explicitLimit?: number): number {
  if (explicitLimit !== undefined) {
    return Math.max(0, Math.floor(explicitLimit));
  }

  const raw = process.env.MAX_AUTO_MESSAGES_PER_LEAD;
  if (!raw || raw.trim() === "") {
    return DEFAULT_MAX_AUTO_MESSAGES_PER_LEAD;
  }

  return z.coerce
    .number()
    .int()
    .min(0)
    .catch(DEFAULT_MAX_AUTO_MESSAGES_PER_LEAD)
    .parse(raw);
}

export function checkOutboundGate(
  input: OutboundGateInput,
): OutboundGateResult {
  const limit = resolveLimit(input.maxAutoMessagesPerLead);

  if (input.optedOut || input.status === LeadStatus.OPTED_OUT) {
    return {
      allowed: false,
      reason: "LEAD_OPTED_OUT",
      remainingMessages: 0,
      limit,
    };
  }

  if (input.status === LeadStatus.CLOSED) {
    return {
      allowed: false,
      reason: "LEAD_CLOSED",
      remainingMessages: 0,
      limit,
    };
  }

  if (input.automatedMessagesCount >= limit) {
    return {
      allowed: false,
      reason: "MAX_AUTO_MESSAGES_REACHED",
      remainingMessages: 0,
      limit,
    };
  }

  return {
    allowed: true,
    remainingMessages: limit - input.automatedMessagesCount,
    limit,
  };
}
