import { normalizeAppInsightsRows, toCsv } from "../../worker/src/normalize";
import { commitFile } from "../../worker/src/github";
import { DEFAULT_KQL_QUERY, rowsToObjects, type AppInsightsQueryResult } from "./kql";
import { queryAppInsights, type TokenSource } from "./query";

export interface HarvestConfig {
  appId: string;
  /** ISO-8601 duration for the query window, e.g. P1D. */
  timespan: string;
  /** Commit target. Ignored when `outDir` is set. */
  repo?: string;
  branch?: string;
  repoToken?: string;
  /** When set, write the CSV here instead of committing (dry run). */
  outDir?: string;
}

export interface HarvestDeps {
  query: (appId: string, cred: TokenSource, kql: string, timespan: string) => Promise<AppInsightsQueryResult>;
  commit: typeof commitFile;
  writeFile: (path: string, content: string) => Promise<void>;
}

export interface HarvestOutcome {
  rows: number;
  /** Repo path committed, or local path written. Null when there were no rows. */
  destination: string | null;
}

/** Date stays first in the name: refit.py filters telemetry files by it. */
function runName(now: Date): string {
  const today = now.toISOString().slice(0, 10);
  const hhmmss = now.toISOString().slice(11, 19).replace(/:/g, "");
  return `appinsights_${today}_${hhmmss}Z-${crypto.randomUUID().slice(0, 8)}.csv`;
}

/**
 * Query -> normalize -> deliver. Throws on any failure so a scheduler (cron,
 * Function App timer) sees a failed run rather than a silent empty one.
 * Zero rows is returned, not thrown: it is a legitimate "nothing in window".
 */
export async function runAppInsightsHarvest(
  cfg: HarvestConfig,
  cred: TokenSource,
  deps: HarvestDeps,
  now: Date = new Date()
): Promise<HarvestOutcome> {
  const result = await deps.query(cfg.appId, cred, DEFAULT_KQL_QUERY, cfg.timespan);
  const rows = normalizeAppInsightsRows(rowsToObjects(result));
  if (rows.length === 0) return { rows: 0, destination: null };

  const csv = toCsv(rows);
  const name = runName(now);

  if (cfg.outDir) {
    const path = `${cfg.outDir.replace(/\/$/, "")}/${name}`;
    await deps.writeFile(path, csv);
    return { rows: rows.length, destination: path };
  }

  if (!cfg.repo || !cfg.branch || !cfg.repoToken) {
    throw new Error("Committing requires GITHUB_TELEMETRY_REPO, GITHUB_TELEMETRY_BRANCH and GITHUB_REPO_TOKEN");
  }
  const path = `telemetry/${name}`;
  await deps.commit(
    cfg.repo,
    cfg.branch,
    path,
    csv,
    `harvest: Application Insights token usage ${now.toISOString().slice(0, 10)}`,
    cfg.repoToken
  );
  return { rows: rows.length, destination: path };
}

export const defaultDeps = (writeFile: HarvestDeps["writeFile"]): HarvestDeps => ({
  query: queryAppInsights,
  commit: commitFile,
  writeFile,
});
