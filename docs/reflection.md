# Reflection

## Current Limitations

- **Static meeting slots instead of live calendar sync**: Discovery booking pulls `BOOKING_SLOTS`, `BOOKING_MEET_LINK`, and `BOOKING_TEAMS_LINK` from environment config (`src/core/llm/prompts/templates.ts`). That avoids hallucinated availability, but it cannot detect double-booked calendar slots or send real ICS/Calendar invites yet.
- **Email-only outbound transport**: Even when a lead originates on `INSTAGRAM_DM` or `INSTAGRAM_COMMENT`, outbound automated responses run through `Nodemailer` (`src/core/messaging/mailer.ts`) or simulated SMTP logs (`DELIVERY_MODE=simulated`). Instagram Graph API send hooks are not wired yet.
- **Exact-match cross-channel resolution**: `src/core/dedup.ts` deduplicates deterministically in priority order (`email -> phone -> instagramHandle -> case-insensitive fullName + companyName`). If the same buyer switches phone numbers, omits email, and misspells their company name across channels, human review is still required to spot the overlap.
- **Eval harness verification split**: The `eval/run-eval.ts` isolation fix (`companyName` namespacing in `RunTagMapper` + `cleanupStaleEvalRows()`) resolved the `dup-1` / `dup-3` collisions in `npm run eval:dry` (`Duplicate Handling Accuracy: 100.0%`, `0` failures), while the `2026-12-17T17:55:14.015Z` live Gemini numbers predate that patch. Additionally, `.env.example` had both `GEMINI_PRIMARY_MODEL` and `GEMINI_FALLBACK_MODEL` set to `gemini-3.5-flash-lite`, so live fallback behavior across distinct model tiers was exercised via mocked timeout tests (`tests/workflow-repair.test.ts`) rather than an end-to-end two-model live run.

## Cost, Latency, and Safety Trade-Offs

- **Two-step structured calls vs. single prompt**: Separating `Qualify` and `Score` adds a second LLM round-trip (`20,791ms` avg / `32,409ms` P95 in live `v2`, including eval pacing delays), roughly doubling inference latency compared to one monolithic call. Keeping them separate is deliberate: it forces explicit quote extraction before scoring, isolates schema failures cleanly for `callStructuredWithRepair()`, and gives `AuditLog` per-step token and cost attribution (`~$0.00030` per lead under `v2`).
- **Protecting Hot recall over edge-case precision**: Moving from `v1` to `v2` raised input tokens (`40,433 -> 62,997` across 35 leads) and added `+$0.00005` per lead while lifting `Hot Protected Recall` from `60.0%` to `100.0%`. The intentional downside appeared on `warm-1` (`"around 1.5L, evaluating options"`): anchoring `INR 1.5L` as the commercial floor caused `v2` to score an exploratory lead `HOT` rather than risk dropping a buyer. In an agency setting, reviewing one extra warm inquiry beats silently burying a live founder in a cold drip.
- **Conservative sensitive escalation**: `ambig-5` (`"let's get on a call today!"`) tripped `v2` human-request escalation (`HANDED_OVER_SENSITIVE`) before scoring. Operationally a human still gets notified immediately, though tightening `qualify.v2.ts` to distinguish `"schedule a call"` (normal sales motion) from `"let me speak to a manager/human instead of a bot"` would keep standard discovery leads on the booking path.

## Next Steps

1. Re-run `npm run eval` in live mode with distinct primary and fallback Gemini models to confirm `Duplicate Handling Accuracy` at `100.0%` live alongside `Hot Protected Recall`.
2. Add an export script from `HumanFeedback` (`exportedToEval = false`) to append reviewed production corrections directly into `eval/dataset/leads-v1.json`.
3. Replace static `BOOKING_SLOTS` config with a calendar availability adapter (Google Calendar / Microsoft Graph) and add an Instagram Graph API DM dispatch branch alongside `mailer.ts`.
4. Add unit/integration coverage for ambiguous `"get on a call"` vs true human-escalation phrases so `qualify.v2.ts` routes urgent vague leads cleanly.
