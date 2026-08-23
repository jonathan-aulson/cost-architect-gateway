import { defineConfig } from "vitest/config";

// Plain Node-based vitest, deliberately NOT @cloudflare/vitest-pool-workers.
//
// Only modules that are free of `cloudflare:` imports can be tested here:
// `src/index.ts` and `src/estimate-session.ts` pull in `cloudflare:workers`
// via the `agents` SDK and the default ESM loader rejects that scheme
// ("Only URLs with a scheme in: file, data, and node are supported").
// Logic that needs testing is therefore kept in importable modules
// (`normalize.ts`, `a2a.ts`, `gate.ts`) or made injectable (`harvester.ts`).
//
// `tsconfig.json`'s `include` stays `src/**/*.ts` on purpose: `npx tsc
// --noEmit` is the type gate for shipped Worker code, and widening it to
// cover `test/**` would require vitest's ambient types and break that gate.
export default defineConfig({
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
  },
});
