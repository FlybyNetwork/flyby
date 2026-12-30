import assert from "node:assert/strict";
import { mock, test, type TestContext } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { FaucetEmpty, NETWORKS, NoAnswer, NoTokens, NotTaken, openFlyby } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";
import "../../errors.ts";
import { Told } from "../../money.ts";
import { buttonsOf } from "../../pretend.buttons.ts";

/** As much of an element as the page asks of one. */
class Part {
  #text = "";
  get textContent() { return this.#text; }
  set textContent(text: string) { this.texts.push(this.#text = text); }
  innerHTML = "";
  hidden = false;
  disabled = false;
  ariaDisabled = "false";
  dataset = {};
  /** What was written into it, one after another. */
  texts: string[] = [];
  style = {};
  #classes = new Set<string>();
  classList = {
    toggle: (name: string, isOn: boolean) => void (isOn ? this.#classes.add(name) : this.#classes.delete(name)),
    add() {}, remove() {}, contains: (name: string) => this.#classes.has(name),
  };
  pressed?: (e: object) => Promise<void>;
  toggled?: Part["pressed"];
  addEventListener(kind: string, heard: Part["pressed"]) {
    if (kind === "click" && this !== part("#buttons")) this.pressed = heard;
    if (kind === "beforetoggle") this.toggled = heard;
  }
  click() { void this.pressed!({ preventDefault() {} }); }
  appendChild = (part: Part) => part;
  checkVisibility = () => true;
  querySelectorAll = () => [];
  children: Part[] = [];
  onclick?: () => void;
  replaceChildren(...children: Part[]) { this.children = children; }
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
    querySelectorAll: (of: string) => (of === ".ring text" ? sides : buttonsOf("dice").map((id) => Object.assign(part(`#${id}`), { id }))),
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
let state: { score: bigint; best: bigint; turns: bigint; round: bigint; pot: bigint; rolling: boolean; rolled: bigint } | undefined;
let landed: (face: number, pot: number, lost: number, block?: bigint) => void;
/** The newest block, that in which this tab's last roll lands, and its hash. */
let [height, mineAt, hash] = [10n, 0n, ""];
let next = 4;
/** Stellar has lent the score to the session. */
let isAway = false;
/** While the page finds its open game. */
let onResume: (() => void) | undefined;
/** The game that is found, if it is not the usual one. */
let lies: typeof state;
/** A roll is in the air when the page is opened. */
let inAir = false;
/** The rolls whose proof was asked for, and what a one took by it. */
const checked: (number | undefined)[] = [];
let tookAway = 0;
/** What the proof of a roll comes to. */
let verdict = "same";
/** Stellar gives no answer once a place was kept. */
let isDown = false;
const calls: string[] = [];
const games: { isFunded: boolean; fund: () => Promise<void>; onStellar: (signedIn?: string) => Promise<object> }[] = [];
const kept = { total: 100n, best: 10n };
const table: { user: string; account?: string; best: number }[] = [{ user: "A", best: 30 }, { user: "B", best: 7 }];
const left = { turns: 0n, round: 0n, rolling: false, rolled: 0n };
/** The operator never gives its part. */
let isLost = false;
/** How often a secret was to be opened, and why it can't be. */
let [opened, cantOpen]: [number, Error | undefined] = [0, undefined];
/** The answer to `keep` is lost. */
let isUnheard = false;
/** The session takes no roll, or takes it and its answer is lost. */
let [refuses, isCutOff] = [false, false];
/** How many reads of a proof fail. */
let failing = 0;
/** The page doesn't hear of the landing. */
let isMissed = false;
/** What a proof and the faucet wait for. */
let [found, given]: [Promise<void> | undefined, Promise<void> | undefined] = [undefined, undefined];
/** What the session says of the last roll, if it has landed. */
let proven: number | undefined;
/** No other tab rolled after it. */
let isLast = true;
/** The hash never got there. */
let isUnsent = false;
/** The account that has this player's best round, and its own best one. */
let [holder, theirs]: [string | undefined, bigint] = [undefined, 0n];
mock.module("./game.ts", { namedExports: {
  Game: class {
    user = "ME";
    constructor() { games.push(this); }
    isFunded = false;
    delegation = 7n;
    fund = async () => { if (!this.isFunded) calls.push("fund"); await given; this.isFunded = true; };
    start = async (step: (what: string) => void) => {
      calls.push("start");
      step("Locking your record on Stellar");
      await opens.promise;
      state ??= { ...left, score: kept.total, best: kept.best, pot: 0n };
    };
    resume = async () => {
      onResume?.();
      if (isAway) state = lies ?? { ...left, score: 122n, best: 22n, pot: 14n, rolling: inAir };
      return isAway;
    };
    proof = async (roll: Rolled) => {
      checked.push(roll.face);
      const isNewest = roll.hash === hash, face = isNewest ? proven : roll.face ?? 6;
      const proof = { face, lost: tookAway, isLast: isLast && isNewest, value: "00", first: face! - 1, part: "01", secrets: ["02"], key: "05", asked: 1n, answered: 1n, opened: isNewest ? mineAt : 2n, is: verdict };
      // It is what the session said before the wait.
      await found;
      if (failing && failing--) throw new Error("No answer");
      if (isUnsent) throw new Told("The session never got it.");
      return face ? proof : undefined;
    };
    roll = async (asking: (roll: object) => void) => {
      calls.push("roll");
      const last = hash;
      hash = `0a${calls.length}${height}`;
      asking({ delegation: this.delegation, hash, since: height });
      if (refuses) {
        hash = last;
        throw new NotTaken("Refused");
      }
      mineAt = ++height;
      clock += 240;
      if (state!.turns === 10n) state = { ...state!, ...left };
      state = { ...state!, rolling: true, rolled: BigInt(Date.now()) };
      // Another tab opens its secret, and this page hears nothing of it.
      if (isMissed || isCutOff) this.#land();
      if (isCutOff) throw new NoAnswer("It may have run");
    };
    #land() {
      const lost = next === 1 ? state!.pot : 0n;
      const pot = next === 1 ? 0n : state!.pot + BigInt(next);
      state = { ...state!, pot, turns: state!.turns + (next === 1 ? 1n : 0n), rolling: false };
      return () => landed(next, Number(pot), Number(lost), mineAt);
    }
    open = async () => {
      opened++;
      if (isLost) return new Promise<void>(() => {});
      if (cantOpen) throw cantOpen;
      if (state?.rolling && !inAir) this.#land()();
    };
    unroll = async () => {
      if (!isLost || BigInt(Date.now()) < state!.rolled + 60_000n) throw new NotTaken("NotLost");
      calls.push("unroll");
      state = { ...state!, rolling: false };
    };
    bank = async () => {
      calls.push("bank");
      const { score, best, turns, round, pot } = state!;
      state = { ...state!, score: score + pot, pot: 0n, turns: turns + 1n, round: round + pot, best: round + pot > best ? round + pot : best };
    };
    commit = async () => "f00d";
    keep = async (who: { address: string }) => {
      calls.push(`keep ${who.address}`);
      const place = table.find((place) => place.user === this.user);
      if (place) place.account = who.address;
      holder = who.address;
      if (isUnheard) throw new Error("No answer to keep");
      isDown = true;
    };
    offer = async (who: string) => {
      calls.push(`offer ${who}`);
      if (isUnheard) throw new Error("No answer to offer");
    };
    bringHome = async () => {
      calls.push("home");
      const isHome = await home.promise;
      [kept.total, state] = [state!.score, undefined];
      return isHome;
    };
    loan = async () => ({ away: isAway, asked: false, late: false });
    onStellar = async (signedIn?: string) => {
      if (isDown) throw new Error("No answer");
      const best = signedIn && theirs > kept.best ? theirs : kept.best;
      return { mine: { account: holder, best: kept.best }, best, table: table.map((place) => ({ ...place })) };
    };
    watch(guess: { mark: number; isOld(mark: number): boolean }, land: typeof landed, show: (now: typeof state) => void) {
      landed = (face, pot, lost, block = ++height) => land(face, pot, lost, block);
      return { again: async () => {
        const { mark } = guess;
        const now = state;
        await undefined;
        if (!guess.isOld(mark)) show(now);
      } };
    }
  },
} });
type Rolled = { hash: string; face?: number };
class NotSignedIn extends Error {}
/** Whether they close the dialog. */
let closes = false;
/** What the dialog said, and whether this player went along. */
let asked: { line: string; goesAlong: boolean } | undefined;
let options: { line: string; goesAlong: () => boolean; stays: () => string | undefined };
const ACCOUNT = { address: "GDOWAAAAAAAAAAAAJGED", how: "passkey" };
const signIn = {
  who: undefined as { address: string; how: string } | undefined,
  left: undefined as string | undefined,
  need: async () => {
    asked = { line: options.line, goesAlong: options.goesAlong() };
    if (closes) throw new NotSignedIn();
    return (signIn.who ??= ACCOUNT);
  },
  onChange(tell: () => void) { changed = tell; },
};
/** This tab's rolls from before a reload. */
const PLACE = "dice-rolls";
function kept7(...rolls: object[]) {
  const all = rolls.map((roll) => ({ delegation: 7n, start: 122n, turn: 0n, since: height, ...roll }));
  sessionStorage.setItem(PLACE, JSON.stringify(all, (_, it) => (typeof it === "bigint" ? { bigint: String(it) } : it)));
  [hash, mineAt] = [(all.at(-1) as { hash?: string }).hash!, ++height];
}
/** What the page keeps of them. */
const keeps = () => (JSON.parse(sessionStorage.getItem(PLACE) ?? "[]") as Rolled[]).map(({ face }) => face);
/** Whether there is a way to the proofs. */
const isThere = () => part("#check").classList.contains("known");
const faces = () => part("#rolls").children.map((one) => one.textContent);
/** Opens the page anew. */
async function load(name: string) {
  const page = `./main.ts?${name}`;
  await import(page);
  await settled();
}
/** The second look at a roll that wasn't there at the first. */
async function late() {
  timers.findLast(({ ms }) => ms === 3000)!.then();
  await settled();
}
/** Tells the page that somebody signed in. */
let changed = () => {};
mock.module("../../signin.ts", { namedExports: { NotSignedIn, pageOf: (address: string) => `at/${address}`, startSignIn: (given: typeof options) => (options = given, signIn) } });
mock.module("../../account.ts", { namedExports: { keys: (place: string) => {
  localStorage.setItem(place, JSON.stringify({ stellar: [1], engine: [2] }));
  return {};
} } });
mock.module("../../names.ts", { namedExports: { playAs() {}, nameTag: () => new Part() } });
mock.module("../../join.ts", { namedExports: { join: async () => ({ contracts: { home: "HOME" }, flyby: { wallet() {}, status: { network: { passphrase: "Test" } } } }) } });
mock.module("./sounds.ts", { namedExports: { startSounds: () => () => {} } });
mock.module("./loan.ts", { namedExports: { Loan: class {} } });

const settled = async () => { for (let i = 0; i < 30; i++) await turn(); };
const press = async (id: string) => {
  part(`#${id}`).click();
  await settled();
};
const roll = async (side: number) => {
  next = side;
  await press("roll");
};
/** Whether the die shows this side. */
const isUp = (face: number) => {
  const [x, z] = [...(part(".cube").style as { transform: string }).transform.matchAll(/\((-?\d+)deg/g)].map(([, by]) => (Number(by) % 360 + 360) % 360);
  return `${x} ${z}` === ["0 0", "90 0", "0 270", "0 90", "270 0", "180 0"][face - 1];
};
/** Opens the proof. */
const open = async () => {
  void part("#proof").toggled!({ newState: "open" });
  await settled();
};
/** Where the keys are that nobody has signed in for. */
const key = () => Object.keys(localStorage).find((place) => place.endsWith("-test-keys"))!;
const text = (id: string) => part(`#${id}`).textContent;
/** What the page says of the turn. */
const said = () => part("#turn").innerHTML.replace(/<.?b>/g, "");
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
  assert.equal(text("more"), "Locking your record on Stellar");
  opens.resolve();
  await settled();
  assert.deepEqual(calls, ["fund", "start", "roll"]);
  assert.equal(text("pot"), "4");
  assert.equal(signIn.who, undefined);
  assert.equal(text("said"), "4. The pot is 4.");
  assert.match(text("more"), /^Answered in 0\.24 s\./);
});

test("a pot runs into the round, and the page says how good it was", async () => {
  next = 6;
  for (let i = 0; i < 3; i++) await press("roll");
  const seen = () => [text("pot"), said()];
  assert.deepEqual([...seen(), text("score"), text("there")], ["22", "Turn 1 of 10, 0 banked", "10", "kept on Stellar"]);
  await press("bank");
  assert.deepEqual([...seen(), text("score"), text("there")], ["22", "Turn 2 of 10, 0 banked", "22", "on its way to Stellar"]);
  clock += 350;
  frames.pop()!();
  assert.deepEqual(seen(), ["11", "Turn 2 of 10, 11 banked"]);
  clock += 350;
  frames.pop()!();
  assert.deepEqual(seen(), ["0", "Turn 2 of 10, 22 banked"]);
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
  assert.equal(said(), "Turn 4 of 10, 22 banked");
  for (let i = 0; i < 6; i++) await press("roll");
  assert.equal(text("notice"), "A one. The pot was empty. 1 turn left.");
  await press("roll");
  assert.equal(text("notice"), "A one. The pot was empty. Round over with 22. Your best so far, and the 2nd best of all.");
  assert.deepEqual([said(), text("roll")], ["Round over with 22", "New round"]);
  await press("roll");
  assert.deepEqual([said(), text("roll")], ["Turn 2 of 10, 0 banked", "Roll"]);
});

test("one who is in the table is asked once, and signs in and signs only if they want to", async () => {
  await look();
  assert.equal(part("#offer").hidden, true);
  table.push({ user: "ME", best: 22 });
  kept.best = 22n;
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
  assert.deepEqual(calls, [`keep ${ACCOUNT.address}`]);
  assert.match(text("notice"), /^Your best round is under GDOW.*JGED now\.$/);
  isDown = false;
  await look();
  assert.equal(part("#keep").hidden, true);
});

test("a player hears before they sign in what becomes of the game that the account has here, and only then goes along", async () => {
  assert.doesNotMatch(options.line, /before/);
  localStorage.setItem(`${key().replace("test-", "")}-GOTHER`, "{}");
  assert.match(options.line, /you go on with that game\. The one you have now stays in this browser for whoever logs in next\. .* keep that under your account instead\.$/);
  assert.equal(options.goesAlong(), false);
  assert.equal(asked!.goesAlong, true);
  [table.at(-1)!.account, holder, signIn.who, closes] = [undefined, undefined, undefined, true];
  await look();
  await press("keep");
  assert.match(asked!.line, /you go on with the game you have now\. From then on this page doesn't show what the account banked before, its open game or a best round it didn't keep, even if you don't sign\.$/);
  assert.deepEqual([asked!.goesAlong, options.goesAlong()], [true, false]);
  closes = false;
});

/** Lets the page look after a roll that has been in the air for long. */
const help = async () => {
  timers.findLast(({ then, ms }) => ms === 5000 && then.name !== "often")!.then();
  await settled();
  // It doesn't wait for an answer for ever.
  timers.findLast(({ then, ms }) => ms === 5000 && then.name !== "often")!.then();
  await settled();
};

test("a roll that gets no answer is said to be stuck, and after a minute it doesn't count", async (t) => {
  const { pot } = state!, had = keeps();
  isLost = true;
  await press("roll");
  await help();
  assert.match(text("notice"), /^This roll has no number yet\. If the session gives none within a minute/);
  assert.equal(calls.includes("unroll"), false);
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 60_001);
  await help();
  assert.equal(calls.includes("unroll"), true);
  assert.match(text("notice"), /gave your roll no number within a minute, so it doesn't count/);
  assert.deepEqual([state!.pot, keeps(), text("pot")], [pot, had, String(pot)]);
  isLost = false;
});

test("a secret that the session doesn't take is opened again until it does, and the page says why", async () => {
  cantOpen = new Told("This browser doesn't have the secret behind this one.");
  next = 4;
  await press("roll");
  await help();
  assert.equal(text("notice"), "This browser doesn't have the secret behind this one.");
  const before = opened;
  cantOpen = undefined;
  await help();
  assert.ok(opened > before);
  assert.deepEqual([text("said"), text("notice"), isUp(4)], [`4. The pot is ${state!.pot}.`, "", true]);
});

test("the score is on its way at once, and the next game waits until the score is home", async () => {
  calls.length = 0;
  await press("home");
  assert.equal(text("notice"), "Your record is on its way back to Stellar.");
  assert.equal(text("score"), "22");
  next = 3;
  await press("roll");
  assert.deepEqual(calls, ["home"]);
  assert.match(text("notice"), /has to reach Stellar first/);
  home.resolve(true);
  await settled();
  assert.deepEqual(calls, ["home", "start", "roll"]);
  assert.deepEqual([text("pot"), text("score")], ["3", "22"]);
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
  assert.match(text("notice"), /the session doesn't answer\. About an hour .*You can close this page until then\./);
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
  assert.deepEqual([text("notice"), text("pot")], ["Your record is on its way back to Stellar.", "0"]);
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
  kept.best += 500n;
  await look();
  const score = text("score");
  assert.equal(score, String(kept.best));
  slow.resolve();
  await settled();
  assert.equal(text("score"), score);
  kept.best = 22n;
  await look();
});

test("whoever only looks sends nothing, also when a game is open", async () => {
  [home, opens] = [later<boolean>(), later()];
  home.resolve(true);
  opens.resolve();
  await press("roll");
  await press("home");
  assert.equal(text("notice"), "Your record is back on Stellar.");
  next = 3;
  for (const id of ["roll", "bank"]) {
    [calls.length, isAway, proven] = [0, true, 3];
    kept7({ hash: "0a" });
    const again = `./main.ts?${id}`;
    await import(again);
    await settled();
    assert.deepEqual([calls, text("pot"), part("#roll").ariaDisabled], [[], "14", "false"]);
    // The roll before the reload can still be checked.
    assert.deepEqual([isThere(), isUp(3)], [true, true]);
    // The first press has the faucet asked, once.
    isAway = false;
    await press(id);
    await press("roll");
    assert.deepEqual(calls, ["fund", id, "roll"]);
  }
});

test("the proof is of the roll that the session has, also if the page missed how it landed", async () => {
  next = 5;
  await press("roll");
  isLost = true;
  await press("roll");
  [isLost, state, proven] = [false, { ...state!, rolling: false, pot: 9n }, 4];
  assert.equal(isUp(5), true);
  await open();
  assert.match(text("verdict"), /^This 4 checks out\./);
  assert.equal(isUp(4), true);
});

test("the proof says what was found of it", async () => {
  for (const [is, words, state] of [["unread", /can't rule out another number/, "part"], ["wrong", /^This 4 does not check out/, "wrong"], ["same", /^This 4 checks out/, "right"]] as const) {
    verdict = is;
    await open();
    assert.match(text("verdict"), words);
    assert.equal((part("#proof").dataset as { state?: string }).state, state);
  }
});

test("the proof puts nothing back into a game that was ended", async () => {
  [home, opens] = [later<boolean>(), later()];
  await press("home");
  proven = 2;
  await open();
  assert.match(text("verdict"), /^This 2 checks out/);
  assert.deepEqual([isUp(4), part(".run").innerHTML], [true, ""]);
  home.resolve(true);
  opens.resolve();
  next = 5;
  await press("roll");
});

test("after a reload this tab's rolls can be checked, also if another tab has rolled since", async () => {
  /** This tab's die in the air lands. */
  const lands = async (face: number) => {
    [state, inAir, proven] = [{ ...state!, rolling: false }, false, face];
    landed(face, 20, 0, mineAt);
    await look();
  };
  [isAway, inAir, proven] = [true, true, undefined];
  kept7({ hash: "0a" });
  await load("air");
  assert.equal(isThere(), false, "it's in the air");
  await lands(6);
  assert.deepEqual([keeps(), isThere(), isUp(6)], [[6], true, true]);
  // It lands before the page knows of its game again.
  kept7({ hash: "0b" });
  [onResume, proven] = [() => landed(2, 22, 0, mineAt), 2];
  await load("early");
  assert.deepEqual([keeps(), isUp(2)], [[2], true]);
  onResume = undefined;
  // Another tab's lands after this one's, which has its true proof still.
  [proven, isLast] = [3, false];
  kept7({ hash: "0c" });
  await load("other");
  landed(5, 20, 0);
  await settled();
  await open();
  assert.match(text("verdict"), /^This 3 checks out/);
  assert.deepEqual([keeps(), isThere(), isUp(5)], [[3], true, true]);
  // It gets there after the first look, or never does.
  for (const [name, came, says] of [["slow", true, /^This 6 checks out/], ["never", false, /^The session never got it/]] as const) {
    [isLast, isUnsent, proven] = [true, true, 6];
    kept7({ hash: name });
    await load(name);
    isUnsent = !came;
    await late();
    await open();
    assert.match(text("verdict"), says);
    assert.deepEqual([keeps(), isThere()], [[came ? 6 : undefined], true]);
  }
  [isUnsent, isAway, proven] = [false, false, undefined];
});

/** The loss while the page was away, and what is shown then. */
const LOSS = "Your last roll was a one. The 21 is gone. 8 turns left.";
/** After `check`, all is as it was before. */
async function withLoss(check: () => Promise<void>) {
  const [before, was, { innerHTML }] = [sessionStorage.getItem(PLACE), state, part(".run")];
  [isAway, proven, tookAway] = [true, 1, 21];
  lies = { ...left, score: 122n, best: 22n, turns: 2n, pot: 0n };
  await check();
  [isAway, lies, proven, tookAway, isLast, failing, state] = [false, undefined, undefined, 0, true, 0, was];
  part(".run").innerHTML = innerHTML;
  if (before) sessionStorage.setItem(PLACE, before);
}

test("a one that took the pot during a reload is told, and once", () => withLoss(async () => {
  kept7({ hash: "0b" });
  await load("lost");
  assert.deepEqual([text("notice"), (part("#game").dataset as { state?: string }).state, sides[0]!.textContent, isUp(1)], [LOSS, "lost", "−21", true]);
  await load("lost-again");
  assert.equal(text("notice"), "Your game is still open.", "it was told");
  // A read that fails is tried again.
  kept7({ hash: "0c" });
  failing = 1;
  await load("lost-late");
  assert.equal(text("notice"), "Your game is still open.");
  await late();
  assert.equal(text("notice"), LOSS);
  // It lands after the page has read the game.
  [proven, inAir, lies] = [undefined, true, { ...lies!, turns: 1n, pot: 21n, rolling: true }];
  kept7({ hash: "0e" });
  await load("lost-in-air");
  [proven, inAir, state] = [1, false, { ...lies, turns: 2n, pot: 0n, rolling: false }];
  await look();
  assert.equal(text("notice"), LOSS);
  // Nothing was lost.
  [proven, lies] = [4, { ...lies!, pot: 25n, rolling: false }];
  kept7({ hash: "0d" });
  await load("won");
  assert.equal(text("notice"), "Your game is still open.");
}));

test("a loss is told beside another notice too", () => withLoss(async () => {
  signIn.left = "A round of 9";
  kept7({ hash: "0b" });
  part("#more").textContent = "";
  await load("beside");
  signIn.left = undefined;
  assert.match(text("notice"), /^You logged in on another tab/);
  assert.deepEqual([text("more"), text("said")], [LOSS, LOSS]);
}));

test("a press right after a reload tells the loss before it rolls, and keeps the list", () => withLoss(async () => {
  // It is pressed before the page has found its game, or while it looks for the roll.
  for (const name of ["before", "while"]) {
    [calls.length, state, next] = [0, name === "before" ? { ...lies! } : undefined, 5];
    isAway = name === "while";
    part("#notice").texts.length = 0;
    kept7({ hash: "0a", face: 4, isTold: true }, { hash: `0b${name}` });
    const page = `./main.ts?press-${name}`;
    await import(page);
    if (name === "before") await settled();
    part("#roll").click();
    await settled();
    assert.deepEqual([calls.includes("roll"), text("notice"), keeps(), isThere()], [false, LOSS, [4, 1], true], name);
    assert.notEqual(text("more"), LOSS, "once");
    assert.equal(part("#notice").texts.filter((said) => said === LOSS).length, 1, name);
    proven = 5;
    await press("roll");
    assert.deepEqual([calls.includes("roll"), keeps()], [true, [4, 1, 5]], name);
    proven = 1;
  }
  // The first press finds the game, and is refused.
  [state, isAway, proven, refuses] = [{ ...lies! }, false, 4, true];
  kept7({ hash: "0a", face: 6, isTold: true }, { hash: "0b" });
  await load("press-refused");
  await press("roll");
  refuses = false;
  assert.deepEqual([keeps(), isThere()], [[6, 4], true]);
}));

test("a one whose answer is lost is told as well", () => withLoss(async () => {
  lies = { ...lies!, pot: 21n };
  await load("cut-off");
  [isCutOff, next] = [true, 1];
  await press("roll");
  isCutOff = false;
  assert.match(text("notice"), /^No answer yet\. It may still have gone through/);
  assert.equal(text("more"), LOSS.replace("8 turns", "7 turns"));
  assert.deepEqual([keeps().at(-1), isThere(), sides[0]!.textContent], [1, true, "−21"]);
  // It is told once if the page sees it land after all.
  [isCutOff, proven, state] = [true, undefined, { ...lies!, pot: 21n }];
  await press("roll");
  [isCutOff, proven] = [false, 1];
  part("#more").textContent = "";
  landed(1, 0, 21, mineAt);
  await settled();
  assert.deepEqual([text("notice"), text("more")], [LOSS.replace("Your last roll was a", "A").replace("8 turns", "7 turns"), ""]);
}));

test("a loss whose landing the page missed is told with the next read, and before another roll", () => withLoss(async () => {
  const START = { ...lies!, pot: 21n };
  const away = (name: string) => { lies = { ...START }; sessionStorage.removeItem(PLACE); return load(name); };
  const lost = LOSS.replace("8 turns", "7 turns");
  // The call was answered.
  await away("missed");
  [isMissed, next] = [true, 1];
  await press("roll");
  assert.deepEqual([text("notice"), isUp(1), sides[0]!.textContent, keeps()], [lost, true, "−21", [1]]);
  // Its event comes after all.
  landed(1, 0, 21, mineAt);
  await settled();
  assert.equal(text("notice"), lost, "it is told once");
  [next, proven, state] = [3, 3, { ...state!, pot: 21n }];
  await press("roll");
  assert.deepEqual([text("said"), isUp(3), keeps()], ["3. The pot is 24.", true, [1, 3]]);
  isMissed = false;
  // It was not, and the line stays down for both looks.
  await away("line-down");
  [isCutOff, next, proven, failing] = [true, 1, 1, 2];
  await press("roll");
  isCutOff = false;
  const retries = () => timers.filter(({ ms }) => ms === 3000).length;
  const had = retries();
  await late();
  assert.deepEqual([text("more") === lost, retries()], [false, had], "from here on it waits for a read");
  await look();
  assert.equal(text("more"), lost);
  // Pressed again before the look is through.
  await away("pressed-again");
  const slow = later();
  [isCutOff, found] = [true, slow.promise];
  await press("roll");
  [isCutOff, calls.length, next] = [false, 0, 5];
  part("#roll").click();
  await settled();
  slow.resolve();
  await settled();
  found = undefined;
  assert.deepEqual([calls, text("notice"), keeps()], [[], lost, [1]]);
  proven = 5;
  await press("roll");
  assert.deepEqual([calls, text("said"), keeps()], [["roll"], "5. The pot is 5.", [1, 5]], "the next press rolls");
}));

test("a number that is found late doesn't undo what the player did since", () => withLoss(async () => {
  for (const isFailing of [false, true]) {
    lies = { ...lies!, pot: 20n };
    sessionStorage.removeItem(PLACE);
    await load(`banked-${isFailing}`);
    const slow = later();
    [isMissed, next, proven, tookAway, found, failing] = [true, 4, 4, 0, isFailing ? undefined : slow.promise, isFailing ? 1 : 0];
    await press("roll");
    await press("bank");
    slow.resolve();
    await settled();
    await look();
    [isMissed, found] = [false, undefined];
    assert.deepEqual([text("notice"), part(".run").innerHTML, keeps()], ["24 banked. 7 turns left.", "", [4]], `failing: ${isFailing}`);
  }
}));

test("a one that lands while a press waits stops that press", () => withLoss(async () => {
  kept7({ hash: "0b" });
  const slow = later();
  [found, calls.length] = [slow.promise, 0];
  await load("lands-now");
  part("#roll").click();
  await settled();
  landed(1, 0, 21, mineAt);
  slow.resolve();
  await settled();
  found = undefined;
  assert.deepEqual([calls, text("notice"), keeps()], [[], LOSS.replace("Your last roll was a", "A"), [1]]);
}));

test("a loss found while a press waits for tokens is told, and nothing rolls", () => withLoss(async () => {
  kept7({ hash: "0b" });
  // Also those of the press itself.
  failing = 2;
  await load("tokens");
  const tokens = later();
  [given, calls.length] = [tokens.promise, 0];
  part("#roll").click();
  await settled();
  assert.deepEqual([calls, text("notice")], [["fund"], "Getting your game ready"]);
  await late();
  tokens.resolve();
  await settled();
  given = undefined;
  assert.deepEqual([calls, text("notice"), keeps()], [["fund"], LOSS, [1]]);
  [next, proven] = [5, 5];
  await press("roll");
  assert.deepEqual([calls, text("said")], [["fund", "roll"], "5. The pot is 5."]);
}));

test("a press waits 5 seconds for a look that hangs, and the loss is not told of a newer roll", () => withLoss(async () => {
  kept7({ hash: "0b" });
  const slow = later();
  found = slow.promise;
  await load("hangs");
  calls.length = 0;
  part("#roll").click();
  await settled();
  // Once at the press, and once after it has its tokens.
  for (let i = 0; i < 2; i++) {
    assert(!calls.includes("roll"));
    [next, proven] = [5, 5];
    timers.findLast(({ ms }) => ms === 5000)!.then();
    await settled();
  }
  assert.equal(calls.at(-1), "roll");
  slow.resolve();
  await settled();
  found = undefined;
  assert.deepEqual([text("said"), text("notice"), text("more").includes("gone")], ["5. The pot is 5.", "", false]);
}));

test("a loss that another tab rolled on from is not kept as told", () => withLoss(async () => {
  isLast = false;
  kept7({ hash: "0b" });
  await load("rolled-on");
  assert.equal(text("notice"), "Your game is still open.");
  assert.deepEqual([keeps(), sessionStorage.getItem(PLACE)!.includes("isTold")], [[1], false]);
}));

test("each roll of the round can be checked, and a new round begins a new list", async () => {
  [home, opens] = [later<boolean>(), later()];
  await press("home");
  home.resolve(true);
  opens.resolve();
  await settled();
  Object.assign(games.at(-1)!, { delegation: 8n });
  for (const face of [4, 5, 6]) await roll(face);
  const pressed = () => part("#rolls").children.findIndex((one) => (one as { ariaPressed?: string }).ariaPressed === "true");
  proven = 6;
  await open();
  assert.deepEqual([part("#list").hidden, faces(), pressed()], [false, ["4", "5", "6"], 2]);
  assert.match(text("verdict"), /^This 6 checks out/);
  checked.length = 0;
  part("#rolls").children[0]!.onclick!();
  await settled();
  assert.deepEqual([checked, pressed(), isUp(6)], [[4], 0, true], "the die stays as it is");
  assert.match(text("verdict"), /^This 4 checks out/);
  // A refused roll leaves the list as it was, and the way to it.
  refuses = true;
  await press("roll");
  refuses = false;
  assert.equal(isThere(), true);
  await open();
  assert.deepEqual(faces(), ["4", "5", "6"]);
  // One whose answer is lost may have landed, so it stays with its hash.
  [isCutOff, next, proven] = [true, 3, 3];
  await press("roll");
  isCutOff = false;
  assert.deepEqual([keeps(), isThere()], [[4, 5, 6, 3], true]);
  // A landing that comes late, after the next roll is out, is of the one before.
  [isLost, proven] = [true, undefined];
  await press("roll");
  const [first, had] = [mineAt, keeps()];
  state = { ...state!, rolling: false };
  await look();
  polls().then();
  await press("roll");
  landed(2, 30, 0, first);
  assert.deepEqual([had, keeps()], [[4, 5, 6, 3, undefined], [4, 5, 6, 3, 2, undefined]]);
  landed(5, 35, 0, mineAt);
  assert.deepEqual(keeps(), [4, 5, 6, 3, 2, 5]);
  [isLost, state] = [false, { ...state!, rolling: false }];
  // Another tab plays a round to its end.
  state = { ...state!, turns: 10n };
  landed(2, 0, 0);
  await look();
  await roll(3);
  proven = 3;
  await open();
  assert.deepEqual([part("#list").hidden, faces()], [true, ["3"]]);
  // Or begins the next one, in which this tab goes on.
  state = { ...state!, score: state!.score + 40n, turns: 1n, round: 9n, pot: 0n };
  landed(2, 2, 0);
  await look();
  await roll(4);
  assert.deepEqual(keeps(), [4]);
  // Or banks the last turn, which this page doesn't hear of.
  state = { ...state!, turns: 9n, pot: 5n };
  await look();
  await roll(4);
  state = { ...state!, score: state!.score + state!.pot, turns: 10n, round: state!.round + state!.pot, pot: 0n };
  await roll(5);
  await roll(6);
  assert.deepEqual(keeps(), [5, 6]);
  proven = undefined;
});

test("another tab's roll is not taken for one that was refused", async () => {
  const before = sessionStorage.getItem(PLACE);
  refuses = true;
  await press("roll");
  refuses = false;
  assert.equal(sessionStorage.getItem(PLACE), before);
  part("#more").textContent = "";
  landed(2, 22, 0);
  await settled();
  assert.deepEqual([text("more"), sessionStorage.getItem(PLACE)], ["", before]);
});

test("a best round that is not in the table can be kept as well, and is asked for once", async () => {
  table.splice(2);
  [holder, signIn.who] = [undefined, undefined];
  await look();
  assert.deepEqual([part("#offer").hidden, part("#keep").hidden], [true, false]);
  calls.length = 0;
  // Whether it went through or not, the account can sign it again.
  isUnheard = true;
  await press("keep");
  [isUnheard, holder] = [false, undefined];
  assert.doesNotMatch(text("notice"), /is under/);
  assert.deepEqual([asked!.goesAlong, part("#keep").hidden], [true, false]);
  await press("keep");
  assert.deepEqual(calls, [`keep ${ACCOUNT.address}`, `keep ${ACCOUNT.address}`]);
  assert.match(text("notice"), /^Your best round is under/);
  isDown = false;
  await look();
  assert.equal(part("#keep").hidden, true);
});

test("the best round is the account's, if that did better elsewhere, whatever its place", async () => {
  theirs = 90n;
  changed();
  await settled();
  assert.deepEqual([text("score"), text("there")], ["90", "kept on Stellar"]);
  state = { ...state!, turns: 9n, round: 30n, best: 30n, pot: 8n, rolling: false };
  next = 2;
  await press("roll");
  await press("bank");
  assert.match(text("notice"), /Round over with 40\. Your best is 90\.$/);
  assert.deepEqual([text("score"), text("more")], ["90", ""]);
  // It is named if it stays behind: this player's own, also before it reaches Stellar, and not the account's.
  assert.equal(options.stays(), undefined);
  holder = undefined;
  await look();
  assert.equal(options.stays(), "Your unkept round of 40");
  assert.equal(text("keep"), "Put your 22 under GDOW…JGED");
});

test("a best round that is not in the table is offered again until it is there, if it belongs there", async () => {
  [kept.best, theirs, holder, isAway] = [50n, 0n, undefined, false];
  signIn.who = undefined;
  table.splice(0, table.length, ...Array.from({ length: 10 }, (_, i) => ({ user: `R${i}`, best: 60 })));
  const page = "./main.ts?missing";
  await import(page);
  await settled();
  calls.length = 0;
  await look();
  await look();
  assert.deepEqual(calls, [], "nine others and a tenth did better");
  table.splice(1);
  await look();
  assert.deepEqual(calls, [], "it may be on its way");
  isUnheard = true;
  await look();
  await look();
  assert.deepEqual(calls, ["offer ME", "offer ME"], "it may not have got through");
  isUnheard = false;
  await look();
  await look();
  assert.deepEqual(calls, ["offer ME", "offer ME", "offer ME"], "once it did, no more");
  // A row with less than their best is as good as none.
  table.push({ user: "ME", best: 50 });
  calls.length = 0;
  await look();
  kept.best = 55n;
  await look();
  await look();
  table.at(-1)!.best = 55;
  await look();
  await look();
  assert.deepEqual(calls, ["offer ME"]);
  table.pop();
  // The account did better with another key. Its row says nothing of this player's.
  [theirs, signIn.who] = [90n, ACCOUNT];
  table.push({ user: "OTHER", account: ACCOUNT.address, best: 90 });
  const again = "./main.ts?theirs";
  await import(again);
  await settled();
  calls.length = 0;
  await look();
  assert.deepEqual(calls, ["offer ME"]);
  table.pop();
  await look();
  await look();
  assert.deepEqual(calls, ["offer ME", `offer ${ACCOUNT.address}`]);
});

test("one who comes back logged in hears of a round that a guest left in this browser, as long as no account has it", async () => {
  [signIn.who, isAway, state] = [ACCOUNT, false, undefined];
  for (const [account, says] of [["GOTHER", /^Ten turns a round/], [undefined, /^A round of 55 played without an account is still in this browser\. Log out to keep it\.$/]] as const) {
    holder = account;
    const page = `./main.ts?left-${account}`;
    await import(page);
    await settled();
    assert.match(text("notice"), says);
  }
});

test("a guest who was swapped for an account by a login in another tab hears what stays behind, and nothing else", async () => {
  signIn.left = "Your unkept round of 40 and a pot of 30";
  const page = "./main.ts?left";
  await import(page);
  await settled();
  assert.equal(text("notice"), "You logged in on another tab, so you play as your account now. Your unkept round of 40 and a pot of 30 will stay in this browser for whoever logs in next. Log out to go on with that game.");
  signIn.left = undefined;
});

test("one who logs in from the header is asked for the signature too, wherever their best round stands", async () => {
  [kept.best, theirs, holder, signIn.who, isAway, state] = [40n, 0n, undefined, undefined, false, undefined];
  table.splice(0, table.length, ...Array.from({ length: 10 }, (_, i) => ({ user: `R${i}`, best: 60 })));
  const page = "./main.ts?header";
  await import(page);
  await settled();
  assert.equal(part("#offer").hidden, true);
  signIn.who = ACCOUNT;
  changed();
  await settled();
  assert.deepEqual([part("#offer").hidden, text("why"), text("save")], [false, "Your best round isn't under your account yet.", "Put your 40 under GDOW…JGED"]);
  theirs = 90n;
  await look();
  assert.equal(part("#offer").hidden, true, "it would change nothing");
  theirs = 0n;
  await look();
  calls.length = 0;
  await press("save");
  isDown = false;
  await look();
  assert.deepEqual([calls, part("#offer").hidden], [[`keep ${ACCOUNT.address}`], true]);
});

test("a round is not said to be on its way once a better one of the account is on Stellar", async () => {
  [holder, signIn.who, next] = [undefined, undefined, 6];
  await press("roll");
  state = { ...state!, best: 40n, round: 40n };
  await look();
  await press("roll");
  await press("bank");
  assert.match(text("more"), /^Your best round reaches Stellar/);
  [theirs, signIn.who] = [90n, ACCOUNT];
  changed();
  await settled();
  assert.deepEqual([text("more"), text("there")], ["", "kept on Stellar"]);
});

test("the rolls are those of this pot, also after another tab has banked it or ended the game", async () => {
  const row = () => part(".run").innerHTML.replace(/<.*?>/g, "");
  for (const side of [4, 5]) await roll(side);
  assert.equal(row(), "45");
  // The page hears of it with its next roll only.
  state = { ...state!, pot: 0n, turns: state!.turns + 1n };
  for (const side of [3, 6, 1]) await roll(side);
  assert.equal(row(), "361");
  await roll(2);
  assert.equal(row(), "2");
  state = undefined;
  await look();
  assert.equal(row(), "");
});

test("a pot can be banked again once there are tokens for it", async () => {
  await roll(4);
  const game = games.at(-1)! as (typeof games)[number] & { bank: () => Promise<void> };
  const { bank } = game;
  game.bank = async () => { throw new NoTokens("This account has no session tokens"); };
  calls.length = 0;
  await press("bank");
  assert.deepEqual([calls, text("said"), text("pot")], [["fund"], "Ready again.", "4"]);
  game.bank = bank;
  await press("bank");
  assert.deepEqual(calls, ["fund", "bank"]);
});

test("before anything is kept the page says so, and the link to what brought a best round outlives a reload", async () => {
  const [was, best] = [state, kept.best];
  const seen = () => [text("score"), text("there"), (part("#there") as { href?: string }).href];
  [kept.best, state, isAway, signIn.who] = [0n, undefined, false, undefined];
  const load = async (name: string) => {
    const page = `./main.ts?${name}`;
    await import(page);
    await settled();
  };
  await load("nothing");
  assert.deepEqual(seen(), ["–", "nothing on Stellar yet", "at/HOME"]);
  [state, lies, isAway] = [undefined, { ...left, score: 77n, best: 77n, turns: 1n, round: 77n, pot: 0n }, true];
  await look();
  assert.deepEqual(seen().slice(0, 2), ["77", "on its way to Stellar"]);
  kept.best = 77n;
  await look();
  const there = ["77", "kept on Stellar", "https://testnet.stellarindex.io/transactions/f00d"];
  assert.deepEqual(seen(), there);
  await load("kept");
  assert.deepEqual(seen(), there);
  // Another player of the account did better, which that transaction says nothing of.
  kept.best = 80n;
  await look();
  assert.deepEqual(seen(), ["80", "kept on Stellar", "at/HOME"]);
  [state, lies, isAway, kept.best] = [was, undefined, false, best];
});

/** What the SDK throws when a gateway's faucet answers this, or nothing at all. */
async function faucetSaid(t: TestContext, status?: number, text?: string) {
  t.mock.method(globalThis, "fetch", async (at: string, request?: RequestInit) => {
    if (String(at).endsWith("/faucet")) return status ? new Response(text, { status }) : Promise.reject(new TypeError("Failed to fetch"));
    if (String(at).endsWith("/status")) return Response.json({ network: NETWORKS.local, hub: "HUB", operator: 3, block: 1, blockMs: 10 });
    const { id, method } = JSON.parse(String(request!.body));
    const says: Record<string, object> = {
      getVersionInfo: { implementation: "test", wireFormat: "14.0.0", supportedMethods: ["getVersionInfo", "getNetworkInfo", "getServerLimits", "faucet_requestAirdrop"] },
      getNetworkInfo: { networkHash: "1".repeat(32) },
      getServerLimits: { maxSimulationGas: "25000000", maxSimulationCalldataBytes: "1000", maxEventsPerPage: 1, maxTransactionsPerPage: 1, maxCursorBytes: "1" },
    };
    return Response.json({ jsonrpc: "2.0", id, result: says[method] });
  });
  const flyby = await openFlyby("http://faucet.test", { background: true });
  return flyby.faucet(new Uint8Array(32) as ContractAddress).then(() => assert.fail("It gave something"), (e: unknown) => e);
}

test("a press that nobody can pay for ends at once, and the ways out work again", async (t) => {
  const was = state;
  [state, lies, isAway] = [undefined, { ...left, score: 9n, best: 9n, turns: 1n, round: 3n, pot: 6n }, true];
  await load("unpaid");
  for (const [e, says] of [
    [await faucetSaid(t, 424, "The session gave nothing. Ask again"), /^The test faucet gave nothing\. Try again in a minute/],
    [await faucetSaid(t, 424, "Stellar's Friendbot gave no account, so the session gave nothing. Ask again"), /^Stellar's test faucet made you no account/],
    [await faucetSaid(t, 429, "Too many faucet requests from your network, which has had its share for now. Try again in 5 minutes"), /had its share.*Try again in 5 minutes/],
    [await faucetSaid(t, 429, "Too many calls"), /^Too many calls come from your network/],
    [await faucetSaid(t, 507, "This session has nearly run out of room, so until its operator makes room it gives nothing away"), /nearly full/],
    [await faucetSaid(t, 502, "The session did not answer"), /^The test faucet didn't answer/],
    [await faucetSaid(t), /^The test faucet didn't answer/],
    [new FaucetEmpty(), /faucet is empty/],
    // Of a look at what this player holds.
    [new TypeError("Failed to fetch"), /session isn't answering/],
  ] as const) {
    given = Promise.reject(e);
    await press("bank");
    assert.match(text("notice"), says);
    assert.deepEqual([part("#home").disabled, part("#bank").disabled, text("pot")], [false, false, "6"]);
  }
  given = undefined;
  await press("bank");
  assert.match(text("notice"), /6 banked/);
  [state, lies, isAway] = [was, undefined, false];
});
