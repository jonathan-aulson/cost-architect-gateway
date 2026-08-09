// Deployment-specific config for the Cost Architect Pages UI.
// Replace WORKER_BASE_URL with your deployed Worker's URL (or a custom
// route/domain) once you know it, e.g. "https://cost-architect-gateway.<subdomain>.workers.dev".
//
// TURNSTILE_SITE_KEY is the PUBLIC site key from your Cloudflare Turnstile
// widget (safe to expose client-side — the matching SECRET key lives only
// in the Worker's TURNSTILE_SECRET_KEY). Leave it blank/null to skip
// rendering the Turnstile challenge (e.g. for local dev) — the Worker will
// allow requests through if it has no secret configured either.

window.COST_ARCHITECT_CONFIG = {
  WORKER_BASE_URL: "https://cost-architect-gateway.example.workers.dev",
  TURNSTILE_SITE_KEY: null,
};
