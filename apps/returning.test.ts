import assert from "node:assert/strict";
import { register } from "node:module";
import { mock, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import * as sdk from "@flyby/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { Trader } from "./exchange/src/trader.ts";
import { address, localStorage, session, Store } from "./pretend.ts";

/** Has whatever a page asks of its elements, and does nothing. */
function anything(has: Record<PropertyKey, unknown> = {}): never {
  return new Proxy(() => {}, {
    get: (_, key) => {
      if (key === "then") return undefined;
      if (key === Symbol.toPrimitive) return () => "";
      if (key === Symbol.iterator) return () => [1, 2, 3, 4].map(() => anything()).values();
      return (has[key] ??= anything());
    },
    set: (_, key, to) => ((has[key] = to), true),
    apply: () => anything(),
    construct: () => anything(),
  }) as never;
}
let window = new EventTarget();
Object.assign(globalThis, {
  document: anything({ hidden: false, cookie: "", activeElement: null, fonts: { load: async () => [], ready: Promise.resolve() } }), sessionStorage: new Store(), HTMLElement: class {}, HTMLInputElement: class {},
  window: globalThis, location: { hostname: "localhost", hash: "", search: "", reload() {} }, history: { replaceState() {} },
  matchMedia: () => ({ matches: false, addEventListener() {} }), requestAnimationFrame: () => 0, getComputedStyle: () => anything(), ResizeObserver: class { observe() {} }, setInterval: () => 0,
  addEventListener: (...given: Parameters<EventTarget["addEventListener"]>) => window.addEventListener(...given),
  fetch: async () => ({ json: async () => ({ app: toBase58(address(1)), maker: toBase58(address(2)) }) }),
});

const XLM = toBase58(address(8)), app = toBase58(address(1));
/** What came of each time that the faucet was asked. */
let gifts: number[] = [];
let made: ReturnType<typeof session>;
function begin() {
  made = session();
  gifts = [];
  Object.assign(made.flyby.status, { random: app, port: app, tasks: app, feeds: [{ symbol: "XLM/USD", name: "XLM/USD", engine: app }, { symbol: "BTC/USD", engine: app }] });
  Object.assign(made.flyby, {
    faucet: async (_: unknown, _account: unknown, _tokens: unknown, amount?: number) => {
      if (!amount) return false;
      gifts.push(amount);
      made.balances[XLM]! += BigInt(amount) * sdk.TOKEN;
      return true;
    },
    // The page finds nothing there: not yet, or no more.
    watch: () => ({ again: async () => {} }),
    follow() {},
  });
}
/** Apart from the others, which end with each test. */
const modules = new (mock.constructor as new () => typeof mock)();
// Nothing here answers for the contracts, and a page goes on asking.
modules.method(console, "warn", () => {});
const later = setTimeout;
modules.method(globalThis, "setTimeout", (...given: Parameters<typeof later>) => later(...given).unref());
// What Vite does for the exchange.
register(`data:text/javascript,${encodeURIComponent(`export async function load(url, context, next) {
  if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
  const found = await next(url, context);
  return url.includes("/exchange/src/main.ts") ? { ...found, source: String(found.source).replace("import.meta.env", "({})") } : found;
}`)}`);
modules.method(Trader.prototype, "orders", async () => ({ asks: [], bids: [] }));
modules.module("@flyby/sdk", { namedExports: { ...sdk, openFlyby: async () => made.flyby } });
modules.module("./join.ts", { namedExports: { join: async () => ({ flyby: made.flyby, contracts: { app, home: "home" } }) } });

/** Opens an app's page as somebody who has signed in before, and does no more there than to move the pointer. */
async function open(name: string, visit: number) {
  window = new EventTarget();
  await import(`./${name}/src/main.ts?visit=${visit}`);
  await wait(50);
  window.dispatchEvent(new Event("pointermove"));
  await wait(150);
}

for (const name of ["auction", "budget", "coinflip", "exchange", "predict", "stream"]) {
  test(`${name}: whoever had their first money gets no more by opening the page again`, async () => {
    localStorage.setItem("flyby-signed-in", JSON.stringify({ address: Keypair.random().publicKey(), how: "wallet", id: "xbull" }));
    begin();
    await open(name, 1);
    assert.equal(gifts.length, 1, "the first comes by itself");
    made.balances[XLM] = 0n;
    await open(name, 2);
    await open(name, 3);
    assert.equal(gifts.length, 1);
  });
}
