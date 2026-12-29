// What Stellar charged for every transaction that reached a session's hub lately. It only reads.
// node evidence/fees.mjs [minutes, 120] [gateway or hub…] [--each: every lock and deposit too]
import { rpc, scValToNative, StrKey } from "@stellar/stellar-sdk";

const HORIZON = "https://horizon-testnet.stellar.org";
const isEach = process.argv.includes("--each");
const [minutes = "120", ...named] = process.argv.slice(2).filter((word) => word !== "--each");
const gateways = named.length ? named : ["https://session.flyby.network", "https://session-us.flyby.network"];
const server = new rpc.Server("https://soroban-testnet.stellar.org");
const json = async (url) => {
  const answer = await fetch(url);
  if (!answer.ok) throw new Error(`${answer.status} from ${url}`);
  return answer.json();
};

const start = new Date(Date.now() - Number(minutes) * 60_000).toISOString();
const did = new Map();
for (const gateway of gateways) {
  const hub = StrKey.isValidContract(gateway) ? gateway : (await json(`${gateway}/status`)).hub;
  const filters = [{ type: "contract", contractIds: [hub] }];
  const { sequence } = await server.getLatestLedger();
  for (let page, cursor; page === undefined || page.cursor !== cursor; ) {
    cursor = page?.cursor;
    page = await server.getEvents({ filters, limit: 1000, ...(cursor ? { cursor } : { startLedger: sequence - Number(minutes) * 12 }) });
    for (const { topic, value, txHash } of page.events) {
      const name = scValToNative(topic[0]);
      did.set(txHash, (did.get(txHash) ?? new Set()).add(name === "committed" && scValToNative(value).released ? "released" : name));
    }
  }
}

// The operator's accounts sent most of them, so a page of an account's transactions gives many fees at once.
const fees = new Map();
for (const hash of did.keys()) {
  if (fees.has(hash)) continue;
  const { fee_charged, source_account } = await json(`${HORIZON}/transactions/${hash}`);
  fees.set(hash, Number(fee_charged));
  for (let url = `${HORIZON}/accounts/${source_account}/transactions?order=desc&limit=200`; url; ) {
    const { _embedded, _links } = await json(url);
    for (const tx of _embedded.records) fees.set(tx.hash, Number(tx.fee_charged));
    url = _embedded.records.length === 200 && _embedded.records.at(-1).created_at > start ? _links.next.href : undefined;
  }
}

const KINDS = { delegated: "Lock a record", committed: "Commit", action_ran: "Commit, and call a contract", undelegation_requested: "Ask for a release", released: "Release", deposited: "Deposit", cashed_out: "Cash out" };
const kindOf = (names) => (names.has("action_ran") ? "action_ran" : names.has("released") ? "released" : [...names].find((n) => n in KINDS));
const xlm = (stroops) => (stroops / 1e7).toFixed(5).padStart(9);
console.log(`${new Date().toISOString()}, the last ${minutes} minutes at ${gateways.join(" and ")}\n`);
console.log(`${"XLM".padEnd(28)}  many    least   middle  9 of 10     most`);
for (const [kind, title] of Object.entries(KINDS)) {
  const all = [...did].filter(([, names]) => kindOf(names) === kind).map(([hash]) => [fees.get(hash), hash]).sort((a, b) => a[0] - b[0]);
  if (!all.length) continue;
  const at = (part) => xlm(all[Math.ceil(part * all.length) - 1][0]);
  console.log(`${title.padEnd(28)} ${String(all.length).padStart(5)}${xlm(all[0][0])}${at(0.5)}${at(0.9)}${at(1)}  ${all.at(-1)[1]}`);
}

if (isEach) {
  console.log("");
  const count = new Map();
  for (const [hash, names] of did) {
    const kind = kindOf(names);
    if (kind !== "delegated" && kind !== "deposited") continue;
    const { source_account } = await json(`${HORIZON}/transactions/${hash}`);
    const nth = (count.get(kind + source_account) ?? 0) + 1;
    count.set(kind + source_account, nth);
    console.log(`${xlm(fees.get(hash))}  ${`${KINDS[kind]}, ${nth} by ${source_account.slice(0, 5)}`.padEnd(28)}  ${hash}`);
  }
}
