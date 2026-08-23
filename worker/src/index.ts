import { getAgentByName } from "agents";
import type { Env, EstimateFormInput } from "./types";
import { EstimateSession } from "./estimate-session";
import { harvestStatus, runHarvest } from "./harvester";

export { EstimateSession };

function corsHeaders(env: Env): HeadersInit {
  return {
    "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN,
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
}

async function verifyTurnstile(token: string | undefined, secret: string | undefined): Promise<boolean> {
  if (!secret) return true; // Turnstile not configured — allow (dev/local).
  if (!token) return false;
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ secret, response: token }),
  });
  const json = (await res.json()) as { success: boolean };
  return json.success;
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(req.url);

    if (req.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders(env) });
    }

    if (url.pathname === "/api/estimate" && req.method === "POST") {
      let formInput: EstimateFormInput;
      try {
        formInput = await req.json();
      } catch {
        return new Response(JSON.stringify({ error: "Invalid JSON body" }), {
          status: 400,
          headers: { "Content-Type": "application/json", ...corsHeaders(env) },
        });
      }

      const okHuman = await verifyTurnstile(formInput.turnstileToken, env.TURNSTILE_SECRET_KEY);
      if (!okHuman) {
        return new Response(JSON.stringify({ error: "Turnstile verification failed" }), {
          status: 403,
          headers: { "Content-Type": "application/json", ...corsHeaders(env) },
        });
      }

      // A fresh Durable Object instance per submission — its own transcript,
      // its own two-hop A2A conversation. The DO's name IS the estimate id.
      const estimateId = crypto.randomUUID();
      const session = await getAgentByName(env.ESTIMATE_SESSION, estimateId);

      try {
        const report = await session.submit(formInput, estimateId);
        return new Response(JSON.stringify(report), {
          headers: { "Content-Type": "application/json", ...corsHeaders(env) },
        });
      } catch (err: any) {
        return new Response(JSON.stringify({ error: String(err?.message ?? err) }), {
          status: 502,
          headers: { "Content-Type": "application/json", ...corsHeaders(env) },
        });
      }
    }

    if (url.pathname.startsWith("/api/estimate/") && req.method === "GET") {
      // No auth check by design: estimateId is an unguessable
      // crypto.randomUUID() and this endpoint is meant to work like a
      // shareable report link (possession of the id implies authorization),
      // not a general-purpose transcript index -- there is no way to
      // enumerate or list ids. If transcripts ever contain data more
      // sensitive than a token-usage estimate, revisit this assumption.
      const estimateId = url.pathname.split("/").pop()!;
      const session = await getAgentByName(env.ESTIMATE_SESSION, estimateId);
      const transcript = await session.getTranscript();
      return new Response(JSON.stringify(transcript), {
        headers: { "Content-Type": "application/json", ...corsHeaders(env) },
      });
    }

    if (url.pathname === "/api/harvest" && req.method === "POST") {
      // Manual trigger for testing the harvester without waiting for cron.
      // Unauthenticated, this endpoint would let anyone repeatedly trigger
      // an App Insights query + GitHub commit round-trip -- both rate-
      // limited/costly operations -- so require a shared-secret header.
      // Configure with: wrangler secret put HARVEST_ADMIN_TOKEN
      if (!env.HARVEST_ADMIN_TOKEN || req.headers.get("X-Harvest-Admin-Token") !== env.HARVEST_ADMIN_TOKEN) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "Content-Type": "application/json", ...corsHeaders(env) },
        });
      }
      // 502 when any source threw, 409 when every source returned zero rows,
      // 200 otherwise. Previously all three -- including "both sources threw"
      // -- returned an identical 200 with `{committed: []}`, so a broken
      // credential was indistinguishable from a quiet night.
      const result = await runHarvest(env);
      return new Response(JSON.stringify(result), {
        status: harvestStatus(result),
        headers: { "Content-Type": "application/json", ...corsHeaders(env) },
      });
    }

    return new Response("Not found", { status: 404, headers: corsHeaders(env) });
  },

  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext): Promise<void> {
    // Both `waitUntil` (so the runtime keeps the invocation alive) and
    // `await` (so a rejection actually marks the cron invocation failed).
    // The un-awaited `ctx.waitUntil(runHarvest(env))` this replaces reported
    // success no matter what happened, and runHarvest never rejected anyway.
    const work = (async () => {
      const result = await runHarvest(env);
      if (result.errors.length > 0) {
        throw new Error(
          `Harvest failed: ${result.errors.map((e) => `${e.source}: ${e.message}`).join("; ")}`
        );
      }
      if (Object.values(result.rowCounts).every((n) => n === 0)) {
        // Not an error -- there may genuinely be no telemetry yet -- but it
        // must be visible in `wrangler tail` rather than looking like a
        // successful harvest.
        console.warn("Harvest completed with zero rows from every source:", result.rowCounts);
      }
      console.log("Harvest committed:", result.committed, result.rowCounts);
    })();
    ctx.waitUntil(work);
    await work;
  },
};
