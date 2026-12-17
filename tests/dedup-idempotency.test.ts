import { LeadChannel } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { buildIdempotencyKey } from "@/core/idempotency";
import { parseBookingReply } from "@/core/messaging/booking";
import {
  normalizeEmail,
  normalizeInstagramHandle,
  normalizeInstagramPayload,
  normalizePhone,
  normalizeWebsitePayload,
} from "@/core/schemas/canonical-lead";

describe("canonical lead normalization", () => {
  it("normalizes email, E.164 phone numbers, and Instagram handles", () => {
    expect(normalizeEmail("  Founder@Prewise.IO ")).toBe("founder@prewise.io");
    expect(normalizePhone("9876543210")).toBe("+919876543210");
    expect(normalizePhone("098765-43210")).toBe("+919876543210");
    expect(normalizePhone("+1 (415) 555-0199")).toBe("+14155550199");
    expect(normalizeInstagramHandle("@@Aarav.Tech")).toBe("@aarav.tech");
    expect(
      normalizeInstagramHandle("https://www.instagram.com/Prewise_AI/?hl=en"),
    ).toBe("@prewise_ai");
  });

  it("normalizes Instagram DM, comment, and lead_form payloads to CanonicalLeadEvent", () => {
    const dm = normalizeInstagramPayload({
      type: "dm",
      instagramHandle: "Priya.Dev",
      phone: "9988776655",
      message: "Need an AI chatbot this month",
    });
    expect(dm.channel).toBe(LeadChannel.INSTAGRAM_DM);
    expect(dm.instagramHandle).toBe("@priya.dev");
    expect(dm.phone).toBe("+919988776655");

    const comment = normalizeInstagramPayload({
      type: "comment",
      commentId: "cmt_42",
      senderId: "ig_user_7",
      message: "Interested in pricing",
    });
    expect(comment.channel).toBe(LeadChannel.INSTAGRAM_COMMENT);
    expect(comment.externalEventId).toBe("cmt_42");
    expect(comment.senderIdentity).toBe("ig_user_7");

    const leadForm = normalizeInstagramPayload({
      type: "lead_form",
      leadgenId: "lg_99",
      email: "OPS@ACME.COM",
      answers: { Project: "CRM Portal", Budget: "2.5L INR" },
    });
    expect(leadForm.channel).toBe(LeadChannel.INSTAGRAM_FORM);
    expect(leadForm.email).toBe("ops@acme.com");
    expect(leadForm.message).toContain("Project: CRM Portal");
  });

  it("normalizes website form payloads cleanly", () => {
    const web = normalizeWebsitePayload({
      externalEventId: "web_100",
      fullName: "Karan Gill",
      email: "  Karan@SaaS.co ",
      phone: "9811122233",
      message: "Looking for custom SaaS engineering",
      utmSource: "google",
    });
    expect(web.channel).toBe(LeadChannel.WEBSITE_FORM);
    expect(web.email).toBe("karan@saas.co");
    expect(web.phone).toBe("+919811122233");
    expect(web.metadata).toEqual({ utmSource: "google" });
  });
});

describe("idempotency key builder", () => {
  it("uses channel + externalEventId when available", () => {
    expect(
      buildIdempotencyKey({
        channel: LeadChannel.INSTAGRAM_DM,
        externalEventId: "evt_123",
        senderIdentity: "@user",
        message: "hi",
      }),
    ).toBe("INSTAGRAM_DM:evt_123");
  });

  it("produces deterministic SHA-256 keys insensitive to spacing/casing", () => {
    const a = buildIdempotencyKey({
      channel: LeadChannel.WEBSITE_FORM,
      senderIdentity: "User@Acme.com",
      message: "Hello   I need   a quote",
    });
    const b = buildIdempotencyKey({
      channel: LeadChannel.WEBSITE_FORM,
      senderIdentity: " user@acme.com ",
      message: "hello i need a quote",
    });
    const differentChannel = buildIdempotencyKey({
      channel: LeadChannel.INSTAGRAM_DM,
      senderIdentity: "user@acme.com",
      message: "hello i need a quote",
    });

    expect(a).toMatch(/^WEBSITE_FORM:sha256:[a-f0-9]{64}$/);
    expect(a).toBe(b);
    expect(a).not.toBe(differentChannel);
  });
});

describe("booking reply parser", () => {
  const slots = ["Tue 10:00 AM", "Wed 2:00 PM", "Thu 4:00 PM"];

  it("detects exact slot and Google Meet preference", () => {
    const parsed = parseBookingReply(
      "Let's lock Wed 2:00 PM on Google Meet please.",
      {
        slots,
        meetLink: "https://meet.google.com/abc-defg-hij",
        teamsLink: "https://teams.microsoft.com/l/meetup-join/demo",
      },
    );
    expect(parsed).toEqual({
      matched: true,
      bookingSlot: "Wed 2:00 PM",
      bookingChannel: "GOOGLE_MEET",
      bookingLink: "https://meet.google.com/abc-defg-hij",
    });
  });

  it("detects shorthand day+time or slot number with MS Teams", () => {
    const shorthand = parseBookingReply("Thu 4pm via Microsoft Teams works", slots);
    expect(shorthand.bookingSlot).toBe("Thu 4:00 PM");
    expect(shorthand.bookingChannel).toBe("MS_TEAMS");

    const byIndex = parseBookingReply("Option 1 on MS Teams, not meet", slots);
    expect(byIndex.bookingSlot).toBe("Tue 10:00 AM");
    expect(byIndex.bookingChannel).toBe("MS_TEAMS");
  });

  it("returns null channel when platform is ambiguous or omitted", () => {
    const parsed = parseBookingReply("Either Google Meet or Teams at Tue 10am", slots);
    expect(parsed.bookingSlot).toBe("Tue 10:00 AM");
    expect(parsed.bookingChannel).toBeNull();
    expect(parsed.bookingLink).toBeNull();
  });
});
