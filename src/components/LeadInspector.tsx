"use client";

import { useCallback, useEffect, useState } from "react";
import type { LeadScore, LeadStatus } from "@prisma/client";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  MessageSquare,
  Send,
  Terminal,
  X,
} from "lucide-react";
import type { QualificationOutput } from "@/core/schemas/extraction";
import type { LeadDetailResponse } from "@/components/types";

interface LeadInspectorProps {
  leadId: string | null;
  onClose: () => void;
  onMutated: () => Promise<void> | void;
}

const CLIENT_ALLOWED_TRANSITIONS: Record<LeadStatus, readonly LeadStatus[]> = {
  NEW: ["QUALIFYING", "SCORED", "HANDED_OVER", "OPTED_OUT"],
  QUALIFYING: ["SCORED", "HANDED_OVER", "OPTED_OUT"],
  SCORED: ["FOLLOW_UP_SENT", "HANDED_OVER", "OPTED_OUT"],
  FOLLOW_UP_SENT: ["SCORED", "HANDED_OVER", "CLOSED", "OPTED_OUT"],
  HANDED_OVER: ["SCORED", "FOLLOW_UP_SENT", "CLOSED", "OPTED_OUT"],
  CLOSED: ["OPTED_OUT"],
  OPTED_OUT: [],
};

const EXTRACTION_FIELDS = [
  { key: "need", label: "Need" },
  { key: "budget", label: "Budget" },
  { key: "timeline", label: "Timeline" },
  { key: "decision_maker", label: "Decision Maker" },
  { key: "company_location", label: "Location" },
  { key: "contact", label: "Contact" },
] as const;

function scoreBadgeStyle(score: LeadScore | null): string {
  if (score === "HOT") {
    return "border-[#FF4500] bg-[#FF4500] text-white";
  }
  if (score === "WARM") {
    return "border-[#0026FF] bg-[#0026FF] text-white";
  }
  if (score === "COLD") {
    return "border-[#141414] bg-[#F5F3EE] text-[#141414]";
  }
  return "border-[#141414]/40 bg-[#FFFFFF] text-[#141414]/60";
}

function asQualification(
  raw: Record<string, unknown> | QualificationOutput | null,
): QualificationOutput | null {
  if (!raw || typeof raw !== "object" || !("need" in raw)) {
    return null;
  }
  return raw as QualificationOutput;
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function LeadInspector({
  leadId,
  onClose,
  onMutated,
}: LeadInspectorProps) {
  const [detail, setDetail] = useState<LeadDetailResponse | null>(null);
  const [loading, setLoading] = useState(Boolean(leadId));
  const [error, setError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [replyMessage, setReplyMessage] = useState("");
  const [overrideScore, setOverrideScore] = useState<LeadScore>("WARM");
  const [newStatus, setNewStatus] = useState<LeadStatus>("HANDED_OVER");
  const [owner, setOwner] = useState("");
  const [reviewedBy, setReviewedBy] = useState("ops-reviewer");
  const [reviewerNote, setReviewerNote] = useState("");
  const [clearHandover, setClearHandover] = useState(true);

  const loadDetail = useCallback(async (id: string) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/leads/${id}`);
      const json = (await res.json()) as LeadDetailResponse & { error?: string };
      if (!res.ok) {
        throw new Error(json.error ?? `Failed to load lead (${res.status})`);
      }
      setDetail(json);
      setOverrideScore(json.lead.score ?? "WARM");
      setNewStatus(json.lead.status);
      setOwner(json.lead.owner ?? "");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load lead");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!leadId) return;
    let cancelled = false;

    const fetchLead = async () => {
      try {
        const res = await fetch(`/api/leads/${leadId}`);
        const json = (await res.json()) as LeadDetailResponse & {
          error?: string;
        };
        if (!res.ok) {
          throw new Error(json.error ?? `Failed to load lead (${res.status})`);
        }
        if (cancelled) return;
        setDetail(json);
        setOverrideScore(json.lead.score ?? "WARM");
        setNewStatus(json.lead.status);
        setOwner(json.lead.owner ?? "");
        setError(null);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Failed to load lead");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    };

    void fetchLead();
    return () => {
      cancelled = true;
    };
  }, [leadId]);

  if (!leadId) return null;

  const runAction = async (
    actionKey: string,
    fn: () => Promise<Response>,
    successLabel: string,
  ) => {
    setBusyAction(actionKey);
    setError(null);
    setActionNotice(null);
    try {
      const res = await fn();
      const body = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        throw new Error(
          typeof body.error === "string"
            ? body.error
            : `Action failed (${res.status})`,
        );
      }
      setActionNotice(
        `${successLabel}${
          typeof body.routeTaken === "string" ? ` → ${body.routeTaken}` : ""
        }`,
      );
      await loadDetail(leadId);
      await onMutated();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed");
    } finally {
      setBusyAction(null);
    }
  };

  const handleSimulateReply = async () => {
    const trimmed = replyMessage.trim();
    if (!trimmed) return;
    await runAction(
      "reply",
      () =>
        fetch("/api/webhooks/reply", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            leadId,
            message: trimmed,
            externalEventId: `ui-reply-${Date.now()}`,
          }),
        }),
      "Reply processed",
    );
    setReplyMessage("");
  };

  const handleTimeout = async () => {
    await runAction(
      "timeout",
      () => fetch(`/api/leads/${leadId}/timeout`, { method: "POST" }),
      "Timeout scored",
    );
  };

  const handleOptOut = async () => {
    await runAction(
      "optout",
      () =>
        fetch(`/api/leads/${leadId}/opt-out`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            actor: reviewedBy.trim() || "ops-reviewer",
            reason: "Manual operator opt-out via inspector",
          }),
        }),
      "Lead opted out",
    );
  };

  const handleOverride = async (e: React.FormEvent) => {
    e.preventDefault();
    await runAction(
      "override",
      () =>
        fetch(`/api/leads/${leadId}/override`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            overrideScore,
            ...(detail && newStatus !== detail.lead.status
              ? { newStatus }
              : {}),
            ...(owner.trim() ? { owner: owner.trim() } : {}),
            ...(reviewerNote.trim()
              ? { reviewerNote: reviewerNote.trim() }
              : {}),
            reviewedBy: reviewedBy.trim() || "ops-reviewer",
            clearHandover,
          }),
        }),
      "Human review saved",
    );
    setReviewerNote("");
  };

  const lead = detail?.lead;
  const qual = lead ? asQualification(lead.extractedData) : null;
  const statusOptions: LeadStatus[] = lead
    ? [lead.status, ...CLIENT_ALLOWED_TRANSITIONS[lead.status]]
    : [];
  const signals = Array.isArray(lead?.signalsUsed)
    ? (lead.signalsUsed as string[])
    : [];
  const activeSafetyFlags = qual
    ? Object.entries(qual.safety_flags)
        .filter(([, flagged]) => Boolean(flagged))
        .map(([flag]) => flag)
    : [];

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[#141414]/45 backdrop-blur-[1px]"
      role="dialog"
      aria-modal="true"
      aria-label="Lead Inspector"
    >
      <div className="flex h-full w-full max-w-3xl flex-col border-l border-[#141414] bg-[#FFFFFF] shadow-2xl">
        {/* Sticky Drawer Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[#141414] bg-[#F5F3EE] px-6 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#141414]/60">
                LEAD INSPECTOR // {leadId.slice(0, 12)}
              </span>
              {lead?.score && (
                <span
                  className={`rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-semibold ${scoreBadgeStyle(
                    lead.score,
                  )}`}
                >
                  {lead.score}
                </span>
              )}
              {lead && (
                <span className="rounded-full border border-[#141414] bg-[#FFFFFF] px-2.5 py-0.5 font-mono text-[11px]">
                  {lead.status}
                </span>
              )}
              {typeof lead?.confidence === "number" && (
                <span className="font-mono text-xs text-[#141414]/75">
                  CONF {Math.round(lead.confidence * 100)}%
                </span>
              )}
            </div>
            <h2 className="mt-1 truncate font-display text-2xl font-bold tracking-tight">
              {lead?.fullName || lead?.instagramHandle || lead?.email || "Loading lead..."}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close inspector"
            className="rounded-full border border-[#141414] bg-[#FFFFFF] p-2 transition hover:bg-[#141414] hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5 pb-14">
          {loading && !detail && (
            <div className="rounded-xl border border-[#141414] bg-[#F5F3EE] p-6 font-mono text-xs">
              Loading canonical lead profile and audit trace...
            </div>
          )}

          {error && (
            <div className="flex items-center gap-2 rounded-xl border border-[#FF4500] bg-[#FF4500]/10 px-4 py-3 font-mono text-xs text-[#FF4500]">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {actionNotice && (
            <div className="flex items-center gap-2 rounded-xl border border-[#141414] bg-[#9AE6B4]/35 px-4 py-3 font-mono text-xs text-[#141414]">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{actionNotice}</span>
            </div>
          )}

          {lead && detail && (
            <>
              {/* Handover / Opt-Out Alert Banner */}
              {(lead.needsHumanReview || lead.optedOut || lead.handoverReason) && (
                <div
                  className={`rounded-xl border p-4 ${
                    lead.optedOut
                      ? "border-[#141414] bg-[#141414] text-white"
                      : "border-[#FF4500] bg-[#FF4500]/10 text-[#141414]"
                  }`}
                >
                  <div className="flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-wider">
                    <AlertTriangle
                      className={`h-4 w-4 ${
                        lead.optedOut ? "text-[#9AE6B4]" : "text-[#FF4500]"
                      }`}
                    />
                    <span>
                      {lead.optedOut
                        ? "OPTED OUT — AUTOMATED MESSAGING BLOCKED"
                        : "HUMAN REVIEW HANDOVER REQUIRED"}
                    </span>
                  </div>
                  {lead.handoverReason && (
                    <p className="mt-1.5 text-sm font-medium">
                      {lead.handoverReason}
                    </p>
                  )}
                </div>
              )}

              {/* Canonical Profile & Merged Channels */}
              <section className="rounded-xl border border-[#141414] bg-[#F5F3EE] p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-[#141414]/65">
                    CANONICAL PROFILE & MERGED CHANNELS
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {lead.sources.map((src) => (
                      <span
                        key={src}
                        className={`rounded-full border px-2 py-0.5 font-mono text-[10px] ${
                          src === lead.primarySource
                            ? "border-[#141414] bg-[#141414] text-white"
                            : "border-[#141414] bg-[#FFFFFF] text-[#141414]"
                        }`}
                      >
                        {src}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
                  <div>
                    <div className="font-mono text-[10px] uppercase text-[#141414]/55">
                      Email
                    </div>
                    <div className="mt-0.5 break-all font-mono">
                      {lead.email || "—"}
                    </div>
                  </div>
                  <div>
                    <div className="font-mono text-[10px] uppercase text-[#141414]/55">
                      Phone
                    </div>
                    <div className="mt-0.5 font-mono">{lead.phone || "—"}</div>
                  </div>
                  <div>
                    <div className="font-mono text-[10px] uppercase text-[#141414]/55">
                      Instagram
                    </div>
                    <div className="mt-0.5 font-mono">
                      {lead.instagramHandle || "—"}
                    </div>
                  </div>
                  <div>
                    <div className="font-mono text-[10px] uppercase text-[#141414]/55">
                      Company / Location
                    </div>
                    <div className="mt-0.5">
                      {[lead.companyName, lead.location].filter(Boolean).join(" · ") ||
                        "—"}
                    </div>
                  </div>
                  <div>
                    <div className="font-mono text-[10px] uppercase text-[#141414]/55">
                      Owner / Booking
                    </div>
                    <div className="mt-0.5 font-mono">
                      {lead.owner || "unassigned"}
                      {lead.bookingSlot ? ` · ${lead.bookingSlot}` : ""}
                    </div>
                  </div>
                  <div>
                    <div className="font-mono text-[10px] uppercase text-[#141414]/55">
                      Auto Msgs / Round
                    </div>
                    <div className="mt-0.5 font-mono">
                      {lead.automatedMessagesCount} sent · r{lead.clarificationRound}
                    </div>
                  </div>
                </div>

                {(lead.scoreReason || signals.length > 0) && (
                  <div className="mt-3 border-t border-[#141414]/15 pt-3">
                    {lead.scoreReason && (
                      <p className="text-xs leading-relaxed text-[#141414]/85">
                        <span className="font-mono text-[10px] uppercase text-[#141414]/55">
                          Score rationale:{" "}
                        </span>
                        {lead.scoreReason}
                      </p>
                    )}
                    {signals.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {signals.map((sig) => (
                          <span
                            key={sig}
                            className="rounded-md border border-[#141414]/25 bg-[#FFFFFF] px-2 py-0.5 font-mono text-[10px]"
                          >
                            {sig}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </section>

              {/* Extracted 6 Fields + Evidence Quotes */}
              <section className="rounded-xl border border-[#141414] bg-[#FFFFFF] p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-[#141414]/65">
                    EXTRACTED QUALIFICATION SIGNALS (6 FIELDS)
                  </span>
                  {qual && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="rounded-full border border-[#141414] bg-[#F5F3EE] px-2 py-0.5 font-mono text-[10px] uppercase">
                        LANG: {qual.language_detected}
                      </span>
                      {activeSafetyFlags.map((flag) => (
                        <span
                          key={flag}
                          className="rounded-full bg-[#FF4500] px-2 py-0.5 font-mono text-[10px] uppercase text-white"
                        >
                          {flag}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {qual ? (
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {EXTRACTION_FIELDS.map(({ key, label }) => {
                      const field = qual[key];
                      return (
                        <div
                          key={key}
                          className="rounded-lg border border-[#141414]/25 bg-[#F5F3EE]/60 p-3"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[#141414]/70">
                              {label}
                            </span>
                            <span
                              className={`rounded px-1.5 py-0.5 font-mono text-[9px] uppercase ${
                                field.is_explicit
                                  ? "bg-[#141414] text-white"
                                  : "border border-[#141414]/30 text-[#141414]/60"
                              }`}
                            >
                              {field.is_explicit ? "EXPLICIT" : "INFERRED"}
                            </span>
                          </div>
                          <div className="mt-1 text-sm font-semibold">
                            {field.value || (
                              <span className="font-normal text-[#141414]/45">
                                Missing
                              </span>
                            )}
                          </div>
                          {field.evidence_quote && (
                            <blockquote className="mt-1.5 border-l-2 border-[#0026FF] pl-2 font-mono text-[11px] italic text-[#141414]/75">
                              &ldquo;{field.evidence_quote}&rdquo;
                            </blockquote>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="font-mono text-xs text-[#141414]/55">
                    No structured extraction recorded (lead bypassed LLM or failed early).
                  </p>
                )}
              </section>

              {/* Conversation Thread */}
              <section className="rounded-xl border border-[#141414] bg-[#FFFFFF] p-4">
                <div className="mb-3 flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.12em] text-[#141414]/65">
                  <MessageSquare className="h-3.5 w-3.5" />
                  <span>CONVERSATION THREAD ({detail.messages.length})</span>
                </div>

                <div className="space-y-2.5">
                  {detail.messages.map((msg) => {
                    const isOutbound = msg.direction === "OUTBOUND";
                    return (
                      <div
                        key={msg.id}
                        className={`rounded-xl border p-3 ${
                          isOutbound
                            ? "ml-6 border-[#141414] bg-[#FFFFFF]"
                            : "mr-6 border-[#141414]/25 bg-[#F5F3EE]"
                        }`}
                      >
                        <div className="mb-1 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-[#141414]/65">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-[#141414]">
                              {msg.direction}
                            </span>
                            <span>·</span>
                            <span>{msg.channel}</span>
                            {msg.templateId && (
                              <span className="rounded bg-[#141414] px-1.5 py-0.5 text-[9px] text-white">
                                {msg.templateId}
                              </span>
                            )}
                            {msg.deliveryStatus && (
                              <span className="rounded border border-[#141414]/30 px-1.5 py-0.5 text-[9px]">
                                {msg.deliveryMode}/{msg.deliveryStatus}
                              </span>
                            )}
                          </div>
                          <span>{formatDateTime(msg.createdAt)}</span>
                        </div>
                        <p className="whitespace-pre-wrap text-xs leading-relaxed">
                          {msg.content}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </section>

              {/* Live Demo Controls */}
              <section className="rounded-xl border border-[#141414] bg-[#F5F3EE] p-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-[#141414]/65">
                    LIVE DEMO CONTROLS
                  </span>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={handleTimeout}
                      disabled={busyAction !== null || lead.optedOut}
                      className="inline-flex items-center gap-1.5 rounded-full border border-[#141414] bg-[#FFFFFF] px-3 py-1.5 font-mono text-xs transition hover:bg-[#141414] hover:text-white disabled:opacity-40"
                    >
                      <Clock className="h-3.5 w-3.5" />
                      {busyAction === "timeout"
                        ? "Scoring..."
                        : "No-Reply Timeout"}
                    </button>
                    <button
                      type="button"
                      onClick={handleOptOut}
                      disabled={busyAction !== null || lead.optedOut}
                      className="inline-flex items-center gap-1.5 rounded-full border border-[#FF4500] bg-[#FFFFFF] px-3 py-1.5 font-mono text-xs text-[#FF4500] transition hover:bg-[#FF4500] hover:text-white disabled:opacity-40"
                    >
                      <Ban className="h-3.5 w-3.5" />
                      {busyAction === "optout" ? "Updating..." : "Opt Out"}
                    </button>
                  </div>
                </div>

                <div className="flex flex-col gap-2 sm:flex-row">
                  <input
                    type="text"
                    value={replyMessage}
                    onChange={(e) => setReplyMessage(e.target.value)}
                    placeholder='Simulate reply (e.g. "Wed 2:00 PM on Google Meet" or "STOP")'
                    className="flex-1 rounded-xl border border-[#141414] bg-[#FFFFFF] px-3 py-2 text-xs focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleSimulateReply}
                    disabled={busyAction !== null || !replyMessage.trim()}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#141414] bg-[#141414] px-4 py-2 font-mono text-xs font-medium text-white transition hover:bg-[#9AE6B4] hover:text-[#141414] disabled:opacity-40"
                  >
                    <Send className="h-3.5 w-3.5" />
                    {busyAction === "reply" ? "Sending..." : "Simulate Reply"}
                  </button>
                </div>
              </section>

              {/* Human Review Override Form */}
              <section className="rounded-xl border border-[#141414] bg-[#FFFFFF] p-4">
                <div className="mb-3 flex items-center justify-between">
                  <span className="font-mono text-[11px] uppercase tracking-[0.12em] text-[#141414]/65">
                    HUMAN REVIEW OVERRIDE → HUMANFEEDBACK
                  </span>
                  <span className="font-mono text-[10px] text-[#141414]/55">
                    {detail.feedbacks.length} logged
                  </span>
                </div>

                <form onSubmit={handleOverride} className="space-y-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="block">
                      <span className="font-mono text-[10px] uppercase text-[#141414]/65">
                        Override Score
                      </span>
                      <select
                        value={overrideScore}
                        onChange={(e) =>
                          setOverrideScore(e.target.value as LeadScore)
                        }
                        className="mt-1 w-full rounded-lg border border-[#141414] bg-[#F5F3EE] px-3 py-2 font-mono text-xs focus:outline-none"
                      >
                        <option value="HOT">HOT</option>
                        <option value="WARM">WARM</option>
                        <option value="COLD">COLD</option>
                      </select>
                    </label>

                    <label className="block">
                      <span className="font-mono text-[10px] uppercase text-[#141414]/65">
                        State Transition
                      </span>
                      <select
                        value={newStatus}
                        onChange={(e) =>
                          setNewStatus(e.target.value as LeadStatus)
                        }
                        className="mt-1 w-full rounded-lg border border-[#141414] bg-[#F5F3EE] px-3 py-2 font-mono text-xs focus:outline-none"
                      >
                        {statusOptions.map((st) => (
                          <option key={st} value={st}>
                            {st}
                            {st === lead.status ? " (current)" : ""}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="block">
                      <span className="font-mono text-[10px] uppercase text-[#141414]/65">
                        Owner
                      </span>
                      <input
                        type="text"
                        value={owner}
                        onChange={(e) => setOwner(e.target.value)}
                        placeholder="solutions-engineer"
                        className="mt-1 w-full rounded-lg border border-[#141414] bg-[#FFFFFF] px-3 py-2 font-mono text-xs focus:outline-none"
                      />
                    </label>

                    <label className="block">
                      <span className="font-mono text-[10px] uppercase text-[#141414]/65">
                        Reviewed By
                      </span>
                      <input
                        type="text"
                        value={reviewedBy}
                        onChange={(e) => setReviewedBy(e.target.value)}
                        required
                        className="mt-1 w-full rounded-lg border border-[#141414] bg-[#FFFFFF] px-3 py-2 font-mono text-xs focus:outline-none"
                      />
                    </label>
                  </div>

                  <label className="block">
                    <span className="font-mono text-[10px] uppercase text-[#141414]/65">
                      Reviewer Note
                    </span>
                    <textarea
                      value={reviewerNote}
                      onChange={(e) => setReviewerNote(e.target.value)}
                      rows={2}
                      placeholder="Rationale for score/status override..."
                      className="mt-1 w-full rounded-lg border border-[#141414] bg-[#FFFFFF] px-3 py-2 text-xs focus:outline-none"
                    />
                  </label>

                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <label className="inline-flex items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={clearHandover}
                        onChange={(e) => setClearHandover(e.target.checked)}
                        className="h-4 w-4 accent-[#141414]"
                      />
                      <span>Clear human review flag</span>
                    </label>

                    <button
                      type="submit"
                      disabled={busyAction !== null}
                      className="rounded-full border border-[#141414] bg-[#9AE6B4] px-4 py-2 font-display text-xs font-bold text-[#141414] transition hover:bg-[#141414] hover:text-[#9AE6B4] disabled:opacity-40"
                    >
                      {busyAction === "override"
                        ? "Saving..."
                        : "Save Override & Feedback"}
                    </button>
                  </div>
                </form>

                {detail.feedbacks.length > 0 && (
                  <div className="mt-4 space-y-2 border-t border-[#141414]/15 pt-3">
                    {detail.feedbacks.map((fb) => (
                      <div
                        key={fb.id}
                        className="rounded-lg bg-[#F5F3EE] px-3 py-2 font-mono text-[11px]"
                      >
                        <div className="flex items-center justify-between">
                          <span>
                            {fb.originalScore ?? "UNSCORED"} →{" "}
                            <strong>{fb.overrideScore}</strong> by {fb.reviewedBy}
                          </span>
                          <span className="text-[#141414]/55">
                            {formatDateTime(fb.createdAt)}
                          </span>
                        </div>
                        {fb.reviewerNote && (
                          <p className="mt-1 font-sans text-xs text-[#141414]/80">
                            {fb.reviewerNote}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Dark-mode #0D0D10 PII-Masked Audit Trail Console */}
              <section className="rounded-2xl border border-[#141414] bg-[#0D0D10] p-4 text-[#F5F3EE]">
                <div className="mb-3 flex items-center justify-between border-b border-white/15 pb-2.5">
                  <div className="flex items-center gap-2">
                    <Terminal className="h-4 w-4 text-[#0026FF]" />
                    <span className="font-mono text-xs font-semibold uppercase tracking-[0.14em] text-[#5C7CFA]">
                      TRACE // PII-MASKED AUDIT CONSOLE
                    </span>
                  </div>
                  <span className="font-mono text-[11px] text-white/60">
                    {detail.audits.length} events
                  </span>
                </div>

                <div className="console-scroll max-h-96 space-y-2.5 overflow-y-auto pr-1">
                  {detail.audits.map((audit) => (
                    <div
                      key={audit.id}
                      className="rounded-xl border border-white/10 bg-white/[0.04] p-3 font-mono text-[11px]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-[#0026FF] px-2 py-0.5 text-[10px] font-semibold text-white">
                            {audit.step}
                          </span>
                          {audit.decision && (
                            <span className="text-[#9AE6B4]">
                              {audit.decision}
                            </span>
                          )}
                        </div>
                        <span className="text-[10px] text-white/50">
                          {formatDateTime(audit.createdAt)}
                        </span>
                      </div>

                      {audit.actionTaken && (
                        <div className="mt-1.5 text-white/85">
                          {audit.actionTaken}
                        </div>
                      )}

                      {(audit.modelName ||
                        audit.latencyMs !== null ||
                        audit.estimatedCostUsd !== null) && (
                        <div className="mt-1.5 flex flex-wrap gap-3 text-[10px] text-white/55">
                          {audit.modelName && <span>model={audit.modelName}</span>}
                          {audit.promptVersion && (
                            <span>prompt={audit.promptVersion}</span>
                          )}
                          {audit.latencyMs !== null && (
                            <span>latency={audit.latencyMs}ms</span>
                          )}
                          {(audit.inputTokens !== null ||
                            audit.outputTokens !== null) && (
                            <span>
                              tokens={audit.inputTokens ?? 0}/{audit.outputTokens ?? 0}
                            </span>
                          )}
                          {audit.estimatedCostUsd !== null && (
                            <span>
                              cost=${audit.estimatedCostUsd.toFixed(6)}
                            </span>
                          )}
                        </div>
                      )}

                      {(audit.inputMasked !== null ||
                        audit.modelOutput !== null) && (
                        <details className="mt-2">
                          <summary className="cursor-pointer text-[10px] text-white/60 hover:text-white">
                            Inspect masked payload & output JSON
                          </summary>
                          <pre className="mt-1.5 overflow-x-auto rounded-lg bg-black/50 p-2.5 text-[10px] leading-relaxed text-[#D1D5DB]">
                            {JSON.stringify(
                              {
                                ...(audit.inputMasked !== null
                                  ? { inputMasked: audit.inputMasked }
                                  : {}),
                                ...(audit.modelOutput !== null
                                  ? { modelOutput: audit.modelOutput }
                                  : {}),
                              },
                              null,
                              2,
                            )}
                          </pre>
                        </details>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
