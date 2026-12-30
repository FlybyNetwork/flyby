// Keeps the bank that takes the other side when nobody waits. What it does beside that, anyone may do.

import { randomBytes } from "node:crypto";
import { engineAddress, type Flyby, gas, lasting, NotTaken, refill, refusal, run, TOKEN } from "@flyby/sdk";
import { FlybyTasks } from "@flyby/sdk/bindings/flyby_tasks.ts";
import { Keypair } from "@stellar/stellar-sdk";
import { type Signs, silent } from "../../alive.ts";
import { load, save } from "../../saved.ts";
import { type ContractAddress, isThruputError, toBase58 } from "@thruputchain/client";
import { beganAt, past } from "../../past.ts";
import { fund as supply, isEnding } from "../../storage.ts";
import { Coinflip, coinflip } from "../src/coinflip.ts";
import { LOST_MS, lostAt, STAKES } from "../src/stakes.ts";

const { bank, fund, look, meet, giveBack, leave, count, save: send } = Coinflip.v0_1;
const { SeatEvent, TossEvent } = coinflip.v0_1;
/** It gets this much when it has less than `LOW`. The contract puts a tenth of the bank on one flip at most. */
export const PURSE = 2000n * TOKEN;
export const LOW = 1000n * TOKEN;
const FOREVER = 1n << 60n;
const LOOK_MS = 5000;
/** Seats are looked at for this many stakes at once. An answer has 1,024 bytes at most, and contract/tests/coinflip.rs says that it holds
 * these with both sides taken and a coin in the air. */
const STAKES_A_LOOK = 7;
/** As in contract/src/lib.rs. */
const SAVE_MS = 60_000;
const TIMER = 0n;
/** Later than this its timer doesn't run, and a call by anybody counts as a sign that the session is there. */
const DROPPED_MS = 10_000;
/** The session's clock and ours may differ by this. */
const SPARE_MS = 2000;
/** What a contract refuses is asked of it again after ever longer pauses, for almost three hours in all. */
const MOST_TRIES = 12;

interface Saved {
  stellar: string;
  engine: string;
  /** The deposit under way, so that a restart does not make a second one. */
  deposit?: string;
  /** The coin that may take its tokens. */
  app?: string;
  down?: Down;
  /** The same of contracts that `app` replaced, until nobody has a stake there. */
  old?: Down[];
}
/** Every coin that went up at `app` before `at` has come down, in the session's time, but for those in `up`, by player. The session can
 * let go of what it has on those before they land. */
interface Down {
  app: string;
  at: number;
  up?: string[];
  /** When the house first watched it, by its own clock, if it noted that. */
  since?: number;
  /** The house didn't see all that happened there, so a coin or a stake may be left that the house doesn't know of. */
  isUnseen?: true;
}

export async function startHouse(flyby: Flyby, app: string, file: string, report: (event: object) => void, signs: Signs = silent) {
  const seed = () => randomBytes(32).toString("hex");
  const saved = load<Saved>(file, () => ({ stellar: seed(), engine: seed() }));
  const store = () => save(file, saved);
  if (saved.down?.app !== app) {
    // What players left at one that this one replaced is seen to as well. This can also be one from before that is back.
    const was = saved.down ?? (saved.app ? { app: saved.app, at: 1 } : undefined);
    const all = [...(saved.old ?? []), ...(was ? [was] : [])];
    saved.old = all.filter((one) => one.app !== app);
    saved.down = all.find((one) => one.app === app) ?? { app, at: 0, since: Date.now() };
    store();
  }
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

  /** Fills the bank if it is low, unless nobody can bet against it any more, as no call takes that out again. */
  async function act() {
    if ((await bank.view({ ...at, args: undefined })).value >= LOW) return;
    const isOpen = async () => (await look.view({ ...at, args: { player: me, stakes: [] } })).value.is_open;
    if (!(await isOpen()) || (await isEnding(flyby))) return;
    await approve();
    await bring();
    // That can take minutes.
    if (!(await isOpen())) return;
    await run(wallet, fund.invocation(at.address, gas(), { amount: PURSE }), fund);
    report({ kind: "stocked", symbol: "XLM" });
  }

  /** What it sees to at this contract, and at each that it replaced: that every stake comes back. */
  function watch(one: Down) {
    const at = { client, address: engineAddress(one.app) };
    /** Until when the session's list of events goes, in its own time. */
    const listed = async () => beganAt(client, (await client.getEvents({ filters: [TossEvent.filter({ addresses: [at.address] })], limit: 1, start: { order: "descending", anchor: { kind: "atEnd" } } })).latestIndexedBlockHeight);

    /** Two who sat down on opposite sides in the same block have not seen each other. */
    async function match() {
      const { seats, is_open } = (await look.view({ ...at, args: { player: me, stakes: STAKES } })).value;
      let failed: unknown;
      for (const stake of is_open ? STAKES : []) {
        const [one, other] = seats.filter((seat) => seat.stake === stake);
        if (one && other && toBase58(one.player) !== toBase58(other.player)) await run(wallet, meet.invocation(at.address, gas(), { stake }), meet).catch((e) => { failed = e; });
      }
      if (failed) throw failed;
    }

    /** What was left there then waits until a player comes back or somebody calls. */
    function unseen(what: object) {
      report({ kind: "unseen", ...what });
      one.isUnseen = true;
      store();
    }

    /** Whether something can be missing if the session's oldest block began then: nobody came before there was a contract. */
    const isGap = (oldest: number) => oldest > (one.since ?? 0) - SPARE_MS;
    /** What this contract refused: how often, and when it is asked again. */
    const refused = new Map<string, { times: number; next: number }>();
    const isDue = (what: string) => performance.now() >= (refused.get(what)?.next ?? 0);
    /** Whether it is refused so far, and not left yet. */
    const isTrying = (what: string) => refused.has(what) && refused.get(what)!.next < Infinity;
    /** An older version may let only the players themselves take their stakes back. */
    function refuse(what: string, left: object) {
      const times = (refused.get(what)?.times ?? 0) + 1;
      refused.set(what, { times, next: times < MOST_TRIES ? performance.now() + LOOK_MS * 2 ** (times - 1) : Infinity });
      if (times === MOST_TRIES) report({ kind: "left", ...left });
    }

    let isEmptied = false, isShort = false, goneAt = 0, next = 0;
    const seats = { job: `seats of ${one.app}` };
    /** A stake can be any sum, not only those on the page. */
    const stakes = new Set(STAKES);
    /** Once the coin has gone home, gives those who still wait their stakes back, as nobody can come for them. Tells whether the last try went well. */
    async function empty() {
      const view = async (stakes: bigint[]) => (await look.view({ ...at, args: { player: me, stakes } })).value;
      if ((await view([])).is_open) return void (isEmptied = false, goneAt = next = 0, refused.delete("seats"));
      const now = performance.now();
      if (isEmptied || now < next || !isDue("seats")) return !isTrying("seats");
      // In the session's time, so if this computer's clock was ahead then, an earlier one is nearer.
      goneAt = Math.min(goneAt || Infinity, Date.now());
      const left: object[] = [];
      let failed: unknown, until = 0, oldest = 0n, isGone = false;
      // The stakes that it knows of don't wait for a list that doesn't answer.
      try {
        until = await listed();
        await past(client, [SeatEvent.filter({ addresses: [at.address] })], (e) => {
          const stake = SeatEvent.decode(e)?.fields.stake;
          if (stake) stakes.add(stake);
          return stake;
        }, () => false, Infinity, undefined, undefined, (block) => { oldest = block; });
        isGone = oldest > 0n && isGap(await beganAt(client, oldest));
      } catch (e) {
        failed = e;
      }
      const known = [...stakes];
      for (let i = 0; i < known.length; i += STAKES_A_LOOK) {
        const seats = await view(known.slice(i, i + STAKES_A_LOOK)).then((seen) => seen.seats, (e) => { failed = e; return []; });
        for (const { player, stake, heads } of seats) {
          await run(wallet, leave.invocation(at.address, gas(), { heads, stake }), leave).catch((e) => {
            failed = e;
            if (refusal(e)) left.push({ player: toBase58(player), stake: Number(stake) / Number(TOKEN), side: heads ? "heads" : "tails" });
          });
        }
      }
      const isAll = until > goneAt + SPARE_MS;
      if (isAll && isGone && !isShort) {
        isShort = true;
        unseen(seats);
      }
      if (left.length) refuse("seats", { ...seats, left });
      if (failed) throw failed;
      refused.delete("seats");
      // Once more after a minute, until the list has all from before it went home.
      isEmptied = isAll;
      next = now + LOST_MS;
    }

    /** Written down once a minute, and when another coin stays up or one of those landed. */
    let { at: down, up = [] } = one;
    const waiting = new Set(up);
    /** Players in the list whose coins may still land in time, and when their last one went up. */
    const tossed = new Map<string, number>();
    const job = `lost of ${one.app}`;
    /** Somebody else's call was first. */
    const isLate = (e: unknown) => e instanceof Error && e.message === "NotLost";
    const end = (name: string) => run(wallet, giveBack.invocation(at.address, gas(), { player: engineAddress(name) }), giveBack).catch((e) => {
      if (refusal(e) && !isLate(e)) refuse(name, { job, player: name });
      throw e;
    });
    /** Sees to the end of coins that didn't land in time, as the players may be gone. Tells whether the last tries went well. */
    async function giveUp() {
      const began = ({ at }: { at: bigint }) => Number(at / 1_000_000n);
      const late = Date.now() - LOST_MS - SPARE_MS;
      /** Notes those that the list tells of, and says until when it goes. */
      async function told() {
        let oldest = undefined as bigint | undefined, isUsed = false;
        const until = await listed();
        await past(client, [TossEvent.filter({ addresses: [at.address] })], (e) => {
          const flip = TossEvent.decode(e)?.fields.flip;
          isUsed ||= !!flip;
          if (flip && began(flip) >= down) {
            const name = toBase58(flip.player.address);
            tossed.set(name, Math.max(tossed.get(name) ?? 0, began(flip)));
          }
          return flip;
        }, (seen) => began(seen.at(-1)!) < down,
          // One that was away looks through all that the session still has since then. A new one leaves the oldest to their players.
          down ? Infinity : undefined, () => {
            // Other apps' events fill pages too, and a new contract has none before those.
            if (isUsed || !one.since) unseen({ kind: "cut", job });
          }, undefined, (block) => { oldest = block; });
        const from = down && oldest !== undefined ? await beganAt(client, oldest) : 0;
        // Both in the session's time, as `down` is. Coins from in between are left to their players.
        if (from > down && isGap(from)) {
          unseen({ job, from: down, until: from });
          down = from;
        }
        return until;
      }
      let failed: unknown;
      // The coins that it knows of don't wait for a list that doesn't answer.
      const until = await told().catch((e) => { failed = e; return 0; });
      for (const [name, at] of tossed) {
        if (at >= late) continue;
        tossed.delete(name);
        waiting.add(name);
      }
      for (const name of [...waiting]) {
        try {
          const { flip } = (await look.view({ ...at, args: { player: engineAddress(name), stakes: [] } })).value;
          // One that isn't due may be in the list from before the clock was set right, and the list of events no longer has it.
          if (!flip) waiting.delete(name);
          if (!flip || began(flip) >= late) {
            refused.delete(name);
            // It stays there after the call too, as that may only begin the hour in which somebody can open their secret.
          } else if (isDue(name) && Date.now() >= (await lostAt(flyby, at.address, flip)) + SPARE_MS) await end(name);
        } catch (e) {
          if (!isLate(e)) failed = e;
        }
      }
      [down, up] = [Math.max(down, Math.min(late, until)), [...waiting]];
      if (down - one.at > 60_000 || String(one.up ?? []) !== String(up)) {
        Object.assign(one, { at: down, up });
        store();
      }
      if (failed) throw failed;
      if (until < late) throw new Error("The session's list of events is behind");
      return ![...waiting].some(isTrying);
    }

    /** While the contract's timer is silent, the players' hours only go on if somebody calls every 30 seconds. */
    async function show() {
      if (!waiting.size) return;
      const { value: timer } = await FlybyTasks.v0_1.task.view({ client, address: engineAddress(status.tasks), args: { app: at.address, tag: TIMER } });
      // A coin from before this program has no such timer.
      if (!timer || Date.now() <= Number(timer.due / 1_000_000n) + DROPPED_MS + SPARE_MS) return;
      const { is_open } = (await look.view({ ...at, args: { player: me, stakes: [] } })).value;
      // Once the coin has gone home only a call for one in the air is taken.
      const calls = [...(is_open ? [() => run(wallet, send.invocation(at.address, gas()), send)] : []), ...[...waiting].filter(isDue).map((name) => () => end(name))];
      let failed: unknown;
      for (const call of calls) {
        try {
          return void (await call());
        } catch (e) {
          failed = e;
        }
      }
      if (failed && !isLate(failed)) throw failed;
    }

    /** Whether the coin is from before this program, whose count it cannot read. */
    let isOld = false, isTold = false, toldAt = -Infinity;
    /** Sends Stellar the flips since it was last sent the count, when no other lands to do it. Tells whether the last try went well. */
    async function tell() {
      if (isOld) {
        // Nothing is sent if there is nothing new.
        if (performance.now() - toldAt < SAVE_MS + SPARE_MS) return isTold;
        [toldAt, isTold] = [performance.now(), false];
      } else {
        const now = await count.view({ ...at, args: undefined }).then((got) => got.value, (e) => {
          isOld = isThruputError(e, "contractDecodeFailed");
          throw e;
        });
        if (!now || now.flips === now.sent || Date.now() - Number(now.saved) < SAVE_MS + SPARE_MS) return true;
      }
      if ((await look.view({ ...at, args: { player: me, stakes: [] } })).value.is_open) await run(wallet, send.invocation(at.address, gas()), send);
      return (isTold = true);
    }

    /** Whether it has gone home, and every coin that went up before that has landed. */
    const isOver = () => isEmptied && !one.isUnseen && !waiting.size && down > goneAt + SPARE_MS;
    return { match, empty, giveUp, show, tell, isOver };
  }

  const { match, empty, giveUp, show, tell } = watch(saved.down!);
  type Clock = { jobs: Record<string, () => Promise<unknown>>; isOver?: () => boolean };
  // Each of these has a clock of its own, as a deposit can take a while, and so can many coins.
  const clocks: Clock[] = [{ jobs: { bank: act, calls: () => supply(flyby, me), match, seats: empty, count: tell } }, { jobs: { lost: giveUp } }, { jobs: { signs: show } }];
  for (const one of saved.old ?? []) {
    // Without a mark all that the session still has counts, as nobody else looks there.
    one.at ||= 1;
    const { match, empty, giveUp, show, tell, isOver } = watch(one);
    const forget = async () => {
      if (!isOver()) return;
      saved.old = saved.old!.filter((other) => other !== one);
      store();
    };
    clocks.push({ jobs: { [`match of ${one.app}`]: match, [`seats of ${one.app}`]: empty, [`count of ${one.app}`]: tell, [`lost of ${one.app}`]: giveUp, forget }, isOver }, { jobs: { [`signs of ${one.app}`]: show }, isOver });
  }
  const timers: NodeJS.Timeout[] = [];
  /** Those that came by since the last sign of life, so that none that hangs hides behind the others. */
  const came = new Set<number>(), running = new Set(clocks.keys());
  let stopped = false;
  async function keep({ jobs, isOver }: Clock, clock: number) {
    for (const [job, work] of Object.entries(jobs)) {
      signs.went(job, await work().then((is) => is !== false, (e) => {
        report({ kind: "retrying", job, why: e instanceof Error ? e.message : String(e) });
        return false;
      }));
    }
    if (isOver?.()) {
      running.delete(clock);
      for (const job of Object.keys(jobs)) signs.over(job);
    }
    came.add(clock);
    if ([...running].every((one) => came.has(one))) {
      came.clear();
      signs.alive();
    }
    if (!stopped && running.has(clock)) timers[clock] = setTimeout(keep, LOOK_MS, { jobs, isOver }, clock);
  }
  const opened = Promise.all(clocks.map(keep));
  return Object.assign(() => {
    stopped = true;
    timers.forEach((timer) => clearTimeout(timer));
  }, { act, opened, bots: [toBase58(me)] });
}
