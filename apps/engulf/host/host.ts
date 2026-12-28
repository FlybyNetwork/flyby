// Runs an Engulf arena through a public Flyby gateway: deploys the game on both sides once and opens its room. After
// that the game needs no host; this only adds computer players while a person is there. They stake test XLM of their own.

import { randomBytes } from "node:crypto";
import { engineAddress, type Flyby, gas, lasting, refill, run, TOKEN } from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { Keypair } from "@stellar/stellar-sdk";
import { openRoom, type Room } from "../../room.ts";
import { load, save } from "../../saved.ts";
import { Engulf } from "../src/engulf.ts";
import { Cell, Game } from "../src/game.ts";
import { TEMPERS, think } from "../src/minds.ts";
import { SHUT_MS, side, STAKE, STILL, type Wish } from "../src/rules.ts";

const CODE = new URL("../../../contracts/engine/engulf.rv32a", import.meta.url);
/** With people in the arena, there are this many cells in it, of people and computers. */
const COMPANY = 7;
/** They stay this long after the last person, who may come back or watch. */
const STAYS_MS = 60_000;
/** What the computers put in an hour at most, from the purse that they share. */
const HOURLY = 600n * TOKEN;
/** What a computer has at hand, and how much the purse takes from Stellar at once. */
const POCKET = 25n * TOKEN;
const PURSE = 500n * TOKEN;
const temper = (n: number) => Object.values(TEMPERS)[n % Object.keys(TEMPERS).length]!;

interface Saved extends Room {
  approved?: string;
  deposit?: string;
}

export async function startHost(flyby: Flyby, file: string, report: (event: Record<string, unknown>) => void) {
  const seed = () => randomBytes(32).toString("hex");
  const saved = load<Saved>(file, () => ({ stellar: seed(), engine: seed(), bots: Array.from({ length: COMPANY - 1 }, seed) }));
  const store = () => save(file, saved);
  const { port, tasks, tokens, network } = flyby.status;
  const [xlm] = tokens, coin = engineAddress(xlm!.engine);
  const { home, app, code } = await openRoom(flyby, saved, store, report, {
    code: CODE,
    both: true,
    start: (home) => (at) =>
      Engulf.v0_1.initialize.invocation(at, gas(), {
        config: { port: engineAddress(port), home, tasks: engineAddress(tasks), token: coin },
      }),
  });

  const at = engineAddress(app);
  const purse = flyby.wallet(Buffer.from(saved.engine, "hex")), owner = Keypair.fromRawEd25519Seed(Buffer.from(saved.stellar, "hex"));
  const bots = saved.bots.map((key, n) => ({
    cell: new Cell(flyby, app, Buffer.from(key, "hex")), temper: temper(n), wish: STILL, call: 0, next: 0, isBusy: false, life: -1,
  }));
  const names = bots.map((bot) => bot.cell.name);

  async function approve() {
    if (saved.approved === app) return;
    for (const { cell } of bots) await flyby.approve(cell.wallet, coin, at, 1_000_000n * TOKEN);
    await lasting(flyby);
    saved.approved = app;
    store();
  }

  /** What went from the purse to the computers in the last hour, and when. */
  let given: { at: number; amount: bigint }[] = [];
  async function stock() {
    await approve();
    if ((await flyby.balance(coin, purse.account.address)) < PURSE / 5n) {
      if (!saved.deposit) await refill(network, owner.publicKey(), PURSE + 10n * TOKEN);
      await flyby.deposit(owner, xlm!.stellar, purse.account.address, PURSE, {
        get: () => saved.deposit,
        set: (xdr) => {
          saved.deposit = xdr;
          store();
        },
      });
      for (const end = Date.now() + 90_000; (await flyby.balance(coin, purse.account.address)) < PURSE; await new Promise((done) => setTimeout(done, 500))) {
        if (Date.now() > end) throw new Error("The deposit did not arrive");
      }
      await lasting(flyby);
      saved.deposit = undefined;
      store();
      report({ kind: "stocked", symbol: "XLM" });
    }
    for (const { cell } of bots) {
      const has = await flyby.balance(coin, cell.address);
      if (has >= 2n * BigInt(STAKE)) continue;
      given = given.filter((one) => Date.now() - one.at < 3_600_000);
      if (given.reduce((sum, one) => sum + one.amount, POCKET) > HOURLY) return report({ kind: "resting", why: "the computers have put in what they may in an hour" });
      await run(purse, ERC20.v0_1.transfer.invocation(coin, gas(), { receiver: cell.address, amount: POCKET }), ERC20.v0_1.transfer);
      given.push({ at: Date.now(), amount: POCKET });
    }
  }
  let isStocking = false;
  async function keepStocked() {
    if (isStocking) return;
    isStocking = true;
    await stock().catch((e) => report({ kind: "retrying", job: "stock", why: e instanceof Error ? e.message : String(e) }));
    isStocking = false;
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
      bot.next = Date.now() + rest;
      bot.isBusy = false;
    }
  }

  const game = new Game();
  let personAt = Number.NEGATIVE_INFINITY;
  const turn = () => {
    const people = game.sitters.filter((s) => s && !names.includes(s.name)).length;
    if (people) personAt = Date.now();
    const wanted = Date.now() - personAt < STAYS_MS ? COMPANY - people : 0;
    const left = game.round.ends - game.now(), frame = game.frames.at(-1);
    for (const [n, bot] of bots.entries()) {
      if (bot.isBusy || Date.now() < bot.next) continue;
      const seat = game.seatOf(bot.cell.name);
      if (seat < 0) {
        const free = game.sitters.flatMap((s, i) => (s ? [] : [i]));
        const place = free.at(-1 - n);
        // Not all of them at once, and not when they would only wait.
        if (n < wanted && place !== undefined && (game.round.isOver || left > SHUT_MS + 5000)) void act(bot, () => bot.cell.enter(place), 1500 + Math.random() * 4000);
        continue;
      }
      const { life, isIn } = game.sitters[seat]!;
      if (bot.life !== life) Object.assign(bot, { life, call: 0, wish: STILL });
      // With nobody to play with they take their money and go.
      const isOver = n >= wanted;
      let wish: Wish = { ...bot.wish, leaves: isOver };
      if (isIn && frame) wish = { ...think(seat, { pieces: [...frame.pieces.values()], viruses: frame.viruses, dots: game.dots, side: side(left) }, bot.wish, bot.temper), leaves: isOver };
      bot.wish = wish;
      void act(bot, () => bot.cell.steer(seat, ++bot.call, wish), isIn ? bot.temper.looks * (0.6 + 0.6 * Math.random()) : 2000);
    }
  };

  const unfollow = game.follow(flyby, at);
  const timer = setInterval(() => game.isRead && turn(), 50);
  await keepStocked();
  const stocking = setInterval(keepStocked, 5000);
  const stop = () => {
    unfollow();
    clearInterval(timer);
    clearInterval(stocking);
  };
  return { app, home, code, bots: names, stop };
}
