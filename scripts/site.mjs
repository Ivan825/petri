#!/usr/bin/env node
// Builds the GitHub Pages site in docs/ (served at https://ivan825.github.io/petri/).
//
//   cd scripts && npm install && node site.mjs      (or: npm run build)
//
// - The section pages (how-it-works, playground, experiment, install, trust) come from
//   scripts/site/pages/*.html, wrapped in the shared layout.
// - The docs come from the repo's own Markdown (docs/*.md, CHANGELOG.md and the Agent
//   Skill's SKILL.md), so the site can't drift from what GitHub shows.
// - docs/index.html (the landing page) is hand-written; this script only refreshes its
//   nav, footer and playground between <!-- site:… --> markers.
// Every path is relative, so the site works under /petri/ on GitHub Pages and locally.
import { readFileSync, writeFileSync, mkdirSync, existsSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { Marked } from "marked";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const OUT = join(REPO, "docs");
const GH = "https://github.com/Ivan825/petri";
const CSS_V = "8", JS_V = "6";

// ---------------------------------------------------------------- navigation
const NAV = [
  { key: "how", href: "how-it-works/", label: "How it works" },
  { key: "playground", href: "playground/", label: "Playground" },
  { key: "experiment", href: "experiment/", label: "Experiment" },
  { key: "install", href: "install/", label: "Install" },
  { key: "trust", href: "trust/", label: "Trust" },
  { key: "docs", href: "docs/", label: "Docs" },
];

const DOCS = [
  { slug: "quickstart", src: "docs/quickstart.md", group: "Get started", summary: "From nothing to a running experiment with results next to the code, on the demo shop." },
  { slug: "configuration", src: "docs/configuration.md", group: "Get started", summary: "Keys, flagsmith.json and flagsmith.env, settings and commands." },
  { slug: "self-hosting", src: "docs/self-hosting.md", group: "Get started", summary: "Run Flagsmith with experimentation, store events, and point the SDK's events at your server." },
  { slug: "diagnostics", src: "docs/diagnostics.md", group: "Use Petri", summary: "The 20 ways an experiment silently loses or skews its data, and the fix for each." },
  { slug: "decision-rule", src: "docs/decision-rule.md", group: "Use Petri", summary: "One deterministic rule: when to ship, keep running, keep control or investigate." },
  { slug: "copilot", src: "docs/copilot.md", group: "Use Petri", summary: "The Experiment Copilot: idea to running experiment to cleanup, with every change approved." },
  { slug: "cli", src: "docs/cli.md", group: "Automate", summary: "petri-check in the terminal and in CI: check, lock, watch, rehearse, report and apply, output formats and the GitHub Action." },
  { slug: "mcp", src: "docs/mcp.md", group: "Automate", summary: "An MCP server that changes nothing: any coding agent can run Petri's checks, read verdicts and Watch alerts, and draft plan changes." },
  { slug: "agent-skill", src: "skills/flagsmith-experiment-check/SKILL.md", group: "Automate", summary: "An Agent Skill that does the whole job through the Flagsmith CLI, behind approval gates." },
  { slug: "experiment", src: "docs/experiment.md", group: "Reference", title: "The Petri Coffee experiment", summary: "The experiment we ran with Petri: pre-registration, traffic, results and the ground-truth check." },
  { slug: "gitops", src: "docs/gitops.md", group: "Automate", summary: "Experiments as pull requests: petri.plan.json, a dry run on the PR, apply on merge." },
  { slug: "health", src: "docs/health.md", group: "Use Petri", summary: "The health scorecard: the diagnostics mature platforms run, on Flagsmith data, plus novelty." },
  { slug: "watch", src: "docs/watch.md", group: "Use Petri", summary: "Petri Watch: alerts when a running experiment's measurement breaks, and blames the commit." },
  { slug: "eval", src: "docs/eval.md", group: "Reference", summary: "Measured: an agent with Petri fixes the same 6 bugs with half the tokens and turns, and peeking vs Petri's rule in 2,000 A/A tests." },
  { slug: "faq", src: "docs/faq.md", group: "Reference", summary: "Troubleshooting and common questions." },
  { slug: "changelog", src: "CHANGELOG.md", group: "Reference", summary: "Every release and what changed." },
];
const GROUPS = [...new Set(DOCS.map((d) => d.group))];
const bySrc = new Map(DOCS.map((d) => [resolve(REPO, d.src), d]));

// ---------------------------------------------------------------- helpers
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const decode = (s) => s.replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
const stripTags = (s) => decode(s.replace(/<[^>]+>/g, ""));
const slugify = (text) => text.toLowerCase().trim().replace(/[^\p{L}\p{N}\s_-]/gu, "").replace(/\s/g, "-");
const write = (rel, html) => { const f = join(OUT, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, html); };
const rootFor = (rel) => { const depth = rel.split("/").length - 1; return depth ? "../".repeat(depth) : "./"; };

function header(R, active) {
  const links = NAV.map((n) => `<a href="${R}${n.href}"${n.key === active ? ' aria-current="page"' : ""}>${n.label}</a>`).join("\n      ");
  return `<!-- site:nav -->
<header class="nav">
  <div class="wrap">
    <a class="brand" href="${R}" aria-label="Petri home">
      <img class="logo-for-dark" src="${R}playground/logo-dark.svg" alt="Petri" width="80" height="26">
      <img class="logo-for-light" src="${R}playground/logo-light.svg" alt="Petri" width="80" height="26">
    </a>
    <nav class="links" aria-label="Sections">
      ${links}
    </nav>
    <div class="actions">
      <button class="theme" type="button" id="theme" aria-label="Colour theme"><span aria-hidden="true">◐</span> <span id="themeLabel">Auto</span></button>
      <a class="btn secondary small gh" href="${GH}">GitHub</a>
      <a class="btn primary small" href="${R}install/">Install</a>
      <button class="menu" type="button" id="menu" aria-label="Menu" aria-expanded="false" aria-controls="mobileNav">☰</button>
    </div>
  </div>
  <nav class="mobile-nav" id="mobileNav" aria-label="Sections" hidden>
    ${NAV.map((n) => `<a href="${R}${n.href}"${n.key === active ? ' aria-current="page"' : ""}>${n.label}</a>`).join("")}
    <a href="${GH}">GitHub</a>
  </nav>
</header>
<!-- /site:nav -->`;
}

function footer(R) {
  return `<!-- site:footer -->
<footer>
  <div class="wrap foot-grid">
    <div class="foot-brand">
      <img class="logo-for-dark" src="${R}playground/logo-dark.svg" alt="Petri" width="62" height="20">
      <img class="logo-for-light" src="${R}playground/logo-light.svg" alt="Petri" width="62" height="20">
      <p>Run Flagsmith experiments where the code lives. MIT · built for Toggle Wars (WeMakeDevs × Flagsmith).</p>
    </div>
    <div><h4>Product</h4><a href="${R}how-it-works/">How it works</a><a href="${R}playground/">Playground</a><a href="${R}experiment/">Experiment</a><a href="${R}trust/">Trust</a></div>
    <div><h4>Docs</h4><a href="${R}docs/quickstart/">Quick start</a><a href="${R}docs/diagnostics/">Diagnostics</a><a href="${R}docs/cli/">CLI and CI</a><a href="${R}docs/mcp/">MCP server</a></div>
    <div><h4>Get it</h4><a href="${R}install/">Install</a><a href="${GH}/releases">Releases</a><a href="https://open-vsx.org/extension/ivan825/petri">Open VSX</a><a href="https://www.npmjs.com/package/petri-check">npm</a><a href="${GH}">GitHub</a></div>
  </div>
</footer>
<!-- /site:footer -->`;
}

function layout({ rel, title, description, active, body, extraScripts = "" }) {
  const R = rootFor(rel);
  const full = title ? `${title} · Petri` : "Petri";
  return `<!doctype html>
<html lang="en" data-root="${R}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(full)}</title>
<meta name="description" content="${esc(description)}">
<meta property="og:title" content="${esc(full)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:image" content="https://ivan825.github.io/petri/media/results.jpg">
<meta name="theme-color" content="#09090b">
<link rel="icon" href="${R}playground/logo-dark.svg">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@400;500;600;700&family=Geist+Mono:wght@400;500;600;700&display=swap">
<link rel="stylesheet" href="${R}site.css?v=${CSS_V}">
<script>(function () { var t = localStorage.getItem("petri-theme"); if (t === "dark" || t === "light") document.documentElement.dataset.theme = t; })();</script>
</head>
<body>

${header(R, active)}

<main id="top">
${body}
</main>

${footer(R)}

${extraScripts}<script src="${R}site.js?v=${JS_V}"></script>
</body>
</html>
`;
}

// ---------------------------------------------------------------- partials and section pages
const partial = (name) => readFileSync(join(HERE, "site", "partials", `${name}.html`), "utf8");
// The 12 rules' one-line summaries, read from the extension's source so the site can't drift.
const RULES = [...readFileSync(join(REPO, "extension/src/rules.ts"), "utf8").matchAll(/(PETRI\d{3}):\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => [m[1], m[2].replace(/\\"/g, '"')]);
const diagAnchors = new Map([...readFileSync(join(REPO, "docs/diagnostics.md"), "utf8").matchAll(/^### (PETRI\d{3}):?.*$/gm)].map((m) => [m[1], slugify(m[0].slice(4))]));
const rulesTable = (R) => `<div class="table-wrap"><table class="rules"><thead><tr><th>Code</th><th>What goes wrong</th></tr></thead><tbody>${RULES.map(([c, t]) => `<tr><td><a class="code-inline" href="${R}docs/diagnostics/#${diagAnchors.get(c) ?? ""}">${c}</a></td><td>${esc(t)}</td></tr>`).join("")}</tbody></table></div>`;
const fill = (html, R) => html.replace(/\{\{root\}\}/g, R).replace(/<!-- generated:rules -->/g, () => rulesTable(R)).replace(/<!-- include:(\w[\w-]*) -->/g, (_, n) => fill(partial(n), R));

const pagesDir = join(HERE, "site", "pages");
const built = [];
for (const file of readdirSync(pagesDir).filter((f) => f.endsWith(".html"))) {
  const raw = readFileSync(join(pagesDir, file), "utf8");
  const meta = JSON.parse(/^<!--\s*(\{[\s\S]*?\})\s*-->/.exec(raw)[1]);
  const slug = file.replace(/\.html$/, "");
  const rel = `${slug}/index.html`;
  const R = rootFor(rel);
  const body = fill(raw.replace(/^<!--[\s\S]*?-->\s*/, ""), R);
  const scripts = meta.playground ? `<script src="${R}playground/petri-rules.js"></script>\n` : "";
  write(rel, layout({ rel, title: meta.title, description: meta.description, active: meta.nav, body, extraScripts: scripts }));
  built.push(rel);
}

// ---------------------------------------------------------------- docs from Markdown
function rewriteHref(href, srcFile, R) {
  if (!href || /^(https?:|mailto:|#)/.test(href)) return href;
  const [path, hash] = href.split("#");
  const abs = resolve(dirname(srcFile), decodeURIComponent(path));
  // A docs page by its source file, or by its slug (e.g. agent-skill.md for the skill's SKILL.md).
  const doc = bySrc.get(abs) ?? (/\.md$/.test(path) && !existsSync(abs) ? DOCS.find((d) => `${d.slug}.md` === posix.basename(path)) : undefined);
  if (doc) return `${R}docs/${doc.slug}/${hash ? `#${hash}` : ""}`;
  if (abs === resolve(REPO, "README.md")) return `${GH}${hash ? `#${hash}` : ""}`;
  const relPath = relative(REPO, abs).split("\\").join("/");
  if (relPath.startsWith("..")) return href;
  if (relPath.startsWith("docs/media/")) return `${R}${relPath.slice("docs/".length)}`;
  const isDir = existsSync(abs) && !/\.[a-z0-9]+$/i.test(relPath);
  return `${GH}/${isDir ? "tree" : "blob"}/main/${relPath}${hash ? `#${hash}` : ""}`;
}

function renderDoc(doc, R) {
  const srcFile = resolve(REPO, doc.src);
  let md = readFileSync(srcFile, "utf8");
  let lead = "";
  if (doc.slug === "agent-skill") {
    // SKILL.md: front matter → an intro, the install steps from the skill's README.
    const fm = /^---\n([\s\S]*?)\n---\n/.exec(md);
    md = md.slice(fm[0].length).replace(/^\s+/, "");
    const desc = /description:\s*(.+)/.exec(fm[1])[1];
    const compat = /compatibility:\s*(.+)/.exec(fm[1])?.[1] ?? "";
    const readme = readFileSync(resolve(REPO, "skills/flagsmith-experiment-check/README.md"), "utf8");
    const install = /## Install\n([\s\S]*)$/.exec(readme)?.[1] ?? "";
    lead = `> **What it does.** ${desc}\n>\n> **Needs.** ${compat}\n\n## Install the skill\n${install}\n## The skill (\`SKILL.md\`)\n\nThis is the file the agent reads, unchanged.\n\n`;
    md = md.replace(/^# .*\n/, (h) => h + "\n" + lead);
  }
  md = md.replace(/^\s+/, "");
  const title = doc.title ?? /^# (.+)$/m.exec(md)?.[1] ?? doc.slug;
  md = md.replace(/^# .+\n/, "");
  const toc = [];
  const used = new Map();
  const marked = new Marked({ gfm: true });
  marked.use({
    renderer: {
      heading({ tokens, depth }) {
        const inner = this.parser.parseInline(tokens);
        let id = slugify(stripTags(inner));
        const n = used.get(id) ?? 0; used.set(id, n + 1); if (n) id = `${id}-${n}`;
        if (depth === 2 || depth === 3) toc.push({ id, depth, text: stripTags(inner) });
        return `<h${depth} id="${id}"><a class="anchor" href="#${id}" aria-hidden="true">#</a>${inner}</h${depth}>\n`;
      },
      code({ text, lang }) {
        const label = (lang || "text").split(/\s/)[0];
        return `<div class="code-block"><div class="code-label">${esc(label)}<button class="copy" type="button">copy</button></div><pre><code>${esc(text)}</code></pre></div>\n`;
      },
      link({ href, title: t, tokens }) {
        const out = rewriteHref(href, srcFile, R);
        const ext = /^https?:/.test(out) && !out.startsWith("https://ivan825.github.io");
        return `<a href="${esc(out)}"${t ? ` title="${esc(t)}"` : ""}${ext ? ' rel="noopener"' : ""}>${this.parser.parseInline(tokens)}</a>`;
      },
      image({ href, title: t, text }) {
        return `<img src="${esc(rewriteHref(href, srcFile, R))}" alt="${esc(text)}"${t ? ` title="${esc(t)}"` : ""} loading="lazy">`;
      },
      blockquote({ tokens }) {
        return `<blockquote class="callout">${this.parser.parse(tokens)}</blockquote>\n`;
      },
    },
  });
  const html = marked.parse(md).replace(/<table>/g, '<div class="table-wrap"><table>').replace(/<\/table>/g, "</table></div>");
  return { title, html, toc };
}

function docsNav(R, current) {
  return `<nav aria-label="Docs" class="docs-nav">
  <a class="docs-home${current ? "" : " active"}" href="${R}docs/"${current ? "" : ' aria-current="page"'}>~/docs</a>
  ${GROUPS.map((g) => `<p class="docs-group">${g}</p>
  <ul>${DOCS.filter((d) => d.group === g).map((d) => `<li><a href="${R}docs/${d.slug}/"${d.slug === current ? ' aria-current="page" class="active"' : ""}>${esc(d.title ?? titleOf(d))}</a></li>`).join("")}</ul>`).join("\n  ")}
</nav>`;
}
function titleOf(d) {
  const md = readFileSync(resolve(REPO, d.src), "utf8");
  if (d.slug === "agent-skill") return "Agent Skill";
  if (d.slug === "changelog") return "Changelog";
  return /^# (.+)$/m.exec(md)?.[1] ?? d.slug;
}

DOCS.forEach((doc, i) => {
  const rel = `docs/${doc.slug}/index.html`;
  const R = rootFor(rel);
  const { title, html, toc } = renderDoc(doc, R);
  const shownTitle = doc.slug === "agent-skill" ? "Agent Skill: flagsmith-experiment-check" : doc.slug === "changelog" ? "Changelog" : title;
  const prev = DOCS[i - 1], next = DOCS[i + 1];
  const tocHtml = toc.length ? toc.map((t) => `<li class="d${t.depth}"><a href="#${t.id}">${esc(t.text)}</a></li>`).join("") : "";
  const body = `<div class="wrap docs-layout">
  <aside class="docs-side"><div class="sticky">${docsNav(R, doc.slug)}</div></aside>
  <article class="docs-main">
    <details class="docs-mobile"><summary>All docs</summary>${docsNav(R, doc.slug)}</details>
    <p class="crumbs"><a href="${R}docs/">docs</a> / ${esc(doc.group.toLowerCase())}</p>
    <h1 class="doc-title">${esc(shownTitle)}</h1>
    <p class="doc-summary">${esc(doc.summary)}</p>
    ${toc.length > 2 ? `<details class="toc-mobile"><summary>On this page</summary><ul>${tocHtml}</ul></details>` : ""}
    <div class="doc" id="doc-body">
${html}
    </div>
    <div class="doc-source"><span>${esc(doc.src)}</span><a href="${GH}/blob/main/${doc.src}">View or edit on GitHub →</a></div>
    <nav class="prevnext" aria-label="Previous and next">
      ${prev ? `<a href="${R}docs/${prev.slug}/"><span>← previous</span>${esc(prev.title ?? titleOf(prev))}</a>` : "<span></span>"}
      ${next ? `<a class="next" href="${R}docs/${next.slug}/"><span>next →</span>${esc(next.title ?? titleOf(next))}</a>` : ""}
    </nav>
  </article>
  ${toc.length ? `<aside class="docs-toc"><nav class="sticky" aria-label="On this page"><p>On this page</p><ul>${tocHtml}</ul></nav></aside>` : ""}
</div>`;
  write(rel, layout({ rel, title: shownTitle, description: doc.summary, active: "docs", body }));
  built.push(rel);
});

// Docs index
{
  const rel = "docs/index.html";
  const R = rootFor(rel);
  const paths = [
    ["I want to try it", ["Install the extension or run npx petri-check", "Start Flagsmith with experimentation", "Run the demo shop and an experiment"], "docs/quickstart/", "Quick start"],
    ["I run Flagsmith myself", ["Docker Compose with experimentation on", "Zero-click bootstrap", "Events to your own server"], "docs/self-hosting/", "Self-hosting"],
    ["I want it in CI or an agent", ["petri-check in a pull request", "The read-only MCP server", "The Agent Skill"], "docs/cli/", "CLI and CI"],
  ];
  const body = `<section class="page-hero">
  <div class="wrap">
    <p class="label"><b>~/docs</b></p>
    <h1 class="page-title">Documentation</h1>
    <p class="lead">Everything here is the repository's own Markdown, published as it is on GitHub: setup, the 20 diagnostics, the decision rule, Watch and health, the copilot, the CLI, GitOps, the MCP server and the Agent Skill.</p>
  </div>
</section>
<section class="section first">
  <div class="wrap">
    <div class="paths">
      ${paths.map(([t, steps, href, cta]) => `<div class="path"><h2>${t}</h2><ol>${steps.map((s, i) => `<li><span>${i + 1}</span>${s}</li>`).join("")}</ol><a class="text-link" href="${R}${href}">${cta} →</a></div>`).join("\n      ")}
    </div>
    <div class="docs-filter"><label for="docFilter" class="sr-only">Filter docs</label><input id="docFilter" type="search" placeholder="Filter docs: srm, mcp, self-hosted, PETRI012…" autocomplete="off"></div>
    ${GROUPS.map((g) => `<div class="doc-group"><p class="label">${g}</p><div class="doc-cards">${DOCS.filter((d) => d.group === g).map((d) => `<a class="doc-card" href="${R}docs/${d.slug}/" data-search="${esc((d.title ?? titleOf(d)) + " " + d.summary + " " + readFileSync(resolve(REPO, d.src), "utf8").slice(0, 4000)).toLowerCase()}"><h3>${esc(d.title ?? titleOf(d))}</h3><p>${esc(d.summary)}</p></a>`).join("")}</div></div>`).join("\n    ")}
    <p class="docs-empty" id="docsEmpty" hidden>No docs match. Try <a class="text-link" href="${R}docs/faq/">the FAQ</a>.</p>
  </div>
</section>`;
  write(rel, layout({ rel, title: "Docs", description: "Petri's documentation: setup, the 20 diagnostics, the decision rule, Watch and health, the copilot, the CLI and CI, GitOps, the MCP server and the Agent Skill.", active: "docs", body }));
  built.push(rel);
}

// ---------------------------------------------------------------- landing page: refresh shared regions
{
  const file = join(OUT, "index.html");
  let html = readFileSync(file, "utf8");
  const R = "./";
  const swap = (name, content) => {
    const re = new RegExp(`<!-- site:${name} -->[\\s\\S]*?<!-- /site:${name} -->`);
    if (!re.test(html)) throw new Error(`docs/index.html is missing <!-- site:${name} --> markers`);
    html = html.replace(re, content);
  };
  swap("nav", header(R, "home"));
  swap("footer", footer(R));
  swap("playground", `<!-- site:playground -->\n${fill(partial("playground"), R)}<!-- /site:playground -->`);
  html = html.replace(/site\.css\?v=\d+/, `site.css?v=${CSS_V}`).replace(/site\.js\?v=\d+/, `site.js?v=${JS_V}`);
  if (!/<html lang="en" data-root=/.test(html)) html = html.replace('<html lang="en">', '<html lang="en" data-root="./">');
  writeFileSync(file, html);
  built.push("index.html");
}

console.log(`Built ${built.length} pages:\n  ${built.join("\n  ")}`);
