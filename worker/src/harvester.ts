import type { Env, TelemetryRow } from "./types";
import { fetchCopilotOrgMetrics } from "./copilot";
import { normalizeCopilotRecords, toCsv } from "./normalize";
import { commitFile } from "./github";

/**
 * Everything `runHarvest` reaches the outside world with. Injected so the
 * harvest can be exercised without live calls to api.github.com and the
 * GitHub API -- a test that used the real functions would make
 * network calls and then "pass" off a 401 that the old implementation
 * silently swallowed.
 */
export interface HarvestDeps {
  fetchCopilot: typeof fetchCopilotOrgMetrics;
  commit: typeof commitFile;
}

export const defaultDeps: HarvestDeps = {
  fetchCopilot: fetchCopilotOrgMetrics,
  commit: commitFile,
};

export interface HarvestResult {
  /** Repo-relative paths committed this run. */
  committed: string[];
  /** One entry per source that threw. An empty array means every source ran. */
  errors: Array<{ source: string; message: string }>;
  /**
   * Normalized rows produced per source. Zero is a legitimate outcome ("no
   * telemetry in the window") and MUST stay distinguishable from a failure,
   * which is exactly what the previous `{committed: []}` return could not do.
   */
  rowCounts: Record<string, number>;
}

/**
 * Maps a harvest outcome onto the status code `POST /api/harvest` returns.
 *
 * Kept here rather than in index.ts because index.ts imports the `agents`
 * SDK, which pulls in `cloudflare:workers` and cannot be loaded by the
 * plain-Node test runner.
 */
export function harvestStatus(result: HarvestResult): number {
  // A failure outranks emptiness: an all-sources-threw harvest also has zero
  // rows, and reporting that as "no data yet" is the exact confusion this
  // whole task exists to remove.
  if (result.errors.length > 0) return 502;
  const counts = Object.values(result.rowCounts);
  if (counts.length > 0 && counts.every((n) => n === 0)) return 409;
  return 200;
}

/**
 * A per-invocation suffix for commit paths. The old path was
 * `telemetry/appinsights_${today}.csv`, committed with the existing blob
 * sha, so a second harvest on the same day REPLACED the first file with a
 * different 24h window and permanently lost the non-overlapping rows.
 *
 * The `%Y-%m-%d` window date stays at the front of the filename because
 * refit.py's `load_telemetry` filters files by the date it parses out of
 * the name.
 */
function harvestRunSuffix(now: Date): string {
  const hhmmss = now.toISOString().slice(11, 19).replace(/:/g, "");
  return `${hhmmss}Z-${crypto.randomUUID().slice(0, 8)}`;
}

/**
 * Nightly harvest of GitHub Copilot org metrics: normalize into the standard
 * CSV schema and commit into cost-architect/telemetry/. Runs ahead of the
 * existing nightly-refit.yml GitHub Action so fresh data is in place when it
 * fires.
 *
 * Application Insights is NOT harvested here: Workers have no Entra identity,
 * so that source lives in the standalone `harvester/` package. The source
 * list stays generic so failures are never swallowed: each lands in `errors`
 * and the caller decides what to do about it.
 */
export async function runHarvest(env: Env, deps: HarvestDeps = defaultDeps): Promise<HarvestResult> {
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const suffix = harvestRunSuffix(now);

  const committed: string[] = [];
  const errors: HarvestResult["errors"] = [];
  const rowCounts: Record<string, number> = {};

  const harvestSource = async (
    source: string,
    filePrefix: string,
    commitMessage: string,
    collect: () => Promise<TelemetryRow[]>
  ): Promise<void> => {
    try {
      const rows = await collect();
      rowCounts[source] = rows.length;
      if (rows.length === 0) return;
      const path = `telemetry/${filePrefix}_${today}_${suffix}.csv`;
      await deps.commit(
        env.GITHUB_TELEMETRY_REPO,
        env.GITHUB_TELEMETRY_BRANCH,
        path,
        toCsv(rows),
        commitMessage,
        env.GITHUB_REPO_TOKEN
      );
      committed.push(path);
    } catch (err: any) {
      const message = String(err?.message ?? err);
      console.error(`${source} harvest failed:`, err);
      errors.push({ source, message });
      // Leave rowCounts[source] at whatever was recorded before the throw:
      // a commit that fails after a successful fetch still knows the count,
      // and a fetch that fails records nothing at all.
      rowCounts[source] ??= 0;
    }
  };

  // --- Source 1: GitHub Copilot org metrics (coarse, kept in its own file) ---
  await harvestSource("copilot", "copilot_org_daily", `harvest: GitHub Copilot org metrics ${today}`, async () =>
    normalizeCopilotRecords(await deps.fetchCopilot(env.GITHUB_ORG, env.GITHUB_COPILOT_TOKEN, env.GITHUB_COPILOT_API_BASE))
  );

  return { committed, errors, rowCounts };
}
