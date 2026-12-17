import { LeadStatus } from "@prisma/client";

export const ALLOWED_TRANSITIONS: Record<LeadStatus, readonly LeadStatus[]> = {
  [LeadStatus.NEW]: [
    LeadStatus.QUALIFYING,
    LeadStatus.SCORED,
    LeadStatus.HANDED_OVER,
    LeadStatus.OPTED_OUT,
  ],
  [LeadStatus.QUALIFYING]: [
    LeadStatus.SCORED,
    LeadStatus.HANDED_OVER,
    LeadStatus.OPTED_OUT,
  ],
  [LeadStatus.SCORED]: [
    LeadStatus.FOLLOW_UP_SENT,
    LeadStatus.HANDED_OVER,
    LeadStatus.OPTED_OUT,
  ],
  [LeadStatus.FOLLOW_UP_SENT]: [
    LeadStatus.SCORED,
    LeadStatus.HANDED_OVER,
    LeadStatus.CLOSED,
    LeadStatus.OPTED_OUT,
  ],
  [LeadStatus.HANDED_OVER]: [
    LeadStatus.SCORED,
    LeadStatus.FOLLOW_UP_SENT,
    LeadStatus.CLOSED,
    LeadStatus.OPTED_OUT,
  ],
  [LeadStatus.CLOSED]: [LeadStatus.OPTED_OUT],
  [LeadStatus.OPTED_OUT]: [],
};

export class InvalidStateTransitionError extends Error {
  readonly from: LeadStatus;
  readonly to: LeadStatus;

  constructor(from: LeadStatus, to: LeadStatus) {
    super(`Invalid lead status transition from ${from} to ${to}`);
    this.name = "InvalidStateTransitionError";
    this.from = from;
    this.to = to;
  }
}

export function canTransition(from: LeadStatus, to: LeadStatus): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function assertValidTransition(from: LeadStatus, to: LeadStatus): void {
  if (!canTransition(from, to)) {
    throw new InvalidStateTransitionError(from, to);
  }
}
