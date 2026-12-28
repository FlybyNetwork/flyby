import assert from "node:assert/strict";
import { register } from "node:module";
import { mock, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import * as sdk from "@flyby/sdk";
import { flyby_engine, FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { FlybyRandom, flyby_engine as engine } from "@flyby/sdk/bindings/flyby_random.ts";
import { toBase58 } from "@thruputchain/client";

/** As much of an element as these pages ask of one. */
class Part {
  children: Part[] = [];
  text = "";
  parent?: Part;
  attributes = new Map<string, string>();
  hidden = false;
  onclick = () => {};
  get textContent(): string { return this.text + this.children.map((one) => one.textContent).join(" "); }
  set textContent(text: string) { this.replaceChildren(); this.text = text; }
  get firstElementChild() { return this.children[0]; }
  get lastElementChild() { return this.children.at(-1); }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  removeAttribute(name: string) { this.attributes.delete(name); }
  put(at: number, given: (Part | string)[]) {
    for (const one of given) {
      if (typeof one === "string") this.text += one;
      else {
        one.remove();
        one.parent = this;
        this.children.splice(at++, 0, one);
      }
    }
  }
  append(...given: (Part | string)[]) { this.put(this.children.length, given); }
  prepend(...given: (Part | string)[]) { this.put(0, given); }
  replaceChildren() { for (const one of [...this.children]) one.remove(); }
  remove() {
    this.parent?.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = undefined;
  }
  click() { this.onclick(); }
}
const parts = new Map<string, Part>();
const part = (id: string) => parts.get(id) ?? parts.set(id, new Part()).get(id)!;
let beat!: () => void;
Object.assign(globalThis, {
  document: { hidden: false, getElementById: part, createElement: () => new Part(), addEventListener() {} },
  setInterval: (work: () => void) => void (beat = work),
  matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {}, fetch: async () => Response.json({}),
});
// What Vite does for these pages.
register(`data:text/javascript,${encodeURIComponent(`export async function load(url, context, next) {
  const found = await next(url, context);
  return url.endsWith("/pulse.ts") ? { ...found, source: String(found.source).replace("import.meta.env", "({})") } : found;
}`)}`);

const app = toBase58(new Uint8Array(32).fill(1));
let stream!: sdk.FollowOptions;
let crowd!: (isCrowded: boolean) => void;
const flyby = {
  client: {}, status: { random: app, feeds: [{ name: "XLM/USD", engine: app }], network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" } },
  follow: (options: typeof stream) => void (stream = options), onCrowded: (told: typeof crowd) => void (crowd = told),
};
// The pages go on asking after their tests.
const later = setTimeout;
mock.method(globalThis, "setTimeout", (...given: Parameters<typeof later>) => later(...given).unref());
mock.module("@flyby/sdk", { namedExports: { ...sdk, openFlyby: async () => flyby, checkRandom: async () => true } });
const REFUSED = "Too many calls from your network. Trying again";
const event = (fields: object) => ({ block: 1, ...fields }) as unknown as sdk.StreamEvent;

test("the prices say that this page gets no stream, and not that the feed has stopped, and leave no gap once it does", async () => {
  mock.method(flyby_engine.v0_1.PriceEvent, "decode", (() => ({ fields: { price: 600_000_000n } })) as never);
  const quotes = mock.method(FlybyFeed.v0_1.quote, "view", (async () => ({ value: { price: 500_000_000n, at: BigInt(Date.now()) * 1_000_000n } })) as never).mock;
  const ranges = mock.method(FlybyFeed.v0_1.range, "view", (async () => ({ value: null })) as never).mock;
  await import("./prices.ts");
  const note = () => (beat(), part("fast-note").textContent);
  const points = () => (beat(), part("run").attributes.get("d")!.match(/V|M/g)!.length);
  crowd(true);
  assert.equal(note(), REFUSED);
  for (let i = 0; i < 2; i++) {
    await stream.refused!();
    await wait(5);
  }
  assert.deepEqual([quotes.callCount(), ranges.callCount(), points(), note()], [2, 0, 2, REFUSED]);
  crowd(false);
  ranges.mockImplementation((async () => ({ value: { low: 400_000_000n, high: 400_000_000n } })) as never);
  await stream.connected!();
  // One for each three seconds of the minute, and the price of now.
  assert.equal(points(), 21);
  stream.take([event({})]);
  assert.match(note(), /^Posted \d times in the last second$/);
  crowd(true);
  assert.equal(note(), REFUSED);
});

test("the explorer's list of random values says why no more come, also above those it shows", async () => {
  const { RandomEvent, RandomRequestEvent } = engine.v0_1;
  mock.method(FlybyRandom.v0_1.key, "view", (async () => ({ value: null })) as never);
  const topics = { app: new Uint8Array(32) };
  mock.method(RandomRequestEvent, "decode", ((e: { asks?: bigint }) => e.asks && { topics, fields: { tag: e.asks } }) as never);
  mock.method(RandomEvent, "decode", ((e: { tag: bigint }) => ({ topics, fields: { tag: e.tag, value: new Uint8Array(32) } })) as never);
  const list = new Part(), none = new Part();
  none.append("None yet");
  list.append(none);
  const { showDraws } = await import("./draws.ts");
  await showDraws(list as never);
  const lines = () => list.children.map((line) => line.textContent);
  crowd(true);
  assert.deepEqual(lines(), [REFUSED, "None yet"]);
  crowd(false);
  assert.deepEqual(lines(), ["None yet"]);
  await stream.take([event({ asks: 1n }), event({ tag: 1n })]);
  const [value] = lines();
  assert.match(value!, /The only value it could have/);
  crowd(true);
  assert.deepEqual(lines(), [REFUSED, value]);
  crowd(false);
  assert.deepEqual(lines(), [value]);
});
