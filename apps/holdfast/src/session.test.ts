import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import * as sdk from "@flyby/sdk";
import * as game from "./game.ts";

const refused = (why: string) => Object.assign(new Error(why), { refused: true });
const soon = (then: () => void) => setTimeout(then, 200);

/** What the test's session does: who is there, and how it answers. */
let match!: game.Match;
let opens: () => Promise<unknown>;
let join: (seat: number) => void;
let joined: number[];
let spawned: number;

const someone = (seat: number, name: string, { alive = true, heard = match.now() } = {}) => {
  match.fighters.set(seat, { seat, name, alive, heard, trail: [], kills: 0, deaths: 0 } as unknown as game.Fighter);
};
const me = () => [...match.fighters.values()].find((f) => f.name === "me");

class Room extends game.Match {
  override follow() {
    match = this;
    this.isRead = true;
    this.round = { number: 1, starts: 0, ends: Number.MAX_SAFE_INTEGER };
    fill();
    return () => {};
  }
}
/** Everyone is there but one. */
const fill = () => {
  match.fighters.clear();
  for (let seat = 0; seat < 7; seat++) someone(seat, `player ${seat}`);
};
class Player {
  name = "me";
  async fund() {}
  async end() {}
  async join(seat: number) {
    joined.push(seat);
    join(seat);
  }
  async spawn(seat: number) {
    spawned++;
    someone(seat, "me");
  }
}
mock.module("@flyby/sdk", { namedExports: { ...sdk, engineAddress: (a: string) => a, refusal: (e: { refused?: boolean }) => e.refused, openFlyby: () => opens() } });
mock.module(new URL("game.ts", import.meta.url).href, { namedExports: { ...game, Match: Room, Shooter: Player } });

mock.module(new URL("../../moved.ts", import.meta.url).href, { namedExports: { whenMoved() {} } });

// The browser's own locks: one page holds it, and asks in vain for what it holds itself.
let held = false;
Object.defineProperty(navigator, "locks", {
  configurable: true,
  value: {
    async request(_: string, _how: object, take: (lock: object | null) => Promise<void> | null) {
      if (held) return take(null);
      held = true;
      await take({});
      held = false;
    },
  },
});
Object.assign(globalThis, { localStorage: { getItem: () => null, setItem() {} }, fetch: async () => ({ json: async () => ({ app: "app", bots: [] }) }) });

const { enter } = await import("./session.ts");
let stop: (() => void) | undefined;
const play = async () => ({ stop } = await enter("gateway", {}));

beforeEach(() => {
  stop?.();
  if (match) fill();
  [stop, joined, spawned] = [undefined, [], 0];
  opens = async () => ({});
  join = (seat) => someone(seat, "me", { alive: false });
});

test("a player sits down in the free seat and stands up", async () => {
  await play();
  assert.deepEqual([joined, spawned, me()?.seat], [[7], 1, 7]);
});

test("a page whose first try fails can try again", async () => {
  opens = async () => {
    throw new Error("Nobody answers.");
  };
  await assert.rejects(play(), /Nobody answers/);
  opens = async () => ({});
  await play();
  assert.ok(me()?.alive);
});

test("a second window is told of the first", async () => {
  held = true;
  await assert.rejects(play(), /another window/);
  held = false;
});

test("stopping twice leaves the session opened since alone", async () => {
  await play();
  const first = stop!;
  first();
  await new Promise(setImmediate);
  await play();
  const match = (await enter("gateway", {})).match;
  first();
  assert.equal((await enter("gateway", {})).match, match);
});

test("a page that stopped starts afresh and lets another window play", async () => {
  await play();
  stop!();
  await new Promise(setImmediate);
  assert.equal(held, false);
  const old = match;
  await play();
  assert.notEqual(match, old);
});

test("who loses the last seat to another gets the next one that comes free", async () => {
  join = (seat) => {
    if (seat !== 7) return someone(seat, "me", { alive: false });
    someone(7, "somebody quicker");
    soon(() => match.fighters.delete(3));
    throw refused("SeatTaken");
  };
  await play();
  assert.equal(me()?.seat, 3);
});

test("a full arena says so within seconds", async () => {
  join = () => {
    someone(7, "somebody quicker");
    throw refused("SeatTaken");
  };
  const start = performance.now();
  await assert.rejects(play(), /All the places are taken/);
  assert.ok(performance.now() - start < 7000);
  await new Promise(setImmediate);
  assert.equal(held, false, "another window may try");
});

test("a seated player who was away comes back to life", async () => {
  await play();
  join = () => {
    throw refused("AlreadySeated");
  };
  someone(7, "me", { alive: false });
  await play();
  assert.deepEqual([me()?.alive, spawned], [true, 2]);
});

test("a seated player hears that the arena is closed", async () => {
  await play();
  join = () => {
    throw refused("WrongRoom");
  };
  await assert.rejects(play(), /arena is closed/);
});
