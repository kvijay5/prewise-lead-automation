import {
  getBookingConfig,
  type BookingChannel,
  type BookingConfig,
} from "@/core/messaging/booking";

export type TemplateId =
  | "clarification-v1"
  | "hot-booking-v1"
  | "hot-booking-confirmed-v1"
  | "warm-followup-v1"
  | "cold-nurture-v1";

export interface RenderedTemplate {
  templateId: TemplateId;
  subject: string;
  body: string;
}

export type TemplateRenderInput =
  | {
      templateId: "clarification-v1";
      fullName?: string | null;
      needSummary?: string | null;
      questions: string[];
    }
  | {
      templateId: "hot-booking-v1";
      fullName?: string | null;
      needSummary?: string | null;
      bookingConfig?: Partial<BookingConfig>;
    }
  | {
      templateId: "hot-booking-confirmed-v1";
      fullName?: string | null;
      bookingSlot: string;
      bookingChannel: BookingChannel;
      bookingConfig?: Partial<BookingConfig>;
    }
  | {
      templateId: "warm-followup-v1";
      fullName?: string | null;
      needSummary?: string | null;
      bookingConfig?: Partial<BookingConfig>;
    }
  | {
      templateId: "cold-nurture-v1";
      fullName?: string | null;
    };

const STOP_OPT_OUT_LINE =
  "Reply STOP anytime if you'd prefer not to receive further messages.";

function greeting(fullName?: string | null): string {
  const firstName = fullName?.trim().split(/\s+/)[0];
  return firstName ? `Hi ${firstName},` : "Hi there,";
}

function resolveBooking(override?: Partial<BookingConfig>): BookingConfig {
  const defaults = getBookingConfig();
  return {
    slots:
      override?.slots && override.slots.length > 0
        ? override.slots
        : defaults.slots,
    meetLink: override?.meetLink?.trim() || defaults.meetLink,
    teamsLink: override?.teamsLink?.trim() || defaults.teamsLink,
  };
}

export function renderConstrainedTemplate(
  input: TemplateRenderInput,
): RenderedTemplate {
  switch (input.templateId) {
    case "clarification-v1": {
      const questions = input.questions
        .map((q) => q.trim())
        .filter(Boolean)
        .slice(0, 2);
      const questionBlock =
        questions.length > 0
          ? questions.map((q, idx) => `${idx + 1}. ${q}`).join("\n")
          : "1. Could you share your project scope, target timeline, and estimated budget range?";

      const needLine = input.needSummary?.trim()
        ? `Thanks for reaching out about ${input.needSummary.trim()}.`
        : "Thanks for reaching out to Prewise.";

      return {
        templateId: "clarification-v1",
        subject: "Quick details to scope your request with Prewise",
        body: [
          greeting(input.fullName),
          "",
          `${needLine} To share the right next step, could you help with ${questions.length === 1 ? "this quick detail" : "these quick details"}?`,
          "",
          questionBlock,
          "",
          STOP_OPT_OUT_LINE,
        ].join("\n"),
      };
    }

    case "hot-booking-v1": {
      const booking = resolveBooking(input.bookingConfig);
      const slotLines = booking.slots
        .map((slot, index) => `${index + 1}. ${slot}`)
        .join("\n");
      const intro = input.needSummary?.trim()
        ? `Thanks for sharing your goals around ${input.needSummary.trim()}.`
        : "Thanks for sharing your project details with Prewise.";

      return {
        templateId: "hot-booking-v1",
        subject: "Let's schedule your Prewise discovery call",
        body: [
          greeting(input.fullName),
          "",
          `${intro} Our engineering team would love to connect for a focused discovery call.`,
          "",
          "Available slots:",
          slotLines,
          "",
          "Preferred video platform (reply with your slot + platform):",
          `- Google Meet: ${booking.meetLink}`,
          `- Microsoft Teams: ${booking.teamsLink}`,
          "",
          STOP_OPT_OUT_LINE,
        ].join("\n"),
      };
    }

    case "hot-booking-confirmed-v1": {
      const booking = resolveBooking(input.bookingConfig);
      const channelLabel =
        input.bookingChannel === "GOOGLE_MEET"
          ? "Google Meet"
          : "Microsoft Teams";
      const link =
        input.bookingChannel === "GOOGLE_MEET"
          ? booking.meetLink
          : booking.teamsLink;

      return {
        templateId: "hot-booking-confirmed-v1",
        subject: `Confirmed: Prewise discovery call (${input.bookingSlot})`,
        body: [
          greeting(input.fullName),
          "",
          `Your Prewise discovery call is confirmed for ${input.bookingSlot} on ${channelLabel}.`,
          "",
          `Join link: ${link}`,
          "",
          "If you need to adjust the time, just reply to this message.",
          "",
          STOP_OPT_OUT_LINE,
        ].join("\n"),
      };
    }

    case "warm-followup-v1": {
      const booking = resolveBooking(input.bookingConfig);
      const topic = input.needSummary?.trim()
        ? `regarding ${input.needSummary.trim()}`
        : "about working with Prewise";

      return {
        templateId: "warm-followup-v1",
        subject: "Next steps on your Prewise inquiry",
        body: [
          greeting(input.fullName),
          "",
          `Thanks again for reaching out ${topic}. Whenever you're ready to move forward with scope, timeline, or budget details, just reply here and we'll line up the right engineering specialist.`,
          "",
          `If you'd prefer a brief intro call, our open windows are: ${booking.slots.join(", ")}.`,
          "",
          STOP_OPT_OUT_LINE,
        ].join("\n"),
      };
    }

    case "cold-nurture-v1": {
      return {
        templateId: "cold-nurture-v1",
        subject: "Thanks for connecting with Prewise",
        body: [
          greeting(input.fullName),
          "",
          "Thank you for contacting Prewise. We specialize in custom software, web, and AI engineering builds, and it sounds like your current needs may not require a full custom engagement right now.",
          "",
          "If your scope, timeline, or project budget evolves in the future, feel free to reply anytime and we'll be glad to revisit.",
          "",
          STOP_OPT_OUT_LINE,
        ].join("\n"),
      };
    }
  }
}
