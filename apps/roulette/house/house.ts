// Keeps the table's bank, and plays at it as three computers, so that nobody sits there alone. What it does for a round
// that is stuck, anyone may do.

import { randomBytes, randomInt } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { engineAddress, type Flyby, gas, lasting, NoAnswer, refusal, run } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { whole } from "../../../gateway/src/whole.ts";
import { type Signs, silent } from "../../alive.ts";
import { sessionClock } from "../../clock.ts";
import { faucetOf, load, save } from "../../saved.ts";
import { fund as supply, isEnding, STORAGE } from "../../storage.ts";
import { beganAt, past } from "../../past.ts";
import { dollarOf } from "../../tapline/src/market.ts";
import { Roulette, roulette } from "../src/roulette.ts";
import { BETS_MS, CLEAR_MS, closes, DOLLAR, endsAt, inUnits, LOST_MS, ROUND_MS, roundAt, SPOTS } from "../src/table.ts";

const { table, ball, bank, betsOf, fund, bet, spin, collect, clear, void: giveBack } = Roulette.v0_1;
const { BallEvent, BetEvent } = roulette.v0_1;
/** As in contract/src/lib.rs. */
const [WAITING, , LANDED, VOID] = [0n, 1n, 2n, 3n];
/** A bank of 98,000 has room for 20 players with the most on the same spot, as contract/src/lib.rs counts it. Between these
 * two it has that also after a run of bad luck. */
export const POOL = 120_000n * DOLLAR;
const LOW = 100_000n * DOLLAR;
/** The bank is filled by this much at a time, as the faucet may be slow. It is enough to open a round. */
const PART = 5_000n * DOLLAR;
/** A computer gets new dollars when it has less than this. */
const PURSE = 100n * DOLLAR;
/** What the faucet keeps for others. */
const SPARE = 100_000n * DOLLAR;
const FOREVER = 1n << 60n;
/** Between two looks at the bank and the purses, as also one that fails may take from the faucet. */
const STOCK_MS = 60_000;
/** The timer throws the ball at once. If it has not by now, it will not. */
const LATE_MS = 1500;
/** After a stop it first looks after this many rounds: a bit more than the hour that a ball may wait for a ledger. */
const LOOK_BACK = 220;
/** Between two looks at the table it clears this many of those, of the older ones and of those set aside. */
const A_TURN = 5;
/** A round that couldn't be cleared is tried again after this long. */
export const AGAIN_MS = 60_000;
/** With so many of them it isn't the rounds, so it goes no further back until some are cleared. */
const MOST_ASIDE = 100;
/** A table that refuses to clear a round, or gives no answer, is asked again after ever longer pauses, for about four hours in all. */
const MOST_TRIES = 8;
/** After so many calls of a round that got no answer it is the next one's turn, as each can take 20 seconds. */
const MOST_MISSES = 2;
/** Bets that it clears in one call, and pages of a round's bets that it reads. */
const PER_CALL = 50;
const MOST_PAGES = 1000;
/** No bet is sent when less than this is left. */
const SPARE_MS = 500;

interface Left {
  app: string;
  round: number;
  /** Not all its bets could be read, and trying again won't change that. Players can still collect. */
  isUnseen?: true;
}

interface Saved {
  bank: string;
  players: string[];
  /** The table that may take their dollars. */
  app?: string;
  /** The one that `next` and `clear` are about. */
  at?: string;
  /** All rounds before this one are over. */
  next?: number;
  /** And what players left on those before this one is cleared, except on the next two. */
  clear?: number;
  /** Rounds from before each long stop, and of tables that this one replaced: `to` is the one after the last. While such a table still
   * takes bets, `isOpen`, that goes on. */
  old?: { app: string; from: number; to: number; isOpen?: true }[];
  /** Rounds that aren't cleared yet. */
  aside?: Left[];
  /** What may still have to be collected, also at a table that this one replaced. */
  bets: { app: string; round: number; player: number }[];
}

/** A computer's bets on a round: small ones, on two or three spots. A number pays 36 times the bet, so those are smaller. */
export function choose() {
  const spots = new Set<number>();
  for (const many = randomInt(2, 4); spots.size < many; ) spots.add(randomInt(SPOTS));
  return [...spots].map((spot) => {
    const chips = spot <= 36 ? [0.1, 0.5, 1] : [0.5, 1, 2, 5];
    return { spot: BigInt(spot), amount: inUnits(chips[randomInt(chips.length)]!) };
  });
}

/** While `isAlone` its computers place no new bets, but every round with a bet is still looked after. */
export async function startHouse(flyby: Flyby, app: string, file: string, report: (event: object) => void, isAlone = () => false, signs: Signs = silent) {
  const seed = () => randomBytes(32).toString("hex");
  let failures = 0;
  const saved = load<Saved>(file, () => ({ bank: seed(), players: [seed(), seed(), seed()], bets: [] }));
  const store = () => save(file, saved);
  // An older version noted only the rounds, and they were those of its own table.
  const its = saved.app ?? app;
  saved.old = saved.old?.map((one) => (Array.isArray(one) ? { app: its, from: one[0], to: one[1] } : one));
  saved.aside = saved.aside?.map((one) => (typeof one === "number" ? { app: its, round: one } : one));
  const { client } = flyby;
  // Rounds go by the session's time, which this computer's clock can be far from.
  const clock = sessionClock();
  const hear = async () => clock.heard(BigInt(await beganAt(client, (await client.getChainTip()).blockHeight)) * 1_000_000n);
  await hear().catch((e) => failed("time", e));
  const current = () => roundAt(clock.now()).round;
  /** Of a round in the file, as a wrong clock can have noted one that is yet to come: then nobody knows how far it got, and it looks back. */
  const known = (round: number) => (round > current() + 1 ? current() - LOOK_BACK : round);
  const since = current() - LOOK_BACK;
  const was = saved.at ?? saved.app;
  if (was && was !== app) {
    // What is left at a table that this one replaced is seen to as well.
    const from = saved.clear ?? since;
    (saved.old ??= []).push({ app: was, from, to: from, isOpen: true });
    // It can also be one from before that is back.
    const back = saved.old.find((range) => range.app === app && range.isOpen);
    saved.old = saved.old.filter((range) => range !== back);
    saved.clear = back?.from;
    saved.next = undefined;
  }
  saved.at = app;
  // Before the first bet, as rounds from before that are never looked at.
  saved.clear ??= since;
  store();
  const [owner, ...players] = [saved.bank, ...saved.players].map((key) => flyby.wallet(Buffer.from(key, "hex"))) as [Wallet, ...Wallet[]];
  const at = { client, address: engineAddress(app) };
  const coin = engineAddress(dollarOf(flyby).engine);
  const faucet = faucetOf(flyby);
  function failed(job: string, e: unknown) {
    failures++;
    report({ kind: "retrying", job, why: e instanceof Error ? e.message : String(e) });
  }
  const banked = async () => (await bank.view({ ...at, args: undefined })).value;
  let stopped = false;

  /** Has the faucet give dollars until `who` holds `least`. What an earlier try was given counts. */
  async function draw(who: ContractAddress, least: bigint) {
    let held = await flyby.balance(coin, who);
    for (let empty = 0; held < least; ) {
      if ((await flyby.balance(coin, faucet)) < SPARE) throw new Error("The faucet has few TESTUSD left");
      await flyby.faucet(who, undefined, STORAGE);
      const now = await flyby.balance(coin, who);
      // It may answer without dollars while it waits for more itself.
      if (now > held) empty = 0;
      else if (++empty === 10) throw new Error("The faucet gives no TESTUSD");
      else await sleep(1000);
      held = now;
    }
  }

  async function approve() {
    if (saved.app === app) return;
    for (const wallet of [owner, ...players]) await flyby.approve(wallet, coin, at.address, FOREVER);
    await lasting(flyby);
    saved.app = app;
    store();
  }

  const isHere = async () => !!(await table.view({ ...at, args: undefined })).value;
  /** Whether no bet is open, so that the bank has back all it set aside. */
  let isQuiet = false;
  async function fill() {
    const held = await banked();
    if (held >= LOW || (held && !isQuiet)) return;
    if (await isEnding(flyby)) return;
    for (let short = POOL - held; short > 0n; ) {
      const amount = short < PART ? short : PART;
      // Once the table went home, nobody could take it out again. It can go at any time, and the faucet can take minutes.
      if (!(await isHere()) || stopped) return;
      await draw(owner.account.address, amount);
      if (!(await isHere()) || stopped) return;
      await run(owner, fund.invocation(at.address, gas(), { amount }), fund);
      await lasting(flyby);
      short -= amount;
      report({ kind: "stocked", bank: Number((POOL - short) / DOLLAR) });
    }
  }

  let stocked = -Infinity;
  let isStocking = false;
  /** Beside the game, which goes on with what there is. */
  async function stock() {
    if (isStocking || performance.now() - stocked < STOCK_MS) return;
    isStocking = true;
    stocked = performance.now();
    try {
      for (const { account } of [owner, ...players]) await supply(flyby, account.address);
      for (const { account } of players) await draw(account.address, PURSE);
      await approve();
      await fill();
      signs.went("stock", true);
    } catch (e) {
      signs.went("stock", false);
      failed("stock", e);
    }
    isStocking = false;
  }

  const ballOf = async (address: ContractAddress, round: number) => (await ball.view({ client, address, args: { round: BigInt(round) } })).value?.stage;

  /** Whether a round is over at a table. One that is stuck is helped along. */
  async function isOver(of: string, round: number) {
    const address = engineAddress(of);
    const args = { round: BigInt(round) };
    const stage = await ballOf(address, round);
    if (stage === undefined || stage === LANDED || stage === VOID) return true;
    const late = clock.now() - closes(round);
    const help = late > LOST_MS && clock.now() > await endsAt(flyby, address, round) ? giveBack : late > LATE_MS && stage === WAITING ? spin : undefined;
    if (help) await run(owner, help.invocation(address, gas(), args), help);
    return false;
  }

  /** Looks after every round at this table, whoever bet on it. Like the next two it tells whether all went well. */
  async function watch() {
    const last = Math.floor((clock.now() - BETS_MS - LATE_MS) / ROUND_MS);
    let stuck: number | undefined, isWell = true;
    for (let round = Math.max(known(saved.next ?? 0), last - LOOK_BACK); round <= last; round++) {
      const over = await isOver(app, round).catch((e) => (failed(`end ${round}`, e), isWell = false));
      if (!over) stuck ??= round;
    }
    saved.next = stuck ?? last + 1;
    const { round, isOpen } = roundAt(clock.now());
    isQuiet = stuck === undefined && round === last && !isOpen;
    return isWell;
  }

  /** When it last tried a round that is set aside. */
  const tried = new Map<string, number>();
  /** Those that it couldn't clear the last time it tried, as something failed. */
  const failing = new Set<string>();
  /** The players on a round whose last call got no answer, the latest last. They come after the others and alone, or those would wait too. */
  const unheard = new Map<string, Set<string>>();
  /** How often not all of one could be cleared. */
  const refusals = new Map<string, number>();
  const nameOf = (one: Left) => `${one.app}/${one.round}`;
  const jobOf = (one: Left) => `clear ${one.round}${one.app === app ? "" : ` of ${one.app}`}`;
  /** Pays and deletes what players left on rounds that are over, as the table pays for its storage until then. */
  async function tidy() {
    const newest = Math.floor((clock.now() - BETS_MS - CLEAR_MS - LATE_MS) / ROUND_MS), recent = newest - LOOK_BACK;
    const before = JSON.stringify([saved.clear, saved.old, saved.aside]);
    const from = known(saved.clear!);
    const old = (saved.old ??= []), aside = () => saved.aside ?? [];
    for (const range of old) [range.from, range.to] = [known(range.from), Math.min(range.to, current() + 1)];
    if (from < recent) old.push({ app, from, to: recent });
    saved.clear = Math.max(from, recent);
    /** Others write the file at any time, so what it is past and what it sets aside change together. */
    async function attempt(one: Left, pass = () => {}) {
      failing.delete(nameOf(one));
      const job = jobOf(one);
      let left: Left | undefined = one;
      try {
        if ((await isOver(one.app, one.round)) && one.round <= newest) left = (await clearUp(one)) ? undefined : { ...one, isUnseen: true };
      } catch (e) {
        failed(job, e);
        failing.add(nameOf(one));
      }
      if (left?.isUnseen) report({ kind: "unseen", job });
      else if (left && refusals.get(nameOf(one)) === MOST_TRIES) failing.delete(nameOf(one));
      pass();
      // At the end, for those behind it to have their turn first.
      saved.aside = [...aside().filter((other) => nameOf(other) !== nameOf(one)), ...(left ? [left] : [])];
      if (left) tried.set(nameOf(one), performance.now());
      else [tried, refusals, unheard].forEach((map) => map.delete(nameOf(one)));
    }
    let isWell = true;
    for (const range of old) {
      if (!range.isOpen || range.to > newest) continue;
      const address = engineAddress(range.app);
      const isHere = await table.view({ client, address, args: undefined }).then(({ value }) => !!value, (e) => (failed(`look at ${range.app}`, e), isWell = false, true));
      range.to = newest + 1;
      if (isHere) continue;
      // Somebody may have bet up to now.
      range.to = current() + 1;
      delete range.isOpen;
    }
    const again = () => aside().filter((one) => !one.isUnseen && (refusals.get(nameOf(one)) ?? 0) < MOST_TRIES);
    for (let i = 0; i < A_TURN && saved.clear <= newest && !stopped; i++) await attempt({ app, round: saved.clear }, () => saved.clear!++);
    const due = again().filter((one) => performance.now() - (tried.get(nameOf(one)) ?? -Infinity) >= AGAIN_MS * 2 ** (refusals.get(nameOf(one)) ?? 0));
    for (const one of due.slice(0, A_TURN)) if (!stopped) await attempt(one);
    for (let i = 0; i < A_TURN && again().length < MOST_ASIDE && !stopped; i++) {
      const range = old.find(({ from, to }) => from < to);
      if (!range) break;
      await attempt({ app: range.app, round: range.from }, () => ++range.from < range.to || range.isOpen || old.splice(old.indexOf(range), 1));
    }
    if (JSON.stringify([saved.clear, saved.old, saved.aside]) !== before) store();
    return isWell && !failing.size;
  }

  /** The last block before a round, or the oldest that there is if the session has let go of that one. */
  async function blockBefore(round: number, filters: ReturnType<typeof BetEvent.filter>[]) {
    const page = await client.getEvents({ filters, limit: 1, start: { order: "descending", anchor: { kind: "atEnd" } } });
    let [from, to] = [page.oldestIndexedBlockHeight, page.latestIndexedBlockHeight];
    if ((await beganAt(client, to)) < closes(round)) throw new Error("The session's list of events is behind");
    if (from > 1n && (await beganAt(client, from)) >= round * ROUND_MS) return { from, isGone: true };
    while (to - from > 1n) {
      const middle = (from + to) / 2n;
      if ((await beganAt(client, middle)) < round * ROUND_MS) from = middle;
      else to = middle;
    }
    return { from, isGone: false };
  }

  /** Clears what it finds of a round, and tells whether it could read all bets on it. */
  async function clearUp({ app, round }: Left) {
    const address = engineAddress(app);
    // Without a ball nobody bet, and to look for bets is slow.
    if ((await ballOf(address, round)) === undefined) return true;
    const filters = [BetEvent.filter({ addresses: [address] }), BallEvent.filter({ addresses: [address] })];
    const { from, isGone } = await blockBefore(round, filters);
    let isCut = false;
    // Up to the end of its ball or a bet on a later round, however much came after that.
    const told = await past(client, filters, (e) => {
      const bet = BetEvent.decode(e);
      if (bet) return Number(bet.topics.round) === round ? bet.fields : bet.topics.round > round ? "over" : undefined;
      return (BallEvent.decode(e)?.topics.round ?? -1n) >= round ? "over" : undefined;
    }, (seen) => seen.includes("over"), MOST_PAGES, () => { isCut = true; }, from);
    const bets = told.filter((one) => one !== "over");
    const ours = new Set(players.map(({ account }) => toBase58(account.address)));
    const places = new Map(bets.map(({ player, spot }) => [`${toBase58(player)}/${spot}`, { player, spot }]));
    const all = [...places.values()].filter(({ player }) => !ours.has(toBase58(player)));
    const name = nameOf({ app, round }), idOf = ({ player }: { player: ContractAddress }) => toBase58(player);
    const silent = unheard.get(name) ?? new Set<string>();
    unheard.set(name, silent);
    const byPlayer = (some: typeof all) => [...Map.groupBy(some, idOf).values()].map((its) => ({ player: its[0]!.player, spots: its.map(({ spot }) => spot) }));
    const others = all.filter((one) => !silent.has(idOf(one)));
    const calls = Array.from({ length: Math.ceil(others.length / PER_CALL) }, (_, i) => byPlayer(others.slice(i * PER_CALL, (i + 1) * PER_CALL)));
    for (const who of silent) calls.push(byPlayer(all.filter((one) => idOf(one) === who)));
    const unpaid = new Set<string>();
    let failure: unknown, misses = 0;
    for (const left of calls) {
      if (misses === MOST_MISSES) {
        for (const one of left) unpaid.add(idOf(one));
        continue;
      }
      // Their own pages may have been first.
      const e = await run(owner, clear.invocation(address, gas(), { round: BigInt(round), left }), clear).then(() => undefined, (e: Error) => (e.message === "NothingToCollect" ? undefined : e));
      const isSilent = e && !refusal(e);
      for (const one of left) {
        silent.delete(idOf(one));
        if (isSilent) silent.add(idOf(one));
        if (e && left.length === 1) unpaid.add(idOf(one));
      }
      if (!e) continue;
      failure = e;
      if (isSilent) misses++;
      // One of them can be the reason, and the others get theirs.
      if (left.length > 1) calls.push(...left.map((one) => [one]));
    }
    if (unpaid.size) {
      const tries = (refusals.get(name) ?? 0) + 1, job = jobOf({ app, round });
      refusals.set(name, tries);
      if (tries === MOST_TRIES) {
        if (isGone || isCut) report({ kind: "unseen", job });
        // An older version of the contract may let only the players themselves collect.
        report({ kind: "left", job, app, players: [...unpaid] });
      }
      throw failure;
    }
    if (all.length) await lasting(flyby);
    return !isGone && !isCut;
  }

  async function gather() {
    let isWell = true;
    for (const one of [...saved.bets]) {
      // The page tells the computers' chips from other people's by their bets, for as long as it shows the round.
      if (clock.now() < (one.round + 1) * ROUND_MS + LATE_MS) continue;
      try {
        if (!(await isOver(one.app, one.round))) continue;
        const address = engineAddress(one.app);
        const wallet = players[one.player]!;
        const args = { round: BigInt(one.round) };
        // It reads 49 places, so while blocks come fast one can land in each of the gateway's own tries.
        const { value } = await whole(() => betsOf.view({ client, address, args: { ...args, player: wallet.account.address } }));
        const spots = [...value].flatMap((amount, spot) => (amount ? [BigInt(spot)] : []));
        if (spots.length) {
          // Also those that lost, for the contract to forget them.
          await run(wallet, collect.invocation(address, gas(), { ...args, spots }), collect);
          await lasting(flyby);
        }
        saved.bets = saved.bets.filter((other) => other !== one);
        store();
      } catch (e) {
        failed(`collect ${one.round}`, e);
        isWell = false;
      }
    }
    return isWell;
  }

  async function sit(player: number, round: number) {
    const isOpen = () => !stopped && clock.now() >= round * ROUND_MS && clock.now() < closes(round) - SPARE_MS;
    if (!isOpen()) return;
    // Kept before they are sent, as bets that nobody remembers are never collected.
    saved.bets.push({ app, round, player });
    store();
    const bets = choose();
    for (let tries = 0; tries < 3 && isOpen(); tries++) {
      try {
        await run(players[player]!, bet.invocation(at.address, gas(), { round: BigInt(round), bets }), bet);
        break;
      } catch (e) {
        failed(`bet on ${round}`, e);
        // It may be on the table already.
        if (e instanceof NoAnswer) break;
        await sleep(300);
      }
    }
  }

  /** One sits down at once and the others later. So a round's first bet comes by itself: of several in one block, each of
   * which would open the round, only one gets through at once. */
  async function play(round: number) {
    if (!(await isHere())) return;
    players.forEach((_, i) => i && setTimeout(() => void sit(i, round), i * 3000 - 1500 + randomInt(2500)).unref());
    await sit(0, round);
  }

  let busy = false;
  async function act() {
    if (busy) return;
    busy = true;
    const before = failures;
    await hear().catch((e) => failed("time", e));
    for (const [job, work] of Object.entries({ watch, gather, tidy })) signs.went(job, await work());
    if (isQuiet) void stock();
    signs.alive();
    if (failures > before) await sleep(2000);
    busy = false;
  }

  const hasBank = async () => saved.app === app && !!(await banked().catch(() => 0n));
  /** After so many looks, a minute, there is no hurry. */
  const SOON = 300;
  let isOpen = false;
  /** A table without a bank takes no bets, so there is nothing to play before. */
  const opened = (async () => {
    // Not until the bank is full: the first part of it is enough. One that fails is tried again after 5 s.
    for (let i = 0; !stopped && !(await hasBank()); i++) {
      if (i % 25 === 0 || i > SOON) {
        stocked = -Infinity;
        void stock();
      }
      // A table can stay closed for days.
      await sleep(i > SOON ? 5000 : 200);
    }
    isOpen = true;
  })();
  let played = 0;
  const tick = setInterval(() => {
    // Also before this table has a bank, as there can be bets from before at another one.
    void act();
    if (!isOpen) return;
    const { round, into } = roundAt(clock.now());
    // Of a round that is half over, it leaves the rest to others.
    if (round === played || into > BETS_MS / 2 || isAlone()) return;
    played = round;
    play(round).catch((e) => failed(`play ${round}`, e));
  }, 200);
  const stop = () => {
    stopped = true;
    clearInterval(tick);
  };
  return Object.assign(stop, { opened, act, play, stock, bots: players.map(({ account }) => toBase58(account.address)) });
}

type Wallet = ReturnType<Flyby["wallet"]>;
