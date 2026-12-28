import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import * as sdk from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import type { Arena, Look, Looks } from "./arenas.ts";
import * as contract from "./holdfast.ts";

const address = (n: number) => new Uint8Array(32).fill(n) as never;
const name = (n: number) => toBase58(address(n));
/** Who sits in each region's arena: whose key, and how long ago the session last heard of them. */
let seats: Record<string, { player: number; away: number }[]>;
let gone: Set<string>;
let asked: string[];

mock.module("@flyby/sdk", {
  namedExports: {
    ...sdk,
    engineAddress: (app: string) => app,
    openFlyby: async (gateway: string, how: { background: boolean }) => {
      assert.ok(how.background);
      return { client: gateway };
    },
  },
});
const view = async ({ client }: { client: string }) => {
  asked.push(client);
  if (gone.has(client)) throw new Error("Nobody answers");
  return { value: seats[client]!.map((s) => ({ player: address(s.player), away: BigInt(s.away) })) };
};
mock.module(new URL("holdfast.ts", import.meta.url).href, {
  namedExports: { ...contract, Holdfast: { v0_1: { ...contract.Holdfast.v0_1, fighters: { view } } } },
});
const { EVERY_MS, watch } = await import("./regions.ts");

const ARENAS: Arena[] = ["eu", "us"].map((name) => ({ name, gateway: name, site: `https://${name}` }));
const plain = fetch;
let stop = () => {};
/** Who the computer players of a region are. */
const machines = { eu: [name(1)], us: [name(2)] };
let isFull = false;
/** The list on the screen, with the clock held: `go` lets that much time pass. */
async function open() {
  mock.timers.enable({ apis: ["setTimeout"] });
  asked = [];
  gone = new Set();
  // Each region's own page says who its computer players are.
  globalThis.fetch = (async (url: string) => ({
    json: async () => (url.endsWith("/game.json") ? { app: "app", bots: url.includes("eu") ? machines.eu : machines.us } : { full: isFull, closing: false }),
  })) as never;
  const at = new Map<string, Look | null | undefined>();
  stop = watch(ARENAS, (looks: Looks) => looks.forEach((look, region) => at.set(region, look)));
  const go = async (ms: number) => {
    mock.timers.tick(ms);
    for (let i = 0; i < 50; i++) await Promise.resolve();
    await new Promise((done) => setImmediate(done));
  };
  await go(0);
  return { at, go };
}
afterEach(() => {
  stop();
  mock.timers.reset();
  globalThis.fetch = plain;
  Reflect.deleteProperty(globalThis, "document");
});

test("only people are counted: no computer player, and nobody who has closed the page", async () => {
  seats = { eu: [{ player: 1, away: 0 }, { player: 5, away: 300 }, { player: 6, away: 60_000 }], us: [{ player: 2, away: 0 }, { player: 7, away: 0 }, { player: 8, away: 0 }] };
  const { at } = await open();
  assert.deepEqual(at.get("eu")?.people, [name(5)]);
  assert.deepEqual(at.get("us")?.people, [name(7), name(8)]);
});

test("the bots are as many as play with one person, and none where nobody gets in", async (t) => {
  t.after(() => {
    machines.eu = [name(1)];
    isFull = false;
  });
  seats = { eu: [], us: [] };
  machines.eu = [11, 12, 13, 14, 15, 16, 17].map(name);
  const { at, go } = await open();
  assert.deepEqual([at.get("eu")?.bots, at.get("us")?.bots], [6, 1]);
  isFull = true;
  await go(EVERY_MS);
  assert.equal(at.get("eu")?.bots, 0);
});

test("a region that does not answer is told as such, and comes back when it does", async () => {
  seats = { eu: [], us: [] };
  const { at, go } = await open();
  gone.add("us");
  await go(EVERY_MS);
  // One lost answer says nothing.
  assert.ok(at.get("us"));
  await go(EVERY_MS);
  assert.equal(at.get("us"), null);
  assert.ok(at.get("eu"));
  gone.clear();
  await go(EVERY_MS);
  assert.ok(at.get("us"));
});

test("a region that has yet to answer for the first time is told as gone at once", async () => {
  seats = { eu: [], us: [] };
  const { at, go } = await open();
  stop();
  at.clear();
  gone.add("us");
  stop = watch(ARENAS, (looks) => looks.forEach((look, region) => at.set(region, look)));
  await go(0);
  assert.equal(at.get("us"), null);
});

test("a region is read at most every two seconds, and not while the page is hidden or the list is gone", async () => {
  seats = { eu: [], us: [] };
  const { go } = await open();
  assert.deepEqual(asked, ["eu", "us"]);
  await go(EVERY_MS - 1);
  assert.equal(asked.length, 2);
  await go(1);
  assert.equal(asked.length, 4);
  Object.defineProperty(globalThis, "document", { value: { hidden: true }, configurable: true });
  await go(EVERY_MS);
  await go(EVERY_MS);
  assert.equal(asked.length, 4);
  Reflect.deleteProperty(globalThis, "document");
  await go(EVERY_MS);
  assert.equal(asked.length, 6);
  stop();
  await go(EVERY_MS);
  assert.equal(asked.length, 6);
});
