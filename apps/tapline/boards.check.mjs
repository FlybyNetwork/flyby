// Tries the built board in Chrome: practice points through Back and Forward, and what a refused board says while a price is late.
// Prices and odds are those of a running session. What Stellar answers, the late price and the missing squares are made up here.
// Usage: node apps/tapline/boards.check.mjs [https://session.flyby.network] [https://tapline.trade]
// The README says how to build a page for it and what it needs.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { extname, join, normalize } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { nativeToScVal } from "@stellar/stellar-sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { Tapline } from "./src/tapline.ts";

const { chromium } = createRequire(process.env.PLAYWRIGHT ?? import.meta.url)("playwright-core");
const [session = "https://session.flyby.network", site = "https://tapline.trade"] = process.argv.slice(2);
const { DIST } = process.env;
assert(DIST, "DIST is not set");
const PORT = 5468;
const HERE = `http://localhost:${PORT}`;
const hex = (bytes) => `0x${Buffer.from(bytes).toString("hex")}`;
const [BOARD, QUOTE] = [Tapline.v0_1.board, FlybyFeed.v0_1.quote].map(({ entrypoint }) => hex(entrypoint));

/** What is made up at the moment. */
const world = { isShut: false, isLate: false, isAlone: false };
const served = { shut: 0, late: 0, answers: 0 };
/** What the newest stream was asked for. */
let streamed = "";
/** Each feed's quote from when prices began to be late. */
const quotes = new Map();

/** A board without columns. */
const NONE = "0x00";
function changed({ method, params }, answer) {
  const { output } = answer.result ?? {};
  if (method !== "simulateInvocation" || !output?.returnData) return answer;
  if (params.entrypoint === BOARD && world.isShut) [output.returnData, served.shut] = [NONE, served.shut + 1];
  if (params.entrypoint === QUOTE) {
    if (world.isLate) [output.returnData, served.late] = [quotes.get(params.address) ?? output.returnData, served.late + 1];
    else quotes.set(params.address, output.returnData);
  }
  return answer;
}
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".woff2": "font/woff2" };
const server = createServer(async (req, res) => {
  try {
    const { pathname, search } = new URL(req.url, HERE);
    if (pathname.startsWith("/live/")) {
      if (search.includes("contract=")) streamed = search;
      const body = req.method === "POST" ? Buffer.concat(await Array.fromAsync(req)) : undefined;
      const gone = new AbortController();
      res.on("close", () => gone.abort());
      const answer = await fetch(session + pathname.slice(5) + search, { method: req.method, body, signal: gone.signal, headers: body && { "content-type": "application/json" } });
      res.writeHead(answer.status, { "content-type": answer.headers.get("content-type") ?? "text/plain" });
      if (pathname === "/live/rpc") {
        const [asked, said] = [JSON.parse(body), await answer.json()];
        return void res.end(JSON.stringify(Array.isArray(asked) ? said.map((one) => changed(asked.find(({ id }) => id === one.id) ?? {}, one)) : changed(asked, said)));
      }
      return void Readable.fromWeb(answer.body).on("error", () => res.destroy()).pipe(res);
    }
    if (world.isAlone && pathname === "/market-xlm.json") return void res.writeHead(404).end();
    if (/^\/market(-xlm)?\.json$/.test(pathname)) {
      res.writeHead(200, { "content-type": "application/json" });
      return void res.end(await (await fetch(site + pathname)).text());
    }
    const file = join(DIST, normalize(pathname.endsWith("/") ? `${pathname}index.html` : pathname));
    const data = await readFile(file);
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream" });
    res.end(data);
  } catch {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  }
}).listen(PORT, "localhost");
await new Promise((done) => server.once("listening", done));

// Chrome is told by default not to keep pages for Back.
const browser = await chromium.launch({ channel: "chrome", args: ["--mute-audio"], ignoreDefaultArgs: ["--disable-back-forward-cache"] });
const faults = [];
const check = (what, is, seen) => {
  console.log(is ? "ok" : "FAULT", what, JSON.stringify(seen));
  if (!is) faults.push(what);
};
/** A page that notes how it was shown and all that it said of a closed board. */
async function board() {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
  page.on("pageerror", (e) => console.log("page error", String(e).slice(0, 200)));
  await page.addInitScript(() => {
    globalThis.shown = [];
    globalThis.said = [];
    addEventListener("pageshow", ({ persisted }) => globalThis.shown.push(persisted));
    addEventListener("DOMContentLoaded", () => {
      const note = () => globalThis.said.push([Math.round(performance.now()), document.getElementById("closed").textContent, !document.getElementById("meanwhile").hidden]);
      new MutationObserver(note).observe(document.getElementById("state"), { childList: true, characterData: true, subtree: true, attributes: true });
    });
  });
  return page;
}
const points = (page) => page.evaluate(() => ({ at: location.search || "btc", shown: globalThis.shown, brief: document.getElementById("brief").textContent.trim(), points: Number.parseFloat(document.getElementById("brief").textContent), open: Number(/(\d+) open/.exec(document.getElementById("brief").textContent)?.[1] ?? 0), kept: Number(Number(sessionStorage.getItem("tapline-practice")).toFixed(2)) }));
/** Taps a square on sale by the keys, `right` columns from where the choice stands. */
async function tap(page, right) {
  const { open } = await points(page);
  await page.locator("#chart").focus();
  for (let tries = 0; tries < 20; tries++) {
    await page.keyboard.press(tries % 4 === 3 ? "ArrowUp" : "ArrowRight");
    if (tries < right) continue;
    await page.keyboard.press("Enter");
    await sleep(300);
    const now = await points(page);
    if (now.open > open) return now;
  }
  throw new Error("No square took a tap");
}
/** Until its open squares have ended. */
async function ended(page) {
  for (let i = 0; i < 70; i++, await sleep(1000)) {
    const now = await points(page);
    if (!now.open) return now;
  }
  throw new Error("A square stays open");
}
const go = async (page, to) => {
  await page.evaluate((to) => void setTimeout(() => (to === "xlm" ? document.querySelector("#pairs a[href='/?xlm']").click() : history.go(to))), to);
  await sleep(4000);
};

async function boards() {
  const page = await board();
  await page.goto(`${HERE}/`);
  await sleep(6000);
  const left = await tap(page, 5);
  check("a tap on Bitcoin's board costs 5, and what it cost is kept with the points", left.points === 95 && left.kept === 100, left);
  await go(page, "xlm");
  const came = await points(page);
  check("XLM's board goes on with all of them", came.points === 100 && !came.open, came);
  await tap(page, 1);
  await tap(page, 2);
  const played = await ended(page);
  check("its two squares ended and changed them", played.points !== 100 && played.kept === played.points, played);
  await go(page, -1);
  const back = await points(page);
  check("Back brings the page that stood still", back.at === "btc" && back.shown.at(-1) === true, back);
  check("and it has XLM's points, without its old square", back.points === played.points && !back.open && back.kept === played.points, back);
  await tap(page, 1);
  const more = await ended(page);
  check("a square there goes on from those", more.points !== back.points && more.kept === more.points && more.points >= back.points - 5, more);
  await go(page, 1);
  const forward = await points(page);
  check("Forward brings XLM's page as it stood", forward.at === "?xlm" && forward.shown.at(-1) === true, forward);
  check("and it has Bitcoin's points", forward.points === more.points && forward.kept === more.points, forward);
  await page.close();
}

async function refusal() {
  const page = await board();
  const { hub } = await (await fetch(`${session}/status`)).json();
  /** What Stellar said to each report so far. */
  const log = [true];
  // Only the hub's answers to reports are made up. All else is asked of Stellar.
  await page.route(({ hostname }) => /stellar/.test(hostname) && !/tapline|flyby/.test(hostname), async (route) => {
    const asked = route.request().postDataJSON();
    if (asked?.method !== "getEvents") return route.continue();
    served.answers++;
    const latestLedger = 1_000_000;
    const cursorAt = (n) => `${(BigInt(latestLedger) << 32n) + BigInt(n)}-0`;
    const { cursor } = asked.params.pagination ?? {};
    const from = cursor ? Number(BigInt(cursor.split("-")[0]) & 0xffffffffn) : 0;
    const events = log.slice(from).map((ok, i) => ({
      type: "contract", ledger: latestLedger, ledgerClosedAt: new Date().toISOString(), contractId: hub, id: cursorAt(from + i + 1), txHash: "ab".repeat(32), transactionIndex: 1, operationIndex: 0, inSuccessfulContractCall: true,
      topic: [nativeToScVal("action_ran", { type: "symbol" }).toXDR("base64")],
      value: nativeToScVal({ number: from + i + 1, ok }, { type: { number: ["symbol", "u64"], ok: ["symbol", null] } }).toXDR("base64"),
    }));
    await route.fulfill({ json: { jsonrpc: "2.0", id: asked.id, result: { events, cursor: cursorAt(log.length), latestLedger, oldestLedger: 1, latestLedgerCloseTime: "0", oldestLedgerCloseTime: "0" } }, headers: { "access-control-allow-origin": "*" } });
  });
  const said = () => page.evaluate(() => [...globalThis.said, [Math.round(performance.now()), document.getElementById("closed").textContent, !document.getElementById("meanwhile").hidden]]);
  /** All that it says in the next so many seconds, one after the other. */
  const during = async (seconds) => {
    await page.evaluate(() => void (globalThis.said.length = 0));
    await sleep(seconds * 1000);
    return [...new Set((await said()).map(([, text, invites]) => `${text}${invites ? " [practice]" : ""}`))];
  };
  /** A late price for four seconds, while the stream of them goes on. */
  const late = async () => {
    const before = served.late;
    world.isLate = true;
    const texts = await during(4);
    world.isLate = false;
    return { texts, quotes: served.late - before };
  };
  world.isShut = true;
  await page.goto(`${HERE}/`);
  await sleep(9000);
  const plain = await late();
  check("(control) a board with no squares says that the price is late", plain.texts.some((text) => text.startsWith("Short break")), plain);
  log.push(false);
  await sleep(14_000);
  const [refused] = await during(1);
  check("after a refusal it says so, and invites to practise", refused?.startsWith("Stellar refused") && refused.endsWith("[practice]"), refused);
  const calm = await during(12);
  check("it keeps saying that and nothing else", calm.length === 1 && calm[0] === refused, calm);
  const kept = await late();
  check("also while the price is late", kept.quotes > 3 && kept.texts.length === 1 && kept.texts[0] === refused, kept);
  const after = await during(3);
  check("and after it", after.length === 1 && after[0] === refused, after);
  await page.screenshot({ path: join(DIST, "refused.png") });
  world.isShut = false;
  log.push(true);
  await sleep(2000);
  const open = await during(3);
  check("it goes once squares are there", open.length === 1 && open[0] === "", open);
  await page.close();
}

/** Bitcoin's board while XLM's is not open yet, for one who had chosen a limit that isn't offered any more. */
async function later() {
  world.isAlone = true;
  const page = await board();
  await page.addInitScript(() => localStorage.setItem("tapline-drop", "20"));
  await page.goto(`${HERE}/`);
  await sleep(6000);
  const seen = () => page.evaluate(() => ({ link: document.querySelector("#pairs").checkVisibility(), falls: document.getElementById("falls").textContent, pick: document.getElementById("drop").value, loads: globalThis.shown.length }));
  const alone = await seen();
  check("without XLM's board nothing leads there", !alone.link, alone);
  check("a limit that isn't offered any more is named", alone.falls.startsWith("The 20% limit is gone") && alone.pick === "", alone);
  world.isAlone = false;
  await sleep(16_000);
  const both = await seen();
  check("once it opens, the page that is up leads there", both.link && both.loads === 1, both);
  const { app } = await (await fetch(`${site}/market-xlm.json`)).json();
  check("and hears of what they win there", streamed.includes(app), streamed);
  await go(page, "xlm");
  const there = await points(page);
  check("and its board is played on", there.at === "?xlm" && (await tap(page, 1)).open === 1, there);
  await page.close();
}

try {
  await later();
  await boards();
  await refusal();
  console.log(JSON.stringify(served));
} finally {
  await browser.close();
  server.closeAllConnections();
  server.close();
}
if (faults.length) throw new Error(`${faults.length} faults`);
