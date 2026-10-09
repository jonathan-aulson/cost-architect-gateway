// KQL + result shaping for the Application Insights Query API.
//
// Schema (from the dashboard project's Copilot Chat OTel instrumentation, NOT
// verified against live rows): GenAI chat spans land in `dependencies` with
// per-call data in `customDimensions` under OpenTelemetry GenAI semantic
// convention keys. There is no structured "archetype" property; this repo's
// `[TRACE_META] ... project=<slug>` marker lives inside captured message text
// and is regex-extracted by worker/src/normalize.ts (extractTraceMeta).
// Confirm the table and the marker field per worker/README.md section 7.

export interface AppInsightsQueryResult {
  tables: Array<{
    name: string;
    columns: Array<{ name: string; type: string }>;
    rows: unknown[][];
  }>;
}

export const DEFAULT_KQL_QUERY = `
dependencies
| where name == "chat" or customDimensions has "gen_ai.operation.name"
| extend model = tostring(coalesce(customDimensions["gen_ai.response.model"], customDimensions["gen_ai.request.model"])),
         inputTokens = toint(customDimensions["gen_ai.usage.input_tokens"]),
         outputTokens = toint(customDimensions["gen_ai.usage.output_tokens"]),
         cacheRead = toint(customDimensions["gen_ai.usage.cache_read.input_tokens"]),
         cacheWrite = toint(customDimensions["gen_ai.usage.cache_creation.input_tokens"]),
         reasoningTokens = toint(coalesce(customDimensions["gen_ai.usage.reasoning.output_tokens"], customDimensions["gen_ai.usage.reasoning_tokens"])),
         convId = tostring(customDimensions["gen_ai.conversation.id"]),
         rawMessageText = tostring(customDimensions["gen_ai.output.messages"])
| project timestamp, operation_Id, operation_ParentId, convId, model, inputTokens, outputTokens, cacheRead, cacheWrite, reasoningTokens, rawMessageText
// Oldest-first: normalize.ts derives turn_index from row position within a
// conversation, and refit.py assumes turn_index 0 is the true first call.
| order by timestamp asc
`;

/** Converts the columnar App Insights result into plain objects. */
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
