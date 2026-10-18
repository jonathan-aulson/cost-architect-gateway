# Application Insights harvester

Pulls Copilot Chat GenAI token-usage spans from Application Insights,
normalizes them to the standard telemetry CSV schema, and commits the CSV to
`cost-architect/telemetry/` (or writes it locally with `--dry-run`).

It lives outside the Cloudflare Worker because a Worker has no Entra identity:
`DefaultAzureCredential` needs `az login` (laptop) or a managed identity
(Azure), neither of which exists on Cloudflare.

## Auth: no secrets for App Insights

`DefaultAzureCredential` acquires a token for
`https://api.applicationinsights.io/.default`.

| Where it runs | Identity | Setup |
|---|---|---|
| Laptop | your `az login` user | an admin grants **Monitoring Reader** on the App Insights resource |
| Azure Function App (later) | its managed identity | grant that identity **Monitoring Reader** in IaC; code is unchanged |

## Run it

```sh
az login
cd harvester && npm install
export APPINSIGHTS_APP_ID=<application id GUID>   # resource -> Configure -> API Access
npm run harvest -- --dry-run                      # writes ./out/appinsights_*.csv
```

To commit for real, also set:

```sh
export GITHUB_TELEMETRY_REPO=owner/cost-architect
export GITHUB_TELEMETRY_BRANCH=main               # default
export GITHUB_REPO_TOKEN=<fine-grained PAT, Contents: Read and write, that repo only>
npm run harvest
```

`--timespan P7D` (or `HARVEST_TIMESPAN`) widens the window; default `P1D`.

Exit codes: `0` ok, `1` failure, `2` missing config, `3` no rows in window
(treat as a signal, not success: it is also what a wrong KQL field looks like).

## Notes

- Normalization is shared with the Worker (`../worker/src/normalize.ts`), so
  both sources produce identical CSV columns. Filenames keep the date first
  (`appinsights_YYYY-MM-DD_<time>-<rand>.csv`) because `refit.py` filters by it.
- The KQL (`src/kql.ts`) was verified on 2026-10-18 against VNA DEV
  `vna-mow2-appi-aiorch-dev` (application id
  `01a7655a-29df-4ed8-ade7-f37db78276ec`, `cloud_RoleName` `copilot-chat`):
  token usage is on `chat <model>` spans in `dependencies`; a run is one
  `operation_Id`; the `[TRACE_META]` marker can be in input, system or output
  text and is propagated across the run. Re-run `worker/README.md` section 7
  if the Copilot Chat extension's OTel schema changes.
- `user.name` is not captured yet, so account mismatches (Allata vs client
  Copilot seat) are not visible in this feed. See `cost-architect/telemetry/harvest.md`.
- To run on a schedule, wrap `runAppInsightsHarvest` (`src/harvest.ts`) in an
  Azure Functions timer trigger; it takes the credential as a parameter.
- Test: `npm test`. Typecheck: `npm run typecheck`.
