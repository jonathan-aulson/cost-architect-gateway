# Cost Architect Gateway

A Cloudflare Worker + Pages front end that acts as the intermediary between
a public token-estimate request form and the two Accelerator personas
(**Cost Architect** and **Calibration Judge**), and that nightly harvests
real AI usage telemetry into the [`cost-architect`](../cost-architect)
repo's `telemetry/` folder for archetype calibration.

This replaces the Accelerator's built-in "Orchestration" trigger, which
isn't a good fit here: we need programmatic two-hop A2A relay (not a
single interactive chat) and a scheduled data harvester, neither of which
the Orchestration UI supports.

## Structure

```
worker/   Cloudflare Worker (Agents SDK) — EstimateSession Durable Object +
          nightly GitHub Copilot harvester (Cron Trigger)
harvester/ Standalone Node harvester for Application Insights (Entra ID auth
          via DefaultAzureCredential; runs locally or in an Azure Function)
ui/       Static HTML/JS/CSS form, deployable to Cloudflare Pages (no build step)
```

## How it fits together

```
[Pages form] --POST /api/estimate--> [Worker]
                                        |
                                        v
                              EstimateSession (Durable Object)
                                 |                    |
                                 v                    v
                         Cost Architect (A2A)   Calibration Judge (A2A)
                                 \                    /
                                  --> combined report --> back to the form

[Worker scheduled()] --nightly cron-->  fetch GitHub Copilot org metrics
                                         + query Application Insights
                                         --> normalize --> commit CSVs into
                                             cost-architect/telemetry/
                                         (existing nightly-refit.yml then
                                          fits archetypes from this data,
                                          unchanged)
```

## Setup

See `worker/README.md` (wrangler config) and `worker/.dev.vars.example`
(full list of required secrets) to configure and deploy the Worker, and
`ui/config.js` to point the Pages site at your deployed Worker URL.

## Status / known gaps

- **A2A wire format is unverified** against the real Accelerator endpoints
  — `worker/src/a2a.ts` implements a best-effort, defensively-parsed client
  per the public A2A spec conventions, but needs confirmation once you have
  real Cost Architect / Judge agent URLs and tokens to test against.
- **GitHub Copilot org metrics are coarse** (aggregate daily
  `total_tokens_used` per user, no input/output/cache split, no per-run
  granularity) — used only as a rough volume/sanity-check signal, kept in
  its own clearly-labeled CSV rather than blended with fine-grained data.
- **Application Insights schema is now confirmed (not a placeholder)** —
  Copilot Chat's OTel instrumentation exports GenAI spans into the
  `dependencies` table (not `customEvents`), with per-call token fields
  under OTel GenAI semantic-convention keys in `customDimensions`
  (`gen_ai.usage.input_tokens`, `gen_ai.usage.cache_read.input_tokens`,
  etc). `harvester/src/kql.ts`'s `DEFAULT_KQL_QUERY` and
  `worker/src/normalize.ts`'s `normalizeAppInsightsRows` implement this
  mapping, including the input-token-includes-cache correction and this
  repo's `[TRACE_META]` text-embedded correlation tag (regex-extracted via
  `extractTraceMeta`, since it's not a queryable property). **Not yet
  verified against live rows** — the actual Application Insights resource
  (App ID + Monitoring Reader access) wasn't reachable during discovery; confirm exporter
  version/table name against the real resource before relying on this in
  production. Known permanent gaps in this schema: retries aren't tracked
  at all, and tool-call count is only exposed as a per-tool-name counter
  rather than one per-run total.
- **No auth/anti-abuse implemented yet beyond an optional Turnstile check**
  — recommended before going live on a public free-tier URL, since each
  submission consumes real Accelerator persona quota.
