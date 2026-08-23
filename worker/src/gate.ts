import type { CombinedReport } from "./types";

export type ApprovalGate = CombinedReport["approvalGate"];

/**
 * The ONLY verdict that approves an estimate. An allow-list, not a
 * deny-list: the Calibration Judge's wire format has never been exercised
 * against the real persona (open question I6), so vocabulary drift is the
 * expected case, and a deny-list would hand a green banner to every word
 * nobody thought of.
 */
const APPROVING = "auto_approved";

/**
 * Verdicts that clearly mean "a human has to look at this". These are a
 * convenience mapping only -- nothing here is authoritative, and adding to
 * it can never make anything approve. A verdict outside both sets resolves
 * to `unknown`, which the UI renders in amber; the point of keeping the two
 * apart is that `human_review_required` means the judge said so, while
 * `unknown` means we could not read the judge's answer at all.
 */
const REQUIRING_REVIEW = new Set([
  "human_review_required",
  "needs_review",
  "needs_revision",
  "revision_required",
  "rejected",
  "denied",
  "blocked",
]);

/**
 * Maps a Calibration Judge reply onto the report's approval gate.
 *
 * Pure, and deliberately in its own module: `estimate-session.ts` imports
 * the `agents` SDK, which pulls in `cloudflare:workers` and cannot be
 * loaded by the plain-Node test runner, so this logic would otherwise be
 * untestable.
 *
 * The bug this replaces: `judgeResponse?.approval_gate === "human_review_required"
 * ? "human_review_required" : judgeResponse?.approval_gate ? "auto_approved"
 * : "unknown"` -- any truthy value that was not that one literal, including
 * "rejected", "blocked", `true`, and `{}`, rendered the green
 * "Auto-approved" banner.
 */
export function resolveApprovalGate(judgeResponse: unknown): ApprovalGate {
  if (typeof judgeResponse !== "object" || judgeResponse === null || Array.isArray(judgeResponse)) {
    return "unknown";
  }

  const raw = (judgeResponse as Record<string, unknown>).approval_gate;
  if (typeof raw !== "string") return "unknown";

  const verdict = raw.trim().toLowerCase();
  if (verdict === APPROVING) return "auto_approved";
  if (REQUIRING_REVIEW.has(verdict)) return "human_review_required";
  return "unknown";
}
