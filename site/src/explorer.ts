import "./shell.ts";
import { openRpc, type Status, NETWORKS } from "@flyby/sdk";
import { Client as Hub } from "@flyby/sdk/bindings/stellar/hub/index.js";
import { StrKey } from "@stellar/stellar-sdk";
import { whenMoved } from "../../apps/moved.ts";
import { aboutLink, detail, known, learnNames, link, NAMES, nameOf, row, short, txLink } from "./entries.ts";
import { BACK, type Entry, readHub } from "./ledger.ts";
import { onLedger, onSession } from "./pulse.ts";
import { showReadings } from "./readings.ts";

const BARS = 120;
const PAGE = 25;
const MOST_RECORDS = 20;
const UNIT = 10_000_000;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const all: Entry[] = [];
const kinds = new Map([["", "All"], ...Object.entries(NAMES)]);
let kind = "";
let contract = "";
let shown = PAGE;
let ledger = 0;
let status: Status | undefined;
let hub: Hub | undefined;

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
  const found = all.filter((e) => (!kind || e.name === kind) && (!contract || e.about === contract));
  $("events-title").textContent = `${found.length.toLocaleString("en")} event${found.length === 1 ? "" : "s"} in the last hour${contract ? `, for ${known.get(contract) ?? short(contract)}` : ""}`;
  const rows = found
    .slice(-shown)
    .reverse()
    .map((e) =>
      row([nameOf(e), aboutLink(e), detail(e), e.ledger.toLocaleString("en"), e.at.toLocaleTimeString(), txLink(e.tx)]),
    );
  if (rows.length === 0) {
    const none = row(["Nothing like this in the last hour. New events appear by themselves."]);
    none.firstElementChild!.setAttribute("colspan", "6");
    rows.push(none);
  }
  $("entries").replaceChildren(...rows);
  $("more").hidden = found.length <= shown;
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
    `Each bar is a ledger. Its height is how many events this session had in it: ${total} so far, ${Math.max(...counts)} at most in one.`;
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

const amount = (n: bigint) => (Number(n) / UNIT).toLocaleString("en");

/** Asks the hub what it holds for a token, or for the records seen in the last hour. */
async function lookUp() {
  if (!contract || !hub || !status) return;
  const asked = contract;
  const title = known.get(asked) ?? asked;
  if (status.tokens.some((t) => t.stellar === asked)) {
    const pool = (await hub.pool({ operator: status.operator, token: asked })).result;
    if (asked !== contract) return;
    return facts(`${title}, held by the hub for this operator`, [
      ["Deposited", amount(pool.deposited)],
      ["Paid out", amount(pool.paid)],
      ["Most it may hold", amount(pool.cap)],
    ]);
  }
  const keys = new Map<string, Uint8Array>();
  for (const e of all.filter((e) => e.about === asked).reverse()) {
    if (e.fields.key instanceof Uint8Array) keys.set(String(e.fields.key), e.fields.key);
  }
  const some = [...keys.values()].slice(0, MOST_RECORDS);
  const records = await Promise.all(some.map(async (key) => (await hub!.record({ app: asked, key: key as Buffer })).result));
  if (asked !== contract) return;
  const away = records.filter((r) => r != null);
  facts(
    title,
    away.map((r) => [
      `Record ${r.delegation}`,
      `On operator ${r.operator}'s session, ${r.commits} commit${r.commits === 1n ? "" : "s"} so far, ${r.state.length} bytes${r.rollback_from == null ? "" : `, asked for back, way out open from ledger ${r.rollback_from}`}`,
    ]),
    some.length === 0
      ? "The hub has no events for this contract in the last hour."
      : `${away.length} of the ${keys.size > some.length ? "latest " : ""}${some.length} record${some.length === 1 ? "" : "s"} it used in the last hour ${away.length === 1 ? "is" : "are"} on a session now.`,
  );
}

function choose(address: string) {
  contract = address;
  $<HTMLInputElement>("address").value = address;
  $("clear").hidden = !address;
  $("found").replaceChildren();
  history.replaceState(null, "", address ? `?contract=${address}#lookup` : location.pathname);
  draw();
  if (!address) return;
  $("found").textContent = "Asking the hub";
  lookUp().catch((e) => {
    console.error(e);
    if (contract === address) $("found").textContent = "Stellar did not answer. Try again in a moment.";
  });
}

$("search").onsubmit = (e) => {
  e.preventDefault();
  const address = $<HTMLInputElement>("address").value.trim();
  if (address && !StrKey.isValidContract(address)) {
    $("found").textContent = "That is not a contract address. They start with C and have 56 characters.";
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

showReadings(1000);
whenMoved("/counter.json", () => location.reload());
onLedger((l) => {
  if (!l) return;
  ledger = Math.max(ledger, l.sequence);
  drawBars();
});
onSession((s) => {
  if (!s || status) return;
  status = s.status;
  const { rpcUrl, passphrase } = status.network;
  hub = new Hub({
    contractId: status.hub,
    rpcUrl,
    server: openRpc(status.network),
    networkPassphrase: passphrase,
    allowHttp: passphrase === NETWORKS.local.passphrase,
  });
  $("hub").append("The hub contract: ", link(`contract/${status.hub}`, status.hub));
  void learnNames(status).then(draw, (e) => console.warn("Names are missing:", e));
  void readHub(status, take);
});
