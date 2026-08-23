// Minimal A2A (Agent2Agent) client.
//
// This follows the public A2A protocol shape: an "Agent Card" published at
// {baseUrl}/.well-known/agent.json describing the agent's message endpoint,
// and a JSON-RPC 2.0 "message/send" call against that endpoint returning a
// Task object whose artifacts carry the agent's reply.
//
// IMPORTANT: confirm the exact agent-card path, auth header convention, and
// response shape against your actual Accelerator environment before relying
// on this in production — platform specifics can differ from the spec.

interface AgentCard {
  url: string; // the actual message endpoint to POST to
  name?: string;
  [key: string]: unknown;
}

async function getAgentCard(baseUrl: string, token: string): Promise<AgentCard> {
  // A leading-slash relative URL (new URL("/x", base)) replaces the ENTIRE
  // path of `base` per WHATWG URL semantics -- if baseUrl includes its own
  // path segment (e.g. https://accel.example.com/personas/cost-architect,
  // per .dev.vars.example), that segment would be silently discarded and
  // the request would go to https://accel.example.com/.well-known/agent.json
  // instead. Append to the existing path (normalizing slashes) so any base
  // path is preserved.
  const normalizedBase = baseUrl.endsWith("/") ? baseUrl.slice(0, -1) : baseUrl;
  const cardUrl = `${normalizedBase}/.well-known/agent.json`;
  const res = await fetch(cardUrl, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new Error(`Failed to fetch agent card from ${cardUrl}: ${res.status} ${await res.text()}`);
  }
  const card = (await res.json()) as AgentCard;
  if (!card.url) {
    // Some deployments serve the card at the base URL and also accept
    // messages directly there — fall back to baseUrl if the card omits it.
    card.url = baseUrl;
  }
  return card;
}

/**
 * Send a single text/JSON payload to an A2A agent and return its reply,
 * parsed as JSON if possible, else the raw text.
 */
export async function sendA2AMessage(
  baseUrl: string,
  token: string,
  payload: unknown
): Promise<unknown> {
  const card = await getAgentCard(baseUrl, token);

  const body = {
    jsonrpc: "2.0",
    id: crypto.randomUUID(),
    method: "message/send",
    params: {
      message: {
        role: "user",
        messageId: crypto.randomUUID(),
        parts: [{ type: "text", text: JSON.stringify(payload) }],
      },
    },
  };

  const res = await fetch(card.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    throw new Error(`A2A call to ${card.url} failed: ${res.status} ${await res.text()}`);
  }

  const json = (await res.json()) as any;

  // A JSON-RPC error comes back with HTTP 200, so `res.ok` above says
  // nothing about it. The `json?.result ?? json` fallback below used to
  // return the whole error envelope to the caller, which then stored it as
  // the agent's answer -- a failed call became an "estimate". Bail out
  // BEFORE any text extraction. `result` and `error` are mutually exclusive
  // in JSON-RPC 2.0, so the presence of a result wins if a server sends
  // both.
  if (
    json !== null &&
    typeof json === "object" &&
    json.error !== undefined &&
    json.error !== null &&
    json.result === undefined
  ) {
    const code = json.error?.code ?? "unknown";
    const message = json.error?.message ?? JSON.stringify(json.error);
    throw new Error(`A2A call to ${card.url} returned JSON-RPC error ${code}: ${message}`);
  }

  // Defensive extraction: the spec returns a Task with .result.artifacts[].parts[],
  // but some implementations return a flatter { result: { message: {...} } } or
  // even a bare { text: "..." } — try the common shapes before giving up.
  const text: string | undefined =
    json?.result?.artifacts?.[0]?.parts?.find((p: any) => p.type === "text")?.text ??
    json?.result?.message?.parts?.find((p: any) => p.type === "text")?.text ??
    json?.result?.text ??
    json?.text;

  if (text === undefined) {
    // Return the raw JSON-RPC result so the caller can still inspect it
    // and we can tighten this parser once the real response shape is known.
    return json?.result ?? json;
  }

  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
