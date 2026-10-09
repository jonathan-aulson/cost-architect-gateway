import type { AppInsightsQueryResult } from "./kql";

/** Anything that can mint a bearer token; satisfied by @azure/identity credentials. */
export interface TokenSource {
  getToken(scope: string): Promise<{ token: string } | null>;
}

export const APPINSIGHTS_SCOPE = "https://api.applicationinsights.io/.default";

/**
 * Runs a KQL query through the Application Insights Query API using an Entra
 * ID bearer token (Monitoring Reader on the resource is sufficient). The App
 * ID form is used rather than the workspace API so the classic table names
 * (`dependencies`, `traces`) in the KQL stay valid.
 */
export async function queryAppInsights(
  appId: string,
  credential: TokenSource,
  kql: string,
  timespan = "P1D",
  fetchImpl: typeof fetch = fetch
): Promise<AppInsightsQueryResult> {
  const token = await credential.getToken(APPINSIGHTS_SCOPE);
  if (!token) throw new Error("Could not acquire an Entra ID token for Application Insights (run `az login`?)");

  const res = await fetchImpl(`https://api.applicationinsights.io/v1/apps/${encodeURIComponent(appId)}/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query: kql, timespan }),
  });

  if (!res.ok) {
    throw new Error(`Application Insights query failed: ${res.status} ${await res.text()}`);
  }
  return (await res.json()) as AppInsightsQueryResult;
}
