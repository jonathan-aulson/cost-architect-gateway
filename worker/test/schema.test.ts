import { describe, expect, it } from "vitest";

import golden from "./fixtures/estimate_report.golden.json";
import { validateEstimateReport } from "../src/schema";

/**
 * `estimate_report.golden.json` is a byte-for-byte capture of a real
 * `python -m engine.cli` run (seed 42, 200 trials, generated_at pinned), so
 * these tests fail if the gateway's mirror of
 * `schemas/estimate_report.schema.json` drifts from what the engine emits.
 *
 * The single most important case is `estimated_cost_usd`: the Worker never
 * runs jsonschema, so this validator's rejection of unknown top-level keys
 * is the ONLY place the "token counts, never currency" invariant can be
 * enforced against whatever the Cost Architect persona returns.
 */

/** Structured clone of the golden report, so a mutation cannot leak between tests. */
function report(): Record<string, any> {
  return JSON.parse(JSON.stringify(golden));
}

const MODEL = "claude-sonnet-4";

describe("validateEstimateReport", () => {
  it("accepts the golden report produced by engine.cli", () => {
    const result = validateEstimateReport(golden);
    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it("does not mutate the value it validates", () => {
    const before = JSON.stringify(golden);
    validateEstimateReport(golden);
    expect(JSON.stringify(golden)).toBe(before);
  });

  it("rejects a report with no `rollup`", () => {
    const value = report();
    delete value.rollup;
    const result = validateEstimateReport(value);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("rollup"))).toBe(true);
  });

  it("rejects a missing token class inside `percentiles`", () => {
    const value = report();
    delete value.rollup.by_model[MODEL].percentiles.output_reasoning;
    const result = validateEstimateReport(value);
    expect(result.valid).toBe(false);
    expect(
      result.errors.some((e) => e.includes("percentiles") && e.includes("output_reasoning"))
    ).toBe(true);
  });

  it("rejects a missing percentile inside a token class triplet", () => {
    const value = report();
    delete value.rollup.by_model[MODEL].percentiles.output.p95;
    const result = validateEstimateReport(value);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("output") && e.includes("p95"))).toBe(true);
  });

  it("rejects an added top-level `estimated_cost_usd` (the no-currency invariant)", () => {
    const value = report();
    value.estimated_cost_usd = 1234.56;
    const result = validateEstimateReport(value);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("estimated_cost_usd"))).toBe(true);
  });

  it("rejects a currency field smuggled into a nested object too", () => {
    const value = report();
    value.rollup.by_model[MODEL].estimated_cost_usd = 9.99;
    const result = validateEstimateReport(value);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("estimated_cost_usd"))).toBe(true);
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["an array", [{ schema_version: "1.0.0" }]],
    ["a string of JSON", JSON.stringify(golden)],
    ["a number", 7],
    ["a boolean", true],
  ])("rejects %s, which is not an object", (_label, value) => {
    const result = validateEstimateReport(value);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it("reports every missing required key for `{}`, not just the first", () => {
    const result = validateEstimateReport({});
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(1);
    for (const key of [
      "schema_version",
      "generated_at",
      "trials",
      "seed",
      "token_weights",
      "assumptions",
      "provenance",
      "model_profiles",
      "rollup",
      "tornado",
      "limitations",
    ]) {
      expect(result.errors.some((e) => e.includes(key))).toBe(true);
    }
  });

  it("reports several independent problems from one pass", () => {
    const value = report();
    delete value.rollup;
    delete value.limitations;
    value.trials = "two hundred";
    value.estimated_cost_usd = 5;
    const result = validateEstimateReport(value);
    expect(result.valid).toBe(false);
    for (const fragment of ["rollup", "limitations", "trials", "estimated_cost_usd"]) {
      expect(result.errors.some((e) => e.includes(fragment))).toBe(true);
    }
  });

  it("rejects a token_weights block that is missing a class", () => {
    const value = report();
    delete value.token_weights.input_cache_read;
    const result = validateEstimateReport(value);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("input_cache_read"))).toBe(true);
  });

  it("rejects an out-of-range unit interval", () => {
    const value = report();
    value.provenance.seeded_share = 1.5;
    const result = validateEstimateReport(value);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("seeded_share"))).toBe(true);
  });

  it("rejects an unknown enum value", () => {
    const value = report();
    value.provenance.archetypes[0].provenance = "vibes";
    const result = validateEstimateReport(value);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("provenance"))).toBe(true);
  });

  it("rejects a non-semver schema_version", () => {
    const value = report();
    value.schema_version = "1.0";
    const result = validateEstimateReport(value);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("schema_version"))).toBe(true);
  });

  it("rejects a non-integer trials and a trials below 1", () => {
    const a = report();
    a.trials = 1.5;
    expect(validateEstimateReport(a).valid).toBe(false);
    const b = report();
    b.trials = 0;
    expect(validateEstimateReport(b).valid).toBe(false);
  });

  it("rejects a node whose node_type is not in the tree vocabulary", () => {
    const value = report();
    value.rollup.node_type = "galaxy";
    const result = validateEstimateReport(value);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("node_type"))).toBe(true);
  });

  it("accepts a report without the optional `nodes`, `per_run` and `estimate_id`", () => {
    const value = report();
    delete value.nodes;
    delete value.per_run;
    delete value.estimate_id;
    const result = validateEstimateReport(value);
    expect(result.errors).toEqual([]);
    expect(result.valid).toBe(true);
  });

  it("still validates the optional `nodes` and `per_run` when present", () => {
    const value = report();
    delete value.nodes["project:all"].node_id;
    value.per_run.by_model[MODEL].event_rates.overflow = 42;
    const result = validateEstimateReport(value);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("project:all"))).toBe(true);
    expect(result.errors.some((e) => e.includes("per_run") && e.includes("overflow"))).toBe(true);
  });

  it("rejects a tornado entry missing variance_share", () => {
    const value = report();
    delete value.tornado[0].variance_share;
    const result = validateEstimateReport(value);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("variance_share"))).toBe(true);
  });

  it("rejects an assumption with a source nobody chose", () => {
    const value = report();
    value.assumptions[0].source = "guess";
    const result = validateEstimateReport(value);
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.includes("source"))).toBe(true);
  });

  it("keeps NaN and Infinity out, since JSON cannot carry them back", () => {
    const value = report();
    value.rollup.by_model[MODEL].percentiles.output.p50 = Number.NaN;
    expect(validateEstimateReport(value).valid).toBe(false);
  });
});
