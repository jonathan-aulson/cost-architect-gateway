// Shared types for the Cost Architect gateway Worker.

export interface Env {
  ESTIMATE_SESSION: DurableObjectNamespace<import("./estimate-session").EstimateSession>;

  // vars (wrangler.jsonc)
  GITHUB_ORG: string;
  // REST base for the Copilot metrics org. GHE.com (data residency) orgs use
  // https://api.<subdomain>.ghe.com; defaults to https://api.github.com.
  GITHUB_COPILOT_API_BASE?: string;
  GITHUB_TELEMETRY_REPO: string; // "owner/repo"
  GITHUB_TELEMETRY_BRANCH: string;
  ALLOWED_ORIGIN: string;

  // secrets (wrangler secret put / .dev.vars)
  COST_ARCHITECT_AGENT_BASE_URL: string;
  COST_ARCHITECT_AGENT_TOKEN: string;
  CALIBRATION_JUDGE_AGENT_BASE_URL: string;
  CALIBRATION_JUDGE_AGENT_TOKEN: string;
  GITHUB_COPILOT_TOKEN: string;
  GITHUB_REPO_TOKEN: string;
  TURNSTILE_SECRET_KEY?: string;
  // Shared secret required on the header `X-Harvest-Admin-Token` for the
  // manual /api/harvest trigger. Optional only so local dev without the
  // secret configured doesn't hard-fail; treat it as required in any
  // deployed environment.
  HARVEST_ADMIN_TOKEN?: string;
}

/** Shape of the form the Pages UI submits. */
export interface EstimateFormInput {
  description: string;
  harness: "accelerator" | "claude-code" | "copilot-cli" | "vscode";
  scope: "task" | "project" | "org";
  runsPerDay?: number;
  activeUsers?: number;
  workingDays?: number;
  presumedModel?: string;
  turnstileToken?: string;
}

export type { TelemetryRow } from "./telemetry-row";

export interface CombinedReport {
  estimateId: string;
  submittedAt: string;
  formInput: EstimateFormInput;
  costArchitectResponse: unknown;
  judgeResponse: unknown;
  approvalGate: "human_review_required" | "auto_approved" | "unknown";
  /**
   * Whether `costArchitectResponse` satisfies the estimate-report contract
   * (`schemas/estimate_report.schema.json`, mirrored in `schema.ts`). False
   * is a real signal, not a formality: the contract closes every object, so
   * a persona reply carrying a currency field such as `estimated_cost_usd`
   * lands here as invalid. This is the only enforcement point the Worker
   * has for the "token counts, never dollars" invariant.
   */
  reportValid: boolean;
  /** Every contract violation found, not just the first. Empty when valid. */
  reportErrors: string[];
}
