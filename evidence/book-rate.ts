// How many calls a second change one book of Exchange, on an engine of its own: a maker who moves all of 16 offers in each call, 10 and 50
// people who each move one, and the maker beside 10 people. Everyone waits for the answer before the next call, looks for it every 5 ms, and
// sends a call again that lost its turn, as the SDK's `run` does. The calls go straight to the engine, with no gateway or network between.
// The maker's offers are made by our market maker's own rule, for a price that goes up and down by 0.04%.
// The engine waits until its folder has each block, so it matters where that is. TMPDIR names the place, and the output says it.
// Usage: FLYBY_ENGINE=<folder of the engine> node evidence/book-rate.ts [seconds] [port] [share | makers | rule | long | trimmed | disk]
// With the word share it measures only which part of the calls the maker gets beside 10 people: with 2 to 16 offers in each call, with
// 16 whose amounts change so that a call moves both tokens or one, and with the same 16 again, which moves none. Each case comes twice, in
// this order and back.
// With the word makers there are ten of them, and each moves its offers four times a second, to the price of that moment: first one offer on each
// side, then three, the most for which a side of the book has room. One that has no answer yet when its next move is due leaves that one out.
// With the word rule the maker has a new price in each call, and places what our market maker would: once what it wants for that price, and once
// with the amounts changed so that both sums stay, which moves no token. Both come twice, in this order and back.
// With the word long it measures only the maker beside 10 people, and says every 10 s how it goes, and what the engine and the disk did.
// With trimmed it does the same while old blocks go after three minutes, as a session lets them go after hours or days.
// With disk there is no engine: it appends 4 KiB to a file, waits until the disk has it, and says every 10 s how long that took.
// It needs no Stellar network, and everything it makes is gone when it ends.

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statfsSync, statSync, writeSync } from "node:fs";
import { open as openFile } from "node:fs/promises";
import { cpus, loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setImmediate as turn, setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { connect, deploy, fund, gas, NoAnswer, openWallet, run, TOKEN, toEngine, type Wallet } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { StrKey } from "@stellar/stellar-sdk";
import { type ContractAddress, Ed25519Signer, toBase58 } from "@thruputchain/client";
import { answers } from "../apps/exchange/src/book.ts";
import { Exchange } from "../apps/exchange/src/exchange.ts";
import { LEAST, LOT } from "../apps/exchange/src/market.ts";
import { DEFAULTS, level, type Offer, quotes as quoted } from "../apps/exchange/maker/quotes.ts";
import { engineCode } from "../gateway/src/artifacts.ts";
import { findEngine } from "../gateway/src/install.ts";
import { startNewest } from "../gateway/src/newest.ts";
import { startNode } from "../gateway/src/node.ts";
import { GAP_MS } from "../gateway/src/pace.ts";

const [SECONDS = 20, PORT = 9940] = process.argv.slice(2, 4).map(Number);
const only = process.argv[4];
assert(SECONDS > 0 && PORT > 0 && [undefined, "share", "makers", "rule", "long", "trimmed", "disk"].includes(only), "Usage: node evidence/book-rate.ts [seconds] [port] [share | makers | rule | long | trimmed | disk]");
/** What a lot costs, in the dollar's smallest unit: $0.25 for one XLM. */
const PRICE = 25_000;
const OFFERS = 16;
/** What the maker quotes with, half in each token: lots, and the dollar's smallest unit. */
const FUNDS = { base: 1_000_000, quote: 1_000_000 * PRICE };
const { place, orders } = Exchange.v0_1;

const engine = only === "disk" ? undefined : await findEngine();
assert(engine || only === "disk", "There is no engine here. FLYBY_ENGINE can name its folder");
const dir = mkdtempSync(join(tmpdir(), "flyby-book-"));
const signer = Ed25519Signer.fromSeed(randomBytes(32));
let node: Awaited<ReturnType<typeof startNode>> | undefined;
const end = async () => {
  await node?.stop();
  rmSync(dir, { recursive: true, force: true });
};
process.once("SIGINT", () => void end().then(() => process.exit(130)));

const proc = (path: string) => (existsSync(path) ? readFileSync(path, "utf8") : "");
/** The disk under the folder so far: writes, the milliseconds they took, flushes, and theirs. Only Linux says, and elsewhere they aren't numbers. */
function disk() {
  const { dev } = statSync(dir), at = `${(dev >> 8) & 0xfff} ${(dev & 0xff) | ((dev >> 12) & 0xfff00)} `;
  const all = proc("/proc/diskstats").split("\n").map((line) => line.trim().replace(/ +/g, " ")).find((line) => line.startsWith(at))?.split(" ").map(Number) ?? [];
  return [all[7] ?? NaN, all[10] ?? NaN, all[18] ?? NaN, all[19] ?? NaN] as const;
}
const each = (count: number, ms: number, digits: number) => (Number.isNaN(count) ? "unknown" : `${count.toFixed(0)}, ${(count ? ms / count : 0).toFixed(digits)}`);
async function diskAlone() {
  const file = openSync(join(dir, "write"), "w"), page = Buffer.alloc(4096, 1), began = performance.now(), end = began + SECONDS * 1000;
  console.log(`${new Date().toISOString()} ${dir}\nuntil s | writes/s | ms at the median | flushes/s, ms each`);
  for (let i = 1; performance.now() < end; i++) {
    const from = performance.now(), before = disk(), took: number[] = [];
    for (; performance.now() < Math.min(end, began + i * 10_000); await turn()) {
      const start = performance.now();
      writeSync(file, page);
      fsyncSync(file);
      took.push(performance.now() - start);
    }
    const to = performance.now(), seconds = (to - from) / 1000, [flushes, ms] = disk().slice(2).map((n, k) => n - before[k + 2]!) as [number, number];
    console.log([((to - began) / 1000).toFixed(0), (took.length / seconds).toFixed(0), took.sort((a, b) => a - b)[took.length >> 1]!.toFixed(2), each(flushes / seconds, ms / seconds, 2)].join(" | "));
  }
  closeSync(file);
}
if (only === "disk") {
  await diskAlone().finally(end);
  process.exit();
}

try {
  node = await startNode({ dir, operator: toBase58(signer.publicKey.ed25519), port: PORT, blockMs: 10 });
  const client = await connect(node.url), owner = openWallet(client, signer);
  const height = async () => Number((await client.getChainTip()).blockHeight);
  const token = () => deploy(owner, engineCode("flyby_token"), 100n * TOKEN, (at) => ERC20.v0_1.initialize.invocation(at, gas(), { administrator: owner.account.address }));
  const base = await token(), quote = await token();
  const feed = await deploy(owner, engineCode("flyby_feed"), 100n * TOKEN, (at) => FlybyFeed.v0_1.initialize.invocation(at, gas(), { keeper: owner.account.address }));
  await run(owner, FlybyFeed.v0_1.push.invocation(feed, gas(), { price: 25_000_000n, seen: 0n, until: 2n ** 64n - 1n }));
  // Nothing is saved on Stellar here, so any address will do for that.
  const link = { port: owner.account.address, home: toEngine(StrKey.encodeContract(randomBytes(32))) };
  const book = await deploy(owner, engineCode("exchange"), 150n * TOKEN, (at) =>
    Exchange.v0_1.initialize.invocation(at, gas(), { base, quote, lot: BigInt(LOT), least: BigInt(LEAST), feed, link }));

  // As a session says it to the SDK, which then gives each call 1,500 blocks.
  const accounts = Array.from({ length: 51 }, () => openWallet(client, Ed25519Signer.fromSeed(randomBytes(32)), GAP_MS));
  for (const wallet of accounts) {
    const receiver: ContractAddress = wallet.account.address;
    await fund(owner, receiver, 1000n * TOKEN);
    for (const at of [base, quote]) {
      await run(owner, ERC20.v0_1.mint.invocation(at, gas(), { receiver, amount: 10_000n * TOKEN }));
      await run(wallet, ERC20.v0_1.adjustAllowance.invocation(at, gas(), { spender: book, difference: 10n ** 15n }));
    }
  }
  const [maker, ...people] = accounts as [Wallet, ...Wallet[]];

  const offer = (buy: boolean, behind: number, lots: bigint) => ({ buy, price: BigInt(buy ? PRICE - 10 - behind : PRICE + 10 + behind), lots, rest: true, until: 0n });
  type Sent = { ms: number; block?: number; gas?: bigint; at: number; isMaker: boolean };
  type Caller = (add: (one: Sent) => void, isOver: () => boolean) => Promise<void>;
  /** One without an answer, as it never got its turn, counts with the time it waited. */
  const timed = async (add: (one: Sent) => void, isMaker: boolean, send: () => ReturnType<typeof run>) => {
    const from = performance.now();
    const receipt = await send().then((sent) => sent.receipt, (e) => {
      if (e instanceof NoAnswer) return undefined;
      throw e;
    });
    const at = performance.now();
    add({ ms: at - from, block: receipt && Number(receipt.blockHeight), gas: receipt?.gasUsed, at, isMaker });
    return receipt;
  };
  type Offers = ReturnType<typeof offer>[];
  /** One ladder and the other in turn. */
  const inTurn = (...ladders: [Offers, Offers]) => {
    let by = 1;
    return () => ladders[(by = 1 - by)]!;
  };
  /** Replaces all of an account's offers in each call. The contract moves tokens only where a side's sum changes. */
  const moves = (wallet: Wallet, next: () => Offers): Caller => async (add, isOver) => {
    const put = (orders: Offers) => run(wallet, place.invocation(book, gas(), { orders, replace: true }), place);
    let receipt: Awaited<ReturnType<typeof timed>>, ladder: Offers = [];
    while (!isOver()) {
      ladder = next();
      receipt = await timed(add, wallet === maker, () => put(ladder));
      const placed = receipt && answers(receipt);
      assert(!placed || (placed.length === ladder.length && placed.every(({ open }, i) => open === ladder[i]!.lots)));
    }
    const { value, stateBlockHeight } = await orders.view({ client, address: book, args: { owner: wallet.account.address } });
    // A view can be from before the call.
    assert(!receipt || stateBlockHeight < receipt.blockHeight || value.bids.length + value.asks.length === ladder.length);
    await put([]);
  };
  const placed = (offers: Offer[]) => offers.map((o) => ({ buy: o.buy, price: BigInt(o.price), lots: BigInt(o.lots), rest: true, until: 0n }));
  const sums = (offers: Offers) => [true, false].map((buy) => offers.reduce((sum, o) => sum + (o.buy === buy ? (buy ? o.price : 1n) * o.lots : 0n), 0n));
  const quotes = (offers = OFFERS, tokens = 2) => {
    const ladder = (price: number, base = FUNDS.base) => placed(quoted(price, 0, { ...FUNDS, base }, { ...DEFAULTS, levels: offers / 2 }));
    const one = ladder(PRICE), next = ladder(PRICE * 1.0004, FUNDS.base + 1000);
    // To move one token the asks keep their amounts at the new prices. To move none the same offers are placed anew.
    const other = tokens === 2 ? next : tokens === 1 ? next.map((o, i) => (o.buy ? o : { ...o, lots: one[i]!.lots })) : one;
    const [before, after] = [one, other].map(sums);
    assert(one.length === offers && other.length === offers && before!.filter((sum, i) => sum !== after![i]).length === tokens);
    return moves(maker, inTurn(one, other));
  };
  const person = (wallet: Wallet, i: number) => moves(wallet, inTurn([offer(i % 2 === 0, 20 + i, 500n)], [offer(i % 2 === 0, 30 + i, 501n)]));

  async function measure(what: string, callers: Caller[], offers = OFFERS, all: Sent[] = []) {
    const first = await height(), end = performance.now() + SECONDS * 1000, before = performance.eventLoopUtilization(), was = disk();
    const [[busy, now]] = await Promise.all([
      sleep(SECONDS * 1000).then(() => [performance.eventLoopUtilization(before).utilization, disk()] as const),
      ...callers.map((call) => call((one) => all.push(one), () => performance.now() > end)),
    ]);
    // The rate leaves out what was answered later, when fewer compete. How long a call took counts those too, as they are often the slow ones.
    const inTime = all.filter((one) => one.block && one.at <= end), late = all.filter((one) => one.at > end), blocks = new Map<number, number>();
    for (const { block } of inTime) blocks.set(block!, (blocks.get(block!) ?? 0) + 1);
    // One by one: a call takes no more than about 120,000 arguments.
    const most = (some: Iterable<number>) => [...some].reduce((a, b) => Math.max(a, b), 0);
    const made = most(blocks.keys()) - first, a = (n: number) => (n / SECONDS).toFixed(0);
    const took = (some: Sent[]) => {
      const ms = some.map((one) => one.ms).sort((a, b) => a - b);
      return `${ms[Math.floor(ms.length / 2)]!.toFixed(0)} ms at the median, and ${ms[Math.floor(ms.length * 0.95)]!.toFixed(0)} ms at most for 95 of 100; ${some.filter((one) => !one.block).length} of ${some.length} had no answer`;
    };
    const [flushes, flushMs] = now.slice(2).map((n, i) => n - was[i + 2]!) as [number, number];
    console.log(`${what}: ${a(inTime.length)} calls a second, with this script itself busy ${(busy * 100).toFixed(0)}% of the time`);
    console.log(`  ${a(made)} blocks a second, ${blocks.size} of ${made} with a call, at most ${most(blocks.values())} in one`);
    console.log(`  a call took ${took(all)}. ${late.length} ended after the ${SECONDS} s, and count only here`);
    if (flushes) console.log(`  the disk took ${(flushMs / flushes).toFixed(1)} ms for a flush, and made ${(flushes / made).toFixed(1)} for each block`);
    const own = all.filter((one) => one.isMaker), ownInTime = inTime.filter((one) => one.isMaker).length;
    if (own.length) console.log(`  the maker: ${(ownInTime / SECONDS).toFixed(1)} calls a second, ${a(ownInTime * offers)} offers placed a second; a call took ${took(own)}`);
    if (only !== "share" && only !== "rule") return;
    const gas = (some: Sent[]) => {
      const used = some.flatMap((one) => one.gas ?? []).sort((a, b) => Number(a - b));
      return Number(used[Math.floor(used.length / 2)]).toLocaleString("en");
    };
    console.log(`  the maker had ${((100 * ownInTime) / inTime.length).toFixed(1)}% of the calls, where an equal share is ${(100 / callers.length).toFixed(1)}%. A call used ${gas(own)} gas at the median, and one of the people's ${gas(all.filter((one) => !one.isMaker))}`);
  }

  const EVERY = 250;
  /** Ten makers who each have a move due four times a second, from moments of their own. */
  async function tenMakers(levels: number) {
    const [due, late] = [SECONDS * (1000 / EVERY), [] as number[]], began = performance.now() + 500, was = disk();
    const makers = await Promise.all(people.slice(0, 10).map(async (wallet, i) => {
      const waits: number[] = [], refused: string[] = [], first = began + (i * EVERY) / 10;
      for (let n = 0; n < due; n = Math.max(n + 1, Math.ceil((performance.now() - first) / EVERY))) {
        const at = first + n * EVERY;
        await sleep(Math.max(0, at - performance.now()));
        late.push(performance.now() - at);
        const price = PRICE * (1 + Math.random() * 0.0004), orders = quoted(price, 0, FUNDS, { ...DEFAULTS, levels }).map((o) => ({ buy: o.buy, price: BigInt(o.price), lots: BigInt(o.lots), rest: true, until: 0n }));
        await run(wallet, place.invocation(book, gas(), { orders, replace: true }), place).then(({ receipt }) => {
          const placed = answers(receipt);
          assert(placed.length === levels * 2 && placed.every(({ open }, k) => open === orders[k]!.lots));
          waits.push(performance.now() - at);
        }, (e: Error) => refused.push(`${e.name}: ${e.message}`));
      }
      return { waits, refused };
    }));
    const [flushes, flushMs] = disk().slice(2).map((n, i) => n - was[i + 2]!) as [number, number];
    for (const wallet of people.slice(0, 10)) await run(wallet, place.invocation(book, gas(), { orders: [], replace: true }), place);
    const all = due * 10, waits = makers.flatMap((one) => one.waits).sort((a, b) => a - b), refused = makers.flatMap((one) => one.refused), sent = waits.length + refused.length;
    const of = (n: number, whole = all) => `${n} (${((100 * n) / whole).toFixed(1)}%)`, at = (part: number) => waits[Math.min(waits.length - 1, Math.floor(waits.length * part))]?.toFixed(0);
    const each = makers.map((one) => (100 * one.waits.length) / due);
    console.log(`Ten makers with ${levels * 2} offers each, who each move all of them four times a second for ${SECONDS} s: ${all} moves were due`);
    console.log(`  sent: ${of(sent)}. The other ${all - sent} were left out, as the maker had no answer to its last one yet`);
    console.log(`  took effect: ${of(waits.length)}, and ${of(waits.filter((ms) => ms < EVERY).length)} before the maker's next one was due`);
    console.log(`  refused: ${of(refused.length)}${[...new Set(refused)].map((why) => `\n    ${refused.filter((one) => one === why).length} times ${why}`).join("")}`);
    console.log(`  the wait, from when a move was due until its answer: ${at(0.5)} ms at the median, ${at(0.95)} ms at most for 95 of 100, and ${at(1)} ms at the longest`);
    console.log(`  of each maker's moves, ${Math.min(...each).toFixed(1)}% to ${Math.max(...each).toFixed(1)}% took effect. This script sent one ${late.sort((a, b) => a - b)[Math.floor(late.length * 0.95)]!.toFixed(0)} ms late at most, for 95 of 100`);
    if (flushes) console.log(`  the disk took ${(flushMs / flushes).toFixed(1)} ms for a flush`);
  }

  /** How long a small write takes until this folder has it. */
  async function writeMs() {
    const file = await openFile(join(dir, "write"), "w"), from = performance.now();
    await file.write(Buffer.alloc(4096, 1));
    await file.sync();
    const ms = performance.now() - from;
    await file.close();
    return ms;
  }

  /** What the engine's processes have used so far, and the disk under its folder. Only Linux says. */
  function used() {
    let [cpu, mb] = [0, 0];
    for (const pid of existsSync("/proc/self") ? readdirSync("/proc").filter((name) => /^\d+$/.test(name)) : []) {
      if (!proc(`/proc/${pid}/cmdline`).includes("thruput") && !proc(`/proc/${pid}/comm`).startsWith("hog")) continue;
      const stat = proc(`/proc/${pid}/stat`).split(") ")[1]?.split(" ");
      cpu += (Number(stat?.[11] ?? 0) + Number(stat?.[12] ?? 0)) / 100;
      mb += Number(/^write_bytes: (\d+)/m.exec(proc(`/proc/${pid}/io`))?.[1] ?? 0) / 1e6;
    }
    return [cpu, mb, ...disk()] as const;
  }
  /** Says every 10 s what happened in them. */
  async function watch(all: Sent[], signal: AbortSignal) {
    const began = performance.now();
    console.log("  until s | calls/s | maker's | blocks/s | write ms | script busy | engine CPUs | its MB/s | disk writes/s, ms each | flushes/s, ms each | MB of its database, blocks and index");
    for (let i = 1, before = used(), made = await height(), loop = performance.eventLoopUtilization(); !signal.aborted; i++) {
      const [from, writes] = [performance.now(), [] as number[]];
      while (performance.now() < began + i * 10_000 && !signal.aborted) {
        await sleep(500);
        writes.push(await writeMs());
      }
      const [to, tip, now] = [performance.now(), await height(), used()], seconds = (to - from) / 1000;
      const some = all.filter((one) => one.block && one.at > from && one.at <= to), a = now.map((n, k) => (n - before[k]!) / seconds);
      const busy = performance.eventLoopUtilization(loop).utilization;
      if (signal.aborted) return;
      // Files come and go under it, which it says as an error.
      const sizes = await Promise.all(["ramdb", "events", "indexer"].map((name) => promisify(execFile)("du", ["-sm", join(dir, "chain", name)]).catch((e: { stdout: string }) => e).then(({ stdout }) => parseInt(stdout))));
      console.log("  " + [((to - began) / 1000).toFixed(0), (some.length / seconds).toFixed(1), (some.filter((one) => one.isMaker).length / seconds).toFixed(1), ((tip - made) / seconds).toFixed(0),
        writes.sort((x, y) => x - y)[writes.length >> 1]!.toFixed(2), `${(busy * 100).toFixed(0)}%`, a[0]!.toFixed(2), a[1]!.toFixed(1), each(a[2]!, a[3]!, 1), each(a[4]!, a[5]!, 1), sizes.join(", ")].join(" | "));
      [before, made, loop] = [now, tip, performance.eventLoopUtilization()];
    }
  }

  const TMPFS = 0x01021994;
  console.log(`${new Date().toISOString()}, ${cpus()[0]?.model}, load ${loadavg().map((n) => n.toFixed(1)).join(" ")}`);
  console.log(engine!.version);
  for (const name of ["thruput", "hog-devnode"]) {
    const file = join(engine!.folder, name);
    if (existsSync(file)) console.log(`${name} SHA-256 ${createHash("sha256").update(readFileSync(file)).digest("hex")}`);
  }
  const writes: number[] = [];
  while (writes.length < 200) writes.push(await writeMs());
  console.log(`The engine waits after each block until its folder has it. That is ${dir}, ${statfsSync(dir).type === TMPFS ? "in memory" : "on a disk"}, where a write of 4 KiB took ${writes.sort((a, b) => a - b)[100]!.toFixed(2)} ms`);
  const ten = people.slice(0, 10).map(person);
  if (only === "share") {
    const cases = [[2, 2], [4, 2], [8, 2], [16, 2], [16, 1], [16, 0]] as const;
    for (const [offers, tokens] of [...cases, ...cases.toReversed()]) {
      await measure(`The maker beside 10 people, ${tokens ? `with ${offers} offers and ${tokens === 2 ? "both tokens" : "one token"} moved in each call` : `placing the same ${offers} offers again, which moves no token`}`, [quotes(offers, tokens), ...ten], offers);
    }
  } else if (only === "makers") {
    for (const levels of [1, 3, 3, 1]) await tenMakers(levels);
  } else if (only === "rule") {
    for (const isKept of [false, true, true, false]) {
      let open: Offer[] = [], calls = 0, same = 0;
      // Within 0.04%, so that it never trades with the people.
      const next = () => {
        const price = PRICE * (1 + Math.random() * 0.0004), wanted = quoted(price, 0, FUNDS, DEFAULTS), last = open;
        open = isKept && last.length ? level(wanted, last, price, FUNDS, DEFAULTS) : wanted;
        calls++;
        if (String(sums(placed(open))) === String(sums(placed(last)))) same++;
        return placed(open);
      };
      await measure(`The maker beside 10 people, at a new price in each call, ${isKept ? "with both sums kept" : "as it wants"}`, [moves(maker, next), ...ten]);
      console.log(`  ${same} of its ${calls} calls kept both sums`);
    }
  } else if (only) {
    // The session itself, which would first put these blocks elsewhere, isn't here.
    const newest = only === "trimmed" && startNewest({
      dir, hours: 0.05, tip: height, unread: () => Infinity, copied: node.copied, count: async (at) => at, pack: async () => {}, forget: async () => {}, onError: console.error,
    });
    const all: Sent[] = [], over = new AbortController(), watching = watch(all, over.signal);
    // An error there is thrown below. Unheard until then, it would end the script and leave the engine.
    watching.catch(() => {});
    // Both end before the engine does, also after an error.
    await measure("The maker beside 10 people", [quotes(), ...ten], OFFERS, all).finally(async () => {
      over.abort();
      if (newest) await newest.stop();
      await watching;
    });
    if (newest) console.log(`The first block that is still there: ${newest.oldest()}`);
    const log = readFileSync(join(dir, "chain/indexer/indexer-db/LOG"), "utf8").split("\n");
    console.log(`From the log of the engine's index:\n${log.filter((line) => /flush_started|flush_finished|compaction_started|compaction_finished|[Ss]tall(ing|ed)|Creating new/.test(line)).map((line) => line.slice(0, 220)).join("\n")}`);
  } else {
    await measure("A maker with 16 offers", [quotes()]);
    for (const many of [10, 50]) await measure(`${many} people who each move one offer`, people.slice(0, many).map(person));
    await measure("The maker beside 10 people", [quotes(), ...ten]);
  }
} finally {
  await end();
}
