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
          nightly harvester (Cron Trigger)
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
- **Application Insights schema is a placeholder** — `worker/src/appinsights.ts`'s
  KQL query and `worker/src/normalize.ts`'s field mapping assume a
  `customEvents` shape that must be confirmed against your team's actual
  dashboard instrumentation.
- **No auth/anti-abuse implemented yet beyond an optional Turnstile check**
  — recommended before going live on a public free-tier URL, since each
  submission consumes real Accelerator persona quota.
