import { afterEach, describe, expect, it, vi } from "vitest";

import { fetchCopilotOrgMetrics } from "../src/copilot";
import { commitFile } from "../src/github";

// GitHub's REST API rejects requests without a User-Agent (403). Node's fetch
// adds one implicitly but the Workers runtime does not, so every GitHub call
// must set it explicitly.
function stubFetch(responses: Array<{ status: number; body: unknown }>) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: any, init?: RequestInit) => {
      calls.push({ url: String(input), init });
      const r = responses[Math.min(calls.length - 1, responses.length - 1)];
      return new Response(JSON.stringify(r.body), { status: r.status });
    })
  );
  return calls;
}

function userAgent(init?: RequestInit): string | null {
  return new Headers(init?.headers).get("User-Agent");
}

afterEach(() => vi.unstubAllGlobals());

describe("GitHub API requests send a User-Agent", () => {
  it("commitFile sets it on the SHA lookup and the PUT", async () => {
    const calls = stubFetch([
      { status: 404, body: {} },
      { status: 201, body: {} },
    ]);
    await commitFile("o/r", "main", "telemetry/x.csv", "a,b\n", "msg", "tok");
    expect(calls).toHaveLength(2);
    for (const c of calls) expect(userAgent(c.init)).toBeTruthy();
  });

  it("fetchCopilotOrgMetrics sets it on the report request", async () => {
    const calls = stubFetch([{ status: 200, body: { download_links: [] } }]);
    await fetchCopilotOrgMetrics("org", "tok");
    expect(userAgent(calls[0].init)).toBeTruthy();
  });
});

describe("Copilot metrics API base", () => {
  it("targets a GHE.com API host when configured", async () => {
    const calls = stubFetch([{ status: 200, body: { download_links: [] } }]);
    await fetchCopilotOrgMetrics("vna", "tok", "https://api.example.ghe.com/");
    expect(calls[0].url).toBe(
      "https://api.example.ghe.com/orgs/vna/copilot/metrics/reports/org-28-day/latest"
    );
  });
});
