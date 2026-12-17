"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { LeadScore } from "@prisma/client";
import {
  AlertTriangle,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
} from "lucide-react";
import { LeadInspector } from "@/components/LeadInspector";
import { StudioIllustration } from "@/components/StudioIllustration";
import { WebhookSimulator } from "@/components/WebhookSimulator";
import type {
  DlqJobRecord,
  HealthSnapshot,
  LeadCounts,
  LeadRecord,
} from "@/components/types";

type ActiveTab = "leads" | "handover" | "dlq" | "simulator";
type ScoreFilter = "ALL" | LeadScore;

interface DashboardClientProps {
  initialLeads: LeadRecord[];
  initialCounts: LeadCounts;
  initialDlqJobs: DlqJobRecord[];
  initialHealth: HealthSnapshot;
}

function scoreChipClass(score: LeadScore | null): string {
  if (score === "HOT") {
    return "border-[#FF4500] bg-[#FF4500] text-white";
  }
  if (score === "WARM") {
    return "border-[#0026FF] bg-[#0026FF] text-white";
  }
  if (score === "COLD") {
    return "border-[#141414] bg-[#F5F3EE] text-[#141414]";
  }
  return "border-[#141414]/35 bg-[#FFFFFF] text-[#141414]/55";
}

function statusChipClass(lead: LeadRecord): string {
  if (lead.optedOut || lead.status === "OPTED_OUT") {
    return "border-[#141414] bg-[#141414] text-white";
  }
  if (lead.needsHumanReview || lead.status === "HANDED_OVER") {
    return "border-[#FF4500] bg-[#FF4500]/10 text-[#FF4500]";
  }
  if (lead.status === "FOLLOW_UP_SENT") {
    return "border-[#141414] bg-[#9AE6B4]/35 text-[#141414]";
  }
  return "border-[#141414]/40 bg-[#FFFFFF] text-[#141414]";
}

function formatShortDate(value: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function DashboardClient({
  initialLeads,
  initialCounts,
  initialDlqJobs,
  initialHealth,
}: DashboardClientProps) {
  const [activeTab, setActiveTab] = useState<ActiveTab>("leads");
  const [scoreFilter, setScoreFilter] = useState<ScoreFilter>("ALL");
  const [searchQuery, setSearchQuery] = useState("");

  const [leads, setLeads] = useState<LeadRecord[]>(initialLeads);
  const [counts, setCounts] = useState<LeadCounts>(initialCounts);
  const [dlqJobs, setDlqJobs] = useState<DlqJobRecord[]>(initialDlqJobs);
  const [health, setHealth] = useState<HealthSnapshot>(initialHealth);

  const [selectedLeadId, setSelectedLeadId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [replayingId, setReplayingId] = useState<string | null>(null);
  const [dlqBanner, setDlqBanner] = useState<{
    tone: "ok" | "error";
    text: string;
  } | null>(null);

  const hasMountedRef = useRef(false);

  const refreshData = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (scoreFilter !== "ALL") params.set("score", scoreFilter);
      if (activeTab === "handover") params.set("handover", "true");
      if (searchQuery.trim()) params.set("q", searchQuery.trim());

      const [leadsRes, dlqRes, healthRes] = await Promise.all([
        fetch(`/api/leads?${params.toString()}`),
        fetch("/api/dlq"),
        fetch("/api/health"),
      ]);

      if (leadsRes.ok) {
        const leadsJson = (await leadsRes.json()) as {
          leads: LeadRecord[];
          counts: LeadCounts;
        };
        setLeads(leadsJson.leads);
        setCounts(leadsJson.counts);
      }

      if (dlqRes.ok) {
        const dlqJson = (await dlqRes.json()) as { jobs: DlqJobRecord[] };
        setDlqJobs(dlqJson.jobs);
      }

      if (healthRes.ok || healthRes.status === 503) {
        const healthJson = (await healthRes.json()) as HealthSnapshot;
        setHealth(healthJson);
      }
    } finally {
      setLoading(false);
    }
  }, [activeTab, scoreFilter, searchQuery]);

  useEffect(() => {
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      return;
    }
    if (activeTab !== "leads" && activeTab !== "handover") {
      return;
    }

    let cancelled = false;
    const params = new URLSearchParams();
    if (scoreFilter !== "ALL") params.set("score", scoreFilter);
    if (activeTab === "handover") params.set("handover", "true");
    if (searchQuery.trim()) params.set("q", searchQuery.trim());

    const syncLeads = async () => {
      try {
        const res = await fetch(`/api/leads?${params.toString()}`);
        if (!res.ok || cancelled) return;
        const json = (await res.json()) as {
          leads: LeadRecord[];
          counts: LeadCounts;
        };
        if (cancelled) return;
        setLeads(json.leads);
        setCounts(json.counts);
      } catch {
        // Keep current rows if transient network error occurs during typing
      }
    };

    void syncLeads();
    return () => {
      cancelled = true;
    };
  }, [activeTab, scoreFilter, searchQuery]);

  const handleReplayJob = async (jobId: string) => {
    setReplayingId(jobId);
    setDlqBanner(null);
    try {
      const res = await fetch(`/api/dlq/${jobId}/retry`, { method: "POST" });
      const body = (await res.json()) as {
        error?: string;
        result?: { routeTaken?: string };
      };
      if (!res.ok) {
        setDlqBanner({
          tone: "error",
          text: body.error ?? `Replay failed (${res.status})`,
        });
      } else {
        setDlqBanner({
          tone: "ok",
          text: `Job ${jobId.slice(0, 10)} replayed → ${
            body.result?.routeTaken ?? "RESOLVED"
          }`,
        });
      }
      await refreshData();
    } catch (error) {
      setDlqBanner({
        tone: "error",
        text: error instanceof Error ? error.message : "Replay failed",
      });
    } finally {
      setReplayingId(null);
    }
  };

  const openDlqCount = dlqJobs.filter((j) => j.status !== "RESOLVED").length;

  return (
    <div className="min-h-screen bg-[#FFFFFF] pb-28 text-[#141414]">
      <div className="mx-auto max-w-7xl px-4 pt-6 sm:px-8 sm:pt-8">
        {/* Top Masthead Bar */}
        <header className="mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-[#141414] pb-4">
          <div className="flex items-baseline gap-3">
            <h1 className="font-display text-3xl font-bold tracking-[-0.04em] sm:text-4xl">
              PREWISE
            </h1>
            <span className="font-mono text-[11px] uppercase tracking-[0.16em] text-[#141414]/65">
              LEAD OPS // HUMAN REVIEW STUDIO
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 ${
                health.database === "connected"
                  ? "border-[#141414] bg-[#F5F3EE]"
                  : "border-[#FF4500] bg-[#FF4500]/10 text-[#FF4500]"
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  health.database === "connected"
                    ? "bg-[#141414]"
                    : "bg-[#FF4500]"
                }`}
              />
              DB:{health.database.toUpperCase()}
            </span>
            <span className="rounded-full border border-[#141414] bg-[#FFFFFF] px-3 py-1">
              LLM:{health.llmMode.toUpperCase()}
            </span>
            <span className="rounded-full border border-[#141414] bg-[#FFFFFF] px-3 py-1">
              DELIVERY:{health.deliveryMode.toUpperCase()}
            </span>
            <span className="rounded-full border border-[#141414] bg-[#0D0D10] px-3 py-1 text-[#9AE6B4]">
              PROMPT:{health.promptVersion}
            </span>
          </div>
        </header>

        {/* Hero Editorial Grid: Left KPI Strip + Intro, Right StudioIllustration */}
        <section className="mb-8 grid grid-cols-1 items-stretch gap-6 lg:grid-cols-12">
          <div className="flex flex-col justify-between gap-5 lg:col-span-6">
            <div>
              <p className="font-mono text-[11px] uppercase tracking-[0.14em] text-[#0026FF]">
                CAPTURE · QUALIFY · SCORE · ACT
              </p>
              <h2 className="mt-2 font-display text-3xl font-bold leading-[1.08] tracking-tight sm:text-4xl">
                Deterministic guardrails, evidence-backed scoring, and zero-drop
                human handover.
              </h2>
              <p className="mt-3 max-w-xl text-sm leading-relaxed text-[#141414]/75">
                Every inbound Instagram and Website lead is deduplicated, screened
                for opt-outs and adversarial prompts, scored against a calibrated
                rubric, and traced in a PII-masked audit console.
              </p>
            </div>

            {/* 5-Column Segmented KPI Strip */}
            <div className="grid grid-cols-5 overflow-hidden rounded-2xl border border-[#141414] bg-[#FFFFFF]">
              <button
                type="button"
                onClick={() => {
                  setActiveTab("leads");
                  setScoreFilter("ALL");
                }}
                className="border-r border-[#141414] p-3 text-left transition hover:bg-[#F5F3EE]"
              >
                <div className="font-mono text-[10px] uppercase tracking-wider text-[#141414]/60">
                  LEADS
                </div>
                <div className="mt-1 font-display text-2xl font-bold">
                  {counts.total}
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setActiveTab("leads");
                  setScoreFilter("HOT");
                }}
                className="border-r border-[#141414] p-3 text-left transition hover:bg-[#F5F3EE]"
              >
                <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-[#FF4500]">
                  <span className="h-2 w-2 rounded-full bg-[#FF4500]" />
                  HOT
                </div>
                <div className="mt-1 font-display text-2xl font-bold text-[#FF4500]">
                  {counts.byScore.HOT}
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setActiveTab("leads");
                  setScoreFilter("WARM");
                }}
                className="border-r border-[#141414] p-3 text-left transition hover:bg-[#F5F3EE]"
              >
                <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-[#0026FF]">
                  <span className="h-2 w-2 rounded-full bg-[#0026FF]" />
                  WARM
                </div>
                <div className="mt-1 font-display text-2xl font-bold text-[#0026FF]">
                  {counts.byScore.WARM}
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setActiveTab("leads");
                  setScoreFilter("COLD");
                }}
                className="border-r border-[#141414] p-3 text-left transition hover:bg-[#F5F3EE]"
              >
                <div className="font-mono text-[10px] uppercase tracking-wider text-[#141414]/60">
                  COLD
                </div>
                <div className="mt-1 font-display text-2xl font-bold">
                  {counts.byScore.COLD}
                </div>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab("handover")}
                className={`p-3 text-left transition ${
                  counts.needsHumanReview > 0
                    ? "bg-[#FF4500]/10 hover:bg-[#FF4500]/20"
                    : "hover:bg-[#F5F3EE]"
                }`}
              >
                <div
                  className={`font-mono text-[10px] uppercase tracking-wider ${
                    counts.needsHumanReview > 0
                      ? "font-semibold text-[#FF4500]"
                      : "text-[#141414]/60"
                  }`}
                >
                  REVIEW
                </div>
                <div
                  className={`mt-1 font-display text-2xl font-bold ${
                    counts.needsHumanReview > 0 ? "text-[#FF4500]" : ""
                  }`}
                >
                  {counts.needsHumanReview}
                </div>
              </button>
            </div>
          </div>

          <div className="lg:col-span-6">
            <StudioIllustration />
          </div>
        </section>

        {/* Active Workspace Panel */}
        <main>
          {(activeTab === "leads" || activeTab === "handover") && (
            <section className="rounded-2xl border border-[#141414] bg-[#FFFFFF]">
              {/* Filter Bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#141414] bg-[#F5F3EE] px-4 py-3.5 sm:px-6">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="mr-1 font-mono text-[11px] uppercase tracking-[0.12em] text-[#141414]/65">
                    {activeTab === "handover"
                      ? "HANDOVER QUEUE"
                      : "LEAD PIPELINE"}
                  </span>
                  {(["ALL", "HOT", "WARM", "COLD"] as const).map((filter) => {
                    const active = scoreFilter === filter;
                    return (
                      <button
                        key={filter}
                        type="button"
                        onClick={() => setScoreFilter(filter)}
                        className={`rounded-full border px-3 py-1 font-mono text-[11px] font-medium transition ${
                          active
                            ? filter === "HOT"
                              ? "border-[#FF4500] bg-[#FF4500] text-white"
                              : filter === "WARM"
                                ? "border-[#0026FF] bg-[#0026FF] text-white"
                                : "border-[#141414] bg-[#141414] text-white"
                            : "border-[#141414] bg-[#FFFFFF] text-[#141414] hover:bg-[#141414]/5"
                        }`}
                      >
                        {filter}
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-1 items-center justify-end gap-2 sm:max-w-sm">
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#141414]/50" />
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search name, email, phone, handle..."
                      className="w-full rounded-full border border-[#141414] bg-[#FFFFFF] py-1.5 pl-8 pr-3 text-xs focus:outline-none"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => void refreshData()}
                    aria-label="Refresh leads"
                    className="rounded-full border border-[#141414] bg-[#FFFFFF] p-2 transition hover:bg-[#141414] hover:text-white"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                    />
                  </button>
                </div>
              </div>

              {/* Pipeline Table */}
              {leads.length === 0 ? (
                <div className="p-10 text-center">
                  <p className="font-mono text-xs uppercase tracking-[0.14em] text-[#141414]/55">
                    {activeTab === "handover"
                      ? "NO LEADS AWAITING HUMAN REVIEW"
                      : "NO LEADS MATCH CURRENT FILTERS"}
                  </p>
                  <p className="mt-2 text-sm text-[#141414]/70">
                    Use{" "}
                    <button
                      type="button"
                      onClick={() => setActiveTab("simulator")}
                      className="font-mono underline underline-offset-4"
                    >
                      + Test Lead
                    </button>{" "}
                    in the command dock to ingest a preset webhook.
                  </p>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left text-sm">
                    <thead>
                      <tr className="border-b border-[#141414] bg-[#FFFFFF] font-mono text-[10px] uppercase tracking-[0.12em] text-[#141414]/60">
                        <th className="px-4 py-3 sm:px-6">Lead & Contact</th>
                        <th className="px-4 py-3">Channels</th>
                        <th className="px-4 py-3">Score</th>
                        <th className="px-4 py-3">Confidence</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3 text-right sm:px-6">
                          Updated
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#141414]/15">
                      {leads.map((lead) => (
                        <tr
                          key={lead.id}
                          onClick={() => setSelectedLeadId(lead.id)}
                          className="cursor-pointer transition hover:bg-[#F5F3EE]"
                        >
                          <td className="px-4 py-3.5 sm:px-6">
                            <div className="flex items-center gap-2">
                              <span className="font-display font-semibold">
                                {lead.fullName ||
                                  lead.instagramHandle ||
                                  lead.email ||
                                  "Anonymous Lead"}
                              </span>
                              {lead.needsHumanReview && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-[#FF4500] px-2 py-0.5 font-mono text-[9px] font-semibold uppercase text-white">
                                  <AlertTriangle className="h-2.5 w-2.5" />
                                  REVIEW
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 font-mono text-[11px] text-[#141414]/65">
                              {[
                                lead.email,
                                lead.phone,
                                lead.instagramHandle,
                                lead.companyName,
                              ]
                                .filter(Boolean)
                                .join(" · ") || "No contact fields"}
                            </div>
                            {lead.handoverReason && (
                              <div className="mt-1 line-clamp-1 font-mono text-[10px] text-[#FF4500]">
                                {lead.handoverReason}
                              </div>
                            )}
                          </td>

                          <td className="px-4 py-3.5">
                            <div className="flex flex-wrap gap-1">
                              {lead.sources.map((src) => (
                                <span
                                  key={src}
                                  className="rounded-full border border-[#141414]/35 bg-[#FFFFFF] px-2 py-0.5 font-mono text-[10px]"
                                >
                                  {src}
                                </span>
                              ))}
                            </div>
                          </td>

                          <td className="px-4 py-3.5">
                            <span
                              className={`inline-block rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-semibold ${scoreChipClass(
                                lead.score,
                              )}`}
                            >
                              {lead.score ?? "PENDING"}
                            </span>
                          </td>

                          <td className="px-4 py-3.5 font-mono text-xs">
                            {typeof lead.confidence === "number"
                              ? `${Math.round(lead.confidence * 100)}%`
                              : "—"}
                          </td>

                          <td className="px-4 py-3.5">
                            <span
                              className={`inline-block rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-medium ${statusChipClass(
                                lead,
                              )}`}
                            >
                              {lead.status}
                            </span>
                          </td>

                          <td className="px-4 py-3.5 text-right font-mono text-[11px] text-[#141414]/65 sm:px-6">
                            {formatShortDate(lead.updatedAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {activeTab === "dlq" && (
            <section className="rounded-2xl border border-[#141414] bg-[#FFFFFF]">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#141414] bg-[#F5F3EE] px-6 py-4">
                <div>
                  <p className="font-mono text-[11px] uppercase tracking-[0.12em] text-[#141414]/60">
                    DEAD-LETTER QUEUE // RECOVERY CONSOLE
                  </p>
                  <h3 className="font-display text-xl font-bold">
                    Failed Pipeline Jobs ({dlqJobs.length})
                  </h3>
                </div>

                <button
                  type="button"
                  onClick={() => void refreshData()}
                  className="inline-flex items-center gap-1.5 rounded-full border border-[#141414] bg-[#FFFFFF] px-3.5 py-1.5 font-mono text-xs transition hover:bg-[#141414] hover:text-white"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                  />
                  Refresh DLQ
                </button>
              </div>

              {dlqBanner && (
                <div
                  className={`mx-6 mt-4 rounded-xl border px-4 py-2.5 font-mono text-xs ${
                    dlqBanner.tone === "ok"
                      ? "border-[#141414] bg-[#9AE6B4]/35 text-[#141414]"
                      : "border-[#FF4500] bg-[#FF4500]/10 text-[#FF4500]"
                  }`}
                >
                  {dlqBanner.text}
                </div>
              )}

              {dlqJobs.length === 0 ? (
                <div className="p-10 text-center font-mono text-xs uppercase tracking-[0.14em] text-[#141414]/55">
                  DEAD-LETTER QUEUE IS EMPTY
                </div>
              ) : (
                <div className="divide-y divide-[#141414]/15">
                  {dlqJobs.map((job) => (
                    <div
                      key={job.id}
                      className="flex flex-col justify-between gap-4 p-5 sm:flex-row sm:items-center sm:px-6"
                    >
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px]">
                          <span
                            className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold ${
                              job.status === "RESOLVED"
                                ? "bg-[#9AE6B4] text-[#141414]"
                                : job.status === "RETRIED"
                                  ? "bg-[#0026FF] text-white"
                                  : "bg-[#FF4500] text-white"
                            }`}
                          >
                            {job.status}
                          </span>
                          <span className="rounded border border-[#141414]/30 px-2 py-0.5 text-[10px]">
                            STEP: {job.failedStep}
                          </span>
                          <span className="text-[#141414]/65">
                            retries={job.retryCount}
                          </span>
                          <span className="truncate text-[#141414]/65">
                            {job.eventKey}
                          </span>
                        </div>

                        <p className="font-mono text-xs text-[#FF4500]">
                          {job.errorMessage}
                        </p>

                        <div className="flex flex-wrap items-center gap-3 font-mono text-[10px] text-[#141414]/60">
                          <span>created {formatShortDate(job.createdAt)}</span>
                          {job.lastTriedAt && (
                            <span>
                              lastTried {formatShortDate(job.lastTriedAt)}
                            </span>
                          )}
                          {job.lead && (
                            <button
                              type="button"
                              onClick={() => setSelectedLeadId(job.lead!.id)}
                              className="underline underline-offset-2 hover:text-[#141414]"
                            >
                              Inspect Lead (
                              {job.lead.fullName ||
                                job.lead.instagramHandle ||
                                job.lead.email ||
                                job.lead.id.slice(0, 8)}
                              )
                            </button>
                          )}
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => void handleReplayJob(job.id)}
                        disabled={
                          replayingId === job.id || job.status === "RESOLVED"
                        }
                        className="inline-flex shrink-0 items-center gap-2 rounded-full border border-[#141414] bg-[#FFFFFF] px-4 py-2 font-mono text-xs font-medium transition hover:bg-[#141414] hover:text-white disabled:opacity-40"
                      >
                        <RotateCcw
                          className={`h-3.5 w-3.5 ${
                            replayingId === job.id ? "animate-spin" : ""
                          }`}
                        />
                        {job.status === "RESOLVED"
                          ? "Resolved"
                          : replayingId === job.id
                            ? "Replaying..."
                            : "Replay Job"}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {activeTab === "simulator" && (
            <WebhookSimulator
              onSuccess={refreshData}
              onInspectLead={(id) => setSelectedLeadId(id)}
            />
          )}
        </main>
      </div>

      {/* Floating Dark Bottom Command Dock (#1B1B1D) */}
      <nav
        aria-label="Workspace Command Dock"
        className="fixed bottom-5 left-1/2 z-40 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-[#141414] bg-[#1B1B1D] p-1.5 text-white shadow-2xl"
      >
        <button
          type="button"
          onClick={() => {
            setActiveTab("leads");
            setScoreFilter("ALL");
            setSearchQuery("");
          }}
          title="Prewise Studio Home"
          className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 font-display text-sm font-bold tracking-tight transition hover:bg-white/20"
        >
          P.
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("leads")}
          className={`rounded-full px-3.5 py-2 font-mono text-xs transition ${
            activeTab === "leads"
              ? "bg-white text-[#141414] font-semibold"
              : "text-white/80 hover:bg-white/10"
          }`}
        >
          Leads ({counts.total})
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("handover")}
          className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 font-mono text-xs transition ${
            activeTab === "handover"
              ? "bg-white text-[#141414] font-semibold"
              : "text-white/80 hover:bg-white/10"
          }`}
        >
          <span>Handover</span>
          {counts.needsHumanReview > 0 && (
            <span className="rounded-full bg-[#FF4500] px-1.5 py-0.5 text-[10px] font-bold leading-none text-white">
              {counts.needsHumanReview}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("dlq")}
          className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 font-mono text-xs transition ${
            activeTab === "dlq"
              ? "bg-white text-[#141414] font-semibold"
              : "text-white/80 hover:bg-white/10"
          }`}
        >
          <span>DLQ</span>
          {openDlqCount > 0 && (
            <span className="rounded-full bg-[#0026FF] px-1.5 py-0.5 text-[10px] font-bold leading-none text-white">
              {openDlqCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("simulator")}
          className={`inline-flex items-center gap-1.5 rounded-full px-4 py-2 font-display text-xs font-bold transition ${
            activeTab === "simulator"
              ? "bg-[#FFFFFF] text-[#141414]"
              : "bg-[#9AE6B4] text-[#141414] hover:bg-[#b2ecc6]"
          }`}
        >
          <Plus className="h-3.5 w-3.5" />
          Test Lead
        </button>
      </nav>

      {/* Lead Inspector Slide-Over Drawer */}
      <LeadInspector
        key={selectedLeadId ?? "closed"}
        leadId={selectedLeadId}
        onClose={() => setSelectedLeadId(null)}
        onMutated={refreshData}
      />
    </div>
  );
}
