import { describe, expect, it, vi } from "vitest";

import type { AppInsightsQueryResult } from "../src/appinsights";
import type { CopilotDailyUserRecord } from "../src/copilot";
import { harvestStatus, runHarvest, type HarvestDeps } from "../src/harvester";
import type { Env } from "../src/types";

const env = {
  GITHUB_ORG: "acme",
  GITHUB_TELEMETRY_REPO: "acme/cost-architect",
  GITHUB_TELEMETRY_BRANCH: "main",
  GITHUB_COPILOT_TOKEN: "copilot-token",
  GITHUB_REPO_TOKEN: "repo-token",
  APPINSIGHTS_APP_ID: "app-id",
  APPINSIGHTS_API_KEY: "api-key",
} as unknown as Env;

/** One App Insights span in the columnar shape the query API returns. */
function insightsResult(convIds: string[]): AppInsightsQueryResult {
  return {
    tables: [
      {
        name: "PrimaryResult",
        columns: [
          { name: "timestamp", type: "datetime" },
          { name: "convId", type: "string" },
          { name: "inputTokens", type: "int" },
          { name: "outputTokens", type: "int" },
        ],
        rows: convIds.map((id) => ["2026-08-23T10:00:00.000Z", id, 1000, 400]),
      },
    ],
  };
}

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
    queryInsights: vi.fn(async () => insightsResult(["c1", "c1", "c2"])),
    commit: vi.fn(async () => {}),
    ...over,
  } as HarvestDeps & {
    fetchCopilot: ReturnType<typeof vi.fn>;
    queryInsights: ReturnType<typeof vi.fn>;
    commit: ReturnType<typeof vi.fn>;
  };
}

describe("runHarvest — failure is reported, not swallowed", () => {
  it("surfaces a throwing Copilot source in `errors` and still runs the other source", async () => {
    const d = deps({
      fetchCopilot: vi.fn(async () => {
        throw new Error("GitHub Copilot metrics report request failed: 401 Bad credentials");
      }),
    });
    const result = await runHarvest(env, d);

    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].source).toBe("copilot");
    expect(result.errors[0].message).toMatch(/401/);
    expect(result.committed.some((p) => p.includes("copilot"))).toBe(false);
    expect(result.committed.some((p) => p.includes("appinsights"))).toBe(true);
  });

  it("surfaces a throwing App Insights source in `errors`", async () => {
    const d = deps({
      queryInsights: vi.fn(async () => {
        throw new Error("Application Insights query failed: 403 Forbidden");
      }),
    });
    const result = await runHarvest(env, d);

    expect(result.errors.map((e) => e.source)).toEqual(["appinsights"]);
    expect(result.errors[0].message).toMatch(/403/);
  });

  it("reports both sources when both throw, and commits nothing", async () => {
    const d = deps({
      fetchCopilot: vi.fn(async () => {
        throw new Error("boom-copilot");
      }),
      queryInsights: vi.fn(async () => {
        throw new Error("boom-insights");
      }),
    });
    const result = await runHarvest(env, d);

    expect(result.errors.map((e) => e.source).sort()).toEqual(["appinsights", "copilot"]);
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

    expect(result.errors.map((e) => e.source).sort()).toEqual(["appinsights", "copilot"]);
    expect(result.committed).toEqual([]);
  });
});

describe("runHarvest — row counts distinguish 'nothing there' from 'it broke'", () => {
  it("reports zero rows per source without inventing an error", async () => {
    const d = deps({
      fetchCopilot: vi.fn(async () => []),
      queryInsights: vi.fn(async () => insightsResult([])),
    });
    const result = await runHarvest(env, d);

    expect(result.errors).toEqual([]);
    expect(result.committed).toEqual([]);
    expect(result.rowCounts).toEqual({ copilot: 0, appinsights: 0 });
    expect(d.commit).not.toHaveBeenCalled();
  });

  it("reports the row count each source actually produced on success", async () => {
    const d = deps();
    const result = await runHarvest(env, d);

    expect(result.errors).toEqual([]);
    expect(result.rowCounts).toEqual({ copilot: 1, appinsights: 3 });
    expect(result.committed).toHaveLength(2);
    expect(d.commit).toHaveBeenCalledTimes(2);
  });

  it("commits the normalized CSV, not the raw source payload", async () => {
    const d = deps();
    await runHarvest(env, d);

    const insightsCall = d.commit.mock.calls.find((c: any[]) => String(c[2]).includes("appinsights"))!;
    const csv = String(insightsCall[3]);
    const [header, ...lines] = csv.trim().split("\n");
    expect(header.split(",")[0]).toBe("run_id");
    expect(lines).toHaveLength(3);
    expect(lines[0].startsWith("c1,")).toBe(true);
  });
});

describe("runHarvest — a re-run cannot clobber an earlier window", () => {
  it("gives each run its own commit path", async () => {
    const first = await runHarvest(env, deps());
    const second = await runHarvest(env, deps());

    expect(first.committed).not.toEqual(second.committed);
    for (const path of [...first.committed, ...second.committed]) {
      // The window date has to stay parseable: refit.py's load_telemetry
      // filters files by the date embedded in the filename.
      expect(path).toMatch(
        /^telemetry\/(copilot_org_daily|appinsights)_\d{4}-\d{2}-\d{2}_[0-9A-Za-z-]+\.csv$/
      );
    }
  });
});

describe("harvestStatus", () => {
  it("is 502 when any source errored", () => {
    expect(
      harvestStatus({
        committed: ["telemetry/a.csv"],
        errors: [{ source: "copilot", message: "401" }],
        rowCounts: { copilot: 0, appinsights: 5 },
      })
    ).toBe(502);
  });

  it("is 409 when every source returned zero rows", () => {
    expect(harvestStatus({ committed: [], errors: [], rowCounts: { copilot: 0, appinsights: 0 } })).toBe(
      409
    );
  });

  it("is 200 when at least one source produced rows and nothing errored", () => {
    expect(
      harvestStatus({
        committed: ["telemetry/a.csv"],
        errors: [],
        rowCounts: { copilot: 0, appinsights: 3 },
      })
    ).toBe(200);
  });

  it("prefers 502 over 409 so a total failure never reads as 'no data yet'", () => {
    expect(
      harvestStatus({
        committed: [],
        errors: [{ source: "copilot", message: "401" }],
        rowCounts: { copilot: 0, appinsights: 0 },
      })
    ).toBe(502);
  });
});
