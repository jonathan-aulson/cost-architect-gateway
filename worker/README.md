# Deploying the Cost Architect gateway Worker

An operator runbook. Follow it top to bottom; every step says what "it
worked" looks like, because several of the failure modes here are silent by
construction.

**Read this before you start.** Two things are commonly assumed and are not
true:

1. **Credentials are not the last remaining step.** Nothing in this system
   connects the Accelerator-hosted Cost Architect persona to
   `engine/cli.py` in the `cost-architect` repo.
   `engine/cli.py` is a *local* process with no network surface; the Worker
   relays A2A messages to a *hosted persona* that has no way to invoke it.
   The persona answers from its own reasoning plus whatever the Accelerator
   Data Product has crawled out of the repo — it does not run the Monte
   Carlo engine. Closing that gap is an unresolved design question, not a
   configuration task. See [The unresolved integration
   question](#the-unresolved-integration-question).
2. **The harvester's KQL query has never been run against a live row**, and
   there is good reason to believe it reads the wrong field. Do the [first
   real harvest](#7-first-real-harvest-confirm-the-kql-against-live-rows)
   before you trust a single committed CSV.

---

## 1. Prerequisites

| Thing | Why | Check |
|---|---|---|
| Node 20+ and npm | build/test the Worker | `node --version` (verified on v24.16.0) |
| Cloudflare account with Workers **and Durable Objects** enabled | `EstimateSession` is a Durable Object | `npx wrangler whoami` |
| `wrangler` | deploy + secrets | `npx wrangler --version` (verified: 4.120.0) |
| Azure portal access to the Application Insights resource | the KQL confirmation step | Logs blade opens |
| GitHub admin on the `cost-architect` repo | the harvester commits into `telemetry/` | — |
| `curl`, `openssl` | smoke tests, secret generation | `curl --version`, `openssl version` |

Install and log in:

```sh
cd worker
npm install
npx wrangler login
```

---

## 2. Replace the three placeholder vars in `wrangler.jsonc`

These are **not** secrets — they are committed configuration, and three of
the four ship as placeholders that will fail in ways that look like "no data
yet" rather than like an error.

| Var | Ships as | Set it to |
|---|---|---|
| `GITHUB_ORG` | `"your-org-slug"` | Your GitHub org slug. Wrong value ⇒ the Copilot source 404s; you will see it as a `502` from `/api/harvest` with `errors[].source == "copilot"`. |
| `GITHUB_TELEMETRY_REPO` | `"your-github-username/cost-architect"` | `owner/repo` of the **cost-architect** repo (the one holding `telemetry/`), not this one. |
| `ALLOWED_ORIGIN` | `"https://cost-architect-ui.pages.dev"` | The exact origin the Pages UI is served from. A mismatch shows up only as a browser CORS error; `curl` will keep working, so do not smoke-test CORS with `curl`. |

`GITHUB_TELEMETRY_BRANCH` ships as `"main"` and is usually already correct.

---

## 3. Set all ten secrets

Secrets are per-environment and never live in `wrangler.jsonc`. Run each
command from `worker/`; wrangler prompts for the value on stdin so it never
lands in your shell history.

For local development, put the same names in `worker/.dev.vars` instead —
`worker/.dev.vars.example` is the template, and `.dev.vars` is gitignored.

| # | Secret | What it is | Where to get it | Command |
|---|---|---|---|---|
| 1 | `COST_ARCHITECT_AGENT_BASE_URL` | Base URL of the Cost Architect persona's A2A agent card. The client fetches `<base>/.well-known/agent.json` to discover the message endpoint. | Accelerator → the Cost Architect persona → its published agent/A2A endpoint. | `npx wrangler secret put COST_ARCHITECT_AGENT_BASE_URL` |
| 2 | `COST_ARCHITECT_AGENT_TOKEN` | Bearer token presented to that persona. | Accelerator persona credentials / API key page. | `npx wrangler secret put COST_ARCHITECT_AGENT_TOKEN` |
| 3 | `CALIBRATION_JUDGE_AGENT_BASE_URL` | Same, for the Calibration Judge persona. | Accelerator → the Calibration Judge persona. | `npx wrangler secret put CALIBRATION_JUDGE_AGENT_BASE_URL` |
| 4 | `CALIBRATION_JUDGE_AGENT_TOKEN` | Bearer token for the Judge. | Accelerator persona credentials. | `npx wrangler secret put CALIBRATION_JUDGE_AGENT_TOKEN` |
| 5 | `GITHUB_COPILOT_TOKEN` | Reads org-level Copilot metrics (the coarse volume source). Needs `read:org` **and** Copilot metrics read. | GitHub → Org settings → Developer settings → PAT (or a GitHub App installation token). | `npx wrangler secret put GITHUB_COPILOT_TOKEN` |
| 6 | `GITHUB_REPO_TOKEN` | **Write** access used to commit normalized CSVs into `cost-architect/telemetry/`. Fine-grained PAT scoped to that one repo, `Contents: Read and write`. | GitHub → Settings → Developer settings → Fine-grained tokens. See [decision D5](#open-decision-d5--which-github-credential-the-harvester-commits-with), which is unresolved. | `npx wrangler secret put GITHUB_REPO_TOKEN` |
| 7 | `APPINSIGHTS_APP_ID` | The Application Insights **Application ID** (a GUID), not the resource name and not the instrumentation key. | Azure portal → your Application Insights resource → **Configure → API Access** → Application ID. | `npx wrangler secret put APPINSIGHTS_APP_ID` |
| 8 | `APPINSIGHTS_API_KEY` | Read-only API key for the Query API. Create it with **Read telemetry** only; the value is shown exactly once. | Same blade → **Create API key** → check "Read telemetry". | `npx wrangler secret put APPINSIGHTS_API_KEY` |
| 9 | `TURNSTILE_SECRET_KEY` | Secret half of the Turnstile widget. **Optional, and its absence is fail-open** — see [Turnstile](#turnstile-is-fail-open-by-default). | Cloudflare dashboard → Turnstile → your widget → Secret Key. | `npx wrangler secret put TURNSTILE_SECRET_KEY` |
| 10 | `HARVEST_ADMIN_TOKEN` | Shared secret required on the `X-Harvest-Admin-Token` header for `POST /api/harvest`. Without it that endpoint returns 401 for everyone, including you. | Generate one: `openssl rand -hex 32`. Store it in your password manager — you need it for the smoke test. | `npx wrangler secret put HARVEST_ADMIN_TOKEN` |

Confirm what is set (names only; values are never readable back):

```sh
npx wrangler secret list
```

---

## 4. Deploy — gated on tests and types

Do not deploy a red tree. Both of these are credential-free and both were
verified while writing this runbook:

```sh
cd worker
npm test          # vitest; every test must pass
npx tsc --noEmit  # no output, exit 0
npx wrangler deploy
```

`wrangler deploy` prints the Worker's URL. Save it:

```sh
export WORKER_URL="https://cost-architect-gateway.<your-subdomain>.workers.dev"
```

The first deploy also applies the `v1` migration in `wrangler.jsonc` that
creates the `EstimateSession` Durable Object class (`new_sqlite_classes`).
If Durable Objects are not available on your account, `wrangler deploy`
fails at the migration step, before anything is live — check the current
plan requirements in the Cloudflare dashboard rather than assuming.

---

## 5. Point the UI at the Worker

In the repo root, edit `ui/config.js`:

```js
window.COST_ARCHITECT_CONFIG = {
  WORKER_BASE_URL: "https://cost-architect-gateway.<your-subdomain>.workers.dev",
  TURNSTILE_SITE_KEY: null,   // or your PUBLIC Turnstile site key
};
```

`ui/` has no build step — deploy the directory to Cloudflare Pages as-is.
`ALLOWED_ORIGIN` in `wrangler.jsonc` must equal the origin Pages serves it
from, or every browser submission fails CORS while `curl` keeps working.

---

## 6. Smoke tests

### `POST /api/estimate`

```sh
curl -sS -i -X POST "$WORKER_URL/api/estimate" \
  -H "Content-Type: application/json" \
  -d '{
        "description": "smoke test: multi-turn coding agent on a medium repo",
        "harness": "accelerator",
        "scope": "project",
        "runsPerDay": 6,
        "activeUsers": 4,
        "workingDays": 20,
        "presumedModel": "claude-sonnet-4"
      }'
```

| Response | Means |
|---|---|
| `200` with `estimateId`, `costArchitectResponse`, `judgeResponse`, `approvalGate` | The two-hop A2A relay worked. |
| `403 {"error":"Turnstile verification failed"}` | `TURNSTILE_SECRET_KEY` is set and no token was supplied. Expected from `curl` once Turnstile is on. |
| `502 {"error": ...}` | A persona endpoint or token is wrong, or the A2A wire format differs from what `a2a.ts` expects (open question I6). |
| `400 {"error":"Invalid JSON body"}` | Your shell mangled the payload. |

`approvalGate` is an **allow-list**: only the literal `auto_approved`
approves. Anything else — including a verdict nobody anticipated — comes
back as `human_review_required` or `unknown`, never as a green banner.
Seeing `unknown` on the first real call is the *expected* outcome until the
Judge's vocabulary is confirmed.

Then fetch the transcript by id (possession of the unguessable id is the
authorization; there is no listing endpoint):

```sh
curl -sS "$WORKER_URL/api/estimate/<estimateId>"
```

### `POST /api/harvest`

**The header is mandatory.** Without `X-Harvest-Admin-Token` the endpoint
returns `401` before doing any work, so a harvest smoke test that omits it
proves nothing at all — it does not tell you the App Insights credential
works, or that the GitHub token can commit, or that any row exists.

```sh
# The real smoke test:
curl -sS -i -X POST "$WORKER_URL/api/harvest" \
  -H "X-Harvest-Admin-Token: $HARVEST_ADMIN_TOKEN"
```

| Status | Body | Means |
|---|---|---|
| `200` | `{"committed":["telemetry/appinsights_..._....csv"], "errors":[], "rowCounts":{...}}` | Rows were harvested and committed. |
| `409` | `errors: []`, every `rowCounts` value `0` | Every source ran cleanly and returned zero rows. Legitimate on a quiet night — and also what a wrong KQL field looks like. Go to §7. |
| `502` | `errors: [{source, message}]` | A source threw. The message names it: `copilot` (usually `GITHUB_ORG` or the Copilot token) or `appinsights` (usually app id / API key). |
| `401` | `{"error":"Unauthorized"}` | Header missing or wrong — **or** `HARVEST_ADMIN_TOKEN` was never set, which fails closed. |

Watch the live log while you do it:

```sh
npx wrangler tail
```

The nightly cron (`0 5 * * *`) runs the same code path and now *fails* the
invocation when any source throws, so a broken credential shows as a failed
cron in the dashboard rather than as a quiet night.

---

## 7. First real harvest: confirm the KQL against live rows

Do this in the Azure portal (Application Insights → **Logs**) before you
trust any committed CSV. Every query below is read-only.

### 7a. Does `dependencies` actually carry `gen_ai.usage.*`?

```kusto
dependencies
| where timestamp > ago(7d)
// `has` is term-based and splits on `_` and `.`, so it cannot match the
// literal "gen_ai." prefix; test the serialized bag instead.
| where tostring(customDimensions) contains "gen_ai."
| summarize
    spans            = count(),
    input_tokens     = countif(isnotempty(tostring(customDimensions["gen_ai.usage.input_tokens"]))),
    output_tokens    = countif(isnotempty(tostring(customDimensions["gen_ai.usage.output_tokens"]))),
    cache_read       = countif(isnotempty(tostring(customDimensions["gen_ai.usage.cache_read.input_tokens"]))),
    cache_write      = countif(isnotempty(tostring(customDimensions["gen_ai.usage.cache_creation.input_tokens"]))),
    reasoning        = countif(isnotempty(tostring(customDimensions["gen_ai.usage.reasoning.output_tokens"]))),
    conversation_id  = countif(isnotempty(tostring(customDimensions["gen_ai.conversation.id"])))
    by name
| order by spans desc
```

*Zero rows* means the spans are not in `dependencies` on your exporter
version. Re-run against `traces` and against `customEvents` before
concluding there is no instrumentation. Whichever table wins is the one the
first line of `DEFAULT_KQL_QUERY` in `src/appinsights.ts` must name.

`conversation_id = 0` matters on its own. `normalize.ts` falls back to
`operation_Id`, and to a fresh random UUID only if that is empty too. So an
absent conversation id makes runs group by whatever `operation_Id` happens
to scope — if that is one request rather than one conversation, every run
becomes single-turn and `turns_per_run` calibrates to 1. Check it before
believing a suspiciously low turn count.

### 7b. Which field actually holds the `[TRACE_META]` marker?

**This is the step most likely to change the shipped code.**
`DEFAULT_KQL_QUERY` currently reads the marker from
`gen_ai.output.messages` — the model's **reply**. The `[TRACE_META]
work_item_id=… project=… agent=… run_attempt=…` marker is embedded in what
the caller **sends**, so the model would have to echo it verbatim for that
field to match. Expect it not to.

First, test the specific candidates head-to-head:

```kusto
dependencies
| where timestamp > ago(7d)
| where tostring(customDimensions) contains "gen_ai."
| summarize
    output_messages     = countif(tostring(customDimensions["gen_ai.output.messages"])     contains "[TRACE_META]"),
    input_messages      = countif(tostring(customDimensions["gen_ai.input.messages"])      contains "[TRACE_META]"),
    system_instructions = countif(tostring(customDimensions["gen_ai.system_instructions"]) contains "[TRACE_META]"),
    prompt              = countif(tostring(customDimensions["gen_ai.prompt"])              contains "[TRACE_META]"),
    completion          = countif(tostring(customDimensions["gen_ai.completion"])          contains "[TRACE_META]"),
    anywhere            = countif(tostring(customDimensions)                               contains "[TRACE_META]")
```

If `anywhere` is non-zero but every named column is zero, the key is
something else. Find it by name:

```kusto
dependencies
| where timestamp > ago(7d)
| where tostring(customDimensions) contains "[TRACE_META]"
| take 200
| mv-expand dimKey = bag_keys(customDimensions) to typeof(string)
| extend dimValue = tostring(customDimensions[dimKey])
| where dimValue contains "[TRACE_META]"
| summarize rows = count(), sample = any(substring(dimValue, 0, 300)) by field = dimKey
| order by rows desc
```

If `anywhere` is **zero**, the marker is not reaching Application Insights
at all. The usual cause is that message-content capture is disabled — the
marker only exists in captured chat text, it is not a structured attribute.
Turn on content capture in the instrumented project before going further.

Then, whatever the winning field is, change one line in
`src/appinsights.ts`'s `DEFAULT_KQL_QUERY`:

```kusto
rawMessageText = tostring(customDimensions["<the field you just found>"])
```

and confirm the regex in `extractTraceMeta` (`normalize.ts`) still matches
your sample text — it requires all four keys in order:
`work_item_id=… project=… agent=… run_attempt=…`.

### Why this matters more than it looks

`normalize.ts` sets `archetype: trace.project`. If the marker is not found,
`trace.project` is `null`, so **every row is written with an empty
`archetype` column**. The harvest still returns `200` and the CSV still
lands in `telemetry/` — nothing at the gateway end looks wrong. What
happens next depends on whether *anything else* calibrated (verified
against `refit.py` on 140 synthetic runs):

*Nothing else calibrated* — the nightly job goes red, exit 1:

```
WARNING: 140 run(s) in the window carried NO archetype/project tag at all and
calibrated nothing. Check the [TRACE_META] marker in the harvester.
ERROR: 140 run(s) in the window, but not one archetype was written.
Telemetry is arriving and none of it reaches an archetype.
Calibrated 0 archetype(s): (none)
```

*Something else calibrated* — the job is **green**, exit 0, and the only
trace is that WARNING on stderr:

```
WARNING: 140 run(s) in the window carried NO archetype/project tag at all and
calibrated nothing. Check the [TRACE_META] marker in the harvester.
Calibrated 1 archetype(s): ['agentic_coding_medium_repo']
```

That second case is the one to watch: a green nightly job that silently
stopped calibrating one project. Read the WARNING lines, not just the exit
code.

---

## 8. `archetype_map.yaml` — every instrumented project needs an entry

The `archetype` column in harvested telemetry holds **project names**
(`billing`, `claims-portal`), because that is what the `[TRACE_META]
project=` marker carries. The archetype library uses different names
(`agentic_coding_medium_repo`, `chat_qa_light`). The two namespaces are
disjoint, and `cost-architect/archetype_map.yaml` is the only thing that
joins them:

```yaml
version: 1
projects:
  billing: agentic_coding_medium_repo
  claims-portal: agentic_coding_large_repo
  support-bot: chat_qa_light
```

* A tag with an entry calibrates the archetype it names.
* A tag that already names a file in `archetypes/` maps to itself.
* **Anything else is unmapped: reported by name with its run count, and it
  calibrates nothing.** It is never silently dropped. It does not fail the
  nightly job as long as *some* archetype was still written — a job that
  goes red merely because one new project has not been mapped yet is a job
  nobody reads.

Ships with `projects: {}`. Until you add entries, a perfectly healthy
harvest calibrates nothing. The nightly refit log says so by name (verified
output):

```
WARNING: 140 run(s) carried a tag with no archetype mapping and calibrated
NOTHING. Add an entry to archetype_map.yaml for each:
  billing: 140 run(s)
Calibrated 0 archetype(s): (none)
```

Same exit-code rule as §7b: red (exit 1) only when *no* archetype was
written at all; green with a stderr WARNING when some other project still
calibrated.

Adding an entry is a reviewable commit in the `cost-architect` repo, on
purpose — re-pointing a project at a different archetype changes every
estimate that archetype feeds.

---

## 9. Verify the CSVs reach `telemetry/` and the 07:00 UTC refit picks them up

In a clone of the **cost-architect** repo:

```sh
git pull
ls -la telemetry/*.csv
```

Filenames look like `appinsights_2026-08-23_051207Z-1a2b3c4d.csv`. The
`%Y-%m-%d` window date at the front is load-bearing: `load_telemetry` parses
it to decide whether a file is old enough to skip opening. The
time+random suffix exists so a second harvest on the same day cannot
overwrite the first — an earlier version committed to a fixed
`appinsights_<today>.csv` and permanently lost the non-overlapping rows.

Dry-run the refit locally against what actually landed (writes nothing):

```sh
.venv/bin/python refit/refit.py --dry-run --archetype-map archetype_map.yaml
```

It prints the record it *would* write. Read four things in that output:

* `WARNING: … carried a tag with no archetype mapping` → §8.
* `WARNING: … carried NO archetype/project tag at all` → §7b, the KQL field
  is wrong.
* `provenance: seeded` on an archetype you expected to be calibrated →
  fewer than 30 runs in the 90-day window; nothing is fitted below that
  floor.
* `carried_forward:` names the features telemetry could not observe and
  which therefore kept their prior. On the App Insights feed expect
  `retry_rate` (retries are not tracked in this schema) and
  `reasoning_multiplier` (unobservable for Anthropic models). Anything else
  appearing there is a signal you have lost a column.

The scheduled job is `.github/workflows/nightly-refit.yml`, cron `0 7 * * *`
(the harvester runs at `0 5 * * *`, two hours ahead, so fresh CSVs are
already committed). Trigger it by hand rather than waiting a day:

```sh
gh workflow run "Nightly archetype refit"
gh run watch
```

Exit-code contract (measured): **0** when there was nothing to do at all,
and **0** when at least one archetype was written — even if other tags were
unmapped or untagged, which then appear only as stderr WARNINGs. **1** only
when runs arrived in the window and not one of them reached an archetype;
that is the case worth waking someone for. When it does calibrate, it
commits the regenerated `archetypes/*.yaml` back to `main`.

---

## Turnstile is fail-open by default

`verifyTurnstile` in `src/index.ts` starts with:

```ts
if (!secret) return true; // Turnstile not configured — allow (dev/local).
```

So with `TURNSTILE_SECRET_KEY` unset, **every** submission is accepted, and
each one spends real Accelerator persona quota on a public URL. This is
decision **D-J**: fail-open, but loudly — it is written here rather than
left to be discovered.

Enabling it takes all three of:

1. Create a Turnstile widget in the Cloudflare dashboard for the Pages
   hostname. You get a **site key** (public) and a **secret key**.
2. `npx wrangler secret put TURNSTILE_SECRET_KEY` with the secret key.
3. Set `TURNSTILE_SITE_KEY` in `ui/config.js` to the site key and redeploy
   Pages.

Miss step 3 and the browser sends no token while the Worker now demands one:
every submission returns `403 Turnstile verification failed`. Miss step 2
and the widget renders while the Worker still accepts anything — which
looks protected and is not. After enabling, re-run the `/api/estimate`
smoke test and confirm it now returns `403`; that 403 is the proof the gate
is live.

---

## Open decision D5 — which GitHub credential the harvester commits with

**Unresolved. Not a recommendation below — a description of the choice
nobody has made yet.**

`GITHUB_REPO_TOKEN` needs `Contents: Read and write` on the `cost-architect`
repo to commit CSVs. Two options:

| | Fine-grained PAT | GitHub App installation token |
|---|---|---|
| Setup | Minutes | An App, a private key, and token minting in the Worker |
| Identity of commits | A named human | The App (a bot) |
| Expiry | Up to 1 year, then the nightly harvest starts failing 401 with no warning | Short-lived, minted per run |
| Offboarding | Breaks when that person leaves | Survives |
| Repo scope | One repo | One repo |

Ship whichever you like — the Worker only ever sees a bearer token — but
**record the choice and the expiry date somewhere with an owner.** The
failure mode of an expired PAT is a `502` from a cron nobody is watching.

---

## The unresolved integration question

`POST /api/estimate` relays the form to the Accelerator-hosted **Cost
Architect persona** and then to the **Calibration Judge persona**. Neither
persona has any path to `engine/cli.py`.

```
[Pages form] → [Worker] → EstimateSession (DO) → Cost Architect persona (A2A)
                                               → Calibration Judge persona (A2A)

[engine/cli.py]  ← local process, invoked by a human on a laptop or in CI.
                   NOT reachable from either persona. No HTTP surface.
```

So today there are two disconnected halves:

* the **hosted half** (form → personas → transcript), which produces a
  narrative estimate from a persona's reasoning over whatever the
  Accelerator Data Product has crawled out of the repo; and
* the **local half** (`archetypes/*.yaml` → `engine/cli.py` → a schema-valid
  `estimate_report.json`), which produces the actual Monte Carlo numbers.

The nightly calibration loop feeds the *local* half. Nothing feeds a
calibrated archetype into a persona's answer, and nothing lets a persona
request a simulation.

Closing it needs a design decision that has not been made — plausible
shapes include exposing the engine behind an HTTP endpoint the persona can
call as a tool, precomputing reports into the repo for the Data Product to
crawl, or moving the simulation into the Worker. Each has different
consequences for `engine/`'s purity guarantee (no network, no file I/O, no
module-level mutable state). **Setting the ten secrets above does not close
it.**

---

## Known gaps carried into production

* **The A2A wire format is unverified** against the real personas (open
  question I6). `a2a.ts` parses defensively and `gate.ts` allow-lists
  `auto_approved` only, so drift degrades to `unknown` rather than to a
  false green.
* **Retries are not observable** in the App Insights schema, so `retry_of`
  is always null, `retry_rate` is never fitted, and its prior is carried
  forward and reported in the archetype's `carried_forward` list.
* **Tool-call counts** are exposed only per tool name, never as a per-run
  total, so `tool_calls_count` is null.
* **A conversation that crosses the 05:00 cron boundary restarts at
  `turn_index: 0`**, because `turnCounters` is scoped to one harvest batch.
  Those rows survive de-duplication deliberately (same `run_id`/`turn_index`,
  different timestamp) — they are real turns, and dropping them would lose
  data. Fixing it needs a run-scoped counter in `normalize.ts`.
* **`telemetry/` grows without bound.** Read time and memory are bounded (a
  file dated outside the 90-day window is never opened) but nothing prunes
  old CSVs, and deleting committed telemetry is not reversible.
* **Mixed timestamp precision can crash the nightly refit.**
  `load_telemetry` calls `pandas.to_datetime` with no explicit `format`, so
  pandas infers one format from the first row. A CSV mixing
  `...T09:29:47+00:00` with `...T09:29:47.0503597+00:00` raises
  `ValueError: time data ... doesn't match format`. Application Insights
  can emit both. If the nightly job dies there, that is why.
