// KQL + result shaping for the Application Insights Query API.
//
// Schema, verified 2026-10-18 against vna-mow2-appi-aiorch-dev (cloud_RoleName
// "copilot-chat"; see worker/README.md section 7):
//   * GenAI spans land in `dependencies`. Only `chat <model>` spans carry
//     gen_ai.usage.*; execute_tool / execute_hook / invoke_agent spans do not
//     (~78% of GenAI spans), so the query keeps only spans with usage.
//   * One agent invocation = one `operation_Id` (median ~20 chat turns for
//     tagged runs). gen_ai.conversation.id spans a whole multi-day chat
//     session, so it is the parent, not the run.
//   * The `[TRACE_META]` marker appears in input messages, output messages or
//     system instructions, and usually NOT on a run's first turn. It is
//     extracted here (keeping response size small) and propagated across the
//     run by worker/src/normalize.ts.
export interface AppInsightsQueryResult {
  tables: Array<{
    name: string;
    columns: Array<{ name: string; type: string }>;
    rows: unknown[][];
  }>;
}

export const DEFAULT_KQL_QUERY = `
dependencies
| where isnotempty(tostring(customDimensions["gen_ai.usage.input_tokens"])) or isnotempty(tostring(customDimensions["gen_ai.usage.output_tokens"]))
| extend model = tostring(coalesce(customDimensions["gen_ai.response.model"], customDimensions["gen_ai.request.model"])),
         inputTokens = toint(customDimensions["gen_ai.usage.input_tokens"]),
         outputTokens = toint(customDimensions["gen_ai.usage.output_tokens"]),
         cacheRead = toint(customDimensions["gen_ai.usage.cache_read.input_tokens"]),
         cacheWrite = toint(customDimensions["gen_ai.usage.cache_creation.input_tokens"]),
         reasoningTokens = toint(coalesce(customDimensions["gen_ai.usage.reasoning.output_tokens"], customDimensions["gen_ai.usage.reasoning_tokens"])),
         convId = tostring(customDimensions["gen_ai.conversation.id"]),
         rawMessageText = extract(@"(\\[TRACE_META\\][^""\\\\]*)", 1, strcat(
             tostring(customDimensions["gen_ai.input.messages"]), " ",
             tostring(customDimensions["gen_ai.system_instructions"]), " ",
             tostring(customDimensions["gen_ai.output.messages"])))
| project timestamp, operation_Id, operation_ParentId, convId, model, inputTokens, outputTokens, cacheRead, cacheWrite, reasoningTokens, rawMessageText
// Oldest-first: normalize.ts derives turn_index from row position within a
// run, and refit.py assumes turn_index 0 is the true first call.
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
