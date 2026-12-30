// Runs an Outgrow arena through a public Flyby gateway: deploys the game on both sides once and opens its room. After
// that the game needs no host; this only adds computer players while a person is there. They stake test XLM of their own.

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { clientOptions, engineAddress, type Flyby, gas, lasting, NotTaken, refill, refusal, run, toEngine, TOKEN, uploadCode } from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { Client as Rounds } from "@flyby/sdk/bindings/stellar/outgrow/index.js";
import { Keypair } from "@stellar/stellar-sdk";
import { type Signs, silent } from "../../alive.ts";
import { renew, renewer } from "../../renew.ts";
import { closeRoom, openRoom, type Room, WASM } from "../../room.ts";
import { load, save } from "../../saved.ts";
import { Outgrow } from "../src/outgrow.ts";
import { calls, Cell, Game, keptOf, methods, type Sitter } from "../src/game.ts";
import { Life } from "../src/life.ts";
import { SPARED_MS, TEMPERS, think } from "../src/minds.ts";
import { SHUT_MS, side, STAKE, type Wish } from "../src/rules.ts";

const CODE = new URL("../../../contracts/engine/outgrow.rv32a", import.meta.url);
const ROUNDS = new URL("../../../contracts/stellar/flyby_outgrow.wasm", import.meta.url);
/** With people in the arena, there are this many cells in it, of people and computers. */
const COMPANY = 7;
/** They stay this long after the last person, who may come back or watch. */
const STAYS_MS = 60_000;
/** What the computers put in an hour at most, from the purse that they share. */
const HOURLY = 600n * TOKEN;
/** The house fills the ground up to this much at the start of each round with a person in it, and gives this much an hour at most. */
const GROUND = 30n * TOKEN;
const GIVEN_HOURLY = 600n * TOKEN;
/** What a computer has at hand, and how much the purse takes from Stellar at once. */
const POCKET = 25n * TOKEN;
const PURSE = 500n * TOKEN;
const LOW = PURSE / 5n;
/** What the arena may take from each of them in all. The purse gives that away in some ten weeks of play. */
const ALLOWED = 1_000_000n * TOKEN;
/** Between two looks at what the session says of itself, and at whether the arena has stopped. */
const LOOK_MS = 10_000;
const temper = (n: number) => Object.values(TEMPERS)[n % Object.keys(TEMPERS).length]!;

/** In the token's smallest unit, as text for the file. */
type Spent = { at: number; amount: string }[];
interface Saved extends Room {
  /** The contract on Stellar that keeps the last rounds. A game made before there was one has none. */
  rounds?: string;
  deposit?: string;
  /** What went to the computers, and to the ground, in the last hour. A host that starts again goes on counting. */
  pocketed?: Spent;
  given?: Spent;
}

/** Those of the last hour. One from later than now was noted by a clock that was wrong, and would count for as long. */
const recent = (spent: Spent = [], now = Date.now()) => spent.filter((one) => one.at <= now && now - one.at < 3_600_000);

/** Counts `amount` before it is sent, and gives how to take that back, or nothing if it would be more than `most` an hour. */
export function spend(saved: { pocketed?: Spent; given?: Spent }, on: "pocketed" | "given", amount: bigint, most: bigint, now = Date.now()) {
  const spent = recent(saved[on], now);
  if (spent.reduce((sum, one) => sum + BigInt(one.amount), amount) > most) return;
  const one = { at: now, amount: String(amount) };
  saved[on] = [...spent, one];
  return () => void (saved[on] = saved[on]!.filter((o) => o !== one));
}

export async function startHost(flyby: Flyby, file: string, report: (event: Record<string, unknown>) => void, signs: Signs = silent) {
  const seed = () => randomBytes(32).toString("hex");
  const saved = load<Saved>(file, () => ({ stellar: seed(), engine: seed(), bots: Array.from({ length: COMPANY - 1 }, seed) }));
  const store = () => save(file, saved);
  const { port, tasks, tokens, network, hub } = flyby.status;
  const [xlm] = tokens, coin = engineAddress(xlm!.engine);
  const purse = flyby.wallet(Buffer.from(saved.engine, "hex")), owner = Keypair.fromRawEd25519Seed(Buffer.from(saved.stellar, "hex"));
  const { home, app, code } = await openRoom(flyby, saved, store, report, {
    code: CODE,
    more: [WASM, ROUNDS],
    start: async (home) => {
      if (!saved.rounds) {
        const wasmHash = await uploadCode(network, owner, readFileSync(ROUNDS));
        const made = await Rounds.deploy({ hub, room: saved.home! }, { ...clientOptions(network, owner), wasmHash });
        saved.rounds = (await made.signAndSend()).result.options.contractId;
        store();
        report({ kind: "deployed", rounds: saved.rounds });
      }
      const rounds = toEngine(saved.rounds);
      return (at) =>
        Outgrow.v0_1.initialize.invocation(at, gas(), {
          config: { port: engineAddress(port), home, rounds, tasks: engineAddress(tasks), token: coin, house: purse.account.address, bots: saved.bots.map((key) => flyby.wallet(Buffer.from(key, "hex")).account.address) },
        });
    },
  });

  const at = engineAddress(app), { rounds } = saved;
  const bots = saved.bots.map((key, n) => ({
    cell: new Cell(flyby, app, Buffer.from(key, "hex")), temper: temper(n), life: new Life(), next: 0, isBusy: false,
  }));
  const names = bots.map((bot) => bot.cell.name);

  async function approve() {
    for (const wallet of [purse, ...bots.map(({ cell }) => cell.wallet)]) {
      const { value } = await ERC20.v0_1.allowance.view({ client: flyby.client, address: coin, args: { owner: wallet.account.address, spender: at } });
      if (value < PURSE) await flyby.approve(wallet, coin, at, ALLOWED);
    }
  }

  async function stock() {
    // Also if nothing is spent, or what a wrong clock noted for later would count once its time comes.
    for (const on of ["pocketed", "given"] as const) {
      const kept = recent(saved[on]);
      if (kept.length === (saved[on]?.length ?? 0)) continue;
      saved[on] = kept;
      store();
    }
    await approve();
    // A deposit that was begun is finished first, or it would be taken for the next one.
    if (saved.deposit || (await flyby.balance(coin, purse.account.address)) < LOW) {
      if (!saved.deposit) await refill(network, owner.publicKey(), PURSE + 10n * TOKEN);
      await flyby.deposit(owner, xlm!.stellar, purse.account.address, PURSE, {
        get: () => saved.deposit,
        set: (xdr) => {
          saved.deposit = xdr;
          store();
        },
      });
      // Not all of it: after a restart it may have come before, and been spent in part.
      for (const end = performance.now() + 90_000; (await flyby.balance(coin, purse.account.address)) < LOW; await new Promise((done) => setTimeout(done, 500))) {
        if (performance.now() > end) throw new Error("The deposit did not arrive");
      }
      await lasting(flyby);
      saved.deposit = undefined;
      store();
      report({ kind: "stocked", symbol: "XLM" });
    }
    for (const { cell } of bots) {
      const has = await flyby.balance(coin, cell.address);
      if (has >= 2n * BigInt(STAKE)) continue;
      const isSent = await send("pocketed", POCKET, HOURLY, () => run(purse, ERC20.v0_1.transfer.invocation(coin, gas(), { receiver: cell.address, amount: POCKET }), ERC20.v0_1.transfer));
      if (!isSent) return report({ kind: "resting", why: "the computers have put in what they may in an hour" });
    }
  }
  /** Sends money that counts for the hour, unless it certainly did not go. Without an answer it may have. */
  async function send(on: "pocketed" | "given", amount: bigint, most: bigint, work: () => Promise<unknown>) {
    const undo = spend(saved, on, amount, most);
    if (!undo) return false;
    store();
    await work().catch((e) => {
      if (refusal(e) || e instanceof NotTaken) undo(), store();
      throw e;
    });
    return true;
  }
  const renewal = renewer(async () => {
    // It would take that one's number.
    if (saved.deposit) throw new Error("A deposit of its owner is not through yet");
    await renew(network, owner, [home, ...(rounds ? [rounds] : [])]);
  }, report);
  let isStocking = false;
  async function keepStocked() {
    if (isStocking) return;
    isStocking = true;
    // First, and in a session with no room left too, or what it keeps on Stellar would be archived.
    signs.went("renew", await renewal());
    if (!isShut) {
      signs.went("stock", await stock().then(() => true, (e) => {
        report({ kind: "retrying", job: "stock", why: e instanceof Error ? e.message : String(e) });
        return false;
      }));
    }
    isStocking = false;
  }

  let filled = 0, fillsAt = 0;
  /** What is lying about is told by the contract, so a round that began rich gets less. */
  async function fill(round: number) {
    // While a deposit is on its way nothing is given, so that the purse shows when it is there.
    if (filled === round || performance.now() < fillsAt || saved.deposit) return;
    filled = round;
    try {
      const { value } = await Outgrow.v0_1.books.view({ client: flyby.client, address: at, args: undefined });
      const inCells = [...(game.frames.at(-1)?.pieces.values() ?? [])].reduce((sum, p) => sum + p.worth, 0);
      const amount = GROUND - (value.arena + value.dots - BigInt(Math.round(inCells)));
      if (amount < TOKEN) return signs.went("fill", true);
      const isGiven = await send("given", amount, GIVEN_HOURLY, () => run(purse, Outgrow.v0_1.give.invocation(at, gas(), { amount }), Outgrow.v0_1.give));
      signs.went("fill", true);
      if (!isGiven) return report({ kind: "resting", why: "the house has given what it may in an hour" });
      report({ kind: "given", round, amount: Number(amount) / Number(TOKEN) });
    } catch (e) {
      signs.went("fill", false);
      [filled, fillsAt] = [0, performance.now() + 10_000];
      report({ kind: "retrying", job: "fill", why: e instanceof Error ? e.message : String(e) });
    }
  }

  type Bot = (typeof bots)[number];
  /** One attempt at a time for each; a refused one is simply made again. */
  async function act(bot: Bot, work: () => Promise<unknown>, rest: number) {
    bot.isBusy = true;
    try {
      await work();
    } catch (e) {
      report({ kind: "retrying", bot: bot.cell.name, why: e instanceof Error ? e.message : String(e) });
      rest = Math.max(rest, 1000);
    } finally {
      // By a clock that nobody sets, or one that was ahead and is set right would stop it for as long.
      bot.next = performance.now() + rest;
      bot.isBusy = false;
    }
  }

  const game = new Game();
  /** When each person's life began. */
  const came = new Map<string, number>();
  /** Lives are counted by seat. */
  const lifeOf = ({ name, life }: Sitter, seat: number) => `${seat} ${name} ${life}`;
  let personAt = Number.NEGATIVE_INFINITY;
  const turn = () => {
    // Whoever falls silent is paid, and in a session with no room left nothing would come of it.
    if (isShut) return;
    const left = game.round.ends - game.now();
    const people = game.sitters.filter((s) => s && !names.includes(s.name)).length;
    if (people) personAt = performance.now();
    else signs.over("fill");
    if (people && !game.round.isOver && left > 60_000) void fill(game.round.number);
    const now = performance.now();
    for (const [i, s] of game.sitters.entries()) if (s && !names.includes(s.name) && s.isIn && !came.has(lifeOf(s, i))) came.set(lifeOf(s, i), now);
    for (const [life, since] of came) if (now - since > 600_000) came.delete(life);
    const spared = new Set(game.sitters.flatMap((s, i) => (s && now - (came.get(lifeOf(s, i)) ?? -Infinity) < SPARED_MS ? [i] : [])));
    const safe = new Set([...(game.frames.at(-1)?.players ?? [])].flatMap(([seat, p]) => (p.safe ? [seat] : [])));
    const wanted = now - personAt < STAYS_MS ? COMPANY - people : 0;
    const frame = game.frames.at(-1);
    for (const [n, bot] of bots.entries()) {
      if (bot.isBusy || performance.now() < bot.next) continue;
      const seat = game.seatOf(bot.cell.name);
      if (seat < 0) {
        const free = game.sitters.flatMap((s, i) => (s ? [] : [i]));
        const place = free.at(-1 - n);
        // Not all of them at once, and not when they would only wait.
        if (n < wanted && place !== undefined && (game.round.isOver || left > SHUT_MS + 5000)) void act(bot, async () => (await flyby.balance(coin, bot.cell.address)) >= BigInt(STAKE) && bot.cell.enter(place), 1500 + Math.random() * 4000);
        continue;
      }
      const { life, isIn } = game.sitters[seat]!, mind = bot.life;
      if (mind.isGone(game.sitters)) mind.end();
      if (!mind.held) {
        void act(bot, () => mind.take({ seat, life }, (of) => keptOf(flyby, at, of)), 0);
        continue;
      }
      // With nobody to play with they take their money and go.
      const isOver = n >= wanted;
      let wish: Wish = { ...mind.wish, leaves: isOver };
      if (isIn && frame) wish = { ...think(seat, { pieces: [...frame.pieces.values()], viruses: frame.viruses, dots: game.dots, side: side(left), spared, safe }, mind.wish, bot.temper) };
      wish.leaves ||= isOver;
      mind.wish = wish;
      void act(bot, () => bot.cell.steer(mind.held!, ++mind.call, wish), isIn ? bot.temper.looks * (0.6 + 0.6 * Math.random()) : 2000);
    }
  };

  /** The session is about to end, or has no room left. */
  let isShut = false;
  async function look() {
    try {
      const { closing, full } = await (await fetch(`${flyby.url}/status`, { signal: AbortSignal.timeout(5000) })).json() as Flyby["status"];
      isShut = !!(closing || full);
      // Those aren't done any more.
      if (isShut) for (const job of ["stock", "fill"]) signs.over(job);
      // That pays everyone who is in the arena, and nobody gets in any more.
      if (closing && (await closeRoom(flyby, saved))) report({ kind: "closing" });
      // The gateway drops a timer that was refused too often.
      if (!isShut && game.isStopped()) await run(purse, calls.wake(at), methods.wake);
      signs.went("look", true);
    } catch (e) {
      signs.went("look", false);
      report({ kind: "retrying", job: "look", why: e instanceof Error ? e.message : String(e) });
    }
    signs.alive();
  }

  const unfollow = game.follow(flyby, at);
  const timer = setInterval(() => game.isRead && turn(), 50);
  await look();
  await keepStocked();
  const looking = setInterval(look, LOOK_MS);
  const stocking = setInterval(keepStocked, 5000);
  const stop = () => {
    unfollow();
    clearInterval(timer);
    clearInterval(looking);
    clearInterval(stocking);
  };
  return { app, home, rounds, code, bots: names, stop };
}
