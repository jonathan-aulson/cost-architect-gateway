import { describe, expect, it, vi } from "vitest";
import { runAppInsightsHarvest, type HarvestDeps } from "../src/harvest";
import { queryAppInsights } from "../src/query";
import type { AppInsightsQueryResult } from "../src/kql";

const cred = { getToken: vi.fn(async () => ({ token: "tok" })) };

function result(convIds: string[]): AppInsightsQueryResult {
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
        rows: convIds.map((id) => ["2026-10-08T10:00:00Z", id, 1000, 400]),
      },
    ],
  };
}

function deps(convIds: string[]) {
  return {
    query: vi.fn(async () => result(convIds)),
    commit: vi.fn(async () => {}),
    writeFile: vi.fn(async () => {}),
  } as HarvestDeps & Record<"query" | "commit" | "writeFile", ReturnType<typeof vi.fn>>;
}

const commitCfg = { appId: "app", timespan: "P1D", repo: "o/r", branch: "main", repoToken: "t" };

describe("runAppInsightsHarvest", () => {
  it("commits a normalized CSV under telemetry/ with a date-first name", async () => {
    const d = deps(["c1", "c1", "c2"]);
    const out = await runAppInsightsHarvest(commitCfg, cred, d);
    expect(out.rows).toBe(3);
    expect(out.destination).toMatch(/^telemetry\/appinsights_\d{4}-\d{2}-\d{2}_[0-9A-Za-z-]+\.csv$/);
    const csv = String(d.commit.mock.calls[0][3]);
    expect(csv.split("\n")[0].startsWith("run_id,")).toBe(true);
    expect(csv.trim().split("\n")).toHaveLength(4);
  });

  it("writes locally and never commits on a dry run", async () => {
    const d = deps(["c1"]);
    const out = await runAppInsightsHarvest({ appId: "app", timespan: "P1D", outDir: "out/" }, cred, d);
    expect(d.commit).not.toHaveBeenCalled();
    expect(d.writeFile).toHaveBeenCalledTimes(1);
    expect(out.destination).toMatch(/^out\/appinsights_/);
  });

  it("returns zero rows without writing or committing", async () => {
    const d = deps([]);
    const out = await runAppInsightsHarvest(commitCfg, cred, d);
    expect(out).toEqual({ rows: 0, destination: null });
    expect(d.commit).not.toHaveBeenCalled();
  });

  it("propagates a commit failure", async () => {
    const d = deps(["c1"]);
    d.commit.mockRejectedValueOnce(new Error("404"));
    await expect(runAppInsightsHarvest(commitCfg, cred, d)).rejects.toThrow("404");
  });

  it("refuses to commit without repo credentials", async () => {
    await expect(runAppInsightsHarvest({ appId: "a", timespan: "P1D" }, cred, deps(["c1"]))).rejects.toThrow(
      /requires/
    );
  });
});

describe("queryAppInsights", () => {
  it("sends the Entra bearer token and the KQL body", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify(result([])), { status: 200 }));
    await queryAppInsights("my-app", cred, "dependencies", "P1D", f as unknown as typeof fetch);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain("/v1/apps/my-app/query");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    expect(JSON.parse(String(init.body))).toEqual({ query: "dependencies", timespan: "P1D" });
  });

  it("surfaces a 403 from missing Monitoring Reader", async () => {
    const f = vi.fn(async () => new Response("Forbidden", { status: 403 }));
    await expect(queryAppInsights("a", cred, "q", "P1D", f as unknown as typeof fetch)).rejects.toThrow(/403/);
  });

  it("fails clearly when no token can be acquired", async () => {
    await expect(queryAppInsights("a", { getToken: async () => null }, "q")).rejects.toThrow(/az login/);
  });
});
