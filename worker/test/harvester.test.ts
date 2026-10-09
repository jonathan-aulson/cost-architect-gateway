import { describe, expect, it, vi } from "vitest";

import type { CopilotDailyUserRecord } from "../src/copilot";
import { harvestStatus, runHarvest, type HarvestDeps } from "../src/harvester";
import type { Env } from "../src/types";

const env = {
  GITHUB_ORG: "acme",
  GITHUB_TELEMETRY_REPO: "acme/cost-architect",
  GITHUB_TELEMETRY_BRANCH: "main",
  GITHUB_COPILOT_TOKEN: "copilot-token",
  GITHUB_REPO_TOKEN: "repo-token",
} as unknown as Env;

const copilotRecords: CopilotDailyUserRecord[] = [
  { user_id: "u1", report_end_day: "2026-08-22", total_tokens_used: 10, prompts: 2 },
];

/**
 * Builds a dependency bundle whose every member is a spy, so a test can
 * assert what the harvester actually did instead of reaching the network.
 * Without injection a naive test would call api.github.com for real and
 * "pass" off a 401 that the harvester silently swallows.
 */
function deps(over: Partial<HarvestDeps> = {}) {
  return {
    fetchCopilot: vi.fn(async () => copilotRecords),
    commit: vi.fn(async () => {}),
    ...over,
  } as HarvestDeps & {
    fetchCopilot: ReturnType<typeof vi.fn>;
    commit: ReturnType<typeof vi.fn>;
  };
}

describe("runHarvest — failure is reported, not swallowed", () => {
  it("surfaces a throwing Copilot source in `errors` and commits nothing", async () => {
    const d = deps({
      fetchCopilot: vi.fn(async () => {
        throw new Error("GitHub Copilot metrics report request failed: 401 Bad credentials");
      }),
    });
    const result = await runHarvest(env, d);

    expect(result.errors.map((e) => e.source)).toEqual(["copilot"]);
    expect(result.errors[0].message).toMatch(/401/);
    expect(result.committed).toEqual([]);
    expect(d.commit).not.toHaveBeenCalled();
  });

  it("surfaces a failing commit as an error for that source", async () => {
    const d = deps({
      commit: vi.fn(async () => {
        throw new Error("GitHub commit of telemetry/x.csv failed: 404 Not Found");
      }),
    });
    const result = await runHarvest(env, d);

    expect(result.errors.map((e) => e.source)).toEqual(["copilot"]);
    expect(result.committed).toEqual([]);
  });
});

describe("runHarvest — row counts distinguish 'nothing there' from 'it broke'", () => {
  it("reports zero rows without inventing an error", async () => {
    const d = deps({ fetchCopilot: vi.fn(async () => []) });
    const result = await runHarvest(env, d);

    expect(result.errors).toEqual([]);
    expect(result.committed).toEqual([]);
    expect(result.rowCounts).toEqual({ copilot: 0 });
    expect(d.commit).not.toHaveBeenCalled();
  });

  it("reports the row count on success and commits the normalized CSV", async () => {
    const d = deps();
    const result = await runHarvest(env, d);

    expect(result.errors).toEqual([]);
    expect(result.rowCounts).toEqual({ copilot: 1 });
    expect(d.commit).toHaveBeenCalledTimes(1);
    const [header] = String(d.commit.mock.calls[0][3]).trim().split("\n");
    expect(header.split(",")[0]).toBe("run_id");
  });
});

describe("runHarvest — a re-run cannot clobber an earlier window", () => {
  it("gives each run its own commit path with a parseable window date", async () => {
    const first = await runHarvest(env, deps());
    const second = await runHarvest(env, deps());

    expect(first.committed).not.toEqual(second.committed);
    for (const path of [...first.committed, ...second.committed]) {
      expect(path).toMatch(/^telemetry\/copilot_org_daily_\d{4}-\d{2}-\d{2}_[0-9A-Za-z-]+\.csv$/);
    }
  });
});

describe("harvestStatus", () => {
  it("is 502 when any source errored", () => {
    expect(
      harvestStatus({
        committed: ["telemetry/a.csv"],
        errors: [{ source: "copilot", message: "401" }],
        rowCounts: { copilot: 0, other: 5 },
      })
    ).toBe(502);
  });

  it("is 409 when every source returned zero rows", () => {
    expect(harvestStatus({ committed: [], errors: [], rowCounts: { copilot: 0, other: 0 } })).toBe(
      409
    );
  });

  it("is 200 when at least one source produced rows and nothing errored", () => {
    expect(
      harvestStatus({
        committed: ["telemetry/a.csv"],
        errors: [],
        rowCounts: { copilot: 0, other: 3 },
      })
    ).toBe(200);
  });

  it("prefers 502 over 409 so a total failure never reads as 'no data yet'", () => {
    expect(
      harvestStatus({
        committed: [],
        errors: [{ source: "copilot", message: "401" }],
        rowCounts: { copilot: 0, other: 0 },
      })
    ).toBe(502);
  });
});
