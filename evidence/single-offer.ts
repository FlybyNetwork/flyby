// Deploys the single offer, and takes its prices to a session and back. With `npm start` running: node evidence/single-offer.ts

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openFlyby, openRpc } from "@flyby/sdk";
import { Keypair, scValToNative } from "@stellar/stellar-sdk";
import { Trip } from "../apps/offer/src/trip.ts";

const dir = mkdtempSync(join(tmpdir(), "offer-")), out = join(dir, "app.json");
const app = join(import.meta.dirname, "../apps/offer");
const from = performance.now();
execFileSync("node", ["deploy.ts", "--dir", dir, "--out", out], { cwd: app });
console.log(`${"Deploy both contracts".padEnd(34)}${((performance.now() - from) / 1000).toFixed(2).padStart(6)} s`);
const contracts = JSON.parse(readFileSync(out, "utf8"));
const flyby = await openFlyby("http://127.0.0.1:8787", { expect: contracts });
const trip = new Trip(flyby, contracts, Keypair.random(), crypto.getRandomValues(new Uint8Array(32)));
const rpc = openRpc(flyby.status.network);
const { sequence: startLedger } = await rpc.getLatestLedger();

const usd = (price?: number | bigint) => (price === undefined ? "–" : `$${(Number(price) / 1000).toFixed(3)}`);
async function step(what: string, work: () => Promise<unknown>) {
  const start = performance.now();
  await work();
  const took = ((performance.now() - start) / 1000).toFixed(2);
  const here = trip.delegation === undefined ? undefined : (await trip.here())?.buy_price;
  console.log(`${what.padEnd(34)}${took.padStart(6)} s   session ${usd(here)}, Stellar ${usd((await trip.there()).buy_price)}`);
}

await step("Make an offer of XLM at $0.250", () => trip.prepare());
await step("Lend its prices", () => trip.lend());
await step("50 changes, one after the other", async () => {
  for (let i = 1n; i <= 50n; i++) await trip.change({ sell_price: 1000n, buy_price: 250n + i });
});
await step("Commit", () => trip.commit());
await step("One more change", () => trip.change({ sell_price: 1000n, buy_price: 333n }));
await step("Bring them home", () => trip.bringHome());

console.log(`\nOn Stellar      ${contracts.home}\nOn the session  ${contracts.app}`);
const { events } = await rpc.getEvents({ startLedger, limit: 100, filters: [{ type: "contract", contractIds: [contracts.hub] }] });
for (const { topic, txHash } of events) {
  const [what, ...of] = topic.map((t) => scValToNative(t));
  if (of.includes(contracts.home)) console.log(`${what}  https://testnet.steexp.com/tx/${txHash}`);
}
process.exit(0);
