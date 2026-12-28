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
type Flip = { player: { address: Uint8Array; seed: Uint8Array }; rival: { address: Uint8Array; seed: Uint8Array } | null; heads: boolean; stake: bigint };
/** The session. */
let held = 100n * X, most = 200n * X;
let seats: { player: Uint8Array; heads: boolean; stake: bigint }[] = [];
let flying: Flip | undefined;
let refuse: string | undefined;
let landed: object | undefined;
const calls: string[] = [];
const words: string[] = [];
let kept: object | undefined;
let page: { read(): Promise<object>; show(now: object): void; take(events: object[]): void };

const hex = (seed: Uint8Array) => Buffer.from(seed).toString("hex");
mock.module("./flipper.ts", { namedExports: {
  STAKES: [1n, 5n, 10n, 25n].map((one) => one * X), LOST_MS: 60_000, hex,
  TossEvent: { decode: (e: { toss?: object }) => e.toss && { fields: { flip: e.toss } } },
  LandEvent: { decode: (e: { land?: object }) => e.land && { fields: e.land } },
  Flipper: class {
    address = ME;
    get waits() { return kept; }
    set waits(seat) { kept = seat; }
    look = async () => ({ is_open: true, most, seats: [...seats], flip: flying });
    count = async () => undefined;
    balance = async () => held;
    approved = async () => isReady;
    isMine = () => true;
    side = (flip: Flip) => flip.heads === (flip.player.address === ME);
    seedIn = (flip: Flip) => hex(flip.player.address === ME ? flip.player.seed : flip.rival!.seed);
    other = (flip: Flip) => (flip.rival ? "GBrival" : undefined);
    landed = async (seed: string) => { calls.push("ask"); return seed ? landed : undefined; };
    giveBack = async () => {};
    flip = async (heads: boolean, stake: bigint, seed: Uint8Array, waits = false) => {
      calls.push(`${waits ? "wait" : "flip"} ${heads ? "heads" : "tails"} ${stake / X}`);
      if (refuse) throw new Error(refuse);
      held -= stake;
      if (waits) seats.push({ player: ME, heads, stake });
      else flying = { player: { address: ME, seed }, rival: null, heads, stake };
    };
    leave = async (heads: boolean, stake: bigint) => {
      calls.push("leave");
      if (refuse) throw new Error(refuse);
      seats = seats.filter(({ player }) => player !== ME);
      held += stake;
    };
  },
} });
let changed = () => {};
let isReady = true;
/** How the money was asked for, and by what. */
const asked: string[] = [];
const signIn = { who: undefined as object | undefined, wanted: () => undefined, need: async () => {}, onChange: (then: () => void) => { changed = then; }, money: async () => void asked.push("by itself"), moneyAgain: async () => { asked.push("pressed"); isReady = true; } };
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

test("the page brings the first money by itself, and only a press asks for more", async () => {
  [held, isReady] = [0n, false];
  changed();
  await settled();
  assert.deepEqual(asked.splice(0), ["by itself"]);
  await press("flip");
  assert.deepEqual([asked, calls], [["pressed"], []]);
  [held, isReady] = [100n * X, true];
  await page.read().then(page.show);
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
  flying = { player: { address: RIVAL, seed: bytes(3) }, rival: { address: ME, seed }, heads: false, stake: 5n * X };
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
