import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import "../../errors.ts";
import { Told } from "../../money.ts";
import { buttonsOf } from "../../pretend.buttons.ts";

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
  children: { ariaLabel?: string | null; classList: object }[] = [0, 1, 2, 3].map(() => ({ classList: { toggle() {} } }));
  heard: Record<string, (e: object) => Promise<void>> = {};
  addEventListener(kind: string, heard: Part["heard"][string]) { this.heard[kind] = heard; }
  click() { void this.heard.click!({ preventDefault() {} }); }
  checkVisibility = () => true;
  replaceChildren(...all: (string | Part)[]) { this.textContent = all.map((one) => (typeof one === "string" ? one : one.textContent)).join(""); }
  focus() {}
}
const parts = new Map<string, Part>();
const part = (name: string) => parts.get(name) ?? parts.set(name, new Part()).get(name)!;
const pressable = buttonsOf("coinflip").map((id) => Object.assign(part(`#${id}`), { id }));
/** A side and a stake that can be picked. */
const row = [new Part(), new Part()];
/** Whether they could not be, at each look. */
const locks: boolean[] = [];
let every: () => void;
Object.assign(globalThis, {
  document: {
    title: "Coin flip",
    activeElement: null,
    getElementById: (id: string) => part(`#${id}`),
    querySelector: part,
    querySelectorAll: (of: string) => (of.startsWith(".row") ? row : pressable),
    createElement: () => new Part(),
  },
  location: { search: "", origin: "https://flip.test", pathname: "/" },
  setInterval: (work: () => void) => { every = work; },
});

const X = 10_000_000n;
const bytes = (n: number) => new Uint8Array(32).fill(n);
const [ME, RIVAL] = [bytes(7), bytes(9)];
type Flip = { player: { address: Uint8Array; hash: Uint8Array }; rival: { address: Uint8Array; hash: Uint8Array } | null; heads: boolean; stake: bigint; at: bigint };
/** What was put on the clipboard. */
const copied: string[] = [];
Object.defineProperty(globalThis, "navigator", { value: { clipboard: { writeText: async (text: string) => { copied.push(text); } } } });
/** The session. */
let held = 0n, most = 200n * X;
let seats: { player: Uint8Array; heads: boolean; stake: bigint }[] = [];
let flying: Flip | undefined;
let refuse: string | undefined;
/** What a stake's call takes. */
let trip = Promise.resolve();
/** The call runs, but its answer gets lost. */
let isLost = false;
/** Whoever comes for a stake as soon as it is there. */
let meets = () => {};
/** The coin is down before anyone can see it. */
let isInstant = false;
let isOpen = true;
/** The past events do not have the landing. */
let hide = false;
/** Nor can they, as the session has let its block go. */
let isGone = false;
let landed: object | undefined;
const calls: string[] = [];
const words: string[] = [];
let kept: object | undefined;
/** A stake that waits at a coin that this one replaced. */
let left: { app: string; seat?: { heads: boolean; stake: bigint; app: string }; flip?: Flip; landed?: object; isOld?: true } | undefined;
/** The first test money is there. */
let isReady = false;
/** What the proof of a flip comes to. */
let proven: object | undefined;
/** And what Stellar has of it, each time that is asked. */
let stellar: ({ number: bigint; flips: bigint; hash?: string; isRight?: boolean } | Error | undefined)[] = [];
/** The last flip as the browser keeps it. A reload finds it there. */
let stored: object | undefined;
/** The coins whose secret was to be opened, and what comes of that. */
const opened: string[] = [];
let opens = () => Promise.resolve();
const orThrow = <T>(one: T | Error) => { if (one instanceof Error) throw one; return one; };
let tosses = 0n, secrets = 100;
/** Another time for each toss. */
const at = () => ++tosses;
let page: { read(): Promise<object>; show(now: object): void; take(events: object[]): void };

const hex = (hash: Uint8Array) => Buffer.from(hash).toString("hex");
mock.module("./flipper.ts", { namedExports: {
  START: 100, STAKES: [1n, 5n, 10n, 25n].map((one) => one * X), LOST_MS: 60_000, GONE_MS: 4000, began: ({ at }: Flip) => Number(at), idOf: ({ player, at }: Flip) => `${hex(player.address)}-${at}`,
  TossEvent: { decode: (e: { toss?: object }) => e.toss && { fields: { flip: e.toss } } },
  LandEvent: { decode: (e: { land?: object }) => e.land && { fields: e.land } },
  Flipper: class {
    address = ME;
    get sent() { return kept; }
    set sent(one) { kept = one; }
    look = async () => (locks.push(row[0]!.disabled), { is_open: isOpen, most, seats: [...seats], flip: flying });
    count = async () => undefined;
    balance = async () => held;
    approved = async () => isReady;
    isMine = () => true;
    get done() { return stored; }
    set done(one) { stored = one; }
    side = (flip: Flip) => flip.heads === (flip.player.address === ME);
    hashIn = (flip: Flip) => hex(flip.player.address === ME ? flip.player.hash : flip.rival!.hash);
    hasWon = ({ flip, heads, won = heads === null ? null : heads === flip.heads }: { flip: Flip; heads: boolean | null; won?: boolean | null }) => (won === null ? undefined : won === (flip.player.address === ME));
    open = async (flip: Flip, app?: string) => { opened.push(app ?? hex(flip.player.hash)); await opens(); };
    other = (flip: Flip) => (flip.rival ? "GBrival" : undefined);
    landed = async (_one: object, _app?: string, old?: () => void) => { calls.push("ask"); if (isGone) old?.(); return hide || isGone ? undefined : landed; };
    older = async () => left;
    readKey = async () => {};
    note = async (heads: boolean, stake: bigint) => ({ heads, stake, hash: hex(bytes(++secrets)), block: 1, since: Date.now() });
    giveBack = async (_: Flip, app?: string) => { calls.push(app ? `give back ${app}` : "give back"); };
    proof = async (_: object, { hash }: { hash: string }) => { calls.push(`proof ${hash}`); const now = await proven; if (!now) throw new Error("enough"); return now; };
    onStellar = async () => (calls.push("stellar"), stellar.length ? orThrow(stellar.shift()) : { number: 1n, flips: 1n, isRight: true });
    flip = async ({ heads, stake, hash }: { heads: boolean; stake: bigint; hash: string }, waits = false) => {
      calls.push(`${waits ? "wait" : "flip"} ${heads ? "heads" : "tails"} ${stake / X}`);
      await trip;
      if (refuse) throw new Error(refuse);
      held -= stake;
      if (waits) {
        seats.push({ player: ME, heads, stake });
        meets();
      }
      else flying = { player: { address: ME, hash: Buffer.from(hash, "hex") }, rival: null, heads, stake, at: at() };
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
/** How the money was asked for, and by what. */
let hadFirst = false;
const asked: string[] = [];
const signIn = { who: undefined as object | undefined, wanted: (): string | undefined => undefined, need: async () => {}, onChange: (then: () => void) => { changed = then; }, money: async () => { if (!hadFirst) [hadFirst, held, isReady] = [!!asked.push("by itself"), 100n * X, true]; }, moneyAgain: async () => { asked.push("pressed"); isReady = true; } };
let first: (id: string) => void, off: (id: string) => void;
/** The sign-in that a press opens. */
let asks: () => Promise<unknown>;
const coin: string[] = [];
/** How long the coin takes to come down. */
let falls = Promise.resolve();
mock.module("../../first.ts", { namedExports: { pressAgain: (button: Part, off: (id: string) => void) => (button.ariaDisabled === "true" ? off(button.id) : button.click()),
  signInFirst: (gate: typeof signIn, _in: object, _of: string, pressed: (id: string) => string, isOff: typeof off) => {
    [first, off, asks] = [(id) => words.push(pressed(id)), isOff, () => gate.need()];
  },
} });
mock.module("../../signin.ts", { namedExports: { startSignIn: () => signIn, pageOf: (address: string) => `https://stellar.test/${address}` } });
mock.module("../../names.ts", { namedExports: { nameTag: (textContent: string) => Object.assign(new Part(), { textContent }) } });
mock.module("../../arrival.ts", { namedExports: { countUp: (box: Part, to: bigint) => { box.textContent = String(to / X); } } });
mock.module("../../join.ts", { namedExports: { join: async () => ({ contracts: { app: "11111111111111111111111111111111", home: "CHOME" }, flyby: { status: { network: { passphrase: "Test" } }, watch: (given: typeof page) => {
  page = given;
  return { again: async () => page.show(await page.read()) };
} } }) } });
let pick: Record<string, (one: never) => void> = {};
const buttons = await import("../../buttons.ts");
mock.module("../../buttons.ts", { namedExports: { ...buttons, choices: (group: Part, _all: object, _first: object, _name: object, take: (one: never) => void) => {
  pick[group === part("#sides") ? "side" : "stake"] = take;
  return () => {};
} } });
mock.module("../../panel.ts", { namedExports: { startMoney: () => ({ open: async () => {} }) } });
mock.module("./sounds.ts", { namedExports: { startSounds: () => (sound: string) => coin.push(sound) } });
mock.module("../../why.ts", { namedExports: { ...await import("../../why.ts"), isSure: (e: Error) => e.message !== "NoAnswer" } });
mock.module("./coin.ts", { namedExports: { startCoin: () => ({
  lay() {}, toss: () => coin.push("up"), drop: () => coin.push("drop"),
  land: async (heads: boolean, how: string) => { coin.push(`${heads ? "heads" : "tails"} ${how}`); await falls; },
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
  assert.deepEqual([asked.splice(0), text("balance")], [["by itself"], "100"], "the first money comes without a press");
});

test("one who has lost all their money is told that the next flip gets them more, and only that press asks", async () => {
  [held, isReady] = [0n, false];
  changed();
  await settled();
  assert.deepEqual([asked, text("against span")], [[], "You have no test XLM. Your next flip gets you 100."]);
  await press("flip");
  assert.deepEqual([asked, calls], [["pressed"], []]);
  [held, isReady] = [100n * X, true];
  await page.read().then(page.show);
});

test("what came of a coin shows only once it lies there, and the money is right before and after", async () => {
  await press("flip");
  assert.deepEqual([calls.splice(0), text("what"), text("sum"), text("balance"), isOn("flip")], [["flip heads 5"], "On heads", "5", "95", false]);
  await fall(true);
  assert.deepEqual([text("what"), text("sum"), text("balance"), isOn("flip"), text("ride")], ["Won", "+5", "105", true, "Flip all 10 again"]);
  assert.deepEqual(coin.splice(0), ["up", "toss", "heads won", "won"]);
});

test("a stake that is left on doubles as long as it wins, and a loss ends it", async () => {
  await press("ride");
  await fall(true);
  assert.deepEqual([calls.splice(0), text("what"), text("ride")], [["flip heads 10"], "Won, 2 in a row", "Flip all 20 again"]);
  // The other side may be next, and it is still on.
  pick.side!(false as never);
  await press("ride");
  await fall(true);
  assert.deepEqual([calls.splice(0), text("what"), text("sum"), text("balance"), isOn("ride")], [["flip tails 20"], "Lost", "−20", "95", false]);
  pick.side!(true as never);
});

test("no more is left on than our bot takes", async () => {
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
  assert.deepEqual([text("balance"), text("notice")], [before, "The coin never landed. Your stake is back."]);
  refuse = "BankTooSmall";
  await press("flip");
  refuse = undefined;
  assert.deepEqual([text("balance"), isOn("flip")], [before, true]);
  assert.match(text("notice"), /more than our bot takes/);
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
  // A link brings a person to the other side, and the tab says when they came.
  assert.deepEqual([part("#share").hidden, part("#flip").hidden, document.title], [false, true, "Waiting for a person: Coin flip"]);
  await press("share");
  assert.deepEqual([copied, text("notice")], [["https://flip.test/?side=tails&stake=5"], "Link copied. Whoever opens it can flip against you."]);
  await press("leave");
  assert.deepEqual([calls.splice(0), kept, isOn("flip")], [["leave"], undefined, true]);
  await press("wait");
  const hash = Buffer.from((kept as { hash: string }).hash, "hex");
  seats = [];
  flying = { player: { address: RIVAL, hash: bytes(3) }, rival: { address: ME, hash }, heads: false, stake: 5n * X, at: at() };
  page.take([{ toss: flying }]);
  assert.match(part("#against span").textContent, /Against GBrival/);
  assert.deepEqual([document.title, part("#share").hidden, part("#flip").hidden], ["Your coin is in the air: Coin flip", true, false]);
  await fall(true);
  assert.deepEqual([document.title, text("fast")], ["You won 5 XLM: Coin flip", "Against GBrival."], "this page can't tell how long the answer took");
  assert.deepEqual([text("what"), kept], ["Won", undefined]);
});

test("of two who waited, the one whom the contract makes the player hears of it too", async () => {
  await press("wait");
  const hash = Buffer.from((kept as { hash: string }).hash, "hex");
  [seats, flying] = [[], { player: { address: ME, hash }, rival: { address: RIVAL, hash: bytes(3) }, heads: true, stake: 5n * X, at: at() }];
  page.take([{ toss: flying }]);
  assert.equal(document.title, "Your coin is in the air: Coin flip");
  await fall(false);
  assert.deepEqual([document.title, text("fast")], ["You lost 5 XLM: Coin flip", "Against GBrival."]);
  await press("flip");
  assert.equal(document.title, "Coin flip");
  await fall(true);
  calls.length = 0;
});

test("with somebody on the same side, the link takes the other one", async () => {
  seats = [{ player: RIVAL, heads: true, stake: 5n * X }];
  await page.read().then(page.show);
  assert.deepEqual([text("take"), part("#take").hidden, part("#wait").hidden, isOn("wait")], ["Take tails", false, true, false]);
  calls.length = 0;
  most = 2n * X;
  await page.read().then(page.show);
  assert.match(text("against span"), /^Our bot takes up to 2 XLM right now\. .* waits on heads too\.$/);
  assert.deepEqual([isOn("flip"), isOn("take")], [false, true]);
  most = 200n * X;
  await page.read().then(page.show);
  calls.length = 0;
  await press("take");
  assert.deepEqual(calls, []);
  await press("flip");
  assert.deepEqual(calls, ["flip tails 5"]);
});

/** Nobody waits, nothing is in the air, and the player is on heads. */
const calm = async () => {
  [seats, flying, landed, kept, left, proven, refuse, isLost, isInstant, isOpen, isReady] = [[], undefined, undefined, undefined, undefined, undefined, undefined, false, false, true, true];
  pick.side!(true as never);
  await page.read().then(page.show);
  [calls.length, coin.length] = [0, 0];
};

test("the secret of a coin that is up is opened once, whoever tossed it, and again only if that failed", async (t) => {
  await fall(true);
  await calm();
  opened.length = 0;
  let fails: (why: Error) => void = () => {};
  opens = () => new Promise((_, no) => { fails = no; });
  await press("flip");
  await page.read().then(page.show);
  page.take([{ toss: flying }]);
  assert.equal(opened.length, 1);
  fails(new Error("refused"));
  await settled();
  assert.match(text("notice"), /^The session hasn't taken your secret yet/);
  opens = () => Promise.resolve();
  await page.read().then(page.show);
  await page.read().then(page.show);
  assert.equal(opened.length, 2);
  await fall(true);
  // One that somebody else tossed.
  flying = { player: { address: RIVAL, hash: bytes(3) }, rival: { address: ME, hash: bytes(6) }, heads: false, stake: 5n * X, at: at() };
  page.take([{ toss: flying }]);
  await settled();
  assert.deepEqual(opened.slice(2), [hex(bytes(3))]);
  // The browser has lost it, and only that is said.
  opens = async () => { throw new Told("This browser doesn't have it."); };
  t.mock.method(console, "warn", () => {});
  await fall(true);
  flying = { ...flying!, player: { address: RIVAL, hash: bytes(4) }, rival: { address: ME, hash: bytes(6) }, heads: false, stake: 5n * X, at: at() };
  page.take([{ toss: flying }]);
  await settled();
  assert.equal(text("notice"), "This browser doesn't have it.");
  opens = () => Promise.resolve();
  await fall(true);
});

test("a coin that somebody didn't open tells who got the stakes, and the balance is right", async () => {
  for (const [isMine, rival, words] of [[true, true, /^The coin never landed\. The other side didn't open its secret within an hour, so you won 5 XLM/],
    [false, true, /Your browser didn't open its secret within an hour, so the other side got your 5 XLM/], [false, false, /so our bot got your 5 XLM/]] as const) {
    await calm();
    await press("flip");
    const flip = { ...flying!, rival: rival ? { address: RIVAL, hash: bytes(3) } : null };
    flying = undefined;
    if (isMine) held += 10n * X;
    page.take([{ land: { flip, heads: null, won: isMine } }]);
    await settled();
    assert.match(text("notice"), words);
    assert.deepEqual([text("balance"), part("#game").dataset.state], [String(held / X), ""]);
  }
});

/** An earlier flip on heads whose answer got lost and that the page has not heard of, and then one on tails for 10 whose call is
 * out. `refused` ends that one. */
async function twoAtOnce() {
  await calm();
  refuse = "NoAnswer";
  await press("flip");
  const flip: Flip = { player: { address: ME, hash: Buffer.from((kept as { hash: string }).hash, "hex") }, rival: null, heads: true, stake: 5n * X, at: at() };
  held -= 5n * X;
  await page.read().then(page.show);
  pick.side!(false as never);
  pick.stake!(10n * X as never);
  let end = () => {};
  trip = new Promise((done) => { end = done; });
  await press("flip");
  assert.deepEqual([calls.filter((call) => call.startsWith("flip")), text("what"), text("sum")], [["flip heads 5", "flip tails 10"], "On tails", "10"]);
  const refused = async (why: string) => {
    refuse = why;
    end();
    trip = Promise.resolve();
    await settled();
    refuse = undefined;
  };
  return { flip, refused };
}

test("an earlier flip that goes up while a new one is on its way is not taken for it, and the new one is refused aloud", async () => {
  const { flip, refused } = await twoAtOnce();
  flying = flip;
  page.take([{ toss: flip }]);
  await settled();
  assert.deepEqual([text("what"), text("sum")], ["On tails", "10"]);
  await refused("InTheAir");
  assert.deepEqual([text("notice"), text("what"), text("sum")], ["Your last coin hasn't landed yet.", "On heads", "5"]);
  await fall(true);
  assert.deepEqual([text("what"), text("sum"), text("balance"), kept], ["Won", "+5", String(held / X), undefined]);
  pick.stake!(5n * X as never);
});

test("an earlier flip that lands while a new one is on its way is told once that is refused, and the balance is right", async () => {
  const { flip, refused } = await twoAtOnce();
  held += 10n * X;
  landed = { flip, heads: true };
  page.take([{ land: landed }]);
  await settled();
  await refused("BankTooSmall");
  assert.deepEqual([text("what"), text("sum"), text("balance"), kept], ["Won", "+5", String(held / X), undefined]);
  every();
  await page.read().then(page.show);
  await settled();
  assert.deepEqual([text("what"), text("balance"), kept], ["Won", String(held / X), undefined]);
  landed = undefined;
  pick.stake!(5n * X as never);
});

test("a stake whose call is out is not given up for an old one that is not found", async (t) => {
  await calm();
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  kept = { heads: true, stake: 5n * X, hash: "old", since: now - 3_600_000 };
  await page.read().then(page.show);
  const late = await page.read();
  let end = () => {};
  trip = new Promise((done) => { end = done; });
  await press("flip");
  now += 5000;
  // A read that began before the press, and one after it.
  page.show(late);
  await page.read().then(page.show);
  assert.deepEqual([text("what"), coin.includes("drop")], ["On heads", false]);
  end();
  trip = Promise.resolve();
  await settled();
  await fall(true);
  assert.equal(text("what"), "Won");
});

test("an open proof says so once another flip has landed, and looks no further", async (t) => {
  await calm();
  await press("flip");
  await fall(true);
  proven = { value: "0".repeat(64), part: "01", secrets: ["02"], key: "key", asked: 1n, answered: 2n, opened: 3n, is: "same" };
  const open = async () => {
    void part("#proof").heard.beforetoggle!({ newState: "open" });
    await settled();
  };
  t.mock.timers.enable({ apis: ["setTimeout"] });
  stellar = [undefined, undefined, undefined, undefined];
  await open();
  assert.match(text("verdict"), /checks out/);
  await press("wait");
  const hash = Buffer.from((kept as { hash: string }).hash, "hex");
  seats = [];
  flying = { player: { address: RIVAL, hash: bytes(3) }, rival: { address: ME, hash }, heads: false, stake: 5n * X, at: at() };
  page.take([{ toss: flying }]);
  await fall(false);
  assert.deepEqual([text("what"), text("verdict"), part("#proof").dataset.state], ["Lost", "You have flipped again. Open the proof of the new flip.", ""]);
  calls.length = 0;
  t.mock.timers.tick(3000);
  await settled();
  assert.equal(calls.includes("stellar"), false);
  await open();
  await press("flip");
  await fall(null);
  assert.deepEqual([text("verdict"), part("#proof").dataset.state, stored], ["Your last coin never landed, so there's nothing to check.", "", undefined]);
  stellar = [];
});

test("the time of an answer is told only of a flip that this page sent", async () => {
  await calm();
  await press("flip");
  // Its landing is missed, and one from another device comes.
  flying = { player: { address: ME, hash: bytes(5) }, rival: null, heads: true, stake: 5n * X, at: at() };
  await fall(true);
  assert.deepEqual([text("what"), text("fast")], ["Won", ""]);
});

test("only a stake that somebody can join is offered as a link, and the tab tells of whoever came also if another device sent it", async () => {
  await calm();
  seats = [{ player: ME, heads: true, stake: 5n * X }];
  await page.read().then(page.show);
  assert.deepEqual([part("#share").hidden, document.title], [false, "Waiting for a person: Coin flip"]);
  isOpen = false;
  await page.read().then(page.show);
  assert.deepEqual([part("#share").hidden, document.title], [true, "Coin flip"]);
  [isOpen, seats] = [true, []];
  left = { app: "older", seat: { heads: true, stake: 10n * X, app: "older" } };
  await page.read().then(page.show);
  assert.deepEqual([part("#share").hidden, document.title], [true, "Coin flip"]);
  [left, seats] = [undefined, [{ player: ME, heads: true, stake: 5n * X }]];
  await page.read().then(page.show);
  [seats, flying] = [[], { player: { address: RIVAL, hash: bytes(3) }, rival: { address: ME, hash: bytes(6) }, heads: false, stake: 5n * X, at: at() }];
  page.take([{ toss: flying }]);
  assert.equal(document.title, "Your coin is in the air: Coin flip");
  await fall(true);
  assert.equal(document.title, "You won 5 XLM: Coin flip");
});

test("the tab says that the coin is up also if only a read tells of it, and if another stake of the player's still waits", async () => {
  await calm();
  const mine = (stake: bigint) => ({ player: ME, heads: true, stake });
  seats = [mine(5n * X), mine(10n * X)];
  await page.read().then(page.show);
  assert.equal(document.title, "Waiting for a person: Coin flip");
  [seats, flying] = [[mine(10n * X)], { player: { address: RIVAL, hash: bytes(3) }, rival: { address: ME, hash: bytes(6) }, heads: false, stake: 5n * X, at: at() }];
  for (let i = 0; i < 2; i++) {
    await page.read().then(page.show);
    assert.equal(document.title, "Your coin is in the air: Coin flip");
  }
  await fall(true);
  assert.equal(document.title, "Waiting for a person: Coin flip");
});

test("whoever is signed in and picked a person is not put against the bot while their money comes", async () => {
  await calm();
  isReady = false;
  seats = [{ player: RIVAL, heads: false, stake: 5n * X }];
  await page.read().then(page.show);
  assert.match(text("against span"), /^Against .*, who waits on tails$/);
  const { moneyAgain } = signIn;
  let bring = () => {};
  signIn.moneyAgain = () => new Promise((done) => { bring = () => done(); });
  await press("flip");
  [seats, isReady] = [[], true];
  bring();
  await settled();
  signIn.moneyAgain = moneyAgain;
  assert.deepEqual([calls, text("notice")], [[], "That person isn't waiting any more, so nothing was sent. Choose again."]);
  await press("flip");
  assert.deepEqual(calls, ["flip heads 5"]);
  await fall(true);
});

test("whoever pressed for the bot is asked again if a person sat down meanwhile", async () => {
  await calm();
  first("flip");
  seats = [{ player: RIVAL, heads: false, stake: 5n * X }];
  await page.read().then(page.show);
  await press("flip");
  const said = "Somebody sat down on the other side meanwhile, so nothing was sent. Flip again to play against them.";
  assert.deepEqual([calls, text("notice")], [[], said]);
  // The same if the page starts over for whoever signs in.
  signIn.wanted = () => JSON.stringify({ id: "flip", heads: true, stake: String(5n * X) });
  const wanted = "./main.ts?wanted-bot";
  await import(wanted);
  await settled();
  signIn.wanted = () => undefined;
  assert.deepEqual([calls, text("notice")], [[], said]);
  await press("flip");
  assert.deepEqual(calls, ["flip heads 5"]);
  await fall(true);
});

test("what is said of a link goes with the stake", async () => {
  await calm();
  const mine = { player: ME, heads: true, stake: 5n * X };
  seats = [mine];
  await page.read().then(page.show);
  await press("share");
  await page.read().then(page.show);
  assert.match(text("notice"), /^Link copied/);
  seats = [];
  await page.read().then(page.show);
  assert.equal(text("notice"), "");
  seats = [mine];
  await page.read().then(page.show);
  await press("share");
  [seats, flying] = [[], { player: { address: RIVAL, hash: bytes(3) }, rival: { address: ME, hash: bytes(6) }, heads: false, stake: 5n * X, at: at() }];
  page.take([{ toss: flying }]);
  assert.equal(text("notice"), "");
  await fall(true);
});

test("a person picked in a press that came to nothing doesn't stand in the way of a later flip", async () => {
  const { need } = signIn;
  for (const end of [async () => {
    signIn.need = async () => { throw new Error("closed"); };
    await assert.rejects(asks(), /closed/);
    signIn.need = need;
  }, async () => off("flip")]) {
    await calm();
    seats = [{ player: RIVAL, heads: false, stake: 5n * X }];
    await page.read().then(page.show);
    first("flip");
    await end();
    seats = [];
    await page.read().then(page.show);
    await press("flip");
    assert.deepEqual(calls, ["flip heads 5"]);
    await fall(true);
  }
});

test("the last flip can be checked until the next one lands, and says how soon it was answered", async (t) => {
  await calm();
  let now = performance.now() + 60_000;
  t.mock.method(performance, "now", () => now);
  const flip = async () => {
    await press("flip");
    now += 100;
    await fall(true);
  };
  await flip();
  assert.equal(text("fast"), "Answered in 0.10 s.");
  now += 700;
  await flip();
  assert.equal(text("fast"), "Answered in 0.10 s. 2 flips within 5 seconds.");
  pick.stake!((10n * X) as never);
  assert.deepEqual([text("what"), text("sum"), text("ride"), isOn("ride")], ["On this flip", "10", "Flip it all again", false]);
  proven = { value: "0".repeat(64), part: "01", secrets: ["02"], key: "key", asked: 1n, answered: 2n, opened: 3n, is: "same" };
  [stellar, calls.length] = [[{ number: 7n, flips: 9n, hash: "ab12", isRight: true }], 0];
  await part("#proof").heard.beforetoggle!({ newState: "open" });
  assert.match(calls[0]!, /^proof/);
  await settled();
  assert.match(text("stellar"), /This was flip 7\. Stellar keeps one hash of all 9 so far, and your browser has just come to the same one with this flip in it: ab12 See its contract$/);
  assert.match(text("operator"), /also runs the bot you flip against/);
  now += 6000;
  await flip();
  assert.equal(text("fast"), "Answered in 0.10 s.");
  pick.stake!((5n * X) as never);
});

test("a page that is loaded again can still check the last flip", async () => {
  await calm();
  await press("flip");
  const { hash } = kept as { hash: string };
  await fall(true);
  const again = "./main.ts?again", check = part("#proof").heard.beforetoggle;
  await import(again);
  await settled();
  proven = { value: "0".repeat(64), part: "01", secrets: ["02"], key: "key", asked: 1n, answered: 2n, opened: 3n, is: "same" };
  calls.length = 0;
  await part("#proof").heard.beforetoggle!({ newState: "open" });
  assert.notEqual(part("#proof").heard.beforetoggle, check);
  assert.equal(calls[0], `proof ${hash}`);
  await part("#proof").heard.beforetoggle!({ newState: "closed" });
});

test("a right number is called the only one there could be only if its request was known before", async () => {
  const right = { value: "0".repeat(64), part: "01", secrets: ["02"], key: "key", asked: 1n, answered: 2n, opened: 3n };
  const all = [["same", /it could give no other/, "right"], ["unread", /can't rule out another/, "part"], ["wrong", /does not check out/, "wrong"]] as const;
  for (const [is, words, state] of all) {
    proven = { ...right, is };
    void part("#proof").heard.beforetoggle!({ newState: "open" });
    await settled();
    assert.match(text("verdict"), words);
    assert.equal(part("#proof").dataset.state, state);
    void part("#proof").heard.beforetoggle!({ newState: "closed" });
  }
});

test("a proof looks until Stellar has the flip, and stops once it is closed", async (t) => {
  await calm();
  await press("flip");
  await fall(true);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  proven = { value: "0".repeat(64), part: "01", secrets: ["02"], key: "key", asked: 1n, answered: 2n, opened: 3n, is: "same" };
  const toggle = (newState: string) => void part("#proof").heard.beforetoggle!({ newState });
  const asks = async (ms: number) => {
    t.mock.timers.tick(ms);
    await settled();
    return calls.splice(0).filter((call) => call === "stellar").length;
  };
  stellar = [undefined, { number: 7n, flips: 9n, isRight: false }];
  toggle("open");
  assert.equal(await asks(0), 1);
  assert.match(text("stellar"), /isn't there yet/);
  assert.equal(await asks(3000), 1);
  assert.match(text("stellar"), /does not fit that/);
  toggle("closed");
  stellar = [undefined];
  toggle("open");
  assert.equal(await asks(0), 1);
  toggle("closed");
  assert.equal(await asks(3000), 0);
});

test("a proof that is closed and opened again asks once at a time, and goes on after a failure", async (t) => {
  await calm();
  await press("flip");
  await fall(true);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  proven = { value: "0".repeat(64), part: "01", secrets: ["02"], key: "key", asked: 1n, answered: 2n, opened: 3n, is: "same" };
  const toggle = (newState: string) => void part("#proof").heard.beforetoggle!({ newState });
  const asks = async (ms: number) => {
    t.mock.timers.tick(ms);
    await settled();
    return calls.splice(0).filter((call) => call === "stellar").length;
  };
  stellar = Array(9).fill(undefined);
  for (let i = 0; i < 4; i++) {
    toggle("open");
    await settled();
    toggle("closed");
  }
  toggle("open");
  await asks(0);
  assert.equal(await asks(3000), 1);
  stellar = [{ number: 7n, flips: 9n }, new Error("Stellar timed out"), { number: 7n, flips: 9n, isRight: true }];
  assert.equal(await asks(3000), 1);
  assert.match(text("stellar"), /^Not all flips are here yet/);
  assert.equal(await asks(3000), 1);
  assert.match(text("stellar"), /doesn't answer right now, and this page looks again/);
  assert.equal(await asks(3000), 1);
  assert.match(text("stellar"), /This was flip 7/);
  assert.equal(await asks(3000), 0);
  toggle("closed");
});

test("an answer to a proof that was closed does not touch the one that is open now", async () => {
  await calm();
  await press("flip");
  await fall(true);
  const toggle = (newState: string) => void part("#proof").heard.beforetoggle!({ newState });
  const right = { value: "0".repeat(64), part: "01", secrets: ["02"], key: "key", asked: 1n, answered: 2n, opened: 3n, is: "same" };
  for (const late of [right, undefined]) {
    let answer = (_: object | undefined) => {};
    proven = new Promise((done) => (answer = done));
    toggle("open");
    toggle("closed");
    await press("flip");
    await fall(true);
    [proven, stellar] = [right, []];
    toggle("open");
    await settled();
    assert.match(text("verdict"), /checks out/);
    answer(late);
    await settled();
    assert.match(text("verdict"), /checks out/);
    assert.equal(part("#proof").dataset.state, "right");
    toggle("closed");
  }
});

test("against the bot the proof tells what its operator could still do", async () => {
  for (const [rival, words, whose] of [[null, /could refuse to take the secret/, "Your browser's secret"], [{ address: RIVAL, hash: bytes(1) }, /^$/, "Both browsers' secrets"]] as const) {
    await calm();
    proven = { value: "0".repeat(64), part: "01", secrets: ["02", "03"], key: "key", asked: 1n, answered: 2n, opened: 3n, is: "same" };
    await press("flip");
    flying!.rival = rival;
    await fall(true);
    void part("#proof").heard.beforetoggle!({ newState: "open" });
    await settled();
    assert.match(text("operator"), words);
    assert.deepEqual([text("whose"), text("secrets")], [whose, "02 03"]);
    void part("#proof").heard.beforetoggle!({ newState: "closed" });
  }
});

test("a read that ends after a later flip has landed does not bring the older one back", async () => {
  await calm();
  await press("flip");
  const first = flying!;
  await fall(true);
  // As a slow read gives it: the coin in the air, or how it landed.
  const now = await page.read() as object;
  await press("flip");
  await fall(false);
  const shows = () => [text("what"), text("sum"), text("ride"), isOn("ride"), text("last"), kept];
  const before = shows();
  assert.deepEqual(before.slice(0, 2), ["Lost", "−5"]);
  coin.length = 0;
  for (const late of [{ done: { flip: first, heads: true } }, { found: { is_open: true, most, seats: [], flip: first } }]) {
    page.show({ ...now, ...late });
    await settled();
    assert.deepEqual([shows(), coin], [before, []]);
  }
  page.take([{ land: { flip: first, heads: true } }]);
  await settled();
  assert.deepEqual([shows(), coin], [before, []]);
});

test("an older flip that is found late is in the balance, and leaves the coin in the air alone", async () => {
  await calm();
  // It lands at once without an answer, and the slow read that finds it ends only after the next one went up.
  [isLost, isInstant, hide] = [true, true, true];
  await press("flip");
  [isLost, isInstant, hide] = [false, false, false];
  const { flip: first } = landed as { flip: Flip };
  const late = await page.read();
  landed = undefined;
  await press("flip");
  coin.length = 0;
  // Before the session told of the new one, and after.
  for (const toss of [undefined, flying]) {
    if (toss) page.take([{ toss }]);
    page.show(late);
    await settled();
    assert.deepEqual([coin, text("what"), text("balance")], [[], "On heads", String(held / X)]);
  }
  await fall(false);
  const after = await page.read();
  page.show({ ...after, done: { flip: first, heads: true } });
  await settled();
  assert.deepEqual([text("what"), text("balance")], ["Lost", String(held / X)]);
});

test("an older coin that never landed is told also after a newer one", async () => {
  await calm();
  await press("flip");
  const first = flying!;
  await fall(true);
  await press("flip");
  await fall(true);
  page.take([{ land: { flip: { ...first, at: first.at - 1n }, heads: null } }]);
  await settled();
  assert.deepEqual([text("what"), text("notice")], ["Won", "An earlier coin never landed. Your stake is back."]);
});

test("a page that is loaded again while the coin comes down still knows of the flip", async () => {
  await calm();
  let isDown = () => {};
  falls = new Promise((done) => (isDown = done));
  await press("flip");
  const { hash } = kept as { hash: string };
  await fall(true);
  assert.equal((kept as { hash: string }).hash, hash);
  isDown();
  falls = Promise.resolve();
  await settled();
  assert.deepEqual([text("what"), kept], ["Won", undefined]);
});

test("somebody who waits with another stake is named, and one press takes the other side", async () => {
  await calm();
  seats = [{ player: RIVAL, heads: true, stake: 10n * X }];
  await page.read().then(page.show);
  assert.match(text("against span"), /waits on heads with 10 XLM\.$/);
  assert.deepEqual([part("#join").hidden, isOn("join"), part("#wait").hidden, isOn("wait"), part("#stakes").children[2]!.ariaLabel, part("#stakes").children[1]!.ariaLabel], [false, true, false, true, "10, somebody waits", null]);
  most = 2n * X;
  await page.read().then(page.show);
  assert.match(text("against span"), /^Our bot takes up to 2 XLM right now\. .* waits on heads with 10 XLM\.$/);
  assert.deepEqual([isOn("flip"), isOn("join"), isOn("wait")], [false, true, true]);
  most = 200n * X;
  await page.read().then(page.show);
  await press("join");
  assert.deepEqual([calls.filter((call) => call !== "ask"), text("flip")], [[], "Flip 10 XLM"], "it only picks");
  assert.match(text("against span"), /^Against .*, who waits on heads$/);
  seats = [];
  calls.length = 0;
  await press("flip");
  assert.deepEqual(calls, ["flip tails 10"]);
  flying!.rival = { address: RIVAL, hash: bytes(1) };
  await fall(false);
  assert.match(text("fast"), /^Against GBrival\. Answered in/);
  pick.stake!((5n * X) as never);
});

test("a stake that is more than they have says so, and is not offered", async () => {
  await calm();
  held = 20n * X;
  pick.stake!((25n * X) as never);
  await page.read().then(page.show);
  assert.deepEqual([isOn("flip"), isOn("wait"), text("against span")], [false, false, "You have 20 XLM. Pick a smaller stake."]);
  seats = [{ player: RIVAL, heads: true, stake: 10n * X }];
  await page.read().then(page.show);
  assert.match(text("against span"), /^You have 20 XLM\. .* waits on heads with 10 XLM\.$/);
  assert.deepEqual([isOn("flip"), isOn("join"), part("#wait").hidden], [false, true, true]);
  seats = [];
  // Whoever has not been given any yet can press, and gets it.
  isReady = false;
  await page.read().then(page.show);
  assert.equal(isOn("flip"), true);
  [held, isReady] = [100n * X, true];
  pick.stake!((5n * X) as never);
  await page.read().then(page.show);
});

test("whoever waits can leave also once the coin has gone home", async () => {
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
  kept = { heads: true, stake: 5n * X, hash: "first", since: Date.now() };
  seats = [{ player: ME, heads: true, stake: 5n * X }];
  refuse = "SeatTaken";
  await press("wait");
  assert.deepEqual([text("notice"), isOn("leave"), (kept as { hash: string }).hash], ["", true, "first"]);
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
  const { hash } = kept as { hash: string };
  await fall(true);
  await part("#proof").heard.beforetoggle!({ newState: "open" });
  assert.deepEqual([text("what"), calls.at(-1)], ["Won", `proof ${hash}`]);
});

test("the landing of another coin leaves alone what is known of the last stake", async () => {
  await calm();
  kept = { heads: true, stake: 5n * X, hash: "mine", since: Date.now() };
  page.take([{ land: { flip: { player: { address: ME, hash: bytes(5) }, rival: null, heads: true, stake: X, at: at() }, heads: true } }]);
  await settled();
  assert.equal((kept as { hash: string }).hash, "mine");
});

test("of a flip that is older than the session keeps the page says that, and links to what Stellar has for good", async (t) => {
  await calm();
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  [kept, isGone] = [{ heads: true, stake: 5n * X, hash: "old", since: now - 90_000_000 }, true];
  await page.read().then(page.show);
  now += 5000;
  await page.read().then(page.show);
  isGone = false;
  assert.equal(text("notice"), "Your last flip is older than this session keeps, so we can't tell how it ended. Your balance is right either way.");
  await press("flip");
  await fall(true);
  proven = Promise.reject(new Told("This one is older than this session keeps, so it can't be checked any more."));
  await part("#proof").heard.beforetoggle!({ newState: "open" });
  assert.equal(text("verdict"), "This one is older than this session keeps, so it can't be checked any more. Stellar keeps one hash of all flips. See its contract");
  await part("#proof").heard.beforetoggle!({ newState: "closed" });
  proven = undefined;
});

test("a page that cannot find how a flip ended says so, once", async (t) => {
  await calm();
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  kept = { heads: true, stake: 5n * X, hash: "old", since: now - 3_600_000 };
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
  const hash = Buffer.from((kept as { hash: string }).hash, "hex");
  seats = [];
  flying = { player: { address: RIVAL, hash: bytes(4) }, rival: { address: ME, hash }, heads: false, stake: 5n * X, at: at() };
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
  left = { app: "older", seat: { heads: true, stake: 10n * X, app: "older" } };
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
    const hash = Buffer.from((kept as { hash: string }).hash, "hex");
    seats = [];
    flying = { player: { address: RIVAL, hash: bytes(3) }, rival: { address: ME, hash }, heads: false, stake: 5n * X, at: at() };
    page.take([{ toss: flying }]);
    await fall(heads);
    assert.deepEqual([text("what"), kept], [heads ? "Won" : "Lost", undefined]);
  }
});

test("the tab that sent a flip can check it, also if another tab has seen its end first", async () => {
  await calm();
  await press("flip");
  const { hash } = kept as { hash: string };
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
  proven = { value: "0".repeat(64), part: "01", secrets: ["02"], key: "key", asked: 1n, answered: 2n, opened: 3n, is: "same" };
  await check({ newState: "open" });
  assert.deepEqual([calls.findLast((call) => call.startsWith("proof")), text("blocks").includes("s after your stake was sent")], [`proof ${hash}`, true]);
  // The other tab was not there when the coin went up, so it has no time to tell.
  await part("#proof").heard.beforetoggle!({ newState: "open" });
  assert.equal(text("blocks"), "Asked in block 1, the operator's part in 2, the secret in 3");
});

for (const [id, sent] of [["flip", "flip heads 5"], ["wait", "wait heads 5"]] as const) {
  test(`${id}: the side and the stake are those of the press, however long the money takes`, async () => {
    await calm();
    isReady = false;
    await page.read().then(page.show);
    assert.deepEqual(row.map((one) => one.disabled), [false, false]);
    let bring!: () => void;
    const { moneyAgain } = signIn;
    signIn.moneyAgain = () => new Promise((done) => { bring = done; });
    await press(id);
    assert.deepEqual([calls, row.map((one) => one.disabled)], [[], [true, true]]);
    // As when a coin from another tab turns the page to its side.
    pick.side!(false as never);
    pick.stake!(25n * X as never);
    isReady = true;
    bring();
    await settled();
    assert.deepEqual(calls, [sent]);
    signIn.moneyAgain = moneyAgain;
    pick.stake!(5n * X as never);
    if (id === "flip") await fall(true);
    else await press("leave");
    assert.deepEqual(row.map((one) => one.disabled), [false, false]);
  });
}

test("a press from before the sign-in sends nothing once it would mean something else", async () => {
  await calm();
  const [who, other] = [{ id: "wait", heads: true, stake: String(5n * X) }, { player: RIVAL, heads: true, stake: 5n * X }];
  signIn.wanted = () => JSON.stringify(who);
  seats = [other];
  const later = "./main.ts?wanted";
  locks.length = 0;
  await import(later);
  await settled();
  signIn.wanted = () => undefined;
  assert.equal(locks[0], true);
  assert.deepEqual([calls, text("notice")], [[], "That changed while you logged in, so nothing was sent. Choose again."]);
  assert.deepEqual([isOn("take"), isOn("wait"), row.map((one) => one.disabled)], [true, false, [false, false]]);
  part("#notice").textContent = "";
  off("wait");
  assert.match(text("notice"), /nothing was sent/);
});

test("a coin in the air at an older version is given back there, and its end is told", async () => {
  await calm();
  const flip = { player: { address: ME, hash: bytes(5) }, rival: null, heads: true, stake: 10n * X, at: BigInt(Date.now() - 1000) };
  left = { app: "older", flip };
  await page.read().then(page.show);
  assert.match(text("notice"), /Your 10 XLM are still in the air in an older version/);
  assert.equal(isOn("flip"), true);
  every();
  await settled();
  assert.deepEqual(calls, []);
  left = { app: "older", flip: { ...flip, at: flip.at - 62_000n } };
  await page.read().then(page.show);
  every();
  await settled();
  assert.deepEqual(calls, ["give back older"]);
  const ends = [[true, /^Heads in an older version of this game. You won 10 XLM/], [false, /You lost 10 XLM/], [null, /never landed in an older version of this game\. Your stake is back/]] as const;
  for (const [heads, words] of ends) {
    left = { app: "older", landed: { flip, heads } };
    const read = page.read();
    left = undefined;
    await read.then(page.show);
    assert.match(text("notice"), words);
  }
  left = { app: "older", isOld: true };
  const read = page.read();
  left = undefined;
  await read.then(page.show);
  assert.match(text("notice"), /^Your last flip in an older version of this game was longer ago than this session keeps/);
});

test("a flip that is refused because another tab has a coin in the air shows that one, and the right balance", async () => {
  await calm();
  const before = held;
  // The other tab was first, and this page has not heard of it.
  held -= 25n * X;
  flying = { player: { address: ME, hash: bytes(6) }, rival: null, heads: false, stake: 25n * X, at: at() };
  refuse = "InTheAir";
  let answer!: () => void;
  trip = new Promise((done) => { answer = done; });
  await press("flip");
  assert.equal(text("what"), "On heads");
  await page.read().then(page.show);
  answer();
  await settled();
  assert.deepEqual([text("what"), text("sum"), text("balance"), kept], ["On tails", "25", String((before - 25n * X) / X), undefined]);
  assert.match(text("notice"), /Your last coin hasn't landed yet/);
  await fall(true);
  assert.equal(text("balance"), String(held / X));
});

test("a coin that goes up in another tab shows with its stake off the balance", async () => {
  await calm();
  held -= 25n * X;
  flying = { player: { address: ME, hash: bytes(6) }, rival: null, heads: true, stake: 25n * X, at: at() };
  page.take([{ toss: flying }]);
  await settled();
  assert.deepEqual([text("what"), text("balance")], ["On heads", String(held / X)]);
  await fall(true);
});

test("whoever is met at once has their stake off the balance while the coin is in the air", async () => {
  await calm();
  const before = held;
  meets = () => {
    seats = [];
    flying = { player: { address: RIVAL, hash: bytes(3) }, rival: { address: ME, hash: Buffer.from((kept as { hash: string }).hash, "hex") }, heads: false, stake: 5n * X, at: at() };
    page.take([{ toss: flying }]);
  };
  await press("wait");
  meets = () => {};
  assert.deepEqual([text("what"), text("balance")], ["On heads", String((before - 5n * X) / X)]);
  await fall(false);
  assert.equal(text("balance"), String(held / X));
  // What was read before the press knows nothing of its stake.
  await calm();
  let answer!: () => void;
  trip = new Promise((done) => { answer = done; });
  const [early, had] = [page.read(), held];
  await press("wait");
  await early.then(page.show);
  assert.equal(text("balance"), String(had / X - 5n));
  answer();
  await settled();
  await press("leave");
  // A refusal costs nothing.
  await calm();
  refuse = "NotHere";
  await press("wait");
  assert.equal(text("balance"), String(held / X));
});

test("a shared link picks its side and stake, and who chose a person is not put against the bot without a word", async () => {
  await calm();
  Object.assign(location, { search: "?side=tails&stake=10" });
  seats = [{ player: RIVAL, heads: true, stake: 10n * X }];
  const link = "./main.ts?link";
  await import(link);
  await page.read().then(page.show);
  assert.deepEqual([text("flip"), isOn("flip")], ["Flip 10 XLM", true]);
  assert.match(text("against span"), /^Against .*, who waits on heads$/);
  words.length = calls.length = 0;
  first("flip");
  seats = [];
  await page.read().then(page.show);
  await press("flip");
  assert.deepEqual([calls, text("notice")], [[], "That person isn't waiting any more, so nothing was sent. Choose again."]);
  await press("flip");
  assert.deepEqual(calls, ["flip tails 10"]);
  await fall(true);
  // The same if the page starts over for whoever signs in.
  signIn.wanted = () => words[0];
  calls.length = 0;
  const wanted = "./main.ts?wanted-person";
  await import(wanted);
  await settled();
  signIn.wanted = () => undefined;
  assert.deepEqual([calls, text("notice")], [[], "That person isn't waiting any more, so nothing was sent. Choose again."]);
  // While they still wait, it is sent.
  seats = [{ player: RIVAL, heads: true, stake: 10n * X }];
  await page.read().then(page.show);
  first("flip");
  await press("flip");
  assert.deepEqual(calls, ["flip tails 10"]);
  await fall(true);
  Object.assign(location, { search: "" });
});
