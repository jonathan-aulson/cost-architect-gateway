import type { CombinedReport, EstimateFormInput } from "./types";
import { resolveApprovalGate } from "./gate";

/**
 * Reading a persisted transcript back into the shape the UI already knows.
 *
 * `submit()` returns a camelCased `CombinedReport`; SQLite stores a
 * snake_cased row whose nested objects are TEXT columns of JSON. The reload
 * endpoint used to return that raw row, so a reloaded estimate lost its
 * approval banner and its whole percentiles table -- `report.approvalGate`
 * and `report.costArchitectResponse.rollup` are both undefined on it.
 *
 * Kept out of `estimate-session.ts` (which imports `cloudflare:workers` via
 * the `agents` SDK and cannot be loaded by plain-Node vitest) so it stays
 * directly testable, exactly like `gate.ts`.
 */

/** Column names added after the table shipped; see EstimateSession.onStart. */
export const TRANSCRIPT_ADDED_COLUMNS = ["report_valid", "report_errors"] as const;

/**
 * What we say about a row stored before contract validation existed. It is
 * not a verdict of "invalid" -- it is the absence of a verdict, and saying
 * so beats inventing either answer.
 */
export const NOT_VALIDATED_NOTE =
  "This estimate was stored before contract validation existed, so its report has not been validated.";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parses a TEXT column, returning null rather than throwing on garbage. */
function parseJsonColumn(value: unknown): unknown {
  if (typeof value !== "string") return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function decodeReportErrors(value: unknown): string[] {
  const parsed = parseJsonColumn(value);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter((entry): entry is string => typeof entry === "string");
}

/**
 * Turns one `transcript` row into the `CombinedReport` the UI renders, or
 * null when the session has no stored transcript.
 */
export function decodeTranscriptRow(row: unknown): CombinedReport | null {
  if (!isPlainObject(row)) return null;

  const formInput = parseJsonColumn(row.form_input);

  // A row predating the migration has NULL in both new columns. Distinguish
  // that from a genuine failure instead of flattening it to a bare `false`.
  const validated = row.report_valid !== null && row.report_valid !== undefined;
  const reportValid = validated && Number(row.report_valid) === 1;
  const reportErrors = validated ? decodeReportErrors(row.report_errors) : [NOT_VALIDATED_NOTE];

  return {
    estimateId: typeof row.estimate_id === "string" ? row.estimate_id : "",
    submittedAt: typeof row.submitted_at === "string" ? row.submitted_at : "",
    formInput: (isPlainObject(formInput) ? formInput : {}) as unknown as EstimateFormInput,
    costArchitectResponse: parseJsonColumn(row.cost_architect_response),
    judgeResponse: parseJsonColumn(row.judge_response),
    // Re-resolved through the same allow-list `submit` used, so a value that
    // predates the gate fix (or was written by hand) cannot show a green
    // banner on reload that it could not show on submit.
    approvalGate: resolveApprovalGate({ approval_gate: row.approval_gate }),
    reportValid,
    reportErrors,
  };
}
