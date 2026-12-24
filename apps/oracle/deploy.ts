// Puts the oracle on Stellar and its prices on a session: once per session, and again when its contracts change.
// Usage: node deploy.ts [--gateway http://127.0.0.1:8787] [--dir data/dev] [--out ../../site/public/oracle.json]

import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { clientOptions, deploy, engineAddress, gas, openFlyby, openHub, run, toEngine, TOKEN } from "@flyby/sdk";
import { Oracle } from "./src/oracle.ts";
import { Client as StellarOracle } from "@flyby/sdk/bindings/stellar/oracle/index.js";
import { Keypair } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { lasting, load, save, topUp } from "../saved.ts";
import { uploadCode } from "../../gateway/src/stellar.ts";

const code = readFileSync(new URL("../../contracts/engine/oracle.rv32a", import.meta.url));
const wasm = readFileSync(new URL("../../contracts/stellar/flyby_oracle.wasm", import.meta.url));
const { values } = parseArgs({
  options: {
    gateway: { type: "string", default: "http://127.0.0.1:8787" },
    dir: { type: "string", default: "data/dev" },
    out: { type: "string", default: "../../site/public/oracle.json" },
  },
});

interface Saved {
  stellar: string;
  engine: string;
  /** Of the contracts that are deployed. */
  hash?: string;
  funded?: boolean;
  home?: string;
  /** The prices `home` was made for, which `app` has to have too. */
  feeds?: string[];
  app?: string;
}

const seed = () => randomBytes(32).toString("hex");

const flyby = await openFlyby(values.gateway, { background: true });
const { network, hub, operator, port, tasks, feeds } = flyby.status;
const file = join(values.dir, `oracle-${port}.json`);
const saved = load<Saved>(file, () => ({ stellar: seed(), engine: seed() }));
const owner = Keypair.fromRawEd25519Seed(Buffer.from(saved.stellar, "hex"));
const wallet = flyby.wallet(Buffer.from(saved.engine, "hex"));

const hash = createHash("sha256").update(code).update(wasm).digest("hex");
const open = async (home: string) =>
  (await openHub(network, hub, owner).record({ app: home, key: Buffer.from("prices") })).result;
const onStellar = (contractId: string) => new StellarOracle({ ...clientOptions(network, owner), contractId });

if (saved.hash !== hash) {
  // The old one would go on posting, and nobody would know its address.
  if (saved.home && (await open(saved.home))) await (await onStellar(saved.home).close()).signAndSend();
  Object.assign(saved, { hash, home: undefined, app: undefined });
  save(file, saved);
}
if (!saved.funded) {
  await flyby.faucet(wallet.account.address, owner.publicKey());
  await lasting(flyby);
  saved.funded = true;
  save(file, saved);
}
/** What the contract on Stellar says all its prices are in. */
const inDollars = feeds.filter((feed) => (saved.home && saved.feeds ? saved.feeds.includes(feed.name) : feed.name.endsWith("/USD")));
// Each contract it deploys takes 50 of its tokens along.
await topUp(flyby, wallet.account.address);
if (!saved.home) {
  const wasmHash = await uploadCode(network, owner, "flyby_oracle");
  const made = await StellarOracle.deploy(
    { hub, owner: owner.publicKey(), assets: inDollars.map((feed) => feed.name.split("/")[0]!) },
    { ...clientOptions(network, owner), wasmHash },
  );
  saved.home = (await made.signAndSend()).result.options.contractId;
  saved.feeds = inDollars.map((feed) => feed.name);
  save(file, saved);
}
if (!saved.app) {
  const config = {
    port: engineAddress(port),
    home: toEngine(saved.home),
    tasks: engineAddress(tasks),
    feeds: inDollars.map((feed) => engineAddress(feed.engine)),
  };
  const app = await deploy(wallet, code, 50n * TOKEN, (at) =>
    Oracle.v0_1.initialize.invocation(at, gas(), { config }),
  );
  await lasting(flyby);
  saved.app = toBase58(app);
  save(file, saved);
}
await topUp(flyby, engineAddress(saved.app));
const record = await open(saved.home);
if (record) {
  // Ran out of storage while it was off, say. Not here yet is fine too.
  const { wake } = Oracle.v0_1;
  await run(wallet, wake.invocation(engineAddress(saved.app), gas(), { delegation: record.delegation }), wake).catch(console.warn);
} else {
  const tx = await onStellar(saved.home).open({ operator, engine_app: engineAddress(saved.app) });
  await tx.signAndSend();
}

mkdirSync(dirname(values.out), { recursive: true });
writeFileSync(values.out, JSON.stringify({ home: saved.home }));
console.log(`Oracle: ${saved.home} on Stellar, ${saved.app} on the session`);
