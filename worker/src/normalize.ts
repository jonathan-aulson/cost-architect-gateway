import type { TelemetryRow } from "./telemetry-row";
import type { CopilotDailyUserRecord } from "./copilot";

const CSV_COLUMNS: Array<keyof TelemetryRow> = [
  "run_id",
  "parent_run_id",
  "archetype",
  "model_id",
  "turn_index",
  "retry_of",
  "input_uncached",
  "cache_write",
  "cache_read",
  "output",
  "reasoning",
  "tool_calls_count",
  "timestamp",
];

/**
 * Maps GitHub's coarse daily-per-user Copilot totals into one synthetic
 * "run" per user per day. There is no real input/output/cache split at this
 * source, so we cannot honestly populate those columns — they're left null.
 * `total_tokens_used` is not written into any single column either, since
 * doing so would silently corrupt refit.py's lognormal fits on real
 * per-call data. This CSV is intended as a SEPARATE, clearly-labeled file
 * (see harvester.ts) for volume/sanity-check purposes only, not blended
 * into the fine-grained App Insights telemetry.
 */
export function normalizeCopilotRecords(records: CopilotDailyUserRecord[]): TelemetryRow[] {
  return records.map((r) => {
    const day = r.report_end_day ?? r.report_start_day ?? new Date().toISOString().slice(0, 10);
    const userId = String(r.user_id ?? r.github_user_id ?? "unknown");
    return {
      run_id: `copilot-org-${userId}-${day}`,
      parent_run_id: null,
      archetype: "copilot_org_daily_coarse",
      model_id: null, // not reported at this granularity
      turn_index: 0,
      retry_of: null,
      input_uncached: null, // cannot be derived from total_tokens_used alone
      cache_write: null,
      cache_read: null,
      output: null,
      reasoning: null,
      tool_calls_count: r.prompts ?? null,
      timestamp: new Date(`${day}T00:00:00Z`).toISOString(),
    };
  });
}

/**
 * Extracts this repo's home-grown correlation convention out of raw chat
 * message text: a literal `[TRACE_META] work_item_id=<id> project=<slug>
 * agent=<name> run_attempt=<n>` marker (and a related `[TRACE_US]
 * user_story_work_item_id=<id>` marker), only present because the source
 * project's OTel instrumentation runs with captureContent enabled. This is
 * NOT a queryable Application Insights property — it has to be regexed out
 * of the captured text on our side.
 */
export function extractTraceMeta(rawText: string | null | undefined): {
  workItemId: string | null;
  project: string | null;
  agent: string | null;
  runAttempt: number | null;
} {
  if (!rawText) return { workItemId: null, project: null, agent: null, runAttempt: null };
  const match = rawText.match(
    /\[TRACE_META\]\s*work_item_id=(\S+)\s*project=(\S+)\s*agent=(\S+)\s*run_attempt=(\S+)/
  );
  if (!match) return { workItemId: null, project: null, agent: null, runAttempt: null };
  return {
    workItemId: match[1],
    project: match[2],
    agent: match[3],
    runAttempt: Number(match[4]) || null,
  };
}

/**
 * Maps Application Insights `dependencies` rows (Copilot Chat OTel GenAI
 * spans) into the standard telemetry schema. Field names here reflect the
 * OTel GenAI semantic conventions confirmed against the source project's
 * instrumentation (see appinsights.ts's DEFAULT_KQL_QUERY comment) — NOT
 * customEvents / customDimensions guesses.
 *
 * Known gaps, left null rather than guessed:
 *   - retry_of: retries are not tracked anywhere in this schema.
 *   - tool_calls_count: only exposed as a per-tool-name counter/metric
 *     (copilot_chat.tool.call.count), not a single per-run total — wire
 *     this up separately once you decide how to fold multiple tool-name
 *     counters into one number.
 *   - archetype: derived from the [TRACE_META] project= tag when present;
 *     null otherwise (do not fabricate a value).
 */
export function normalizeAppInsightsRows(rows: Array<Record<string, unknown>>): TelemetryRow[] {
  // Rows are expected in ascending-timestamp order (see appinsights.ts's
  // DEFAULT_KQL_QUERY, which now orders `asc` for exactly this reason).
  // turn_index is derived here as a running per-conversation counter rather
  // than left null: refit.py's derive_run_features() sorts each run by
  // turn_index to find the true first turn and the marginal tool_result
  // between consecutive turns, and a stable sort over all-null keys
  // silently preserves row order instead -- which only happens to be
  // correct if callers guarantee ascending arrival order AND never re-sort
  // in between. Assigning an explicit index removes that hidden dependency.
  const turnCounters = new Map<string, number>();
  const num = (v: unknown): number | null => (v === undefined || v === null || v === "" ? null : Number(v));
  // KQL `tostring()` of an ABSENT dynamic key returns the empty string,
  // never null, so `""` means "not reported" everywhere in this row.
  const str = (v: unknown): string | null =>
    v === undefined || v === null || String(v) === "" ? null : String(v);

  // Run = one agent invocation = one operation_Id. Live data showed
  // gen_ai.conversation.id spanning an entire multi-day chat session (13 ids
  // over 7,705 chat spans), which would calibrate turns_per_run to hundreds;
  // it is kept as parent_run_id instead.
  const runIds = rows.map((row) => str(row.operation_Id) ?? str(row.convId) ?? crypto.randomUUID());

  // The [TRACE_META] marker is usually NOT on a run's first turn (24 of 222
  // tagged runs in live data), and refit.py reads a run's archetype from its
  // first row, so the first marker seen anywhere in a run applies to all of it.
  const runTrace = new Map<string, ReturnType<typeof extractTraceMeta>>();
  rows.forEach((row, i) => {
    if (runTrace.has(runIds[i])) return;
    const t = extractTraceMeta(row.rawMessageText as string | undefined);
    if (t.project !== null) runTrace.set(runIds[i], t);
  });

  return rows.map((row, i) => {
    const runId = runIds[i];
    const trace = runTrace.get(runId) ?? extractTraceMeta(null);

    const inputTokens = num(row.inputTokens);
    const cacheRead = num(row.cacheRead);
    const cacheWrite = num(row.cacheWrite);
    // OTel GenAI convention: gen_ai.usage.input_tokens INCLUDES cache
    // tokens, so "fresh" uncached input = input - cache_read - cache_write.
    // Clamp at 0: vendor cache-token reporting can be inconsistent (e.g. a
    // cache_read/cache_write value larger than the reported input_tokens
    // for that same span), and a negative "uncached tokens" value would
    // silently corrupt refit.py's lognormal fit rather than ever being a
    // legitimate observation.
    const inputUncached =
      inputTokens !== null ? Math.max(inputTokens - (cacheRead ?? 0) - (cacheWrite ?? 0), 0) : null;

    // OTel reports gen_ai.usage.output_tokens INCLUSIVE of reasoning tokens,
    // but the telemetry schema defines `output` as the pre-reasoning BASE
    // (decision D-B) -- refit.py fits output_per_turn from it and
    // engine/simulate.py multiplies that base by reasoning_multiplier. Emitting
    // the inclusive figure double-counts reasoning on every archetype
    // calibrated from this feed. Clamp at 0 for the same reason as the cache
    // back-out above: a vendor reporting reasoning > output is inconsistent
    // data, not a negative observation.
    const outputTotal = num(row.outputTokens);
    const reasoning = num(row.reasoningTokens);
    const outputBase =
      outputTotal !== null ? Math.max(outputTotal - (reasoning ?? 0), 0) : null;

    const turnIndex = turnCounters.get(runId) ?? 0;
    turnCounters.set(runId, turnIndex + 1);

    const convId = str(row.convId);
    return {
      run_id: runId,
      parent_run_id: convId !== null && convId !== runId ? convId : null,
      archetype: trace.project,
      model_id: str(row.model),
      turn_index: turnIndex,
      retry_of: null, // not tracked in this schema
      input_uncached: inputUncached,
      cache_write: cacheWrite,
      cache_read: cacheRead,
      output: outputBase,
      reasoning,
      tool_calls_count: null, // see function doc — only a per-tool-name counter is exposed
      timestamp: String(row.timestamp ?? new Date().toISOString()),
    };
  });
}

export function toCsv(rows: TelemetryRow[]): string {
  const escape = (v: unknown): string => {
    if (v === null || v === undefined) return "";
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = CSV_COLUMNS.join(",");
  const lines = rows.map((row) => CSV_COLUMNS.map((col) => escape(row[col])).join(","));
  return [header, ...lines].join("\n") + "\n";
}
