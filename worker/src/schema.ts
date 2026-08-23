/**
 * A TypeScript mirror of `schemas/estimate_report.schema.json` in the
 * Cost Architect repo (the authoritative contract).
 *
 * Why hand-written rather than a JSON Schema library: this module runs in a
 * Worker, where every kilobyte of bundle is startup latency, and the
 * contract is small, closed and stable. The tradeoff is that the mirror can
 * drift, which is exactly what `test/schema.test.ts` guards -- it validates
 * a byte-for-byte capture of real `engine.cli` output.
 *
 * Two invariants this file exists to enforce:
 *
 * 1. **No currency, anywhere.** Every object in the contract is closed
 *    (`additionalProperties: false`), so a persona response carrying
 *    `estimated_cost_usd` is *rejected*, not quietly passed through. The
 *    Worker never runs Python's jsonschema, so this is the ONE place that
 *    invariant can be enforced against the Cost Architect's reply.
 * 2. **All five token classes are always present**, so a consumer never has
 *    to tell "zero" apart from "not reported".
 *
 * It reports EVERY problem it finds, not the first: an operator debugging a
 * drifting persona needs the whole list, and a validator that stops at the
 * first error turns one fix-and-rerun cycle into ten.
 *
 * Deliberately free of `cloudflare:` imports so plain-Node vitest can load
 * it -- same reason `gate.ts` is its own module (see vitest.config.ts).
 */

export const TOKEN_CLASSES = [
  "input_uncached",
  "input_cache_write",
  "input_cache_read",
  "output",
  "output_reasoning",
] as const;

const NODE_TYPES = ["org", "team", "project", "task"] as const;
const ASSUMPTION_SOURCES = ["user", "default", "archetype", "model_profile"] as const;
const ARCHETYPE_PROVENANCE = ["seeded", "calibrated"] as const;
const PROFILE_PROVENANCE = ["published", "inferred", "seeded"] as const;

/** Semver, matching the schema's pattern -- no leading zeros, three parts. */
const SEMVER = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

type Ctx = { errors: string[] };
type Check = (ctx: Ctx, path: string, value: unknown) => void;

const ROOT = "(root)";

function fail(ctx: Ctx, path: string, message: string): void {
  ctx.errors.push(`${path === "" ? ROOT : path}: ${message}`);
}

function child(path: string, key: string): string {
  return path === "" ? key : `${path}.${key}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A short, non-leaky description of what we actually got, for the message. */
function describeValue(value: unknown): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (Array.isArray(value)) return "an array";
  if (typeof value === "number" && !Number.isFinite(value)) return `the non-finite number ${value}`;
  if (typeof value === "string") return "a string";
  return `a ${typeof value}`;
}

/** JSON has no undefined, so an explicitly-undefined key counts as absent. */
function isPresent(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key) && obj[key] !== undefined;
}

// --- leaf checks ---------------------------------------------------------

/** Anything at all (the schema's `true`), used for `assumptions[].value`. */
const anyValue: Check = () => {};

function str(opts: { minLength?: number; pattern?: RegExp } = {}): Check {
  return (ctx, path, value) => {
    if (typeof value !== "string") {
      fail(ctx, path, `expected a string, got ${describeValue(value)}`);
      return;
    }
    if (opts.minLength !== undefined && value.length < opts.minLength) {
      fail(ctx, path, `expected a string of at least ${opts.minLength} character(s)`);
    }
    if (opts.pattern && !opts.pattern.test(value)) {
      fail(ctx, path, `"${value}" does not match ${String(opts.pattern)}`);
    }
  };
}

function num(opts: { minimum?: number; maximum?: number } = {}): Check {
  return (ctx, path, value) => {
    // Number.isFinite also rejects NaN/Infinity: JSON cannot round-trip
    // them, so a report carrying one is already broken for any consumer.
    if (typeof value !== "number" || !Number.isFinite(value)) {
      fail(ctx, path, `expected a finite number, got ${describeValue(value)}`);
      return;
    }
    if (opts.minimum !== undefined && value < opts.minimum) {
      fail(ctx, path, `expected a number >= ${opts.minimum}, got ${value}`);
    }
    if (opts.maximum !== undefined && value > opts.maximum) {
      fail(ctx, path, `expected a number <= ${opts.maximum}, got ${value}`);
    }
  };
}

function integer(opts: { minimum?: number } = {}): Check {
  return (ctx, path, value) => {
    if (typeof value !== "number" || !Number.isInteger(value)) {
      fail(ctx, path, `expected an integer, got ${describeValue(value)}`);
      return;
    }
    if (opts.minimum !== undefined && value < opts.minimum) {
      fail(ctx, path, `expected an integer >= ${opts.minimum}, got ${value}`);
    }
  };
}

const boolean: Check = (ctx, path, value) => {
  if (typeof value !== "boolean") fail(ctx, path, `expected a boolean, got ${describeValue(value)}`);
};

function enumOf(values: readonly string[]): Check {
  return (ctx, path, value) => {
    if (typeof value !== "string" || !values.includes(value)) {
      fail(
        ctx,
        path,
        `expected one of ${values.map((v) => `"${v}"`).join(", ")}, got ${
          typeof value === "string" ? `"${value}"` : describeValue(value)
        }`
      );
    }
  };
}

/** `$defs/unit_interval` -- a share, never a count and never a rate. */
const unitInterval = num({ minimum: 0, maximum: 1 });

// --- composite checks ----------------------------------------------------

function arrayOf(item: Check): Check {
  return (ctx, path, value) => {
    if (!Array.isArray(value)) {
      fail(ctx, path, `expected an array, got ${describeValue(value)}`);
      return;
    }
    value.forEach((entry, index) => item(ctx, child(path, String(index)), entry));
  };
}

/**
 * A closed object: unlisted keys are errors, which is what makes
 * `estimated_cost_usd` fail instead of sailing through as extra baggage.
 */
function object(spec: {
  required?: readonly string[];
  properties: Record<string, Check>;
}): Check {
  const required = spec.required ?? [];
  return (ctx, path, value) => {
    if (!isPlainObject(value)) {
      fail(ctx, path, `expected an object, got ${describeValue(value)}`);
      return;
    }
    for (const key of required) {
      if (!isPresent(value, key)) fail(ctx, child(path, key), "required property is missing");
    }
    for (const key of Object.keys(value)) {
      if (!(key in spec.properties)) {
        fail(ctx, child(path, key), `unknown property "${key}" is not allowed by the contract`);
        continue;
      }
      if (isPresent(value, key)) spec.properties[key](ctx, child(path, key), value[key]);
    }
  };
}

/** An open map (`additionalProperties: <schema>`), e.g. model id -> profile. */
function mapOf(valueCheck: Check): Check {
  return (ctx, path, value) => {
    if (!isPlainObject(value)) {
      fail(ctx, path, `expected an object, got ${describeValue(value)}`);
      return;
    }
    for (const key of Object.keys(value)) {
      if (isPresent(value, key)) valueCheck(ctx, child(path, key), value[key]);
    }
  };
}

/** Builds `{input_uncached: check, ...}` for all five classes at once. */
function forEachTokenClass(check: Check): Record<string, Check> {
  return Object.fromEntries(TOKEN_CLASSES.map((name) => [name, check]));
}

// --- the contract itself -------------------------------------------------

const percentileTriplet = object({
  required: ["p50", "p80", "p95"],
  properties: { p50: num({ minimum: 0 }), p80: num({ minimum: 0 }), p95: num({ minimum: 0 }) },
});

const percentiles = object({
  required: TOKEN_CLASSES,
  properties: forEachTokenClass(percentileTriplet),
});

const tokenWeights = object({
  required: TOKEN_CLASSES,
  properties: forEachTokenClass(num({ minimum: 0 })),
});

const modelUsage = object({
  required: ["percentiles", "event_rates", "expected_runs_per_period"],
  properties: {
    percentiles,
    event_rates: object({
      required: ["overflow", "threshold_crossed"],
      properties: { overflow: unitInterval, threshold_crossed: unitInterval },
    }),
    expected_runs_per_period: num({ minimum: 0 }),
  },
});

const node = object({
  required: ["node_type", "node_id", "by_model"],
  properties: {
    node_type: enumOf(NODE_TYPES),
    node_id: str(),
    by_model: mapOf(modelUsage),
  },
});

const estimateReport = object({
  required: [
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
  ],
  properties: {
    schema_version: str({ pattern: SEMVER }),
    generated_at: str({ minLength: 1 }),
    estimate_id: str(),
    trials: integer({ minimum: 1 }),
    seed: integer(),
    token_weights: tokenWeights,
    assumptions: arrayOf(
      object({
        required: ["name", "value", "source"],
        properties: {
          name: str(),
          value: anyValue,
          source: enumOf(ASSUMPTION_SOURCES),
          note: str(),
        },
      })
    ),
    provenance: object({
      required: ["seeded_share", "calibrated_share", "archetypes"],
      properties: {
        seeded_share: unitInterval,
        calibrated_share: unitInterval,
        archetypes: arrayOf(
          object({
            required: ["archetype", "provenance", "sample_size"],
            properties: {
              archetype: str(),
              provenance: enumOf(ARCHETYPE_PROVENANCE),
              sample_size: integer({ minimum: 0 }),
              drift: boolean,
              carried_forward: arrayOf(str()),
              weighted_share: unitInterval,
            },
          })
        ),
      },
    }),
    model_profiles: mapOf(
      object({
        required: ["family", "provenance"],
        properties: { family: str(), provenance: enumOf(PROFILE_PROVENANCE) },
      })
    ),
    rollup: node,
    nodes: mapOf(node),
    per_run: node,
    tornado: arrayOf(
      object({
        required: ["assumption", "variance", "variance_share"],
        properties: {
          assumption: str(),
          variance: num({ minimum: 0 }),
          variance_share: num(),
        },
      })
    ),
    limitations: arrayOf(str()),
  },
});

/**
 * Validates a candidate estimate report against the mirrored contract.
 *
 * Never throws and never mutates `value`; returns every problem it found.
 * An empty `errors` array is the only thing that makes `valid` true.
 */
export function validateEstimateReport(value: unknown): { valid: boolean; errors: string[] } {
  const ctx: Ctx = { errors: [] };
  estimateReport(ctx, "", value);
  return { valid: ctx.errors.length === 0, errors: ctx.errors };
}
