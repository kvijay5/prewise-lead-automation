export type BookingChannel = "GOOGLE_MEET" | "MS_TEAMS";

export interface BookingConfig {
  slots: string[];
  meetLink: string;
  teamsLink: string;
}

export interface BookingReplyParseResult {
  matched: boolean;
  bookingSlot: string | null;
  bookingChannel: BookingChannel | null;
  bookingLink: string | null;
}

const DEFAULT_BOOKING_SLOTS = ["Tue 10:00 AM", "Wed 2:00 PM", "Thu 4:00 PM"];
const DEFAULT_MEET_LINK = "https://meet.google.com/xxx-yyyy-zzz";
const DEFAULT_TEAMS_LINK =
  "https://teams.microsoft.com/l/meetup-join/prewise-demo";

export function getBookingConfig(): BookingConfig {
  const rawSlots = process.env.BOOKING_SLOTS?.trim();
  const slots = rawSlots
    ? rawSlots
        .split(",")
        .map((slot) => slot.trim())
        .filter(Boolean)
    : [...DEFAULT_BOOKING_SLOTS];

  return {
    slots: slots.length > 0 ? slots : [...DEFAULT_BOOKING_SLOTS],
    meetLink: process.env.BOOKING_MEET_LINK?.trim() || DEFAULT_MEET_LINK,
    teamsLink: process.env.BOOKING_TEAMS_LINK?.trim() || DEFAULT_TEAMS_LINK,
  };
}

const DAY_ALIASES: Record<string, RegExp> = {
  mon: /\b(?:mon|monday)\b/i,
  tue: /\b(?:tue|tues|tuesday)\b/i,
  wed: /\b(?:wed|wednesday)\b/i,
  thu: /\b(?:thu|thur|thurs|thursday)\b/i,
  fri: /\b(?:fri|friday)\b/i,
  sat: /\b(?:sat|saturday)\b/i,
  sun: /\b(?:sun|sunday)\b/i,
};

function extractDayKey(text: string): string | null {
  for (const [day, regex] of Object.entries(DAY_ALIASES)) {
    if (regex.test(text)) {
      return day;
    }
  }
  return null;
}

function extractTimeKeys(text: string): string[] {
  const keys = new Set<string>();
  const matches = text.matchAll(
    /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/gi,
  );

  for (const match of matches) {
    const rawHour = Number(match[1]);
    const minute = match[2] ?? "00";
    const meridiem = match[3]?.toLowerCase();
    const hasColon = Boolean(match[2]);

    if (!meridiem && !hasColon) {
      continue;
    }

    if (rawHour > 23 || Number(minute) > 59) {
      continue;
    }

    let hour24 = rawHour;
    if (meridiem === "pm" && rawHour < 12) {
      hour24 = rawHour + 12;
    } else if (meridiem === "am" && rawHour === 12) {
      hour24 = 0;
    }

    keys.add(`${String(hour24).padStart(2, "0")}:${minute}`);
  }

  return [...keys];
}

function detectSlotFromText(text: string, slots: string[]): string | null {
  if (slots.length === 0) return null;

  const lowerText = text.toLowerCase();

  for (const slot of slots) {
    if (lowerText.includes(slot.toLowerCase())) {
      return slot;
    }
  }

  const textDay = extractDayKey(text);
  const textTimes = extractTimeKeys(text);

  if (textDay || textTimes.length > 0) {
    const scored = slots
      .map((slot) => {
        const slotDay = extractDayKey(slot);
        const slotTimes = extractTimeKeys(slot);
        let points = 0;
        if (textDay && slotDay && textDay === slotDay) points += 2;
        if (
          textTimes.length > 0 &&
          slotTimes.some((t) => textTimes.includes(t))
        ) {
          points += 2;
        }
        return { slot, points };
      })
      .filter((entry) => entry.points > 0)
      .sort((a, b) => b.points - a.points);

    if (scored.length === 1) {
      return scored[0].slot;
    }
    if (scored.length > 1 && scored[0].points > scored[1].points) {
      return scored[0].slot;
    }
  }

  const optionMatch =
    /\b(?:slot|option|choice|#)\s*(\d)\b|^\s*(\d)\s*[.)]?\s*$/im.exec(text);
  const numericChoice = optionMatch?.[1] ?? optionMatch?.[2];
  if (numericChoice) {
    const idx = Number(numericChoice) - 1;
    if (idx >= 0 && idx < slots.length) {
      return slots[idx];
    }
  }

  const ordinalMap: Array<[RegExp, number]> = [
    [/\b(?:first|1st)\b/i, 0],
    [/\b(?:second|2nd)\b/i, 1],
    [/\b(?:third|3rd)\b/i, 2],
    [/\b(?:fourth|4th)\b/i, 3],
  ];
  for (const [pattern, idx] of ordinalMap) {
    if (pattern.test(text) && idx < slots.length) {
      return slots[idx];
    }
  }

  return null;
}

function detectChannelPreference(text: string): BookingChannel | null {
  const mentionsMeet = /\b(?:google\s*meet|g[\s-]?meet|meet)\b/i.test(text);
  const mentionsTeams = /\b(?:microsoft\s*teams|ms\s*teams|teams)\b/i.test(text);

  const negatedMeet =
    /\b(?:no|not|skip|avoid)\s+(?:google\s*meet|g[\s-]?meet|meet)\b/i.test(
      text,
    );
  const negatedTeams =
    /\b(?:no|not|skip|avoid)\s+(?:microsoft\s*teams|ms\s*teams|teams)\b/i.test(
      text,
    );

  const wantsMeet = mentionsMeet && !negatedMeet;
  const wantsTeams = mentionsTeams && !negatedTeams;

  if (wantsMeet && !wantsTeams) {
    return "GOOGLE_MEET";
  }
  if (wantsTeams && !wantsMeet) {
    return "MS_TEAMS";
  }

  return null;
}

export function parseBookingReply(
  text: string,
  options?: string[] | Partial<BookingConfig>,
): BookingReplyParseResult {
  const defaults = getBookingConfig();
  const config: BookingConfig = Array.isArray(options)
    ? { ...defaults, slots: options.length > 0 ? options : defaults.slots }
    : {
        slots:
          options?.slots && options.slots.length > 0
            ? options.slots
            : defaults.slots,
        meetLink: options?.meetLink?.trim() || defaults.meetLink,
        teamsLink: options?.teamsLink?.trim() || defaults.teamsLink,
      };

  const bookingSlot = detectSlotFromText(text, config.slots);
  const bookingChannel = detectChannelPreference(text);
  const bookingLink =
    bookingChannel === "GOOGLE_MEET"
      ? config.meetLink
      : bookingChannel === "MS_TEAMS"
        ? config.teamsLink
        : null;

  return {
    matched: Boolean(bookingSlot || bookingChannel),
    bookingSlot,
    bookingChannel,
    bookingLink,
  };
}
