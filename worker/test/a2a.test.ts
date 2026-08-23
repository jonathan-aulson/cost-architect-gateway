import { afterEach, describe, expect, it, vi } from "vitest";

import { sendA2AMessage } from "../src/a2a";

const BASE = "https://accel.example.com/personas/cost-architect";
const TOKEN = "tok";

type Call = { url: string; init?: RequestInit };

/**
 * Stubs global fetch with a two-stop script: the agent-card GET, then the
 * JSON-RPC POST. Returns the recorded calls so a test can assert the URLs
 * the client actually reached for.
 */
function stubFetch(card: unknown, rpcResponse: unknown, opts: { cardStatus?: number } = {}) {
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (input: any, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const body = calls.length === 1 ? card : rpcResponse;
    const status = calls.length === 1 ? (opts.cardStatus ?? 200) : 200;
    return new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("agent card resolution", () => {
  it("preserves a base URL's own path segment when fetching the card", () => {
    // new URL("/.well-known/agent.json", BASE) would replace the ENTIRE path
    // and silently hit the wrong host root.
    const calls = stubFetch({ url: "https://accel.example.com/rpc" }, { result: { text: "{}" } });
    return sendA2AMessage(BASE, TOKEN, {}).then(() => {
      expect(calls[0].url).toBe(
        "https://accel.example.com/personas/cost-architect/.well-known/agent.json"
      );
    });
  });

  it("does not double the slash when the base URL has a trailing one", async () => {
    const calls = stubFetch({ url: "https://accel.example.com/rpc" }, { result: { text: "{}" } });
    await sendA2AMessage(BASE + "/", TOKEN, {});
    expect(calls[0].url).toBe(
      "https://accel.example.com/personas/cost-architect/.well-known/agent.json"
    );
  });

  it("posts to the endpoint the card names", async () => {
    const calls = stubFetch({ url: "https://accel.example.com/rpc" }, { result: { text: "{}" } });
    await sendA2AMessage(BASE, TOKEN, {});
    expect(calls[1].url).toBe("https://accel.example.com/rpc");
    expect(calls[1].init?.method).toBe("POST");
  });

  it("falls back to the base URL when the card omits `url`", async () => {
    const calls = stubFetch({ name: "cost-architect" }, { result: { text: "{}" } });
    await sendA2AMessage(BASE, TOKEN, {});
    expect(calls[1].url).toBe(BASE);
  });

  it("throws when the card cannot be fetched", async () => {
    stubFetch({ error: "nope" }, {}, { cardStatus: 404 });
    await expect(sendA2AMessage(BASE, TOKEN, {})).rejects.toThrow(/Failed to fetch agent card/);
  });
});

describe("reply extraction", () => {
  it("parses the spec-shaped artifact text part as JSON", async () => {
    stubFetch(
      { url: "https://accel.example.com/rpc" },
      {
        jsonrpc: "2.0",
        result: {
          artifacts: [
            { parts: [{ type: "data" }, { type: "text", text: '{"rollup":{"p80":42}}' }] },
          ],
        },
      }
    );
    await expect(sendA2AMessage(BASE, TOKEN, {})).resolves.toEqual({ rollup: { p80: 42 } });
  });

  it("parses the flatter `result.message` shape", async () => {
    stubFetch(
      { url: "https://accel.example.com/rpc" },
      { jsonrpc: "2.0", result: { message: { parts: [{ type: "text", text: '{"ok":true}' }] } } }
    );
    await expect(sendA2AMessage(BASE, TOKEN, {})).resolves.toEqual({ ok: true });
  });

  it("returns the raw result when no text part is present", async () => {
    stubFetch(
      { url: "https://accel.example.com/rpc" },
      { jsonrpc: "2.0", result: { artifacts: [{ parts: [{ type: "data", data: { a: 1 } }] }] } }
    );
    await expect(sendA2AMessage(BASE, TOKEN, {})).resolves.toEqual({
      artifacts: [{ parts: [{ type: "data", data: { a: 1 } }] }],
    });
  });

  it("returns plain text unchanged when the text part is not JSON", async () => {
    stubFetch(
      { url: "https://accel.example.com/rpc" },
      { jsonrpc: "2.0", result: { text: "I need more information." } }
    );
    await expect(sendA2AMessage(BASE, TOKEN, {})).resolves.toBe("I need more information.");
  });

  it("sends the payload as a JSON string in a text part", async () => {
    const calls = stubFetch({ url: "https://accel.example.com/rpc" }, { result: { text: "{}" } });
    await sendA2AMessage(BASE, TOKEN, { request_type: "token_estimate" });
    const sent = JSON.parse(String(calls[1].init?.body));
    expect(sent.jsonrpc).toBe("2.0");
    expect(sent.method).toBe("message/send");
    expect(JSON.parse(sent.params.message.parts[0].text)).toEqual({
      request_type: "token_estimate",
    });
  });
});

describe("JSON-RPC error envelopes", () => {
  it("throws instead of passing a JSON-RPC error through as an estimate", async () => {
    // JSON-RPC errors come back with HTTP 200, so `res.ok` says nothing. The
    // old `json?.result ?? json` fallback returned the whole error envelope
    // to the caller, which then stored it as the Cost Architect's answer.
    stubFetch(
      { url: "https://accel.example.com/rpc" },
      { jsonrpc: "2.0", id: "1", error: { code: -32601, message: "Method not found" } }
    );
    await expect(sendA2AMessage(BASE, TOKEN, {})).rejects.toThrow(/-32601.*Method not found/);
  });

  it("throws on an error envelope even when it carries a text part", async () => {
    stubFetch(
      { url: "https://accel.example.com/rpc" },
      { jsonrpc: "2.0", id: "1", error: { code: -32000, message: "rate limited", data: { retryAfter: 30 } } }
    );
    await expect(sendA2AMessage(BASE, TOKEN, {})).rejects.toThrow(/rate limited/);
  });

  it("still returns a normal result when `error` is absent", async () => {
    stubFetch({ url: "https://accel.example.com/rpc" }, { jsonrpc: "2.0", id: "1", result: { text: '{"a":1}' } });
    await expect(sendA2AMessage(BASE, TOKEN, {})).resolves.toEqual({ a: 1 });
  });
});
