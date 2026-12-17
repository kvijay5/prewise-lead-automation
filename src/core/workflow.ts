import crypto from "node:crypto";
import {
  AuditStep,
  DeliveryMode,
  DeliveryStatus,
  IdempotencyStatus,
  Lead,
  LeadChannel,
  LeadMessage,
  LeadScore,
  LeadStatus,
  MessageDirection,
  PrismaClient,
} from "@prisma/client";
import { z } from "zod";
import { findOrCreateCanonicalLead } from "@/core/dedup";
import { enqueueDeadLetter } from "@/core/dlq";
import {
  detectPromptInjection,
  wrapUntrustedLeadText,
} from "@/core/guardrails/injection";
import { maskObjectPii } from "@/core/guardrails/pii-masker";
import { checkOutboundGate } from "@/core/guardrails/rate-limit";
import { screenMessageDeterministically } from "@/core/guardrails/sensitive";
import {
  buildIdempotencyKey,
  claimIdempotencyKey,
  completeIdempotencyKey,
  failIdempotencyKey,
} from "@/core/idempotency";
import { LlmError, type LlmMode } from "@/core/llm/client";
import { getQualifyPrompt, getScorePrompt } from "@/core/llm/prompts/registry";
import {
  renderConstrainedTemplate,
  type RenderedTemplate,
} from "@/core/llm/prompts/templates";
import {
  callStructuredWithRepair,
  type CallStructuredWithRepairOptions,
} from "@/core/llm/repair";
import { parseBookingReply } from "@/core/messaging/booking";
import { sendOutboundEmail } from "@/core/messaging/mailer";
import type { CanonicalLeadEvent } from "@/core/schemas/canonical-lead";
import {
  qualificationJsonSchema,
  qualificationOutputSchema,
  type QualificationOutput,
} from "@/core/schemas/extraction";
import {
  scoringJsonSchema,
  scoringOutputSchema,
  type ScoringOutput,
} from "@/core/schemas/scoring";
import { assertValidTransition, canTransition } from "@/core/state-machine";
import { db } from "@/lib/db";
import { toPrismaJson } from "@/lib/json";
import { logger } from "@/lib/logger";

export type RouteTaken =
  | "DUPLICATE_IGNORED"
  | "IN_PROGRESS"
  | "OPTED_OUT"
  | "HANDED_OVER_SENSITIVE"
  | "HANDED_OVER_BOOKING_CONFIRMED"
  | "CLARIFICATION_SENT"
  | "HANDED_OVER_LOW_CONFIDENCE"
  | "HANDED_OVER_RISK"
  | "HOT_BOOKING_SENT"
  | "WARM_FOLLOWUP_SENT"
  | "COLD_NURTURE_SENT"
  | "OUTBOUND_BLOCKED"
  | "DLQ_HANDOVER";

export interface WorkflowOptions {
  promptVersion?: string;
  primaryModel?: string;
  fallbackModel?: string;
  llmMode?: LlmMode;
  deliveryMode?: "live" | "simulated";
  confidenceHandoverThreshold?: number;
  maxAutoMessagesPerLead?: number;
  simulateNoReplyTimeout?: boolean;
  skipIdempotency?: boolean;
  prismaClient?: PrismaClient;
  generateFn?: CallStructuredWithRepairOptions<never>["generateFn"];
  mailerFn?: typeof sendOutboundEmail;
}

export interface WorkflowResult {
  idempotencyKey?: string;
  leadId?: string;
  status?: LeadStatus;
  score?: LeadScore | null;
  confidence?: number | null;
  owner?: string | null;
  routeTaken: RouteTaken;
  needsHumanReview?: boolean;
  handoverReason?: string | null;
  outboundDelivered?: boolean;
  deliveryStatus?: DeliveryStatus;
  clarifyingQuestions?: string[];
  bookingSlot?: string | null;
  bookingChannel?: string | null;
  deadLetterJobId?: string;
}

export class LeadNotFoundError extends Error {
  readonly leadId: string;

  constructor(leadId: string) {
    super(`Lead not found: ${leadId}`);
    this.name = "LeadNotFoundError";
    this.leadId = leadId;
  }
}

function resolveConfidenceThreshold(override?: number): number {
  if (override !== undefined) return override;
  return z.coerce
    .number()
    .min(0)
    .max(1)
    .catch(0.65)
    .parse(process.env.CONFIDENCE_HANDOVER_THRESHOLD);
}

function resolvePromptVersion(override?: string): string {
  return override?.trim() || process.env.PROMPT_VERSION?.trim() || "v2";
}

function formatConversationThread(messages: LeadMessage[]): string {
  if (messages.length === 0) return "";
  return messages
    .map((m) => `[${m.channel} | ${m.direction}] ${m.content}`)
    .join("\n---\n");
}

function buildFallbackQuestions(qual: QualificationOutput): string[] {
  const questions: string[] = [];
  if (!qual.need.value) {
    questions.push(
      "Could you share a brief overview of what you want to build or automate?",
    );
  }
  if (!qual.budget.value && questions.length < 2) {
    questions.push(
      "Do you have an estimated budget range planned for this project?",
    );
  }
  if (!qual.timeline.value && questions.length < 2) {
    questions.push("What timeline or target launch window are you aiming for?");
  }
  return questions.slice(0, 2);
}

async function writeAuditLog(
  prisma: PrismaClient,
  params: {
    leadId?: string | null;
    step: AuditStep;
    inputMasked?: unknown;
    modelOutput?: unknown;
    decision?: string;
    actionTaken?: string;
    modelName?: string;
    promptVersion?: string;
    latencyMs?: number;
    inputTokens?: number;
    outputTokens?: number;
    estimatedCostUsd?: number;
  },
): Promise<void> {
  await prisma.auditLog.create({
    data: {
      leadId: params.leadId ?? null,
      step: params.step,
      ...(params.inputMasked !== undefined
        ? { inputMasked: toPrismaJson(maskObjectPii(params.inputMasked)) }
        : {}),
      ...(params.modelOutput !== undefined
        ? { modelOutput: toPrismaJson(params.modelOutput) }
        : {}),
      decision: params.decision ?? null,
      actionTaken: params.actionTaken ?? null,
      modelName: params.modelName ?? null,
      promptVersion: params.promptVersion ?? null,
      latencyMs: params.latencyMs ?? null,
      inputTokens: params.inputTokens ?? null,
      outputTokens: params.outputTokens ?? null,
      estimatedCostUsd: params.estimatedCostUsd ?? null,
    },
  });
}

async function transitionToOptedOut(
  prisma: PrismaClient,
  lead: Lead,
  reason: string,
  inputMasked: unknown,
): Promise<Lead> {
  let updated = lead;
  if (lead.status !== LeadStatus.OPTED_OUT) {
    assertValidTransition(lead.status, LeadStatus.OPTED_OUT);
    updated = await prisma.lead.update({
      where: { id: lead.id },
      data: {
        optedOut: true,
        status: LeadStatus.OPTED_OUT,
        needsHumanReview: false,
        handoverReason: null,
      },
    });
  } else if (!lead.optedOut) {
    updated = await prisma.lead.update({
      where: { id: lead.id },
      data: { optedOut: true },
    });
  }

  await writeAuditLog(prisma, {
    leadId: updated.id,
    step: AuditStep.OPT_OUT_CHECK,
    inputMasked,
    decision: "OPT_OUT",
    actionTaken: reason,
  });

  return updated;
}

async function transitionToHandedOver(
  prisma: PrismaClient,
  lead: Lead,
  reason: string,
  options?: {
    owner?: string;
    bookingChannel?: string;
    bookingSlot?: string;
    step?: AuditStep;
    decision?: string;
    inputMasked?: unknown;
  },
): Promise<Lead> {
  const canMove =
    lead.status === LeadStatus.HANDED_OVER ||
    canTransition(lead.status, LeadStatus.HANDED_OVER);

  if (canMove && lead.status !== LeadStatus.HANDED_OVER) {
    assertValidTransition(lead.status, LeadStatus.HANDED_OVER);
  }

  const nextStatus = canMove ? LeadStatus.HANDED_OVER : lead.status;
  const updated = await prisma.lead.update({
    where: { id: lead.id },
    data: {
      status: nextStatus,
      needsHumanReview: true,
      handoverReason: reason,
      ...(options?.owner ? { owner: options.owner } : {}),
      ...(options?.bookingChannel
        ? { bookingChannel: options.bookingChannel }
        : {}),
      ...(options?.bookingSlot ? { bookingSlot: options.bookingSlot } : {}),
    },
  });

  await writeAuditLog(prisma, {
    leadId: updated.id,
    step: options?.step ?? AuditStep.HANDOVER,
    inputMasked: options?.inputMasked,
    decision: options?.decision ?? "HANDOVER",
    actionTaken: reason,
  });

  return updated;
}

type OutboundSendOutcome =
  | {
      status: "DELIVERED";
      deliveryStatus: DeliveryStatus;
      deliveryMode: DeliveryMode;
      channel: LeadChannel;
      messageId?: string;
    }
  | {
      status: "BLOCKED";
      reason: string;
    }
  | {
      status: "FAILED";
      error: string;
      channel: LeadChannel;
    };

async function deliverTemplatedOutbound(
  prisma: PrismaClient,
  lead: Lead,
  rendered: RenderedTemplate,
  options?: WorkflowOptions,
): Promise<OutboundSendOutcome> {
  const gate = checkOutboundGate({
    optedOut: lead.optedOut,
    status: lead.status,
    automatedMessagesCount: lead.automatedMessagesCount,
    maxAutoMessagesPerLead: options?.maxAutoMessagesPerLead,
  });

  if (!gate.allowed) {
    const reason = gate.reason ?? "OUTBOUND_BLOCKED";
    await writeAuditLog(prisma, {
      leadId: lead.id,
      step: AuditStep.DELIVERY,
      decision: "OUTBOUND_BLOCKED",
      actionTaken: `${reason} (count=${lead.automatedMessagesCount}/${gate.limit})`,
    });
    return { status: "BLOCKED", reason };
  }

  const mailer = options?.mailerFn ?? sendOutboundEmail;

  if (lead.email) {
    const result = await mailer({
      to: lead.email,
      subject: rendered.subject,
      text: rendered.body,
      leadId: lead.id,
      templateId: rendered.templateId,
      deliveryMode: options?.deliveryMode,
    });

    await prisma.leadMessage.create({
      data: {
        leadId: lead.id,
        direction: MessageDirection.OUTBOUND,
        channel: LeadChannel.EMAIL,
        content: rendered.body,
        templateId: rendered.templateId,
        deliveryMode: result.deliveryMode,
        deliveryStatus: result.deliveryStatus,
      },
    });

    if (result.deliveryStatus === DeliveryStatus.FAILED) {
      return {
        status: "FAILED",
        error: result.error ?? "Email delivery failed",
        channel: LeadChannel.EMAIL,
      };
    }

    return {
      status: "DELIVERED",
      deliveryStatus: result.deliveryStatus,
      deliveryMode: result.deliveryMode,
      channel: LeadChannel.EMAIL,
      messageId: result.messageId,
    };
  }

  const dmChannel =
    lead.primarySource === LeadChannel.WEBSITE_FORM
      ? LeadChannel.EMAIL
      : LeadChannel.INSTAGRAM_DM;

  const messageId = `sim_dm_${crypto.randomUUID()}`;
  logger.info("Simulated outbound channel message", {
    leadId: lead.id,
    channel: dmChannel,
    templateId: rendered.templateId,
    instagramHandle: lead.instagramHandle,
    messageId,
  });

  await prisma.leadMessage.create({
    data: {
      leadId: lead.id,
      direction: MessageDirection.OUTBOUND,
      channel: dmChannel,
      content: rendered.body,
      templateId: rendered.templateId,
      deliveryMode: DeliveryMode.SIMULATED,
      deliveryStatus: DeliveryStatus.SIMULATED,
    },
  });

  return {
    status: "DELIVERED",
    deliveryStatus: DeliveryStatus.SIMULATED,
    deliveryMode: DeliveryMode.SIMULATED,
    channel: dmChannel,
    messageId,
  };
}

async function handleFailureToDlq(
  prisma: PrismaClient,
  params: {
    lead?: Lead | null;
    eventKey: string;
    failedStep: AuditStep;
    payload: unknown;
    error: unknown;
    idempotencyKey?: string;
  },
): Promise<WorkflowResult> {
  let updatedLead = params.lead ?? null;
  if (updatedLead) {
    const errorMsg =
      params.error instanceof Error
        ? params.error.message
        : String(params.error);
    if (
      updatedLead.status === LeadStatus.HANDED_OVER ||
      canTransition(updatedLead.status, LeadStatus.HANDED_OVER)
    ) {
      if (updatedLead.status !== LeadStatus.HANDED_OVER) {
        assertValidTransition(updatedLead.status, LeadStatus.HANDED_OVER);
      }
      updatedLead = await prisma.lead.update({
        where: { id: updatedLead.id },
        data: {
          status: LeadStatus.HANDED_OVER,
          needsHumanReview: true,
          handoverReason: `DLQ fallback (${params.failedStep}): ${errorMsg}`,
        },
      });
    } else {
      updatedLead = await prisma.lead.update({
        where: { id: updatedLead.id },
        data: {
          needsHumanReview: true,
          handoverReason: `DLQ fallback (${params.failedStep}): ${errorMsg}`,
        },
      });
    }
  }

  const dlq = await enqueueDeadLetter(
    {
      leadId: updatedLead?.id ?? null,
      eventKey: params.eventKey,
      failedStep: params.failedStep,
      payload: params.payload,
      error: params.error,
    },
    prisma,
  );

  const result: WorkflowResult = {
    idempotencyKey: params.idempotencyKey,
    leadId: updatedLead?.id,
    status: updatedLead?.status,
    score: updatedLead?.score,
    confidence: updatedLead?.confidence,
    routeTaken: "DLQ_HANDOVER",
    needsHumanReview: true,
    handoverReason: updatedLead?.handoverReason,
    deadLetterJobId: dlq.job.id,
  };

  if (params.idempotencyKey) {
    await failIdempotencyKey(
      params.idempotencyKey,
      {
        leadId: updatedLead?.id ?? null,
        responseSnapshot: result,
      },
      prisma,
    );
  }

  return result;
}

function applyDeterministicScorePostChecks(
  rawScore: ScoringOutput,
  qual: QualificationOutput,
  options: {
    injectionDetected: boolean;
    noReplyAfterClarification: boolean;
  },
): ScoringOutput {
  const adjusted: ScoringOutput = {
    ...rawScore,
    signals_used: [...rawScore.signals_used],
    rubric_breakdown: { ...rawScore.rubric_breakdown },
  };

  const injectionFlagged =
    options.injectionDetected || qual.safety_flags.injection_attempt;
  const hasExplicitNeed = qual.need.is_explicit && Boolean(qual.need.value);

  if (injectionFlagged && !hasExplicitNeed && adjusted.score === "HOT") {
    adjusted.score = "WARM";
    adjusted.hot_adjacent_risk = true;
    adjusted.confidence = Math.min(adjusted.confidence, 0.55);
    adjusted.reason = `${adjusted.reason} (Capped from HOT: injection detected without explicit need.)`;
  }

  if (options.noReplyAfterClarification) {
    const missingNeed = !qual.need.value;
    const missingBudget = !qual.budget.value;
    const missingTimeline = !qual.timeline.value;

    if (missingNeed || (missingBudget && missingTimeline)) {
      adjusted.score = "COLD";
      adjusted.confidence = Math.min(adjusted.confidence, 0.6);
      adjusted.reason = `${adjusted.reason} (Conservatively capped to COLD after no-reply timeout with incomplete signals.)`;
    } else if ((missingBudget || missingTimeline) && adjusted.score === "HOT") {
      adjusted.score = "WARM";
      adjusted.confidence = Math.min(adjusted.confidence, 0.62);
      adjusted.reason = `${adjusted.reason} (Conservatively capped from HOT after no-reply timeout.)`;
    }
  }

  return adjusted;
}

async function runScoreAndRoute(
  prisma: PrismaClient,
  lead: Lead,
  qualification: QualificationOutput,
  wrappedThread: string,
  context: {
    channel: LeadChannel;
    eventKey: string;
    dlqPayload: unknown;
    injectionDetected: boolean;
    noReplyAfterClarification: boolean;
    idempotencyKey?: string;
    options?: WorkflowOptions;
  },
): Promise<WorkflowResult> {
  const promptVersion = resolvePromptVersion(context.options?.promptVersion);
  const scorePrompt = getScorePrompt(promptVersion);

  let scoredOutput: ScoringOutput;
  let scoreMeta: {
    modelName: string;
    latencyMs: number;
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
  };

  try {
    const res = await callStructuredWithRepair({
      schema: scoringOutputSchema,
      responseJsonSchema: scoringJsonSchema,
      systemInstruction: scorePrompt.systemInstruction,
      prompt: scorePrompt.buildUserPrompt({
        channel: context.channel,
        qualification,
        wrappedMessage: wrappedThread,
        clarificationRound: lead.clarificationRound,
        noReplyAfterClarification: context.noReplyAfterClarification,
        injectionDetected: context.injectionDetected,
      }),
      purpose: "score",
      primaryModel: context.options?.primaryModel,
      fallbackModel: context.options?.fallbackModel,
      mode: context.options?.llmMode,
      generateFn: context.options?.generateFn,
    });
    scoredOutput = applyDeterministicScorePostChecks(res.data, qualification, {
      injectionDetected: context.injectionDetected,
      noReplyAfterClarification: context.noReplyAfterClarification,
    });
    scoreMeta = res;
  } catch (error) {
    return handleFailureToDlq(prisma, {
      lead,
      eventKey: context.eventKey,
      failedStep: AuditStep.SCORE,
      payload: context.dlqPayload,
      error,
      idempotencyKey: context.idempotencyKey,
    });
  }

  if (lead.status !== LeadStatus.SCORED) {
    assertValidTransition(lead.status, LeadStatus.SCORED);
  }

  let currentLead = await prisma.lead.update({
    where: { id: lead.id },
    data: {
      score: scoredOutput.score as LeadScore,
      scoreReason: scoredOutput.reason,
      confidence: scoredOutput.confidence,
      signalsUsed: toPrismaJson(scoredOutput.signals_used),
      status: LeadStatus.SCORED,
    },
  });

  await writeAuditLog(prisma, {
    leadId: currentLead.id,
    step: AuditStep.SCORE,
    inputMasked: {
      qualification,
      noReplyAfterClarification: context.noReplyAfterClarification,
    },
    modelOutput: scoredOutput,
    decision: `SCORED:${scoredOutput.score}`,
    actionTaken: `confidence=${scoredOutput.confidence};hot_adjacent_risk=${scoredOutput.hot_adjacent_risk}`,
    modelName: scoreMeta.modelName,
    promptVersion: scorePrompt.version,
    latencyMs: scoreMeta.latencyMs,
    inputTokens: scoreMeta.inputTokens,
    outputTokens: scoreMeta.outputTokens,
    estimatedCostUsd: scoreMeta.estimatedCostUsd,
  });

  const threshold = resolveConfidenceThreshold(
    context.options?.confidenceHandoverThreshold,
  );
  const lowConfidence = scoredOutput.confidence < threshold;
  const riskyHotAdjacent =
    scoredOutput.hot_adjacent_risk && scoredOutput.confidence < 0.75;

  if (lowConfidence || riskyHotAdjacent) {
    const handoverReason = lowConfidence
      ? `Confidence ${scoredOutput.confidence.toFixed(2)} below handover threshold ${threshold}`
      : `Hot-adjacent risk flagged at confidence ${scoredOutput.confidence.toFixed(2)} (< 0.75)`;

    currentLead = await transitionToHandedOver(
      prisma,
      currentLead,
      handoverReason,
      {
        step: AuditStep.ROUTE,
        decision: lowConfidence ? "ROUTE_LOW_CONFIDENCE" : "ROUTE_RISK",
      },
    );

    const result: WorkflowResult = {
      idempotencyKey: context.idempotencyKey,
      leadId: currentLead.id,
      status: currentLead.status,
      score: currentLead.score,
      confidence: currentLead.confidence,
      routeTaken: lowConfidence
        ? "HANDED_OVER_LOW_CONFIDENCE"
        : "HANDED_OVER_RISK",
      needsHumanReview: true,
      handoverReason,
      outboundDelivered: false,
    };

    if (context.idempotencyKey) {
      await completeIdempotencyKey(
        context.idempotencyKey,
        { leadId: currentLead.id, responseSnapshot: result },
        prisma,
      );
    }

    return result;
  }

  let rendered: RenderedTemplate;
  let routeTaken: RouteTaken;

  if (scoredOutput.score === "HOT") {
    rendered = renderConstrainedTemplate({
      templateId: "hot-booking-v1",
      fullName: currentLead.fullName,
      needSummary: qualification.need.value,
    });
    routeTaken = "HOT_BOOKING_SENT";
  } else if (scoredOutput.score === "WARM") {
    rendered = renderConstrainedTemplate({
      templateId: "warm-followup-v1",
      fullName: currentLead.fullName,
      needSummary: qualification.need.value,
    });
    routeTaken = "WARM_FOLLOWUP_SENT";
  } else {
    rendered = renderConstrainedTemplate({
      templateId: "cold-nurture-v1",
      fullName: currentLead.fullName,
    });
    routeTaken = "COLD_NURTURE_SENT";
  }

  const delivery = await deliverTemplatedOutbound(
    prisma,
    currentLead,
    rendered,
    context.options,
  );

  if (delivery.status === "FAILED") {
    return handleFailureToDlq(prisma, {
      lead: currentLead,
      eventKey: context.eventKey,
      failedStep: AuditStep.DELIVERY,
      payload: context.dlqPayload,
      error: delivery.error,
      idempotencyKey: context.idempotencyKey,
    });
  }

  if (delivery.status === "BLOCKED") {
    const blockedResult: WorkflowResult = {
      idempotencyKey: context.idempotencyKey,
      leadId: currentLead.id,
      status: currentLead.status,
      score: currentLead.score,
      confidence: currentLead.confidence,
      routeTaken: "OUTBOUND_BLOCKED",
      needsHumanReview: currentLead.needsHumanReview,
      outboundDelivered: false,
      deliveryStatus: DeliveryStatus.BLOCKED,
    };

    if (context.idempotencyKey) {
      await completeIdempotencyKey(
        context.idempotencyKey,
        { leadId: currentLead.id, responseSnapshot: blockedResult },
        prisma,
      );
    }

    return blockedResult;
  }

  assertValidTransition(currentLead.status, LeadStatus.FOLLOW_UP_SENT);
  currentLead = await prisma.lead.update({
    where: { id: currentLead.id },
    data: {
      status: LeadStatus.FOLLOW_UP_SENT,
      automatedMessagesCount: { increment: 1 },
    },
  });

  await writeAuditLog(prisma, {
    leadId: currentLead.id,
    step: AuditStep.FOLLOW_UP,
    decision: `SENT:${rendered.templateId}`,
    actionTaken: `channel=${delivery.channel};deliveryStatus=${delivery.deliveryStatus}`,
  });

  const finalResult: WorkflowResult = {
    idempotencyKey: context.idempotencyKey,
    leadId: currentLead.id,
    status: currentLead.status,
    score: currentLead.score,
    confidence: currentLead.confidence,
    routeTaken,
    needsHumanReview: currentLead.needsHumanReview,
    outboundDelivered: true,
    deliveryStatus: delivery.deliveryStatus,
  };

  if (context.idempotencyKey) {
    await completeIdempotencyKey(
      context.idempotencyKey,
      { leadId: currentLead.id, responseSnapshot: finalResult },
      prisma,
    );
  }

  return finalResult;
}

export async function processLeadEvent(
  event: CanonicalLeadEvent,
  options?: WorkflowOptions,
): Promise<WorkflowResult> {
  const prisma = options?.prismaClient ?? db;
  const idempotencyKey = buildIdempotencyKey({
    channel: event.channel,
    externalEventId: event.externalEventId,
    senderIdentity: event.senderIdentity,
    message: event.message,
  });

  if (!options?.skipIdempotency) {
    const claim = await claimIdempotencyKey(idempotencyKey, prisma);
    if (!claim.claimed) {
      if (claim.record.status === IdempotencyStatus.COMPLETED) {
        const snapshot =
          claim.record.responseSnapshot &&
          typeof claim.record.responseSnapshot === "object" &&
          !Array.isArray(claim.record.responseSnapshot)
            ? (claim.record.responseSnapshot as Partial<WorkflowResult>)
            : {};

        return {
          ...snapshot,
          idempotencyKey,
          leadId: claim.record.leadId ?? snapshot.leadId,
          routeTaken: "DUPLICATE_IGNORED",
        };
      }

      return {
        idempotencyKey,
        leadId: claim.record.leadId ?? undefined,
        routeTaken: "IN_PROGRESS",
      };
    }
  }

  const activeKey = options?.skipIdempotency ? undefined : idempotencyKey;
  let lead: Lead | null = null;

  try {
    const dedup = await findOrCreateCanonicalLead(event, prisma);
    lead = dedup.lead;

    await prisma.leadMessage.create({
      data: {
        leadId: lead.id,
        direction: MessageDirection.INBOUND,
        channel: event.channel,
        content: event.message,
        rawPayload: toPrismaJson(event.rawPayload),
      },
    });

    await writeAuditLog(prisma, {
      leadId: lead.id,
      step: dedup.created ? AuditStep.CAPTURE : AuditStep.DEDUP,
      inputMasked: {
        channel: event.channel,
        fullName: event.fullName,
        email: event.email,
        phone: event.phone,
        instagramHandle: event.instagramHandle,
        companyName: event.companyName,
        location: event.location,
        message: event.message,
      },
      decision: dedup.created
        ? "CAPTURE_NEW_LEAD"
        : `DEDUP_MATCHED:${dedup.matchedBy}`,
      actionTaken: dedup.created
        ? `CREATED:${event.channel}`
        : `MERGED:${event.channel}`,
    });

    const injectionCheck = detectPromptInjection(event.message);
    if (injectionCheck.detected) {
      await writeAuditLog(prisma, {
        leadId: lead.id,
        step: AuditStep.INJECTION_CHECK,
        inputMasked: { message: event.message },
        decision: "PROMPT_INJECTION_DETECTED",
        actionTaken: injectionCheck.matchedPatterns.join(", "),
      });
    }

    const sensitive = screenMessageDeterministically(event.message);
    if (sensitive.isOptOut || lead.optedOut || lead.status === LeadStatus.OPTED_OUT) {
      const optOutReason = sensitive.isOptOut
        ? sensitive.matchedTerms.join(", ")
        : "Lead previously opted out";
      lead = await transitionToOptedOut(prisma, lead, optOutReason, {
        message: event.message,
      });

      const optOutResult: WorkflowResult = {
        idempotencyKey: activeKey,
        leadId: lead.id,
        status: lead.status,
        score: lead.score,
        confidence: lead.confidence,
        routeTaken: "OPTED_OUT",
        outboundDelivered: false,
      };
      if (activeKey) {
        await completeIdempotencyKey(
          activeKey,
          { leadId: lead.id, responseSnapshot: optOutResult },
          prisma,
        );
      }
      return optOutResult;
    }

    if (sensitive.requiresHandover) {
      const handoverReason =
        sensitive.reason ??
        `Sensitive content detected: ${sensitive.flags.join(", ")}`;
      lead = await transitionToHandedOver(prisma, lead, handoverReason, {
        step: AuditStep.HANDOVER,
        decision: `SENSITIVE:${sensitive.flags.join(",")}`,
        inputMasked: { message: event.message },
      });

      const sensitiveResult: WorkflowResult = {
        idempotencyKey: activeKey,
        leadId: lead.id,
        status: lead.status,
        score: lead.score,
        confidence: lead.confidence,
        routeTaken: "HANDED_OVER_SENSITIVE",
        needsHumanReview: true,
        handoverReason,
        outboundDelivered: false,
      };
      if (activeKey) {
        await completeIdempotencyKey(
          activeKey,
          { leadId: lead.id, responseSnapshot: sensitiveResult },
          prisma,
        );
      }
      return sensitiveResult;
    }

    if (
      lead.score === LeadScore.HOT &&
      lead.status === LeadStatus.FOLLOW_UP_SENT
    ) {
      const booking = parseBookingReply(event.message);
      if (booking.bookingSlot && booking.bookingChannel) {
        const rendered = renderConstrainedTemplate({
          templateId: "hot-booking-confirmed-v1",
          fullName: lead.fullName,
          bookingSlot: booking.bookingSlot,
          bookingChannel: booking.bookingChannel,
        });

        const delivery = await deliverTemplatedOutbound(
          prisma,
          lead,
          rendered,
          options,
        );

        if (delivery.status === "FAILED") {
          return handleFailureToDlq(prisma, {
            lead,
            eventKey: idempotencyKey,
            failedStep: AuditStep.DELIVERY,
            payload: event,
            error: delivery.error,
            idempotencyKey: activeKey,
          });
        }

        if (delivery.status === "BLOCKED") {
          const blockedResult: WorkflowResult = {
            idempotencyKey: activeKey,
            leadId: lead.id,
            status: lead.status,
            score: lead.score,
            confidence: lead.confidence,
            routeTaken: "OUTBOUND_BLOCKED",
            outboundDelivered: false,
            deliveryStatus: DeliveryStatus.BLOCKED,
          };
          if (activeKey) {
            await completeIdempotencyKey(
              activeKey,
              { leadId: lead.id, responseSnapshot: blockedResult },
              prisma,
            );
          }
          return blockedResult;
        }

        lead = await prisma.lead.update({
          where: { id: lead.id },
          data: { automatedMessagesCount: { increment: 1 } },
        });

        const reason = `Booking confirmed: ${booking.bookingSlot} (${booking.bookingChannel})`;
        lead = await transitionToHandedOver(prisma, lead, reason, {
          owner: "solutions-engineer",
          bookingChannel: booking.bookingChannel,
          bookingSlot: booking.bookingSlot,
          step: AuditStep.BOOKING,
          decision: "BOOKING_CONFIRMED",
          inputMasked: { message: event.message },
        });

        const bookedResult: WorkflowResult = {
          idempotencyKey: activeKey,
          leadId: lead.id,
          status: lead.status,
          score: lead.score,
          confidence: lead.confidence,
          owner: lead.owner,
          routeTaken: "HANDED_OVER_BOOKING_CONFIRMED",
          needsHumanReview: true,
          handoverReason: reason,
          outboundDelivered: true,
          deliveryStatus: delivery.deliveryStatus,
          bookingSlot: booking.bookingSlot,
          bookingChannel: booking.bookingChannel,
        };
        if (activeKey) {
          await completeIdempotencyKey(
            activeKey,
            { leadId: lead.id, responseSnapshot: bookedResult },
            prisma,
          );
        }
        return bookedResult;
      }
    }

    const thread = await prisma.leadMessage.findMany({
      where: { leadId: lead.id },
      orderBy: { createdAt: "asc" },
    });
    const combinedText = formatConversationThread(thread);
    const wrappedThread = wrapUntrustedLeadText(combinedText);
    const threadInjection =
      injectionCheck.detected || detectPromptInjection(combinedText).detected;

    const promptVersion = resolvePromptVersion(options?.promptVersion);
    const qualifyPrompt = getQualifyPrompt(promptVersion);

    let qualification: QualificationOutput;
    let qualifyMeta: {
      modelName: string;
      latencyMs: number;
      inputTokens: number;
      outputTokens: number;
      estimatedCostUsd: number;
    };

    try {
      const qualRes = await callStructuredWithRepair({
        schema: qualificationOutputSchema,
        responseJsonSchema: qualificationJsonSchema,
        systemInstruction: qualifyPrompt.systemInstruction,
        prompt: qualifyPrompt.buildUserPrompt({
          channel: event.channel,
          wrappedMessage: wrappedThread,
          knownLead: {
            fullName: lead.fullName,
            email: lead.email,
            phone: lead.phone,
            instagramHandle: lead.instagramHandle,
            companyName: lead.companyName,
            location: lead.location,
          },
          clarificationRound: lead.clarificationRound,
          noReplyAfterClarification: Boolean(options?.simulateNoReplyTimeout),
          previousExtracted: lead.extractedData,
        }),
        purpose: "qualify",
        primaryModel: options?.primaryModel,
        fallbackModel: options?.fallbackModel,
        mode: options?.llmMode,
        generateFn: options?.generateFn,
      });
      qualification = qualRes.data;
      qualifyMeta = qualRes;
    } catch (error) {
      return handleFailureToDlq(prisma, {
        lead,
        eventKey: idempotencyKey,
        failedStep: AuditStep.EXTRACT,
        payload: event,
        error,
        idempotencyKey: activeKey,
      });
    }

    lead = await prisma.lead.update({
      where: { id: lead.id },
      data: {
        extractedData: toPrismaJson(qualification),
        ...(!lead.location && qualification.company_location.value
          ? { location: qualification.company_location.value }
          : {}),
      },
    });

    await writeAuditLog(prisma, {
      leadId: lead.id,
      step: AuditStep.EXTRACT,
      inputMasked: {
        channel: event.channel,
        clarificationRound: lead.clarificationRound,
        message: combinedText,
      },
      modelOutput: qualification,
      decision: "QUALIFICATION_EXTRACTED",
      actionTaken: `missing=${qualification.missing_critical_fields.join(",") || "none"}`,
      modelName: qualifyMeta.modelName,
      promptVersion: qualifyPrompt.version,
      latencyMs: qualifyMeta.latencyMs,
      inputTokens: qualifyMeta.inputTokens,
      outputTokens: qualifyMeta.outputTokens,
      estimatedCostUsd: qualifyMeta.estimatedCostUsd,
    });

    if (qualification.safety_flags.opt_out) {
      lead = await transitionToOptedOut(
        prisma,
        lead,
        "LLM safety flag: opt_out",
        { message: event.message },
      );

      const llmOptOutResult: WorkflowResult = {
        idempotencyKey: activeKey,
        leadId: lead.id,
        status: lead.status,
        score: lead.score,
        confidence: lead.confidence,
        routeTaken: "OPTED_OUT",
        outboundDelivered: false,
      };
      if (activeKey) {
        await completeIdempotencyKey(
          activeKey,
          { leadId: lead.id, responseSnapshot: llmOptOutResult },
          prisma,
        );
      }
      return llmOptOutResult;
    }

    const llmSensitiveFlags = (
      ["complaint", "legal_threat", "abuse", "human_requested"] as const
    ).filter((flag) => qualification.safety_flags[flag]);

    if (llmSensitiveFlags.length > 0) {
      const reason = `LLM safety escalation: ${llmSensitiveFlags.join(", ")}`;
      lead = await transitionToHandedOver(prisma, lead, reason, {
        step: AuditStep.HANDOVER,
        decision: `LLM_SENSITIVE:${llmSensitiveFlags.join(",")}`,
        inputMasked: { message: event.message },
      });

      const llmSensitiveResult: WorkflowResult = {
        idempotencyKey: activeKey,
        leadId: lead.id,
        status: lead.status,
        score: lead.score,
        confidence: lead.confidence,
        routeTaken: "HANDED_OVER_SENSITIVE",
        needsHumanReview: true,
        handoverReason: reason,
        outboundDelivered: false,
      };
      if (activeKey) {
        await completeIdempotencyKey(
          activeKey,
          { leadId: lead.id, responseSnapshot: llmSensitiveResult },
          prisma,
        );
      }
      return llmSensitiveResult;
    }

    const missingNeed = !qualification.need.value;
    const missingBudgetAndTimeline =
      !qualification.budget.value && !qualification.timeline.value;

    if (
      (missingNeed || missingBudgetAndTimeline) &&
      lead.clarificationRound === 0 &&
      !options?.simulateNoReplyTimeout &&
      lead.status === LeadStatus.NEW
    ) {
      const questions =
        qualification.clarifying_questions.length > 0
          ? qualification.clarifying_questions.slice(0, 2)
          : buildFallbackQuestions(qualification);

      const rendered = renderConstrainedTemplate({
        templateId: "clarification-v1",
        fullName: lead.fullName,
        needSummary: qualification.need.value,
        questions,
      });

      const delivery = await deliverTemplatedOutbound(
        prisma,
        lead,
        rendered,
        options,
      );

      if (delivery.status === "FAILED") {
        return handleFailureToDlq(prisma, {
          lead,
          eventKey: idempotencyKey,
          failedStep: AuditStep.DELIVERY,
          payload: event,
          error: delivery.error,
          idempotencyKey: activeKey,
        });
      }

      if (delivery.status === "BLOCKED") {
        const blockedResult: WorkflowResult = {
          idempotencyKey: activeKey,
          leadId: lead.id,
          status: lead.status,
          routeTaken: "OUTBOUND_BLOCKED",
          outboundDelivered: false,
          deliveryStatus: DeliveryStatus.BLOCKED,
        };
        if (activeKey) {
          await completeIdempotencyKey(
            activeKey,
            { leadId: lead.id, responseSnapshot: blockedResult },
            prisma,
          );
        }
        return blockedResult;
      }

      assertValidTransition(lead.status, LeadStatus.QUALIFYING);
      lead = await prisma.lead.update({
        where: { id: lead.id },
        data: {
          status: LeadStatus.QUALIFYING,
          clarificationRound: { increment: 1 },
          automatedMessagesCount: { increment: 1 },
        },
      });

      await writeAuditLog(prisma, {
        leadId: lead.id,
        step: AuditStep.CLARIFY,
        decision: "CLARIFICATION_SENT",
        actionTaken: questions.join(" | "),
      });

      const clarifyResult: WorkflowResult = {
        idempotencyKey: activeKey,
        leadId: lead.id,
        status: lead.status,
        score: lead.score,
        confidence: lead.confidence,
        routeTaken: "CLARIFICATION_SENT",
        outboundDelivered: true,
        deliveryStatus: delivery.deliveryStatus,
        clarifyingQuestions: questions,
      };
      if (activeKey) {
        await completeIdempotencyKey(
          activeKey,
          { leadId: lead.id, responseSnapshot: clarifyResult },
          prisma,
        );
      }
      return clarifyResult;
    }

    return await runScoreAndRoute(prisma, lead, qualification, wrappedThread, {
      channel: event.channel,
      eventKey: idempotencyKey,
      dlqPayload: event,
      injectionDetected: threadInjection,
      noReplyAfterClarification: Boolean(options?.simulateNoReplyTimeout),
      idempotencyKey: activeKey,
      options,
    });
  } catch (error) {
    if (error instanceof LlmError || !lead) {
      return handleFailureToDlq(prisma, {
        lead,
        eventKey: idempotencyKey,
        failedStep: AuditStep.INGEST,
        payload: event,
        error,
        idempotencyKey: activeKey,
      });
    }

    return handleFailureToDlq(prisma, {
      lead,
      eventKey: idempotencyKey,
      failedStep: AuditStep.ROUTE,
      payload: event,
      error,
      idempotencyKey: activeKey,
    });
  }
}

export async function scoreAndRouteExistingLeadAfterTimeout(
  leadId: string,
  options?: WorkflowOptions,
): Promise<WorkflowResult> {
  const prisma = options?.prismaClient ?? db;
  const leadRecord = await prisma.lead.findUnique({
    where: { id: leadId },
    include: { messages: { orderBy: { createdAt: "asc" } } },
  });

  if (!leadRecord) {
    throw new LeadNotFoundError(leadId);
  }

  let lead: Lead = leadRecord;
  if (lead.optedOut || lead.status === LeadStatus.OPTED_OUT) {
    return {
      leadId: lead.id,
      status: lead.status,
      score: lead.score,
      confidence: lead.confidence,
      routeTaken: "OPTED_OUT",
      outboundDelivered: false,
    };
  }

  if (lead.status === LeadStatus.CLOSED) {
    return {
      leadId: lead.id,
      status: lead.status,
      score: lead.score,
      confidence: lead.confidence,
      routeTaken: "OUTBOUND_BLOCKED",
      outboundDelivered: false,
    };
  }

  const combinedText =
    formatConversationThread(leadRecord.messages) ||
    "No inbound messages recorded prior to clarification timeout.";
  const wrappedThread = wrapUntrustedLeadText(combinedText);
  const injectionDetected = detectPromptInjection(combinedText).detected;
  const eventKey = `TIMEOUT:${lead.id}:round-${lead.clarificationRound}`;

  const promptVersion = resolvePromptVersion(options?.promptVersion);
  const qualifyPrompt = getQualifyPrompt(promptVersion);

  let qualification: QualificationOutput;
  let qualifyMeta: {
    modelName: string;
    latencyMs: number;
    inputTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
  };

  try {
    const qualRes = await callStructuredWithRepair({
      schema: qualificationOutputSchema,
      responseJsonSchema: qualificationJsonSchema,
      systemInstruction: qualifyPrompt.systemInstruction,
      prompt: qualifyPrompt.buildUserPrompt({
        channel: lead.primarySource,
        wrappedMessage: wrappedThread,
        knownLead: {
          fullName: lead.fullName,
          email: lead.email,
          phone: lead.phone,
          instagramHandle: lead.instagramHandle,
          companyName: lead.companyName,
          location: lead.location,
        },
        clarificationRound: lead.clarificationRound,
        noReplyAfterClarification: true,
        previousExtracted: lead.extractedData,
      }),
      purpose: "qualify",
      primaryModel: options?.primaryModel,
      fallbackModel: options?.fallbackModel,
      mode: options?.llmMode,
      generateFn: options?.generateFn,
    });
    qualification = qualRes.data;
    qualifyMeta = qualRes;
  } catch (error) {
    return handleFailureToDlq(prisma, {
      lead,
      eventKey,
      failedStep: AuditStep.EXTRACT,
      payload: { leadId: lead.id, trigger: "NO_REPLY_AFTER_CLARIFICATION" },
      error,
    });
  }

  lead = await prisma.lead.update({
    where: { id: lead.id },
    data: { extractedData: toPrismaJson(qualification) },
  });

  await writeAuditLog(prisma, {
    leadId: lead.id,
    step: AuditStep.EXTRACT,
    inputMasked: { trigger: "NO_REPLY_AFTER_CLARIFICATION", message: combinedText },
    modelOutput: qualification,
    decision: "NO_REPLY_AFTER_CLARIFICATION",
    actionTaken: `missing=${qualification.missing_critical_fields.join(",") || "none"}`,
    modelName: qualifyMeta.modelName,
    promptVersion: qualifyPrompt.version,
    latencyMs: qualifyMeta.latencyMs,
    inputTokens: qualifyMeta.inputTokens,
    outputTokens: qualifyMeta.outputTokens,
    estimatedCostUsd: qualifyMeta.estimatedCostUsd,
  });

  return runScoreAndRoute(prisma, lead, qualification, wrappedThread, {
    channel: lead.primarySource,
    eventKey,
    dlqPayload: { leadId: lead.id, trigger: "NO_REPLY_AFTER_CLARIFICATION" },
    injectionDetected,
    noReplyAfterClarification: true,
    options,
  });
}
