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
    percentilesBody.innerHTML = "";
    const rollup =
      report.costArchitectResponse?.rollup?.org ||
      report.costArchitectResponse?.org ||
      report.costArchitectResponse?.percentiles ||
      null;

    if (rollup && typeof rollup === "object") {
      for (const [tokenClass, stats] of Object.entries(rollup)) {
        if (!stats || typeof stats !== "object") continue;
        const p50 = stats.p50 ?? stats.P50;
        const p80 = stats.p80 ?? stats.P80;
        const p95 = stats.p95 ?? stats.P95;
        if (p50 === undefined && p80 === undefined && p95 === undefined) continue;
        const row = document.createElement("tr");
        row.innerHTML = `<td>${tokenClass}</td><td>${fmtNum(p50)}</td><td>${fmtNum(p80)}</td><td>${fmtNum(p95)}</td>`;
        percentilesBody.appendChild(row);
      }
    }
    if (!percentilesBody.children.length) {
      const row = document.createElement("tr");
      row.innerHTML = `<td colspan="4" style="color: var(--muted); text-align:center;">No structured percentile data found — see raw JSON below.</td>`;
      percentilesBody.appendChild(row);
    }

    // --- Assumptions ---
    assumptionsList.innerHTML = "";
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
