// GitHub Contents API helper: commits a file into the cost-architect repo's
// telemetry/ folder (create or update), so the existing refit.py + the
// existing nightly-refit.yml GitHub Action can pick it up unchanged.

export async function commitFile(
  repoFullName: string, // "owner/repo"
  branch: string,
  path: string, // e.g. "telemetry/copilot_org_2026-08-09.csv"
  content: string,
  message: string,
  token: string
): Promise<void> {
  const apiBase = `https://api.github.com/repos/${repoFullName}/contents/${encodeURIComponent(path)}`;

  // Look up the current file SHA (if it already exists) — required by the
  // Contents API to update an existing file rather than create a new one.
  let sha: string | undefined;
  const existing = await fetch(`${apiBase}?ref=${encodeURIComponent(branch)}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "cost-architect-gateway",
    },
  });
  if (existing.ok) {
    const json = (await existing.json()) as { sha?: string };
    sha = json.sha;
  }

  const body = {
    message,
    content: base64Encode(content),
    branch,
    ...(sha ? { sha } : {}),
  };

  const res = await fetch(apiBase, {
    method: "PUT",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "cost-architect-gateway",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    throw new Error(`GitHub commit of ${path} failed: ${res.status} ${await res.text()}`);
  }
}

function base64Encode(str: string): string {
  // btoa expects a binary string; encode UTF-8 safely first.
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  bytes.forEach((b) => (binary += String.fromCharCode(b)));
  return btoa(binary);
}
