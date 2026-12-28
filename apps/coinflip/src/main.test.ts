import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";

/** As much of an element as the page asks of one. */
class Part {
  id = "";
  textContent = "";
  innerHTML = "";
  hidden = false;
  disabled = false;
  ariaDisabled = "false";
  dataset: Record<string, string> = {};
  classList = { toggle() {} };
  children = [0, 1, 2, 3].map(() => ({ classList: { toggle() {} } }));
  heard: Record<string, (e: object) => Promise<void>> = {};
  addEventListener(kind: string, heard: Part["heard"][string]) { this.heard[kind] = heard; }
  click() { void this.heard.click!({ preventDefault() {} }); }
  checkVisibility = () => true;
  replaceChildren(...all: (string | Part)[]) { this.textContent = all.map((one) => (typeof one === "string" ? one : one.textContent)).join(""); }
  focus() {}
}
const parts = new Map<string, Part>();
const part = (name: string) => parts.get(name) ?? parts.set(name, new Part()).get(name)!;
const pressable = ["flip", "ride", "wait", "leave", "out"].map((id) => Object.assign(part(`#${id}`), { id }));
let every: () => void;
Object.assign(globalThis, {
  document: {
    activeElement: null,
    getElementById: (id: string) => part(`#${id}`),
    querySelector: part,
    querySelectorAll: (of: string) => (of.startsWith(".row") ? [] : pressable),
    createElement: () => new Part(),
  },
  setInterval: (work: () => void) => { every = work; },
});

const X = 10_000_000n;
const bytes = (n: number) => new Uint8Array(32).fill(n);
const [ME, RIVAL] = [bytes(7), bytes(9)];
type Flip = { player: { address: Uint8Array; seed: Uint8Array }; rival: { address: Uint8Array; seed: Uint8Array } | null; heads: boolean; stake: bigint; at: bigint };
/** The session. */
let held = 100n * X, most = 200n * X;
let seats: { player: Uint8Array; heads: boolean; stake: bigint }[] = [];
let flying: Flip | undefined;
let refuse: string | undefined;
/** The call runs, but its answer gets lost. */
let isLost = false;
/** The coin is down before anyone can see it. */
let isInstant = false;
let isOpen = true;
/** The past events do not have the landing. */
let hide = false;
let landed: object | undefined;
const calls: string[] = [];
const words: string[] = [];
let kept: object | undefined;
/** A stake that waits at a coin that this one replaced. */
let left: { heads: boolean; stake: bigint; app: string } | undefined;
/** What the proof of a flip comes to. */
let proven: object | undefined;
let tosses = 0n;
/** Another time for each toss. */
const at = () => ++tosses;
let page: { read(): Promise<object>; show(now: object): void; take(events: object[]): void };

const hex = (seed: Uint8Array) => Buffer.from(seed).toString("hex");
mock.module("./flipper.ts", { namedExports: {
  STAKES: [1n, 5n, 10n, 25n].map((one) => one * X), LOST_MS: 60_000, idOf: ({ player, at }: Flip) => `${hex(player.address)}-${at}`, isSure: (e: Error) => e.message !== "NoAnswer",
  TossEvent: { decode: (e: { toss?: object }) => e.toss && { fields: { flip: e.toss } } },
  LandEvent: { decode: (e: { land?: object }) => e.land && { fields: e.land } },
  Flipper: class {
    address = ME;
    get sent() { return kept; }
    set sent(one) { kept = one; }
    look = async () => ({ is_open: isOpen, most, seats: [...seats], flip: flying });
    count = async () => undefined;
    balance = async () => held;
    approved = async () => true;
    isMine = () => true;
    side = (flip: Flip) => flip.heads === (flip.player.address === ME);
    seedIn = (flip: Flip) => hex(flip.player.address === ME ? flip.player.seed : flip.rival!.seed);
    other = (flip: Flip) => (flip.rival ? "GBrival" : undefined);
    landed = async () => { calls.push("ask"); return hide ? undefined : landed; };
    older = async () => left;
    note = async (heads: boolean, stake: bigint, seed: Uint8Array) => ({ heads, stake, seed: hex(seed), key: "key", block: 1, since: Date.now() });
    giveBack = async () => { calls.push("give back"); };
    proof = async (_: object, { seed }: { seed: string }) => { calls.push(`proof ${seed}`); if (!proven) throw new Error("enough"); return proven; };
    flip = async (heads: boolean, stake: bigint, seed: Uint8Array, waits = false) => {
      calls.push(`${waits ? "wait" : "flip"} ${heads ? "heads" : "tails"} ${stake / X}`);
      if (refuse) throw new Error(refuse);
      held -= stake;
      if (waits) seats.push({ player: ME, heads, stake });
      else flying = { player: { address: ME, seed }, rival: null, heads, stake, at: at() };
      if (isInstant) {
        [landed, flying] = [{ flip: flying, heads }, undefined];
        held += 2n * stake;
      }
      if (isLost) throw new Error("NoAnswer");
    };
    leave = async ({ stake, app }: { stake: bigint; app?: string }) => {
      calls.push(app ? `leave ${app}` : "leave");
      if (refuse) throw new Error(refuse);
      if (app) left = undefined;
      seats = seats.filter(({ player }) => player !== ME);
      held += stake;
      if (isLost) throw new Error("NoAnswer");
    };
  },
} });
let changed = () => {};
const signIn = { who: undefined as object | undefined, wanted: () => undefined, need: async () => {}, onChange: (then: () => void) => { changed = then; }, money: async () => {} };
let first: (id: string) => void;
const coin: string[] = [];
mock.module("../../first.ts", { namedExports: { pressAgain: (button: Part) => button.click(), signInFirst: (_who: object, _in: object, _of: string, pressed: (id: string) => string) => { first = (id) => words.push(pressed(id)); } } });
mock.module("../../signin.ts", { namedExports: { startSignIn: () => signIn } });
mock.module("../../names.ts", { namedExports: { nameTag: (textContent: string) => Object.assign(new Part(), { textContent }) } });
mock.module("../../arrival.ts", { namedExports: { countUp: (box: Part, to: bigint) => { box.textContent = String(to / X); } } });
mock.module("../../join.ts", { namedExports: { join: async () => ({ contracts: { app: "11111111111111111111111111111111" }, flyby: { status: {}, watch: (given: typeof page) => {
  page = given;
  return { again: async () => page.show(await page.read()) };
} } }) } });
let pick: Record<string, (one: never) => void> = {};
const buttons = await import("../../buttons.ts");
mock.module("../../buttons.ts", { namedExports: { ...buttons, choices: (group: Part, _all: object, _first: object, _name: object, take: (one: never) => void) => {
  pick[group === part("#sides") ? "side" : "stake"] = take;
  return () => {};
} } });
mock.module("./sounds.ts", { namedExports: { startSounds: () => (sound: string) => coin.push(sound) } });
mock.module("./coin.ts", { namedExports: { startCoin: () => ({
  lay() {}, toss: () => coin.push("up"), drop: () => coin.push("drop"),
  land: async (heads: boolean, how: string) => { coin.push(`${heads ? "heads" : "tails"} ${how}`); },
}) } });

const settled = async () => { for (let i = 0; i < 30; i++) await turn(); };
const press = async (id: string) => { part(`#${id}`).click(); await settled(); };
const fall = async (heads: boolean | null) => {
  const flip = flying!;
  flying = undefined;
  const isMine = heads === null || heads === (flip.heads === (flip.player.address === ME));
  if (isMine) held += (heads === null ? 1n : 2n) * flip.stake;
  page.take([{ land: { flip, heads } }]);
  await settled();
};
const text = (id: string) => part(`#${id}`).textContent;
const isOn = (id: string) => part(`#${id}`).ariaDisabled === "false";

await import("./main.ts");
await settled();

test("what was pressed before the sign-in is kept, with its side and stake", async () => {
  first("flip");
  assert.deepEqual(JSON.parse(words[0]!), { id: "flip", heads: true, stake: String(5n * X) });
  signIn.who = {};
  changed();
  await settled();
  assert.equal(text("balance"), "100");
});

test("what came of a coin shows only once it lies there, and the money is right before and after", async () => {
  await press("flip");
  assert.deepEqual([calls.splice(0), text("what"), text("sum"), text("balance"), isOn("flip")], [["flip heads 5"], "On heads", "5", "95", false]);
  await fall(true);
  assert.deepEqual([text("what"), text("sum"), text("balance"), isOn("flip"), text("ride")], ["Won", "+5", "105", true, "Leave it on: 10"]);
  assert.deepEqual(coin.splice(0), ["up", "toss", "heads won", "won"]);
});

test("a stake that is left on doubles as long as it wins, and a loss ends it", async () => {
  await press("ride");
  await fall(true);
  assert.deepEqual([calls.splice(0), text("what"), text("ride")], [["flip heads 10"], "Won, 2 in a row", "Leave it on: 20"]);
  // The other side may be next, and it is still on.
  pick.side!(false as never);
  await press("ride");
  await fall(true);
  assert.deepEqual([calls.splice(0), text("what"), text("sum"), text("balance"), isOn("ride")], [["flip tails 20"], "Lost", "−20", "95", false]);
  pick.side!(true as never);
});

test("no more is left on than our computer takes", async () => {
  await press("flip");
  most = 9n * X;
  await fall(true);
  assert.deepEqual([isOn("flip"), isOn("ride")], [true, false]);
  most = 200n * X;
});

test("a coin that never landed gives the stake back, and a refused one costs nothing", async () => {
  const before = text("balance");
  await press("flip");
  await fall(null);
  assert.deepEqual([text("balance"), text("notice")], [before, "The coin never landed, and your stake is back."]);
  refuse = "BankTooSmall";
  await press("flip");
  refuse = undefined;
  assert.deepEqual([text("balance"), isOn("flip")], [before, true]);
  assert.match(text("notice"), /more than our computer takes/);
  calls.length = 0;
});

test("a landing that no event told of is asked for", async () => {
  await press("flip");
  const flip = flying!;
  [flying, landed] = [undefined, { flip, heads: true }];
  held += 10n * X;
  every();
  await settled();
  assert.equal(text("what"), "Won");
  // Told again, it counts once.
  const before = text("balance");
  page.take([{ land: { flip, heads: true } }]);
  await settled();
  assert.equal(text("balance"), before);
  [landed, calls.length] = [undefined, 0];
});

test("whoever waits for a person is told who came, and can leave before", async () => {
  await press("wait");
  assert.deepEqual([calls.splice(0), isOn("leave"), isOn("flip")], [["wait heads 5"], true, false]);
  assert.match(part("#against span").textContent, /Waiting for a person on tails with 5 XLM/);
  await press("leave");
  assert.deepEqual([calls.splice(0), kept, isOn("flip")], [["leave"], undefined, true]);
  await press("wait");
  const seed = Buffer.from((kept as { seed: string }).seed, "hex");
  seats = [];
  flying = { player: { address: RIVAL, seed: bytes(3) }, rival: { address: ME, seed }, heads: false, stake: 5n * X, at: at() };
  page.take([{ toss: flying }]);
  assert.match(part("#against span").textContent, /Against GBrival/);
  await fall(true);
  assert.deepEqual([text("what"), kept], ["Won", undefined]);
});

test("with somebody on the same side, the link takes the other one", async () => {
  seats = [{ player: RIVAL, heads: true, stake: 5n * X }];
  await page.read().then(page.show);
  assert.equal(text("wait"), "Take tails");
  calls.length = 0;
  await press("wait");
  assert.deepEqual(calls, []);
  await press("flip");
  assert.deepEqual(calls, ["flip tails 5"]);
});

/** Nobody waits, nothing is in the air, and the player is on heads. */
const calm = async () => {
  [seats, flying, landed, kept, left, proven, refuse, isLost, isInstant, isOpen] = [[], undefined, undefined, undefined, undefined, undefined, undefined, false, false, true];
  pick.side!(true as never);
  await page.read().then(page.show);
  [calls.length, coin.length] = [0, 0];
};

test("whoever waits can leave also once the coin has gone home", async () => {
  await fall(true);
  await calm();
  await press("wait");
  isOpen = false;
  await page.read().then(page.show);
  assert.deepEqual([isOn("leave"), isOn("flip"), isOn("wait")], [true, false, false]);
  assert.match(part("#against span").textContent, /Stop waiting to get your 5 XLM back/);
  await press("leave");
  assert.deepEqual([calls, seats, kept, isOn("leave")], [["wait heads 5", "leave"], [], undefined, false]);
});

test("a stake whose answer got lost is still there to take back, and only a refusal forgets it", async () => {
  await calm();
  isLost = true;
  await press("wait");
  isLost = false;
  const sent = kept;
  assert.ok(sent);
  every();
  await settled();
  assert.deepEqual([isOn("leave"), isOn("flip"), kept], [true, false, sent]);
  await press("leave");
  assert.deepEqual([seats, kept], [[], undefined]);
  await calm();
  refuse = "SeatTaken";
  await press("wait");
  assert.deepEqual([kept, isOn("leave")], [undefined, false]);
  assert.match(text("notice"), /Somebody else waits/);
});

test("a second try that finds the player's own seat does not call it somebody else's", async () => {
  await calm();
  // The first try got through after the page looked.
  kept = { heads: true, stake: 5n * X, seed: "first", since: Date.now() };
  seats = [{ player: ME, heads: true, stake: 5n * X }];
  refuse = "SeatTaken";
  await press("wait");
  assert.deepEqual([text("notice"), isOn("leave"), (kept as { seed: string }).seed], ["", true, "first"]);
});

test("a seat that was taken on another device is shown, and gone once it is left there", async () => {
  await calm();
  seats = [{ player: ME, heads: false, stake: 25n * X }];
  await page.read().then(page.show);
  assert.deepEqual([text("what"), text("sum"), isOn("leave"), isOn("flip")], ["On tails", "25", true, false]);
  seats = [];
  await page.read().then(page.show);
  assert.deepEqual([isOn("leave"), isOn("flip")], [false, true]);
});

test("a flip is over also if the page heard neither of its toss nor of its landing", async () => {
  await calm();
  isInstant = true;
  await press("flip");
  assert.deepEqual([text("what"), isOn("flip"), kept], ["Won", true, undefined]);
  assert.equal(text("balance"), String(held / X));
});

test("a flip whose answer got lost can still be checked", async () => {
  await calm();
  isLost = true;
  await press("flip");
  const { seed } = kept as { seed: string };
  await fall(true);
  await part("#proof").heard.beforetoggle!({ newState: "open" });
  assert.deepEqual([text("what"), calls.at(-1)], ["Won", `proof ${seed}`]);
});

test("the landing of another coin leaves alone what is known of the last stake", async () => {
  await calm();
  kept = { heads: true, stake: 5n * X, seed: "mine", since: Date.now() };
  page.take([{ land: { flip: { player: { address: ME, seed: bytes(5) }, rival: null, heads: true, stake: X, at: at() }, heads: true } }]);
  await settled();
  assert.equal((kept as { seed: string }).seed, "mine");
});

test("a page that cannot find how a flip ended says so, once", async (t) => {
  await calm();
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  kept = { heads: true, stake: 5n * X, seed: "old", since: now - 3_600_000 };
  // The landing may not be among the events yet.
  await page.read().then(page.show);
  await page.read().then(page.show);
  assert.ok(kept);
  now += 5000;
  await page.read().then(page.show);
  assert.equal(kept, undefined);
  assert.match(text("notice"), /can't find how your last flip ended/);
});

test("whoever was met while away has their coin after a reload, with their balance and a way to a refund", async (t) => {
  await calm();
  await press("wait");
  const seed = Buffer.from((kept as { seed: string }).seed, "hex");
  seats = [];
  flying = { player: { address: RIVAL, seed: bytes(4) }, rival: { address: ME, seed }, heads: false, stake: 5n * X, at: at() };
  part("#balance").textContent = "";
  const again = "./main.ts?reload";
  await import(again);
  await settled();
  assert.deepEqual([text("what"), text("balance")], ["On heads", String(held / X)]);
  assert.match(part("#against span").textContent, /Against GBrival/);
  calls.length = 0;
  const later = performance.now() + 62_000;
  t.mock.method(performance, "now", () => later);
  every();
  await settled();
  assert.deepEqual(calls, ["give back"]);
  await fall(null);
});

test("a flip whose end is not found holds the page up for seconds only", async (t) => {
  await calm();
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  isInstant = true;
  // Its landing is not among the events.
  hide = true;
  await press("flip");
  assert.deepEqual([text("what"), isOn("flip")], ["On heads", false]);
  now += 5000;
  await page.read().then(page.show);
  await settled();
  hide = false;
  assert.deepEqual([isOn("flip"), kept, text("balance")], [true, undefined, String(held / X)]);
  assert.match(text("notice"), /can't find how your last flip ended/);
});

test("a stake that was taken back without an answer is not looked for as a flip", async (t) => {
  await calm();
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  await press("wait");
  isLost = true;
  await press("leave");
  assert.match(text("notice"), /No answer yet|didn't work/);
  now += 5000;
  await page.read().then(page.show);
  assert.deepEqual([text("notice"), kept, isOn("flip")], ["Your 5 XLM are back.", undefined, true]);
});

test("a stake that still waits at an older coin is said to be there, and comes back from there", async () => {
  await calm();
  left = { heads: true, stake: 10n * X, app: "older" };
  await page.read().then(page.show);
  assert.match(part("#against span").textContent, /Your 10 XLM still wait in an older version of this game/);
  assert.deepEqual([isOn("leave"), isOn("flip")], [true, false]);
  await press("leave");
  assert.deepEqual([calls, isOn("flip"), text("notice")], [["leave older"], true, "Your 10 XLM are back."]);
});

test("a rival who uses a seed again is met again", async () => {
  await calm();
  for (const heads of [false, true]) {
    await press("wait");
    const seed = Buffer.from((kept as { seed: string }).seed, "hex");
    seats = [];
    flying = { player: { address: RIVAL, seed: bytes(3) }, rival: { address: ME, seed }, heads: false, stake: 5n * X, at: at() };
    page.take([{ toss: flying }]);
    await fall(heads);
    assert.deepEqual([text("what"), kept], [heads ? "Won" : "Lost", undefined]);
  }
});

test("the tab that sent a flip can check it, also if another tab has seen its end first", async () => {
  await calm();
  await press("flip");
  const { seed } = kept as { seed: string };
  const [first, check] = [page, part("#proof").heard.beforetoggle!];
  const other = "./main.ts?tab";
  await import(other);
  await settled();
  const flip = flying!;
  flying = undefined;
  held += 10n * X;
  page.take([{ land: { flip, heads: true } }]);
  await settled();
  assert.equal(kept, undefined);
  first.take([{ land: { flip, heads: true } }]);
  await settled();
  proven = { value: "0".repeat(64), seed, key: "key", asked: 1n, answered: 2n, isRight: true };
  await check({ newState: "open" });
  assert.deepEqual([calls.at(-1), text("blocks").includes("s after the coin went up")], [`proof ${seed}`, true]);
  // The other tab was not there when the coin went up, so it has no time to tell.
  await part("#proof").heard.beforetoggle!({ newState: "open" });
  assert.equal(text("blocks"), "Asked in block 1, answered in block 2");
});
