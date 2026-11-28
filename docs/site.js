// Petri site: theme, install pill, copy buttons, the copilot board, and the playground.
(function () {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const ROOT = document.documentElement.dataset.root || "./";

  // Theme: Auto → Dark → Light.
  const order = ["auto", "dark", "light"];
  const label = { auto: "Auto", dark: "Dark", light: "Light" };
  let theme = localStorage.getItem("petri-theme") || "auto";
  const applyTheme = () => {
    if (theme === "auto") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
    $("themeLabel").textContent = label[theme];
  };
  $("theme").addEventListener("click", () => {
    theme = order[(order.indexOf(theme) + 1) % order.length];
    if (theme === "auto") localStorage.removeItem("petri-theme"); else localStorage.setItem("petri-theme", theme);
    applyTheme();
  });
  applyTheme();

  // Mobile menu.
  const menu = $("menu"), mobileNav = $("mobileNav");
  if (menu && mobileNav) menu.addEventListener("click", () => {
    const open = mobileNav.hidden;
    mobileNav.hidden = !open;
    menu.setAttribute("aria-expanded", String(open));
  });

  // Install pill tabs (landing page).
  const pill = $("pill");
  if (pill) pill.querySelectorAll("[role=tab]").forEach((tab) => tab.addEventListener("click", () => {
    pill.querySelectorAll("[role=tab]").forEach((t) => t.setAttribute("aria-selected", String(t === tab)));
    $("pillCmd").textContent = tab.dataset.cmd;
  }));

  // Copy buttons.
  document.addEventListener("click", async (e) => {
    const b = e.target.closest(".copy");
    if (!b) return;
    const text = b.dataset.copy ?? (b.dataset.copyFrom ? $(b.dataset.copyFrom)?.textContent : b.closest(".code-block")?.querySelector("pre")?.textContent) ?? "";
    try { await navigator.clipboard.writeText(text); } catch { return; }
    b.textContent = "copied"; b.classList.add("done");
    setTimeout(() => { b.textContent = "copy"; b.classList.remove("done"); }, 1600);
  });

  // The copilot board: the recorded setup run, one line at a time.
  const STEPS = [
    ["found", "PETRI012 · server.mjs:6", "self-hosted SDK would send every event to Flagsmith Cloud"],
    ["approved", "POST …/experiment-metrics/", "\"Checkout conversion\" counts checkout_completed"],
    ["approved", "edit server.mjs (diff)", "getExperimentFlag per shopper · eventsApiUrl → your Flagsmith"],
    ["fixed", "PETRI012 cleared", "exposures and events now reach self-hosted Flagsmith"],
    ["approved", "POST …/experiments/", "Delivery promise on the buy button · 3 arms, 33/33/33"],
    ["approved", "POST …/experiments/{id}/start/", "running: CodeLens shows lift and chance to win"],
  ];
  const ledger = $("ledger");
  const row = ([tag, what, why]) => `<li><span class="tag ${tag}">${tag}</span><span class="what">${esc(what)}</span><span class="why">${esc(why)}</span></li>`;
  if (!ledger) { /* not the landing page */ }
  else if (reduced) {
    ledger.innerHTML = STEPS.map(row).join("");
    $("boardState").textContent = "done";
  } else {
    let shown = 0;
    const tick = () => {
      if (shown >= STEPS.length + 3) { shown = 0; ledger.innerHTML = ""; $("boardState").textContent = "live"; }
      if (shown < STEPS.length) ledger.insertAdjacentHTML("beforeend", row(STEPS[shown]));
      if (shown === STEPS.length - 1) $("boardState").textContent = "done";
      shown++;
    };
    tick();
    setInterval(tick, 1300);
  }

  // Playground: the extension's rule engine (playground/petri-rules.js exposes Petri.check).
  const DOCS = ROOT + "docs/diagnostics/#";
  const ANCHORS = { PETRI001: "petri001-unknown-flag", PETRI002: "petri002-event-doesnt-match-a-metric", PETRI003: "petri003-metric-never-tracked", PETRI004: "petri004-variant-without-a-key", PETRI005: "petri005-read-without-exposure", PETRI006: "petri006-no-identity", PETRI007: "petri007-events-disabled", PETRI008: "petri008-events-never-flushed", PETRI009: "petri009-phantom-arm", PETRI010: "petri010-decided-flag", PETRI011: "petri011-no-event-storage", PETRI012: "petri012-self-hosted-events-sent-to-cloud", PETRI013: "petri013-treatment-changed-while-running", PETRI014: "petri014-conversion-tracked-under-a-different-identity", PETRI015: "petri015-a-new-random-identity-on-every-call", PETRI016: "petri016-flagsmith-sdk-too-old-for-experiments", PETRI017: "petri017-variant-in-a-cached-or-static-response", PETRI018: "petri018-event-lost-when-the-page-navigates", PETRI019: "petri019-python-max_buffer_items1", PETRI020: "petri020-an-sdk-that-sends-no-experiment-events" };

  const PRESETS = [
    { name: "Self-hosted shop (the silent one)", code:
`// server.mjs: flags work, so nobody notices the experiment gets no data.
import { Flagsmith } from "@flagsmith/nodejs";

const flagsmith = new Flagsmith({
  environmentKey: process.env.FLAGSMITH_ENVIRONMENT_KEY,
  apiUrl: "https://flags.internal.example.com/api/v1/",
  enableEvents: true,
});

export async function buyButton(shopperId) {
  const flag = await flagsmith.getExperimentFlag("checkout_cta", shopperId);
  return flag.value ?? "Buy now";
}

export function checkout(shopperId, qty) {
  flagsmith.trackEvent("checkout_completed", { identifier: shopperId });
  flagsmith.trackEvent("order_value", { identifier: shopperId, value: 499 * qty });
}

process.on("SIGTERM", () => flagsmith.close());
` },
    { name: "Browser checkout", code:
`// checkout.js in the browser
import flagsmith from "flagsmith";

flagsmith.init({ environmentID: "<environment key>" });

export function renderCheckout(button) {
  const label = flagsmith.getValue("checkout_cta");
  button.textContent = label ?? "Buy now";
  button.onclick = () => flagsmith.trackEvent("Checkout_Completed");
  if (flagsmith.hasFeature("express_chekout")) showExpressPay();
}
` },
    { name: "Server, no identity", code:
`// api.js: Express handler on the Node server SDK
import { Flagsmith } from "@flagsmith/nodejs";

const flagsmith = new Flagsmith({
  environmentKey: process.env.FLAGSMITH_ENVIRONMENT_KEY,
  enableEvents: true,
  eventProcessorConfig: { eventsApiUrl: "https://flags.internal.example.com/api/" },
});

app.get("/product", async (req, res) => {
  const flag = await flagsmith.getExperimentFlag("checkout_cta");
  res.render("product", { cta: flag.value });
});

app.post("/checkout", (req, res) => {
  flagsmith.trackEvent("checkout_completed", { identifier: req.user.id });
  res.sendStatus(204);
});
` },
    { name: "Identity and caching", code:
`// shop.js: wired up, and still measured wrong.
import { Flagsmith } from "@flagsmith/nodejs";
import { randomUUID } from "node:crypto";

const flagsmith = new Flagsmith({
  environmentKey: process.env.FLAGSMITH_ENVIRONMENT_KEY,
  enableEvents: true,
  eventProcessorConfig: { eventsApiUrl: "https://flags.internal.example.com/api/" },
});

app.get("/", async (req, res) => {
  const flag = await flagsmith.getExperimentFlag("checkout_cta", req.user.id);
  res.set("Cache-Control", "public, max-age=600");
  res.render("product", { cta: flag.value });
});

app.get("/promo", async (req, res) => {
  const flag = await flagsmith.getExperimentFlag("checkout_cta", randomUUID());
  res.render("promo", { cta: flag.value });
});

app.post("/checkout", (req, res) => {
  flagsmith.trackEvent("checkout_completed", { identifier: req.user.email });
  flagsmith.trackEvent("order_value", { identifier: req.user.email, value: 499 });
  res.sendStatus(204);
});

process.on("SIGTERM", () => flagsmith.close());
` },
    { name: "Fixed (what Petri ships)", code:
`// server.mjs: the shop after Petri's fixes
import { Flagsmith } from "@flagsmith/nodejs";

const API = process.env.FLAGSMITH_API_URL;
const flagsmith = new Flagsmith({
  environmentKey: process.env.FLAGSMITH_ENVIRONMENT_KEY,
  apiUrl: API,
  enableEvents: true,
  // Self-hosted: send events to our own Flagsmith, not Flagsmith Cloud.
  eventProcessorConfig: { eventsApiUrl: API.replace(/v1\\/?$/, "") },
});

export async function buyButton(shopperId) {
  const flag = await flagsmith.getExperimentFlag("checkout_cta", shopperId);
  return flag.value ?? "Buy now";
}

export function checkout(shopperId, qty) {
  flagsmith.trackEvent("checkout_completed", { identifier: shopperId });
  flagsmith.trackEvent("order_value", { identifier: shopperId, value: 499 * qty });
}

process.on("SIGTERM", () => flagsmith.close());
` },
  ];

  const WORLD = [
    ["selfHosted", "Self-hosted Flagsmith", "your own server, not Cloud"],
    ["warehouse", "Event storage connected", "off: events are rejected (404)"],
    ["variantKeys", "Variants have keys", "off: exposures can't be matched"],
    ["phantomArm", "An exposure sent the label, not the key", "a phantom arm in the results"],
    ["skewedSplit", "Traffic split went wrong", "760 / 598 / 670 on a 33/33/33 split"],
    ["finished", "Experiment finished", "free_shipping shipped; the rest is dead code"],
  ];

  // Docs index: filter the cards.
  const filter = $("docFilter");
  if (filter) filter.addEventListener("input", () => {
    const q = filter.value.trim().toLowerCase();
    let shown = 0;
    document.querySelectorAll(".doc-card").forEach((c) => { const hit = !q || c.dataset.search.includes(q); c.hidden = !hit; if (hit) shown++; });
    document.querySelectorAll(".doc-group").forEach((g) => { g.hidden = ![...g.querySelectorAll(".doc-card")].some((c) => !c.hidden); });
    $("docsEmpty").hidden = shown > 0;
  });

  // Docs: highlight the section in view in "On this page".
  const tocLinks = [...document.querySelectorAll(".docs-toc a")];
  if (tocLinks.length && "IntersectionObserver" in window) {
    const byId = new Map(tocLinks.map((a) => [a.getAttribute("href").slice(1), a]));
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { tocLinks.forEach((a) => a.classList.remove("on")); byId.get(e.target.id)?.classList.add("on"); }
    }, { rootMargin: "-80px 0px -70% 0px" });
    byId.forEach((_, id) => { const h = document.getElementById(id); if (h) io.observe(h); });
  }

  if (!window.Petri || !$("code")) return;
  const code = $("code"), gutter = $("gutter");
  const world = { ...Petri.defaultWorld };
  let active = 0;

  const renderPresets = () => {
    $("presets").innerHTML = PRESETS.map((p, i) => `<button type="button" data-i="${i}" aria-pressed="${i === active}">${esc(p.name)}</button>`).join("");
  };
  const renderWorld = () => {
    $("world").innerHTML = WORLD.map(([k, l, hint]) => `<label><input type="checkbox" data-k="${k}" ${world[k] ? "checked" : ""}><span>${l}<small>${hint}</small></span></label>`).join("");
  };

  const run = () => {
    const r = Petri.check(code.value, world);
    const lines = code.value.split("\n");
    const worst = {};
    const rank = { error: 3, warning: 2, info: 1, hint: 1 };
    for (const f of r.findings) if (!worst[f.line] || rank[f.severity] > rank[worst[f.line]]) worst[f.line] = f.severity;
    gutter.innerHTML = lines.map((_, i) => `<div class="${worst[i] ?? ""}">${i + 1}</div>`).join("");
    code.style.height = (lines.length * 20 + 24) + "px";
    const sev = { error: 0, warning: 0, other: 0 };
    for (const f of r.findings) f.severity === "error" ? sev.error++ : f.severity === "warning" ? sev.warning++ : sev.other++;
    const n = (k, w) => `${k} ${w}${k === 1 ? "" : "s"}`;
    $("count").textContent = r.findings.length ? [n(sev.error, "error"), n(sev.warning, "warning"), sev.other ? n(sev.other, "note") : ""].filter(Boolean).join(" · ") : "";
    $("where").textContent = `${n(r.refs.length, "Flagsmith call")} found`;
    $("findings").innerHTML = r.findings.length
      ? r.findings.map((f) => `<li><span class="sev ${f.severity}">${f.code}</span><span class="head"><a href="${DOCS}${ANCHORS[f.code] ?? ""}" target="_blank" rel="noopener">Line ${f.line + 1}</a></span><span class="msg">${esc(f.message)}</span>${f.fix ? `<span class="fix">quick fix in the editor: ${esc(f.fix.title)}</span>` : ""}</li>`).join("")
      : `<li class="empty">${r.refs.length ? "<b>No problems.</b> This experiment's wiring is sound. Flip a switch below to break the Flagsmith side." : "No Flagsmith SDK calls found yet. Pick an example above or paste your own."}</li>`;
    const hasLoss = r.arms.some((a) => a.loss !== undefined);
    $("arms").innerHTML = `<tr><th>arm</th><th>shoppers</th><th>converted</th><th>lift</th><th>95% interval</th><th>chance to win</th>${hasLoss ? "<th>expected loss</th>" : ""}</tr>` +
      r.arms.map((a) => `<tr><td>${esc(a.key)}</td><td>${a.n.toLocaleString("en-IN")}</td><td>${a.rate}</td><td>${a.lift}</td><td>${a.ci}</td><td>${a.chance}</td>${hasLoss ? `<td>${esc(a.loss)}</td>` : ""}</tr>`).join("");
    $("banner").textContent = world.finished ? "Completed: free_shipping rolled out." : r.flagsmithBanner + " Sample-ratio p-value: not reported.";
    const v = r.verdict;
    const verdictLabel = { ship: `Ship ${v.variantKey}`, keep_control: "Keep control", keep_running: "Keep running", investigate: "Don't trust this yet: investigate" }[v.verdict] ?? v.verdict;
    $("verdict").textContent = world.finished ? "Finished. The losing code paths are dead code (PETRI010)." : verdictLabel;
    $("petriVerdict").className = "verdict petri " + (world.finished ? "" : v.verdict);
    const srm = r.srm.p === null ? "Sample-ratio check: not enough matched exposures." : `Sample-ratio check: p = ${r.srm.p < 0.001 ? r.srm.p.toExponential(1) : r.srm.p.toFixed(3)} (${r.srm.source === "petri" ? "Petri's own chi-square; Flagsmith reports none while an experiment runs, Flagsmith#9128" : "Flagsmith"}).`;
    $("reasons").innerHTML = [srm, ...v.reasons].map((x) => `<li>${esc(x)}</li>`).join("");
  };

  $("presets").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    active = Number(b.dataset.i); code.value = PRESETS[active].code; renderPresets(); run();
  });
  $("world").addEventListener("change", (e) => { world[e.target.dataset.k] = e.target.checked; run(); });
  code.addEventListener("input", () => { active = -1; renderPresets(); run(); });
  code.addEventListener("keydown", (e) => {
    if (e.key === "Tab") { e.preventDefault(); const s = code.selectionStart; code.setRangeText("  ", s, code.selectionEnd, "end"); run(); }
  });
  $("editor").addEventListener("click", (e) => { if (e.target === $("editor") || e.target.closest(".gutter")) code.focus(); });

  code.value = PRESETS[0].code;
  renderPresets(); renderWorld(); run();
})();
