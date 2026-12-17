import crypto from "node:crypto";
import { DeliveryMode, DeliveryStatus } from "@prisma/client";
import nodemailer, { type Transporter } from "nodemailer";
import { z } from "zod";
import { maskTextPii } from "@/core/guardrails/pii-masker";
import { logger } from "@/lib/logger";

export interface SendOutboundEmailInput {
  to: string;
  subject: string;
  text: string;
  leadId?: string;
  templateId?: string;
  deliveryMode?: "live" | "simulated";
  transporter?: Pick<Transporter, "sendMail">;
}

export interface SendOutboundEmailResult {
  deliveryMode: DeliveryMode;
  deliveryStatus: DeliveryStatus;
  messageId?: string;
  error?: string;
}

function resolveDeliveryMode(
  override?: "live" | "simulated",
): "live" | "simulated" {
  if (override) return override;
  const raw = process.env.DELIVERY_MODE?.trim().toLowerCase();
  return raw === "live" ? "live" : "simulated";
}

function resolveSmtpConfig() {
  const host = process.env.SMTP_HOST?.trim() || "";
  const port = z.coerce.number().int().min(1).max(65535).catch(587).parse(
    process.env.SMTP_PORT,
  );
  const secure = ["true", "1"].includes(
    (process.env.SMTP_SECURE ?? "").trim().toLowerCase(),
  );
  const user = process.env.SMTP_USER?.trim() || undefined;
  const pass = process.env.SMTP_PASS?.trim() || undefined;
  const from =
    process.env.SMTP_FROM?.trim() || "Prewise <noreply@prewise.example>";

  return { host, port, secure, user, pass, from };
}

export async function sendOutboundEmail(
  input: SendOutboundEmailInput,
): Promise<SendOutboundEmailResult> {
  const mode = resolveDeliveryMode(input.deliveryMode);
  const bodyPreview = input.text.slice(0, 140);

  if (mode === "simulated") {
    const messageId = `sim_${crypto.randomUUID()}`;
    logger.info("Simulated outbound email delivery", {
      leadId: input.leadId,
      templateId: input.templateId,
      to: input.to,
      subject: input.subject,
      bodyPreview,
      deliveryMode: DeliveryMode.SIMULATED,
      deliveryStatus: DeliveryStatus.SIMULATED,
      messageId,
    });

    return {
      deliveryMode: DeliveryMode.SIMULATED,
      deliveryStatus: DeliveryStatus.SIMULATED,
      messageId,
    };
  }

  const smtp = resolveSmtpConfig();
  if (!smtp.host && !input.transporter) {
    const error = "SMTP_HOST is not configured for live email delivery";
    logger.error("Live email delivery failed due to missing SMTP_HOST", {
      leadId: input.leadId,
      templateId: input.templateId,
      to: input.to,
      error,
    });

    return {
      deliveryMode: DeliveryMode.LIVE,
      deliveryStatus: DeliveryStatus.FAILED,
      error,
    };
  }

  try {
    const transporter =
      input.transporter ??
      nodemailer.createTransport({
        host: smtp.host,
        port: smtp.port,
        secure: smtp.secure,
        ...(smtp.user && smtp.pass
          ? { auth: { user: smtp.user, pass: smtp.pass } }
          : {}),
      });

    const info = await transporter.sendMail({
      from: smtp.from,
      to: input.to,
      subject: input.subject,
      text: input.text,
    });

    logger.info("Live outbound email delivered", {
      leadId: input.leadId,
      templateId: input.templateId,
      to: input.to,
      subject: input.subject,
      deliveryMode: DeliveryMode.LIVE,
      deliveryStatus: DeliveryStatus.SENT,
      messageId: info.messageId,
    });

    return {
      deliveryMode: DeliveryMode.LIVE,
      deliveryStatus: DeliveryStatus.SENT,
      messageId: info.messageId,
    };
  } catch (err) {
    const maskedError = maskTextPii(
      err instanceof Error ? err.message : String(err),
    );
    logger.error("Live outbound email delivery failed", {
      leadId: input.leadId,
      templateId: input.templateId,
      to: input.to,
      error: maskedError,
    });

    return {
      deliveryMode: DeliveryMode.LIVE,
      deliveryStatus: DeliveryStatus.FAILED,
      error: maskedError,
    };
  }
}
