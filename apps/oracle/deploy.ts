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
import { Client as Guard } from "@flyby/sdk/bindings/stellar/guard/index.js";
import { Client as Worth } from "@flyby/sdk/bindings/stellar/worth/index.js";
import { Contract, Keypair } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { REFLECTOR } from "../../gateway/src/reflector.ts";
import { reasonOf } from "../reason.ts";
import { load, save, topUp } from "../saved.ts";

const built = (path: string) => readFileSync(new URL(`../../contracts/${path}`, import.meta.url));
const code = built("engine/oracle.rv32a");
const wasm = built("stellar/flyby_oracle.wasm");
const guardWasm = built("stellar/flyby_guard.wasm");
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
  /** The contract that compares it with other oracles. Its hash is of its code and of whom it asks. */
  guard?: { home: string; hash: string };
  /** The example that asks the guard, and a transaction of that. Its hash is of its code and of the guard's address. */
  worth?: { home: string; hash: string; tx?: string };
}

/** The other oracles on testnet that the guard asks: https://developers.stellar.org/docs/data/oracles/oracle-providers */
const OTHERS = {
  Reflector: REFLECTOR,
  RedStone: "CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3",
  Chainlink: "CBUF6IADAWPWIDWRTHJNINKXHG2UTIQ6TU2F2HRAXWAI7OT3KJPKK6O4",
};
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
/** How long to wait for the first price. A new oracle has it after a few ledgers, or minutes with a council, and another may be stale for longer. */
const PRICE_MS = 180_000;
/** How long requests may go on failing once the wait is over. */
const FAILING_MS = 10_000;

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
// The oracle this session had before would go on saving: one of an earlier version, which was made for one session,
// or one whose file was moved away.
const old = here as Here & { home?: string };
const before = old.home ?? (here.stellar !== saved.stellar ? here.madeFor : undefined);
if (here.stellar && before) {
  const key = Keypair.fromRawEd25519Seed(Buffer.from(here.stellar, "hex"));
  const open = (await openHub(network, hub, key).record({ app: before, key: Buffer.from("prices") })).result;
  if (open && !open.rollback_from) await (await new StellarOracle({ ...clientOptions(network, key), contractId: before }).close()).signAndSend();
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
  const anew = `For a new oracle, at a new address, move ${homeFile} away. The session that runs this one closes it at its next setup`;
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
    try {
      if (!(await record())) return 0;
      const { sequence } = await openRpc(network).getLatestLedger();
      if (sequence >= ready) {
        void (await (await oracle.rollback()).signAndSend()).result;
        return 0;
      }
      if (Date.now() >= end) return ready - sequence;
    } catch (e) {
      // One of hundreds of requests, or the session released the prices just before they were taken back.
      if (Date.now() >= end + FAILING_MS) throw e;
    }
  }
}

/** Pays for more storage, and has the prices saved again if they stopped, for want of it, say. */
async function wakeUp(app: ReturnType<typeof engineAddress>, delegation: bigint) {
  await topUp(flyby, app);
  const { wake } = Oracle.v0_1;
  // Not here yet is fine too.
  await run(wallet, wake.invocation(app, gas(), { delegation }), wake).catch((e) => console.warn(`Oracle: it could not be woken. The next run tries again. The reason: ${reasonOf(e)}`));
}

/** Whether the prices are on this session in the end. */
async function takeOver() {
  const now = await record();
  // One that was asked for is about to leave, and has to be opened again.
  const isAt = (app: Uint8Array) => now?.operator === operator && Buffer.from(now.engine_app).equals(Buffer.from(app)) && !now.rollback_from;
  const why = unfit();
  if (why) {
    console.log(`Oracle: the prices stay where they are: ${why}.`);
    const app = here.app && engineAddress(here.app);
    if (!app || !isAt(app)) return false;
    await wakeUp(app, now!.delegation);
    return true;
  }
  const app = await onSession();
  const isHere = isAt(app);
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
  if (isHere) await wakeUp(app, now!.delegation);
  else {
    await topUp(flyby, app);
    (await (await oracle.open({ operator, engine_app: Buffer.from(app) })).signAndSend()).result.unwrap();
  }
  return true;
}

/** Whether there are other oracles to compare ours with. Only testnet has them. */
const isGuarded = network.passphrase === NETWORKS.testnet.passphrase;

const ours = { kind: { tag: "Flyby" as const, values: undefined }, address: home };
const others = (Object.entries(OTHERS) as [keyof typeof OTHERS, string][]).map(([tag, address]) => ({ kind: { tag, values: undefined }, address }));
// Elsewhere ours takes the places of others too, for the example to have an answer. That guards nothing.
const standIn = { ...ours, kind: { tag: "Reflector" as const, values: undefined } };
const sources = isGuarded ? [ours, ...others] : [ours, standIn, standIn];
const hashWith = (contract: Uint8Array, made: unknown) => hashOf(Buffer.concat([contract, Buffer.from(JSON.stringify(made))]));
/** In ledgers, 10 days: with less left before Stellar archives the guard, the setup sends it a transaction, which gives it 30. */
const RENEW = 172_800;
async function renew() {
  const { guard } = onStellar();
  if (!guard) return;
  const { entries, latestLedger } = await openRpc(network).getLedgerEntries(new Contract(guard.home).getFootprint());
  if ((entries[0]?.liveUntilLedgerSeq ?? 0) - latestLedger > RENEW) return;
  await (await new Guard({ ...options, contractId: guard.home }).look({ asset: "XLM" })).signAndSend({ force: true });
}

/** The guard and the example of this version, if they are on Stellar. The file may have those of an earlier one. */
function onStellar() {
  const guard = saved.guard?.hash === hashWith(guardWasm, sources) ? saved.guard : undefined;
  const worth = guard && saved.worth?.hash === hashWith(worthWasm, guard.home) ? saved.worth : undefined;
  return { guard, worth };
}

/** Has the example read the price once, for a transaction to look at. */
async function readOnce(wait: number) {
  let { guard, worth } = onStellar();
  if (!guard) {
    const wasmHash = await uploadCode(network, owner, guardWasm);
    const made = await Guard.deploy({ sources }, { ...options, wasmHash });
    saved.guard = guard = { home: (await made.signAndSend()).result.options.contractId, hash: hashWith(guardWasm, sources) };
    save(homeFile, saved);
  }
  if (!worth) {
    const wasmHash = await uploadCode(network, owner, worthWasm);
    const made = await Worth.deploy({ guard: guard.home }, { ...options, wasmHash });
    saved.worth = worth = { home: (await made.signAndSend()).result.options.contractId, hash: hashWith(worthWasm, guard.home) };
    save(homeFile, saved);
  }
  if (worth.tx) return;
  const example = new Worth({ ...options, contractId: worth.home });
  let isTold = false;
  for (const end = Date.now() + wait; ; ) {
    const asked = await example.worth({ asset: "XLM", amount: 1000n * TOKEN });
    if (asked.result.isErr()) {
      const isOver = Date.now() >= end;
      // After a quick run the next one waits, and says so.
      if (isOver ? !values.quick : !isTold) {
        const { answers } = (await new Guard({ ...options, contractId: guard.home }).look({ asset: "XLM" })).result;
        const states = answers.map((a) => `${a.source.kind.tag} ${a.state.tag.toLowerCase()}`).join(", ");
        console.log(isOver ? `Oracle: the guard has no price for XLM now: ${states}. The next run asks again.`
          : `Oracle: waiting up to ${wait / 60_000} minutes for the guard to have a price for XLM. Ours comes with the session's commit to Stellar, which a council has to sign. Now: ${states}`);
        isTold = true;
      }
      if (isOver) return;
      await sleep(3000);
      continue;
    }
    // It changes nothing, so it would not be sent unless forced.
    const sent = await asked.signAndSend({ force: true });
    console.log(`Oracle: 1,000 XLM are worth ${Number(sent.result.unwrap()) / Number(TOKEN)} dollars to ${worth.home}`);
    worth.tx = sent.sendTransactionResponse!.hash;
    save(homeFile, saved);
    return;
  }
}

const isOn = await takeOver();
// The guard needs no session. While another has the prices, there is nothing here to wait for.
const later = (e: unknown) => console.warn(`Oracle: the guard or its example is not done. The next run tries again. The reason: ${reasonOf(e)}`);
await readOnce(isOn && !values.quick ? PRICE_MS : 0).catch(later);
await renew().catch(later);
if (!isGuarded) console.log("Oracle: there is one source here, ours, as this network has no other oracle. The guard compares it with others on testnet alone.");
mkdirSync(dirname(values.out), { recursive: true });
// The guard before still answers when a new one could not be made.
const said = JSON.stringify({ hub, home, guard: isGuarded ? saved.guard?.home : undefined, worth: onStellar().worth?.tx });
writeFileSync(values.out, said);
if (values.served && existsSync(values.served)) writeFileSync(join(values.served, "oracle.json"), said);
console.log(`Oracle: ${home} on Stellar, ${isOn ? `${here.app} on the session` : "not on this session"}`);
