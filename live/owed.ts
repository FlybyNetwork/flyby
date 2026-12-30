// Compares what each app's contract holds with what it owes. It only reads, and the names are the ones in compose.yaml:
// VITE_GATEWAY=https://… VITE_TAPLINE=… and so on for each app node live/owed.ts
// A contract that was replaced is checked too if it is named: node live/owed.ts stream=<its address>
// Up or down's contract that had rounds is `rounds`.
import assert from "node:assert/strict";
import { engineAddress, openFlyby } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { owes as auction } from "../apps/auction/owes.ts";
import { owes as budget } from "../apps/budget/owes.ts";
import { owes as coinflip } from "../apps/coinflip/owes.ts";
import { exchange as market, Exchange } from "../apps/exchange/src/exchange.ts";
import { Outgrow } from "../apps/outgrow/src/outgrow.ts";
import { books, dollars, lumens, money, once, type Owing, total } from "../apps/owed.ts";
import { owes as predict } from "../apps/predict/owes.ts";
import { due as wonOf } from "../apps/predict/src/bet.ts";
import { rounds, Predict as Rounds } from "../apps/predict/src/rounds.ts";
import { owes as roulette } from "../apps/roulette/owes.ts";
import { owes as stream } from "../apps/stream/owes.ts";
import { tapline, Tapline } from "../apps/tapline/src/tapline.ts";

const { VITE_GATEWAY } = process.env;
assert(VITE_GATEWAY, "VITE_GATEWAY is not set");
const flyby = await openFlyby(VITE_GATEWAY, { background: true });
const check = await books(flyby);

const kinds: Record<string, Owing> = {
  auction, budget, coinflip, predict, roulette, stream,

  async exchange(address, { client, all }) {
    const config = (await Exchange.v0_1.config.view({ client, address, args: undefined })).value;
    const owners = once((await all(address, "BookEvent", market.v0_1.BookEvent)).map((e) => e.owner as ContractAddress), toBase58);
    return {
      parts: owners.map((owner) => ({
        ask: Exchange.v0_1.orders.viewRequest({ address, args: { owner } }),
        // Also those whose time is over, whose tokens stay until they are cancelled.
        owes: ({ bids, asks }) => ({
          TESTUSD: total(bids.map((o: { price: bigint; lots: bigint }) => o.price * o.lots)),
          XLM: total(asks.map((o: { lots: bigint }) => o.lots * config.lot)),
        }),
      })),
    };
  },

  async rounds(address, { all, each }) {
    const stakes = once(await all(address, "StakeEvent", rounds.v0_1.StakeEvent), (e) => `${e.round} ${toBase58(e.player)}`);
    const numbers = once(stakes.map((e) => e.round as bigint));
    const closed = await each(numbers.map((round) => Rounds.v0_1.result.viewRequest({ address, args: { round } })));
    const results = new Map(numbers.map((round, i) => [round, closed[i]]));
    return {
      parts: stakes.map(({ round, player }) => ({
        ask: Rounds.v0_1.stakeOf.viewRequest({ address, args: { round, player } }),
        owes: ([up, down]) => lumens(results.get(round) ? wonOf(results.get(round), [up, down]) : up + down),
      })),
      // Each claim rounds down twice.
      loose: (more) => (more <= 2n * BigInt(stakes.length) ? "left by rounding" : undefined),
    };
  },

  async outgrow(address) {
    const books = Outgrow.v0_1.books.viewRequest({ address, args: undefined });
    return { parts: [{ ask: books, owes: ({ arena, dots, waiting, owed }) => lumens(arena + dots + waiting + owed), stays: true }] };
  },

  async tapline(address, { all }) {
    const [taps, settled, opened, closed] = await Promise.all(["TapEvent", "SettleEvent", "OpenEvent", "CloseEvent"].map((name) => all(address, name, tapline.v0_1[name as "TapEvent"])));
    const key = (e: any) => `${e.column} ${e.row} ${toBase58(e.player)}`;
    // Only a stake came back where nothing counted, and its player may have tapped there again. A square that counted is over.
    const done = new Set(settled!.filter((e) => e.counted).map(key));
    const last = new Map(taps!.map((e) => [key(e), e]));
    const shut = new Set(closed!.map((e) => e.column));
    return {
      parts: [
        { ask: Tapline.v0_1.free.viewRequest({ address, args: undefined }), owes: dollars, stays: true },
        ...opened!.filter((e) => !shut.has(e.column)).flatMap(({ column }) => [false, true].map((isAbove) => ({
          ask: Tapline.v0_1.room.viewRequest({ address, args: { column, isAbove } }),
          owes: (room: bigint | null) => dollars(room ?? 0n),
        }))),
        ...[...last.values()].filter((e) => !done.has(key(e))).map(({ column, row, player }) => ({
          ask: Tapline.v0_1.tapOf.viewRequest({ address, args: { column, row, player } }),
          // For what waits, all that it may win is set aside with it.
          owes: (tap: { payout: bigint; waits: { payout: bigint }[] } | null) => dollars(tap ? tap.waits.reduce((sum, wait) => sum + wait.payout, tap.payout) : 0n),
        })),
      ],
    };
  },
};

const { VITE_TAPLINE } = process.env;
const files = { exchange: ["market"], auction: ["app"], predict: ["app"], budget: ["app"], stream: ["app"], roulette: ["app"], coinflip: ["app"], outgrow: ["game"], tapline: ["market", "market-xlm"] };
let skipped = "";
const asked = process.argv.slice(2).map((one) => one.split("=") as [string, string]);
if (!asked.length) {
  for (const [name, all] of Object.entries(files)) {
    const page = name === "tapline" ? VITE_TAPLINE : process.env[`VITE_${name.toUpperCase()}`];
    assert(page, `VITE_${name.toUpperCase()} is not set`);
    for (const file of all) {
      const market: Response = await fetch(`${page}/${file}.json`, { signal: AbortSignal.timeout(20_000) });
      // It opens only once its pool is full.
      if (file === "market-xlm" && market.status === 404) {
        skipped = `. Tapline's XLM board wasn't looked at, as ${page} has no file of it`;
        console.log("no", "XLM board on this session");
        continue;
      }
      assert.equal(market.status, 200, `${page}/${file}.json`);
      asked.push([name, ((await market.json()) as { app: string }).app]);
    }
  }
}

let [short, unread, wrong, old] = [0, 0, 0, 0];
for (const [name, app] of asked) {
  assert(kinds[name], `There is no ${name} that holds money`);
  // One that is laid out in another way than this code expects must not keep the others from being checked.
  const found = await check(kinds[name], engineAddress(app)).catch((e) => {
    unread++;
    console.log("UNREAD", name, app.slice(0, 8), e.code === "contractDecodeFailed" ? "is from other code than this. Run live/owed.ts from the commit it was deployed from" : e.message);
  });
  if (!found) continue;
  const { rows, off, oldest, mayOwe, looked, live } = found;
  for (const { symbol, held, owes, gift, more, why } of rows) {
    if (!held && !owes) continue;
    if (more < 0n) short++;
    const rest = [gift && `${money(gift)} from the faucet`, more > 0n && `${money(more)} ${why ?? "more, which anyone may have sent it"}`, more < 0n && `${money(-more)} MISSING`];
    console.log(more < 0n ? "SHORT" : "ok", name, app.slice(0, 8), `holds ${money(held)} ${symbol}, owes ${money(owes)}`, ...rest.filter(Boolean).map((one) => `+ ${one}`));
  }
  if (off) {
    wrong++;
    console.log("OFF", name, app.slice(0, 8), off);
  }
  if (mayOwe) {
    old++;
    console.log("OLD", name, app.slice(0, 8), `may owe more: the session has let go of the events from before block ${oldest}, so what began before isn't counted`);
  } else if (oldest !== undefined) console.log("  ", `The events from before block ${oldest} are gone, and it holds nothing that they would have to explain but the faucet's gifts`);
  console.log("  ", `${looked} looked at, ${live} open`);
}
if (short || unread || wrong || old) throw new Error([short && `${short} hold less than they owe`, unread && `${unread} could not be read`, wrong && `${wrong} count wrongly what they owe`, old && `${old} may owe more than the session can still tell`].filter(Boolean).join(", "));
console.log(`Every contract ${skipped && "that was looked at "}holds what it owes${skipped}`);
process.exit(0);
