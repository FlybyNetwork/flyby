// Fills the bank that takes the other side of every bet, and settles the bets whose timer did not come.

import { randomBytes } from "node:crypto";
import { engineAddress, type Flyby, gas, lasting, NotTaken, refill, refusal, run, TOKEN } from "@flyby/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { type Signs, silent } from "../../alive.ts";
import { load, save } from "../../saved.ts";
import { fund as supply, isEnding } from "../../storage.ts";
import { beganAt, past } from "../../past.ts";
import { predict, Predict } from "../src/predict.ts";
import { Predict as Rounds } from "../src/rounds.ts";

const { bank, fund, look, settle } = Predict.v0_1;
const { BetEvent, SettleEvent } = predict.v0_1;
const { market, result, stakeOf, claim } = Rounds.v0_1;
/** The bank gets this much when it has less than `LOW` on no bet. The contract puts a tenth of that on one bet at most.
 * As much as this program brought when it still bet, so that a deposit it had under way is ended here. */
export const PURSE = 1000n * TOKEN;
export const LOW = 2000n * TOKEN;
/** So often an hour at most, as its XLM comes from Friendbot, which every app here needs. */
export const MOST = 10;
const HOUR_MS = 3_600_000;
const FOREVER = 1n << 60n;
const LOOK_MS = 5000;
/** After a filling that failed, as also one that fails may take from the faucet. */
const AGAIN_MS = 60_000;
/** A bet still open so long after its end is settled here. By then the feed's history has decided it, whoever settles it. */
export const OVERDUE_MS = 10_000;

interface Saved {
  stellar: string;
  engine: string;
  /** The deposit under way, so that a restart does not make a second one. */
  deposit?: string;
  /** The market that may take its tokens. */
  app?: string;
  /** No bet of this market from before this block is open. `at` is when that was read, if none was open at all. */
  since?: { app: string; block: string; at?: number };
  /** When it filled the bank in the last hour. */
  fills?: number[];
  /** What it had on rounds, in the market before this one. */
  stakes: { app: string; round: string }[];
}

export async function startHouse(flyby: Flyby, app: string, file: string, report: (event: object) => void, signs: Signs = silent) {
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

  async function bring() {
    if (!saved.deposit) {
      if ((await flyby.balance(coin, me)) >= PURSE) return;
      await refill(status.network, owner.publicKey(), PURSE + 10n * TOKEN);
    }
    await flyby.deposit(owner, stellar, me, PURSE, {
      get: () => saved.deposit,
      set: (xdr) => {
        saved.deposit = xdr;
        store();
      },
    });
    for (const end = performance.now() + 90_000; (await flyby.balance(coin, me)) < PURSE; await new Promise((done) => setTimeout(done, 500))) {
      if (performance.now() > end) throw new Error("The deposit did not arrive");
    }
    await lasting(flyby);
    saved.deposit = undefined;
    store();
  }

  // The waits between tries go by a clock that nobody sets, or one that was ahead and is set right would hold them up for as long.
  let [told, next] = [0, 0], filling: Promise<void> | undefined;
  // One from later than now was noted by a clock that was wrong, and would count for as long.
  const lately = (now = Date.now()) => (saved.fills ?? []).filter((time) => time <= now && time > now - HOUR_MS);
  const isOpen = async () => (await look.view({ ...at, args: { player: me, after: 0n } })).value.is_open;
  async function fill() {
    await approve();
    await bring();
    // That can take minutes.
    if (!(await isOpen())) return;
    // Before it is sent, as it may land without an answer.
    const now = Date.now();
    saved.fills = [...lately(), now];
    store();
    await run(wallet, fund.invocation(at.address, gas(), { amount: PURSE }), fund).catch((e) => {
      if (e instanceof NotTaken || refusal(e)) saved.fills = saved.fills!.filter((time) => time !== now);
      store();
      throw e;
    });
    next = 0;
    report({ kind: "stocked", symbol: "XLM" });
  }

  /** Has the bank filled if it is low, as such a bank turns bets away. Tells whether it has enough. */
  async function act() {
    if (filling) return false;
    // Also while the bank is full, or those that a wrong clock noted for later would count once their time comes.
    const kept = lately();
    if (kept.length < (saved.fills?.length ?? 0)) {
      saved.fills = kept;
      store();
    }
    const { value: free } = await bank.view({ ...at, args: undefined }).catch((e: Error) => {
      throw e.message.includes("unknown selector") ? new Error("This market still has the contract with rounds, whose bets nobody covers any more. Run deploy.ts with --replace", { cause: e }) : e;
    });
    if (free >= LOW) return true;
    // Nobody can bet against it any more, and no call takes it out again.
    if (!(await isOpen()) || (await isEnding(flyby))) return true;
    const fills = lately();
    if (fills.length >= MOST) {
      if (told !== fills[0]) report({ kind: "holding back", why: `It filled the bank ${MOST} times in an hour`, until: new Date((told = fills[0]!) + HOUR_MS).toISOString() });
      return false;
    }
    if (performance.now() < next) return false;
    next = performance.now() + AGAIN_MS;
    // Beside the other jobs, as Stellar can take minutes.
    filling = fill().catch(retrying("bank")).finally(() => { filling = undefined; });
    return false;
  }

  const retrying = (job: string) => (e: unknown) => report({ kind: "retrying", job, why: e instanceof Error ? e.message : String(e) });

  /** Collects its own stake on a round of the market before, if that can be done yet. */
  async function claimOne(one: Saved["stakes"][number]) {
    const from = { client, address: engineAddress(one.app) }, args = { round: BigInt(one.round) };
    const there = (await market.view({ ...from, args: undefined })).value;
    const [up, down] = (await stakeOf.view({ ...from, args: { ...args, player: me } })).value;
    const isOver = !!(await result.view({ ...from, args })).value;
    if (up || down) {
      // The timer has yet to end it.
      if (!isOver) return;
      await run(wallet, claim.invocation(from.address, gas(), args), claim);
      await lasting(flyby);
    } else if (!isOver && there && args.round >= there.open) {
      // A stake on it may still come.
      return;
    }
    saved.stakes = saved.stakes.filter((other) => other !== one);
    store();
  }

  /** So that what is left there is only players'. */
  async function collect() {
    let isWell = true;
    for (const one of saved.stakes) await claimOne(one).catch((e) => (retrying(`collect ${one.round}`)(e), isWell = false));
    return isWell;
  }

  /** The open bets by id, with the block each is from, when it is overdue, when it's tried next and whether that failed before, and up to where the market's events were read. */
  const open = new Map<bigint, { block: bigint; due: number; next: number; isStuck?: boolean }>();
  let read = saved.since?.app === app ? BigInt(saved.since.block) - 1n : -1n, wroteAt = -Infinity;
  /** When it last read all there was. */
  let looked = saved.since?.at ?? 0;

  /** Reads which bets began and ended since the last look. After a failure it reads the same ones again. */
  async function follow() {
    const now = Date.now();
    let oldest = undefined as bigint | undefined;
    const news = await past(client, [BetEvent, SettleEvent].map((kind) => kind.filter({ addresses: [at.address] })), (event, block) => {
      const [begun, ended] = [BetEvent.decode(event), SettleEvent.decode(event)];
      return begun ? { block, begun: begun.fields.bet } : ended ? { block, ended: ended.fields.bet } : undefined;
    }, (seen) => seen.at(-1)!.block <= read, Infinity, undefined, undefined, (block) => { oldest = block; });
    // In a quiet market the block that it was to go on from can be gone, and nothing missed.
    if (read >= 0n && oldest !== undefined && oldest > read + 1n && (await beganAt(client, oldest)) > looked) report({ kind: "unseen", from: Number(read + 1n), until: Number(oldest) });
    for (const { block, begun, ended } of news.filter((one) => one.block > read).reverse()) {
      if (begun) open.set(begun.id, { block, due: Number(begun.ends) + OVERDUE_MS, next: 0 });
      if (ended) open.delete(ended.id);
    }
    if (news[0] && news[0].block > read) read = news[0].block;
    looked = now;
    // An older one only makes the next start read more.
    if (read < 0n || performance.now() - wroteAt < AGAIN_MS) return;
    wroteAt = performance.now();
    // With a bet open, the next start has to read more than what came since.
    saved.since = { app, block: String([...open.values()].reduce((first, one) => (one.block < first ? one.block : first), read)), at: open.size ? undefined : looked };
    store();
  }

  /** Settles what is overdue. A player whose bet had no timer would else settle only what they won. */
  async function end() {
    await follow();
    // A bet's end is a time of day, so this has to be one.
    const now = Date.now(), began = performance.now();
    const due = [...open].filter(([, one]) => one.due <= now && one.next <= began).sort(([, a], [, b]) => a.next - b.next || a.due - b.due);
    for (const [id, one] of due) {
      // The bank is looked after in between, however many there are.
      if (performance.now() - began >= LOOK_MS) break;
      one.next = performance.now() + AGAIN_MS;
      await run(wallet, settle.invocation(at.address, gas(), { id }), settle).then(
        () => {
          open.delete(id);
          report({ kind: "settled", bet: String(id) });
        },
        (e: Error) => {
          // Somebody else was quicker.
          if (e.message === "NoBet") open.delete(id);
          else {
            one.isStuck = true;
            retrying(`settle ${id}`)(e);
          }
        },
      );
    }
    return ![...open.values()].some(({ isStuck }) => isStuck);
  }

  const jobs = { bank: act, calls: () => supply(flyby, me).then(() => true), collect, settle: end };
  let timer: NodeJS.Timeout | undefined, stopped = false;
  async function keep() {
    for (const [job, work] of Object.entries(jobs)) {
      signs.went(job, await work().catch((e) => (retrying(job)(e), false)));
    }
    signs.alive();
    if (!stopped) timer = setTimeout(keep, LOOK_MS);
  }
  const opened = keep().then(() => filling);
  return Object.assign(() => {
    stopped = true;
    clearTimeout(timer);
  }, { opened });
}
