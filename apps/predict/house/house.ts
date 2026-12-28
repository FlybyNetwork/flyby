// A computer that bets on the smaller side of a round until both are equal, so that whoever is right gets double.

import { randomBytes } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { engineAddress, type Flyby, gas, lasting, NotTaken, refill, run, TOKEN } from "@flyby/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { load, save } from "../../saved.ts";
import { COVER, type Pair, reply } from "../src/bet.ts";
import { Predict } from "../src/predict.ts";

const { market, pots, stakeOf, result, stake, claim } = Predict.v0_1;
/** What it brings from Stellar when it has less than `COVER` left. */
const PURSE = 1000n * TOKEN;
const FOREVER = 1n << 60n;
/** Between two looks at its purse, as also one that fails may take from the faucet. */
const STOCK_MS = 60_000;
/** After a bet that failed. By then one that got in without an answer can be seen. */
const AGAIN_MS = 500;

interface Saved {
  stellar: string;
  engine: string;
  /** The deposit under way, so that a restart does not make a second one. */
  deposit?: string;
  /** The market that may take its tokens. */
  app?: string;
  /** What may still owe it something, also in a market that this one replaced. */
  stakes: { app: string; round: string }[];
}

/** Leaves its sign of life in the page's folder, and says in which file. */
export function sign(page: URL, word: { app: string; bot: string; at: number }) {
  const file = fileURLToPath(new URL("house.json", page));
  mkdirSync(page, { recursive: true });
  writeFileSync(`${file}.new`, JSON.stringify(word));
  renameSync(`${file}.new`, file);
  return file;
}

/** `alive` is told whenever it has looked at the open round, and covers what it can. */
export async function startHouse(flyby: Flyby, app: string, file: string, report: (event: object) => void, alive = () => {}) {
  const seed = () => randomBytes(32).toString("hex");
  const saved = load<Saved>(file, () => ({ stellar: seed(), engine: seed(), stakes: [] }));
  const store = () => save(file, saved);
  const { client, status } = flyby;
  const wallet = flyby.wallet(Buffer.from(saved.engine, "hex"));
  const owner = Keypair.fromRawEd25519Seed(Buffer.from(saved.stellar, "hex"));
  const me = wallet.account.address;
  const at = { client, address: engineAddress(app) };
  const { stellar, engine } = status.tokens[0]!;
  const coin = engineAddress(engine);

  async function approve() {
    if (saved.app === app) return;
    // One who was here before may need nothing more.
    await flyby.faucet(me, owner.publicKey()).catch((e) => {
      if (!(e instanceof NotTaken)) throw e;
    });
    await flyby.approve(wallet, coin, at.address, FOREVER);
    await lasting(flyby);
    saved.app = app;
    store();
  }

  async function fill() {
    if (!saved.deposit) {
      if ((await flyby.balance(coin, me)) >= COVER) return;
      await refill(status.network, owner.publicKey(), PURSE + 10n * TOKEN);
    }
    await flyby.deposit(owner, stellar, me, PURSE, {
      get: () => saved.deposit,
      set: (xdr) => {
        saved.deposit = xdr;
        store();
      },
    });
    // Not more than before: after a restart it may have been there already.
    for (const end = Date.now() + 90_000; (await flyby.balance(coin, me)) < COVER; await new Promise((done) => setTimeout(done, 500))) {
      if (Date.now() > end) throw new Error("The deposit did not arrive");
    }
    await lasting(flyby);
    saved.deposit = undefined;
    store();
    report({ kind: "stocked", symbol: "XLM" });
  }

  let last: Promise<unknown> = Promise.resolve();
  /** One call after another: two in one block would clash over the balance. */
  function inTurn<T>(call: () => Promise<T>) {
    const sent = last.then(call);
    last = sent.catch(() => {});
    return sent;
  }

  /** Whether nothing more can come of a stake. */
  async function done({ app: of, round }: Saved["stakes"][number], open: bigint) {
    const from = { client, address: engineAddress(of) };
    const args = { round: BigInt(round) };
    const over = !!(await result.view({ ...from, args })).value;
    const mine = (await stakeOf.view({ ...from, args: { ...args, player: me } })).value as Pair;
    // A round that nobody has a stake in never gets a result, and its own may have been refused.
    if (!mine[0] && !mine[1]) return over || args.round < open;
    if (!over) return false;
    // Also a lost one, for the contract to forget it.
    await inTurn(() => run(wallet, claim.invocation(from.address, gas(), args), claim));
    await lasting(flyby);
    return true;
  }

  async function collect() {
    const open = (await market.view({ ...at, args: undefined })).value?.open ?? 0n;
    for (const one of [...saved.stakes]) {
      try {
        if (!(await done(one, open))) continue;
        saved.stakes = saved.stakes.filter((other) => other !== one);
        store();
      } catch (e) {
        report({ kind: "retrying", job: `collect ${one.round}`, why: e instanceof Error ? e.message : String(e) });
      }
    }
  }

  async function cover() {
    const now = (await market.view({ ...at, args: undefined })).value;
    if (!now || saved.app !== app) return;
    const round = now.open;
    const [all, mine, balance] = await Promise.all([
      pots.view({ ...at, args: { round } }),
      stakeOf.view({ ...at, args: { round, player: me } }),
      flyby.balance(coin, me),
    ]);
    const mark = reply(all.value as Pair, mine.value as Pair, balance);
    if (!mark) return alive();
    // Kept before it is sent, as a stake nobody remembers is never claimed.
    if (!saved.stakes.some((one) => one.app === app && one.round === String(round))) saved.stakes.push({ app, round: String(round) });
    store();
    await inTurn(() => run(wallet, stake.invocation(at.address, gas(), { round, ...mark }), stake));
    alive();
  }

  /** Tries once more at once, as bets may have closed by the next look. */
  async function answer() {
    try {
      await cover();
    } catch (e) {
      report({ kind: "retrying", job: "answer", why: e instanceof Error ? e.message : String(e) });
      await new Promise((done) => setTimeout(done, AGAIN_MS));
      await cover();
    }
  }

  /** One thing after another, each by itself, so that one that fails keeps no other waiting. */
  async function all(...jobs: (() => Promise<void>)[]) {
    for (const job of jobs) {
      try {
        await job();
      } catch (e) {
        report({ kind: "retrying", job: job.name, why: e instanceof Error ? e.message : String(e) });
      }
    }
  }

  let stocked = 0;
  let isStocking = false;
  /** Beside the game, as Stellar can take minutes and it plays on with what it has. */
  async function stock() {
    if (isStocking || Date.now() - stocked < STOCK_MS) return;
    isStocking = true;
    stocked = Date.now();
    await all(approve);
    if (saved.app === app) await all(fill);
    isStocking = false;
    void act();
  }

  /** Does `job`, and once more if it was asked for meanwhile. */
  function over(job: () => Promise<void>) {
    let [busy, again] = [false, false];
    return async () => {
      if (busy) return void (again = true);
      busy = true;
      do {
        again = false;
        await all(job);
      } while (again);
      busy = false;
    };
  }
  // Players wait for an answer, and what is collected can take seconds to be safe.
  const [answers, collects] = [over(answer), over(collect)];
  async function act() {
    void stock();
    await Promise.all([answers(), collects()]);
  }
  const unfollow = flyby.follow({ contracts: [at.address], connected: act, take: () => void act() });
  const tick = setInterval(act, 15_000);
  const stop = () => {
    unfollow();
    clearInterval(tick);
  };
  return Object.assign(stop, { act, address: toBase58(me) });
}
