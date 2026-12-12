// The real-browser smoke for a deployment's person-readable site. The checks
// follow the deployment's own feature flags (served at
// <base>/site-config.json), so any glossarist-server deployment can verify
// itself: home renders, mobile fits, and each enabled showcase surface —
// ask, sparql, entities, agents, conformance — works against the live API.
//
//   node scripts/smoke.mjs https://vocab.oimlsmart.org/vocab
//
// Playwright: set PLAYWRIGHT_MODULE, or install playwright locally.
import { existsSync, readFileSync } from "node:fs";

async function loadChromium() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    new URL("../../node_modules/playwright/index.mjs", import.meta.url).href,
    "playwright",
  ].filter(Boolean);
  for (const c of candidates) {
    try { return (await import(c)).chromium; } catch { /* next candidate */ }
  }
  throw new Error("playwright not found: set PLAYWRIGHT_MODULE or npm i playwright");
}

const base = (process.argv[2] ?? "").replace(/\/$/, "");
if (!base) { console.error("usage: node scripts/smoke.mjs <https://host/<mount>>"); process.exit(2); }

const features = await fetch(`${base}/site-config.json`, { headers: { accept: "application/json" } })
  .then((r) => (r.ok ? r.json() : {}))
  .then((d) => d.features ?? {})
  .catch(() => ({}));

const chromium = await loadChromium();
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1360, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(`console: ${m.text().slice(0, 160)}`); });
// Cloudflare Speed Brain prefetches the page's own links (resourceType
// "other"); a prefetch of an API link without a query returns 400 and is not
// the page failing. Prefetches are exempt from the count.
page.on("response", (r) => { if (r.request().resourceType() !== "other" && r.status() >= 400) errors.push(`${r.status()} ${r.url()} (on ${page.url()})`); });

let pass = 0, fail = 0;
async function check(name, fn) {
  try { await fn(); pass += 1; console.log(`PASS ${name}`); }
  catch (e) { fail += 1; console.log(`FAIL ${name} — ${String(e.message).split("\n")[0].slice(0, 200)}`); }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
async function goto(path) {
  await page.goto(`${base}${path}`, { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForTimeout(800);
}

const showcaseOn = ["ask", "sparql", "entities", "agents", "conformance"].some((f) => features[f]);
await check("home renders", async () => {
  await goto("/");
  await page.waitForSelector("#app main, main", { timeout: 15000 });
  const text = await page.locator("main").first().innerText();
  expect(text.trim().length > 0, "the home page rendered no content");
  if (showcaseOn) {
    await page.getByTestId("home-capabilities").waitFor({ timeout: 15000 });
    const cards = await page.locator("[data-testid^='home-card-']").count();
    expect(cards >= 1, `expected >=1 capability cards, got ${cards}`);
  }
});

if (features.ask) {
  await check("ask: retrieval returns cited entries", async () => {
    await goto("/ask");
    await page.getByTestId("ask-input").fill("What is a measurement unit?");
    await page.getByTestId("ask-find").click();
    await page.locator("a[href*='/concept/']").first().waitFor({ timeout: 30000 });
    expect((await page.locator("a[href*='/concept/']").count()) >= 1, "no citation cards rendered");
  });

  await check("ask: an off-register question is refused, not answered", async () => {
    await goto("/ask");
    await page.getByTestId("ask-input").fill("What is the capital of Australia?");
    await page.getByTestId("ask-find").click();
    await page.getByTestId("ask-answer").click();
    await page.getByTestId("ask-answer-panel").waitFor({ timeout: 60000 });
    const text = await page.getByTestId("ask-answer-panel").innerText();
    expect(/no entry/i.test(text), `expected a grounded refusal, got: ${text.slice(0, 160)}`);
  });
}

if (features.sparql) {
  await check("sparql: the editions query returns rows", async () => {
    await goto("/sparql");
    await page.getByTestId("sparql-run").click();
    await page.locator("table tbody tr").first().waitFor({ timeout: 30000 });
    expect((await page.locator("table tbody tr").count()) >= 1, "no result rows");
  });
}

if (features.entities) {
  await check("entities: the register's recognized entities are listed", async () => {
    const register = typeof features.entities === "string" ? features.entities : null;
    await goto(register ? `/entities?register=${register}` : "/entities");
    await page.getByTestId("entity-card").first().waitFor({ timeout: 30000 });
    expect((await page.getByTestId("entity-card").count()) >= 1, "no entity cards");
  });
}

if (features.agents) {
  await check("agents: MCP tool list is fetched live", async () => {
    await goto("/agents");
    await page.getByTestId("agents-tools").waitFor({ timeout: 30000 });
    expect((await page.locator("[data-testid='agents-tools'] > div").count()) >= 1, "no MCP tools rendered");
  });
}

if (features.conformance) {
  await check("conformance: every class is rendered", async () => {
    await goto("/conformance");
    await page.getByTestId("conformance-list").waitFor({ timeout: 30000 });
    expect((await page.locator("[data-testid='conformance-list'] > div").count()) >= 1, "no conformance classes");
  });
}

await check("mobile: the checked pages fit a 390px viewport", async () => {
  const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
  for (const path of ["/", ...(features.ask ? ["/ask"] : []), ...(features.sparql ? ["/sparql"] : []), ...(features.conformance ? ["/conformance"] : []), ...(features.agents ? ["/agents"] : [])]) {
    await mobile.goto(`${base}${path}`, { waitUntil: "domcontentloaded", timeout: 45000 });
    await mobile.waitForTimeout(900);
    const overflow = await mobile.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow <= 1, `${path} overflows horizontally by ${overflow}px`);
  }
  await mobile.close();
});

await browser.close();
console.log(`smoke: ${pass} pass, ${fail} fail${errors.length ? `, page errors: ${errors.slice(0, 3).join(" | ")}` : ", no page errors"}`);
process.exit(fail ? 1 : 0);
