(function () {
  const cfg = window.COST_ARCHITECT_CONFIG || {};
  const form = document.getElementById("estimate-form");
  const submitBtn = document.getElementById("submit-btn");
  const statusEl = document.getElementById("status");
  const statusText = document.getElementById("status-text");
  const errorBox = document.getElementById("error-box");
  const reportEl = document.getElementById("report");
  const gateBanner = document.getElementById("gate-banner");
  const percentilesBody = document.querySelector("#percentiles-table tbody");
  const assumptionsList = document.getElementById("assumptions-list");
  const judgeNotes = document.getElementById("judge-notes");
  const rawToggle = document.getElementById("raw-toggle");
  const rawJson = document.getElementById("raw-json");

  // Render Turnstile only if a site key is configured.
  if (cfg.TURNSTILE_SITE_KEY) {
    window.addEventListener("load", () => {
      if (window.turnstile) {
        window.turnstile.render("#turnstile-widget", { sitekey: cfg.TURNSTILE_SITE_KEY });
      }
    });
  } else {
    document.getElementById("turnstile-widget").style.display = "none";
  }

  rawToggle.addEventListener("click", () => {
    rawJson.classList.toggle("active");
    rawToggle.textContent = rawJson.classList.contains("active")
      ? "▾ Hide raw response JSON"
      : "▸ Show raw response JSON";
  });

  function setLoading(loading, message) {
    submitBtn.disabled = loading;
    statusEl.classList.toggle("active", loading);
    if (message) statusText.textContent = message;
  }

  function showError(message) {
    errorBox.textContent = message;
    errorBox.classList.add("active");
  }

  function clearError() {
    errorBox.textContent = "";
    errorBox.classList.remove("active");
  }

  function fmtNum(n) {
    if (n === null || n === undefined || Number.isNaN(n)) return "—";
    return Math.round(n).toLocaleString();
  }

  function renderReport(report) {
    reportEl.classList.add("active");
    reportEl.scrollIntoView({ behavior: "smooth" });

    // --- Approval gate banner ---
    const gate = report.approvalGate || "unknown";
    gateBanner.className = "gate-banner " +
      (gate === "auto_approved" ? "gate-approved" : gate === "human_review_required" ? "gate-review" : "gate-unknown");
    gateBanner.textContent =
      gate === "auto_approved" ? "✓ Auto-approved by Calibration Judge"
      : gate === "human_review_required" ? "⚠ Human review required (Calibration Judge flagged this estimate)"
      : "Judge verdict unknown — see raw response";

    // --- Percentiles table ---
    // Defensive: the Cost Architect's response shape is not fully locked
    // down yet, so we probe a couple of likely paths before giving up.
    // `rollup.by_model.<model>.percentiles` is the shape engine/simulate.py
    // (the one concrete, controlled artifact in this system) actually
    // returns -- the org/percentiles guesses below are kept as fallbacks in
    // case a persona wraps or reshapes the engine's raw output before
    // returning it, but the known-correct shape is checked first.
    while (percentilesBody.firstChild) percentilesBody.removeChild(percentilesBody.firstChild);

    const byModel = report.costArchitectResponse?.rollup?.by_model;
    const rows = [];
    if (byModel && typeof byModel === "object") {
      const modelIds = Object.keys(byModel);
      for (const modelId of modelIds) {
        const percentiles = byModel[modelId]?.percentiles;
        if (!percentiles || typeof percentiles !== "object") continue;
        for (const [tokenClass, stats] of Object.entries(percentiles)) {
          if (!stats || typeof stats !== "object") continue;
          const label = modelIds.length > 1 ? `${tokenClass} (${modelId})` : tokenClass;
          rows.push([label, stats.p50 ?? stats.P50, stats.p80 ?? stats.P80, stats.p95 ?? stats.P95]);
        }
      }
    }

    if (!rows.length) {
      const rollup =
        report.costArchitectResponse?.rollup?.org ||
        report.costArchitectResponse?.org ||
        report.costArchitectResponse?.percentiles ||
        null;
      if (rollup && typeof rollup === "object") {
        for (const [tokenClass, stats] of Object.entries(rollup)) {
          if (!stats || typeof stats !== "object") continue;
          rows.push([tokenClass, stats.p50 ?? stats.P50, stats.p80 ?? stats.P80, stats.p95 ?? stats.P95]);
        }
      }
    }

    for (const [label, p50, p80, p95] of rows) {
      if (p50 === undefined && p80 === undefined && p95 === undefined) continue;
      const row = document.createElement("tr");
      // Built with textContent, not innerHTML: tokenClass/model labels come
      // straight from an externally-controlled A2A response, so string-
      // interpolating them into innerHTML would be a client-side XSS risk
      // if an upstream agent response were ever compromised or malformed.
      const cells = [label, fmtNum(p50), fmtNum(p80), fmtNum(p95)];
      for (const cellText of cells) {
        const td = document.createElement("td");
        td.textContent = cellText;
        row.appendChild(td);
      }
      percentilesBody.appendChild(row);
    }
    if (!percentilesBody.children.length) {
      const row = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 4;
      td.style.color = "var(--muted)";
      td.style.textAlign = "center";
      td.textContent = "No structured percentile data found — see raw JSON below.";
      row.appendChild(td);
      percentilesBody.appendChild(row);
    }

    // --- Assumptions ---
    while (assumptionsList.firstChild) assumptionsList.removeChild(assumptionsList.firstChild);
    const assumptions = report.costArchitectResponse?.assumptions || [];
    if (Array.isArray(assumptions) && assumptions.length) {
      assumptions.forEach((a) => {
        const li = document.createElement("li");
        li.textContent = typeof a === "string" ? a : JSON.stringify(a);
        assumptionsList.appendChild(li);
      });
    } else {
      const li = document.createElement("li");
      li.textContent = "No explicit assumptions returned.";
      assumptionsList.appendChild(li);
    }

    // --- Judge notes ---
    judgeNotes.textContent =
      report.judgeResponse?.notes || report.judgeResponse?.summary || "No notes returned by the Calibration Judge.";

    rawJson.textContent = JSON.stringify(report, null, 2);
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearError();
    reportEl.classList.remove("active");

    const turnstileToken = cfg.TURNSTILE_SITE_KEY && window.turnstile
      ? window.turnstile.getResponse()
      : undefined;

    const payload = {
      description: document.getElementById("description").value.trim(),
      harness: document.getElementById("harness").value,
      scope: document.getElementById("scope").value,
      runsPerDay: Number(document.getElementById("runsPerDay").value) || undefined,
      activeUsers: Number(document.getElementById("activeUsers").value) || undefined,
      workingDays: Number(document.getElementById("workingDays").value) || undefined,
      presumedModel: document.getElementById("presumedModel").value.trim() || undefined,
      turnstileToken,
    };

    if (!payload.description) {
      showError("Please describe the workload before submitting.");
      return;
    }

    setLoading(true, "Sending to Cost Architect…");

    try {
      const res = await fetch(`${cfg.WORKER_BASE_URL}/api/estimate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      setLoading(true, "Awaiting Calibration Judge review…");

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error || `Request failed (${res.status})`);
      }

      renderReport(data);
    } catch (err) {
      showError(err.message || String(err));
    } finally {
      setLoading(false);
    }
  });
})();
