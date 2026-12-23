import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import type { Flyby } from "@flyby/sdk";
import { LOT } from "../src/market.ts";
import { DEFAULTS, STOCK } from "./quotes.ts";

const UNIT = 10_000_000n;
const XLM = toBase58(new Uint8Array(32).fill(1) as ContractAddress);
const DOLLAR = toBase58(new Uint8Array(32).fill(2) as ContractAddress);

type Order = { buy: boolean; price: bigint; lots: bigint; id: number };
const balances: Record<string, bigint> = { [XLM]: 10_000n * UNIT, [DOLLAR]: 6000n * UNIT };
let open: Order[] = [];
const locks = (o: Order) => (o.buy ? ([DOLLAR, o.price * o.lots] as const) : ([XLM, o.lots * BigInt(LOT)] as const));

/** The book: new offers replace the old ones, whose tokens come back. */
function replace(orders: Omit<Order, "id">[]) {
  for (const [token, amount] of open.map(locks)) balances[token]! += amount;
  open = orders.map((o, id) => ({ ...o, id }));
  for (const [token, amount] of open.map(locks)) balances[token]! -= amount;
}

const price = () => ({ price: 40_000_000n, at: BigInt(Date.now()) * 1_000_000n, fast: 1000n, slow: 1000n });
const sdk = await import("@flyby/sdk");
mock.module("@flyby/sdk", {
  namedExports: { ...sdk, run: async (_: unknown, orders: Omit<Order, "id">[]) => replace(orders) },
});
mock.module("@flyby/sdk/bindings/flyby_feed.ts", {
  namedExports: { FlybyFeed: { v0_1: { quote: { view: async () => ({ value: price() }) } } } },
});
const side = (buy: boolean) => open.filter((o) => o.buy === buy);
mock.module("../src/exchange.ts", {
  namedExports: {
    Exchange: {
      v0_1: {
        place: { invocation: (_: unknown, _gas: unknown, { orders }: { orders: Order[] }) => orders },
        orders: { view: async () => ({ value: { bids: side(true), asks: side(false) } }) },
      },
    },
  },
});
const saved = { stellar: "11".repeat(32), engine: "22".repeat(32), app: XLM, approved: XLM };
mock.module("../../saved.ts", {
  namedExports: { load: () => saved, save: () => {}, lasting: async () => {}, gather: async () => {} },
});
const { startMaker } = await import("./maker.ts");

async function until(what: string, holds: () => boolean) {
  for (const end = Date.now() + 20_000; !holds(); await sleep(20)) if (Date.now() > end) throw new Error(`Never: ${what}`);
}

test("a deposit that lands after its answer was lost is no gain, so the loss limit still stops the maker", async (t) => {
  let asked = 0;
  let landed = false;
  let traded = false;
  const flyby = {
    client: {},
    status: {
      network: {},
      tokens: [{ symbol: "XLM", engine: XLM, stellar: "xlm" }, { symbol: "TESTUSD", engine: DOLLAR, stellar: "usd" }],
      feeds: [{ name: "XLM/USD", engine: XLM }],
    },
    wallet: () => ({ account: { address: new Uint8Array(32).fill(3) } }),
    balance: async (token: Uint8Array) => balances[toBase58(token as ContractAddress)],
    deposit: async (_from: unknown, _token: unknown, _to: unknown, amount: bigint, kept: { set(xdr?: string): void }) => {
      if (asked++) return "hash";
      kept.set("signed");
      setTimeout(() => {
        traded = open.length > 0;
        landed = true;
        balances[XLM]! += amount;
      }, 3000);
      throw new Error("fetch failed");
    },
  } as unknown as Flyby;
  const said: string[] = [];
  const maker = await startMaker(flyby, {
    file: "", settings: DEFAULTS, stock: STOCK, report: (e) => said.push((e as { kind: string }).kind),
  });
  t.after(maker.stop);
  await until("the deposit", () => landed);
  assert.equal(traded, false);
  await until("offers", () => open.length > 0);
  // A tenth of all it has, where the limit is a twentieth.
  balances[XLM]! -= 8000n * UNIT;
  await until("the stop", () => said.includes("stopped for today"));
  assert.equal(open.length, 0);
});
