import { describe, expect, it } from "vitest";

import golden from "./fixtures/estimate_report.golden.json";
import { decodeTranscriptRow } from "../src/transcript";

/**
 * The reload path (`GET /api/estimate/:id` -> `getTranscript`) reads back
 * the row the DO stored. It has to hand the UI the SAME shape `submit`
 * returned, or every reloaded estimate renders as the generic empty state:
 * the stored row is snake_cased with JSON blobs in TEXT columns, while the
 * UI reads `report.approvalGate` and `report.costArchitectResponse.rollup`.
 */

const storedRow = {
  estimate_id: "abc-123",
  submitted_at: "2026-08-23T00:00:00.000Z",
  form_input: JSON.stringify({ description: "a repo", harness: "claude-code", scope: "project" }),
  cost_architect_response: JSON.stringify(golden),
  judge_response: JSON.stringify({ approval_gate: "auto_approved" }),
  approval_gate: "auto_approved",
  report_valid: 1,
  report_errors: JSON.stringify([]),
};

describe("decodeTranscriptRow", () => {
  it("returns null when there is no stored transcript", () => {
    expect(decodeTranscriptRow(undefined)).toBeNull();
    expect(decodeTranscriptRow(null)).toBeNull();
  });

  it("rehydrates the same shape `submit` returned", () => {
    const report = decodeTranscriptRow(storedRow)!;
    expect(report.estimateId).toBe("abc-123");
    expect(report.submittedAt).toBe("2026-08-23T00:00:00.000Z");
    expect(report.formInput.harness).toBe("claude-code");
    expect((report.costArchitectResponse as any).rollup.by_model["claude-sonnet-4"]).toBeDefined();
    expect(report.approvalGate).toBe("auto_approved");
  });

  it("carries the contract verdict through a reload", () => {
    const report = decodeTranscriptRow(storedRow)!;
    expect(report.reportValid).toBe(true);
    expect(report.reportErrors).toEqual([]);
  });

  it("carries a failing verdict and its errors through a reload", () => {
    const report = decodeTranscriptRow({
      ...storedRow,
      report_valid: 0,
      report_errors: JSON.stringify(["estimated_cost_usd: unknown property", "rollup: missing"]),
    })!;
    expect(report.reportValid).toBe(false);
    expect(report.reportErrors).toHaveLength(2);
    expect(report.reportErrors[0]).toContain("estimated_cost_usd");
  });

  it("does not claim a pre-migration row was contract-checked", () => {
    // Rows written before the report_valid/report_errors columns existed
    // read back as NULL. Reporting them as valid would be a fabricated
    // verdict; reporting a bare `false` with no explanation would accuse a
    // fine estimate of breaking the contract.
    const { report_valid, report_errors, ...legacy } = storedRow;
    const report = decodeTranscriptRow(legacy)!;
    expect(report.reportValid).toBe(false);
    expect(report.reportErrors).toHaveLength(1);
    expect(report.reportErrors[0]).toMatch(/not (been )?(validated|checked)|before .*validation/i);
  });

  it("never throws on a corrupt JSON column", () => {
    const report = decodeTranscriptRow({ ...storedRow, cost_architect_response: "{not json" })!;
    expect(report.costArchitectResponse).toBeNull();
    expect(report.approvalGate).toBe("auto_approved");
  });

  it("falls back to `unknown` when the stored gate is missing", () => {
    const report = decodeTranscriptRow({ ...storedRow, approval_gate: null })!;
    expect(report.approvalGate).toBe("unknown");
  });

  it("ignores a stored gate value outside the vocabulary", () => {
    const report = decodeTranscriptRow({ ...storedRow, approval_gate: "looks_fine" })!;
    expect(report.approvalGate).toBe("unknown");
  });
});
