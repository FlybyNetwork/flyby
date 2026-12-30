import "./shell.ts";
import { isCrowded, NotTaken, openHub, openRpc } from "@flyby/sdk";
import type { Client as Hub } from "@flyby/sdk/bindings/stellar/hub/index.js";
import { StrKey } from "@stellar/stellar-sdk";
import { pageOf } from "../../apps/explorer.ts";
import { startOver } from "../../apps/moved.ts";
import { aboutLink, detail, known, learnApps, learnNames, link, NAMES, nameOf, row, short, showRows, tokens, txLink } from "./entries.ts";
import { readCouncil, signersIn } from "./council.ts";
import { BACK, type Entry, readHub } from "./ledger.ts";
import { hasMoved, lastPlace, type Place } from "./last.ts";
import { GATEWAY, onLedger, onSession } from "./pulse.ts";
import { showCallers } from "./callers.ts";
import { showDraws } from "./draws.ts";
import { showReadings } from "./readings.ts";
import { markChanges, watchChange } from "./signers.ts";

const BARS = 120;
const PAGE = 25;
const MOST_RECORDS = 20;
const AGAIN_MS = 60_000;
/** In ledgers, as an hour has more of them on a network of one's own. */
const SPAN = `the last ${BACK} ledgers`;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const all: Entry[] = [];
const kinds = new Map([["", "All"], ...Object.entries(NAMES)]);
let kind = "";
let contract = "";
let shown = PAGE;
let ledger = 0;
let status: Place | undefined;
let hub: Hub | undefined;
let hasCallers = false;
/** Apps that haven't named this session yet, whether any named another one, and when they were asked. */
let unnamed: Awaited<ReturnType<typeof learnApps>> & { at: number } = { left: {}, isBehind: false, at: 0 };

const bars = Array.from({ length: BARS }, () => document.createElement("i"));
$("bars").replaceChildren(...bars);

const filters = [...kinds].map(([name, text]) => {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = text;
  b.onclick = () => {
    kind = name;
    shown = PAGE;
    draw();
  };
  return [name, b] as const;
});
$("kinds").replaceChildren(...filters.map(([, b]) => b));

function draw() {
  for (const [name, b] of filters) b.setAttribute("aria-pressed", String(name === kind));
  const isHub = contract !== "" && contract === status?.hub;
  const found = all.filter((e) => (!kind || e.name === kind) && (!contract || isHub || e.about === contract));
  $("events-title").textContent = `${found.length.toLocaleString("en")} event${found.length === 1 ? "" : "s"} in ${SPAN}${contract && !isHub ? `, for ${known.get(contract) ?? short(contract)}` : ""}`;
  const rows = found
    .slice(-shown)
    .reverse()
    .map((e) => ({
      // Names come later than the first events, and only the rows that they are for are made anew.
      id: `${known.get(e.about ?? "") ?? ""} ${detail(e)} ${e.id}`,
      make: () => row([nameOf(e), aboutLink(e), detail(e), e.ledger.toLocaleString("en"), e.at.toLocaleTimeString(), e.name === "committed" || e.name === "cashed_out" ? withSigners(e) : txLink(e.tx)]),
    }));
  if (rows.length === 0) {
    const none = row([`None in ${SPAN}. New ones appear by themselves.`]);
    none.firstElementChild!.setAttribute("colspan", "6");
    rows.push({ id: "none", make: () => none });
  }
  showRows($("entries"), rows);
  $("more").hidden = found.length <= shown;
}

/** Who signed each transaction that somebody asked about. */
const signed = new Map<string, string>();
/** The link to a transaction, and who signed it once that is asked for: that takes a question to Stellar each. */
function withSigners(e: Entry) {
  const cell = document.createElement("span");
  const ask = document.createElement("button");
  ask.type = "button";
  ask.textContent = "Who signed?";
  const tell = (text: string) => ask.replaceWith(text);
  ask.onclick = async () => {
    ask.disabled = true;
    try {
      const at = status!;
      const answer = await openRpc(at.network).getTransaction(e.tx);
      const signers = "envelopeXdr" in answer ? signersIn(answer.envelopeXdr.toXdr("base64"), at.network.passphrase, at.hub) : undefined;
      if (!signers) throw new Error("not a call of the hub itself");
      const members = signers.filter((n) => n > 0);
      const names = (await readCouncil(GATEWAY, at).catch(() => undefined))?.members.map((m) => m.report?.name);
      // Somebody else may have sat in a seat before the keys changed.
      const isSince = !all.some((other) => other.name === "signers_changed" && other.id >= e.id);
      signed.set(e.tx, members.length ? `Signed by the operator and ${members.map((n) => (isSince && names?.[n - 1]) || `member ${n}`).join(", ")}` : "Signed by the operator alone");
      tell(signed.get(e.tx)!);
    } catch {
      ask.disabled = false;
      ask.textContent = "Can't be read. Again?";
    }
  };
  cell.append(txLink(e.tx), " ", signed.get(e.tx) ?? ask);
  return cell;
}

function drawBars() {
  const events = new Map<number, number>();
  for (const e of all) events.set(e.ledger, (events.get(e.ledger) ?? 0) + 1);
  const first = ledger - BARS + 1;
  const counts = bars.map((_, i) => events.get(first + i) ?? 0);
  const most = Math.max(4, ...counts);
  bars.forEach((bar, i) => {
    const count = counts[i]!;
    bar.classList.toggle("busy", count > 0);
    bar.style.height = count ? `${(count / most) * 100}%` : "";
    bar.title = `Ledger ${(first + i).toLocaleString("en")}: ${count} event${count === 1 ? "" : "s"}`;
  });
  const total = counts.reduce((sum, n) => sum + n, 0);
  $("ledgers-note").textContent =
    `Each bar is a ledger, as tall as its events from this session: ${total} so far, ${Math.max(...counts)} at most in one.`;
}

function facts(title: string, rows: [string, string][], note = "") {
  const [h, dl, p] = [document.createElement("h3"), document.createElement("dl"), document.createElement("p")];
  h.textContent = title;
  dl.className = "terms";
  for (const [name, value] of rows) {
    const [line, dt, dd] = [document.createElement("div"), document.createElement("dt"), document.createElement("dd")];
    [dt.textContent, dd.textContent] = [name, value];
    line.append(dt, dd);
    dl.append(line);
  }
  p.textContent = note;
  $("found").replaceChildren(h, ...(rows.length ? [dl] : []), ...(note ? [p] : []));
}

/** Asks the hub what it holds for a token, or for the records seen in `SPAN`. */
async function lookUp() {
  if (!contract || !hub || !status) return;
  const asked = contract;
  const title = () => known.get(asked) ?? asked;
  if (asked === status.hub) {
    return facts("The hub itself", [], "It holds the tokens and the latest state of every locked record. All its events are below.");
  }
  // While the session is away, its tokens may be known only by their events.
  if (status.tokens.some((t) => t.stellar === asked) || all.some((e) => e.about === asked && (e.name === "deposited" || e.name === "cashed_out"))) {
    const pool = (await hub.pool({ operator: status.operator, token: asked })).result;
    if (asked !== contract) return;
    return facts(`${title()}, held by the hub for this operator`, [
      ["Deposited", tokens(pool.deposited)],
      ["Paid out", tokens(pool.paid)],
      ["Most it may hold", tokens(pool.cap)],
    ]);
  }
  const keys = new Map<string, Uint8Array>();
  for (const e of all.filter((e) => e.about === asked).reverse()) {
    // Not as text: different bytes can read the same.
    if (e.fields.key instanceof Uint8Array) keys.set([...e.fields.key].join(), e.fields.key);
  }
  const some = [...keys.values()].slice(0, MOST_RECORDS);
  const records = await Promise.all(some.map(async (key) => (await hub!.record({ app: asked, key })).result));
  if (asked !== contract) return;
  const away = records.filter((r) => r != null);
  facts(
    title(),
    away.map((r) => [
      `Record ${r.delegation}`,
      `On operator ${r.operator}'s session, ${r.commits ? `last commit number ${r.commits}` : "no commit yet"}, ${r.state.length} bytes${r.rollback_from == null ? "" : `, release asked for, way out open from ledger ${r.rollback_from}`}`,
    ]),
    some.length === 0
      ? `The hub has no events for this contract in ${SPAN}.${status.tokens.length || known.has(asked) ? "" : " If it's a token, this page can show what the hub holds once the session is back."}`
      : `${away.length} of the ${keys.size > some.length ? "latest " : ""}${some.length} record${some.length === 1 ? "" : "s"} it used in ${SPAN} ${away.length === 1 ? "is" : "are"} on a session now.`,
  );
}

/** Shows a name that came after what it is the name of. */
function named() {
  draw();
  callers.draw();
  const title = $("found").querySelector("h3");
  if (title?.textContent === contract) title.textContent = known.get(contract) ?? contract;
}

function choose(address: string) {
  contract = address;
  $<HTMLInputElement>("address").value = address;
  $("clear").hidden = !address;
  $("found").replaceChildren();
  history.replaceState(null, "", address ? `?contract=${address}#lookup` : location.pathname);
  draw();
  if (!address) return;
  $("found").textContent = hub ? "Asking the hub" : "Waiting for the session.";
  lookUp().catch((e) => {
    console.error(e);
    if (contract === address) $("found").textContent = "Stellar didn't answer. Try again in a moment.";
  });
}

$("search").onsubmit = (e) => {
  e.preventDefault();
  const address = $<HTMLInputElement>("address").value.trim();
  // Emptied after a look-up, it shows everything again.
  if (address ? !StrKey.isValidContract(address) : !contract) {
    $("found").textContent = `${address ? "That isn't a contract address." : "Enter a contract address."} They start with C and have 56 characters.`;
    return;
  }
  choose(address);
};
$("clear").onclick = () => choose("");
$("more").onclick = () => {
  shown += PAGE;
  draw();
};

let caughtUp = false;
function take(entries: Entry[], latest: number, done: boolean) {
  ledger = Math.max(ledger, latest);
  all.push(...entries);
  // Each time, as a read can fail.
  markChanges(all, latest, hub!, status!.operator).then((is) => is && draw(), (e) => console.warn("The keys can't be read:", e));
  const kept = all.findIndex((e) => e.ledger >= ledger - BACK);
  const old = kept < 0 ? all.length : kept;
  all.splice(0, old);
  drawBars();
  if (entries.length || old || !caughtUp) draw();
  if (done && !caughtUp) {
    caughtUp = true;
    const asked = new URLSearchParams(location.search).get("contract");
    if (contract || asked) choose(contract || asked!);
  }
}

const missing = (e: unknown) => console.warn("Names are missing:", e);
async function nameApps(apps?: Record<string, string>) {
  const nobody = { left: {}, isBehind: false }, at = performance.now();
  unnamed = { ...nobody, at };
  unnamed = { ...await learnApps(status!, named, apps).catch((e) => (missing(e), nobody)), at };
}

showReadings(1000);
const callers = showCallers();
void watchChange($("keys"), onSession);
showDraws($("draws")).catch((e) => {
  console.error(e);
  $("draws").querySelector("td")!.textContent = e instanceof NotTaken || isCrowded(e)
    ? "Too many calls from your network. Wait a few seconds, then reload the page."
    : "The session isn't answering. Reload the page to try again.";
});
onLedger((l) => {
  if (!l) return;
  ledger = Math.max(ledger, l.sequence);
  drawBars();
  // One that names another session is likely to change soon. Anything else, such as a board that isn't open, can take long.
  const { left, isBehind, at } = unnamed;
  if (Object.keys(left).length && (isBehind || performance.now() - at >= AGAIN_MS)) void nameApps(left);
});
onSession(async (s, crowded) => {
  if (s && status && hasMoved(status, s.status)) return location.reload();
  // Also when it comes back after an outage.
  if (s && !hasCallers) {
    hasCallers = true;
    callers.of(s.status);
  }
  if (status) return;
  const found = s?.status ?? await lastPlace();
  if (status) return;
  if (!found) {
    const none = row([`${crowded ? "Too many calls from your network" : "The session isn't answering"}, so this page can't tell where to look on Stellar. It goes on once ${crowded ? "there's room" : "the session is back"}.`]);
    none.firstElementChild!.setAttribute("colspan", "6");
    $("entries").replaceChildren(none);
    return;
  }
  status = found;
  hub = openHub(status.network, status.hub);
  $("hub").append("The hub contract: ", link(pageOf(status.hub), status.hub));
  learnNames(status).then(({ app }) => (startOver("/counter.json", app), named()), (e) => (startOver("/counter.json"), missing(e)));
  void nameApps();
  void readHub(status, take);
});
