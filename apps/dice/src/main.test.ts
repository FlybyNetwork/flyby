import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";

/** As much of an element as the page asks of one. */
class Part {
  textContent = "";
  innerHTML = "";
  hidden = false;
  disabled = false;
  ariaDisabled = "false";
  dataset = {};
  style = {};
  classList = { toggle() {}, add() {}, remove() {}, contains: () => false };
  pressed?: (e: object) => Promise<void>;
  addEventListener(kind: string, heard: Part["pressed"]) {
    if (kind === "click" && this !== part("#buttons")) this.pressed = heard;
  }
  click() { void this.pressed!({ preventDefault() {} }); }
  appendChild = (part: Part) => part;
  checkVisibility = () => true;
  querySelectorAll = () => [];
  replaceChildren() {}
  append() {}
  focus() {}
}
const parts = new Map<string, Part>();
const part = (name: string) => parts.get(name) ?? parts.set(name, new Part()).get(name)!;
const sides = [1, 2, 3, 4, 5, 6].map(() => new Part());
let clock = 1000;
const timers: { then: () => void; ms: number }[] = [];
function storage() {
  const kept: Record<string, string> = {};
  return Object.defineProperties(kept, {
    getItem: { value: (key: string) => kept[key] ?? null },
    setItem: { value: (key: string, text: string) => { kept[key] = text; } },
    removeItem: { value: (key: string) => { delete kept[key]; } },
  });
}
const frames: (() => void)[] = [];
Object.assign(globalThis, {
  document: {
    activeElement: null,
    getElementById: (id: string) => part(`#${id}`),
    querySelector: part,
    querySelectorAll: (of: string) => (of === ".ring text" ? sides : ["roll", "bank", "home", "back"].map((id) => Object.assign(part(`#${id}`), { id }))),
    createElement: () => new Part(),
  },
  matchMedia: () => ({ matches: false }), setTimeout: (then: () => void, ms: number) => (timers.push({ then, ms }), timers.length), clearTimeout() {},
  localStorage: storage(), sessionStorage: storage(),
  requestAnimationFrame: (draw: () => void) => frames.push(draw),
});
mock.method(performance, "now", () => clock);

/** A promise for somebody else to keep. */
const later = <T = void>() => Promise.withResolvers<T>();
let [opens, home] = [later(), later<boolean>()];
let state: { score: bigint; best: bigint; turns: bigint; round: bigint; pot: bigint; rolling: boolean } | undefined;
let landed: (face: number, pot: number, lost: number) => void;
let next = 4;
/** Stellar has lent the score to the session. */
let isAway = false;
/** Stellar gives no answer once a place was kept. */
let isDown = false;
const calls: string[] = [];
const games: { asked?: { seed: string }; isFunded: boolean; fund: () => Promise<void>; onStellar: () => Promise<{ score: typeof kept; table: typeof table }> }[] = [];
const kept = { total: 100n, best: 10n };
const table: { user: string; account?: string; best: number }[] = [{ user: "A", best: 30 }, { user: "B", best: 7 }];
const left = { turns: 0n, round: 0n, rolling: false };
/** The last roll never lands. */
let isLost = false;
const userOf = ([seed]: Uint8Array) => (seed === 1 ? "ME" : "OWN");
mock.module("./game.ts", { namedExports: {
  userOf,
  Game: class {
    user;
    constructor(_: unknown, __: unknown, own: { stellar: Uint8Array }) {
      games.push(this);
      this.user = userOf(own.stellar);
    }
    isFunded = false;
    delegation = 7n;
    asked?: { seed: string; key: Uint8Array };
    fund = async () => { if (!this.isFunded) calls.push("fund"); this.isFunded = true; };
    start = async () => {
      calls.push("start");
      await opens.promise;
      state ??= { ...left, score: kept.total, best: kept.best, pot: 0n };
    };
    resume = async () => {
      if (isAway) state = { ...left, score: 122n, best: 22n, pot: 14n };
      return isAway;
    };
    roll = async () => {
      calls.push("roll");
      this.asked = { seed: "0a", key: new Uint8Array([5]) };
      clock += 240;
      if (state!.turns === 10n) state = { ...state!, ...left };
      if (isLost) return void (state = { ...state!, rolling: true });
      const lost = next === 1 ? state!.pot : 0n;
      const pot = next === 1 ? 0n : state!.pot + BigInt(next);
      state = { ...state!, pot, turns: state!.turns + (next === 1 ? 1n : 0n) };
      landed(next, Number(pot), Number(lost));
    };
    bank = async () => {
      calls.push("bank");
      const { score, best, turns, round, pot } = state!;
      state = { ...state!, score: score + pot, pot: 0n, turns: turns + 1n, round: round + pot, best: round + pot > best ? round + pot : best };
    };
    commit = async () => "f00d";
    keep = async (who: { address: string }, seed?: Uint8Array) => {
      const user = seed ? userOf(seed) : this.user;
      calls.push(`keep ${user}`);
      table.find((place) => place.user === user)!.account = who.address;
      isDown = true;
    };
    bringHome = async () => {
      calls.push("home");
      const isHome = await home.promise;
      [kept.total, state] = [state!.score, undefined];
      return isHome;
    };
    loan = async () => ({ away: isAway, asked: false, late: false });
    onStellar = async () => {
      if (isDown) throw new Error("No answer");
      return { score: { ...kept }, table: table.map((place) => ({ ...place })) };
    };
    watch(guess: { mark: number; isOld(mark: number): boolean }, land: typeof landed, show: (now: typeof state) => void) {
      landed = land;
      return { again: async () => {
        const { mark } = guess;
        const now = state;
        await undefined;
        if (!guess.isOld(mark)) show(now);
      } };
    }
  },
} });
class NotSignedIn extends Error {}
/** Whether they close the dialog. */
let closes = false;
/** Whether the account has keys of its own here, so that the page starts over. */
let startsOver = false;
let wants: string | undefined;
let options: { line: string; stays: () => string | undefined };
const ACCOUNT = { address: "GDOWAAAAAAAAAAAAJGED", how: "passkey" };
const signIn = {
  who: undefined as { address: string; how: string } | undefined,
  need: async (wanted?: string) => {
    if (closes) throw new NotSignedIn();
    if (startsOver && !signIn.who) {
      wants = wanted;
      return new Promise<never>(() => {});
    }
    return (signIn.who ??= ACCOUNT);
  },
  wanted: () => {
    const wanted = wants;
    wants = undefined;
    return wanted;
  },
  onChange() {},
};
mock.module("../../signin.ts", { namedExports: { NotSignedIn, pageOf: (address: string) => `at/${address}`, startSignIn: (given: typeof options) => (options = given, signIn) } });
mock.module("../../account.ts", { namedExports: { keys: (place: string) => {
  localStorage.setItem(place, JSON.stringify({ stellar: [1] }));
  return { stellar: new Uint8Array([startsOver ? 2 : 1]) };
} } });
mock.module("../../names.ts", { namedExports: { playAs() {}, nameTag: () => new Part() } });
mock.module("../../join.ts", { namedExports: { join: async () => ({ contracts: { home: "HOME" }, flyby: { wallet() {}, status: { network: { passphrase: "Test" } } } }) } });
mock.module("./sounds.ts", { namedExports: { startSounds: () => () => {} } });

const settled = async () => { for (let i = 0; i < 30; i++) await turn(); };
const press = async (id: string) => {
  part(`#${id}`).click();
  await settled();
};
/** Where the keys are that nobody has signed in for. */
const key = () => Object.keys(localStorage).find((place) => place.endsWith("-test-keys"))!;
const text = (id: string) => part(`#${id}`).textContent;
await import("./main.ts");
await settled();

const polls = () => timers.findLast(({ then }) => then.name === "often")!;
/** Has the page look at Stellar once more. */
const look = async () => {
  polls().then();
  await settled();
};

test("the first press opens a game and rolls, and nobody has to sign in", async () => {
  assert.deepEqual(calls, []);
  await press("roll");
  assert.deepEqual(calls, ["fund", "start"]);
  assert.match(text("notice"), /Starting a game/);
  opens.resolve();
  await settled();
  assert.deepEqual(calls, ["fund", "start", "roll"]);
  assert.equal(text("pot"), "4");
  assert.equal(signIn.who, undefined);
  assert.equal(text("said"), "4. The pot is 4.");
  assert.match(text("more"), /^Answered in 0\.24 s\./);
});

test("a pot runs into the score, and the page says how good it was", async () => {
  next = 6;
  for (let i = 0; i < 3; i++) await press("roll");
  assert.deepEqual([text("pot"), text("score")], ["22", "100"]);
  await press("bank");
  assert.deepEqual([text("pot"), text("score")], ["22", "100"]);
  clock += 350;
  frames.pop()!();
  assert.deepEqual([text("pot"), text("score")], ["11", "111"]);
  clock += 350;
  frames.pop()!();
  assert.deepEqual([text("pot"), text("score")], ["0", "122"]);
  assert.equal(text("notice"), "22 banked. 9 turns left.");
});

test("a one takes nothing from an empty pot", async () => {
  next = 1;
  await press("roll");
  assert.equal(sides[0]!.textContent, "1");
  assert.equal(text("notice"), "A one. The pot was empty. 8 turns left.");
  next = 5;
  await press("roll");
  next = 1;
  await press("roll");
  assert.equal(sides[0]!.textContent, "−5");
});

test("a round is over after ten turns, and the next roll begins another", async () => {
  const turn = () => part("#turn").innerHTML.replace(/<.?b>/g, "");
  assert.equal(turn(), "Turn 4 of 10, 22 banked");
  for (let i = 0; i < 6; i++) await press("roll");
  assert.equal(text("notice"), "A one. The pot was empty. 1 turn left.");
  await press("roll");
  assert.equal(text("notice"), "A one. The pot was empty. Round over with 22. Your best so far, and the 2nd best of all.");
  assert.deepEqual([turn(), text("roll")], ["Round over with 22", "New round"]);
  await press("roll");
  assert.deepEqual([turn(), text("roll")], ["Turn 2 of 10, 0 banked", "Roll"]);
});

test("one who is in the table is asked once, and signs in and signs only if they want to", async () => {
  await look();
  assert.equal(part("#offer").hidden, true);
  table.push({ user: "ME", best: 22 });
  await look();
  assert.deepEqual([part("#offer").hidden, part("#keep").hidden], [false, false]);
  closes = true;
  calls.length = 0;
  await press("save");
  assert.deepEqual([calls, part("#offer").hidden], [[], false]);
  await press("later");
  assert.deepEqual([part("#offer").hidden, part("#keep").hidden], [true, false]);
  closes = false;
  await press("keep");
  // Stellar did not answer afterwards, and still it is kept.
  assert.deepEqual(calls, ["keep ME"]);
  assert.match(text("notice"), /^Your row on Stellar is under GDOW.*JGED now\.$/);
  isDown = false;
  await look();
  assert.equal(part("#keep").hidden, true);
});

test("a guest hears before they sign in that an account's own score takes the place of theirs", () => {
  assert.doesNotMatch(options.line, /122/);
  localStorage.setItem(`${key().replace("test-", "")}-GOTHER`, "{}");
  assert.match(options.line, /you play on with that one, and your 122 is back when you log out/);
});

test("a roll that gets no answer says how to keep the score", async () => {
  const poll = polls();
  isLost = true;
  await press("roll");
  timers.findLast(({ then, ms }) => ms === 5000 && then.name !== "often")!.then();
  assert.equal(text("notice"), "This roll has no answer. End the game to keep your score.");
  isLost = false;
  state = { ...state!, rolling: false };
  poll.then();
  await settled();
});

test("the score is on its way at once, and the next game waits until the score is home", async () => {
  calls.length = 0;
  await press("home");
  assert.equal(text("notice"), "Bringing your score home to Stellar.");
  assert.equal(text("score"), "122");
  next = 3;
  await press("roll");
  assert.deepEqual(calls, ["home"]);
  assert.match(text("notice"), /goes home first/);
  home.resolve(true);
  await settled();
  assert.deepEqual(calls, ["home", "start", "roll"]);
  assert.deepEqual([text("pot"), text("score")], ["3", "122"]);
});

test("a press for a new game risks no pot that was left in an old one", async () => {
  [home, opens] = [later<boolean>(), later()];
  await press("home");
  home.resolve(true);
  await settled();
  calls.length = 0;
  await press("roll");
  state = { ...left, score: 122n, best: 22n, pot: 14n };
  opens.resolve();
  await settled();
  assert.deepEqual(calls, ["start"]);
  assert.deepEqual([text("pot"), text("notice")], ["14", "Your game is still open."]);
});

test("a session that does not let go of the score says so, also to whoever waits for the next game", async () => {
  [home, opens, next] = [later<boolean>(), later(), 3];
  opens.resolve();
  await press("roll");
  await press("home");
  calls.length = 0;
  await press("roll");
  home.resolve(false);
  await settled();
  assert.match(text("notice"), /Keep this page open: about an hour/);
  assert.deepEqual(calls, []);
});

test("a roll that lands after the game was ended changes nothing", async () => {
  [home, opens] = [later<boolean>(), later()];
  opens.resolve();
  await press("roll");
  isLost = true;
  await press("roll");
  isLost = false;
  await press("home");
  landed(5, 8, 0);
  assert.deepEqual([text("notice"), text("pot")], ["Bringing your score home to Stellar.", "0"]);
  home.resolve(true);
  await settled();
});

test("a pot whose game was ended in another tab is not banked, and the page says why", async () => {
  await press("roll");
  assert.equal(text("pot"), "3");
  const poll = polls();
  const game = games.at(-1)!;
  const { fund } = game;
  Object.assign(game, { isFunded: false, fund: async () => {
    state = undefined;
    poll.then();
    await settled();
    game.isFunded = true;
  } });
  calls.length = 0;
  await press("bank");
  await settled();
  assert.deepEqual([calls, text("notice")], [[], "Your game was ended in another tab. Roll to start a new one."]);
  game.fund = fund;
});

test("the turn and what a one took are the session's, also after another tab has played", async () => {
  [home, opens, next] = [later<boolean>(), later(), 5];
  opens.resolve();
  await press("roll");
  assert.equal(text("pot"), "5");
  // Elsewhere the pot was banked, and that was the ninth turn.
  state = { ...state!, score: state!.score + 5n, best: 40n, turns: 9n, round: 35n, pot: 0n };
  next = 1;
  await press("roll");
  assert.equal(text("notice"), "A one. The pot was empty. Round over with 35. Your best is 40.");
  assert.equal(sides[0]!.textContent, "1");
  next = 6;
  await press("roll");
  state = { ...state!, score: state!.score + 6n, turns: 1n, round: 6n, pot: 3n };
  await press("bank");
  assert.equal(text("notice"), "Banked. 8 turns left.");
  next = 3;
});

test("a slow answer from Stellar does not replace a newer one", async () => {
  await press("home");
  home.resolve(true);
  await settled();
  const game = games.at(-1)!;
  const { onStellar } = game;
  const slow = later();
  const old = await onStellar();
  game.onStellar = () => slow.promise.then(() => old);
  polls().then();
  game.onStellar = onStellar;
  kept.total += 500n;
  await look();
  const score = text("score");
  assert.equal(score, String(kept.total));
  slow.resolve();
  await settled();
  assert.equal(text("score"), score);
  kept.total = 122n;
  await look();
});

test("whoever only looks sends nothing, also when a game is open", async () => {
  [home, opens] = [later<boolean>(), later()];
  home.resolve(true);
  opens.resolve();
  await press("roll");
  await press("home");
  assert.equal(text("notice"), "Your score is home on Stellar.");
  next = 3;
  for (const id of ["roll", "bank"]) {
    [calls.length, isAway] = [0, true];
    const again = `./main.ts?${id}`;
    await import(again);
    await settled();
    assert.deepEqual([calls, text("pot"), part("#roll").ariaDisabled], [[], "14", "false"]);
    // The roll before the reload can still be checked.
    assert.deepEqual([games.at(-1)!.asked!.seed, text("last")], ["0a", "3"]);
    // The first press has the faucet asked, once.
    isAway = false;
    await press(id);
    await press("roll");
    assert.deepEqual(calls, ["fund", id, "roll"]);
  }
});

test("a guest's round goes under an account that has keys of its own here", async () => {
  const load = async (name: string) => {
    const page = `./main.ts?${name}`;
    await import(page);
    await settled();
  };
  const place = table.find(({ user }) => user === "ME")!;
  [place.account, signIn.who, state, isAway] = [undefined, undefined, undefined, false];
  await load("guest");
  assert.equal(options.stays(), "Your score of 122");
  assert.equal(part("#offer").hidden, true, "this player said not now");
  calls.length = 0;
  startsOver = true;
  await press("keep");
  assert.deepEqual(calls, []);
  signIn.who = ACCOUNT;
  // The page starts over with the account's keys, and the guest's have to sign.
  await load("account");
  assert.deepEqual([calls, place.account], [["keep ME"], ACCOUNT.address]);
  isDown = false;
  // Nobody else gets the guest's keys, and nobody is told that they do.
  assert.equal(localStorage.getItem(`${key().replace("test-", "")}-${ACCOUNT.address}-guest`), localStorage.getItem(key()));
  assert.match(options.line, /The total of 122 you have now stays behind/);
});

test("it is offered too if they signed in elsewhere, and 'not now' is one player's", async () => {
  const place = table.find(({ user }) => user === "ME")!;
  place.account = undefined;
  for (const kept of Object.keys(localStorage)) if (kept.includes("-offered-")) localStorage.removeItem(kept);
  calls.length = 0;
  const page = "./main.ts?elsewhere";
  await import(page);
  await settled();
  assert.deepEqual([calls, part("#offer").hidden], [[], false]);
  await press("later");
  assert.equal(part("#offer").hidden, true);
  table.push({ user: "OWN", best: 21 });
  place.account = "GELSE";
  await look();
  assert.equal(part("#offer").hidden, false);
});
