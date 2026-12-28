// Puts the oracle on Stellar, once for each hub, and its prices on a session. Run again, it wakes the oracle, brings changed
// contracts in at the same address, and takes the prices over from the session before.
// Usage: node deploy.ts [--gateway http://127.0.0.1:8787] [--dir data/dev] [--out ../../site/public/oracle.json]

import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { clientOptions, deploy, engineAddress, friendbot, gas, lasting, NETWORKS, openFlyby, openHub, openRpc, run, toEngine, TOKEN, uploadCode } from "@flyby/sdk";
import { Oracle } from "./src/oracle.ts";
import { Client as StellarOracle } from "@flyby/sdk/bindings/stellar/oracle/index.js";
import { Client as Worth } from "@flyby/sdk/bindings/stellar/worth/index.js";
import { Keypair } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { REFLECTOR } from "../../gateway/src/reflector.ts";
import { load, save, topUp } from "../saved.ts";

const built = (path: string) => readFileSync(new URL(`../../contracts/${path}`, import.meta.url));
const code = built("engine/oracle.rv32a");
const wasm = built("stellar/flyby_oracle.wasm");
const worthWasm = built("stellar/flyby_worth.wasm");
const { values } = parseArgs({
  options: {
    gateway: { type: "string", default: "http://127.0.0.1:8787" },
    dir: { type: "string", default: "data/dev" },
    out: { type: "string", default: "../../site/public/oracle.json" },
  },
});

/** The half on one session. */
interface Here {
  engine: string;
  funded?: boolean;
  app?: string;
  /** Of the contract that is deployed. */
  hash?: string;
}

/** The half on Stellar, which outlasts sessions. */
interface Home {
  stellar: string;
  home?: string;
  hash?: string;
  /** Its assets, in its order. */
  assets?: string[];
  /** The example that reads it, and a transaction of that. */
  worth?: { home: string; hash: string; tx?: string };
}

/** As many as fit in the 4,096 bytes of a record. */
const MOST = 22;
/** How long the session before may take to release the prices. */
const RELEASE_MS = 60_000;

const seed = () => randomBytes(32).toString("hex");
const hashOf = (contract: Uint8Array) => createHash("sha256").update(contract).digest("hex");

const flyby = await openFlyby(values.gateway, { background: true });
const { network, hub, operator, port, tasks, feeds } = flyby.status;
const hereFile = join(values.dir, `oracle-${port}.json`);
const homeFile = join(values.dir, `oracle-${hub}.json`);
const here = load<Here>(hereFile, () => ({ engine: seed() }));
const saved = load<Home>(homeFile, () => ({ stellar: seed() }));
const owner = Keypair.fromRawEd25519Seed(Buffer.from(saved.stellar, "hex"));
const wallet = flyby.wallet(Buffer.from(here.engine, "hex"));
const options = clientOptions(network, owner);

if (!here.funded) {
  await flyby.faucet(wallet.account.address);
  await lasting(flyby);
  here.funded = true;
  save(hereFile, here);
}
// The oracle of an earlier version was made for one session, and would go on saving there.
const old = here as Here & { stellar?: string; home?: string };
if (old.stellar && old.home) {
  const key = Keypair.fromRawEd25519Seed(Buffer.from(old.stellar, "hex"));
  const isOpen = (await openHub(network, hub, key).record({ app: old.home, key: Buffer.from("prices") })).result;
  if (isOpen) await (await new StellarOracle({ ...clientOptions(network, key), contractId: old.home }).close()).signAndSend();
  delete old.home;
  save(hereFile, here);
}
// Each contract it deploys takes 50 of its tokens along.
await topUp(flyby, wallet.account.address);
if (!saved.home) {
  const assets = feeds.filter((feed) => feed.name.endsWith("/USD")).map((feed) => feed.name.split("/")[0]!).slice(0, MOST);
  await friendbot(network, owner.publicKey());
  const wasmHash = await uploadCode(network, owner, wasm);
  const made = await StellarOracle.deploy({ hub, owner: owner.publicKey(), assets }, { ...options, wasmHash });
  const home = (await made.signAndSend()).result.options.contractId;
  Object.assign(saved, { home, assets, hash: hashOf(wasm) });
  save(homeFile, saved);
}
const home = saved.home!;
const oracle = new StellarOracle({ ...options, contractId: home });
const record = async () => (await openHub(network, hub, owner).record({ app: home, key: Buffer.from("prices") })).result;

if (!here.app || here.hash !== hashOf(code)) {
  const config = {
    port: engineAddress(port),
    home: toEngine(home),
    tasks: engineAddress(tasks),
    feeds: saved.assets!.map((name) => {
      const feed = feeds.find((feed) => feed.name === `${name}/USD`);
      if (!feed) throw new Error(`The oracle carries ${name}, and this session has no feed called ${name}/USD. Start it with one, or move ${homeFile} away for a new oracle`);
      return engineAddress(feed.engine);
    }),
  };
  const app = await deploy(wallet, code, 50n * TOKEN, (at) => Oracle.v0_1.initialize.invocation(at, gas(), { config }));
  await lasting(flyby);
  Object.assign(here, { app: toBase58(app), hash: hashOf(code) });
  save(hereFile, here);
}
const app = engineAddress(here.app!);
await topUp(flyby, app);

/** Has the prices released by whoever has them now, or takes them back. Returns whether they are home. */
async function bringHome(from: { rollback_from?: number | null }) {
  const ready = from.rollback_from ?? (await (await oracle.close()).signAndSend()).result;
  for (const end = Date.now() + RELEASE_MS; Date.now() < end; await sleep(1000)) {
    if (!(await record())) return true;
    const { sequence } = await openRpc(network).getLatestLedger();
    if (sequence < ready) continue;
    void (await (await oracle.rollback()).signAndSend()).result;
    return true;
  }
  return false;
}

/** Whether the prices are on this session in the end. */
async function takeOver() {
  const now = await record();
  // Two sessions that both run this would take them from each other for ever.
  if (now && now.operator > operator) {
    console.log(`Oracle: a newer session, of operator ${now.operator}, has the prices. They stay there.`);
    return false;
  }
  const isHere = now?.operator === operator && Buffer.from(now.engine_app).equals(Buffer.from(app));
  if (now && !isHere && !(await bringHome(now))) {
    console.log("Oracle: the session before has not released the prices. A run about an hour after the first one that asked can take them back. Until then they stand still.");
    return false;
  }
  if (saved.hash !== hashOf(wasm)) {
    const wasm_hash = Buffer.from(await uploadCode(network, owner, wasm));
    void (await (await oracle.upgrade({ wasm_hash })).signAndSend()).result;
    saved.hash = hashOf(wasm);
    save(homeFile, saved);
  }
  if (isHere) {
    // Ran out of storage while it was off, say. Not here yet is fine too.
    const { wake } = Oracle.v0_1;
    await run(wallet, wake.invocation(app, gas(), { delegation: now.delegation }), wake).catch(console.warn);
  } else {
    (await (await oracle.open({ operator, engine_app: Buffer.from(app) })).signAndSend()).result.unwrap();
  }
  return true;
}

/** Has the example read the price once, for a transaction to look at. */
async function readOnce() {
  if (saved.worth?.hash !== hashOf(worthWasm)) {
    // A local network has no other oracle, so there ours is compared with itself.
    const second = network.passphrase === NETWORKS.testnet.passphrase ? REFLECTOR : home;
    const wasmHash = await uploadCode(network, owner, worthWasm);
    const made = await Worth.deploy({ oracle: home, second }, { ...options, wasmHash });
    saved.worth = { home: (await made.signAndSend()).result.options.contractId, hash: hashOf(worthWasm) };
    save(homeFile, saved);
  }
  if (saved.worth.tx) return;
  const example = new Worth({ ...options, contractId: saved.worth.home });
  // A new oracle has its first price after a few ledgers.
  for (let tries = 20; ; tries--) {
    const asked = await example.worth({ asset: { tag: "Other", values: ["XLM"] }, amount: 1000n * TOKEN });
    if (asked.result.isErr() && tries > 1) {
      await sleep(3000);
      continue;
    }
    asked.result.unwrap();
    // It changes nothing, so it would not be sent unless forced.
    const sent = await asked.signAndSend({ force: true });
    console.log(`Oracle: 1,000 XLM are worth ${Number(sent.result.unwrap()) / Number(TOKEN)} dollars to ${saved.worth.home}`);
    saved.worth.tx = sent.sendTransactionResponse!.hash;
    save(homeFile, saved);
    return;
  }
}

const isOn = await takeOver();
if (isOn) await readOnce().catch((e) => console.warn("Oracle: its example could not read a price. The next run tries again.", e));
mkdirSync(dirname(values.out), { recursive: true });
writeFileSync(values.out, JSON.stringify({ home, worth: saved.worth?.tx }));
console.log(`Oracle: ${home} on Stellar, ${isOn ? `${here.app} on the session` : "not on this session"}`);
