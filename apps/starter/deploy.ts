// Puts the app on Stellar and on a session: once per session, and again when its contracts change.
// Usage: node deploy.ts [--gateway http://127.0.0.1:8787] [--dir data/dev] [--out public/app.json]

import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { clientOptions, deploy, engineAddress, gas, openFlyby, toEngine, TOKEN } from "@flyby/sdk";
import { Counter } from "@flyby/sdk/bindings/flyby_counter.ts";
import { Client as StellarCounter } from "@flyby/sdk/bindings/stellar/counter/index.js";
import { Keypair } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { lasting, load, save, topUp } from "../saved.ts";
import { uploadCode } from "../../gateway/src/stellar.ts";

const code = readFileSync(new URL("../../contracts/engine/flyby_counter.rv32a", import.meta.url));
const wasm = readFileSync(new URL("../../contracts/stellar/flyby_counter.wasm", import.meta.url));
const { values } = parseArgs({
  options: {
    gateway: { type: "string", default: "http://127.0.0.1:8787" },
    dir: { type: "string", default: "data/dev" },
    out: { type: "string", default: "public/app.json" },
  },
});

interface Saved {
  stellar: string;
  engine: string;
  /** Of the contracts that are deployed. */
  hash?: string;
  funded?: boolean;
  home?: string;
  app?: string;
  joined?: boolean;
}

const seed = () => randomBytes(32).toString("hex");

const flyby = await openFlyby(values.gateway, { background: true });
const { network, hub, operator, port, tasks, random } = flyby.status;
const file = join(values.dir, `app-${port}.json`);
const saved = load<Saved>(file, () => ({ stellar: seed(), engine: seed() }));
const owner = Keypair.fromRawEd25519Seed(Buffer.from(saved.stellar, "hex"));
const wallet = flyby.wallet(Buffer.from(saved.engine, "hex"));

const hash = createHash("sha256").update(code).update(wasm).digest("hex");
if (saved.hash !== hash) {
  Object.assign(saved, { hash, home: undefined, app: undefined, joined: undefined });
  save(file, saved);
}
if (!saved.funded) {
  await flyby.faucet(wallet.account.address, owner.publicKey());
  await lasting(flyby);
  saved.funded = true;
  save(file, saved);
}
if (!saved.home) {
  const wasmHash = await uploadCode(network, owner, "flyby_counter");
  const made = await StellarCounter.deploy(
    { hub, owner: owner.publicKey() },
    { ...clientOptions(network, owner), wasmHash },
  );
  saved.home = (await made.signAndSend()).result.options.contractId;
  save(file, saved);
}
if (!saved.app) {
  const config = {
    port: engineAddress(port),
    home: toEngine(saved.home),
    tasks: engineAddress(tasks),
    random: engineAddress(random),
  };
  const app = await deploy(wallet, code, 50n * TOKEN, (at) =>
    Counter.v0_1.initialize.invocation(at, gas(), { config }),
  );
  await lasting(flyby);
  saved.app = toBase58(app);
  save(file, saved);
}
await topUp(flyby, engineAddress(saved.app));
if (!saved.joined) {
  const home = new StellarCounter({ ...clientOptions(network, owner), contractId: saved.home });
  const tx = await home.set_session({ operator, engine_app: engineAddress(saved.app) });
  await tx.signAndSend();
  saved.joined = true;
  save(file, saved);
}

mkdirSync(dirname(values.out), { recursive: true });
writeFileSync(values.out, JSON.stringify({ home: saved.home, app: saved.app }));
console.log(`Contracts: ${saved.home} on Stellar, ${saved.app} on the session`);
