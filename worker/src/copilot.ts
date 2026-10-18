// GitHub Copilot organization metrics harvest.
//
// This is the COARSE source: GitHub's org Copilot metrics report gives
// aggregate daily total_tokens_used per user (NDJSON), NOT a per-call
// input/output/cache breakdown and NOT per-turn granularity. Treat rows
// derived from this source as lower-fidelity than your Application
// Insights custom events — see normalize.ts for how each is tagged.

export interface CopilotDailyUserRecord {
  organization_id?: string;
  org?: string;
  report_start_day?: string;
  report_end_day?: string;
  user_id?: string;
  github_user_id?: string;
  total_tokens_used?: number;
  prompts?: number;
  completions?: number;
  active_sessions?: number;
  [key: string]: unknown;
}

/**
 * Fetches the latest rolling org-level Copilot metrics report and returns
 * the parsed NDJSON records.
 *
 * NOTE: GitHub's Copilot metrics API has been migrating from a single JSON
 * endpoint to a "report" model that returns download_links to NDJSON files.
 * Confirm the exact current endpoint/shape for your GitHub plan before
 * relying on this in production — it has changed more than once.
 */
export async function fetchCopilotOrgMetrics(
  org: string,
  token: string,
  apiBase: string = "https://api.github.com"
): Promise<CopilotDailyUserRecord[]> {
  const reportRes = await fetch(
    `${apiBase.replace(/\/+$/, "")}/orgs/${encodeURIComponent(org)}/copilot/metrics/reports/org-28-day/latest`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "cost-architect-gateway",
      },
    }
  );

  if (!reportRes.ok) {
    throw new Error(
      `GitHub Copilot metrics report request failed: ${reportRes.status} ${await reportRes.text()}`
    );
  }

  const report = (await reportRes.json()) as { download_links?: string[] };
  const links = report.download_links ?? [];

  const records: CopilotDailyUserRecord[] = [];
  for (const link of links) {
    const fileRes = await fetch(link);
    if (!fileRes.ok) continue;
    const text = await fileRes.text();
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        records.push(JSON.parse(trimmed));
      } catch {
        // skip malformed lines rather than failing the whole harvest
      }
    }
  }

  return records;
}
