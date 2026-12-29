// Keeps the table's bank, and plays at it as three computers, so that nobody sits there alone. What it does for a round
// that is stuck, anyone may do.

import { randomBytes, randomInt } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { engineAddress, type Flyby, gas, lasting, NoAnswer, run } from "@flyby/sdk";
import { type ContractAddress, derivePubkeyAccountAddress, pubkeyAccountPreimage, toBase58 } from "@thruputchain/client";
import { CryptographicScheme, ed25519PublicKey } from "@thruputchain/protocol";
import { whole } from "../../../gateway/src/whole.ts";
import { type Signs, silent } from "../../alive.ts";
import { load, save } from "../../saved.ts";
import { fund as supply, isEnding, STORAGE } from "../../storage.ts";
import { past } from "../../past.ts";
import { dollarOf } from "../../tapline/src/market.ts";
import { Roulette, roulette } from "../src/roulette.ts";
import { BETS_MS, CLEAR_MS, closes, DOLLAR, endsAt, inUnits, LOST_MS, ROUND_MS, roundAt, SPOTS } from "../src/table.ts";

const { table, ball, bank, betsOf, fund, bet, spin, collect, clear, void: giveBack } = Roulette.v0_1;
const { BetEvent } = roulette.v0_1;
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
/** Bets that it clears in one call, and pages of a round's bets that it reads. */
const PER_CALL = 50;
const MOST_PAGES = 1000;
/** No bet is sent when less than this is left. */
const SPARE_MS = 500;

interface Saved {
  bank: string;
  players: string[];
  /** The table that may take their dollars. */
  app?: string;
  /** All rounds before this one are over. */
  next?: number;
  /** And what players left on those before this one is cleared, except on the next two. */
  clear?: number;
  /** Rounds from before a long stop: the first of them, and the one after the last. */
  old?: [from: number, to: number];
  /** Rounds that couldn't be cleared yet. */
  aside?: number[];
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
  const saved = load<Saved>(file, () => ({ bank: seed(), players: [seed(), seed(), seed()], bets: [] }));
  const store = () => save(file, saved);
  const { client } = flyby;
  const [owner, ...players] = [saved.bank, ...saved.players].map((key) => flyby.wallet(Buffer.from(key, "hex"))) as [Wallet, ...Wallet[]];
  const at = { client, address: engineAddress(app) };
  const coin = engineAddress(dollarOf(flyby).engine);
  /** The status has the operator's key, and the faucet gives from its account. */
  const faucet = derivePubkeyAccountAddress(pubkeyAccountPreimage({ scheme: CryptographicScheme.Ed25519, ed25519: ed25519PublicKey(engineAddress(flyby.status.account)) }));
  let failures = 0;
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
      if (!(await isHere())) return;
      await draw(owner.account.address, amount);
      if (!(await isHere())) return;
      await run(owner, fund.invocation(at.address, gas(), { amount }), fund);
      await lasting(flyby);
      short -= amount;
      report({ kind: "stocked", bank: Number((POOL - short) / DOLLAR) });
    }
  }

  let stocked = 0;
  let isStocking = false;
  /** Beside the game, which goes on with what there is. */
  async function stock() {
    if (isStocking || Date.now() - stocked < STOCK_MS) return;
    isStocking = true;
    stocked = Date.now();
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
    const late = Date.now() - closes(round);
    const help = late > LOST_MS && Date.now() > await endsAt(flyby, address, round) ? giveBack : late > LATE_MS && stage === WAITING ? spin : undefined;
    if (help) await run(owner, help.invocation(address, gas(), args), help);
    return false;
  }

  /** Looks after every round at this table, whoever bet on it. Like the next two it tells whether all went well. */
  async function watch() {
    const last = Math.floor((Date.now() - BETS_MS - LATE_MS) / ROUND_MS);
    let stuck: number | undefined, isWell = true;
    for (let round = Math.max(saved.next ?? 0, last - LOOK_BACK); round <= last; round++) {
      const over = await isOver(app, round).catch((e) => (failed(`end ${round}`, e), isWell = false));
      if (!over) stuck ??= round;
    }
    saved.next = stuck ?? last + 1;
    const { round, isOpen } = roundAt(Date.now());
    isQuiet = stuck === undefined && round === last && !isOpen;
    return isWell;
  }

  /** When it last tried a round that is set aside. */
  const tried = new Map<number, number>();
  /** Those that it couldn't clear the last time it tried, as something failed. */
  const failing = new Set<number>();
  /** Pays and deletes what players left on rounds that are over, as the table pays for its storage until then. */
  async function tidy() {
    const newest = Math.floor((Date.now() - BETS_MS - CLEAR_MS - LATE_MS) / ROUND_MS), recent = newest - LOOK_BACK;
    const from = saved.clear ?? recent;
    if (from < recent) saved.old = [saved.old?.[0] ?? from, recent];
    saved.clear = Math.max(from, recent);
    const aside = new Set(saved.aside);
    const before = JSON.stringify([from, saved.old, saved.aside]);
    async function attempt(round: number) {
      failing.delete(round);
      const done = await isOver(app, round).then((over) => over && clearUp(round).then(() => true)).catch((e) => {
        failed(`clear ${round}`, e);
        failing.add(round);
      });
      if (done) {
        aside.delete(round);
        tried.delete(round);
      } else {
        aside.add(round);
        tried.set(round, Date.now());
      }
    }
    for (let i = 0; i < A_TURN && saved.clear <= newest && !stopped; i++) {
      await attempt(saved.clear);
      saved.clear++;
    }
    const due = [...aside].filter((round) => Date.now() - (tried.get(round) ?? 0) >= AGAIN_MS);
    for (const round of due.slice(0, A_TURN)) if (!stopped) await attempt(round);
    for (let i = 0; i < A_TURN && saved.old && aside.size < MOST_ASIDE && !stopped; i++) {
      const [round, to] = saved.old;
      await attempt(round);
      saved.old = round + 1 < to ? [round + 1, to] : undefined;
    }
    saved.aside = [...aside];
    if (JSON.stringify([saved.clear, saved.old, saved.aside]) !== before) store();
    return !failing.size;
  }

  async function clearUp(round: number) {
    // Without a ball nobody bet, and to look for bets is slow.
    if ((await ballOf(at.address, round)) === undefined) return;
    const ours = new Set(players.map(({ account }) => toBase58(account.address)));
    const bets = await past(client, [BetEvent.filter({ addresses: [at.address], topics: { round: BigInt(round) } })], (e) => BetEvent.decode(e)?.fields, () => false, MOST_PAGES);
    const places = new Map(bets.map(({ player, spot }) => [`${toBase58(player)}/${spot}`, { player, spot }]));
    const all = [...places.values()].filter(({ player }) => !ours.has(toBase58(player)));
    for (let i = 0; i < all.length; i += PER_CALL) {
      const left = [...Map.groupBy(all.slice(i, i + PER_CALL), ({ player }) => toBase58(player)).values()].map((some) => ({ player: some[0]!.player, spots: some.map(({ spot }) => spot) }));
      await run(owner, clear.invocation(at.address, gas(), { round: BigInt(round), left }), clear).catch((e) => {
        // Their own pages were first.
        if (!(e instanceof Error) || e.message !== "NothingToCollect") throw e;
      });
    }
    if (all.length) await lasting(flyby);
  }

  async function gather() {
    let isWell = true;
    for (const one of [...saved.bets]) {
      // The page tells the computers' chips from other people's by their bets, for as long as it shows the round.
      if (Date.now() < (one.round + 1) * ROUND_MS + LATE_MS) continue;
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
    const isOpen = () => !stopped && Date.now() >= round * ROUND_MS && Date.now() < closes(round) - SPARE_MS;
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
        stocked = 0;
        void stock();
      }
      // A table can stay closed for days.
      await sleep(i > SOON ? 5000 : 200);
    }
    isOpen = true;
  })();
  let played = 0;
  const tick = setInterval(() => {
    // Also at a closed table, as there can be bets from before.
    void act();
    if (!isOpen) return;
    const { round, into } = roundAt(Date.now());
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
