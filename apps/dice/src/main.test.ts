import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import "../../errors.ts";

/** As much of an element as the page asks of one. */
class Part {
  textContent = "";
  innerHTML = "";
  hidden = false;
  disabled = false;
  ariaDisabled = "false";
  dataset = {};
  style = {};
  classList = { toggle() {}, add() {}, remove() {} };
  pressed?: (e: object) => Promise<void>;
  addEventListener(kind: string, heard: Part["pressed"]) {
    if (kind === "click" && this !== part("#buttons")) this.pressed = heard;
  }
  click() { void this.pressed!({ preventDefault() {} }); }
  checkVisibility = () => true;
  querySelectorAll = () => [];
  replaceChildren() {}
  append() {}
  focus() {}
}
const parts = new Map<string, Part>();
const part = (name: string) => parts.get(name) ?? parts.set(name, new Part()).get(name)!;
const sides = [1, 2, 3, 4, 5, 6].map(() => new Part());
let clock = 0;
const frames: (() => void)[] = [];
Object.assign(globalThis, {
  document: {
    activeElement: null,
    getElementById: (id: string) => part(`#${id}`),
    querySelector: part,
    querySelectorAll: (of: string) => (of === ".ring text" ? sides : ["roll", "bank", "home", "back"].map((id) => Object.assign(part(`#${id}`), { id }))),
    createElement: () => new Part(),
  },
  matchMedia: () => ({ matches: false }), setTimeout() {},
  requestAnimationFrame: (draw: () => void) => frames.push(draw),
});
mock.method(performance, "now", () => clock);

/** A promise for somebody else to keep. */
const later = <T = void>() => Promise.withResolvers<T>();
let [opens, home] = [later(), later<boolean>()];
let state: { score: bigint; best: bigint; pot: bigint; rolling: boolean } | undefined;
let landed: (face: number, pot: number) => void;
let next = 4;
/** Stellar has lent the score to the session. */
let isAway = false;
const calls: string[] = [];
const kept = { total: 100n, best: 10n };
mock.module("./game.ts", { namedExports: {
  Game: class {
    user = "ME";
    isFunded = false;
    fund = async () => { if (!this.isFunded) calls.push("fund"); this.isFunded = true; };
    start = async () => {
      calls.push("start");
      await opens.promise;
      state ??= { score: kept.total, best: kept.best, pot: 0n, rolling: false };
    };
    resume = async () => {
      if (isAway) state = { score: 122n, best: 22n, pot: 14n, rolling: false };
      return isAway;
    };
    roll = async () => {
      calls.push("roll");
      const pot = next === 1 ? 0n : state!.pot + BigInt(next);
      landed(next, Number(pot));
      state = { ...state!, pot };
    };
    bank = async () => {
      calls.push("bank");
      state = { ...state!, score: state!.score + state!.pot, pot: 0n };
    };
    bringHome = async () => {
      calls.push("home");
      const isHome = await home.promise;
      [kept.total, state] = [state!.score, undefined];
      return isHome;
    };
    loan = async () => ({ away: isAway, asked: false, late: false });
    onStellar = async () => ({ score: { ...kept }, table: [{ user: "A", best: 30 }, { user: "ME", best: 10 }, { user: "B", best: 7 }] });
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
const signIn = { who: undefined as object | undefined, wanted: () => undefined, need: async () => { signIn.who = {}; changed(); }, onChange: (then: () => void) => { changed = then; } };
let changed = () => {};
/** What asks for a sign-in before the page hears of a press. */
let first: (id: string) => Promise<void>;
mock.module("../../first.ts", { namedExports: {
  pressAgain: (button: Part) => button.click(),
  signInFirst: () => { first = async (id) => { if (!signIn.who) await signIn.need(); part(`#${id}`).click(); }; },
} });
mock.module("../../signin.ts", { namedExports: { startSignIn: () => signIn } });
mock.module("../../account.ts", { namedExports: { keys: () => ({}) } });
mock.module("../../names.ts", { namedExports: { playAs() {}, nameTag: () => new Part() } });
mock.module("../../join.ts", { namedExports: { join: async () => ({ contracts: {}, flyby: { wallet() {} } }) } });
mock.module("./sounds.ts", { namedExports: { startSounds: () => () => {} } });

const settled = async () => { for (let i = 0; i < 30; i++) await turn(); };
const press = async (id: string) => {
  await first(id);
  await settled();
};
const text = (id: string) => part(`#${id}`).textContent;
await import("./main.ts");
await settled();

test("the first press signs in, opens a game and rolls", async () => {
  assert.deepEqual(calls, []);
  await press("roll");
  assert.deepEqual(calls, ["fund", "start"]);
  assert.match(text("notice"), /Starting a game/);
  opens.resolve();
  await settled();
  assert.deepEqual(calls, ["fund", "start", "roll"]);
  assert.equal(text("pot"), "4");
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
  assert.equal(text("notice"), "22 banked. Your best so far, and the 2nd best of all.");
});

test("a one takes nothing from an empty pot", async () => {
  next = 1;
  await press("roll");
  assert.equal(sides[0]!.textContent, "1");
  assert.equal(text("said"), "A one. The pot was empty.");
  next = 5;
  await press("roll");
  next = 1;
  await press("roll");
  assert.equal(sides[0]!.textContent, "−5");
});

test("the score is on its way at once, and the next game waits until the score is home", async () => {
  calls.length = 0;
  await press("home");
  assert.equal(text("notice"), "Your score is on its way to Stellar.");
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
  state = { score: 122n, best: 22n, pot: 14n, rolling: false };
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

test("whoever only looks sends nothing, also when they are signed in and a game is open", async () => {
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
    changed();
    await settled();
    assert.deepEqual([calls, text("pot"), part("#roll").ariaDisabled], [[], "14", "false"]);
    // The first press has the faucet asked, once.
    isAway = false;
    await press(id);
    await press("roll");
    assert.deepEqual(calls, ["fund", id, "roll"]);
  }
});
