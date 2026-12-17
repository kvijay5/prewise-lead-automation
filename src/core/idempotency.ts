import crypto from "node:crypto";
import {
  IdempotencyKey,
  IdempotencyStatus,
  LeadChannel,
  Prisma,
  PrismaClient,
} from "@prisma/client";
import { db } from "@/lib/db";
import { toPrismaJson } from "@/lib/json";

export type DbClient = PrismaClient | Prisma.TransactionClient;

export interface BuildIdempotencyKeyInput {
  channel: LeadChannel;
  externalEventId?: string | null;
  senderIdentity: string;
  message: string;
}

export type ClaimIdempotencyResult =
  | { claimed: true; alreadyProcessed: false; record: IdempotencyKey }
  | { claimed: false; alreadyProcessed: boolean; record: IdempotencyKey };

export function buildIdempotencyKey(input: BuildIdempotencyKeyInput): string {
  const externalId = input.externalEventId?.trim();
  if (externalId) {
    return `${input.channel}:${externalId}`;
  }

  const normalizedSender = input.senderIdentity.trim().toLowerCase();
  const normalizedMessage = input.message.trim().replace(/\s+/g, " ").toLowerCase();
  const digest = crypto
    .createHash("sha256")
    .update(`${input.channel}|${normalizedSender}|${normalizedMessage}`)
    .digest("hex");

  return `${input.channel}:sha256:${digest}`;
}

export async function claimIdempotencyKey(
  key: string,
  prismaClient: DbClient = db,
): Promise<ClaimIdempotencyResult> {
  try {
    const record = await prismaClient.idempotencyKey.create({
      data: {
        key,
        status: IdempotencyStatus.PROCESSING,
      },
    });
    return { claimed: true, alreadyProcessed: false, record };
  } catch (error) {
    if (
      !(error instanceof Prisma.PrismaClientKnownRequestError) ||
      error.code !== "P2002"
    ) {
      throw error;
    }
  }

  const existing = await prismaClient.idempotencyKey.findUnique({
    where: { key },
  });

  if (!existing) {
    throw new Error(`Idempotency key collision without existing row: ${key}`);
  }

  if (existing.status === IdempotencyStatus.FAILED) {
    const reclaimed = await prismaClient.idempotencyKey.updateMany({
      where: {
        key,
        status: IdempotencyStatus.FAILED,
      },
      data: {
        status: IdempotencyStatus.PROCESSING,
        responseSnapshot: Prisma.DbNull,
      },
    });

    if (reclaimed.count === 1) {
      const record = await prismaClient.idempotencyKey.findUniqueOrThrow({
        where: { key },
      });
      return { claimed: true, alreadyProcessed: false, record };
    }

    const latest = await prismaClient.idempotencyKey.findUniqueOrThrow({
      where: { key },
    });
    return {
      claimed: false,
      alreadyProcessed: latest.status === IdempotencyStatus.COMPLETED,
      record: latest,
    };
  }

  return {
    claimed: false,
    alreadyProcessed: existing.status === IdempotencyStatus.COMPLETED,
    record: existing,
  };
}

export async function completeIdempotencyKey(
  key: string,
  options: {
    leadId?: string | null;
    responseSnapshot?: unknown;
  } = {},
  prismaClient: DbClient = db,
): Promise<IdempotencyKey> {
  return prismaClient.idempotencyKey.update({
    where: { key },
    data: {
      status: IdempotencyStatus.COMPLETED,
      ...(options.leadId !== undefined ? { leadId: options.leadId } : {}),
      ...(options.responseSnapshot !== undefined
        ? { responseSnapshot: toPrismaJson(options.responseSnapshot) }
        : {}),
    },
  });
}

export async function failIdempotencyKey(
  key: string,
  options: {
    leadId?: string | null;
    responseSnapshot?: unknown;
  } = {},
  prismaClient: DbClient = db,
): Promise<IdempotencyKey> {
  return prismaClient.idempotencyKey.update({
    where: { key },
    data: {
      status: IdempotencyStatus.FAILED,
      ...(options.leadId !== undefined ? { leadId: options.leadId } : {}),
      ...(options.responseSnapshot !== undefined
        ? { responseSnapshot: toPrismaJson(options.responseSnapshot) }
        : {}),
    },
  });
}
