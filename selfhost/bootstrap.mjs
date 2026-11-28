#!/usr/bin/env node
// Turns a fresh self-hosted Flagsmith into one Petri can use, with no clicks:
// an admin account, an organisation, the "Petri Coffee" project with Development
// and Production, an organisation API key, and event storage for experiments.
// It writes the Flagsmith CLI's files, which Petri reads on start:
//   flagsmith.json   project, organisation, environment and API URL
//   flagsmith.env    FLAGSMITH_API_KEY_<host> (the CLI's variable) and the SDK key
//   .petri/admin.json  the dashboard login (random password), mode 600
// Re-running it is safe: if flagsmith.env already holds a working key it stops.
//
//   docker compose -f selfhost/docker-compose.yml up -d
//   node selfhost/bootstrap.mjs [--url http://localhost:8000] [--dir demo-app]
import { parseArgs } from "node:util";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const { values: a } = parseArgs({ options: {
  url: { type: "string", default: process.env.FLAGSMITH_URL ?? "http://localhost:8000" },
  dir: { type: "string", default: "." },
  email: { type: "string", default: "admin@petri.local" },
  project: { type: "string", default: "Petri Coffee" },
  wait: { type: "string", default: "240" },
} });
const base = a.url.replace(/\/+$/, "").replace(/\/api\/v1$/, "");
const API = `${base}/api/v1`;
const dir = resolve(a.dir);
const host = new URL(base).host;
const keyVar = `FLAGSMITH_API_KEY_${host.replace(/-/g, "--").replace(/[.:]/g, "_")}`;
const log = (m) => console.log(`▶ ${m}`);

async function call(method, path, body, auth) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(auth ? { Authorization: auth } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}

// 1. Wait for the API.
log(`Waiting for Flagsmith at ${base}…`);
const deadline = Date.now() + Number(a.wait) * 1000;
for (;;) {
  try { if ((await fetch(`${base}/health`)).ok) break; } catch {}
  if (Date.now() > deadline) { console.error(`Flagsmith didn't answer at ${base}/health. Is the Compose stack up?`); process.exit(1); }
  await new Promise((r) => setTimeout(r, 2000));
}

// 2. Already bootstrapped?
const envFile = join(dir, "flagsmith.env");
if (existsSync(envFile)) {
  const existing = /^FLAGSMITH_API_KEY_[\w]+=(.+)$/m.exec(readFileSync(envFile, "utf8"))?.[1];
  if (existing) {
    try { await call("GET", "/organisations/", null, `Api-Key ${existing}`); log("Already set up (flagsmith.env has a working key). Nothing to do."); process.exit(0); } catch {}
  }
}

// 3. Admin account (the first sign-up on a fresh instance).
const password = randomBytes(18).toString("base64url");
log(`Creating the admin account ${a.email}`);
const signup = await call("POST", "/auth/users/", { email: a.email, password, re_password: password, first_name: "Petri", last_name: "Admin", sign_up_type: "NO_INVITE" });
const token = `Token ${signup.key}`;

// 4. Organisation, project, environments.
log("Creating the organisation and project");
const org = await call("POST", "/organisations/", { name: "Petri" }, token);
const project = await call("POST", "/projects/", { name: a.project, organisation: org.id }, token);
const envs = [];
for (const name of ["Development", "Production"]) envs.push(await call("POST", "/environments/", { name, project: project.id }, token));

// 5. Organisation API key for Petri and the Flagsmith CLI.
log("Creating an organisation API key");
const apiKey = await call("POST", `/organisations/${org.id}/master-api-keys/`, { name: "petri", is_admin: true }, token);

// 6. Event storage, so experiments get results.
log("Turning on event storage for experiments");
for (const e of envs) {
  await call("POST", `/environments/${e.api_key}/warehouse-connections/`, { warehouse_type: "postgres", name: "Flagsmith database", config: { source: "flagsmith_database" } }, `Api-Key ${apiKey.key}`)
    .catch((err) => console.warn(`  (event storage for ${e.name}: ${err.message})`));
}

// 7. Files Petri and the Flagsmith CLI read.
const dev = envs[0];
mkdirSync(join(dir, ".petri"), { recursive: true });
writeFileSync(join(dir, "flagsmith.json"), JSON.stringify({
  $schema: "https://raw.githubusercontent.com/Flagsmith/flagsmith-cli/v2.0.0/schema/flagsmith.json",
  project: project.id, organisation: org.id, environment: dev.api_key, apiUrl: base,
}, null, 2) + "\n");
writeFileSync(envFile, `# Written by selfhost/bootstrap.mjs. Secret: keep it out of git.\n${keyVar}=${apiKey.key}\nFLAGSMITH_API_URL=${API}/\nFLAGSMITH_ENVIRONMENT_KEY=${dev.api_key}\n`, { mode: 0o600 });
writeFileSync(join(dir, ".petri", "admin.json"), JSON.stringify({ url: base, email: a.email, password }, null, 2) + "\n", { mode: 0o600 });

console.log(`
✔ Flagsmith is ready for Petri.
  Dashboard  ${base}  (login in ${join(a.dir, ".petri/admin.json")})
  Project    ${a.project} · Development ${dev.api_key} · Production ${envs[1].api_key}
  Petri      connects on its own from flagsmith.json + flagsmith.env (reload the window if it's open)
  Demo shop  cd demo-app && npm ci && node --env-file=flagsmith.env server.mjs
`);
