import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { NotTaken, TOKEN } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import "../../pretend.ts";

/** As much of an element as the page asks of one. */
class Part {
  textContent = "";
  innerHTML = "";
  value = "";
  hidden = false;
  disabled = false;
  ariaDisabled = "false";
  childElementCount = 0;
  children: Part[] = [];
  pressed: ((e: object) => unknown)[] = [];
  addEventListener(kind: string, heard: (e: object) => unknown) {
    if (kind === "click") this.pressed.push(heard);
  }
  press() { for (const heard of this.pressed) void heard({ isTrusted: true, preventDefault() {} }); }
  checkVisibility = () => true;
  setAttribute() {}
  append() {}
  replaceChildren() {}
  focus() {}
}
const parts = new Map<string, Part>();
const part = (id: string) => parts.get(id) ?? parts.set(id, new Part()).get(id)!;
const BUTTONS = ["out", "open", "add", "run", "end", "close"];
const [plan, live] = [new Part(), new Part()];
Object.assign(globalThis, {
  document: {
    activeElement: null, getElementById: part, createElement: () => new Part(), createElementNS: () => new Part(),
    querySelectorAll: (of: string) => (of === ".plan" ? [plan] : of === ".live" ? [live] : BUTTONS.map((id) => Object.assign(part(id), { id }))),
  },
  setInterval() {}, matchMedia: () => ({ matches: false }), requestAnimationFrame() {},
});

const engine = "11111111111111111111111111111111";
let budget: object | undefined;
let place: { session: bigint } | undefined;
const { Owner, ...owner } = await import("./owner.ts");
mock.module("./owner.ts", { namedExports: { ...owner, Owner: class {
  address = new Uint8Array(32);
  shopKey = new Uint8Array(32);
  put = 0n;
  get place() { return place; }
  balance = async () => 100n * TOKEN;
  approved = async () => true;
  prepare = async () => {};
  look = async () => budget;
  open = async () => {
    place = { session: 7n };
    budget = { left: 0n, spent: 0n, over: false, per_minute: TOKEN, full_at: 0n, ends: BigInt(Date.now() + 599_000) * 1_000_000n };
    return 7n;
  };
  fund = async () => { throw new NotTaken("Nothing was sent: the session did not answer"); };
} } });
mock.module("./shop.ts", { namedExports: { PRICE: TOKEN / 20n, newest: () => ({}), Shop: class { look = async () => {}; take = () => []; } } });
const flyby = {
  status: { network: { passphrase: "Test" }, tokens: [{ stellar: "XLM", engine }], feeds: [{ engine }] },
  balance: async () => 0n,
  wallet: () => ({ account: { address: new Uint8Array(32) } }),
  watch: ({ read, show }: { read(): Promise<unknown>; show(now: unknown): void }) => {
    const again = async () => show(await read());
    void again();
    return { again };
  },
};
mock.module("../../join.ts", { namedExports: { join: async () => ({ flyby, contracts: { app: engine } }) } });
mock.module("../../clock.ts", { namedExports: { sessionClock: () => ({ now: Date.now, heard() {} }) } });
mock.module("../../trust.ts", { namedExports: { payable: async () => {} } });
const who = { address: "ME", how: "wallet" };
mock.module("../../signin.ts", { namedExports: {
  NotSignedIn: class extends Error {}, startSignIn: () => ({ who, need: async () => who, wanted: () => undefined, onChange() {} }),
} });
const settled = async () => { for (let i = 0; i < 40; i++) await turn(); };

test("a budget that is signed but has no money yet is shown, with when it closes and a way to add some", async () => {
  mock.method(console, "warn", () => {});
  mock.method(FlybyFeed.v0_1.quote, "view", async () => ({ value: null }));
  Object.assign(part("amount"), { value: "5" });
  Object.assign(part("limit"), { value: "1" });
  Object.assign(part("time"), { value: "300" });
  await import("./main.ts");
  await settled();
  assert.deepEqual([live.hidden, plan.hidden, part("open").disabled], [true, false, false]);
  part("open").press();
  await settled();
  assert.deepEqual([live.hidden, plan.hidden, part("open").hidden], [false, true, true]);
  assert.equal(part("until").textContent, "Closes in");
  assert.match(part("ends").textContent, /^9:5\d$/);
  assert.equal(part("state").textContent, "Signed. Its time starts once you add the money. If none comes, it closes.");
  assert.match(part("notice").textContent, /nothing was sent/);
  assert.deepEqual([part("add").hidden, part("add").disabled], [false, false]);
});
