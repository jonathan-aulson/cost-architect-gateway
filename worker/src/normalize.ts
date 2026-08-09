import type { TelemetryRow } from "./types";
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
 * Maps Application Insights customEvents rows into the standard schema.
 * PLACEHOLDER field names below (event.<field>) — replace once you've
 * confirmed your dashboard's real customDimensions keys (see the discovery
 * prompt run against the dashboard project).
 */
export function normalizeAppInsightsRows(rows: Array<Record<string, unknown>>): TelemetryRow[] {
  return rows.map((row) => {
    const dims = (row.customDimensions ?? row) as Record<string, unknown>;
    const num = (v: unknown): number | null => (v === undefined || v === null ? null : Number(v));
    return {
      run_id: String(dims.run_id ?? dims.sessionId ?? crypto.randomUUID()),
      parent_run_id: dims.parent_run_id ? String(dims.parent_run_id) : null,
      archetype: dims.archetype ? String(dims.archetype) : null,
      model_id: dims.model_id ? String(dims.model_id) : null,
      turn_index: num(dims.turn_index),
      retry_of: num(dims.retry_of),
      input_uncached: num(dims.input_uncached),
      cache_write: num(dims.cache_write),
      cache_read: num(dims.cache_read),
      output: num(dims.output),
      reasoning: num(dims.reasoning),
      tool_calls_count: num(dims.tool_calls_count),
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
