import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import * as real from "./game.ts";
import type { Held, Kept } from "./life.ts";
import { STAKE, STILL, type Wish } from "./rules.ts";
import type { Scene } from "./sight.ts";

let focused: Part | undefined;
/** As much of an element as the page asks of one. */
class Part {
  get textContent(): string {
    return this.children.map((one) => (one as Part).textContent ?? one).join("");
  }
  set textContent(text: string) {
    this.children = text ? [text] : [];
  }
  hidden = false;
  inert = false;
  disabled = false;
  ariaBusy = "false";
  onclick?: (e?: object) => void;
  classes = new Set<string>();
  classList = {
    add: (name: string) => this.classes.add(name),
    contains: (name: string) => this.classes.has(name),
    toggle: (name: string, on = !this.classes.has(name)) => void (on ? this.classes.add(name) : this.classes.delete(name)),
  };
  focus() {
    focused = this;
  }
  children: unknown[] = [];
  append(...all: unknown[]) {
    this.children.push(...all);
  }
  replaceChildren(...all: unknown[]) {
    this.children = all;
  }
  getBoundingClientRect = () => ({ width: 300, right: 340, top: 200 });
}
const parts = new Map<string, Part>();
const part = (id: string) => parts.get(id) ?? parts.set(id, new Part()).get(id)!;
const hears = new Map<string, (e: object) => void>();
let beat = () => {}, draw = () => {};
/** The page is opened by somebody who wants no motion. */
const calm = { matches: true };
const stored = new Map<string, string>([["outgrow-used-peace", "yes"]]);
const page = { hidden: false, getElementById: part, querySelector: (of: string): object | null => (of === "h1" ? part("name") : null), querySelectorAll: (): object[] => [], createElement: () => new Part() };
Object.assign(globalThis, {
  document: page,
  localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, to: string) => void stored.set(key, to) },
  addEventListener: (name: string, does: (e: object) => void) => void hears.set(name, does), requestAnimationFrame: (work: () => void) => ((draw = work), 0), innerWidth: 1440, innerHeight: 900,
  // By hand, and what other parts do now and then not at all.
  setInterval: (work: () => void, ms: number) => void (ms === 2000 && (beat = work)),
  fetch: async () => ({ json: async () => ({ app: "11111111111111111111111111111111", home: "C1", bots: ["robot"] }) }),
  matchMedia: () => calm,
});

const [ME, BOB] = ["me", "bob"];
/** The session. */
let on: real.Watcher, game: real.Game;
let kept: Kept | undefined, ended: (real.Gone & Held & { eater?: string }) | undefined;
let balance = 100n * 10_000_000n, owed = 0n, refuse: string | undefined, isStopped = false;
let quiet = 0;
let standing: { name: string; worth: number }[] = [];
const calls: string[] = [];
/** Stellar has paid the last cash-out. */
let arrive = () => {}, isSlow = false, refuseSigner = false, giveUp!: (why: Error) => void;
mock.module("./game.ts", { namedExports: { ...real, best: async () => standing, Game: class extends real.Game {
  constructor(watcher: real.Watcher) {
    super(watcher);
    on = watcher;
    game = this;
  }
  override follow = () => () => {};
  override isStopped = () => isStopped;
  override quiet = () => quiet;
} } });
mock.module("./player.ts", { namedExports: { START: 100, Player: class {
  name = ME;
  balance = async () => balance;
  owed = async () => owed;
  approved = async () => true;
  keptOf = async () => kept;
  end = async () => ended;
  account = "GABCWXYZ";
  cashOut = async (_to: string, paid: () => void) => {
    arrive = paid;
    if (isSlow) await new Promise((_, no) => (giveUp = no));
    return 95n * 10_000_000n;
  };
  collect = async () => { calls.push("collect"); };
  leave = async () => { calls.push("leave"); };
  wake = async () => { calls.push("wake"); };
  enter = async (seat: number) => {
    calls.push("enter");
    if (refuse) throw new Error(refuse);
    sit(seat, 1);
  };
  steer = async ({ seat, life }: Held, call: number, wish: Wish) => { calls.push(`${seat}/${life} ${call} ${wish.splits} ${wish.leaves}`); };
} } });
let drawn!: Scene;
let isHeld = false, isElsewhere = false, answers: Promise<void> | undefined;
mock.module("../../alone.ts", { namedExports: { Alone: class {
  hold = async () => (await answers, isElsewhere ? false : (isHeld = true));
  free = () => void (isHeld = false);
} } });
let signedIn!: { stays(): string | undefined };
mock.module("../../signin.ts", { namedExports: { NotSignedIn: class extends Error {}, startSignIn: (how: typeof signedIn) => ((signedIn = how), { who: {}, need: async () => ({ how: "passkey", address: "CABC", signer: async () => { if (refuseSigner) throw new Error("no"); } }), money: async () => assert.fail("nobody pressed"), moneyAgain: async () => { calls.push("money"); balance = 100n * 10_000_000n; }, onChange() {}, wanted: () => undefined }) } });
mock.module("./painter.ts", { namedExports: { letter: String, Minimap: class { draw() {} }, Painter: class { scale = 1; cut() {} wave() {} look() {} draw(scene: Scene) { drawn = scene; } } } });
mock.module("./sounds.ts", { namedExports: { startSounds: () => () => {} } });
const closing = await import("../../closing.ts");
let moved!: (now: object) => void, reloads = 0;
Object.assign(globalThis, { location: { reload: () => void reloads++ } });
let heard!: (isOpen: boolean) => void, asks = 0;
mock.module("../../closing.ts", { namedExports: { ...closing, whenClosing: (_: object, to: typeof heard) => ((heard = to), async () => void asks++) } });
mock.module("../../moved.ts", { namedExports: { whenMoved: (_: string, to: typeof moved) => void (moved = to) } });
mock.module("../../names.ts", { namedExports: { nameOf: (name: string) => name, nameTag: (name: string) => Object.assign(new Part(), { player: name }) } });
const sdk = await import("@flyby/sdk");
mock.module("@flyby/sdk", { namedExports: { ...sdk, engineAddress: String, openFlyby: async () => ({ status: { network: { passphrase: "Test SDF Network ; September 2015" }, tokens: [{ engine: "1", stellar: "C1" }] } }) } });

const settled = async () => { for (let i = 0; i < 30; i++) await turn(); };
function sit(seat: number, life: number, isIn = false, name = ME) {
  game.sitters[seat] = { name, life, isIn };
  on.seats!();
}
/** What the news of a new connection says. */
async function reconnect(sitters: [number, real.Sitter][]) {
  game.sitters = Array.from({ length: 16 }, (_, n) => sitters.find(([seat]) => seat === n)?.[1]);
  game.isRead = true;
  on.seats!();
  on.connected!();
  await settled();
}
/** The news that the player in the first seat is out. */
function out(why: real.Gone["why"]) {
  game.sitters[0] = undefined;
  on.out!({ seat: 0, name: ME, why, by: 0, worth: STAKE });
  on.seats!();
}
async function press() {
  part("play").onclick!();
  await settled();
}
const isOver = () => !part("panel").hidden && !part("play").disabled && !isHeld;

await import("./main.ts");
await settled();

test("whoever wants no motion sees the moment before the catch at once", async () => {
  draw();
  const pieces = JSON.stringify(drawn.pieces), of = (seat: number) => drawn.pieces.filter((p) => p.seat === seat);
  assert.equal(of(0).length, 2, "the biggest has split");
  assert.ok(of(6).length && Math.min(...of(0).map((p) => Math.hypot(p.at.x - of(6)[0]!.at.x, p.at.y - of(6)[0]!.at.y) - p.radius - of(6)[0]!.radius)) < 400);
  assert.deepEqual(drawn.swallowed, [], "what is eaten would lie there for ever");
  await new Promise((done) => setTimeout(done, 120));
  draw();
  assert.equal(JSON.stringify(drawn.pieces), pieces);
  calm.matches = false;
});

test("whoever was eaten or paid while the page had no connection is told, and can play again", async () => {
  await reconnect([]);
  await press();
  game.sitters[0]!.isIn = true;
  on.seats!();
  await settled();
  assert.ok(part("panel").hidden && isHeld);
  ended = { seat: 0, life: 1, name: ME, why: "left", by: 0, worth: 1.5 * STAKE };
  await reconnect([]);
  assert.ok(isOver());
  assert.deepEqual([part("title").textContent, part("line").textContent], ["+2.50 XLM", "You got out with 7.50 XLM."]);
  await press();
  game.sitters[0]!.isIn = true;
  on.seats!();
  await settled();
  ended = { seat: 0, life: 1, name: ME, why: "eaten", by: 3, worth: STAKE, eater: BOB };
  // Somebody else has the seat by now.
  await reconnect([[0, { name: "cat", life: 2, isIn: true }]]);
  assert.ok(isOver());
  assert.equal(part("title").textContent, "bob ate you");
});

test("whoever a bot ate is told so, and what it cost", async () => {
  await reconnect([[3, { name: "robot", life: 1, isIn: true }]]);
  await press();
  game.sitters[0]!.isIn = true;
  on.seats!();
  await settled();
  on.out!({ seat: 0, name: ME, why: "eaten", by: 3, worth: STAKE });
  assert.deepEqual([part("title").textContent, part("line").textContent], ["robot (bot) ate you", "You lost your 5 XLM."]);
  game.sitters[0] = undefined;
});

const said = () => part("notice").textContent;
const plays = async () => {
  await press();
  game.sitters[0]!.isIn = true;
  on.seats!();
  await settled();
};
/** Timers of the same length go off in order, so the second is after any that the page has set. */
const later = async () => {
  await settled();
  await new Promise((done) => setTimeout(() => setTimeout(done)));
};

test("what came of a cash-out never lies on the arena, and is there to read on the panel", async () => {
  await reconnect([]);
  const cash = async () => {
    part("home").onclick!();
    await settled();
    await later();
  };
  const comes = { arrives: () => arrive(), fails: () => giveUp(new Error("no")) }, says = { arrives: /^95 XLM has arrived at GABC…WXYZ on Stellar\. ?See the account$/, fails: /^That didn't work/ };
  for (const what of ["arrives", "fails"] as const) for (const when of ["before", "in the round", "after"]) {
    isSlow = what === "fails";
    const come = async (now: string) => {
      if (when !== now) return;
      comes[what]();
      await settled();
      await later();
    };
    await cash();
    // At once, and the round begins only later.
    await press();
    await come("before");
    if (when === "before") assert.match(said(), says[what], `${what} ${when}`);
    game.sitters[0]!.isIn = true;
    on.seats!();
    await settled();
    await come("in the round");
    draw();
    assert.deepEqual([part("panel").hidden, said()], [true, ""], `${what} ${when}`);
    out("left");
    await come("after");
    draw();
    assert.match(said(), says[what], `${what} ${when}`);
    part("notice").textContent = "";
  }
  isSlow = false;
});

test("a cash-out and the page's other news leave each other alone", async () => {
  await reconnect([]);
  part("home").onclick!();
  await settled();
  await later();
  part("notice").textContent = "A new version is ready";
  arrive();
  await later();
  draw();
  assert.equal(said(), "A new version is ready");
  part("notice").textContent = "";
  draw();
  assert.match(said(), /^95 XLM has arrived/);
  part("notice").textContent = "A new version is ready";
  await plays();
  assert.equal(said(), "A new version is ready");
  part("notice").textContent = "";
  out("left");
});

test("an earlier cash-out that arrives doesn't replace the refusal of a later one", async () => {
  await reconnect([]);
  part("home").onclick!();
  await settled();
  refuseSigner = true;
  part("home").onclick!();
  await settled();
  refuseSigner = false;
  assert.match(said(), /^That didn't work/);
  arrive();
  await later();
  draw();
  assert.match(said(), /^That didn't work/);
  part("home").onclick!();
  await settled();
  arrive();
  await later();
  assert.match(said(), /^95 XLM has arrived/, "the next one is told");
});

test("a bot is called one also where it wins the round, and where this player ate it", async () => {
  await reconnect([[3, { name: "robot", life: 1, isIn: true }]]);
  await plays();
  on.out!({ seat: 3, name: "robot", why: "eaten", by: 0, worth: STAKE });
  assert.equal(part("notice").textContent, "You ate robot (bot)");
  out("left");
  on.round!({ ...game.round, isOver: true }, { name: "robot", worth: 2 * STAKE });
  assert.equal(part("notice").textContent, "robot (bot) won the round with 10.00");
});

test("a page opened anew in the middle of getting out goes on with it", async () => {
  calls.length = 0;
  kept = { life: 7, call: 40, wish: { ...STILL, splits: 2, leaves: true } };
  await reconnect([[4, { name: ME, life: 7, isIn: true }]]);
  assert.deepEqual(calls, ["4/7 41 2 true"]);
  on.out!({ seat: 4, name: ME, why: "left", by: 0, worth: STAKE });
});

test("a stake that comes back opens the way for the next, and counts until then", async () => {
  await reconnect([]);
  await press();
  assert.equal(part("play").textContent, "You are in the next round");
  assert.equal(signedIn.stays(), "105 XLM");
  game.sitters[0] = undefined;
  on.out!({ seat: 0, name: ME, why: "back", by: 0, worth: STAKE });
  assert.ok(isOver());
  assert.equal(part("title").textContent, "Your stake is back");
});

test("a try that fails leaves the way free for another window", async () => {
  await reconnect([]);
  refuse = "NoAnswer";
  await press();
  refuse = undefined;
  assert.ok(isOver());
});

test("what the page thought was owed is asked again before it is collected", async () => {
  await reconnect([]);
  owed = 5n;
  on.out!({ seat: 0, name: ME, why: "left", by: 0, worth: STAKE });
  await new Promise((done) => setTimeout(done, 250));
  calls.length = 0;
  owed = 0n;
  await press();
  assert.deepEqual(calls, ["enter"]);
});

test("a stake that waited and is gone after a lost connection is told, and leaves the way free", async () => {
  for (const [why, by, title] of [["back", 0, "Your stake is back"], ["eaten", 3, "bob ate you"]] as const) {
    await reconnect([]);
    await press();
    assert.ok(isHeld && part("play").textContent === "You are in the next round");
    ended = { seat: 0, life: 1, name: ME, why, by, worth: STAKE, eater: BOB };
    await reconnect([]);
    assert.ok(isOver());
    assert.equal(part("title").textContent, title);
  }
});

test("who has less than the stake gets test money at the press", async () => {
  await reconnect([]);
  balance = BigInt(STAKE) - 1n;
  calls.length = 0;
  await press();
  assert.deepEqual(calls, ["money", "enter"]);
  out("back");
});

test("an arena that stopped is woken, and lets its players out without a step", async () => {
  kept = { life: 1, call: 0, wish: STILL };
  await reconnect([[0, { name: ME, life: 1, isIn: true }]]);
  isStopped = true;
  calls.length = 0;
  beat();
  await settled();
  assert.deepEqual(calls, ["wake"]);
  assert.match(part("notice").textContent, /has stopped/);
  part("leave").onclick!({});
  await settled();
  assert.equal(calls.at(-1), "leave");
  out("left");
  await settled();
  assert.deepEqual([part("play").disabled, part("play").textContent, part("notice").textContent], [false, "Play again for 5 XLM", ""]);

  // So does one whose player waits, whose button is the only one there is.
  isStopped = false;
  beat();
  await press();
  assert.ok(part("play").disabled);
  isStopped = true;
  beat();
  await settled();
  assert.deepEqual([part("play").disabled, part("play").textContent], [false, "Get your 5 XLM back"]);
  calls.length = 0;
  await press();
  assert.deepEqual(calls, ["leave"]);
  out("back");
  isStopped = false;
  beat();
});

test("a second window takes over a stake that waits once the first is closed, and can get it back", async () => {
  isElsewhere = true;
  await reconnect([[0, { name: ME, life: 1, isIn: false }]]);
  const said = part("play").textContent;
  isStopped = true;
  beat();
  await settled();
  const isLeft = part("play").disabled;
  // First, as the page would go on asking.
  isElsewhere = false;
  assert.deepEqual([said, isLeft], ["Playing in another window", true]);
  await new Promise((done) => setTimeout(done, 1050));
  await settled();
  assert.ok(isHeld && part("play").textContent === "You are in the next round");
  beat();
  await settled();
  assert.deepEqual([part("play").disabled, part("play").textContent], [false, "Get your 5 XLM back"]);
  out("back");
  isStopped = false;
  beat();
});

test("no time is told before a step has told the session's", async () => {
  await reconnect([[3, { name: BOB, life: 1, isIn: false }]]);
  game.round = { number: 4, ends: Date.now() + 90_000, isOver: false };
  draw();
  assert.equal(part("left").textContent, "–");
  game.step({ time: Date.now(), players: new Map(), pieces: new Map(), lunges: new Map(), viruses: [], shots: [], dots: [] });
  draw();
  assert.match(part("left").textContent, /^1:(29|30)$/);
  game.sitters[3] = undefined;
});

test("a life that ends before the browser says whether this window is the only one leaves nothing behind", async () => {
  let answer = () => {};
  answers = new Promise((done) => (answer = done));
  await reconnect([[0, { name: ME, life: 1, isIn: false }]]);
  answers = undefined;
  out("back");
  answer();
  await settled();
  // If it took itself for the only one still, it would not ask again.
  isHeld = false;
  await press();
  assert.ok(isHeld && game.sitters[0]?.name === ME);
  out("back");
});

test("a stake that waits for the next round can be taken back", async () => {
  await reconnect([]);
  assert.ok(part("back").hidden);
  await press();
  kept = { life: 1, call: 0, wish: STILL };
  assert.ok(!part("back").hidden);
  calls.length = 0;
  part("back").onclick!();
  await settled();
  assert.deepEqual(calls, ["0/1 1 0 true"]);
  out("back");
  assert.ok(part("back").hidden && isOver());
});

test("nobody puts money into a session that takes none", async () => {
  await reconnect([]);
  heard(false);
  assert.deepEqual([part("play").disabled, part("play").textContent], [true, "The arena is closed"]);
  heard(true);
  assert.equal(part("play").disabled, false);
});

test("Space splits, but on a button it presses that, and a mouse gives the keys back to the arena", async () => {
  kept = { life: 1, call: 0, wish: STILL };
  await reconnect([[0, { name: ME, life: 1, isIn: true }]]);
  const on = (isButton: boolean) => ({ closest: () => (isButton ? {} : null) });
  const space = (isButton: boolean) => {
    let isTaken = false;
    calls.length = 0;
    hears.get("keydown")!({ key: " ", target: on(isButton), preventDefault: () => (isTaken = true) });
    return [isTaken, calls.length];
  };
  assert.deepEqual([space(true), space(false)], [[false, 0], [true, 1]]);
  const click = (isButton: boolean, detail: number) => {
    focused = undefined;
    hears.get("click")!({ target: on(isButton), detail });
    return focused === part("arena");
  };
  assert.deepEqual([click(true, 1), click(true, 0), click(false, 1)], [true, false, false]);
  out("left");
  assert.equal(click(true, 1), false, "nobody plays");
});

test("a hidden page still says that its player is there", async () => {
  kept = { life: 1, call: 0, wish: STILL };
  await reconnect([[0, { name: ME, life: 1, isIn: true }]]);
  const frame = { time: 0, players: new Map(), pieces: new Map(), lunges: new Map(), viruses: [], shots: [], dots: [] };
  await new Promise((done) => setTimeout(done, 1050));
  calls.length = 0;
  on.step!(frame);
  assert.equal(calls.length, 0, "a page that is seen does so as it draws");
  page.hidden = true;
  on.step!(frame);
  assert.equal(calls.length, 1);
});

test("the table leaves our bots out, and its names can still change when they are known", async () => {
  standing = [{ name: "robot", worth: 5 * STAKE }, { name: BOB, worth: 2 * STAKE }, { name: ME, worth: STAKE }];
  on.round!({ ...game.round, isOver: true });
  await settled();
  const rows = part("standings").children as Part[];
  assert.deepEqual(rows.map((li) => ((li.children[1] as Part).children[0] as { player?: string }).player), [BOB, ME]);
  assert.deepEqual(rows.map((li) => (li.children[0] as Part).textContent), ["1", "2"]);
  assert.equal(part("none").hidden, true);
  // As on an arena from before, and on a new one, whose links to Stellar stay too.
  for (const rows of [[{ name: "robot", worth: STAKE }], []]) {
    standing = rows;
    on.round!({ ...game.round, isOver: true });
    await settled();
    assert.deepEqual([part("standings").children.length, part("none").hidden, part("best").hidden], [0, false, false]);
  }
});

test("while nobody is in, the page says that what it shows is an example", async () => {
  await reconnect([]);
  draw();
  assert.equal(part("nobody").hidden, false);
  // At rest a session is heard less often, but one that is not heard at all may have somebody by now.
  for (const [ms, isLost] of [[2900, false], [6000, true]] as const) {
    quiet = ms;
    draw();
    assert.deepEqual([part("nobody").hidden, part("phase").textContent], [isLost, isLost ? "Example. No connection. Trying again" : "Example"]);
  }
  quiet = 0;
  game.isRead = false;
  draw();
  assert.deepEqual([part("nobody").hidden, part("phase").textContent], [true, "Example. Connecting"]);
  game.isRead = true;
  await reconnect([[3, { name: BOB, life: 1, isIn: true }]]);
  draw();
  assert.equal(part("nobody").hidden, true);
  await reconnect([]);
});

test("when everybody is out at once and no round ended, the page asks once whether the session closes", async () => {
  await reconnect([[3, { name: BOB, life: 1, isIn: true }]]);
  draw();
  asks = 0;
  game.sitters = [];
  on.seats!();
  draw();
  draw();
  assert.equal(asks, 1);
  heard(false);
  draw();
  assert.deepEqual([part("nobody").hidden, part("play").disabled], [true, true]);
  heard(true);
});

test("once a round is over its result stays for ten seconds, and only then comes the example", async (t) => {
  await reconnect([[3, { name: BOB, life: 1, isIn: true }]]);
  // In the past, so that the page's clock does not go back for the tests after this one.
  const before = game.round, end = performance.now() - 12_000;
  let now = end;
  t.mock.method(performance, "now", () => now);
  game.round = { ...before, isOver: true };
  game.sitters = [];
  on.round!(game.round);
  const says = (ms: number) => {
    now = end + ms;
    draw();
    return [part("nobody").hidden, part("phase").textContent];
  };
  assert.deepEqual(says(9000), [true, "Next round"]);
  // A session at rest is heard less often.
  quiet = 2900;
  assert.deepEqual(says(9500), [true, "Next round"]);
  quiet = 0;
  assert.deepEqual(says(11_000), [false, "Example"]);
  // Whoever comes to an arena that is empty for another reason sees the example at once.
  on.round!(game.round);
  game.round = { ...game.round, isOver: false };
  assert.deepEqual(says(11_100), [false, "Example"]);
  game.round = before;
});

test("whoever comes to an empty arena is not told to wait for the next round", async () => {
  await reconnect([[3, { name: BOB, life: 1, isIn: true }]]);
  const before = game.round;
  game.round = { ...before, ends: game.now() + 10_000, isOver: false };
  game.frames.push({ time: 0, players: new Map(), pieces: new Map(), lunges: new Map(), viruses: [], shots: [], dots: [] });
  part("why").textContent = "";
  draw();
  assert.match(part("why").textContent!, /You start in the next one/);
  await reconnect([]);
  draw();
  assert.equal(part("why").textContent, "");
  game.frames.pop();
  game.round = before;
});

test("a name card or the list of apps that is open does not stay on the arena, but the account's menu does", async (t) => {
  let hidden = 0;
  const card = { hidePopover: () => void hidden++ };
  t.mock.method(page, "querySelectorAll", (of: string) => (assert.equal(of, ".sign-card, #apps-list"), [card, card]));
  await reconnect([]);
  await press();
  assert.equal(hidden, 0);
  game.sitters[0]!.isIn = true;
  on.seats!();
  await settled();
  assert.ok(part("panel").hidden);
  assert.equal(hidden, 2);
  assert.ok(part("name").inert, "nor can it be opened there");
  out("left");
  await settled();
  assert.equal(part("name").inert, false);
  // A browser that has no popovers.
  t.mock.method(page, "querySelectorAll", () => [{}]);
  await press();
  game.sitters[0]!.isIn = true;
  on.seats!();
  await settled();
  assert.ok(part("panel").hidden);
  out("left");
  await settled();
});

test("for whoever wants no motion the example stands still", async () => {
  const at = () => JSON.stringify(drawn.pieces);
  const later = () => new Promise((done) => setTimeout(done, 120));
  await reconnect([]);
  calm.matches = false;
  draw();
  const before = at();
  await later();
  draw();
  assert.notEqual(at(), before);
  calm.matches = true;
  const still = at();
  await later();
  draw();
  assert.equal(at(), still);
  calm.matches = false;
});

test("a game that keeps no rounds on Stellar does not lead to them", () => assert.equal(part("rounds").hidden, true));

test("a new arena waits until its player is out, and has what the old one owes", async () => {
  page.hidden = false;
  let now = 1e6;
  mock.method(performance, "now", () => now);
  kept = { life: 1, call: 0, wish: STILL };
  await reconnect([[0, { name: ME, life: 1, isIn: true }]]);
  moved({ app: "2" });
  beat();
  await settled();
  assert.equal(reloads, 0);
  assert.match(part("notice").textContent, /new version is ready/);
  // What a cash-out came to meanwhile is there to be read before the page goes over.
  part("home").onclick!();
  await settled();
  arrive();
  await later();
  out("left");
  owed = 5n;
  calls.length = 0;
  beat();
  await settled();
  assert.deepEqual([reloads, calls, part("play").disabled], [0, [], true], "the payment comes a little later");
  now += 6000;
  part("notice").textContent = "";
  draw();
  assert.match(said(), /^95 XLM has arrived/);
  beat();
  await settled();
  assert.equal(reloads, 0);
  now += 15_100;
  draw();
  beat();
  await settled();
  assert.deepEqual([said(), reloads, calls], ["", 1, ["collect"]]);
});

test("a life that the page never drew has no biggest worth, not even the one before it", async () => {
  await reconnect([[3, { name: BOB, life: 1, isIn: true }]]);
  await plays();
  game.frames.push({ time: 0, players: new Map([[0, { call: 1, safe: 0 }]]), pieces: new Map([[0, { id: 0, at: { x: 0, y: 0 }, worth: 2.4 * STAKE, apart: 0, lunges: 0 }]]), lunges: new Map(), viruses: [], shots: [], dots: [] } as never);
  on.step!(game.frames.at(-1)!);
  draw();
  on.out!({ seat: 0, name: ME, why: "eaten", by: 3, worth: STAKE });
  assert.equal(part("line").textContent, "You lost your 5 XLM. Your cell was worth 12.00 at its biggest.");
  game.sitters[0] = undefined;
  await press();
  ended = { seat: 0, life: 1, name: ME, why: "eaten", by: 3, worth: STAKE, eater: BOB };
  await reconnect([[3, { name: BOB, life: 1, isIn: true }]]);
  assert.deepEqual([part("title").textContent, part("line").textContent], ["bob ate you", "You lost your 5 XLM."]);
  game.frames.length = 0;
});
