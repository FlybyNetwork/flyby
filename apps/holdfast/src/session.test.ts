import assert from "node:assert/strict";
import { beforeEach, mock, test, type TestContext } from "node:test";
import * as sdk from "@flyby/sdk";
import * as game from "./game.ts";

const refused = (why: string) => Object.assign(new Error(why), { refused: true });
const soon = (then: () => void) => setTimeout(then, 200);
const soonest = (then: () => void) => setTimeout(then, 5);

/** What the test's session does: who is there, and how it answers. */
let match!: Room;
let opens: (...how: unknown[]) => Promise<unknown>;
const session = (passphrase = "Test") => ({ status: { network: { passphrase } } });
let join: (seat: number) => void;
let joined: number[];
let spawned: number;
let spawn: () => void;
let fund: () => void;
let end: () => void;
/** Whether the news of the match comes at once. */
let isRead = true;

const someone = (seat: number, name: string, { alive = true, heard = match.now() } = {}) => {
  match.fighters.set(seat, { seat, name, alive, heard, trail: [], kills: 0, deaths: 0 } as unknown as game.Fighter);
};
const me = () => [...match.fighters.values()].find((f) => f.name === "me");

class Room extends game.Match {
  watcher: game.Watcher;
  constructor(watcher: game.Watcher) {
    super(watcher);
    this.watcher = watcher;
  }
  override follow() {
    match = this;
    this.isRead = isRead;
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
/** The key that the last player to come in has. */
let plays: string;
class Player {
  name = "me";
  constructor(_flyby: unknown, _app: string, key: Uint8Array) {
    plays = [...key].join();
  }
  async fund() {
    fund();
  }
  async end() {
    end();
  }
  async join(seat: number) {
    joined.push(seat);
    join(seat);
  }
  async spawn(seat: number) {
    spawned++;
    spawn();
    someone(seat, "me");
  }
}
mock.module("@flyby/sdk", { namedExports: { ...sdk, engineAddress: (a: string) => a, refusal: (e: { refused?: boolean }) => e.refused, openFlyby: (...how: unknown[]) => opens(...how) } });
mock.module(new URL("game.ts", import.meta.url).href, { namedExports: { ...game, Match: Room, Shooter: Player } });

mock.module(new URL("../../moved.ts", import.meta.url).href, { namedExports: {
  startOver: (file: string, app: string, moved: Moved) => { followed.push(file); loaded.set(file, app); news = moved; },
  whenMoved: (file: string, moved: Moved, app: string) => { goesOn.push([file, app]); news = moved; },
  hasLoaded: (file: string, { app }: { app?: string }) => loaded.get(file) === app,
} });
type Moved = (now: { app?: string }) => void;
/** The files whose news the page waits for, the arena it opened from each, and those it goes on to wait for after news that was no reason to start over. */
const followed: string[] = [], loaded = new Map<string, string>(), goesOn: string[][] = [];
/** Tells of another arena. */
let news: Moved;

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
const { localStorage } = await import("../../pretend.ts");
Object.assign(globalThis, { fetch: async () => ({ json: async () => ({ app: "app", home: "winners", bots: [] }) }) });
const plain = fetch;

const { claim } = await import("../../account.ts");
const { enter, ready } = await import("./session.ts");
let stop: (() => void) | undefined;
const play = async () => ({ stop } = await enter("gateway", {}));

beforeEach(() => {
  stop?.();
  if (match) fill();
  [stop, joined, spawned] = [undefined, [], 0];
  opens = async () => session();
  join = (seat) => someone(seat, "me", { alive: false });
  spawn = () => {};
  fund = () => {};
  end = () => {};
  isRead = true;
});

// First, as a page reads its key once.
test("whoever played before they could sign in keeps their player, and nobody else gets it", async () => {
  const old = Array.from({ length: 32 }, (_, n) => n), account = "GOLD";
  localStorage.setItem("holdfast-test-key", JSON.stringify(old));
  await play();
  assert.equal(plays, old.join());
  // They sign in, in another tab. This one's line drops, and it comes back.
  const other = (await import(`${"../../account.ts"}?tab=2`)) as typeof import("../../account.ts");
  assert.equal(other.claim("holdfast", account), true);
  stop!();
  await play();
  assert.equal(plays, old.join());
  assert.equal(localStorage.getItem("holdfast-test-key"), null);
  // Signs in here while the page has it in use: it may go on.
  assert.equal(claim("holdfast", account), true);
  stop!();
  await play();
  assert.equal(plays, old.join());
  assert.equal(localStorage.getItem(`holdfast-keys-${account}`), JSON.stringify(old));
  // Somebody else on this computer: the page has to start over, with a key that is not the first one's.
  assert.equal(claim("holdfast", "GNEW"), false);
  assert.equal(localStorage.getItem("holdfast-test-key"), null);
  assert.equal(localStorage.getItem("holdfast-keys-GNEW"), null);
});

test("a player hears which contract keeps the wins, where an explorer knows the network", async () => {
  const seated = await enter("gateway", {});
  assert.equal(seated.home, "winners");
  seated.stop();
  opens = async () => session("Standalone");
  const other = await enter("gateway", {});
  ({ stop } = other);
  assert.equal(other.home, undefined);
});

test("a player sits down in the free seat and stands up", async () => {
  await play();
  assert.deepEqual([joined, spawned, me()?.seat], [[7], 1, 7]);
});

test("a session opened ahead is the one that is entered, and one that failed is opened again", async () => {
  let opened = 0;
  let funded = 0;
  fund = () => void funded++;
  opens = async () => {
    if (++opened === 1) throw new Error("Nobody answers.");
    return session();
  };
  ready("gateway");
  await new Promise((done) => setTimeout(done, 20));
  assert.deepEqual([opened, held], [1, false]);
  ready("gateway");
  await new Promise((done) => setTimeout(done, 20));
  assert.deepEqual([opened, funded], [2, 1]);
  await play();
  assert.deepEqual([opened, funded, me()?.seat], [2, 1, 7]);
  await play();
  assert.deepEqual([opened, funded], [2, 2]);
});

test("whoever goes in while the session cannot be opened ahead has it opened again", async () => {
  let opened = 0;
  opens = async () => {
    if (++opened === 1) throw new Error("Nobody answers.");
    return session();
  };
  ready("gateway");
  await play();
  assert.deepEqual([opened, me()?.seat], [2, 7]);
});

test("funds that were refused when the session was opened ahead are asked for again", async () => {
  let asked = 0;
  fund = () => {
    if (++asked === 1) throw new sdk.NotTaken("Too many faucet calls");
  };
  ready("gateway");
  await new Promise((done) => setTimeout(done, 20));
  assert.equal(asked, 1);
  join = (seat) => {
    if (asked < 2) throw new sdk.NotTaken("This account has no session tokens");
    someone(seat, "me", { alive: false });
  };
  await play();
  assert.deepEqual([asked, me()?.seat], [2, 7]);
});

test("and so are those that are refused while the player goes in", async (t) => {
  let asked = 0;
  t.mock.method(Player.prototype, "fund", async () => {
    const turn = ++asked;
    await new Promise((done) => setTimeout(done, 40));
    if (turn === 1) throw new sdk.NotTaken("No answer");
  });
  join = (seat) => {
    if (asked < 2) throw new sdk.NotTaken("This account has no session tokens");
    someone(seat, "me", { alive: false });
  };
  ready("gateway");
  await play();
  assert.deepEqual([asked, me()?.seat], [2, 7]);
});

test("a page that a phone stopped for a while as the session opened still gets in", async (t) => {
  isRead = false;
  let stood = 0;
  t.mock.method(performance, "now", ((now) => () => now() + stood)(performance.now.bind(performance)));
  setTimeout(() => (stood = 60_000), 60);
  setTimeout(() => (match.isRead = true), 150);
  await play();
  assert.equal(me()?.seat, 7);
});

test("a page that was too busy to hear the session keeps it", async (t) => {
  await play();
  const same = match;
  let quiet = 4000;
  t.mock.method(match, "quiet", () => quiet);
  soonest(() => (quiet = 0));
  await play();
  assert.equal(match, same);
});

test("nobody waits longer to get in than the session takes to tell of it", async () => {
  const start = performance.now();
  await play();
  assert.ok(performance.now() - start < 90, `${performance.now() - start} ms`);
});

test("a page whose first try fails can try again", async () => {
  opens = async () => {
    throw new Error("Nobody answers.");
  };
  await assert.rejects(play(), /Nobody answers/);
  opens = async () => session();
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

test("whoever got in twice hears of everything by both, until one is done with", async () => {
  const heard: string[] = [];
  const get = (name: string) => enter("gateway", { spawned: () => heard.push(name) });
  const [one, two] = await Promise.all([get("one"), get("two")]);
  ({ stop } = one);
  match.watcher.spawned!(3);
  assert.deepEqual(heard.splice(0).sort(), ["one", "two"]);
  two.unhear();
  match.watcher.spawned!(3);
  assert.deepEqual(heard, ["one"]);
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

test("a new player whose network has had its share of tokens is told so", async () => {
  fund = () => {
    throw new sdk.NotTaken("Too many faucet requests; try again later");
  };
  join = () => {
    throw new sdk.NoAnswer("This account has no session tokens, which every call needs");
  };
  await assert.rejects(play(), /Too many new players from your network/);
  fund = () => {
    throw new sdk.FaucetEmpty("Too many faucet requests from your network, which has had its share for now. Try again in 12 minutes");
  };
  await assert.rejects(play(), /from your network\. Try again in 12 minutes$/);
  // A crowd passes in seconds and has nothing to do with new players.
  fund = () => {
    throw new sdk.NotTaken("Too many calls");
  };
  await assert.rejects(play(), /^Error: Too many calls come from your network$/);
});

test("a line that is down while a player comes back to life costs them no seat", async () => {
  spawn = () => {
    if (spawned < 4) throw new sdk.NotTaken("Nothing was sent: the session did not answer");
  };
  await play();
  assert.deepEqual([joined, spawned, me()?.alive], [[7], 4, true]);
});

test("nor does one that is down as they come back to their seat", async () => {
  await play();
  for (const down of [new sdk.NotTaken("Nothing was sent: the session did not answer"), new sdk.NoAnswer("No answer to the call")]) {
    join = () => {
      throw down;
    };
    someone(7, "me", { alive: false });
    await play();
    assert.equal(me()?.alive, true);
  }
});

test("a seated player whom a full session does not bring back hears why within seconds", async (t) => {
  const began = performance.now();
  t.mock.method(performance, "now", () => began + spawned * 1000);
  spawn = () => {
    throw new sdk.NotTaken("This session has nearly run out of room");
  };
  await assert.rejects(play(), /run out of room/);
  assert(spawned < 15, `${spawned} times`);
});

test("so does one who comes back to a round that is over and that nobody can end", async (t) => {
  await play();
  let ends = 0;
  const began = performance.now();
  t.mock.method(performance, "now", () => began + ends * 1000);
  end = () => {
    ends++;
    throw new sdk.NotTaken("This session has nearly run out of room");
  };
  spawn = () => {
    match.round.ends = 1;
    throw new sdk.NotTaken("Nothing was sent: the session did not answer");
  };
  someone(7, "me", { alive: false });
  await assert.rejects(play(), /run out of room/);
  assert(ends < 15, `${ends} times`);
});

test("and one whose calls get lost now and then", async (t) => {
  const began = performance.now();
  t.mock.method(performance, "now", () => began + spawned * 1000);
  spawn = () => {
    throw spawned % 2 ? new sdk.NotTaken("Nothing was sent: the session did not answer") : new sdk.NoAnswer("No answer to the call");
  };
  await assert.rejects(play(), /Nothing was sent/);
  assert(spawned < 15, `${spawned} times`);
});

test("a wait for the next round takes nothing from the patience with a line that is down", async (t) => {
  await play();
  const began = performance.now();
  let rested = 0;
  t.mock.method(performance, "now", () => began + rested);
  const before = spawned;
  spawn = () => {
    if (spawned < before + 3) throw new sdk.NotTaken("Nothing was sent: the session did not answer");
  };
  // The first try is in the last moment of a round, and the others in the next one.
  someone(7, "me", { alive: false });
  setTimeout(() => (match.round.starts = Number.MAX_SAFE_INTEGER), 50);
  setTimeout(() => {
    rested = 11_000;
    match.round.starts = 0;
  }, 350);
  await play();
  assert.deepEqual([me()?.alive, spawned], [true, before + 3]);
});

test("a seated player hears that the arena is closed", async () => {
  await play();
  join = () => {
    throw refused("WrongRoom");
  };
  await assert.rejects(play(), /arena is closed/);
});

const ARENAS = ["eu", "us"].map((name) => ({ name, gateway: `https://session.${name}`, site: `https://${name}` }));

/** A browser at an address, where the gateways of these regions answer. `near` is the region that the page once found to be the nearest. */
function browse(t: TestContext, search: string, up: string[], near?: string) {
  const asked: string[] = [], down = new Set<string>();
  const kept = new Map(near ? [["holdfast-region-near", near]] : []);
  const location = { href: `https://eu/${search}`, get search() { return new URL(this.href).search; } };
  Object.assign(globalThis, {
    location,
    history: { state: null, replaceState: (_: unknown, __: string, to: URL) => void (location.href = to.href) },
    sessionStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v), removeItem: (k: string) => kept.delete(k) },
    fetch: async (url: string) => {
      asked.push(url);
      const { hostname, pathname } = new URL(url);
      if (down.has(hostname)) throw new Error("The line is down.");
      if (pathname === "/game.json") return { ok: true, json: async () => ({ app: "app", bots: [], hub: hostname }) };
      if (!up.some((name) => hostname.endsWith(name))) throw new Error("Nobody answers.");
      return { ok: true, json: async () => ({}) };
    },
  });
  t.after(() => {
    globalThis.fetch = plain;
    for (const name of ["location", "history", "sessionStorage"]) Reflect.deleteProperty(globalThis, name);
  });
  return { asked, kept, location, down };
}

test("a link to a region opens the arena there, by what that region's own page says of it", async (t) => {
  const { asked, location } = browse(t, "?play&region=us", ["eu", "us"]);
  const how: unknown[] = [];
  opens = async (...args) => (how.push(...args), session());
  const seated = await enter(ARENAS, {});
  ({ stop } = seated);
  assert.equal(seated.region, "us");
  assert.deepEqual(how, ["https://session.us", { expect: { app: "app", bots: [], hub: "us" } }]);
  assert.deepEqual(asked, ["https://us/game.json"], "no other region is asked");
  assert.equal(new URL(location.href).searchParams.get("region"), "us");
  assert.equal(followed.at(-1), "https://us/game.json");
});

test("the page starts over for a new arena in the region they play in, and not for one it has opened on or one elsewhere", async (t) => {
  const { location, asked } = browse(t, "?play&region=us", ["eu", "us"]);
  let reloads = 0;
  Object.assign(location, { reload: () => reloads++ });
  ({ stop } = await enter(ARENAS, {}));
  const ofUs = news;
  goesOn.length = 0;
  // It went silent, and the page is in the new one before its look at the file.
  loaded.set("https://us/game.json", "second");
  ofUs({ app: "second" });
  assert.deepEqual([reloads, goesOn], [0, [["https://us/game.json", "second"]]]);
  ofUs({ app: "third" });
  assert.equal(reloads, 1);
  stop!();
  location.href = "https://holdfast.test/?play&region=eu";
  ({ stop } = await enter(ARENAS, {}));
  assert.equal(asked.at(-1), "https://eu/game.json");
  ofUs({ app: "fourth" });
  assert.deepEqual([reloads, goesOn.at(-1)], [1, ["https://us/game.json", "fourth"]]);
});

test("the region found stays for the visit and is in the address", async (t) => {
  const { asked, location } = browse(t, "?play", ["us"]);
  ({ stop } = await enter(ARENAS, {}));
  assert.match(location.href, /[?&]region=us$/);
  stop!();
  await new Promise(setImmediate);
  location.href = "https://eu/";
  asked.length = 0;
  const again = await enter(ARENAS, {});
  ({ stop } = again);
  assert.deepEqual([again.region, asked], ["us", ["https://us/game.json"]]);
});

test("a region that cannot be opened is given up for the next try", async (t) => {
  const { kept, location } = browse(t, "?region=eu", ["us"], "eu");
  opens = async () => {
    throw new Error("not the session that was expected");
  };
  await assert.rejects(enter(ARENAS, {}), /not the session that was expected/);
  assert.equal(kept.get("holdfast-region"), undefined);
  opens = async () => session();
  const seated = await enter(ARENAS, {});
  ({ stop } = seated);
  assert.deepEqual([seated.region, location.search], ["us", "?region=us"]);
});

test("whoever picked a region or was invited to it is not taken to another when it does not let them in", async (t) => {
  const { location } = browse(t, "?region=eu", ["eu", "us"]);
  opens = async () => {
    throw new Error("not the session that was expected");
  };
  await assert.rejects(enter(ARENAS, {}), /not the session that was expected/);
  await assert.rejects(enter(ARENAS, {}), /not the session that was expected/);
  opens = async () => session();
  const seated = await enter(ARENAS, {});
  ({ stop } = seated);
  assert.deepEqual([seated.region, location.search], ["eu", "?region=eu"]);
});

test("a region that fails as it is opened ahead is asked again when the player goes in", async (t) => {
  const { down, location } = browse(t, "?region=eu", ["eu", "us"]);
  down.add("eu");
  ready(ARENAS);
  await new Promise((done) => setTimeout(done, 50));
  down.delete("eu");
  const seated = await enter(ARENAS, {});
  ({ stop } = seated);
  assert.equal(seated.region, "eu");
  assert.match(location.href, /region=eu/);
});

test("a region whose line went down between the opening ahead and the going in is kept", async (t) => {
  const { location } = browse(t, "?region=eu", ["eu", "us"]);
  ready(ARENAS);
  await new Promise((done) => setTimeout(done, 50));
  match.quiet = () => 4000;
  t.mock.method(performance, "now", ((now) => () => now() + 4000)(performance.now.bind(performance)));
  const seated = await enter(ARENAS, {});
  ({ stop } = seated);
  assert.deepEqual([seated.region, new URL(location.href).searchParams.get("region")], ["eu", "eu"]);
});

test("a session gone silent is opened again if its region answers, and given up for another if not", async (t) => {
  const { asked, down } = browse(t, "?region=eu", ["eu", "us"], "eu");
  ({ stop } = await enter(ARENAS, {}));
  asked.length = 0;
  match.quiet = () => 2000;
  assert.equal((await enter(ARENAS, {})).region, "eu");
  assert.deepEqual(asked, [], "the same session goes on");
  const silent = async (quiet: number) => {
    match.quiet = () => quiet;
    const seated = await enter(ARENAS, {}).finally(() => (match.quiet = () => 0));
    ({ stop } = seated);
    return seated.region;
  };
  // Open for ten seconds, and silent for the last four.
  let later = 10_000;
  t.mock.method(performance, "now", ((now) => () => now() + later)(performance.now.bind(performance)));
  assert.equal(await silent(4000), "eu", "a line that was down for a moment");
  // Back between two questions: neither may tell of one region alone.
  later += 10_000;
  down.add("eu").add("us");
  const answer = globalThis.fetch;
  globalThis.fetch = async (...of) => { queueMicrotask(() => down.clear()); return answer(...of); };
  assert.equal(await silent(4000), "eu");
  globalThis.fetch = answer;
  // Their line is back while the regions are asked: the session they have goes on.
  const had = match;
  match.quiet = () => 4000;
  globalThis.fetch = async (...of) => { had.quiet = () => 0; return answer(...of); };
  assert.equal((await enter(ARENAS, {})).region, "eu");
  assert.equal(match, had);
  globalThis.fetch = answer;
  // Their own line is down: no region answers.
  down.add("eu").add("us");
  await assert.rejects(silent(4000), /The line is down/);
  await assert.rejects(enter(ARENAS, {}), /The line is down/);
  down.clear();
  assert.equal((await enter(ARENAS, {})).region, "eu", "back where they were");
  // It answers, but has told nothing since it was opened.
  assert.equal(await silent(4000), "us");
  down.add("us");
  assert.equal(await silent(3500), "eu");
});

test("a try that got no news leaves the session opened since alone", async (t) => {
  const { down } = browse(t, "?region=eu", ["eu", "us"]);
  const { follow } = Room.prototype, answer = globalThis.fetch;
  let asked = () => {}, tell = () => {};
  // No news at first, and the other region takes its time to answer.
  Room.prototype.follow = function (this: Room) { follow.call(this); this.isRead = false; return () => {}; };
  t.after(() => void (Room.prototype.follow = follow));
  const first = enter(ARENAS, {});
  first.catch(() => {});
  await new Promise((done) => setTimeout(done, 200));
  const isAsked = new Promise<void>((done) => (asked = done)), told = new Promise<void>((done) => (tell = done));
  globalThis.fetch = async (...of) => { asked(); await told; return answer(...of); };
  await isAsked;
  Room.prototype.follow = follow;
  globalThis.fetch = answer;
  const second = await enter(ARENAS, {}), its = match;
  ({ stop } = second);
  tell();
  await assert.rejects(first, /No news/);
  await enter(ARENAS, {});
  assert.equal(match, its);
  assert.equal(held, true);
  down.clear();
});

test("a line lost while taking a seat, or before any news, is no reason to go elsewhere", async (t) => {
  const { down } = browse(t, "?region=eu", ["eu", "us"]);
  const cut = (what: string) => {
    down.add("eu").add("us");
    throw new Error(what);
  };
  join = () => cut("lost while taking a seat");
  await assert.rejects(enter(ARENAS, {}), /lost while taking a seat/);
  down.clear();
  join = (seat) => someone(seat, "me", { alive: false });
  const seated = await enter(ARENAS, {});
  ({ stop } = seated);
  assert.equal(seated.region, "eu");
});

test("a full arena sends the next try to another region, and then may be tried again", async (t) => {
  const { kept, asked } = browse(t, "?region=eu", ["eu", "us"], "eu");
  join = () => {
    someone(7, "somebody quicker");
    throw refused("SeatTaken");
  };
  for (const name of ["eu", "us", "eu"]) {
    asked.length = 0;
    await assert.rejects(enter(ARENAS, {}), /All the places are taken/);
    await new Promise(setImmediate);
    assert.deepEqual([asked[0], kept.get("holdfast-region")], [`https://${name}/game.json`, undefined]);
  }
  join = (seat) => someone(seat, "me", { alive: false });
  ({ stop } = await enter(ARENAS, {}));
  assert.equal(kept.get("holdfast-region"), "us");
});

test("a list of one is as one address", async (t) => {
  const { kept, location } = browse(t, "?play", []);
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => (asked.push(url), { json: async () => ({ app: "app", bots: [] }) })) as unknown as typeof fetch;
  const seated = await enter(ARENAS.slice(0, 1), {});
  ({ stop } = seated);
  assert.deepEqual([asked, kept.size, location.search, seated.region], [["/game.json"], 0, "?play", undefined]);
});

test("a page with one address asks its own site, and leaves its address as it is", async (t) => {
  const { kept, location } = browse(t, "?region=us", []);
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => (asked.push(url), { json: async () => ({ app: "app", bots: [] }) })) as unknown as typeof fetch;
  await play();
  assert.deepEqual([asked, kept.size, location.search], [["/game.json"], 0, "?region=us"]);
});
