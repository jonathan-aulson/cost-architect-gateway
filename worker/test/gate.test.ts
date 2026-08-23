import { describe, expect, it } from "vitest";

import { resolveApprovalGate } from "../src/gate";

describe("resolveApprovalGate — only the literal approval approves", () => {
  it("approves the exact string `auto_approved`", () => {
    expect(resolveApprovalGate({ approval_gate: "auto_approved" })).toBe("auto_approved");
  });

  it("tolerates surrounding whitespace and casing on that one literal", () => {
    expect(resolveApprovalGate({ approval_gate: "  Auto_Approved " })).toBe("auto_approved");
  });

  it.each(["rejected", "blocked", "needs_revision", "denied", "needs_review"])(
    "never approves the non-approval verdict %s",
    (verdict) => {
      const gate = resolveApprovalGate({ approval_gate: verdict });
      expect(gate).not.toBe("auto_approved");
      expect(gate).toBe("human_review_required");
    }
  );

  it("keeps `human_review_required` as itself", () => {
    expect(resolveApprovalGate({ approval_gate: "human_review_required" })).toBe(
      "human_review_required"
    );
  });

  it.each([
    ["a bare boolean true", true],
    ["an empty object", {}],
    ["a nested object", { verdict: "ok" }],
    ["a number", 1],
    ["an unrecognized string", "looks_fine_to_me"],
    ["an empty string", ""],
  ])("resolves %s to `unknown`, never to approval", (_label, value) => {
    const gate = resolveApprovalGate({ approval_gate: value });
    expect(gate).not.toBe("auto_approved");
    expect(gate).toBe("unknown");
  });

  it("resolves a missing approval_gate to `unknown`", () => {
    expect(resolveApprovalGate({})).toBe("unknown");
    expect(resolveApprovalGate({ approval_gate: null })).toBe("unknown");
    expect(resolveApprovalGate({ approval_gate: undefined })).toBe("unknown");
  });

  it("resolves a non-object judge response to `unknown`", () => {
    // sendA2AMessage returns plain text when the reply is not JSON.
    expect(resolveApprovalGate("I could not grade this estimate.")).toBe("unknown");
    expect(resolveApprovalGate(null)).toBe("unknown");
    expect(resolveApprovalGate(undefined)).toBe("unknown");
    expect(resolveApprovalGate([{ approval_gate: "auto_approved" }])).toBe("unknown");
  });
});
