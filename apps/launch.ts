// Puts an app on Stellar and on a session: once per session, and again with --replace when its contracts change.
// Usage, in the app's folder: node deploy.ts [--gateway http://127.0.0.1:8787] [--dir data/dev] [--out public/app.json]
// It leaves no contract in which players still have something, unless --leave-open says so. One with bets takes no new ones from then on.
// With --stop, an app with bets takes no new ones, also after a restart, until --go-on or until it's replaced. Those that are open still end and are paid.
// With --keep-stellar, only the contract on the session is new, and the one on Stellar goes on with it. That also moves an app here from
// another session of the same hub, which then leaves it alone. Nothing else takes an app from another session. From then on --replace keeps the one
// on Stellar too, and it keeps one whose record is lent and comes home on its page only. --leave-open replaces those as well.

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { clientOptions, deploy, engineAddress, type Flyby, lasting, openFlyby, openHub, openRpc, type run, type StellarNetwork, toEngine, TOKEN, uploadCode } from "@flyby/sdk";
import { type contract, Keypair, xdr } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { instanceOf, recordOf } from "./lent.ts";
import { answersFor, bringHome, minutes } from "./recall.ts";
import { leftIn, type Owing } from "./owed.ts";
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
  /** Which session this is, and where a setup last reached it. */
  operator?: number;
  gateway?: string;
  /** Whether --keep-stellar kept the contract on Stellar. */
  kept?: boolean;
  /** Is to take no new bets, until it's told to go on. */
  stopped?: boolean;
  /** Nor while it waits to be replaced. */
  replacing?: boolean;
  /** Another session has the app since then, until this one takes it back with --keep-stellar. */
  moved?: number;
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
  /** Other contracts in contracts/stellar whose code the page opens copies of. */
  also?: string[];
  /** Tells the contract on Stellar where its records go, unless it hears that with each record. */
  join?: (home: Home, session: { operator: number; engine_app: Buffer }) => Made;
  /** The only record of its contract, which `join` lends to the session and `close` brings home. Without it the contract there takes no bets.
   * `rollback` takes it back from a session that is gone.
   * One without these is lent and brought home on its page. `hub` says where it is, for a contract that is told of a hub with each loan. */
  lends?: { key: string; close: (home: Home) => Made; rollback: (home: Home) => Made }
    | { key: string; close?: undefined; hub?: (network: StellarNetwork, home: string) => Promise<string | undefined> };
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

/** How long a session may take to let go of a record. */
const RELEASE_MS = 120_000;
/** In seconds, for a setup that waits for Stellar. */
const HELD_S = 600;

/** One setup at a time for each file, as the one that start.ts repeats would undo what an operator's does. The system lets go of it when
 * the process ends. */
async function hold(file: string) {
  // It would print each time that this part of Node.js is new.
  const { emitWarning } = process;
  process.emitWarning = () => {};
  const { DatabaseSync } = await import("node:sqlite").finally(() => { process.emitWarning = emitWarning; });
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const lock = new DatabaseSync(`${file}.lock`), BUSY = 5;
  for (let tries = 0; ; tries++) {
    try {
      lock.exec("BEGIN EXCLUSIVE");
      return () => lock.close();
    } catch (e) {
      const isBusy = (e as { errcode?: number }).errcode === BUSY;
      if (!isBusy || tries === HELD_S) {
        lock.close();
        throw isBusy ? new Error("Another setup of this app still runs. Run this again once it's over") : e;
      }
      if (!tries) console.log("Another setup of this app runs. This one waits for it");
      await sleep(1000);
    }
  }
}

export async function launch<Home, More>(given: App<Home, More>) {
  const held: (() => void)[] = [];
  await setUp(given, (free) => held.push(free)).finally(() => held.forEach((free) => free()));
}

async function setUp<Home, More>(given: App<Home, More>, keep: (free: () => void) => void) {
  const { stellar, engine, Home, initialize, owes, waysOut, also = [], join: joinSession } = given;
  const [lends, onPage] = given.lends?.close ? [given.lends, undefined] : [undefined, given.lends];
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
  keep(await hold(file));
  const saved = load<Saved>(file, () => ({ stellar: seed(), engine: seed() }));
  Object.assign(saved, { operator, gateway: flyby.url });
  const store = () => save(file, saved);
  const [takes, leaves] = [values["keep-stellar"], values["leave-open"]];
  const keeps = takes || (values.replace && !!saved.kept && !leaves);
  const [both, ofCode, ofWasm] = [hashOf(code, wasm), hashOf(code), hashOf(wasm)];
  if (saved.hash === both) saved.code = ofCode;
  if (values.stop && !(lends && saved.app)) fail(`${name} has no --stop: ${lends ? "nothing is deployed" : "it takes no bets"}`);
  if (ours && isStale(root, name)) {
    const why = `The contracts of ${name} were changed after they were built.`;
    if (values.replace || !saved.app) fail(`${why} ${build}`);
    console.log(`${why} The session goes on with the ones it has.`);
  }
  const wallet = flyby.wallet(Buffer.from(saved.engine, "hex"));
  let owner = Keypair.fromRawEd25519Seed(Buffer.from(saved.stellar, "hex"));

  /** Its record while the hub has it as lent. */
  const lent = async () => (await openHub(network, hub, owner).record({ app: saved.home!, key: Buffer.from(lends!.key) })).result;
  const contract = () => new Home({ ...clientOptions(network, owner), contractId: saved.home! });
  /** Whether a session is gone, as nobody answers where it said that it runs. One that said nothing had the hour to let go. */
  async function isGone(other: number) {
    if (other === operator) return false;
    for (let tries = 0; tries < 3; tries++) {
      if ((await answersFor(openHub(network, hub), other)) === other) return false;
      await sleep(2000);
    }
    return true;
  }
  /** Has its record brought home, also from another session if that is asked for. */
  const goHome = () => bringHome(network, {
    record: lent,
    // This throws if Stellar took it and it then failed.
    close: async (now) => {
      if (now.operator !== operator && !takes) throw new Error(`Another session took ${name} meanwhile`);
      return (await (await lends!.close(contract())).signAndSend()).result;
    },
    rollback: async () => (await (await lends!.rollback(contract())).signAndSend()).result,
    isGone,
  }, RELEASE_MS).catch((e: Error) => (console.error(e.message), 1));
  /** Why its record isn't home, and what to do. */
  async function away(left: number) {
    const now = await lent();
    return now && (await isGone(now.operator)) ? `The session that has its record doesn't answer. Run this again in ${minutes(left)} ${minutes(left) === 1 ? "minute" : "minutes"}, which takes it back`
      : "The session that has its record hasn't let go of it yet. Run this again in a minute";
  }
  const told = (at: string) => (existsSync(at) ? JSON.parse(readFileSync(at, "utf8")) : {}) as { network?: StellarNetwork; hub?: string; operator?: number; home?: string; app?: string; stopped?: boolean };
  const tell = (isOld: boolean, isShut: boolean) => {
    mkdirSync(dirname(values.out), { recursive: true });
    const served = join("../../dist", basename(process.cwd()), basename(values.out));
    // A page that is up was built with this one's contracts, so it hears of no others before it's built again.
    for (const at of [values.out, ...(told(served).app === saved.app ? [served] : [])]) writeFileSync(at, JSON.stringify({ network, hub, operator, tokens, home: saved.home, app: saved.app, waysOut: waysOut?.map((call) => toBase58(call.entrypoint)), ...(isOld && { old: true }), ...(isShut && { stopped: true }) }));
  };

  /** What players still have in the contract on a session, which may be another one. */
  async function leftOn(app: string, other?: number, gateway?: string) {
    if (other === operator) return leftIn(flyby, owes!, app);
    const said = other === undefined ? undefined : (await openHub(network, hub).url({ operator: other })).result;
    for (const url of [said, gateway]) {
      const there = url && (await openFlyby(url.replace(/\/+$/, ""), { background: true }).catch(() => undefined));
      if (there && there.status.hub === hub && (other ?? there.status.operator) === there.status.operator) return leftIn(there, owes!, app);
    }
    return "Nobody can tell what players still have there: its session doesn't answer";
  }
  const anew = `To deploy both contracts anew and leave what is there, run this in apps/${name}: node deploy.ts --replace --leave-open`;
  /** Whether the record that only its page brings home is lent, so that its contract stays. */
  async function isLentOnPage() {
    const page = told(values.out);
    const its = saved.home ? { network, hub, home: saved.home } : page;
    if (!onPage || !its.home || leaves) return false;
    const lent = await (async () => {
      const through = onPage.hub ? await onPage.hub(its.network!, its.home!) : its.hub;
      return through && recordOf({ network: its.network!, hub: through }, its.home!, Buffer.from(onPage.key));
    })().catch((e) => {
      if (saved.home) throw e;
      // The chain that an earlier session was on may be gone.
      console.warn(`Nobody can tell whether the record of ${its.home} is still lent: ${e}`);
    });
    if (!lent) return false;
    const said = `The record of ${its.home} is still on a session, so that contract stays. Bring the record home first, on its page, in the browser that lent it. ${anew}.`;
    if (takes || page.home !== its.home) fail(`${said} The page: npm run dev -w @flyby/${name}`);
    console.log(`${said} This is its page.`);
    return true;
  }
  const anyway = () => `To leave it to them there, run this in apps/${name}: node deploy.ts ${[...process.argv.slice(2), "--leave-open"].join(" ")}`;

  /** Moves the app here from the session that has it, with its contract on Stellar. */
  async function move(home: string) {
    // The one that has it, or had it last, comes first.
    const its = () => readdirSync(values.dir).filter((one) => /^app-\w+\.json$/.test(one)).map((one) => join(values.dir, one)).filter((one) => one !== file)
      .map((at) => ({ at, saved: JSON.parse(readFileSync(at, "utf8")) as Saved })).filter((one) => one.saved.home === home)
      .sort((a, b) => (b.saved.moved ?? Infinity) - (a.saved.moved ?? Infinity) || statSync(b.at).mtimeMs - statSync(a.at).mtimeMs);
    const others = its();
    if (!saved.home) {
      if (!others.length) fail(`No file in ${values.dir} has the key of ${home}`);
      Object.assign(saved, { stellar: others[0]!.saved.stellar, home });
      owner = Keypair.fromRawEd25519Seed(Buffer.from(saved.stellar, "hex"));
    }
    // Before it's asked for, so that no setup there takes it back. Not all of them may say so yet.
    const say = async (what: (now: Saved, i: number) => Partial<Saved>) => {
      for (const [i, { at }] of others.entries()) {
        const letGo = await hold(at);
        const now = JSON.parse(readFileSync(at, "utf8")) as Saved;
        if (now.home === home) save(at, { ...now, ...what(now, i) });
        letGo();
      }
    };
    await say((now, i) => ({ moved: now.moved ?? Date.now() - i }));
    // Only now, as a setup there may just have lent it.
    const [record, page] = [lends && (await lent()), told(values.out)];
    const by = (app?: string) => app && its().find((one) => one.saved.app === app)?.saved;
    const app = record ? toBase58(record.engine_app) : others.find((one) => one.saved.app)?.saved.app ?? (page.home === home ? page.app : undefined);
    const last = by(app) || undefined;
    // A stop goes along, whichever of them was told.
    saved.stopped ||= its().some((one) => one.saved.stopped);
    // Until all is done, so that this goes on here if it's refused.
    Object.assign(saved, { moved: saved.moved ?? Date.now() - others.length, kept: true });
    store();
    await isLentOnPage();
    const left = record ? await goHome() : 0;
    if (app && app !== saved.app) {
      const has = left ? `It may still take bets there. ${await away(left)}` : owes && (await leftOn(app, record?.operator ?? last?.operator ?? (page.app === app ? page.operator : undefined), last?.gateway));
      if (has && !leaves) fail(`Not moving ${name} here from ${app} on another session. ${has}.${left ? "" : ` ${lends ? "It takes no new bets there now. " : ""}Run this again once nothing is left.`} ${anyway()}`);
      if (has) console.log(`${has}.`);
      console.log(`What users left in ${app} on the session before stays there.`);
      (saved.before ??= []).push({ hash: last?.hash, home, app });
    }
    saved.moved = undefined;
    store();
    await say(() => ({ stopped: undefined }));
  }
  if (takes) {
    const page = told(values.out);
    const home = saved.home ?? page.home ?? fail(`${values.out} says which contract to keep on Stellar, and isn't there`);
    // Where a contract is joined, it was made for one hub.
    if (!saved.home && joinSession && page.hub !== hub) fail(`${home} on Stellar goes by the hub ${page.hub}, and this session by ${hub}. Without --keep-stellar both contracts are new`);
    const there = lends && saved.home ? await lent() : undefined;
    if (!saved.home || saved.moved || (there && there.operator !== operator)) await move(home);
    saved.kept = true;
    store();
  }
  const isAway = async () => !!saved.moved || (!!lends && !!saved.home && ((await lent())?.operator ?? operator) !== operator);
  if (values["go-on"] && (await isAway())) fail(`Another session has ${name} now, so it doesn't go on here. To take it back, run deploy.ts here with --keep-stellar`);
  if (values.stop || values["go-on"]) {
    Object.assign(saved, { stopped: values.stop, replacing: undefined });
    store();
  }

  const there = saved.home ? await onStellar(network, saved.home).catch((e) => {
    if (!saved.app || values.stop || values["go-on"] || (saved.hash !== both && (values.replace || keeps))) throw e;
    // Its page can start all the same.
    console.warn(`Stellar doesn't say what it has of ${saved.home}, so it stays as it was: ${e}`);
    return { wasm: saved.hash === both ? ofWasm : undefined, keeps: undefined };
  }) : undefined;
  const isSilent = !!there && !there.keeps;
  /** The contract on Stellar goes on with a new one on the session. Also after a try that ended before there was one. */
  const stays = keeps || (!!saved.home && !saved.app && !values.replace);
  const isNew = saved.code === ofCode && (stays || there?.wasm === ofWasm);
  const old = !isNew && saved.app && `${saved.home} on Stellar and ${saved.app} on the session`;
  const [oldApp, isLeft] = [saved.app, !!old && !values.replace && !keeps];
  const isOld = isLeft || (stays && there?.wasm !== ofWasm);
  if (isLeft) {
    console.log(`The contracts have changed. Still using ${old}, since they may hold what users left there. Add --replace${saved.kept ? " --leave-open" : ""} to deploy the new ones, or --keep-stellar for a new one on the session only.`);
  } else if (!isNew) {
    if (await isLentOnPage()) return;
    if (old) {
      let has: string | undefined, left = 0;
      if (lends) {
        // Written down, so that a setup meanwhile doesn't open it again.
        saved.replacing = true;
        store();
        const record = await lent();
        // On another session it takes its bets with another contract.
        if (record && (record.operator === operator || takes)) left = await goHome();
        if (left) has = `It may still take bets. ${await away(left)}`;
      }
      has ??= owes && (await leftIn(flyby, owes, oldApp!));
      if (has && !leaves) {
        tell(true, !!lends && !left);
        const next = left ? "" : ` ${lends ? "It takes no new bets now. Run this again once those have ended, or with --go-on instead of --replace to let new ones in again" : "Wait until nothing is left"}.`;
        fail(`Not replacing ${old}. ${has}.${next} ${anyway()}`);
      }
      if (has) console.log(`${has}.`);
      console.log(`Replacing ${keeps ? `${saved.app} on the session` : old}. What users left there stays there.`);
      (saved.before ??= []).push({ hash: saved.hash, home: saved.home, app: saved.app });
      Object.assign(saved, { replacing: undefined, ...(!keeps && { stopped: values.stop, moved: undefined }) });
    }
    Object.assign(saved, { code: ofCode, hash: isOld ? ofCode : both, home: stays ? saved.home : undefined, app: undefined, kept: stays && saved.kept });
    store();
  }
  if (!isLeft && (isOld || (stays && !isNew))) console.log(`${saved.home} stays on Stellar${isOld ? ", with its older code" : ""}. ${anew}`);
  if (!saved.app) console.log(`Deploying ${name} to the session${saved.home ? "" : " and Stellar"}, which takes about 20 seconds`);
  if (!saved.funded) {
    await flyby.faucet(wallet.account.address, saved.home ? undefined : owner.publicKey());
    await lasting(flyby);
    saved.funded = true;
    store();
  }
  // Each contract it deploys takes 10 of its tokens along.
  await topUp(flyby, wallet.account.address);
  if (!saved.home) {
    const wasmHash = await uploadCode(network, owner, wasm);
    const args = { hub, owner: owner.publicKey() };
    const options = { ...clientOptions(network, owner), wasmHash };
    const made = await (given.deploy ? given.deploy(args, options) : given.Home.deploy({ ...args, ...((await given.made?.(network, owner)) as More) }, options));
    saved.home = ((await made.signAndSend()).result as contract.Client).options.contractId;
    store();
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
    store();
  }
  // One caller can make a contract store about 300 tokens' worth in an hour.
  await topUp(flyby, engineAddress(saved.app), 400n * TOKEN);
  const session = { operator, engine_app: Buffer.from(engineAddress(saved.app)) };
  const hand = async () => void (await (await joinSession!(contract(), session)).signAndSend()).result;
  let isShut = false, trouble: string | undefined;
  if (isSilent) {
    const page = told(values.out);
    isShut = page.app === saved.app && !!page.stopped;
  } else if (lends) {
    const record = await lent(), isOurs = record?.operator === operator;
    const isIts = isOurs && Buffer.from(record.engine_app).equals(session.engine_app), isHere = isIts && !record.rollback_from;
    if (record && !isOurs && !record.rollback_from && !takes) saved.moved ??= Date.now();
    if (saved.moved || saved.stopped || saved.replacing) {
      const left = isOurs && (values.stop || !saved.moved) ? await goHome() : 0;
      isShut = !left && !(saved.moved && isOurs && !values.stop);
      if (left) trouble = `${name} was asked to stop, but bets may still be taken. ${await away(left)}`;
      else if (saved.moved) console.log(`Another session has ${name} now, and this one leaves it there. To take it back, run deploy.ts here with --keep-stellar`);
      else console.log(`${name} takes no new bets, until deploy.ts is run with --go-on`);
    } else if (!isHere) {
      // It was asked back, or another contract on a session has it. Until it's home it can't be lent again.
      const left = flyby.status.closing ? 1 : record ? await goHome() : 0;
      if (!left) await hand();
      else console.log(`${name} can't go on here: ${flyby.status.closing ? "this session is about to end" : `${await away(left)}`}`);
      isShut = !!left && !isIts;
    }
  } else if (joinSession && saved.moved) {
    console.log(`Another session has ${name} now, and this one leaves it there. To take it back, run deploy.ts here with --keep-stellar`);
  } else if (joinSession && !there?.keeps?.includes(sessionOf(operator, session.engine_app as Uint8Array as ContractAddress))) await hand();

  for (const one of isSilent ? [] : also) {
    const wasm = readFileSync(new URL(`contracts/stellar/${one}.wasm`, root));
    const code = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: createHash("sha256").update(wasm).digest() }));
    if (!(await openRpc(network).getLedgerEntries(code)).entries.length) await uploadCode(network, owner, wasm);
  }
  store();
  tell(isOld, isShut);
  // Those can't be closed, so somebody may have used the old one meanwhile.
  const since = old && !isLeft && owes && !lends ? await leftIn(flyby, owes, oldApp!) : undefined;
  if (since) console.log(`In ${oldApp}, which was just replaced: ${since}`);
  console.log(`Contracts: ${saved.home} on Stellar, ${saved.app} on the session`);
  if (trouble) (values.stop ? fail : console.log)(trouble);
}
