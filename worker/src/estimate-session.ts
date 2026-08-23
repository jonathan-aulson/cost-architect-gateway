import { Agent, callable } from "agents";
import type { Env, EstimateFormInput, CombinedReport } from "./types";
import { sendA2AMessage } from "./a2a";
import { resolveApprovalGate } from "./gate";
import { validateEstimateReport } from "./schema";
import { decodeTranscriptRow } from "./transcript";

type SessionState = {
  status: "idle" | "running" | "done" | "error";
  estimateId: string | null;
  error: string | null;
};

/**
 * One EstimateSession Durable Object instance per submitted estimate.
 * Orchestrates: form input -> Cost Architect (A2A) -> Calibration Judge (A2A)
 * -> combined report, and persists the full transcript for later reference
 * (e.g. the Governance view's future actual-vs-estimate comparisons).
 */
export class EstimateSession extends Agent<Env, SessionState> {
  initialState: SessionState = { status: "idle", estimateId: null, error: null };

  async onStart() {
    // Transcript table: one row per estimate (this DO only ever holds one,
    // but keeping it as a table makes it trivial to export/inspect via SQL).
    this.sql`
      CREATE TABLE IF NOT EXISTS transcript (
        estimate_id TEXT PRIMARY KEY,
        submitted_at TEXT NOT NULL,
        form_input TEXT NOT NULL,
        cost_architect_response TEXT,
        judge_response TEXT,
        approval_gate TEXT
      )
    `;

    // Migrations. `CREATE TABLE IF NOT EXISTS` is a NO-OP for a Durable
    // Object that already created the table, so widening the DDL above
    // reaches only brand-new instances -- every existing session would keep
    // the six-column table and fail the widened INSERT below with
    // "no such column: report_valid", losing the whole estimate. Each ALTER
    // therefore runs explicitly, and tolerates having already been applied.
    this.addColumnIfMissing(() => {
      this.sql`ALTER TABLE transcript ADD COLUMN report_valid INTEGER`;
    });
    this.addColumnIfMissing(() => {
      this.sql`ALTER TABLE transcript ADD COLUMN report_errors TEXT`;
    });
  }

  /**
   * Runs one ADD COLUMN, swallowing ONLY the "already applied" error.
   * A blanket catch here would hide a genuinely broken migration until the
   * INSERT failed, which is the failure mode this whole block exists to
   * prevent.
   */
  private addColumnIfMissing(migrate: () => void): void {
    try {
      migrate();
    } catch (err: any) {
      const message = String(err?.message ?? err).toLowerCase();
      if (!message.includes("duplicate column name")) throw err;
    }
  }

  /**
   * Entry point called by the Worker's fetch handler (server-side RPC —
   * the Pages UI never talks to this Agent directly, it just POSTs to
   * /api/estimate on the Worker).
   */
  @callable()
  async submit(formInput: EstimateFormInput, estimateId: string): Promise<CombinedReport> {
    const submittedAt = new Date().toISOString();
    this.setState({ status: "running", estimateId, error: null });

    try {
      // --- Step 1: Cost Architect decomposes, matches archetypes, simulates ---
      const costArchitectResponse = await sendA2AMessage(
        this.env.COST_ARCHITECT_AGENT_BASE_URL,
        this.env.COST_ARCHITECT_AGENT_TOKEN,
        {
          request_type: "token_estimate",
          estimate_id: estimateId,
          description: formInput.description,
          harness: formInput.harness,
          scope: formInput.scope,
          volume: {
            runs_per_day: formInput.runsPerDay,
            active_users: formInput.activeUsers,
            working_days: formInput.workingDays,
          },
          presumed_model: formInput.presumedModel ?? null,
          // Skill A is built to ask clarifying questions; since this is a
          // one-shot form (not a chat), instruct it to fall back to its own
          // stated defaults instead of blocking on a reply. Revisit if you
          // add a multi-turn clarification round-trip later.
          instruction: "If required inputs are missing, state explicit assumptions and defaults rather than asking a follow-up question.",
        }
      );

      // --- Step 2: Calibration Judge scores the estimate ---
      const judgeResponse: any = await sendA2AMessage(
        this.env.CALIBRATION_JUDGE_AGENT_BASE_URL,
        this.env.CALIBRATION_JUDGE_AGENT_TOKEN,
        {
          request_type: "grade_estimate",
          estimate_id: estimateId,
          estimate: costArchitectResponse,
        }
      );

      // Allow-list: only the literal "auto_approved" approves. See gate.ts --
      // the previous ternary mapped every other truthy verdict, "rejected"
      // included, onto the green banner.
      const approvalGate: CombinedReport["approvalGate"] = resolveApprovalGate(judgeResponse);

      // --- Step 3: hold the persona's reply to the engine's contract ---
      // The Cost Architect persona is an LLM, so its reply is a claim, not a
      // guarantee. This is the only place the Worker can check it, and the
      // only place the "token counts, never currency" invariant is
      // enforceable: the contract closes every object, so a reply carrying
      // `estimated_cost_usd` fails here rather than reaching the UI.
      // We still store and return the reply -- an operator cannot debug a
      // response they cannot see -- but it is labelled.
      const { valid: reportValid, errors: reportErrors } =
        validateEstimateReport(costArchitectResponse);

      this.sql`
        INSERT INTO transcript (estimate_id, submitted_at, form_input, cost_architect_response, judge_response, approval_gate, report_valid, report_errors)
        VALUES (${estimateId}, ${submittedAt}, ${JSON.stringify(formInput)}, ${JSON.stringify(costArchitectResponse)}, ${JSON.stringify(judgeResponse)}, ${approvalGate}, ${reportValid ? 1 : 0}, ${JSON.stringify(reportErrors)})
      `;

      this.setState({ status: "done", estimateId, error: null });

      return {
        estimateId,
        submittedAt,
        formInput,
        costArchitectResponse,
        judgeResponse,
        approvalGate,
        reportValid,
        reportErrors,
      };
    } catch (err: any) {
      this.setState({ status: "error", estimateId, error: String(err?.message ?? err) });
      throw err;
    }
  }

  /**
   * Fetch the stored transcript for this session (for reload/history). Each
   * EstimateSession DO instance holds exactly one estimate — its name IS
   * the estimate id (see index.ts) — so no id parameter is needed here.
   */
  @callable()
  async getTranscript(): Promise<CombinedReport | null> {
    const rows = this.sql`SELECT * FROM transcript LIMIT 1`;
    // Decoded back into the `CombinedReport` shape `submit` returns. The raw
    // row is snake_cased with JSON blobs in TEXT columns, so returning it
    // verbatim left the reload path showing the generic empty state: the UI
    // reads `approvalGate` and `costArchitectResponse.rollup`, neither of
    // which exists on the row. See transcript.ts.
    return decodeTranscriptRow(rows[0]);
  }
}
