// Counts the commits that a ledger of Stellar takes from the bridge, with a pretend engine whose apps never stop.
// Usage: node scripts/commits.ts [accounts that send, 0 for the owner's alone] [apps] [seconds] [local or testnet]

import { randomBytes } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { contract, Keypair } from "@stellar/stellar-sdk";
import type { ContractAddress } from "@thruputchain/client";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_port.ts";
import { type Client, clientOptions, friendbot, NETWORKS, openHub, openRpc, toEngine, type Wallet } from "@flyby/sdk";
import { startBridge } from "../src/bridge.ts";
import { realClock } from "../src/clock.ts";
import { Payments } from "../src/payments.ts";
import { deployHub } from "../src/session.ts";
import { hubCalls, uploadCode } from "../src/stellar.ts";

const [accounts, count, seconds] = [process.argv[2] ?? 8, process.argv[3] ?? 16, process.argv[4] ?? 60].map(Number) as [number, number, number];
const net = NETWORKS[process.argv[5] === "testnet" ? "testnet" : "local"];
const stellar = openRpc(net);

const [owner, payer, signer, deployer] = [1, 2, 3, 4].map(() => Keypair.random()) as [Keypair, Keypair, Keypair, Keypair];
const channels = Array.from({ length: accounts }, () => Keypair.random());
for (const key of [owner, payer, deployer, ...channels]) await friendbot(net, key.publicKey());

const hub = openHub(net, await deployHub(net, owner), owner);
const registered = await hub.register_operator({ owner: owner.publicKey(), signers: [signer.rawPublicKey()], threshold: 1 });
const operator = (await registered.signAndSend()).result.unwrap();
const wasmHash = await uploadCode(net, deployer, "flyby_probe");
const key = Buffer.alloc(4);
const apps: { id: string; delegation: bigint }[] = [];
for (let i = 0; i < count; i++) {
  const made = await contract.Client.deploy(null, { ...clientOptions(net, deployer), wasmHash });
  const { contractId } = (await made.signAndSend()).result.options;
  const probe: any = await contract.Client.from({ ...clientOptions(net, deployer), contractId });
  const args = { hub: hub.options.contractId, operator, engine_app: randomBytes(32), first: 0, count: 1, state: Buffer.alloc(8) };
  await (await probe.delegate(args)).signAndSend();
  apps.push({ id: contractId, delegation: (await hub.record({ app: contractId, key })).result!.delegation });
}
// The bridge need not hear how the records came.
const ledger = (await stellar.getLatestLedger()).sequence + 1;
while ((await stellar.getLatestLedger()).sequence <= ledger) await sleep(500);
console.log(`${new Date().toISOString()}, ${process.argv[5] ?? "local"}: ${accounts ? `${accounts} accounts send` : "the owner's account sends"} the commits of ${count} apps, each with a new state every 250 ms, for ${seconds} s`);

// The pretend events are already what this would make of real ones.
flyby_engine.v0_1.CommitEvent.decode = (e) => e as any;
flyby_engine.v0_1.StateEvent.decode = () => null;
const events: object[] = [];
let block = 0n;
const engine = {
  getEvents: async ({ start }: { start: { anchor: { blockHeight: bigint } } }) => ({
    events: events.slice(Number(start.anchor.blockHeight - 1n) * count),
    latestIndexedBlockHeight: block,
    nextCursor: null,
  }),
};
const playing = setInterval(() => {
  block++;
  for (const { id, delegation } of apps) {
    const fields = { app: toEngine(id), key, number: block, state: randomBytes(200), release: false };
    events.push({ blockHeight: block, transactionHash: randomBytes(32), event: { topics: { delegation }, fields } });
  }
}, 250);

const landed: { app: string; hash: string }[] = [];
const troubles = new Map<string, number>();
const payments = new Payments(":memory:", undefined, realClock);
const bridge = startBridge({
  clock: realClock,
  stellar,
  calls: hubCalls({ stellar, hub, operator, owner, payer, signer, channels: () => channels }),
  client: engine as unknown as Client,
  wallet: {} as Wallet,
  port: new Uint8Array(32) as ContractAddress,
  tokens: [],
  progress: { ledger, block: 1n, bundles: [], offers: [], releases: [], takenBack: [], delegated: 2n ** 60n },
  payments,
  save: () => {},
  report: (e) => {
    if (e.kind === "committed") landed.push(e);
    else if (e.kind === "stuck" || e.kind === "retrying") troubles.set(`${e.kind}: ${e.why.slice(0, 80)}`, (troubles.get(`${e.kind}: ${e.why.slice(0, 80)}`) ?? 0) + 1);
  },
});
await sleep(seconds * 1000);
clearInterval(playing);
await bridge.stop();
payments.close();

const inLedger = new Map<number, number>();
let fees = 0;
for (const { hash } of landed) {
  const found = await stellar.getTransaction(hash);
  if (found.status !== "SUCCESS") throw new Error(`${hash} is not there`);
  fees += Number(found.resultXdr.feeCharged) / 1e7;
  inLedger.set(found.ledger, (inLedger.get(found.ledger) ?? 0) + 1);
}
const ledgers = Math.max(...inLedger.keys()) - Math.min(...inLedger.keys()) + 1;
console.log(`${landed.length} commits of ${new Set(landed.map((l) => l.app)).size} apps in ${ledgers} ledgers: ${(landed.length / ledgers).toFixed(2)} a ledger, ${Math.max(...inLedger.values())} at most`);
console.log(`An app's next commit came after ${((seconds * apps.length) / landed.length).toFixed(1)} s, and one cost ${(fees / landed.length).toFixed(5)} XLM`);
for (const [why, times] of troubles) console.log(`${times} × ${why}`);
