// Puts an app on Stellar and on a session: once per session, and again with --replace when its contracts change.
// Usage, in the app's folder: node deploy.ts [--gateway http://127.0.0.1:8787] [--dir data/dev] [--out public/app.json]
// Without --leave-open, --replace doesn't replace a contract on Stellar that --keep-stellar kept, or one whose record is lent and only comes home on
// its page.
// With --keep-stellar, only the contract on the session is new, also on another session of the same hub, and the one on Stellar goes on with it.

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { clientOptions, deploy, engineAddress, type Flyby, lasting, openFlyby, type run, type StellarNetwork, toEngine, TOKEN, uploadCode } from "@flyby/sdk";
import { type contract, Keypair, xdr } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { instanceOf, recordOf } from "./lent.ts";
import { load, save, topUp } from "./saved.ts";
import { isStale } from "./stale.ts";

interface Saved {
  stellar: string;
  engine: string;
  /** Of both contracts that are deployed, or of the one on the session if the other stayed and is an older one. */
  hash?: string;
  /** Of the one on the session. Files from before have only `hash`. */
  code?: string;
  funded?: boolean;
  home?: string;
  app?: string;
  /** Whether --keep-stellar kept the contract on Stellar. */
  kept?: boolean;
}

/** What a contract on the session is told about where it runs. */
export interface Place {
  port: ContractAddress;
  tasks: ContractAddress;
  random: ContractAddress;
  /** XLM on the session, and its price. */
  xlm: ContractAddress;
  feed: ContractAddress;
  /** Another of its tokens. */
  token: (symbol: string) => ContractAddress;
  /** The app's contract on Stellar. */
  home: ReturnType<typeof toEngine>;
}

type Options = ReturnType<typeof clientOptions> & { wasmHash: Uint8Array };
type Made = Promise<contract.AssembledTransaction<unknown>>;

/** Our own contracts' constructors take these two. One with other arguments, or none, says in `deploy` how it's made. */
interface Taken {
  hub: string;
  owner: string;
}
type Maker<Home, More> =
  /** `made` is what else its contract on Stellar is made with. */
  | { Home: { new (options: contract.ClientOptions): Home; deploy(args: Taken & More, options: Options): Made }; made?: (network: StellarNetwork, owner: Keypair) => Promise<More>; deploy?: undefined }
  | { Home: new (options: contract.ClientOptions) => Home; deploy(args: Taken, options: Options): Made };

export type App<Home, More = unknown> = Maker<Home, More> & {
  /** Its name in contracts/stellar, without the ending, and its file in contracts/engine. */
  stellar: string;
  engine: string;
  initialize: (at: ContractAddress, place: Place) => Parameters<typeof run>[1];
  /** Calls of its contract on the session that bring players' money out. They go on while the session is nearly out of room. */
  waysOut?: { entrypoint: Uint8Array }[];
  /** Tells the contract on Stellar where its records go, unless it hears that with each record. */
  join?: (home: Home, session: { operator: number; engine_app: Buffer }) => Made;
  /** The only record of its contract. `close` brings it home, or without it only the page of whoever lent it does. `hub` is where it is lent, for a
   * contract that is told of one with each loan. */
  lends?: { key: string; close?: (home: Home) => Made; hub?: (network: StellarNetwork, home: string) => Promise<string | undefined> };
};

const seed = () => randomBytes(32).toString("hex");

const hashOf = (...parts: Buffer[]) => createHash("sha256").update(Buffer.concat(parts)).digest("hex");

/** What Stellar has of a contract: the hash of its code, and what it keeps for all of its records. Nothing if it isn't there any more. */
async function onStellar(network: StellarNetwork, home: string) {
  const held = await instanceOf(network, home);
  return held && {
    wasm: held.executable.type === "contractExecutableWasm" ? xdr.encodeBytes(held.executable.wasmHash.toBytes(), "hex") : undefined,
    keeps: held.storage?.map(({ val }) => val.toXdr("base64")) ?? [],
  };
}
/** As our contracts' `set_session` keeps it. One that keeps it in another way is told at each start. */
const sessionOf = (operator: number, app: ContractAddress) => xdr.ScVal.scvVec([xdr.ScVal.scvU32(operator), xdr.ScVal.scvBytes(app)]).toXdr("base64");

const root = new URL("..", import.meta.url);
function fail(why: string): never {
  console.error(why);
  process.exit(1);
}

export async function launch<Home, More>(given: App<Home, More>) {
  const { stellar, engine, Home, initialize, waysOut, join: joinSession, lends } = given;
  const { values } = parseArgs({
    options: {
      gateway: { type: "string", default: "http://127.0.0.1:8787" },
      dir: { type: "string", default: "data/dev" },
      out: { type: "string", default: "public/app.json" },
      replace: { type: "boolean", default: false },
      "keep-stellar": { type: "boolean", default: false },
      "leave-open": { type: "boolean", default: false },
    },
  });
  const files = [`contracts/engine/${engine}`, `contracts/stellar/${stellar}.wasm`].map((path) => new URL(path, root));
  const name = engine.replace(".rv32a", "");
  const ours = existsSync(new URL(`apps/${name}/contract`, root));
  const build = `Build them first: npm run contracts${ours ? ` -- ${name}` : ""}`;
  if (!files.every((file) => existsSync(file))) fail(`The contracts of ${name} are not built. ${build}`);
  const [code, wasm] = files.map((file) => readFileSync(file)) as [Buffer, Buffer];

  const flyby = await openFlyby(values.gateway, { background: true }).catch((e) => {
    if ((e as { cause?: { code?: string } }).cause?.code !== "ECONNREFUSED") throw e;
    return fail(`No session answers at ${values.gateway}. Start one in another terminal and leave it running: npm start`);
  });
  const { network, hub, operator, port, tasks, random, tokens, feeds } = flyby.status;
  const file = join(values.dir, `app-${port}.json`);
  const saved = load<Saved>(file, () => ({ stellar: seed(), engine: seed() }));
  const [both, ofCode, ofWasm] = [hashOf(code, wasm), hashOf(code), hashOf(wasm)];
  if (saved.hash === both && !saved.code) save(file, Object.assign(saved, { code: ofCode }));
  const isPurpose = values["leave-open"];
  const keeps = values["keep-stellar"] || (values.replace && !!saved.kept && !isPurpose);
  /** What the page is made for by now, maybe on another session. */
  const page = existsSync(values.out) ? JSON.parse(readFileSync(values.out, "utf8")) : undefined;
  if (keeps && !saved.home) {
    const before = page ?? fail(`${values.out} says which contract to keep on Stellar, and isn't there`);
    // Where a contract is joined, it was made for one hub.
    if (joinSession && before.hub !== hub) fail(`${before.home} on Stellar goes by the hub ${before.hub}, and this session by ${hub}. Without --keep-stellar both contracts are new`);
    const its = readdirSync(values.dir).filter((name) => /^app-\w+\.json$/.test(name)).map((name) => JSON.parse(readFileSync(join(values.dir, name), "utf8")) as Saved).find(({ home }) => home === before.home);
    if (!its) fail(`No file in ${values.dir} has the key of ${before.home}`);
    Object.assign(saved, { stellar: its.stellar, home: its.home });
    save(file, saved);
  }
  // Also if it's refused below, so that --replace doesn't undo what was meant.
  if (values["keep-stellar"]) save(file, Object.assign(saved, { kept: true }));
  if (ours && isStale(root, name)) {
    const why = `The contracts of ${name} were changed after they were built.`;
    if (values.replace || !saved.app) fail(`${why} ${build}`);
    console.log(`${why} The session goes on with the ones it has.`);
  }
  const owner = Keypair.fromRawEd25519Seed(Buffer.from(saved.stellar, "hex"));
  const wallet = flyby.wallet(Buffer.from(saved.engine, "hex"));

  const there = saved.home ? await onStellar(network, saved.home).catch((e) => {
    if (!saved.app || (saved.hash !== both && (values.replace || keeps))) throw e;
    // Its page can start all the same.
    console.warn(`Stellar doesn't say what it has of ${saved.home}, so it stays as it was: ${e}`);
    return { wasm: saved.hash === both ? ofWasm : undefined, keeps: undefined };
  }) : undefined;
  /** The contract on Stellar goes on with a new one on the session. Also after a try that ended before there was one. */
  const stays = keeps || (!!saved.home && !saved.app && !values.replace);
  const isNew = saved.code === ofCode && (stays || there?.wasm === ofWasm);
  const old = !isNew && saved.app && `${saved.home} on Stellar and ${saved.app} on the session`;
  const isLeft = !!old && !values.replace && !keeps;
  const isOld = isLeft || (stays && there?.wasm !== ofWasm);
  const ANEW = `To deploy both contracts anew and leave what is there, run this in apps/${name}: node deploy.ts --replace --leave-open`;
  if (isLeft) {
    console.log(`The contracts have changed. Still using ${old}, since they may hold what users left there. Add --replace${saved.kept ? " --leave-open" : ""} to deploy the new ones, or --keep-stellar for a new one on the session only.`);
  } else {
    if (!isNew) {
      const its = saved.home ? { network, hub, home: saved.home } : page;
      if (lends && its && (stays || !lends.close) && !isPurpose) {
        const lent = await (async () => {
          const through = lends.hub ? await lends.hub(its.network, its.home) : its.hub;
          return through && recordOf({ network: its.network, hub: through }, its.home, new TextEncoder().encode(lends.key));
        })().catch((e) => {
          if (saved.home) throw e;
          // The chain that an earlier session was on may be gone.
          console.warn(`Nobody can tell whether the record of ${its.home} is still lent: ${e}`);
        });
        const way = lends.close ? `as the owner of that contract, whose key is in ${file}` : "on its page, in the browser that lent it";
        const said = `The record of ${its.home} is still on a session, so that contract stays. Bring the record home first, ${way}. ${ANEW}`;
        if (lent && (lends.close || values["keep-stellar"] || page?.home !== its.home)) fail(lends.close ? said : `${said}. The page: npm run dev -w @flyby/${name}`);
        if (lent) return console.log(`${said}. This is its page.`);
      }
      if (old) console.log(`Replacing ${stays ? `${saved.app} on the session` : old}. What users left there stays there.`);
      Object.assign(saved, { code: ofCode, hash: isOld ? ofCode : both, home: stays ? saved.home : undefined, app: undefined, kept: stays && saved.kept });
      save(file, saved);
    }
    if (isOld || (stays && !isNew)) console.log(`${saved.home} stays on Stellar${isOld ? ", with its older code" : ""}. ${ANEW}`);
  }
  if (!saved.app) console.log(`Deploying ${name} to the session${saved.home ? "" : " and Stellar"}, which takes about 20 seconds`);
  if (!saved.funded) {
    await flyby.faucet(wallet.account.address, saved.home ? undefined : owner.publicKey());
    await lasting(flyby);
    saved.funded = true;
    save(file, saved);
  }
  // Each contract it deploys takes 10 of its tokens along.
  await topUp(flyby, wallet.account.address);
  if (!saved.home) {
    const wasmHash = await uploadCode(network, owner, wasm);
    const args = { hub, owner: owner.publicKey() };
    const options = { ...clientOptions(network, owner), wasmHash };
    const made = await (given.deploy ? given.deploy(args, options) : given.Home.deploy({ ...args, ...((await given.made?.(network, owner)) as More) }, options));
    saved.home = ((await made.signAndSend()).result as contract.Client).options.contractId;
    save(file, saved);
  }
  if (!saved.app) {
    const place = {
      port: engineAddress(port),
      tasks: engineAddress(tasks),
      random: engineAddress(random),
      xlm: engineAddress(tokens[0]!.engine),
      feed: engineAddress(feeds[0]!.engine),
      token: (symbol: string) => {
        const found = tokens.find((token) => token.symbol === symbol);
        return found ? engineAddress(found.engine) : fail(`This session has no ${symbol}`);
      },
      home: toEngine(saved.home),
    };
    const app = await deploy(wallet, code, 10n * TOKEN, (at) => initialize(at, place));
    await lasting(flyby);
    saved.app = toBase58(app);
    save(file, saved);
  }
  // One caller can make a contract store about 300 tokens' worth in an hour.
  await topUp(flyby, engineAddress(saved.app), 400n * TOKEN);
  const home = new Home({ ...clientOptions(network, owner), contractId: saved.home });
  if (joinSession && !(there && !there.keeps) && !(lends ? await flyby.record(saved.home, new TextEncoder().encode(lends.key)) : there?.keeps?.includes(sessionOf(operator, engineAddress(saved.app))))) {
    const tx = await joinSession(home, { operator, engine_app: Buffer.from(engineAddress(saved.app)) });
    // This throws if Stellar took the transaction and it then failed.
    void (await tx.signAndSend()).result;
  }

  mkdirSync(dirname(values.out), { recursive: true });
  writeFileSync(values.out, JSON.stringify({ network, hub, operator, home: saved.home, app: saved.app, waysOut: waysOut?.map((call) => toBase58(call.entrypoint)), ...(isOld && { old: true }) }));
  console.log(`Contracts: ${saved.home} on Stellar, ${saved.app} on the session`);
}
