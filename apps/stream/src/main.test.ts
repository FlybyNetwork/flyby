import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { TOKEN } from "@flyby/sdk";
import "../../errors.ts";

/** As much of an element as the page asks of one. */
class Part {
  textContent = "";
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
const BUTTONS = ["open", "fund", "end", "close", "collect", "out"];
Object.assign(globalThis, {
  document: {
    activeElement: null, getElementById: part, createElement: () => new Part(),
    querySelectorAll: (of: string) => (of.startsWith("button[id]") ? BUTTONS.map((id) => Object.assign(part(id), { id })) : []),
  },
  requestAnimationFrame: (draw: () => void) => void frames.push(draw), setInterval() {}, matchMedia: () => ({ matches: false }),
});

const at = (seconds: number) => BigInt(Math.round((Date.now() / 1000 + seconds) * 1000)) * 1_000_000n;
/** As it stands on the session: ten seconds of 1 XLM each were earned. */
let stream = { per_second: TOKEN, since: at(-10), ends: at(100), time: 0n, left: 110n * TOKEN, owed: 0n, paid: 0n, over: false };
let collects = 0;
let [place, put] = [{ id: 1n, session: 2n }, 0n];
/** Holds up what is read after a payout. */
let read = Promise.resolve();
mock.module("./payer.ts", { namedExports: {
  START: 100, LONGEST: 100, earned: ({ owed, paid, since, per_second }: typeof stream) => paid + owed + (per_second * (at(0) - since)) / 1_000_000_000n,
  Payer: class {
    get place() { return place; }
    get put() { return put; }
    set put(amount: bigint) { put = amount; }
    balance = async () => 5n * TOKEN;
    approved = async () => true;
    look = async () => (await read, stream);
    collect = async () => {
      collects++;
      stream = { ...stream, since: at(0), left: 100n * TOKEN, paid: 10n * TOKEN };
    };
  },
} });
let look = async () => {};
const flyby = {
  status: { network: { passphrase: "Test" }, tokens: [{ stellar: "XLM" }], feeds: [{ engine: "11111111111111111111111111111111" }] },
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
  NotSignedIn: class extends Error {}, pageOf: String,
  startSignIn: () => ({ who: { address: "ME", how: "wallet" }, wanted: () => undefined, onChange() {} }),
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
  assert.match(part("notice").textContent, /On its way/);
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
  assert.deepEqual(seen(), ["", "Returned", "110.0000", "on Stellar"]);
  [place, put] = [{ id: 3n, session: 4n }, 0n];
  await look();
  assert.deepEqual(seen(), ["It never started, as no money was put in.", "Paid in", "0.0000", ""]);
  assert.equal(part("back").hidden, true);
});
