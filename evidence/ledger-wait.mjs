// How long a Roulette ball waits for Stellar on testnet: from the moment bets close until the first ledger that counts can be read.
// Reads only. Run: node evidence/ledger-wait.mjs [ledgers]

import { NETWORKS, openRpc } from "@flyby/sdk";

/** As in engine/random/src/lib.rs, and what the operator's part took on a session. */
const [AFTER_MS, PART_MS, LOOK_MS] = [1000, 50, 250];
const most = Number(process.argv[2] ?? 60);
const server = openRpc(NETWORKS.testnet);
const seen = [];
while (seen.length < most) {
  const { sequence, headerXdr } = await server.getLatestLedger();
  const closed = Number(headerXdr.scpValue.ext.signedMsValue.closeTimeMs);
  if (seen.at(-1)?.sequence !== sequence) seen.push({ sequence, closed, read: Date.now() });
  await new Promise((done) => setTimeout(done, LOOK_MS));
}
const sorted = (all) => all.sort((a, b) => a - b);
const say = (name, all) => console.log(`${name}: ${[0, 0.5, 0.9, 1].map((q) => (sorted(all)[Math.round(q * (all.length - 1))] / 1000).toFixed(1)).join(" / ")} s (least, median, 90%, most)`);
console.log(new Date().toISOString(), `${seen.length} ledgers, ${seen[0].sequence} to ${seen.at(-1).sequence}`);
say("From one ledger to the next", seen.slice(1).map(({ closed }, i) => closed - seen[i].closed));
say("From its close until it could be read here", seen.slice(1).map(({ closed, read }) => read - closed));
const waits = [];
for (let bets = seen[0].closed; bets < seen.at(-1).closed - AFTER_MS - PART_MS; bets += 50) {
  waits.push(seen.find(({ closed }) => closed > bets + PART_MS + AFTER_MS).read - bets);
}
say("From the end of bets until the number, for ends of bets spread evenly", waits);
