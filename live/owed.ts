// Compares what each app's contract holds with what it owes. It only reads, and the names are the ones in compose.yaml:
// VITE_GATEWAY=https://… VITE_TAPLINE=… and so on for each app node live/owed.ts
// A contract that was replaced is checked too if it is named: node live/owed.ts stream=<its address>
// Up or down's contract that had rounds is `rounds`.
import assert from "node:assert/strict";
import { engineAddress, openFlyby } from "@flyby/sdk";
import { type ContractAddress, type ContractViewRequest, derivePubkeyAccountAddress, pubkeyAccountPreimage, toBase58 } from "@thruputchain/client";
import { CryptographicScheme, ed25519PublicKey } from "@thruputchain/protocol";
import { auction, Auction } from "../apps/auction/src/auction.ts";
import { budget, Budgets } from "../apps/budget/src/budget.ts";
import { coinflip, Coinflip } from "../apps/coinflip/src/coinflip.ts";
import { Outgrow } from "../apps/outgrow/src/outgrow.ts";
import { exchange, Exchange } from "../apps/exchange/src/exchange.ts";
import { past } from "../apps/past.ts";
import { due as wonOf } from "../apps/predict/src/bet.ts";
import { predict, Predict } from "../apps/predict/src/predict.ts";
import { rounds, Predict as Rounds } from "../apps/predict/src/rounds.ts";
import { roulette, Roulette } from "../apps/roulette/src/roulette.ts";
import { due as paidOf, most, pays } from "../apps/roulette/src/table.ts";
import { stream, Streams } from "../apps/stream/src/stream.ts";
import { tapline, Tapline } from "../apps/tapline/src/tapline.ts";
import { ERC20, thruput_erc20_if } from "../sdk/src/bindings/flyby_token.ts";

/** One thing a contract is asked, and what it owes by the answer, by token. */
type Part = { ask: ContractViewRequest; owes: (answer: any) => Record<string, bigint>; stays?: boolean; /** Whether `says` counts it. */ isDue?: boolean };
type Kind = { decode: (event: any) => { topics: any; fields: any } | null; filter: (options: any) => any };
/** `loose` says whether more than it owes is no more than rounding, or what a game sets aside. */
type Owes = { parts: Part[]; loose?: (more: bigint) => string | undefined; /** What the contract itself says that the parts with `isDue` come to. */ says?: ContractViewRequest };

const { VITE_GATEWAY } = process.env;
assert(VITE_GATEWAY, "VITE_GATEWAY is not set");
const flyby = await openFlyby(VITE_GATEWAY, { background: true });
const { client, status } = flyby;
const { maxInvocations } = (await client.getServerLimits()).simulationBatch!;
/** So many requests are on their way at once. */
const ABREAST = 8;

const read = new Map<string, { events: any[]; until: bigint }>();
/** The first block that the session still has, for each contract whose older events are gone. */
const cut = new Map<string, bigint>();
/** Every event of a kind that a contract ever sent. Asked again, only the newer ones are read. */
async function all(address: ContractAddress, name: string, kind: Kind, topics?: object): Promise<any[]> {
  const key = `${toBase58(address)} ${name} ${topics ? Object.values(topics).map(toBase58) : ""}`;
  const known = read.get(key) ?? { events: [], until: -1n };
  const newer = await past(
    client,
    [kind.filter({ addresses: [address], ...(topics && { topics }) })],
    (event, block) => ({ block, ...kind.decode(event)! }),
    (seen) => seen.at(-1)!.block <= known.until,
    Infinity,
    undefined,
    undefined,
    (oldest) => name !== "gifts" && known.until < 0n && cut.set(toBase58(address), oldest),
  );
  const events = newer.filter(({ block }) => block > known.until).map(({ topics, fields }) => ({ ...topics, ...fields }));
  read.set(key, { events: [...known.events, ...events], until: newer[0]?.block ?? known.until });
  return read.get(key)!.events;
}

const once = <T>(list: T[], key: (one: T) => unknown = (one) => one) => [...new Map(list.map((one) => [key(one), one])).values()];
const dollars = (amount: bigint) => ({ TESTUSD: amount });
const lumens = (amount: bigint) => ({ XLM: amount });
const total = (list: bigint[]) => list.reduce((sum, one) => sum + one, 0n);
const faucet = derivePubkeyAccountAddress(pubkeyAccountPreimage({ scheme: CryptographicScheme.Ed25519, ed25519: ed25519PublicKey(engineAddress(status.account)) }));
const nobody = new Uint8Array(32) as unknown as ContractAddress;

const kinds: Record<string, (address: ContractAddress) => Promise<Owes>> = {
  async exchange(address) {
    const config = (await Exchange.v0_1.config.view({ client, address, args: undefined })).value;
    const owners = once((await all(address, "BookEvent", exchange.v0_1.BookEvent)).map((e) => e.owner as ContractAddress), toBase58);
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

  async auction(address) {
    const bids = once(await all(address, "BidEvent", auction.v0_1.BidEvent), (e) => `${e.auction} ${toBase58(e.bidder)}`);
    const ids = once(bids.map((e) => e.auction as bigint));
    const sales = await each(ids.map((id) => Auction.v0_1.sale.viewRequest({ address, args: { auction: id } })));
    const tops = new Map(ids.map((id, i) => [id, sales[i].top as bigint]));
    return {
      parts: [
        ...[...tops].map(([id, top]) => ({
          ask: Auction.v0_1.sale.viewRequest({ address, args: { auction: id } }),
          owes: (sale: { over: boolean; best: unknown }) => lumens(!sale.over && sale.best ? top : 0n),
        })),
        ...bids.map(({ auction: id, bidder }) => ({
          ask: Auction.v0_1.bidOf.viewRequest({ address, args: { auction: id, bidder } }),
          owes: (bid: unknown) => lumens(bid ? tops.get(id)! : 0n),
        })),
      ],
    };
  },

  async predict(address) {
    const [told, ended] = await Promise.all([all(address, "BetEvent", predict.v0_1.BetEvent), all(address, "SettleEvent", predict.v0_1.SettleEvent)]);
    // Each comes again with its start price.
    const bets = once(told, (e) => String(e.bet.id));
    const done = new Set(ended.map((e) => e.bet.id as bigint));
    return {
      parts: [
        { ask: Predict.v0_1.bank.viewRequest({ address, args: undefined }), owes: lumens, stays: true },
        ...bets.filter((e) => !done.has(e.bet.id)).map(({ player, bet }) => ({
          ask: Predict.v0_1.look.viewRequest({ address, args: { player, after: bet.id - 1n } }),
          // The stake, and as much from the bank.
          owes: ({ bets: [first] }: { bets: { id: bigint }[] }) => lumens(first?.id === bet.id ? 2n * bet.stake : 0n),
          isDue: true,
        })),
      ],
      says: Predict.v0_1.owed.viewRequest({ address, args: undefined }),
    };
  },

  async rounds(address) {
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

  async budget(address) {
    const ids = once((await all(address, "FundEvent", budget.v0_1.FundEvent)).map((e) => e.budget as bigint));
    return { parts: ids.map((id) => ({ ask: Budgets.v0_1.budget.viewRequest({ address, args: { id } }), owes: (b) => lumens(b.over ? 0n : b.left) })) };
  },

  async stream(address) {
    const ids = once((await all(address, "FundEvent", stream.v0_1.FundEvent)).map((e) => e.stream as bigint));
    return { parts: ids.map((id) => ({ ask: orShorter(Streams.v0_1.stream.viewRequest({ address, args: { id } })), owes: (s) => lumens(s.over ? 0n : s.left + s.owed) })) };
  },

  async roulette(address) {
    const bets = once(await all(address, "BetEvent", roulette.v0_1.BetEvent), (e) => `${e.round} ${toBase58(e.player)}`);
    const rounds = once(bets.map((e) => e.round as bigint));
    const landed = await each(rounds.map((round) => Roulette.v0_1.ball.viewRequest({ address, args: { round } })));
    const balls = new Map(rounds.map((round, i) => [round, landed[i]]));
    const open = [...balls.values()].filter((ball) => ball && Number(ball.stage) < 2).length;
    const says = Roulette.v0_1.owed.viewRequest({ address, args: undefined });
    const counts: any = (await client.readViews({ calls: [says] })).results[0];
    return {
      parts: [
        { ask: Roulette.v0_1.bank.viewRequest({ address, args: undefined }), owes: dollars, stays: true },
        ...bets.map(({ round, player }) => ({
          ask: Roulette.v0_1.betsOf.viewRequest({ address, args: { round, player } }),
          owes: (mine: bigint[]) => dollars(Number(balls.get(round)?.stage) === 2 ? paidOf(mine, Number(balls.get(round).number)) : total(mine)),
          // Landed or void.
          isDue: Number(balls.get(round)?.stage) >= 2,
        })),
      ],
      // A table from before it counted that itself has no such call.
      says: counts.kind === "abort" && counts.exception.kind === "unknown" ? undefined : says,
      // The bank sets whole seats aside for a round, 20 at the most, and no call says how many.
      loose: (more) => (open && more % SEAT === 0n && more <= 20n * SEAT * BigInt(open) ? `set aside for ${open} open round${open > 1 ? "s" : ""}` : undefined),
    };
  },

  async coinflip(address) {
    const players = once((await all(address, "TossEvent", coinflip.v0_1.TossEvent)).map((e) => e.player as ContractAddress), toBase58);
    const stakes = once((await all(address, "SeatEvent", coinflip.v0_1.SeatEvent)).map((e) => e.stake as bigint));
    return {
      parts: [
        { ask: Coinflip.v0_1.bank.viewRequest({ address, args: undefined }), owes: lumens, stays: true },
        ...stakes.map((stake) => ({
          ask: Coinflip.v0_1.look.viewRequest({ address, args: { player: nobody, stakes: [stake] } }),
          owes: ({ seats }: { seats: { stake: bigint }[] }) => lumens(total(seats.map((seat) => seat.stake))),
        })),
        ...players.map((player) => ({
          ask: Coinflip.v0_1.look.viewRequest({ address, args: { player, stakes: [] } }),
          // Whoever has the other side sees the same coin.
          owes: ({ flip }: { flip: { player: { address: ContractAddress }; stake: bigint } | null }) =>
            lumens(flip && toBase58(flip.player.address) === toBase58(player) ? 2n * flip.stake : 0n),
        })),
      ],
    };
  },

  async outgrow(address) {
    const books = Outgrow.v0_1.books.viewRequest({ address, args: undefined });
    return { parts: [{ ask: books, owes: ({ arena, dots, waiting, owed }) => lumens(arena + dots + waiting + owed), stays: true }] };
  },

  async tapline(address) {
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

/** Also reads the answer of a contract from before its record got an optional field at the end. */
function orShorter({ request, method }: ContractViewRequest): ContractViewRequest {
  const decodeViewOutcome: typeof method.decodeViewOutcome = (answer) => {
    try {
      return method.decodeViewOutcome(answer);
    } catch (e) {
      const { output } = answer;
      if (!("returnData" in output)) throw e;
      return method.decodeViewOutcome({ ...answer, output: { ...output, returnData: Uint8Array.of(...output.returnData, 0) } });
    }
  };
  return { request, method: { ...method, decodeViewOutcome } };
}

const SEAT = most(0) * BigInt(pays(0) - 1) + 3n * most(37) * BigInt(pays(37) - 1) + 2n * most(43) * BigInt(pays(43) - 1);

/** The answers to any number of questions. Those that fit in one request are of the same block. */
async function each(calls: ContractViewRequest[]) {
  const groups = Array.from({ length: Math.ceil(calls.length / maxInvocations) }, (_, i) => calls.slice(i * maxInvocations, (i + 1) * maxInvocations));
  const answers: any[] = [];
  for (let i = 0; i < groups.length; i += ABREAST) {
    const some = await Promise.all(groups.slice(i, i + ABREAST).map((group) => client.readViews({ calls: group })));
    for (const { results } of some) for (const one of results as any[]) {
      if (one.kind !== "return") throw new Error(`A contract did not answer: ${JSON.stringify(one, (_, v) => (typeof v === "bigint" ? String(v) : v)).slice(0, 200)}`);
      answers.push(one.value);
    }
  }
  return answers;
}

/** What a contract holds and owes of each token. The first look finds what is still open, so that the second is quick
 * enough to be of one block. When it is not, or something began in between, the two differ and it looks again. */
async function check(name: string, address: ContractAddress) {
  const tokens = status.tokens.map(({ symbol, engine }) => ({ symbol, engine: engineAddress(engine) }));
  const holds = tokens.map(({ engine }) => ERC20.v0_1.getBalanceOf.viewRequest({ address: engine, args: { addr: address } }));
  for (let tries = 1; ; tries++) {
    const { parts, loose, says } = await kinds[name]!(address);
    // A contract gets its storage from the faucet, which gives dollars with it. They are nobody's.
    const gifts = await Promise.all(tokens.map(async ({ engine }) => total((await all(engine, "gifts", thruput_erc20_if.v0_1.events.TransferEvent, { from: faucet })).filter((e) => toBase58(e.to) === toBase58(address)).map((e) => e.amount))));
    const first = await each(parts.map(({ ask }) => ask));
    const live = parts.filter(({ owes, stays }, i) => stays || Object.values(owes(first[i])).some((amount) => amount > 0n));
    const now = await each([...holds, ...live.map(({ ask }) => ask), ...(says ? [says] : [])]);
    const owed = live.map(({ owes }, i) => owes(now[tokens.length + i]));
    const rows = tokens.map(({ symbol }, i) => {
      const [held, gift] = [now[i] as bigint, gifts[i]!];
      const owes = total(owed.map((one) => one[symbol] ?? 0n));
      const more = held - owes - gift;
      return { symbol, held, owes, gift, more, why: more ? loose?.(more) : "" };
    });
    const due = total(owed.flatMap((one, i) => (live[i]!.isDue ? Object.values(one) : [])));
    // It also counts what began in blocks that are gone.
    const off = says && (cut.has(toBase58(address)) ? now.at(-1) < due : now.at(-1) !== due) ? `says that it owes ${money(now.at(-1))}, and what is open comes to ${money(due)}` : undefined;
    if (tries < 20 && (off || rows.some(({ why }) => why === undefined))) continue;
    return { rows, off, looked: parts.length, live: live.length };
  }
}

const { VITE_TAPLINE } = process.env;
const files = { exchange: ["market"], auction: ["app"], predict: ["app"], budget: ["app"], stream: ["app"], roulette: ["app"], coinflip: ["app"], outgrow: ["game"], tapline: ["market", "market-xlm"] };
const asked = process.argv.slice(2).map((one) => one.split("=") as [string, string]);
if (!asked.length) {
  for (const [name, all] of Object.entries(files)) {
    const page = name === "tapline" ? VITE_TAPLINE : process.env[`VITE_${name.toUpperCase()}`];
    assert(page, `VITE_${name.toUpperCase()} is not set`);
    for (const file of all) {
      const market: Response = await fetch(`${page}/${file}.json`, { signal: AbortSignal.timeout(20_000) });
      assert.equal(market.status, 200, `${page}/${file}.json`);
      asked.push([name, ((await market.json()) as { app: string }).app]);
    }
  }
}

const money = (amount: bigint) => (Number(amount) / 1e7).toLocaleString("en", { minimumFractionDigits: 7 });
let [short, unread, wrong, old] = [0, 0, 0, 0];
for (const [name, app] of asked) {
  assert(kinds[name], `There is no ${name} that holds money`);
  // One that is laid out in another way than this code expects must not keep the others from being checked.
  const found = await check(name, engineAddress(app)).catch((e) => {
    unread++;
    console.log("UNREAD", name, app.slice(0, 8), e.code === "contractDecodeFailed" ? "is from other code than this. Run live/owed.ts from the commit it was deployed from" : e.message);
  });
  if (!found) continue;
  const { rows, off, looked, live } = found;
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
  const oldest = cut.get(app);
  if (oldest !== undefined) {
    old++;
    console.log("OLD", name, app.slice(0, 8), `may owe more: the session has let go of the events from before block ${oldest}, so what began before isn't counted`);
  }
  console.log("  ", `${looked} looked at, ${live} open`);
}
if (short || unread || wrong || old) throw new Error([short && `${short} hold less than they owe`, unread && `${unread} could not be read`, wrong && `${wrong} count wrongly what they owe`, old && `${old} may owe more than the session can still tell`].filter(Boolean).join(", "));
console.log("Every contract holds what it owes");
process.exit(0);
