import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "./site.css";
import "./reading.css";
import { GATEWAY, hubLink, loadStatus, startChrome, stellarLink } from "./chrome.ts";
import { askedIn, PAIRS } from "./market.ts";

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
    // One board that can't be read says nothing about the other.
    const { home, totals, note } = await (async () => look(flyby, market && engineAddress(market.app)))().catch((e) => {
      console.warn(e);
      return { home: undefined, totals: undefined, note: "the totals couldn't be read. Load the page again to retry." };
    });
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
  $("t-btc").textContent = "The totals couldn't be read. Load the page again to retry.";
  $("t-xlm").hidden = true;
});

/** The bet in the address, which a result on the board leads here with. */
async function bet() {
  const asked = askedIn(location.search);
  if (!asked) return;
  const { column, row, end: told } = asked;
  $("c-how").hidden = true;
  $("c-bet").hidden = false;
  const says = $("c-says");
  /** Says why there is no verdict. */
  const none = (why: string) => {
    $("c-bars").closest<HTMLElement>(".table")!.hidden = true;
    says.textContent = why;
  };
  try {
    const isXlm = new URLSearchParams(location.search).get("board") === "xlm";
    const pair = isXlm ? PAIRS.xlm : PAIRS.btc;
    const [{ engineAddress, openFlyby }, { homeOf }, { check }, { Tapline }] = await Promise.all([import("@flyby/sdk"), import("./totals.ts"), import("./proof.ts"), import("./tapline.ts")]);
    const flyby = await openFlyby(GATEWAY, { background: true });
    const market = (await MARKETS)[isXlm ? 1 : 0];
    if (!market) return none("This page doesn't know where that board is.");
    if (asked.market !== market.app) return none("That bet was made in an earlier market than the one that is open now. Its prices went with it, so there is nothing to compare.");
    const app = engineAddress(market.app);
    const [home, { value: { row: height, feed } }] = await Promise.all([homeOf(flyby, app), Tapline.v0_1.config.view({ client: flyby.client, address: app, args: undefined })]);
    if (!home) return none("That market has no contract on Stellar, so there is nothing to compare with.");
    const { bars, end, commits, isWhole, isSoon } = await check(flyby, { feed, home, height }, { column, row });
    const price = (units: bigint) => `$${(Number(units) / 1e8).toLocaleString("en-US", { minimumFractionDigits: pair.digits, maximumFractionDigits: pair.digits })}`;
    $("c-bars").replaceChildren(...bars.map(({ second, low, high }) => {
      const line = document.createElement("tr");
      const cells = high ? [price(low), price(high)] : ["no price", "–"];
      line.append(...[new Date(second * 1000).toLocaleTimeString("en-GB"), ...cells].map((textContent) => Object.assign(document.createElement("td"), { className: "n", textContent })));
      return line;
    }));
    if (!end) return none("The session doesn't have the prices of all five seconds, so there is nothing to compare. It keeps them for a week, and a new session starts without them.");
    const square = `${price(BigInt(row) * height)} to ${price(BigInt(row + 1) * height)}`;
    const result = { won: "touched", lost: "missed", back: "returned" };
    const isAgreed = told === end;
    const facts = [`By these prices, ${square} was ${result[end]}${told && told in result ? (isAgreed ? ", as the board said" : `, but the board said ${result[told as typeof end]}`) : ""}.`];
    if (commits.some(({ isSame, isOld }) => !isSame && !isOld)) facts.push("They are not the prices that went to Stellar: the hashes differ.");
    else if (commits.some(({ isOld }) => isOld)) facts.push("They are too old to check: their hash on Stellar covers seconds from before them too, and the session keeps prices for a week.");
    else if (isWhole) facts.push("Their hash is on Stellar, and it is the same.");
    else facts.push(isSoon ? "Not all of them are on Stellar yet. Load the page again in a minute or two." : "Stellar has no hash of all five seconds that this page could find.");
    says.textContent = facts.join(" ");
    const isTest = flyby.status.network.passphrase.startsWith("Test");
    $("c-commits").replaceChildren(...commits.map(({ tx, hash, from, until, isSame, isOld }) => {
      const item = document.createElement("li");
      const short = `${tx.slice(0, 8)}…${tx.slice(-4)}`;
      const link = isTest ? Object.assign(document.createElement("a"), { href: `https://testnet.steexp.com/tx/${tx}`, target: "_blank", rel: "noreferrer", textContent: short }) : short;
      item.append("Transaction ", link, ` has the hash of ${until - from} seconds of prices, ${hash.slice(0, 8)}…${hash.slice(-4)}. ${isOld ? "The session no longer has all of them." : `The session's prices give ${isSame ? "the same" : "another"} one.`}`);
      return item;
    }));
  } catch (e) {
    console.warn(e);
    says.textContent = "The session or Stellar didn't answer. Load the page again to retry.";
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
