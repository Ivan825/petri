// Petri Coffee — a one-page shop whose buy button is a Flagsmith experiment.
//   FLAGSMITH_ENVIRONMENT_KEY=... node server.mjs   → http://localhost:3000
import http from "node:http";
import { randomUUID } from "node:crypto";
import { Flagsmith } from "@flagsmith/nodejs";

const API = process.env.FLAGSMITH_API_URL ?? "http://localhost:8000/api/v1/";
const flagsmith = new Flagsmith({
  environmentKey: process.env.FLAGSMITH_ENVIRONMENT_KEY,
  apiUrl: API,
  enableEvents: true,
  // Self-hosted: send events to our own Flagsmith, not Flagsmith Cloud.
  eventProcessorConfig: { eventsApiUrl: API.replace(/v1\/?$/, ""), flushInterval: 2000 },
});

const PRICE = 499;

async function buyButtonLabel(shopperId) {
  const flag = await flagsmith.getExperimentFlag("checkout_cta", shopperId);
  return flag.enabled && flag.value ? String(flag.value) : "Buy now →";
}

const page = (label, shopperId) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Petri Coffee</title>
<style>
  body{margin:0;font-family:ui-sans-serif,system-ui,-apple-system,sans-serif;background:#f6f1ea;color:#2b211a;display:grid;place-items:center;min-height:100vh}
  main{background:#fff;border-radius:18px;box-shadow:0 10px 40px #2b211a1a;max-width:420px;padding:28px}
  .art{height:180px;border-radius:12px;background:radial-gradient(circle at 30% 30%,#c08a5a,#6b3e1f 60%,#3a200f);margin-bottom:18px}
  h1{margin:0 0 4px;font-size:24px} p{color:#6b5a4c;margin:0 0 16px;line-height:1.5}
  .price{font-size:22px;font-weight:700;margin-bottom:14px}
  label{display:flex;gap:8px;align-items:center;margin-bottom:14px;color:#6b5a4c}
  select{font:inherit;padding:4px 8px;border-radius:8px}
  button{width:100%;font:inherit;font-weight:600;font-size:17px;padding:14px;border:0;border-radius:12px;background:#2b211a;color:#fff;cursor:pointer}
  small{display:block;margin-top:12px;color:#a8988a;font-size:12px}
</style></head><body><main>
  <div class="art" role="img" aria-label="Roasted coffee beans"></div>
  <h1>Kerala Monsoon Malabar</h1>
  <p>Single-origin, monsoon-aged beans. Low acidity, notes of cocoa and spice. 250 g, roasted this week.</p>
  <div class="price">₹${PRICE}</div>
  <form method="post" action="/checkout">
    <label>Quantity <select name="qty"><option>1</option><option>2</option><option>3</option></select></label>
    <button type="submit" data-testid="cta">${label}</button>
  </form>
  <small>shopper ${shopperId.slice(0, 8)}</small>
</main></body></html>`;

function shopper(req, res) {
  const id = /(?:^|; )sid=([\w-]+)/.exec(req.headers.cookie ?? "")?.[1] ?? randomUUID();
  res.setHeader("Set-Cookie", `sid=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000`);
  return id;
}

const server = http.createServer(async (req, res) => {
  try {
    const id = shopper(req, res);
    if (req.method === "GET" && req.url === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(page(await buyButtonLabel(id), id));
    } else if (req.method === "POST" && req.url === "/checkout") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const qty = Math.min(3, Math.max(1, Number(new URLSearchParams(body).get("qty")) || 1));
      flagsmith.trackEvent("checkout_completed", { identifier: id });
      flagsmith.trackEvent("order_value", { identifier: id, value: qty * PRICE });
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(`<!doctype html><meta charset="utf-8"><body style="font-family:system-ui;display:grid;place-items:center;min-height:100vh;background:#f6f1ea"><h1>Thanks! ☕ ${qty} × Malabar on its way.</h1></body>`);
    } else if (req.url === "/health") {
      res.writeHead(200).end("ok");
    } else {
      res.writeHead(404).end();
    }
  } catch (err) {
    console.error(err);
    res.writeHead(500).end("error");
  }
});

const port = Number(process.env.PORT ?? 3000);
server.listen(port, () => console.log(`Petri Coffee on http://localhost:${port}`));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, async () => { await flagsmith.close(); process.exit(0); });
