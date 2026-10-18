import { describe, expect, it } from "vitest";

import {
  extractTraceMeta,
  normalizeAppInsightsRows,
  normalizeCopilotRecords,
  toCsv,
} from "../src/normalize";

/**
 * Builds one App Insights `dependencies` row in the shape produced by
 * `rowsToObjects(...)` for the harvester KQL. Defaults
 * mirror what KQL actually emits: `tostring()` of an ABSENT dynamic key
 * yields the empty string, never null, and `toint()` of an absent key
 * yields null.
 */
function aiRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    timestamp: "2026-08-23T10:00:00.000Z",
    operation_Id: "",
    operation_ParentId: "",
    convId: "",
    model: "",
    inputTokens: null,
    outputTokens: null,
    cacheRead: null,
    cacheWrite: null,
    reasoningTokens: null,
    rawMessageText: "",
    ...overrides,
  };
}

describe("normalizeAppInsightsRows — token accounting", () => {
  it("backs cache tokens out of the OTel-inclusive input count", () => {
    const [row] = normalizeAppInsightsRows([
      aiRow({ convId: "c1", inputTokens: 1000, cacheRead: 600, cacheWrite: 100 }),
    ]);
    expect(row.input_uncached).toBe(300);
    expect(row.cache_read).toBe(600);
    expect(row.cache_write).toBe(100);
  });

  it("clamps a negative uncached count to zero rather than emitting it", () => {
    const [row] = normalizeAppInsightsRows([
      aiRow({ convId: "c1", inputTokens: 100, cacheRead: 900, cacheWrite: 50 }),
    ]);
    expect(row.input_uncached).toBe(0);
  });

  it("leaves input_uncached null when the span reported no input tokens", () => {
    const [row] = normalizeAppInsightsRows([aiRow({ convId: "c1", cacheRead: 5 })]);
    expect(row.input_uncached).toBeNull();
  });

  it("subtracts reasoning out of output so `output` is the pre-reasoning BASE", () => {
    // OTel reports gen_ai.usage.output_tokens INCLUSIVE of reasoning, but the
    // telemetry schema (decision D-B) defines `output` as the base, which the
    // engine multiplies by reasoning_multiplier. Reporting the inclusive
    // figure double-counts reasoning on every calibrated archetype.
    const [row] = normalizeAppInsightsRows([
      aiRow({ convId: "c1", outputTokens: 800, reasoningTokens: 300 }),
    ]);
    expect(row.output).toBe(500);
    expect(row.reasoning).toBe(300);
  });

  it("leaves output untouched when no reasoning was reported", () => {
    const [row] = normalizeAppInsightsRows([aiRow({ convId: "c1", outputTokens: 800 })]);
    expect(row.output).toBe(800);
    expect(row.reasoning).toBeNull();
  });

  it("clamps output at zero when reasoning exceeds the reported output", () => {
    const [row] = normalizeAppInsightsRows([
      aiRow({ convId: "c1", outputTokens: 100, reasoningTokens: 400 }),
    ]);
    expect(row.output).toBe(0);
    expect(row.reasoning).toBe(400);
  });

  it("keeps output null when the span reported no output at all", () => {
    const [row] = normalizeAppInsightsRows([aiRow({ convId: "c1", reasoningTokens: 400 })]);
    expect(row.output).toBeNull();
  });
});

describe("normalizeAppInsightsRows — run correlation", () => {
  it("does not collapse uncorrelated spans into one fake run", () => {
    // KQL tostring() of an absent dynamic key returns "", not null, so a
    // `??` chain never fires and every uncorrelated span would share the
    // empty-string run id -- inflating turns_per_run without bound.
    const rows = normalizeAppInsightsRows([aiRow(), aiRow(), aiRow()]);
    const ids = new Set(rows.map((r) => r.run_id));
    expect(ids.size).toBe(3);
    expect(ids.has("")).toBe(false);
    expect(rows.every((r) => r.turn_index === 0)).toBe(true);
  });

  it("keys runs on operation_Id (one agent invocation)", () => {
    const rows = normalizeAppInsightsRows([
      aiRow({ operation_Id: "op-1" }),
      aiRow({ operation_Id: "op-1" }),
    ]);
    expect(rows.map((r) => r.run_id)).toEqual(["op-1", "op-1"]);
    expect(rows.map((r) => r.turn_index)).toEqual([0, 1]);
  });

  it("prefers operation_Id over convId, which spans a whole chat session", () => {
    const rows = normalizeAppInsightsRows([
      aiRow({ convId: "session-1", operation_Id: "op-1" }),
      aiRow({ convId: "session-1", operation_Id: "op-2" }),
    ]);
    expect(rows.map((r) => r.run_id)).toEqual(["op-1", "op-2"]);
    expect(rows.map((r) => r.parent_run_id)).toEqual(["session-1", "session-1"]);
  });

  it("falls back to convId when operation_Id is the empty string", () => {
    const [row] = normalizeAppInsightsRows([aiRow({ convId: "c1" })]);
    expect(row.run_id).toBe("c1");
    expect(row.parent_run_id).toBeNull();
  });

  it("numbers turns per run in arrival order, independently", () => {
    const rows = normalizeAppInsightsRows([
      aiRow({ operation_Id: "a" }),
      aiRow({ operation_Id: "b" }),
      aiRow({ operation_Id: "a" }),
      aiRow({ operation_Id: "a" }),
      aiRow({ operation_Id: "b" }),
    ]);
    expect(rows.map((r) => [r.run_id, r.turn_index])).toEqual([
      ["a", 0],
      ["b", 0],
      ["a", 1],
      ["a", 2],
      ["b", 1],
    ]);
  });

  it("leaves parent_run_id null when there is no conversation id", () => {
    const [row] = normalizeAppInsightsRows([aiRow({ operation_Id: "op-1" })]);
    expect(row.parent_run_id).toBeNull();
  });
});

describe("normalizeAppInsightsRows — fields left null on purpose", () => {
  it("never invents retry_of or tool_calls_count", () => {
    const rows = normalizeAppInsightsRows([
      aiRow({ convId: "c1", inputTokens: 10, outputTokens: 10 }),
      aiRow({ convId: "c1", inputTokens: 10, outputTokens: 10 }),
    ]);
    expect(rows.every((r) => r.retry_of === null)).toBe(true);
    expect(rows.every((r) => r.tool_calls_count === null)).toBe(true);
  });

  it("leaves model_id null when the span carries no model attribute", () => {
    const [row] = normalizeAppInsightsRows([aiRow({ convId: "c1" })]);
    expect(row.model_id).toBeNull();
  });
});

describe("normalizeAppInsightsRows — archetype tagging", () => {
  it("takes the archetype from the TRACE_META project tag", () => {
    const [row] = normalizeAppInsightsRows([
      aiRow({
        convId: "c1",
        rawMessageText:
          "some preamble [TRACE_META] work_item_id=1234 project=billing agent=coder run_attempt=2 trailing",
      }),
    ]);
    expect(row.archetype).toBe("billing");
  });

  it("applies a marker found on a later turn to the whole run", () => {
    const rows = normalizeAppInsightsRows([
      aiRow({ operation_Id: "op-1" }),
      aiRow({ operation_Id: "op-2" }),
      aiRow({
        operation_Id: "op-1",
        rawMessageText: "[TRACE_META] work_item_id=42 project=mow2 agent=backend-reviewer run_attempt=1",
      }),
    ]);
    expect(rows.map((r) => r.archetype)).toEqual(["mow2", null, "mow2"]);
  });

  it("leaves the archetype null rather than fabricating one when untagged", () => {
    const [row] = normalizeAppInsightsRows([
      aiRow({ convId: "c1", rawMessageText: "ordinary chat text with no marker" }),
    ]);
    expect(row.archetype).toBeNull();
  });
});

describe("extractTraceMeta", () => {
  it("returns all-null for absent text", () => {
    expect(extractTraceMeta(null)).toEqual({
      workItemId: null,
      project: null,
      agent: null,
      runAttempt: null,
    });
    expect(extractTraceMeta(undefined)).toEqual({
      workItemId: null,
      project: null,
      agent: null,
      runAttempt: null,
    });
    expect(extractTraceMeta("")).toEqual({
      workItemId: null,
      project: null,
      agent: null,
      runAttempt: null,
    });
  });

  it("returns all-null for a marker it cannot parse", () => {
    expect(extractTraceMeta("[TRACE_META] project=billing")).toEqual({
      workItemId: null,
      project: null,
      agent: null,
      runAttempt: null,
    });
  });

  it("parses a well-formed marker", () => {
    expect(
      extractTraceMeta("[TRACE_META] work_item_id=AB-42 project=billing agent=planner run_attempt=3")
    ).toEqual({ workItemId: "AB-42", project: "billing", agent: "planner", runAttempt: 3 });
  });

  it("reports a non-numeric or zero run_attempt as null", () => {
    expect(
      extractTraceMeta("[TRACE_META] work_item_id=1 project=p agent=a run_attempt=none").runAttempt
    ).toBeNull();
  });
});

describe("normalizeCopilotRecords", () => {
  it("leaves every token column null because the source cannot split them", () => {
    const [row] = normalizeCopilotRecords([
      { user_id: "u1", report_end_day: "2026-08-22", total_tokens_used: 5000, prompts: 12 },
    ]);
    expect(row.input_uncached).toBeNull();
    expect(row.cache_write).toBeNull();
    expect(row.cache_read).toBeNull();
    expect(row.output).toBeNull();
    expect(row.reasoning).toBeNull();
    expect(row.model_id).toBeNull();
    expect(row.retry_of).toBeNull();
  });

  it("tags its own coarse archetype and builds a stable per-user-per-day run id", () => {
    const [row] = normalizeCopilotRecords([{ user_id: "u1", report_end_day: "2026-08-22" }]);
    expect(row.archetype).toBe("copilot_org_daily_coarse");
    expect(row.run_id).toBe("copilot-org-u1-2026-08-22");
    expect(row.turn_index).toBe(0);
    expect(row.timestamp).toBe("2026-08-22T00:00:00.000Z");
  });
});

describe("toCsv", () => {
  const HEADER =
    "run_id,parent_run_id,archetype,model_id,turn_index,retry_of,input_uncached," +
    "cache_write,cache_read,output,reasoning,tool_calls_count,timestamp";

  it("emits the schema's column order, which refit.py reads positionally", () => {
    expect(toCsv([]).trim()).toBe(HEADER);
  });

  it("renders nulls as empty fields and quotes values containing a comma", () => {
    const csv = toCsv([
      {
        run_id: "r,1",
        parent_run_id: null,
        archetype: 'say "hi"',
        model_id: "gpt-4o",
        turn_index: 0,
        retry_of: null,
        input_uncached: 300,
        cache_write: null,
        cache_read: null,
        output: 500,
        reasoning: null,
        tool_calls_count: null,
        timestamp: "2026-08-23T10:00:00.000Z",
      },
    ]);
    const [header, line] = csv.trim().split("\n");
    expect(header).toBe(HEADER);
    expect(line).toBe(
      '"r,1",,"say ""hi""",gpt-4o,0,,300,,,500,,,2026-08-23T10:00:00.000Z'
    );
  });

  it("terminates the file with a newline", () => {
    expect(toCsv([]).endsWith("\n")).toBe(true);
  });
});
