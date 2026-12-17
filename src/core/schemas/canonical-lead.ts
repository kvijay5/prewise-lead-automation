import { LeadChannel } from "@prisma/client";
import { z } from "zod";

const emptyToUndefined = (value: unknown): unknown =>
  typeof value === "string" && value.trim() === "" ? undefined : value;

const optionalTrimmedString = z.preprocess(
  emptyToUndefined,
  z.string().trim().min(1).optional(),
);

const optionalEmailInput = z.preprocess(
  (value) => (typeof value === "string" ? value.trim() || undefined : value),
  z.email("Invalid email address").optional(),
);

export function normalizeEmail(value?: string | null): string | undefined {
  const trimmed = value?.trim().toLowerCase();
  return trimmed ? trimmed : undefined;
}

export function normalizePhone(value?: string | null): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;

  const hasPlus = trimmed.startsWith("+");
  const digits = trimmed.replace(/\D/g, "");
  if (!digits) return undefined;

  if (hasPlus) {
    return digits.length >= 7 && digits.length <= 15 ? `+${digits}` : undefined;
  }

  if (digits.startsWith("00") && digits.length > 9) {
    const international = digits.slice(2);
    return international.length <= 15 ? `+${international}` : undefined;
  }

  if (digits.length === 10) {
    return `+91${digits}`;
  }

  if (digits.length === 11 && digits.startsWith("0")) {
    return `+91${digits.slice(1)}`;
  }

  if (digits.length === 12 && digits.startsWith("91")) {
    return `+${digits}`;
  }

  if (digits.length >= 7 && digits.length <= 15) {
    return `+${digits}`;
  }

  return undefined;
}

export function normalizeInstagramHandle(
  value?: string | null,
): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;

  const withoutUrl = trimmed
    .replace(/^https?:\/\/(?:www\.)?instagram\.com\//i, "")
    .split(/[/?#]/)[0];
  const handle = withoutUrl.replace(/^@+/, "").trim().toLowerCase();

  return handle ? `@${handle}` : undefined;
}

const instagramBaseFields = {
  externalEventId: optionalTrimmedString,
  senderId: optionalTrimmedString,
  instagramHandle: optionalTrimmedString,
  fullName: optionalTrimmedString,
  email: optionalEmailInput,
  phone: optionalTrimmedString,
  companyName: optionalTrimmedString,
  location: optionalTrimmedString,
  receivedAt: optionalTrimmedString,
};

export const instagramDmPayloadSchema = z
  .object({
    type: z.literal("dm"),
    ...instagramBaseFields,
    message: z.string().trim().min(1, "DM message is required"),
  })
  .refine((data) => Boolean(data.instagramHandle || data.senderId), {
    message: "Either instagramHandle or senderId is required for dm payloads",
  });

export const instagramCommentPayloadSchema = z
  .object({
    type: z.literal("comment"),
    ...instagramBaseFields,
    postId: optionalTrimmedString,
    commentId: optionalTrimmedString,
    message: z.string().trim().min(1, "Comment message is required"),
  })
  .refine((data) => Boolean(data.instagramHandle || data.senderId), {
    message:
      "Either instagramHandle or senderId is required for comment payloads",
  });

export const instagramLeadFormPayloadSchema = z
  .object({
    type: z.literal("lead_form"),
    ...instagramBaseFields,
    formId: optionalTrimmedString,
    leadgenId: optionalTrimmedString,
    message: optionalTrimmedString,
    answers: z.record(z.string(), z.string()).optional(),
  })
  .refine(
    (data) =>
      Boolean(
        data.email ||
          data.phone ||
          data.instagramHandle ||
          data.senderId ||
          data.message ||
          (data.answers && Object.keys(data.answers).length > 0),
      ),
    {
      message:
        "Instagram lead_form payload must contain contact info, message, or answers",
    },
  );

export const instagramPayloadSchema = z.discriminatedUnion("type", [
  instagramDmPayloadSchema,
  instagramCommentPayloadSchema,
  instagramLeadFormPayloadSchema,
]);

export const websiteFormPayloadSchema = z.object({
  externalEventId: optionalTrimmedString,
  fullName: optionalTrimmedString,
  email: optionalEmailInput,
  phone: optionalTrimmedString,
  instagramHandle: optionalTrimmedString,
  companyName: optionalTrimmedString,
  location: optionalTrimmedString,
  message: z.string().trim().min(1, "Message is required"),
  pageUrl: optionalTrimmedString,
  utmSource: optionalTrimmedString,
  utmCampaign: optionalTrimmedString,
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export type InstagramPayload = z.infer<typeof instagramPayloadSchema>;
export type WebsiteFormPayload = z.infer<typeof websiteFormPayloadSchema>;

export interface CanonicalLeadEvent {
  channel: LeadChannel;
  externalEventId?: string;
  senderIdentity: string;
  fullName?: string;
  email?: string;
  phone?: string;
  instagramHandle?: string;
  companyName?: string;
  location?: string;
  message: string;
  metadata?: Record<string, unknown>;
  rawPayload: Record<string, unknown>;
}

const INSTAGRAM_CHANNEL_MAP: Record<InstagramPayload["type"], LeadChannel> = {
  dm: LeadChannel.INSTAGRAM_DM,
  comment: LeadChannel.INSTAGRAM_COMMENT,
  lead_form: LeadChannel.INSTAGRAM_FORM,
};

function resolveSenderIdentity(fields: {
  email?: string;
  phone?: string;
  instagramHandle?: string;
  senderId?: string;
  fullName?: string;
}): string {
  return (
    fields.email ??
    fields.phone ??
    fields.instagramHandle ??
    fields.senderId?.trim().toLowerCase() ??
    fields.fullName?.trim().toLowerCase() ??
    "anonymous"
  );
}

function buildLeadFormMessage(payload: {
  message?: string;
  answers?: Record<string, string>;
}): string {
  const parts: string[] = [];
  if (payload.message) {
    parts.push(payload.message);
  }
  if (payload.answers) {
    const answerLines = Object.entries(payload.answers)
      .map(([question, answer]) => `${question.trim()}: ${answer.trim()}`)
      .filter((line) => !line.endsWith(":"));
    if (answerLines.length > 0) {
      parts.push(answerLines.join("\n"));
    }
  }
  return parts.join("\n\n").trim() || "Instagram lead form submission";
}

export function normalizeInstagramPayload(input: unknown): CanonicalLeadEvent {
  const parsed = instagramPayloadSchema.parse(input);
  const email = normalizeEmail(parsed.email);
  const phone = normalizePhone(parsed.phone);
  const instagramHandle = normalizeInstagramHandle(parsed.instagramHandle);

  const externalEventId =
    parsed.externalEventId ??
    (parsed.type === "comment"
      ? parsed.commentId
      : parsed.type === "lead_form"
        ? parsed.leadgenId
        : undefined);

  const message =
    parsed.type === "lead_form" ? buildLeadFormMessage(parsed) : parsed.message;

  const metadata: Record<string, unknown> = {};
  if (parsed.senderId) metadata.senderId = parsed.senderId;
  if (parsed.receivedAt) metadata.receivedAt = parsed.receivedAt;
  if (parsed.type === "comment" && parsed.postId) metadata.postId = parsed.postId;
  if (parsed.type === "comment" && parsed.commentId) {
    metadata.commentId = parsed.commentId;
  }
  if (parsed.type === "lead_form") {
    if (parsed.formId) metadata.formId = parsed.formId;
    if (parsed.leadgenId) metadata.leadgenId = parsed.leadgenId;
    if (parsed.answers) metadata.answers = parsed.answers;
  }

  return {
    channel: INSTAGRAM_CHANNEL_MAP[parsed.type],
    externalEventId,
    senderIdentity: resolveSenderIdentity({
      email,
      phone,
      instagramHandle,
      senderId: parsed.senderId,
      fullName: parsed.fullName,
    }),
    fullName: parsed.fullName,
    email,
    phone,
    instagramHandle,
    companyName: parsed.companyName,
    location: parsed.location,
    message,
    metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
    rawPayload: parsed as unknown as Record<string, unknown>,
  };
}

export function normalizeWebsitePayload(input: unknown): CanonicalLeadEvent {
  const parsed = websiteFormPayloadSchema.parse(input);
  const email = normalizeEmail(parsed.email);
  const phone = normalizePhone(parsed.phone);
  const instagramHandle = normalizeInstagramHandle(parsed.instagramHandle);

  const metadata: Record<string, unknown> = { ...parsed.metadata };
  if (parsed.pageUrl) metadata.pageUrl = parsed.pageUrl;
  if (parsed.utmSource) metadata.utmSource = parsed.utmSource;
  if (parsed.utmCampaign) metadata.utmCampaign = parsed.utmCampaign;

  return {
    channel: LeadChannel.WEBSITE_FORM,
    externalEventId: parsed.externalEventId,
    senderIdentity: resolveSenderIdentity({
      email,
      phone,
      instagramHandle,
      fullName: parsed.fullName,
    }),
    fullName: parsed.fullName,
    email,
    phone,
    instagramHandle,
    companyName: parsed.companyName,
    location: parsed.location,
    message: parsed.message,
    metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
    rawPayload: parsed as unknown as Record<string, unknown>,
  };
}
