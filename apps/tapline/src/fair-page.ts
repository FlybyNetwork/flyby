import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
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

/** The bet in the address, which a result on the board leads here with. */
async function bet() {
  const asked = new URLSearchParams(location.search);
  const [column, row] = [Number(asked.get("column")), Number(asked.get("row"))];
  if (!Number.isSafeInteger(column) || !Number.isSafeInteger(row) || !column) return;
  $("c-how").hidden = true;
  $("c-bet").hidden = false;
  const says = $("c-says");
  try {
    const isXlm = asked.get("board") === "xlm";
    const pair = isXlm ? PAIRS.xlm : PAIRS.btc;
    const [{ engineAddress, openFlyby }, { homeOf }, { check }, { Tapline }] = await Promise.all([import("@flyby/sdk"), import("./totals.ts"), import("./proof.ts"), import("./tapline.ts")]);
    const flyby = await openFlyby(GATEWAY, { background: true });
    const market = (await MARKETS)[isXlm ? 1 : 0];
    if (!market) return void (says.textContent = "This page does not know where that board is.");
    const app = engineAddress(market.app);
    const [home, { value: { row: height, feed } }] = await Promise.all([homeOf(flyby, app), Tapline.v0_1.config.view({ client: flyby.client, address: app, args: undefined })]);
    if (!home) return void (says.textContent = "That market has no contract on Stellar, so there is nothing to compare with.");
    const { bars, end, commits, isWhole, isSoon } = await check(flyby, { feed, home, height }, { column, row });
    const price = (units: bigint) => `$${(Number(units) / 1e8).toLocaleString("en-US", { minimumFractionDigits: pair.digits, maximumFractionDigits: pair.digits })}`;
    $("c-bars").replaceChildren(...bars.map(({ second, low, high }) => {
      const line = document.createElement("tr");
      const cells = high ? [price(low), price(high)] : ["no price", "–"];
      line.append(...[new Date(second * 1000).toLocaleTimeString("en-GB"), ...cells].map((textContent) => Object.assign(document.createElement("td"), { className: "n", textContent })));
      return line;
    }));
    const square = `${price(BigInt(row) * height)} to ${price(BigInt(row + 1) * height)}`;
    const result = { won: "touched", lost: "missed", back: "returned" };
    const told = asked.get("end");
    const isAgreed = told === end;
    const facts = [`By these prices, ${square} was ${result[end]}${told && told in result ? (isAgreed ? ", as the board said" : `, but the board said ${result[told as typeof end]}`) : ""}.`];
    if (!commits.every(({ isSame }) => isSame)) facts.push("They are not the prices that went to Stellar: the hashes differ.");
    else if (isWhole) facts.push("Their hash is on Stellar, and it is the same.");
    else facts.push(isSoon ? "Not all of them are on Stellar yet. Load the page again in a minute or two." : "Stellar has no hash of all five seconds that this page could find.");
    says.textContent = facts.join(" ");
    const isTest = flyby.status.network.passphrase.startsWith("Test");
    $("c-commits").replaceChildren(...commits.map(({ tx, hash, from, until, isSame }) => {
      const item = document.createElement("li");
      const short = `${tx.slice(0, 8)}…${tx.slice(-4)}`;
      const link = isTest ? Object.assign(document.createElement("a"), { href: `https://testnet.steexp.com/tx/${tx}`, target: "_blank", rel: "noreferrer", textContent: short }) : short;
      item.append("Transaction ", link, ` has the hash of ${until - from} seconds of prices, ${hash.slice(0, 8)}…${hash.slice(-4)}. The session's prices give ${isSame ? "the same" : "another"} one.`);
      return item;
    }));
  } catch (e) {
    console.warn(e);
    says.textContent = "The session or Stellar did not answer. Load the page again to retry.";
  }
}
void bet();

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
