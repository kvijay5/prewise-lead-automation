import type {
  AuditStep,
  DeadLetterStatus,
  DeliveryMode,
  DeliveryStatus,
  LeadChannel,
  LeadScore,
  LeadStatus,
  MessageDirection,
} from "@prisma/client";
import type { QualificationOutput } from "@/core/schemas/extraction";

export interface LeadRecord {
  id: string;
  primarySource: LeadChannel;
  sources: LeadChannel[];
  fullName: string | null;
  email: string | null;
  phone: string | null;
  instagramHandle: string | null;
  companyName: string | null;
  location: string | null;
  extractedData: QualificationOutput | Record<string, unknown> | null;
  score: LeadScore | null;
  scoreReason: string | null;
  confidence: number | null;
  signalsUsed: string[] | Record<string, unknown> | null;
  status: LeadStatus;
  owner: string | null;
  automatedMessagesCount: number;
  clarificationRound: number;
  optedOut: boolean;
  needsHumanReview: boolean;
  handoverReason: string | null;
  bookingChannel: string | null;
  bookingSlot: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LeadMessageRecord {
  id: string;
  leadId: string;
  direction: MessageDirection;
  channel: LeadChannel;
  content: string;
  rawPayload: unknown;
  templateId: string | null;
  deliveryMode: DeliveryMode | null;
  deliveryStatus: DeliveryStatus | null;
  createdAt: string;
}

export interface AuditLogRecord {
  id: string;
  leadId: string | null;
  step: AuditStep;
  inputMasked: unknown;
  modelOutput: unknown;
  decision: string | null;
  actionTaken: string | null;
  modelName: string | null;
  promptVersion: string | null;
  latencyMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  estimatedCostUsd: number | null;
  createdAt: string;
}

export interface HumanFeedbackRecord {
  id: string;
  leadId: string;
  originalScore: LeadScore | null;
  overrideScore: LeadScore;
  reviewerNote: string | null;
  reviewedBy: string;
  exportedToEval: boolean;
  createdAt: string;
}

export interface DlqJobRecord {
  id: string;
  leadId: string | null;
  eventKey: string;
  failedStep: AuditStep;
  payload: unknown;
  errorMessage: string;
  retryCount: number;
  status: DeadLetterStatus;
  createdAt: string;
  lastTriedAt: string | null;
  lead?: {
    id: string;
    fullName: string | null;
    email: string | null;
    instagramHandle: string | null;
    status: LeadStatus;
    score: LeadScore | null;
  } | null;
}

export interface LeadCounts {
  total: number;
  needsHumanReview: number;
  optedOut: number;
  byScore: {
    HOT: number;
    WARM: number;
    COLD: number;
    UNSCORED: number;
  };
  byStatus: Record<LeadStatus, number>;
}

export interface LeadDetailResponse {
  lead: LeadRecord;
  messages: LeadMessageRecord[];
  audits: AuditLogRecord[];
  feedbacks: HumanFeedbackRecord[];
  deadLetterJobs: DlqJobRecord[];
}

export interface HealthSnapshot {
  status: string;
  database: string;
  llmMode: string;
  deliveryMode: string;
  promptVersion: string;
  geminiConfigured: boolean;
}
