// Standalone so the harvester package can import it without Worker-only types.

/** Normalized standard telemetry row (matches refit.py's REQUIRED_COLUMNS). */
export interface TelemetryRow {
  run_id: string;
  parent_run_id: string | null;
  archetype: string | null;
  model_id: string | null;
  turn_index: number | null;
  retry_of: number | null;
  input_uncached: number | null;
  cache_write: number | null;
  cache_read: number | null;
  output: number | null;
  reasoning: number | null;
  tool_calls_count: number | null;
  timestamp: string; // ISO-8601
}
