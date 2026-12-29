import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mock, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { toBase58 } from "@thruputchain/client";
import * as sdk from "@flyby/sdk";
import { flyby_engine, FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { address, anything } from "./pretend.ts";
import * as signin from "./signin.ts";
import { Exchange } from "./exchange/src/exchange.ts";
import { Tapline } from "./tapline/src/tapline.ts";

// The pages never stop, and must not keep this program running once the test is over.
for (const name of ["setInterval", "setTimeout"] as const) {
  const start = globalThis[name] as unknown as (...given: unknown[]) => NodeJS.Timeout;
  Object.assign(globalThis, { [name]: (...given: unknown[]) => start(...given).unref() });
}

registerHooks({
  resolve: (name, context, next) => (name.startsWith("@fontsource") ? { url: "none:.css", shortCircuit: true } : next(name, context)),
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    const loaded = next(url, context);
    return url.endsWith("/src/main.ts") ? { ...loaded, source: Buffer.from(loaded.source as Uint8Array).toString().replaceAll("import.meta.env", "({})") } : loaded;
  },
});

const hub = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const named = (n: number) => toBase58(address(n));
const market = { hub, operator: 3, app: named(7), maker: named(6) };
const status = {
  hub, operator: 3, network: sdk.NETWORKS.local, block: 1, blockMs: 10, port: named(1), keys: named(1), random: named(1),
  feeds: [{ name: "BTC/USD", engine: named(5) }, { name: "XLM/USD", engine: named(5) }],
  tokens: [["XLM", 8], ["TESTUSD", 9]].map(([symbol, n]) => ({ symbol, stellar: hub, engine: named(Number(n)) })),
};
let isAway = false;
const asked: string[] = [];
const streams: ReadableStreamDefaultController[] = [];
globalThis.fetch = (async (to: string, request?: RequestInit) => {
  const { pathname } = new URL(to, "http://page.test");
  if (pathname.endsWith(".json")) return pathname === "/market.json" ? Response.json(market) : new Response(null, { status: 404 });
  const { id = 0, method = pathname } = pathname === "/rpc" ? JSON.parse(String(request!.body)) : {};
  asked.push(method);
  if (isAway) throw new TypeError("fetch failed");
  if (method === "/status") return Response.json(status);
  if (method === "/events") return new Response(new ReadableStream({ start: (its) => (streams.push(its), its.enqueue(new TextEncoder().encode(`: ready 6\n\ndata: ${JSON.stringify([{ contract: named(5), topics: [], data: "0a", block: 7, tx: "t" }])}\n\n`))) }));
  const says: Record<string, object> = {
    getVersionInfo: { implementation: "test", wireFormat: "14.0.0", supportedMethods: ["getVersionInfo", "getNetworkInfo", "getServerLimits", "getChainTip", "getBalance", "getEvents", "faucet_requestAirdrop"] },
    getEvents: { events: [], nextCursor: null, oldestIndexedBlockHeight: "1", latestIndexedBlockHeight: "5" },
    getServerLimits: { maxSimulationGas: "25000000", maxSimulationCalldataBytes: "1000", maxEventsPerPage: 1000, maxTransactionsPerPage: 1, maxCursorBytes: "100" },
    getNetworkInfo: { networkHash: "1".repeat(32) },
    getChainTip: { blockHeight: "5", blockHash: "1".repeat(32) },
  };
  return Response.json({ jsonrpc: "2.0", id, ...(says[method] ? { result: says[method] } : { error: { code: -32000, message: "Not here" } }) });
}) as typeof fetch;

/** Every view asks the session once, and shows this. */
const shows = (of: object, value: unknown) => mock.method(of as { view: unknown }, "view" as never, async ({ client }: Pick<sdk.Flyby, "client">) => {
  await client.getChainTip();
  return { value, stateBlockHeight: 10n ** 9n };
});

test("a page that somebody is signed in on asks a session that is away about once a second in all, and goes on by itself", async () => {
  mock.method(console, "warn", () => {});
  const who = { address: "G", how: "wallet", signer: async () => {} };
  mock.module(new URL("./signin.ts", import.meta.url).href, { namedExports: { ...signin, startSignIn: () => anything({ who, wanted: () => undefined }) } });
  mock.module(new URL("./panel.ts", import.meta.url).href, { namedExports: { startMoney: () => anything() } });
  const page = new EventTarget();
  Object.assign(globalThis, {
    window: globalThis, addEventListener: page.addEventListener.bind(page), requestAnimationFrame: () => 0, cancelAnimationFrame() {}, matchMedia: () => ({ matches: false, addEventListener() {} }),
    location: { hash: "", search: "", pathname: "/", href: "http://page.test/", origin: "http://page.test" }, innerWidth: 1000, innerHeight: 800, devicePixelRatio: 1,
    getComputedStyle: () => anything(), ResizeObserver: class { observe() {} }, HTMLElement: class {}, Option: class {},
    document: anything({ hidden: false, addEventListener() {}, fonts: { ready: Promise.resolve(), load: async () => {} } }),
  });
  shows(ERC20.v0_1.getBalanceOf, 5n);
  shows(ERC20.v0_1.allowance, 10n ** 20n);
  mock.method(flyby_engine.v0_1.PriceEvent, "decode", () => ({ fields: { at: BigInt(Date.now()) * 1_000_000n, price: 10n ** 12n } }));
  shows(FlybyFeed.v0_1.range, undefined);
  shows(FlybyFeed.v0_1.quote, undefined);
  shows(Exchange.v0_1.depth, { bids: [], asks: [] });
  shows(Exchange.v0_1.orders, { bids: [], asks: [] });
  shows(Tapline.v0_1.config, { lead: 5n, row: 10n ** 9n });
  shows(Tapline.v0_1.board, []);
  // The second page has the first one's loops beside its own, as two tabs would.
  const loops = ["/events", "getEvents", "getChainTip"];
  for (const app of ["exchange", "tapline"]) {
    await import(`./${app}/src/main.ts`);
    await sleep(2000);
    assert.ok(asked.length > 10, `${app} asked only ${asked}`);
    isAway = true;
    for (const stream of streams.splice(0)) stream.error(new TypeError("network error"));
    await sleep(3000);
    asked.length = 0;
    await sleep(8000);
    // Beside the one look a second, the notice on top of each page and the names have their own every few seconds.
    assert.ok(asked.length <= 18 && !asked.some((method) => loops.includes(method)), `${app} asked ${asked}`);
    isAway = false;
    await sleep(2500);
    assert.deepEqual(loops.filter((method) => !asked.includes(method)), [], `${app} goes on`);
    asked.length = 0;
  }
});
