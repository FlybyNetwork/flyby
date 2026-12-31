import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { NoAnswer, NotTaken, TOKEN, toEngine } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { contract as contractApi, Keypair, rpc, scValToNative, StrKey, xdr } from "@stellar/stellar-sdk";
import "../../errors.ts";
import { Late } from "../../account.ts";
import { stream as events } from "./stream.ts";
import { Told } from "../../money.ts";
import { buttonsOf } from "../../pretend.buttons.ts";
import { REAL } from "../../pretend.passkey.ts";
import { refuse } from "../../who.ts";

/** As much of an element as the page asks of one. */
class Part {
  textContent = "";
  href = "";
  innerHTML = "";
  value = "";
  hidden = false;
  disabled = false;
  inert = false;
  ariaDisabled = "false";
  children: Part[] = [];
  style = { vars: {} as Record<string, string>, setProperty(name: string, value: string) { this.vars[name] = value; } };
  classes = new Set<string>();
  classList = { toggle: (name: string, on: boolean) => void this.classes[on ? "add" : "delete"](name) };
  pressed: ((e: object) => unknown)[] = [];
  left: ((e: object) => unknown)[] = [];
  addEventListener(kind: string, heard: (e: object) => unknown) {
    if (kind === "click") this.pressed.push(heard);
    if (kind === "change") this.left.push(heard);
  }
  press() { for (const heard of this.pressed) void heard({ isTrusted: true, preventDefault() {} }); }
  checkVisibility = () => true;
  replaceChildren() {}
  append() {}
  remove() {}
  focus() {}
}
const parts = new Map<string, Part>();
const part = (id: string) => parts.get(id) ?? parts.set(id, new Part()).get(id)!;
const frames: (() => void)[] = [];
const frame = () => { for (const draw of frames.splice(0)) draw(); };
const BUTTONS = buttonsOf("stream");
const stored = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: { getItem: (place: string) => stored.get(place) ?? null, setItem: (place: string, text: string) => void stored.set(place, text) },
  document: {
    activeElement: null, getElementById: part, createElement: () => new Part(),
    querySelectorAll: (of: string) => of === ".plan" ? [part(of)] : (of.startsWith("button[id]") ? BUTTONS.map((id) => Object.assign(part(id), { id })) : []),
  },
  location: { hostname: "localhost", search: "", origin: "https://stream.test", pathname: "/" },
  requestAnimationFrame: (draw: () => void) => void frames.push(draw), matchMedia: () => ({ matches: false }),
});
/** What the page does four times a second. */
let beats = () => {};
globalThis.setInterval = ((beat: () => void, ms: number) => { if (ms === 250) beats = beat; }) as never;
/** Whether a price has told the page's clock the time. */
let isTold = false;

/** The clocks stand still, so a slow machine earns no more. */
const [today, timer] = [Date.now(), performance.now()];
Object.assign(Date, { now: () => today });
performance.now = () => timer;
const at = (seconds: number) => BigInt(Math.round((Date.now() / 1000 + seconds) * 1000)) * 1_000_000n;
const [payer, worker] = [Keypair.random().publicKey(), Keypair.random().publicKey()];
/** The key of the browser that put the money in, and that of this one. */
const [from, elsewhere] = [new Uint8Array(32).fill(1), new Uint8Array(32).fill(2)];
/** As it stands on the session: ten seconds of 1 XLM each were earned. */
let stream = { payer: toEngine(payer), to: toEngine(worker), from, paused: null as bigint | null, per_second: TOKEN, since: at(-10), ends: at(100), time: 0n, left: 110n * TOKEN, owed: 0n, paid: 0n, over: false };
/** Those that are not as that one. */
const streams = new Map<bigint, typeof stream>();
const running = () => ({ ...stream, ends: at(100), left: 100n * TOKEN, over: false });
let collects = 0;
const did: string[] = [];
/** Whether the form was locked, each time that a stream was made ready or signed. */
const locks: boolean[] = [];
let [place, put] = [{ id: 1n, session: 2n } as { id: bigint; session: bigint } | undefined, 0n];
/** The stream that this account opened in another browser. */
let there: typeof place;
/** That one is signed, and the session has yet to hear of it. */
let isComing = false;
/** The session is nearly full, and gives no tokens. */
let isFull = false;
/** Stellar does not answer. */
let isSilent = false;
let openFails = new Error("not signed");
let [endFails, pauseFails]: [Error | undefined, boolean] = [undefined, false];
/** A pause lands and its answer is lost, or the call to go on gets none. */
let [isLost, onFails] = [false, false];
/** The session is silent until this is done. */
let hangs: Promise<void> | undefined;
/** Answers these itself, if a test decides when. */
let answers: { end: () => Promise<void>; pause: (paused: boolean) => Promise<void> } | undefined;
/** What this player has on the session, and what the faucet makes of it. */
let mine = 5n * TOKEN;
let topUp = async () => {};
/** What the page says that the next stream takes. */
let takes = TOKEN;
/** What Stellar has of its transactions. */
let links: { terms?: string; payout?: string; end?: string } = { terms: "aa", payout: "bb", end: "cc" };
/** It ended just before the call. */
let isOver = false;
/** Holds up Stellar's payment. */
let stellar = Promise.resolve();
/** How much of all that was sent Stellar has not paid when it is first asked. */
let unpaid = 0n;
/** Holds up the first answer about how much that is. */
let news: Promise<void> | undefined;
/** All that was sent to the worker when Stellar is asked. */
let total = 77n;
/** Whether Stellar says that more was paid than was signed. */
let isBroken = false;
/** The streams that it was asked about. */
const compared: bigint[] = [];
/** Holds up what is read after a payout. */
let read = Promise.resolve();
/** The session has let go of all payouts. */
let isLongAgo = false;
mock.module("./payer.ts", { namedExports: {
  START: 100, LEAST: TOKEN / 10n, LONGEST: 100, earned: ({ owed, paid, since, per_second, paused }: typeof stream) => paid + owed + (paused ? 0n : (per_second * (at(0) - since)) / 1_000_000_000n),
  Payer: class {
    get place() { return place; }
    get put() { return put; }
    set put(amount: bigint) { put = amount; }
    address = from;
    landed = async (_id: bigint, to: string, coming: (amount: bigint) => void) => {
      assert.equal(to, worker);
      if (isSilent) throw new Error("Stellar is silent");
      if (isLongAgo) return;
      if (news) await news;
      coming(unpaid);
      const by = total;
      await stellar;
      return by;
    };
    find = async () => {
      stellarAsked.push("find");
      if (isSilent) throw new Error("Stellar is silent");
      if (isComing) return true;
      if (there) place = there;
      return false;
    };
    open = async (_who: object, to: string) => {
      did.push(`open for ${to}`);
      locks.push(part(".plan").inert);
      throw openFails;
    };
    prepare = async () => {
      did.push("prepare");
      locks.push(part(".plan").inert);
      if (isFull) throw new NotTaken("This session has nearly run out of room, so until its operator makes room it gives nothing away");
    };
    close = async (id: bigint) => {
      did.push(`close ${id}`);
      stream = { ...stream, over: true };
    };
    broke = async ({ session }: { session: bigint }) => (compared.push(session), isBroken);
    fund = async (id: bigint) => void did.push(`fund ${id}`);
    end = async (_who: object, one: typeof place) => {
      did.push("end");
      ends.push(one);
      if (answers) return answers.end();
      if (endFails) throw endFails;
    };
    pause = async (id: bigint, paused: boolean) => {
      if (answers) return answers.pause(paused);
      if (hangs) await hangs;
      if (pauseFails) throw new Error("No answer");
      if (!paused && onFails) throw new NoAnswer("The session did not answer");
      did.push(`${paused ? "pause" : "go on"} ${id}`);
      stream = { ...stream, paused: paused ? at(0) : null };
      if (paused && isLost) throw new NoAnswer("The session did not answer");
    };
    balance = async () => mine;
    get takes() { return takes; }
    set takes(amount: bigint) { takes = amount; }
    approved = async () => true;
    look = async (id: bigint) => (await read, id === 99n ? undefined : (streams.get(id) ?? stream));
    collect = async (id: bigint) => {
      if (isOver) throw new Error("NotHere");
      did.push(`collect ${id}`);
      collects++;
      stream = { ...stream, since: at(0), left: 100n * TOKEN, paid: 10n * TOKEN };
    };
  },
} });
/** The streams that it was asked to end. */
const ends: (typeof place)[] = [];
/** What the page looked for: up to which total, and whether of an end. */
const sought: [bigint | undefined, boolean][] = [];
/** Holds up what it finds. */
let finds: Promise<void> | undefined;
mock.module("./links.ts", { namedExports: { linksOf: async (_status: object, _contracts: object, { over }: { over: boolean }, total?: bigint) => {
  sought.push([total, over]);
  if (finds) await finds;
  // Only a payout that is asked for is found, and what isn't found isn't named.
  const { payout, ...others } = links;
  return total === undefined || !payout ? others : { ...others, payout };
} } });
let look = async () => {};
let take = (_events: object[]) => {};
/** How this account signs. */
let how = "wallet";
/** Its address. */
let me = "ME";
/** What the page asked of Stellar. */
const stellarAsked: string[] = [];
/** Told that somebody signed in. */
const told: (() => void)[] = [];
const HUB = StrKey.encodeContract(Buffer.alloc(32, 5)), COIN = StrKey.encodeContract(Buffer.alloc(32, 6));
const flyby = {
  status: { operator: 1, hub: HUB, network: { passphrase: "Test", rpcUrl: "https://rpc.test", friendbot: "https://friendbot.test" }, tokens: [{ stellar: COIN }], feeds: [{ engine: "11111111111111111111111111111111" }] },
  watch: ({ read, show, take: takes }: { read(): Promise<unknown>; show(now: unknown): void; take: typeof take }) => {
    take = takes;
    const again = async () => show(await read());
    void again();
    look = again;
    return { again };
  },
};
mock.module("../../join.ts", { namedExports: { join: async () => ({ flyby, contracts: { app: "11111111111111111111111111111111", home: "CHOMEOFSTREAMS" } }) } });
mock.module("../../clock.ts", { namedExports: { sessionClock: () => ({ now: Date.now, heard() {}, get isTold() { return isTold; } }) } });
/** The payouts that the session still tells of, the newest first, and when its oldest block began if older ones are gone. */
let [collected, oldestAt]: [bigint[], number | undefined] = [[], undefined];
mock.module("../../past.ts", { namedExports: {
  past: async (...[, , , , , , , gone]: [unknown, unknown, unknown, unknown, unknown, unknown, unknown, ((oldest: bigint) => void)?]) => {
    if (oldestAt !== undefined) gone?.(9n);
    return collected;
  },
  beganAt: async () => oldestAt,
} });
let seenLately: ((asks: () => void) => Promise<void>) | undefined;
mock.module("../../signin.ts", { namedExports: {
  NotSignedIn: class extends Error {}, pageOf: (address: string) => `see ${address}`, txPage: (tx: string) => `https://explorer.test/tx/${tx}`,
  startSignIn: ({ arrival }: { arrival?: unknown }) => (brings.push(!!arrival), { who: { get address() { return me; }, how, get seenLately() { return seenLately; } }, need: async () => ({ address: "ME", how }), moneyAgain: async () => { did.push("money"); await topUp(); }, wanted: () => undefined, onChange: (tell: () => void) => void told.push(tell) }),
} });
/** For each page whether it brings money to start with. */
const brings: boolean[] = [];
/** Holds up what an end on Stellar does on the session. */
let ending = Promise.resolve();
mock.module("../../send.ts", { namedExports: { ...await import("../../send.ts"), ended: async () => void (await ending) } });
mock.module("../../trust.ts", { namedExports: { ...await import("../../trust.ts"), payable: async () => void stellarAsked.push("payable") } });
mock.module("../../panel.ts", { namedExports: { startMoney: () => ({ open: async () => {} }) } });
const settled = async () => { for (let i = 0; i < 20; i++) await turn(); };

test("what was sent cannot be sent again before the page has read what is left to send", async () => {
  await import("./main.ts");
  await settled();
  assert.equal(part("collect").disabled, false);
  let arrive = () => {};
  read = new Promise((done) => { arrive = done; });
  part("collect").press();
  await settled();
  assert.deepEqual([collects, part("collect").disabled], [1, true]);
  part("collect").press();
  arrive();
  await settled();
  assert.deepEqual([collects, part("collect").disabled], [1, true], "there is hardly anything to send yet");
  assert.equal(part("notice").textContent, "");
});

test("money is said to be in the worker's account only once Stellar has paid it", async (t) => {
  await settled();
  assert.deepEqual([part("paid").textContent, part("coming").hidden], ["10", true]);
  let pay = () => {};
  stellar = new Promise((done) => { pay = done; });
  stream = { ...stream, paid: 30n * TOKEN, left: 80n * TOKEN };
  unpaid = 20n * TOKEN;
  await look();
  await settled();
  assert.deepEqual([part("paid").textContent, part("coming").hidden, part("coming").textContent], ["10", false, "20 XLM on its way to Stellar"]);
  pay();
  await settled();
  assert.deepEqual([part("paid").textContent, part("coming").hidden], ["30", true]);
  unpaid = 10n * TOKEN;
  // Nothing else happens after the end, so the page looks again by itself.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(console, "warn", () => {});
  stellar = Promise.reject(new Error("The session does not show what it sent"));
  stream = { ...stream, paid: 40n * TOKEN, left: 70n * TOKEN };
  await look();
  await settled();
  assert.equal(part("coming").textContent, "10 XLM on its way to Stellar");
  stellar = Promise.resolve();
  t.mock.timers.tick(5000);
  await settled();
  assert.deepEqual([part("paid").textContent, part("coming").hidden], ["40", true]);
  unpaid = 0n;
  assert.equal(part("theirs").href, `see ${worker}`);
});

test("a pause stops the count and the coins at once, and says how long this press took", async () => {
  assert.deepEqual([part("pause").textContent, part("pause").hidden], ["Pause", false]);
  assert.equal(part("flow").classes.has("runs"), true);
  part("pause").press();
  await settled();
  assert.deepEqual([did.at(-1), part("pause").textContent, part("how").textContent], ["pause 2", "Go on", "earned, paused"]);
  assert.equal(part("flow").classes.has("runs"), false);
  assert.match(part("state").textContent, /^Paused, also if you leave this page\. It still ends in \d+ s$/);
  assert.match(part("took").textContent, /^The session had it 0\.\d\d s after your press\./);
  part("end").press();
  await settled();
  assert.equal(part("notice").textContent, "Stellar has your request, but the session hasn't acted on it.", "a paused one earns nothing meanwhile");
  part("pause").press();
  await settled();
  assert.deepEqual([did.at(-1), part("pause").textContent, part("how").textContent], ["go on 2", "Pause", "earned"]);
  // An end stops the pay before Stellar has it, and waits for no pause that is pressed meanwhile.
  let act = () => {};
  ending = new Promise((done) => { act = done; });
  did.length = 0;
  part("end").press();
  await settled();
  assert.deepEqual([did, part("pause").textContent], [["pause 2", "end"], "Go on"]);
  part("pause").press();
  await settled();
  const waits = part("notice").textContent;
  assert.match(waits, /^Stellar has your request\. Waiting/);
  assert.deepEqual([part("pause").disabled, part("end").disabled, part("collect").disabled], [false, true, true]);
  did.length = 0;
  part("pause").press();
  part("pause").press();
  await settled();
  assert.deepEqual([did, part("notice").textContent, part("pause").disabled], [["pause 2"], waits, false]);
  part("pause").press();
  await settled();
  act();
  await settled();
  assert.deepEqual([did, part("end").disabled], [["pause 2", "go on 2"], false]);
  // The browser that opened it elsewhere put the money in, and only that one can.
  stream = { ...stream, from: elsewhere };
  await look();
  assert.deepEqual([part("pause").hidden, part("end").hidden, part("took").textContent], [true, false, "Only the browser that started it can pause it."]);
  did.length = 0;
  part("end").press();
  await settled();
  assert.deepEqual(did, ["end"]);
  assert.match(part("notice").textContent, /Until it does, the worker goes on earning\.$/);
  // Nor can another one start its time.
  const funded = stream;
  stream = { ...stream, left: 0n, owed: 0n, paid: 0n };
  await look();
  assert.deepEqual([part("fund").hidden, part("fund").disabled], [true, true]);
  assert.match(part("state").textContent, /once the money is added in the browser that opened it$/);
  stream = { ...stream, from };
  await look();
  assert.deepEqual([part("fund").hidden, part("fund").disabled], [false, false]);
  let asked = "";
  did.length = 0;
  seenLately = async (asks) => {
    asks();
    asked = part("notice").textContent;
    throw new Told("Somebody else may be able to spend from it.");
  };
  part("fund").press();
  await settled();
  seenLately = undefined;
  assert.deepEqual([did, part("notice").textContent], [[], "Somebody else may be able to spend from it."]);
  assert.match(asked, /^Confirm it with your passkey\. .*really yours\.$/);
  // No pay runs yet, so there's none to stop.
  let signed = () => {};
  ending = new Promise((done) => { signed = done; });
  did.length = 0;
  part("end").press();
  await turn();
  assert.doesNotMatch(part("notice").textContent, /The pay stops now/);
  signed();
  await settled();
  assert.deepEqual(did, ["end"]);
  stream = funded;
  stream = { ...stream, from };
});

test("pay that an end has stopped goes on only if nothing was signed, and an end is asked for though the pause fails", async (t) => {
  t.mock.method(console, "warn", () => {});
  const before = [stream, place, there] as const;
  /** One that Stellar was never asked to end. */
  const fresh = (session: bigint) => { place = there = { id: 0n, session }; };
  fresh(20n);
  const ends = async (fails?: Error) => {
    [stream, endFails, did.length] = [{ ...running(), over: false, paused: null }, fails, 0];
    await look();
    part("end").press();
    await settled();
    return did;
  };
  assert.deepEqual(await ends(new Error("not signed")), ["pause 20", "end", "go on 20"]);
  isLost = true;
  assert.deepEqual(await ends(new Error("not signed")), ["pause 20", "end", "go on 20"], "it may be paused");
  [isLost, onFails] = [false, true];
  await ends(new Error("You did not approve it"));
  assert.equal(part("notice").textContent, "You didn't approve it, so nothing was sent. The pay may be paused now. If it is, press Go on.");
  onFails = false;
  pauseFails = true;
  assert.deepEqual(await ends(), ["end"]);
  assert.deepEqual(await ends(new Error("not signed")), ["end"], "there is nothing to undo");
  pauseFails = false;
  // Stellar was asked to end these, or may have been.
  for (const [id, first] of [[21n, undefined], [22n, new NoAnswer("Stellar may have taken the call")]] as const) {
    fresh(id);
    assert.deepEqual(await ends(first), [`pause ${id}`, "end"], "it may end all the same");
    [endFails, did.length] = [new Error("You did not approve it"), 0];
    part("end").press();
    await settled();
    assert.deepEqual([did, part("pause").textContent], [[`pause ${id}`, "end"], "Go on"], "nor does a second press that isn't signed have it go on");
    assert.equal(part("notice").textContent, "You didn't approve it, so nothing was sent. What you asked before may still end it.");
    part("pause").press();
    await settled();
    assert.equal(did.at(-1), `go on ${id}`, "but the payer can");
  }
  endFails = undefined;
  [stream, place, there] = before;
  await look();
});

test("after ends that they decline, the pay is as the payer last had it, in whatever order all this is pressed and answered", async (t) => {
  t.mock.method(console, "warn", () => {});
  const before = [stream, place, there] as const;
  t.after(() => {
    [stream, place, there] = before;
    answers = undefined;
    return look();
  });
  const works = (id: string) => !part(id).hidden && !part(id).disabled && part(id).ariaDisabled !== "true";
  const soon = async () => { for (let i = 0; i < 4; i++) await turn(); };
  /** The session's calls that wait for an answer, oldest first, and how to decline the end that is asked for. */
  let calls: { paused: boolean; isTheirs: boolean; hasLanded?: boolean; done: () => void; fail: (e: Error) => void }[] = [];
  let [decline, isPressing, wants, session]: [(() => void) | undefined, boolean, boolean, bigint] = [undefined, false, false, 1000n];
  answers = {
    end: () => new Promise((_, fail) => { decline = () => { decline = undefined; fail(new Error("You did not approve it")); }; }),
    pause: (paused) => new Promise((done, fail) => { calls.push({ paused, isTheirs: isPressing, done, fail }); }),
  };
  const steps = {
    End: { can: () => works("end"), go: () => part("end").press() },
    Own: { can: () => works("pause"), go: async () => {
      [wants, isPressing] = [part("pause").textContent === "Pause", true];
      part("pause").press();
      await turn();
      isPressing = false;
    } },
    Decline: { can: () => !!decline, go: () => decline!() },
    // The page can see what a call did before its answer.
    Land: { can: () => !!calls[0] && !calls[0].hasLanded, go: () => {
      calls[0]!.hasLanded = true;
      stream = { ...stream, paused: calls[0]!.paused ? at(0) : null };
      return look();
    } },
    Answer: { can: () => calls.length > 0, go: () => {
      const { paused, hasLanded, done } = calls.shift()!;
      if (!hasLanded) stream = { ...stream, paused: paused ? at(0) : null };
      done();
    } },
    // Only the pause of an end: if the payer's own call fails, or the one that goes on, the page says so.
    Fail: { can: () => !!calls[0]?.paused && !calls[0].isTheirs && !calls[0].hasLanded, go: () => calls.shift()!.fail(new Error("Not taken")) },
  };
  type Step = keyof typeof steps;
  const run = async (order: Step[]) => {
    [stream, calls, decline, wants] = [{ ...running(), over: false, paused: null }, [], undefined, false];
    place = there = { id: 0n, session: session++ };
    await look();
    for (const step of order) {
      await steps[step].go();
      await soon();
    }
    const next = (Object.keys(steps) as Step[]).filter((step) => steps[step].can());
    while (decline || calls.length) {
      await steps[decline ? "Decline" : "Answer"].go();
      await soon();
    }
    assert.equal(!!stream.paused, wants, order.join(", "));
    return next;
  };
  // The second end's pause is still to be sent when they press Go on.
  await run(["End", "Answer", "Decline", "End", "Own", "Answer", "Answer", "Decline"]);
  // Their own pause is not taken for that of the first end.
  await run(["End", "Own", "Decline", "Answer", "Answer", "End", "Decline"]);
  let orders: Step[][] = [[]];
  for (let length = 0; length <= 4; length++) {
    const longer: Step[][] = [];
    for (const order of orders) {
      for (const step of await run(order)) longer.push([...order, step]);
    }
    orders = longer;
  }
});

test("an end that isn't signed frees the page while the session is silent, and one can be asked for once the time is up", async (t) => {
  t.mock.method(console, "warn", () => {});
  const before = [stream, place, there] as const;
  place = there = { id: 0n, session: 23n };
  let answer!: () => void;
  [stream, endFails, did.length, hangs] = [{ ...running(), over: false, paused: null }, new Error("You did not approve it"), 0, new Promise((done) => { answer = done; })];
  await look();
  part("end").press();
  await settled();
  assert.deepEqual([did, part("notice").textContent, part("end").disabled], [["end"], "You didn't approve it, so nothing was sent.", false]);
  // They sign the next one, so the pay doesn't go on once the session is back.
  endFails = undefined;
  part("end").press();
  answer();
  hangs = undefined;
  await settled();
  assert.deepEqual(did, ["end", "end", "pause 23", "pause 23"]);
  [stream, did.length] = [{ ...running(), over: false, paused: null, ends: at(-60) }, 0];
  await look();
  assert.deepEqual([part("end").hidden, part("end").disabled, part("close").hidden], [false, false, false]);
  part("end").press();
  await settled();
  assert.deepEqual([did, part("notice").textContent], [["end"], "Stellar has your request, but the session hasn't acted on it."]);
  [stream, place, there] = before;
  await look();
});

test("a stream that this account opened in another browser is there after the sign-in, and can be ended", async () => {
  [place, there] = [undefined, { id: 5n, session: 7n }];
  await look();
  assert.equal(part("end").hidden, true);
  for (const tell of told) tell();
  await settled();
  assert.deepEqual([part("end").hidden, part("open").hidden, part("link").href], [false, true, "https://stream.test/?stream=1-7-CHOMEOFS"]);
});

test("each press goes to the stream on the page with its own terms, also if another tab opened one since", async () => {
  const before = [stream, place, there] as const;
  const shown = { id: 3n, session: 30n, payer }, since = { id: 4n, session: 31n, payer: worker };
  /** Shows the one, has another tab open the other, and presses before the page has read that. */
  const press = async (id: string, one: Partial<typeof stream> = {}) => {
    [stream, place] = [{ ...running(), paused: null, ...one }, shown];
    await look();
    [place, did.length, ends.length] = [since, 0, 0];
    part(id).press();
    await settled();
    return did;
  };
  assert.deepEqual(await press("end"), ["pause 30", "end"]);
  assert.deepEqual(ends, [shown]);
  assert.deepEqual(await press("pause"), ["pause 30"]);
  assert.deepEqual(await press("collect", { since: at(-10) }), ["collect 30"]);
  assert.deepEqual(await press("close", { ends: at(-60) }), ["close 30"]);
  // The page can show the other one while their account is asked who else signs for it.
  seenLately = () => look();
  assert.deepEqual(await press("fund", { left: 0n, paid: 0n }), ["fund 30"]);
  assert.equal(part("notice").textContent, "The money is in the stream that you added it to. This page now shows one that another tab opened since.");
  seenLately = undefined;
  [stream, place, there] = before;
  await look();
});

/** Presses "Start paying" for three seconds of 1 XLM each. */
async function start(to = "") {
  Object.assign(part("rate"), { value: "1" });
  Object.assign(part("time"), { value: "3" });
  Object.assign(part("to"), { value: to });
  part("open").press();
  await settled();
}

test("a session that paid more than was signed is named, once Stellar says so", async () => {
  const before = [place, there, stream] as const;
  for (const is of [false, true]) {
    isBroken = is;
    [place, there] = [{ id: 1n, session: is ? 902n : 901n }, undefined];
    stream = { ...stream, over: true, left: 0n, owed: 0n, paid: 40n * TOKEN };
    await look();
    await settled();
    assert.equal(part("state").textContent, is ? "The session says that more was paid than you signed for, and Stellar refuses that." : "");
  }
  isBroken = false;
  // Another tab opens one while this page reads the last.
  let answer = () => {};
  read = new Promise((done) => { answer = done; });
  [place, compared.length] = [{ id: 40n, session: 41n }, 0];
  streams.set(41n, { ...stream, over: true }).set(43n, { ...stream, over: false });
  const looks = look();
  await settled();
  place = { id: 42n, session: 43n };
  answer();
  await looks;
  await settled();
  assert.deepEqual(compared, [41n]);
  streams.clear();
  [place, there, stream] = before;
  await look();
});

test("a payout that is in the worker's account stays there when the next stream does not start", async (t) => {
  t.mock.method(console, "warn", () => {});
  part("steps").hidden = true;
  [place, there] = [{ id: 1n, session: 2n }, undefined];
  stream = { ...stream, over: true, left: 0n, owed: 0n, paid: 40n * TOKEN };
  await look();
  await settled();
  const seen = () => [part("paid").textContent, part("coming").hidden];
  assert.deepEqual(seen(), ["40", true]);
  did.length = 0;
  await start();
  assert.deepEqual(did, ["prepare", "open for ME"]);
  assert.deepEqual(seen(), ["40", true]);
  assert.deepEqual([part("payer").textContent, part("hand").hidden], ["Not earned", false]);
});

test("until Stellar says how much has arrived, the page says that it is asking", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(console, "warn", () => {});
  part("steps").hidden = true;
  [place, isSilent] = [{ id: 3n, session: 4n }, true];
  await look();
  await settled();
  assert.deepEqual([part("there").hidden, part("coming").hidden, part("coming").textContent], [true, false, "Asking Stellar how much of 40 XLM has arrived"]);
  frame();
  assert.equal(part("tape").style.vars["--paid"], "0");
  isSilent = false;
  t.mock.timers.tick(5000);
  await settled();
  assert.deepEqual([part("there").hidden, part("coming").hidden, part("paid").textContent], [false, true, "40"]);
});

test("payouts from before what the session keeps are not asked about for ever, and the page links to the account that got them", async () => {
  [place, isLongAgo] = [{ id: 4n, session: 5n }, true];
  await look();
  await settled();
  assert.deepEqual([part("there").hidden, part("coming").hidden, part("gone").hidden, part("where").href], [true, true, false, `see ${worker}`]);
  isLongAgo = false;
  await look();
  await settled();
  assert.equal(part("gone").hidden, false, "nothing is asked again");
  place = { id: 5n, session: 6n };
  await look();
  await settled();
  assert.deepEqual([part("there").hidden, part("gone").hidden], [false, true]);
});

test("after a reload what is in the worker's account is not said to be on its way with the newest payout", async () => {
  part("steps").hidden = true;
  let pay = () => {};
  [place, put, unpaid, stellar] = [{ id: 4n, session: 5n }, 80n * TOKEN, 20n * TOKEN, new Promise((done) => { pay = done; })];
  await look();
  await settled();
  assert.deepEqual([part("paid").textContent, part("coming").textContent], ["20", "20 XLM on its way to Stellar"]);
  frame();
  assert.deepEqual([part("tape").style.vars["--earned"], part("tape").style.vars["--paid"]], ["0.5", "0.25"], "the bar says the same");
  pay();
  await settled();
  assert.deepEqual([part("paid").textContent, part("coming").hidden], ["40", true]);
  [put, unpaid] = [0n, 0n];
});

test("no second stream starts while one from another browser runs, or while nobody can tell", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(console, "warn", () => {});
  did.length = 0;
  isSilent = true;
  await start();
  assert.match(part("notice").textContent, /^Stellar didn't answer, so nothing was started/);
  // It opened after this page looked.
  [isSilent, there] = [false, { id: 6n, session: 8n }];
  const over = stream;
  const running = { ...stream, over: false, left: 100n * TOKEN };
  streams.set(8n, running);
  await start();
  assert.deepEqual([did, part("notice").textContent, part("end").hidden], [[], "You already have a stream running.", false]);
  // Nobody has to press for a page to find it: it asks again until Stellar answers.
  streams.set(8n, { ...running, over: true });
  await look();
  [isSilent, place] = [true, undefined];
  for (const tell of told) tell();
  await settled();
  isSilent = false;
  streams.set(8n, running);
  assert.equal(part("end").hidden, true);
  t.mock.timers.tick(5000);
  await settled();
  assert.equal(part("end").hidden, false);
  streams.clear();
  [stream, there] = [over, undefined];
});

for (const [name, to, says] of [["hub", HUB, /^That's Flyby's own contract\./], ["contract of the coin", COIN, /^That's the coin's own contract\. Money sent there is lost\./]] as const) test(`nobody can stream to the ${name}, which could never give it back`, async () => {
  [place, did.length] = [undefined, 0];
  Object.assign(part("to"), { value: to });
  Object.assign(part("rate"), { value: "1" });
  Object.assign(part("time"), { value: "10" });
  await look();
  part("open").press();
  await settled();
  assert.deepEqual(did, []);
  assert.match(part("notice").textContent, says);
  Object.assign(part("to"), { value: "" });
});

test("nobody can stream to an account that our apps refused in this browser", async () => {
  const theirs = StrKey.encodeContract(new Uint8Array(32).fill(7));
  refuse(theirs);
  [place, did.length] = [undefined, 0];
  Object.assign(part("to"), { value: theirs });
  await look();
  part("open").press();
  await settled();
  assert.deepEqual(did, []);
  assert.match(part("notice").textContent, /^Somebody else may be able to spend from this address/);
  Object.assign(part("to"), { value: "" });
});

test("a next stream that takes more than is left gets test money first, up to what the faucet gives at once", async (t) => {
  t.mock.method(console, "warn", () => {});
  [place, did.length] = [undefined, 0];
  await look();
  const press = async (rate: string) => {
    did.length = 0;
    Object.assign(part("rate"), { value: rate });
    Object.assign(part("time"), { value: "10" });
    await look();
    part("open").press();
    await settled();
    return did;
  };
  assert.deepEqual(await press("0.5"), ["prepare", "open for ME"], "5 XLM are there");
  topUp = async () => { mine = 105n * TOKEN; };
  assert.deepEqual(await press("6"), ["money", "prepare", "open for ME"]);
  // The faucet gives nothing, and they are told what they have.
  [mine, topUp] = [5n * TOKEN, async () => { throw new Error("The faucet is empty"); }];
  assert.deepEqual(await press("6"), ["money"]);
  assert.match(part("notice").textContent, /^This takes 60 XLM, and you have 5\./);
  // It is late, and may still come, so nobody is told to enter less.
  topUp = async () => { throw new Late(); };
  assert.deepEqual(await press("6"), ["money"]);
  assert.match(part("notice").textContent, /^Your test XLM hasn't come in two minutes\./);
  assert.equal(takes, 60n * TOKEN, "until it is here, what is there is not taken for it");
  assert.deepEqual(await press("10.1"), []);
  assert.deepEqual([part("open").disabled, part("much").textContent], [true, "You can put in 100 XLM at most."]);
  [mine, topUp] = [150n * TOKEN, async () => {}];
  assert.deepEqual(await press("10.1"), ["prepare", "open for ME"]);
  assert.equal(part("much").textContent, "");
  mine = 5n * TOKEN;
  Object.assign(part("rate"), { value: "1" });
  await look();
});

test("a comma in the rate is a decimal comma or refused, and never left out, and the time is whole seconds", async () => {
  mine = 100n * TOKEN;
  const fill = async (rate: string, time: string) => {
    Object.assign(part("rate"), { value: rate });
    Object.assign(part("time"), { value: time });
    await look();
    return part("open").textContent.trim();
  };
  assert.equal(await fill("1,5", "10"), "Start paying 15 XLM");
  assert.equal(await fill("0,25", "10"), "Start paying 2.5 XLM");
  for (const [rate, time, says] of [["1,250", "10", /without a comma/], ["1", "1,5", /digits only/], ["1", "1,000", /digits only/]] as const) {
    assert.equal(await fill(rate, time), "Start paying");
    did.length = 0;
    part("open").press();
    await settled();
    assert.match(part("notice").textContent, says);
    assert.deepEqual(did, []);
  }
  // The contract takes no less to start with.
  assert.equal(await fill("0.0099999", "10"), "Start paying 0.099999 XLM");
  part("open").press();
  await settled();
  assert.match(part("notice").textContent, /0\.1 XLM at least/);
  assert.deepEqual(did, []);
  mine = 5n * TOKEN;
  await fill("1", "10");
});

test("whoever names nobody is told that they pay themselves, and of an address that starts with C that nobody can tell whose it is", async () => {
  Object.assign(part("to"), { value: "" });
  await look();
  assert.deepEqual([part("worker").textContent, part("theirs").textContent], ["You earn it too", "your Stellar account"]);
  Object.assign(part("to"), { value: StrKey.encodeContract(Buffer.alloc(32, 9)) });
  for (const heard of part("to").left) heard({});
  await look();
  assert.deepEqual([part("worker").textContent, part("theirs").textContent], ["They earn", "their Stellar account"]);
  assert.match(part("wrong").textContent, /^We can't tell whose an address that starts with C is\. Only pay one that its owner gave you\.$/);
  Object.assign(part("to"), { value: worker });
  for (const heard of part("to").left) heard({});
  assert.equal(part("wrong").textContent, "");
  Object.assign(part("to"), { value: "" });
});

test("a stream that is over is told of with its own payer and worker, whatever the form says", async () => {
  const before = stream;
  for (const [to, named, says] of [[worker, "", "They earn"], [payer, worker, "You earn it too"]] as const) {
    stream = { ...running(), to: toEngine(to), over: true, left: 0n, paid: 9n * TOKEN };
    Object.assign(part("to"), { value: named });
    place = { id: 40n, session: 41n };
    await look();
    assert.equal(part("worker").textContent, says);
  }
  place = undefined;
  Object.assign(part("to"), { value: "" });
  stream = before;
  await look();
});

test("the page links what Stellar has of a stream, and looks for its end only once it is over", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  [place, links, sought.length] = [{ id: 30n, session: 31n }, { terms: "aa" }, 0];
  streams.set(31n, { ...running(), paid: 0n });
  await look();
  await settled();
  assert.deepEqual(sought, [[undefined, false]]);
  assert.deepEqual([part("proof").hidden, part("terms").href, part("payment").hidden, part("over").hidden], [false, "https://explorer.test/tx/aa", true, true]);
  // Feeds have the page draw all the time, which asks nothing again.
  await look();
  assert.equal(sought.length, 1);
  streams.set(31n, { ...running(), over: true, left: 0n, paid: 9n * TOKEN });
  await look();
  await settled();
  assert.deepEqual(sought.at(-1), [77n, true]);
  links = { terms: "aa", payout: "bb", end: "cc" };
  t.mock.timers.tick(5000);
  await settled();
  assert.deepEqual([part("payment").href, part("over").href], ["https://explorer.test/tx/bb", "https://explorer.test/tx/cc"]);
  const { length } = sought;
  t.mock.timers.tick(5000);
  await look();
  await settled();
  assert.equal(sought.length, length);
  streams.clear();
  place = undefined;
  await look();
  assert.equal(part("proof").hidden, true);
});

test("the link beside what was paid is of that payout, whichever answer comes last, and it's looked for until it's there", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => {
    streams.clear();
    [place, total, stellar, links] = [undefined, 77n, Promise.resolve(), { terms: "aa", payout: "bb", end: "cc" }];
  });
  const [first, second] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  const seen = () => [part("paid").textContent, part("payment").hidden || part("payment").href];
  const pays = async (paid: bigint, by: Promise<void>) => {
    [total, stellar] = [paid * TOKEN, by];
    streams.set(941n, { ...running(), paid: paid * TOKEN });
    await look();
    await settled();
  };
  const passes = async (ms: number) => {
    t.mock.timers.tick(ms);
    await settled();
  };
  [place, sought.length] = [{ id: 940n, session: 941n }, 0];
  links = { terms: "aa", get payout() { return sought.at(-1)![0] === 10n * TOKEN ? "older" : "newer"; } };
  await pays(10n, first.promise);
  await pays(30n, second.promise);
  second.resolve();
  await settled();
  assert.deepEqual(seen(), ["30", "https://explorer.test/tx/newer"]);
  first.resolve();
  await settled();
  assert.deepEqual(seen(), ["30", "https://explorer.test/tx/newer"], "an answer that comes late is of an older payout");

  // Stellar's servers don't show the next one for a while.
  links = { terms: "aa" };
  await pays(50n, Promise.resolve());
  await look();
  assert.deepEqual(seen(), ["50", true], "the link before is of less money");
  for (let i = 0; i < 6; i++) await passes(5000);
  const { length } = sought;
  await passes(5000);
  assert.equal(sought.length, length, "it asks less often by now");
  // Another stream and back, which leaves only one who looks.
  const back = place;
  place = { id: 942n, session: 943n };
  streams.set(943n, { ...running(), paid: 0n });
  await look();
  await settled();
  place = back;
  await look();
  await settled();
  sought.length = 0;
  for (let i = 0; i < 12; i++) await passes(5000);
  assert.equal(sought.length, 8, "after 5 seconds six times, then after 10 and 20");
  for (let i = 0; i < 10; i++) await passes(600_000);
  assert.equal(sought.length, 18, "never less often than every ten minutes");
  links = { terms: "aa", payout: "last" };
  await passes(600_000);
  assert.deepEqual(seen(), ["50", "https://explorer.test/tx/last"]);
  sought.length = 0;
  await passes(600_000);
  assert.equal(sought.length, 0);
});

test("what's heard of a payout on its way leaves the search for the terms and the end going", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.after(() => {
    streams.clear();
    [place, total, unpaid, news, finds, stellar, links] = [undefined, 77n, 0n, undefined, undefined, Promise.resolve(), { terms: "aa", payout: "bb", end: "cc" }];
  });
  const shown = () => ["paid", "terms", "payment", "over"].map((id) => id === "paid" ? part(id).textContent : part(id).hidden || part(id).href.split("/").at(-1));
  const [heard, found, lands] = [Promise.withResolvers<void>(), Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  [place, links, total, unpaid] = [{ id: 950n, session: 951n }, { terms: "aa", end: "cc" }, 9n * TOKEN, 9n * TOKEN];
  [news, finds, stellar] = [heard.promise, found.promise, lands.promise];
  streams.set(951n, { ...running(), over: true, left: 0n, paid: 9n * TOKEN });
  await look();
  await settled();
  heard.resolve();
  await settled();
  found.resolve();
  await settled();
  assert.deepEqual(shown(), ["0", "aa", true, "cc"], "the payout is still on its way");
  links = { terms: "aa", payout: "bb", end: "cc" };
  lands.resolve();
  await settled();
  assert.deepEqual(shown(), ["9", "aa", "bb", "cc"]);

  // The next payout is heard of while the terms are still missing.
  [place, links, total, unpaid] = [{ id: 952n, session: 953n }, { payout: "first" }, 9n * TOKEN, 0n];
  [news, finds, stellar] = [undefined, undefined, Promise.resolve()];
  streams.set(953n, { ...running(), paid: 9n * TOKEN });
  await look();
  await settled();
  assert.deepEqual(shown(), ["9", true, "first", true]);
  const next = Promise.withResolvers<void>();
  [total, unpaid, news, stellar] = [20n * TOKEN, 5n * TOKEN, next.promise, new Promise(() => {})];
  streams.set(953n, { ...running(), paid: 20n * TOKEN });
  await look();
  await settled();
  next.resolve();
  await settled();
  assert.deepEqual(shown(), ["15", true, true, true]);
  links = { terms: "aa", payout: "first" };
  t.mock.timers.tick(5000);
  await settled();
  assert.deepEqual(shown(), ["15", "aa", true, true], "the first payout's link is of less money");
});

test("a new account is opened before its stream starts, as less than 1 XLM may be earned and that cannot open it", async (t) => {
  t.mock.method(console, "warn", () => {});
  let isThere = false, isAway = true;
  t.mock.method(rpc.Server.prototype, "getLedgerEntries", async ({ type }: xdr.LedgerKey) => {
    if (type === "account" && isAway) throw new Error("No answer");
    return { entries: type === "account" && isThere ? [{ val: {} }] : [] };
  });
  t.mock.method(globalThis, "fetch", async (url: string) => {
    did.push(url);
    isThere = true;
    return { ok: true, status: 200 };
  });
  [place, did.length] = [undefined, 0];
  await look();
  await start(worker);
  assert.deepEqual(did, [], "it may be there");
  isAway = false;
  await start(worker);
  assert.deepEqual(did, [`https://friendbot.test?addr=${worker}`, "prepare", `open for ${worker}`]);
  did.length = 0;
  await start(worker);
  assert.deepEqual(did, ["prepare", `open for ${worker}`], "it is there by now");
  t.mock.method(rpc.Server.prototype, "getLedgerEntries", async ({ type }: xdr.LedgerKey) => (
    { entries: type === "account" ? [{ val: { type, account: { thresholds: { toBytes: () => [0, 0, 0, 0] }, signers: [] } } }] : [] }));
  did.length = 0;
  await start(worker);
  assert.deepEqual([did, part("notice").textContent], [[], "That account is locked: no key can move money out of it any more. Enter another address."]);
  part("to").value = "";
});

test("a stream to an address that starts with C needs an account of one passkey alone there, and Stellar's word for it", async (t) => {
  t.mock.method(console, "warn", () => {});
  const press = async (to: string) => {
    [place, there, did.length] = [undefined, undefined, 0];
    await look();
    await start(to);
    return [did.length > 0, part("notice").textContent];
  };
  const contract = StrKey.encodeContract(new Uint8Array(32).fill(9));
  let found = (): unknown => { throw Object.assign(new Error("not found"), { code: 404 }); };
  t.mock.method(rpc.Server.prototype, "getContractData", async () => found());
  assert.deepEqual(await press(contract), [false, "There's no account at that address yet, so nothing was sent. Use another address."]);
  found = () => { throw new Error("503"); };
  assert.deepEqual(await press(contract), [false, "Stellar didn't answer, so we couldn't check that address. Nothing was sent. Try again in a moment."]);
  const val = (state: xdr.ScVal) => ({ lastModifiedLedgerSeq: 5, val: { type: "contractData", contractData: { val: state } } });
  found = () => val(xdr.ScVal.scvVoid());
  assert.match((await press(contract))[1] as string, /isn't an account that one passkey alone can spend from/);
  found = () => val(xdr.ScVal.fromXdr(REAL.state, "base64"));
  t.mock.method(rpc.Server.prototype, "getHealth", async () => ({ oldestLedger: 100 }));
  t.mock.method(contractApi.AssembledTransaction, "build", async () => ({ result: scValToNative(xdr.ScVal.fromXdr(REAL.rule, "base64")) }));
  assert.equal((await press(REAL.address))[0], true);
  assert(did.some((one) => String(one).startsWith("open for")));
  part("to").value = "";
  [place, there] = [undefined, undefined];
});

test("while a signed stream is on its way to the session no second one is started", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  part("steps").hidden = true;
  [place, there, isComing, did.length] = [undefined, { id: 5n, session: 6n }, true, 0];
  await look();
  await start(worker);
  assert.match(part("notice").textContent, /still on its way to the session/);
  assert.deepEqual(did, []);
  // It shows by itself once it is there.
  isComing = false;
  streams.set(6n, running());
  t.mock.timers.tick(5000);
  await settled();
  assert.deepEqual(place, there);
  streams.clear();
  [place, there] = [undefined, undefined];
});

test("a stream that may be signed is looked for after a press without an answer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(console, "warn", () => {});
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const pass = async () => {
    now += 5000;
    t.mock.timers.tick(5000);
    await settled();
  };
  await look();
  openFails = new NoAnswer("Stellar may have taken the call");
  await start();
  assert.match(part("notice").textContent, /your stream may be signed/);
  // A second one is not signed meanwhile.
  did.length = 0;
  await start();
  assert.deepEqual([did, part("open").disabled], [[], true]);
  // Stellar shows it only the third time.
  for (let i = 0; i < 2; i++) await pass();
  assert.equal(place, undefined);
  there = { id: 5n, session: 6n };
  streams.set(6n, running());
  await pass();
  assert.deepEqual([place, part("end").hidden, part("notice").textContent], [there, false, ""]);
  // Of one that never comes it says so in the end, and asks no more.
  [place, there] = [undefined, undefined];
  streams.clear();
  await look();
  await start();
  for (let i = 0; i < 23; i++) await pass();
  assert.equal(part("open").disabled, true);
  await pass();
  assert.match(part("notice").textContent, /^Stellar shows no stream from you yet\. You can start again\./);
  assert.equal(part("open").disabled, false);
  stellarAsked.length = 0;
  await pass();
  assert.deepEqual(stellarAsked, []);
  openFails = new Error("not signed");
});

test("nothing waits for the passkey any more once another browser signed a stream", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let now = 0;
  t.mock.method(performance, "now", () => now);
  t.mock.method(rpc.Server.prototype, "getLedgerEntries", async ({ type }: xdr.LedgerKey) => {
    now += 3000;
    return { entries: type === "account" ? [{ val: {} }] : [] };
  });
  const isStill = () => [/^Approve/.test(part("open").textContent), !part("steps").hidden, /Press Approve/.test(part("notice").textContent)];
  how = "passkey";
  await look();
  // It runs already.
  await start(worker);
  assert.deepEqual(isStill(), [true, true, true]);
  [place, stream] = [{ id: 5n, session: 6n }, { ...stream, over: false, ends: at(100) }];
  await look();
  assert.deepEqual(isStill(), [false, false, false]);
  [place, stream] = [undefined, { ...stream, over: true }];
  await look();
  // The session has yet to hear of it. By now Stellar is asked everything again.
  now += 61_000;
  await start(worker);
  assert.deepEqual(isStill(), [true, true, true]);
  isComing = true;
  await start(worker);
  assert.match(part("notice").textContent, /still on its way to the session/);
  await look();
  assert.deepEqual(isStill(), [false, false, false]);
  [isComing, there] = [false, { id: 5n, session: 6n }];
  streams.set(6n, running());
  t.mock.timers.tick(5000);
  await settled();
  streams.clear();
  [how, place, there, part("to").value] = ["wallet", undefined, undefined, ""];
});

test("a stream that this account starts in another browser shows once its money is in, and nobody else's does", async (t) => {
  t.mock.method(flyby_engine.v0_1.PriceEvent, "decode", () => undefined);
  t.mock.method(events.v0_1.FundEvent, "decode", ({ stream }: { stream: bigint }) => ({ topics: { stream } }));
  await look();
  there = { id: 5n, session: 6n };
  streams.set(6n, running());
  stellarAsked.length = 0;
  take([{ stream: 6n }]);
  await settled();
  assert.deepEqual([place, stellarAsked], [undefined, []]);
  me = payer;
  take([{ stream: 6n }]);
  await settled();
  assert.deepEqual(place, there);
  take([{ stream: 6n }]);
  await settled();
  assert.deepEqual(stellarAsked, ["find"], "one runs here by now");
  streams.clear();
  [place, there, me] = [undefined, undefined, "ME"];
});

test("a press that comes too late for the passkey spares the next one what Stellar said", async (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  // A slow line: each answer takes a second and a half.
  t.mock.method(rpc.Server.prototype, "getLedgerEntries", async ({ type }: xdr.LedgerKey) => {
    stellarAsked.push(type === "account" ? "account" : "memo");
    now += 1500;
    return { entries: type === "account" ? [{ val: {} }] : [] };
  });
  t.mock.method(console, "warn", () => {});
  [how, place, stellarAsked.length, did.length] = ["passkey", undefined, 0, 0];
  await look();
  now = 1_000_000;
  await start(worker);
  assert.match(part("notice").textContent, /^Ready\. Press Approve/);
  assert.deepEqual([stellarAsked, did], [["find", "memo", "account", "account", "payable"], ["prepare"]]);
  stellarAsked.length = did.length = 0;
  await start(worker);
  assert.deepEqual([stellarAsked, did], [["find"], ["prepare", `open for ${worker}`]], "one may have been opened elsewhere meanwhile");
  // It is only kept for that press, and for that worker.
  stellarAsked.length = 0;
  await start(worker);
  assert.deepEqual(stellarAsked, ["find", "memo", "account", "account", "payable"]);
  stellarAsked.length = 0;
  await start(payer);
  assert.deepEqual(stellarAsked, ["find", "memo", "account", "account", "payable"]);
  stellarAsked.length = 0;
  now += 61_000;
  await start(payer);
  assert.deepEqual(stellarAsked, ["find", "memo", "account", "account", "payable"], "a minute later it may have changed");
  [how, part("to").value] = ["wallet", ""];
});

test("the form can't be changed from the press until that has ended, however it ends, and the button has the whole amount", async (t) => {
  const before = openFails;
  t.after(() => { [how, openFails, part("to").value] = ["wallet", before, ""]; });
  place = undefined;
  await look();
  for (how of ["wallet", "passkey"]) {
    for (openFails of [new NotTaken("You did not confirm it, so nothing was signed"), new Error("not signed")]) {
      locks.length = 0;
      await start();
      assert.deepEqual([locks, part(".plan").inert], [[true, true], false], `${how} ${openFails.message}`);
    }
  }
  Object.assign(part("rate"), { value: "0.0333" });
  Object.assign(part("time"), { value: "30" });
  beats();
  assert.equal(part("open").textContent, "Start paying 0.999 XLM");
  // As the page says it from the start, or whoever has a stream would take it for theirs while no session answers.
  assert.equal(part("holds").textContent, "for a new stream");
  assert.match(readFileSync(new URL("../index.html", import.meta.url), "utf8"), /<b id="rest">30\.0000<\/b> XLM <span id="holds">for a new stream<\/span>/);
});

test("one that ended without any money says so, and promises nothing back", async () => {
  const seen = () => {
    for (const draw of frames.splice(0)) draw();
    return ["state", "payer", "rest", "holds"].map((id) => part(id).textContent);
  };
  stream = { ...stream, time: 60_000_000_000n, left: 0n, paid: 0n, over: true };
  [place, put] = [{ id: 2n, session: 3n }, 110n * TOKEN];
  part("steps").hidden = true;
  await look();
  assert.deepEqual(seen(), ["", "Not earned", "110.0000", "goes back to you"]);
  // Nobody here saw what went into this one.
  [place, put, stream] = [{ id: 4n, session: 5n }, 0n, { ...stream, paid: 20n * TOKEN }];
  await look();
  assert.deepEqual([seen()[1], part("unearned").hidden], ["You paid", true]);
  [place, put, stream] = [{ id: 3n, session: 4n }, 0n, { ...stream, paid: 0n }];
  await look();
  assert.equal(part("unearned").hidden, false);
  assert.deepEqual(seen(), ["It never started, as no money was put in.", "Paid in", "0.0000", ""]);
  assert.equal(part("back").hidden, true);
});

test("whoever is paid sees it with the link alone, takes the money out, and sees a pause at once", async (t) => {
  parts.clear();
  Object.assign(location, { search: "?stream=1-7-CHOMEOFS" });
  stream = { ...stream, since: at(-10), ends: at(100), left: 110n * TOKEN, owed: 0n, paid: 0n, over: false, paused: null };
  await import("./main.ts?worker" as string);
  await settled();
  const hidden = () => ["account", "balance", "open", "fund", "pause", "end", "hand", "collect"].filter((id) => !part(id).hidden);
  assert.deepEqual(hidden(), ["collect"]);
  assert.deepEqual(brings, [true, false], "whoever is paid needs none");
  assert.deepEqual([part("payer").textContent, part("worker").textContent], [`${payer.slice(0, 4)}…${payer.slice(-4)} pays`, "You earn"]);
  stream = { ...stream, paused: at(0), owed: 10n * TOKEN, left: 100n * TOKEN };
  await look();
  assert.match(part("state").textContent, /^Paused by the payer\. /);
  did.length = 0;
  part("collect").press();
  await settled();
  assert.deepEqual(did, ["prepare", "collect 7"]);
  t.mock.method(console, "warn", () => {});
  isFull = true;
  stream = { ...stream, since: at(-10), paused: null };
  await look();
  part("collect").press();
  await settled();
  assert.equal(part("notice").textContent, "The session is nearly full. Your pay comes by itself when the stream ends, or the payer can press Pay it out now.");
  stream = { ...stream, ends: at(-10) };
  await look();
  part("close").press();
  await settled();
  assert.equal(part("notice").textContent, "The session is nearly full. The payer can press Pay both sides out.");
  [isFull, stream] = [false, { ...stream, ends: at(100) }];
  isOver = true;
  stream = { ...stream, since: at(-10), paused: null };
  await look();
  part("collect").press();
  await settled();
  assert.equal(part("notice").textContent, "This stream is over.", "they cannot start one");
  isOver = false;
});

test("a stream whose timer never comes is closed by the page of whoever earns it, once it knows the time", async () => {
  parts.clear();
  Object.assign(location, { search: "?stream=1-7-CHOMEOFS" });
  const before = stream;
  [stream, did.length] = [{ ...stream, over: false, ends: at(-10) }, 0];
  await import("./main.ts?late" as string);
  await settled();
  beats();
  await settled();
  assert.deepEqual(did, [], "the clock here may be wrong");
  isTold = true;
  beats();
  beats();
  await settled();
  assert.deepEqual([did, part("close").hidden], [["close 7"], true]);
  [stream, isTold] = [before, false];
});

test("a rate and a payout that are less than 0.01 XLM are shown in full", async () => {
  parts.clear();
  Object.assign(location, { search: "?stream=1-8-CHOMEOFS" });
  [stream, unpaid] = [{ ...stream, since: at(0), ends: at(100), owed: 0n, paid: 5000n, over: false, paused: null }, 5000n];
  stellar = new Promise(() => {});
  await import("./main.ts?rate" as string);
  for (const [rate, text] of [[185_000n, "0.0185"], [50_000n, "0.005"]] as const) {
    stream = { ...stream, per_second: rate, left: rate * 100n };
    await look();
    await settled();
    assert.equal(part("state").textContent.split(" a second")[0], `${text} XLM`);
    assert.equal(part("coming").textContent, "0.0005 XLM on its way to Stellar");
  }
  [stream, unpaid, stellar] = [{ ...stream, per_second: TOKEN, paid: 0n }, 0n, Promise.resolve()];
});

test("a link to a stream of an earlier session, or to none, or a damaged one says so", async () => {
  const earlier = "This link is from an earlier session.", damaged = "This link is damaged. Ask for it again.";
  // Its contract was replaced, and another one counts from one again.
  for (const [search, says] of [["?stream=2-7-CHOMEOFS", earlier], ["?stream=1-7-CBEFORE1", earlier], ["?stream=1-7", earlier], ["?stream=1-7-CHOMEOFS.", damaged], ["?stream=1-7-", damaged], ["?stream=", damaged], ["?stream=1-99-CHOMEOFS", "There's no such stream on this session."]] as const) {
    parts.clear();
    Object.assign(location, { search });
    await import(`./main.ts${search}` as string);
    await settled();
    assert.equal(part("state").textContent, says);
    Object.assign(part("rate"), { value: "1" });
    Object.assign(part("time"), { value: "3" });
    frame();
    assert.equal(part("rest").textContent, "0.0000", "what the hidden form would cost is nobody's");
    assert.equal(part("open").hidden, true);
  }
});

test("of a stream that is over, payouts that the session no longer has are told as such, and not as one", async () => {
  const before = stream;
  const began = Date.now() - 100_000;
  stream = { ...stream, over: true, ends: at(0), time: 100_000_000_000n, left: 0n, owed: 0n, paid: 60n * TOKEN };
  for (const [i, [found, oldest, rows]] of ([
    [[3n, 2n], undefined, ["55 XLM", "3 XLM", "2 XLM"]],
    // Older blocks are gone, but none since it began.
    [[3n, 2n], began, ["55 XLM", "3 XLM", "2 XLM"]],
    [[3n, 2n], began + 1, ["3 XLM", "2 XLM", "55 XLM in earlier payouts or at the end"]],
    [[9n, 8n, 7n, 6n, 5n, 4n, 3n], began + 1, ["9 XLM", "8 XLM", "7 XLM", "36 XLM in earlier payouts or at the end"]],
  ] as [bigint[], number | undefined, string[]][]).entries()) {
    parts.clear();
    [collected, oldestAt] = [found.map((amount) => amount * TOKEN), oldest];
    let shown: string[] = [];
    part("payouts").replaceChildren = (...those: Part[]) => { shown = those.map(({ textContent }) => textContent); };
    Object.assign(location, { search: "?stream=1-9-CHOMEOFS" });
    await import(`./main.ts?over${i}` as string);
    await settled();
    assert.deepEqual(shown, rows);
  }
  [stream, collected, oldestAt] = [before, [], undefined];
});
