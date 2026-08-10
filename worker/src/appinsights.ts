// Application Insights Query REST API client.
//
// Confirmed schema (via a discovery pass against the dashboard project's
// Copilot Chat OTel instrumentation — NOT customEvents as originally
// assumed): GenAI chat spans are exported by the OTel-to-Azure-Monitor
// exporter into `dependencies` (and sometimes `traces`), with per-call
// data in `customDimensions` using OpenTelemetry GenAI semantic-convention
// keys (gen_ai.usage.input_tokens, gen_ai.usage.cache_read.input_tokens,
// etc). There is no discrete "archetype"/"project" property — this repo's
// convention embeds a `[TRACE_META] work_item_id=... project=...
// agent=... run_attempt=...` marker literally inside the captured chat
// message text (only present because captureContent is enabled), which
// must be regex-extracted client-side (see extractTraceMeta in
// normalize.ts). Confirm the exact table name/exporter version against
// your specific resource before relying on this in production — it was
// not verified against live rows (the resource wasn't reachable during
// discovery).
export interface AppInsightsQueryResult {
  tables: Array<{
    name: string;
    columns: Array<{ name: string; type: string }>;
    rows: unknown[][];
  }>;
}

export const DEFAULT_KQL_QUERY = `
dependencies
| where timestamp > ago(1d)
| where name == "chat" or customDimensions has "gen_ai.operation.name"
| extend model = tostring(coalesce(customDimensions["gen_ai.response.model"], customDimensions["gen_ai.request.model"])),
         inputTokens = toint(customDimensions["gen_ai.usage.input_tokens"]),
         outputTokens = toint(customDimensions["gen_ai.usage.output_tokens"]),
         cacheRead = toint(customDimensions["gen_ai.usage.cache_read.input_tokens"]),
         cacheWrite = toint(customDimensions["gen_ai.usage.cache_creation.input_tokens"]),
         reasoningTokens = toint(coalesce(customDimensions["gen_ai.usage.reasoning.output_tokens"], customDimensions["gen_ai.usage.reasoning_tokens"])),
         convId = tostring(customDimensions["gen_ai.conversation.id"]),
         // [TRACE_META]/[TRACE_US] markers live inside the captured message
         // text, not a structured attribute — pulled through as raw text for
         // regex extraction in normalize.ts.
         rawMessageText = tostring(customDimensions["gen_ai.output.messages"])
| project timestamp, operation_Id, operation_ParentId, convId, model, inputTokens, outputTokens, cacheRead, cacheWrite, reasoningTokens, rawMessageText
// Ascending order matters: normalize.ts derives each row's turn_index from
// its position within a conversation group, so refit.py's per-run feature
// derivation (first_turn_input, marginal tool_result_size, etc., all of
// which assume turn_index==0 is the true first call) can only be correct
// if rows arrive oldest-first. A descending order silently made the newest
// call look like "turn 1" once turn_index reached refit.py as null and its
// stable sort preserved this query's row order.
| order by timestamp asc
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
