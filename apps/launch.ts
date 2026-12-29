// Puts an app on Stellar and on a session: once per session, and again with --replace when its contracts change.
// Usage, in the app's folder: node deploy.ts [--gateway http://127.0.0.1:8787] [--dir data/dev] [--out public/app.json]
// It replaces no contract in which players still have something, unless --leave-open says so. One with bets takes no new ones from then on.
// With --stop, an app with bets takes no new ones, also after a restart, until --go-on or until it's replaced. Those that are open still end and are paid.
// With --keep-stellar, only the contract on the session is new, also on another session of the same hub, and the one on Stellar goes on with it.

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { clientOptions, deploy, engineAddress, type Flyby, lasting, openFlyby, openHub, type run, type StellarNetwork, toEngine, TOKEN, uploadCode } from "@flyby/sdk";
import { type contract, Keypair } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { leftIn, type Owing } from "./owed.ts";
import { load, save, topUp } from "./saved.ts";
import { isStale } from "./stale.ts";

interface Saved {
  stellar: string;
  engine: string;
  /** Of the contracts that are deployed. */
  hash?: string;
  funded?: boolean;
  home?: string;
  app?: string;
  joined?: boolean;
  /** Takes no new bets, until it's told to go on. */
  stopped?: boolean;
  /** The contracts that were replaced, where someone may still have something. */
  before?: { hash?: string; home?: string; app?: string }[];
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
  /** What players have in it: owes.ts beside its deploy.ts. Without this it holds no money, and is replaced unasked. */
  owes?: Owing;
  /** Calls of its contract on the session that bring players' money out. They go on while the session is nearly out of room. */
  waysOut?: { entrypoint: Uint8Array }[];
  /** Tells the contract on Stellar where its records go, unless it hears that with each record. */
  join?: (home: Home, session: { operator: number; engine_app: Buffer }) => Made;
  /** The only record of its contract, which `join` lends to the session and `close` brings home. Without it the contract there takes no bets. */
  lends?: { key: string; close: (home: Home) => Made };
};

const seed = () => randomBytes(32).toString("hex");

const root = new URL("..", import.meta.url);
function fail(why: string): never {
  console.error(why);
  process.exit(1);
}

export async function launch<Home, More>(given: App<Home, More>) {
  const { stellar, engine, Home, initialize, owes, waysOut, join: joinSession, lends } = given;
  const { values } = parseArgs({
    options: {
      gateway: { type: "string", default: "http://127.0.0.1:8787" },
      dir: { type: "string", default: "data/dev" },
      out: { type: "string", default: "public/app.json" },
      replace: { type: "boolean", default: false },
      "keep-stellar": { type: "boolean", default: false },
      "leave-open": { type: "boolean", default: false },
      stop: { type: "boolean", default: false },
      "go-on": { type: "boolean", default: false },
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
  if (values.stop && !(lends && saved.app)) fail(`${name} has no --stop: ${lends ? "nothing is deployed" : "it takes no bets"}`);
  if (values.stop || values["go-on"]) {
    saved.stopped = values.stop;
    save(file, saved);
  }
  const keeps = values["keep-stellar"];
  if (keeps && !saved.home) {
    const before = existsSync(values.out) ? JSON.parse(readFileSync(values.out, "utf8")) : fail(`${values.out} says which contract to keep on Stellar, and isn't there`);
    // Where a contract is joined, it was made for one hub.
    if (joinSession && before.hub !== hub) fail(`${before.home} on Stellar goes by the hub ${before.hub}, and this session by ${hub}. Without --keep-stellar both contracts are new`);
    const its = readdirSync(values.dir).filter((name) => /^app-\w+\.json$/.test(name)).map((name) => JSON.parse(readFileSync(join(values.dir, name), "utf8")) as Saved).find(({ home }) => home === before.home);
    if (!its) fail(`No file in ${values.dir} has the key of ${before.home}`);
    Object.assign(saved, { stellar: its.stellar, home: its.home });
    if (its.app) {
      (saved.before ??= []).push({ hash: its.hash, home: its.home, app: its.app });
      console.log(`What users left in ${its.app} on the session before stays there.`);
    }
    save(file, saved);
  }
  if (ours && isStale(root, name)) {
    const why = `The contracts of ${name} were changed after they were built.`;
    if (values.replace || !saved.app) fail(`${why} ${build}`);
    console.log(`${why} The session goes on with the ones it has.`);
  }
  const owner = Keypair.fromRawEd25519Seed(Buffer.from(saved.stellar, "hex"));
  const wallet = flyby.wallet(Buffer.from(saved.engine, "hex"));

  /** Its record while the hub has it as lent. */
  const lent = async () => (await openHub(network, hub, owner).record({ app: saved.home!, key: Buffer.from(lends!.key) })).result;
  const contract = () => new Home({ ...clientOptions(network, owner), contractId: saved.home! });
  /** Asks for its record, unless it's on its way already. That fails if a commit with more in it lands between the estimate and the call. */
  async function close() {
    for (let left = 2; ; left--) {
      const record = await lent();
      if (!record || record.rollback_from) return;
      try {
        return void (await (await lends!.close(contract())).signAndSend()).result;
      } catch (e) {
        if (!left) throw e;
        await sleep(5000);
      }
    }
  }
  /** Whether its record came home. The session lets go of it within moments. */
  async function cameHome() {
    for (let i = 0; await lent(); i++) {
      if (i === 60) return false;
      await sleep(2000);
    }
    return true;
  }
  const tell = (isOld: boolean) => {
    mkdirSync(dirname(values.out), { recursive: true });
    writeFileSync(values.out, JSON.stringify({ network, hub, operator, home: saved.home, app: saved.app, waysOut: waysOut?.map((call) => toBase58(call.entrypoint)), ...(isOld && { old: true }), ...(saved.stopped && { stopped: true }) }));
  };

  const hash = createHash("sha256").update(code).update(wasm).digest("hex");
  const old = saved.hash !== hash && saved.app && `${saved.home} on Stellar and ${saved.app} on the session`;
  const [oldApp, stays] = [saved.app, !!old && !values.replace && !keeps];
  if (stays) {
    console.log(`The contracts have changed. Still using ${old}, since they may hold what users left there. Add --replace to deploy the new ones, or --keep-stellar for a new one on the session only.`);
  } else if (saved.hash !== hash) {
    if (old) {
      const leaves = values["leave-open"];
      let has: string | undefined;
      let next = lends ? "It takes no new bets now. Run this again once those have ended, or with --go-on instead of --replace to let new ones in again" : "Wait until nothing is left";
      if (lends) {
        // Written down, so that a setup meanwhile doesn't open it again.
        saved.stopped = true;
        save(file, saved);
        const isClosed = await close().then(cameHome).catch((e: Error) => (console.error(e.message), false));
        if (!isClosed) [has, next] = ["It may still take bets, as its record didn't come home", "Run this again in a minute"];
      }
      has ??= owes && !leaves ? await leftIn(flyby, owes, oldApp!) : undefined;
      if (has && !leaves) {
        tell(true);
        fail(`Not replacing ${old}. ${has}. ${next}. To leave it to them there, run this in apps/${name}: node deploy.ts ${[...process.argv.slice(2), "--leave-open"].join(" ")}`);
      }
      if (has) console.log(has);
      console.log(`Replacing ${keeps ? `${saved.app} on the session` : old}. What users left there stays there.`);
      (saved.before ??= []).push({ hash: saved.hash, home: saved.home, app: saved.app });
      saved.stopped = values.stop;
    }
    Object.assign(saved, { hash, home: keeps ? saved.home : undefined, app: undefined, joined: undefined });
    save(file, saved);
  }
  if (!saved.app) console.log(`Deploying ${name} to the session${keeps ? "" : " and Stellar"}, which takes about 20 seconds`);
  if (!saved.funded) {
    await flyby.faucet(wallet.account.address, keeps ? undefined : owner.publicKey());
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
  const session = { operator, engine_app: Buffer.from(engineAddress(saved.app)) };
  const hand = async () => void (await (await joinSession!(contract(), session)).signAndSend()).result;
  if (lends) {
    const record = await lent();
    const isHere = record && !record.rollback_from && record.operator === operator && Buffer.from(record.engine_app).equals(session.engine_app);
    if (saved.stopped) {
      await close();
      console.log(`${name} takes no new bets, until deploy.ts is run with --go-on`);
    } else if (!isHere && !(flyby.status.closing && (!record || record.rollback_from))) {
      // It was asked back, or another contract on a session has it. Until it's home it can't be lent again.
      await close();
      if (await cameHome()) await hand();
      else console.log(`${name} takes no bets yet, as its record is still on its way home. Run this again in a minute`);
    }
  } else if (joinSession && !saved.joined) {
    await hand();
    saved.joined = true;
    save(file, saved);
  }

  tell(stays);
  // Those can't be closed, so somebody may have used the old one meanwhile.
  const since = old && !stays && owes && !lends && !values["leave-open"] ? await leftIn(flyby, owes, oldApp!) : undefined;
  if (since) console.log(`In ${oldApp}, which was just replaced: ${since}`);
  console.log(`Contracts: ${saved.home} on Stellar, ${saved.app} on the session`);
}
