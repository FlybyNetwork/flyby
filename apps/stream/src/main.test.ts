import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { TOKEN, toEngine } from "@flyby/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import "../../errors.ts";

/** As much of an element as the page asks of one. */
class Part {
  textContent = "";
  href = "";
  innerHTML = "";
  value = "";
  hidden = false;
  disabled = false;
  ariaDisabled = "false";
  children: Part[] = [];
  style = { setProperty() {} };
  classList = { toggle() {} };
  pressed: ((e: object) => unknown)[] = [];
  addEventListener(kind: string, heard: (e: object) => unknown) {
    if (kind === "click") this.pressed.push(heard);
  }
  press() { for (const heard of this.pressed) void heard({ isTrusted: true, preventDefault() {} }); }
  checkVisibility = () => true;
  replaceChildren() {}
  focus() {}
}
const parts = new Map<string, Part>();
const part = (id: string) => parts.get(id) ?? parts.set(id, new Part()).get(id)!;
const frames: (() => void)[] = [];
const BUTTONS = ["open", "fund", "pause", "end", "close", "collect", "out", "copy"];
Object.assign(globalThis, {
  document: {
    activeElement: null, getElementById: part, createElement: () => new Part(),
    querySelectorAll: (of: string) => (of.startsWith("button[id]") ? BUTTONS.map((id) => Object.assign(part(id), { id })) : []),
  },
  location: { search: "", origin: "https://stream.test", pathname: "/" },
  requestAnimationFrame: (draw: () => void) => void frames.push(draw), setInterval() {}, matchMedia: () => ({ matches: false }),
});

const at = (seconds: number) => BigInt(Math.round((Date.now() / 1000 + seconds) * 1000)) * 1_000_000n;
const [payer, worker] = [Keypair.random().publicKey(), Keypair.random().publicKey()];
/** The key of the browser that put the money in, and that of this one. */
const [from, elsewhere] = [new Uint8Array(32).fill(1), new Uint8Array(32).fill(2)];
/** As it stands on the session: ten seconds of 1 XLM each were earned. */
let stream = { payer: toEngine(payer), to: toEngine(worker), from, paused: null as bigint | null, per_second: TOKEN, since: at(-10), ends: at(100), time: 0n, left: 110n * TOKEN, owed: 0n, paid: 0n, over: false };
let collects = 0;
const did: string[] = [];
let [place, put] = [{ id: 1n, session: 2n } as { id: bigint; session: bigint } | undefined, 0n];
/** The stream that this account opened in another browser. */
let there: typeof place;
/** Holds up Stellar's payment. */
let stellar = Promise.resolve();
/** Holds up what is read after a payout. */
let read = Promise.resolve();
mock.module("./payer.ts", { namedExports: {
  START: 100, LONGEST: 100, earned: ({ owed, paid, since, per_second }: typeof stream) => paid + owed + (per_second * (at(0) - since)) / 1_000_000_000n,
  Payer: class {
    get place() { return place; }
    get put() { return put; }
    set put(amount: bigint) { put = amount; }
    address = from;
    landed = async (_id: bigint, to: string) => (assert.equal(to, worker), stellar);
    find = async () => { place ??= there; };
    prepare = async () => void did.push("prepare");
    pause = async (id: bigint, paused: boolean) => {
      did.push(`${paused ? "pause" : "go on"} ${id}`);
      stream = { ...stream, paused: paused ? at(0) : null };
    };
    balance = async () => 5n * TOKEN;
    approved = async () => true;
    look = async (id: bigint) => (await read, id === 99n ? undefined : stream);
    collect = async (id: bigint) => {
      did.push(`collect ${id}`);
      collects++;
      stream = { ...stream, since: at(0), left: 100n * TOKEN, paid: 10n * TOKEN };
    };
  },
} });
let look = async () => {};
/** Told that somebody signed in. */
const told: (() => void)[] = [];
const flyby = {
  status: { operator: 1, network: { passphrase: "Test" }, tokens: [{ stellar: "XLM" }], feeds: [{ engine: "11111111111111111111111111111111" }] },
  watch: ({ read, show }: { read(): Promise<unknown>; show(now: unknown): void }) => {
    const again = async () => show(await read());
    void again();
    look = again;
    return { again };
  },
};
mock.module("../../join.ts", { namedExports: { join: async () => ({ flyby, contracts: { app: "11111111111111111111111111111111" } }) } });
mock.module("../../clock.ts", { namedExports: { sessionClock: () => ({ now: Date.now, heard() {} }) } });
mock.module("../../past.ts", { namedExports: { past: async () => [] } });
mock.module("../../signin.ts", { namedExports: {
  NotSignedIn: class extends Error {}, pageOf: (address: string) => `see ${address}`,
  startSignIn: () => ({ who: { address: "ME", how: "wallet" }, wanted: () => undefined, onChange: (tell: () => void) => void told.push(tell) }),
} });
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
  await look();
  await settled();
  assert.deepEqual([part("paid").textContent, part("coming").hidden, part("coming").textContent], ["10", false, "20 XLM on its way to Stellar"]);
  pay();
  await settled();
  assert.deepEqual([part("paid").textContent, part("coming").hidden], ["30", true]);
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
  assert.equal(part("theirs").href, `see ${worker}`);
});

test("a pause stops the count and the coins at once, and says how long this press took", async () => {
  assert.deepEqual([part("pause").textContent, part("pause").hidden], ["Pause", false]);
  part("pause").press();
  await settled();
  assert.deepEqual([did.at(-1), part("pause").textContent, part("how").textContent], ["pause 2", "Go on", "earned, paused"]);
  assert.match(part("state").textContent, /^Paused\. It still ends in \d+ s$/);
  assert.match(part("took").textContent, /^The session had it 0\.\d\d s after your press\./);
  part("pause").press();
  await settled();
  assert.deepEqual([did.at(-1), part("pause").textContent, part("how").textContent], ["go on 2", "Pause", "earned"]);
  // The browser that opened it elsewhere put the money in, and only that one can.
  stream = { ...stream, from: elsewhere };
  await look();
  assert.deepEqual([part("pause").hidden, part("end").hidden], [true, false]);
  stream = { ...stream, from };
});

test("a stream that this account opened in another browser is there after the sign-in, and can be ended", async () => {
  [place, there] = [undefined, { id: 5n, session: 7n }];
  await look();
  assert.equal(part("end").hidden, true);
  for (const tell of told) tell();
  await settled();
  assert.deepEqual([part("end").hidden, part("open").hidden, part("link").href], [false, true, "https://stream.test/?stream=1-7"]);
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
  [place, put] = [{ id: 3n, session: 4n }, 0n];
  await look();
  assert.deepEqual(seen(), ["It never started, as no money was put in.", "Paid in", "0.0000", ""]);
  assert.equal(part("back").hidden, true);
});

test("whoever is paid sees it with the link alone, takes the money out, and sees a pause at once", async () => {
  parts.clear();
  Object.assign(location, { search: "?stream=1-7" });
  stream = { ...stream, since: at(-10), ends: at(100), left: 110n * TOKEN, owed: 0n, paid: 0n, over: false, paused: null };
  await import("./main.ts?worker" as string);
  await settled();
  const hidden = () => ["account", "balance", "open", "fund", "pause", "end", "hand", "collect"].filter((id) => !part(id).hidden);
  assert.deepEqual(hidden(), ["collect"]);
  assert.deepEqual([part("payer").textContent, part("worker").textContent], [`${payer.slice(0, 4)}…${payer.slice(-4)} pays`, "You earn"]);
  stream = { ...stream, paused: at(0), owed: 10n * TOKEN, left: 100n * TOKEN };
  await look();
  assert.match(part("state").textContent, /^Paused by the payer\. /);
  did.length = 0;
  part("collect").press();
  await settled();
  assert.deepEqual(did, ["prepare", "collect 7"]);
});

test("a link to a stream of an earlier session, or to none, says so", async () => {
  for (const search of ["?stream=2-7", "?stream=1-99"]) {
    parts.clear();
    Object.assign(location, { search });
    await import(`./main.ts${search}` as string);
    await settled();
    assert.match(part("state").textContent, /no such stream on this session/);
    assert.equal(part("open").hidden, true);
  }
});
