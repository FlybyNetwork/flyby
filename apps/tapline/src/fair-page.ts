import "@fontsource-variable/bricolage-grotesque/wdth.css";
import "@fontsource-variable/martian-mono";
import "./site.css";
import "./reading.css";
import { GATEWAY, hubLink, loadStatus, startChrome, stellarLink } from "./chrome.ts";
import { PAIRS } from "./market.ts";

startChrome();

const $ = (id: string) => document.getElementById(id)!;
const short = (address: string) => `${address.slice(0, 8)}…${address.slice(-4)}`;

const MARKETS = Promise.all([PAIRS.btc, PAIRS.xlm].map(({ file }) => fetch(`/${file}`).then((r) => r.json() as Promise<{ app: string }>).catch(() => undefined)));

/** Fills the column of each board. The numbers come from Stellar, and only where to look from the session. */
async function totals() {
  const [{ engineAddress, openFlyby }, { look, rowsOf }] = await Promise.all([import("@flyby/sdk"), import("./totals.ts")]);
  // In the background, or this page would keep the session busy and measure that.
  const flyby = openFlyby(GATEWAY, { background: true });
  flyby.catch(() => {});
  const rows = [...document.querySelectorAll("#totals tbody tr")];
  await Promise.all((await MARKETS).map(async (market, i) => {
    const { home, totals, note } = await look(flyby, market && engineAddress(market.app));
    const cells = rows.map((row) => row.querySelectorAll("td")[i]!);
    const shown = totals ? rowsOf(totals) : [];
    cells.forEach((cell, n) => (cell.textContent = shown[n] ?? "–"));
    if (home) cells.at(-1)!.replaceChildren(stellarLink((await flyby).status, home));
    const said = $(i ? "t-xlm" : "t-btc");
    said.textContent = note ? `${i ? "XLM" : "Bitcoin"}: ${note}` : "";
    said.hidden = !note;
  }));
}
totals().catch(() => {
  for (const cell of document.querySelectorAll("#totals tbody td")) cell.textContent = "–";
  $("t-btc").textContent = "The totals could not be read. Load the page again to retry.";
  $("t-xlm").hidden = true;
});

async function session() {
  const status = await loadStatus();
  const from = performance.now();
  const [btc, xlm] = await MARKETS;
  const test = status.network.passphrase.startsWith("Test");
  $("s-network").textContent = test ? "Stellar testnet" : "A private Stellar network";
  $("s-hub").replaceChildren(hubLink(status));
  $("s-app").textContent = btc ? short(btc.app) : "not known";
  $("s-app-xlm").textContent = xlm ? short(xlm.app) : "not known";
  $("s-feed").textContent = [PAIRS.btc, PAIRS.xlm].map((pair) => `${pair.name} ${short(status.feeds.find(({ name }) => name === pair.feed)!.engine)}`).join(", ");
  $("s-target").textContent = status.onDemand ? `one every 10 ms while someone plays, and one as soon as a call comes` : `one every ${status.blockMs} ms`;
  $("s-state").textContent = "Read from the running session when you opened this page.";
  $("session").hidden = false;
  setTimeout(async () => {
    const now = await loadStatus().catch(() => undefined);
    if (!now) return void ($("s-speed").textContent = "not known, as the session stopped answering");
    const { block } = now;
    const each = (performance.now() - from) / (block - status.block);
    $("s-speed").textContent = Number.isFinite(each) ? `one every ${Math.round(each)} ms, measured over 4 s` : "no new block in 4 s";
  }, 4000);
}
session().catch(() => {
  $("s-state").textContent = "No session is running where this page looks for one, so there are no addresses to show.";
});
