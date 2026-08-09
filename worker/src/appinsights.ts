// Application Insights Query REST API client.
//
// IMPORTANT: the exact set of fields available depends entirely on your
// team's own customEvents instrumentation. Update `DEFAULT_KQL_QUERY` (and
// the mapping in normalize.ts) once you've confirmed the real schema — see
// the discovery prompt used to inspect the dashboard project.

export interface AppInsightsQueryResult {
  tables: Array<{
    name: string;
    columns: Array<{ name: string; type: string }>;
    rows: unknown[][];
  }>;
}

// Placeholder query — replace `customEvents` filters/columns with your
// dashboard's real event name(s) and property names once confirmed.
export const DEFAULT_KQL_QUERY = `
customEvents
| where timestamp > ago(1d)
| where name == "ai_token_usage"
| project timestamp, customDimensions
`;

export async function queryAppInsights(
  appId: string,
  apiKey: string,
  kql: string = DEFAULT_KQL_QUERY,
  timespan = "P1D"
): Promise<AppInsightsQueryResult> {
  const url = new URL(`https://api.applicationinsights.io/v1/apps/${appId}/query`);
  url.searchParams.set("query", kql);
  url.searchParams.set("timespan", timespan);

  const res = await fetch(url.toString(), {
    headers: { "x-api-key": apiKey },
  });

  if (!res.ok) {
    throw new Error(`Application Insights query failed: ${res.status} ${await res.text()}`);
  }

  return (await res.json()) as AppInsightsQueryResult;
}

/** Converts the columnar App Insights result into an array of plain objects. */
export function rowsToObjects(result: AppInsightsQueryResult): Array<Record<string, unknown>> {
  const table = result.tables[0];
  if (!table) return [];
  return table.rows.map((row) => {
    const obj: Record<string, unknown> = {};
    table.columns.forEach((col, i) => {
      obj[col.name] = row[i];
    });
    return obj;
  });
}
