// Entry point: `npm run harvest -- [--dry-run] [--timespan P1D]`.
//
// Auth is DefaultAzureCredential: `az login` on a laptop, managed identity in
// Azure. No secret is stored for App Insights. The identity needs the
// Monitoring Reader role on the Application Insights resource.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { DefaultAzureCredential } from "@azure/identity";
import { defaultDeps, runAppInsightsHarvest, type HarvestConfig } from "./harvest";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

function required(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`Missing required environment variable ${name}`);
    process.exit(2);
  }
  return v;
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes("--dry-run");
  const cfg: HarvestConfig = {
    appId: required("APPINSIGHTS_APP_ID"),
    timespan: arg("--timespan") ?? process.env.HARVEST_TIMESPAN ?? "P1D",
    ...(dryRun
      ? { outDir: arg("--out") ?? "out" }
      : {
          repo: required("GITHUB_TELEMETRY_REPO"),
          branch: process.env.GITHUB_TELEMETRY_BRANCH ?? "main",
          repoToken: required("GITHUB_REPO_TOKEN"),
        }),
  };

  const deps = defaultDeps(async (path, content) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, "utf8");
  });

  const outcome = await runAppInsightsHarvest(cfg, new DefaultAzureCredential(), deps);
  if (outcome.rows === 0) {
    console.warn(`No GenAI spans in window ${cfg.timespan}; nothing written.`);
    process.exit(3);
  }
  console.log(`Harvested ${outcome.rows} rows -> ${outcome.destination}`);
}

main().catch((err) => {
  console.error("Harvest failed:", err?.message ?? err);
  process.exit(1);
});
