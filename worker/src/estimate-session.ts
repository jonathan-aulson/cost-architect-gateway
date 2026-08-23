import { Agent, callable } from "agents";
import type { Env, EstimateFormInput, CombinedReport } from "./types";
import { sendA2AMessage } from "./a2a";
import { resolveApprovalGate } from "./gate";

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

      this.sql`
        INSERT INTO transcript (estimate_id, submitted_at, form_input, cost_architect_response, judge_response, approval_gate)
        VALUES (${estimateId}, ${submittedAt}, ${JSON.stringify(formInput)}, ${JSON.stringify(costArchitectResponse)}, ${JSON.stringify(judgeResponse)}, ${approvalGate})
      `;

      this.setState({ status: "done", estimateId, error: null });

      return {
        estimateId,
        submittedAt,
        formInput,
        costArchitectResponse,
        judgeResponse,
        approvalGate,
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
  async getTranscript() {
    const rows = this.sql`SELECT * FROM transcript LIMIT 1`;
    return rows[0] ?? null;
  }
}
