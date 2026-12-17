import { LeadStatus } from "@prisma/client";
import { describe, expect, it } from "vitest";
import {
  ALLOWED_TRANSITIONS,
  assertValidTransition,
  canTransition,
  InvalidStateTransitionError,
} from "@/core/state-machine";

describe("lead status state machine", () => {
  const allStatuses = Object.values(LeadStatus);

  it("allows every transition declared in ALLOWED_TRANSITIONS", () => {
    for (const from of allStatuses) {
      for (const to of ALLOWED_TRANSITIONS[from]) {
        expect(canTransition(from, to)).toBe(true);
        expect(() => assertValidTransition(from, to)).not.toThrow();
      }
    }
  });

  it("blocks invalid shortcuts like NEW -> CLOSED and OPTED_OUT -> FOLLOW_UP_SENT", () => {
    expect(canTransition(LeadStatus.NEW, LeadStatus.CLOSED)).toBe(false);
    expect(() =>
      assertValidTransition(LeadStatus.NEW, LeadStatus.CLOSED),
    ).toThrow(InvalidStateTransitionError);

    expect(
      canTransition(LeadStatus.OPTED_OUT, LeadStatus.FOLLOW_UP_SENT),
    ).toBe(false);
    expect(() =>
      assertValidTransition(LeadStatus.OPTED_OUT, LeadStatus.FOLLOW_UP_SENT),
    ).toThrow(InvalidStateTransitionError);
  });

  it("rejects every transition outside ALLOWED_TRANSITIONS with metadata", () => {
    for (const from of allStatuses) {
      const allowed = new Set(ALLOWED_TRANSITIONS[from]);
      for (const to of allStatuses) {
        if (allowed.has(to)) continue;
        expect(canTransition(from, to)).toBe(false);
        try {
          assertValidTransition(from, to);
          expect.unreachable(`Expected ${from} -> ${to} to throw`);
        } catch (error) {
          expect(error).toBeInstanceOf(InvalidStateTransitionError);
          expect((error as InvalidStateTransitionError).from).toBe(from);
          expect((error as InvalidStateTransitionError).to).toBe(to);
        }
      }
    }
  });
});
