// Puts the oracle on Stellar, once for each hub, and its prices on a session. Run again, it wakes the oracle, brings changed
// contracts in at the same address, and takes the prices over from the session before.
// Usage: node deploy.ts [--gateway http://127.0.0.1:8787] [--dir data/dev] [--out ../../site/public/oracle.json] [--served ../../dist/site] [--quick]

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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
    /** The built site, once there is one: it has a copy of its own. */
    served: { type: "string" },
    /** Asks another session for the prices, and leaves waiting for them to the next run. */
    quick: { type: "boolean", default: false },
  },
});

/** The half on one session. */
interface Here {
  engine: string;
  funded?: boolean;
  app?: string;
  /** Of the contract that is deployed. */
  hash?: string;
  /** The contract on Stellar that `app` takes the prices from. */
  madeFor?: string;
  /** The owner's key again: an earlier version of this program looks for it here, and it may be needed again. */
  stellar?: string;
}

/** The half on Stellar, which outlasts sessions. */
interface Home {
  stellar: string;
  home?: string;
  hash?: string;
  /** Its assets, in its order. */
  assets?: string[];
  /** The size of its record, which stays what it was made with. */
  bytes?: number;
  /** The example that reads it, and a transaction of that. */
  worth?: { home: string; hash: string; tx?: string };
}

/** Of an asset in the record, as both contracts have it. */
const BYTES = 200;
/** As many as the contract on the session takes, which has a test for it. */
const MOST = 4;
/** How long to wait for the session before to release the prices: one that runs may only be busy. */
const RELEASE_MS = { runs: 300_000, isOff: 60_000 };
/** A session saves prices every 45 seconds, unless their sources are quiet. */
const LATELY_S = 600;
/** How far a session's clock can be ahead of this one. */
const LEEWAY_S = 60;
const LEDGER_S = 5;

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
const old = here as Here & { home?: string };
if (old.stellar && old.home) {
  const key = Keypair.fromRawEd25519Seed(Buffer.from(old.stellar, "hex"));
  const isOpen = (await openHub(network, hub, key).record({ app: old.home, key: Buffer.from("prices") })).result;
  if (isOpen) await (await new StellarOracle({ ...clientOptions(network, key), contractId: old.home }).close()).signAndSend();
  delete old.home;
  save(hereFile, here);
}
if (here.stellar !== saved.stellar) {
  here.stellar = saved.stellar;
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
  Object.assign(saved, { home, assets, bytes: assets.length * BYTES, hash: hashOf(wasm) });
  save(homeFile, saved);
}
const home = saved.home!;
const oracle = new StellarOracle({ ...options, contractId: home });
const onHub = openHub(network, hub, owner);
const record = async () => (await onHub.record({ app: home, key: Buffer.from("prices") })).result;

/** Why this session cannot have the prices, if it cannot. */
function unfit() {
  const anew = `For a new oracle, at a new address, move ${homeFile} away`;
  const bytes = saved.assets!.length * BYTES;
  if (saved.bytes !== bytes) return `its record has ${saved.bytes} bytes, and this version keeps ${bytes}. ${anew}`;
  const missing = saved.assets!.map((name) => `${name}/USD`).filter((name) => !feeds.some((feed) => feed.name === name));
  if (missing.length) return `it carries ${missing.join(" and ")}, which this session has no feed for. Start the gateway with --feed for each. ${anew}`;
}

/** Puts the contract on the session, unless the one there is up to date. Returns its address. */
async function onSession() {
  if (here.app && here.hash === hashOf(code) && here.madeFor === home) return engineAddress(here.app);
  const config = {
    port: engineAddress(port),
    home: toEngine(home),
    tasks: engineAddress(tasks),
    feeds: saved.assets!.map((name) => engineAddress(feeds.find((feed) => feed.name === `${name}/USD`)!.engine)),
  };
  const app = await deploy(wallet, code, 50n * TOKEN, (at) => Oracle.v0_1.initialize.invocation(at, gas(), { config }));
  await lasting(flyby);
  Object.assign(here, { app: toBase58(app), hash: hashOf(code), madeFor: home });
  save(hereFile, here);
  return app;
}

/** Whether the session of this operator still runs. */
async function runs(other: number) {
  if (other === operator) return true;
  const { result: url } = await onHub.url({ operator: other });
  const found = url && (await fetch(`${url}/status`, { signal: AbortSignal.timeout(10_000) })
    .then(async (r) => ((await r.json()) as { operator?: number }).operator)
    .catch(() => undefined));
  if (found) return found === other;
  // It gave no address, or only its gateway is off.
  const saves = await Promise.all(saved.assets!.map(async (name) => (await oracle.last_save({ asset: { tag: "Other", values: [name] } })).result));
  const ago = (last: { second: bigint } | null | undefined) => Date.now() / 1000 - Number(last?.second ?? 0);
  // One that lies ahead came from a clock that was wrong, and tells nothing.
  return saves.some((last) => ago(last) < LATELY_S && ago(last) > -LEEWAY_S);
}

/** Has the prices released by the session that has them, or takes them back. Returns how many ledgers are left
 * until it can, or none if they are home. */
async function bringHome(from: { rollback_from?: number | null }, wait: number) {
  const ready = from.rollback_from ?? (await (await oracle.close()).signAndSend()).result;
  for (const end = Date.now() + wait; ; await sleep(1000)) {
    if (!(await record())) return 0;
    const { sequence } = await openRpc(network).getLatestLedger();
    if (sequence >= ready) {
      void (await (await oracle.rollback()).signAndSend()).result;
      return 0;
    }
    if (Date.now() >= end) return ready - sequence;
  }
}

/** Whether the prices are on this session in the end. */
async function takeOver() {
  const why = unfit();
  if (why) {
    console.log(`Oracle: the prices stay where they are: ${why}.`);
    return false;
  }
  const app = await onSession();
  await topUp(flyby, app);
  const now = await record();
  // One that was asked for is about to leave, and has to be opened again.
  const isHere = now?.operator === operator && Buffer.from(now.engine_app).equals(Buffer.from(app)) && !now.rollback_from;
  if (now && !isHere) {
    const itRuns = await runs(now.operator);
    // Two sessions that both run this would take them from each other for ever.
    if (now.operator > operator && itRuns) {
      console.log(`Oracle: a newer session, of operator ${now.operator}, has the prices. They stay there while it runs. To have them here, stop that one, and run this again after ten minutes.`);
      return false;
    }
    const wait = values.quick ? 0 : itRuns ? RELEASE_MS.runs : RELEASE_MS.isOff;
    if (wait) console.log(`Oracle: waiting up to ${wait / 60_000} min for the session of operator ${now.operator} to release the prices`);
    const left = await bringHome(now, wait);
    if (left && values.quick) {
      console.log(`Oracle: asked the session of operator ${now.operator} to release the prices`);
      return false;
    }
    if (left) {
      console.log(`Oracle: the session of operator ${now.operator} has not released the prices, and they stand still. Run this again in about ${Math.ceil((left * LEDGER_S) / 60)} minutes, which takes them back. \`npm start\` does so by itself.`);
      return false;
    }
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
const said = JSON.stringify({ home, worth: saved.worth?.tx });
writeFileSync(values.out, said);
if (values.served && existsSync(values.served)) writeFileSync(join(values.served, "oracle.json"), said);
console.log(`Oracle: ${home} on Stellar, ${isOn ? `${here.app} on the session` : "not on this session"}`);
