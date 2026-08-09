import type { Env } from "./types";
import { fetchCopilotOrgMetrics } from "./copilot";
import { queryAppInsights, rowsToObjects, DEFAULT_KQL_QUERY } from "./appinsights";
import { normalizeCopilotRecords, normalizeAppInsightsRows, toCsv } from "./normalize";
import { commitFile } from "./github";

/**
 * Nightly harvest: pull both sources, normalize into the standard CSV
 * schema, and commit into cost-architect/telemetry/. Runs ahead of the
 * existing nightly-refit.yml GitHub Action (unchanged) so fresh data is
 * already in place when it fires.
 */
export async function runHarvest(env: Env): Promise<{ committed: string[] }> {
  const today = new Date().toISOString().slice(0, 10);
  const committed: string[] = [];

  // --- Source 1: GitHub Copilot org metrics (coarse, kept in its own file) ---
  try {
    const copilotRecords = await fetchCopilotOrgMetrics(env.GITHUB_ORG, env.GITHUB_COPILOT_TOKEN);
    const copilotRows = normalizeCopilotRecords(copilotRecords);
    if (copilotRows.length > 0) {
      const path = `telemetry/copilot_org_daily_${today}.csv`;
      await commitFile(
        env.GITHUB_TELEMETRY_REPO,
        env.GITHUB_TELEMETRY_BRANCH,
        path,
        toCsv(copilotRows),
        `harvest: GitHub Copilot org metrics ${today}`,
        env.GITHUB_REPO_TOKEN
      );
      committed.push(path);
    }
  } catch (err) {
    console.error("Copilot harvest failed:", err);
  }

  // --- Source 2: Application Insights custom events (fine-grained, if instrumented) ---
  try {
    const result = await queryAppInsights(
      env.APPINSIGHTS_APP_ID,
      env.APPINSIGHTS_API_KEY,
      DEFAULT_KQL_QUERY
    );
    const objects = rowsToObjects(result);
    const appInsightsRows = normalizeAppInsightsRows(objects);
    if (appInsightsRows.length > 0) {
      const path = `telemetry/appinsights_${today}.csv`;
      await commitFile(
        env.GITHUB_TELEMETRY_REPO,
        env.GITHUB_TELEMETRY_BRANCH,
        path,
        toCsv(appInsightsRows),
        `harvest: Application Insights token usage ${today}`,
        env.GITHUB_REPO_TOKEN
      );
      committed.push(path);
    }
  } catch (err) {
    console.error("Application Insights harvest failed:", err);
  }

  return { committed };
}
