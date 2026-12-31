import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { buttonsOf } from "../../pretend.buttons.ts";

class Part {
  textContent = "";
  disabled = true;
  style: Record<string, string> = {};
  click = () => {};
  addEventListener(_: string, heard: () => void) { this.click = heard; }
}
const parts = new Map<string, Part>();
const part = (id: string) => parts.get(id) ?? parts.set(id, new Part()).get(id)!;
const press = (id: string) => { assert(buttonsOf("board").includes(id)); part(id).click(); };
const timers: { then: () => void; ms: number }[] = [];
let time = 0;
Object.assign(globalThis, {
  document: { getElementById: part },
  setTimeout: (then: () => void, ms: number) => void timers.push({ then, ms }),
  setInterval: (then: () => void) => { tick = then; },
});
let tick = () => {};
mock.method(performance, "now", () => time);

/** The locks that Stellar knows of, and what the session has, by the lock's number. */
let locked: bigint | undefined;
let [isDown, isMute, operator] = [false, true, 3];
const here = new Map<bigint, object>();
const asked: (bigint | undefined)[] = [];
const calls: { delegation: bigint; round: bigint; blue: boolean }[] = [];
let saved = { red: 1, blue: 1, even: 0 };
let [funds, refuses] = [0, ""];
let faucet: Promise<void> | undefined;
/** Until then the browser doesn't keep the player's keys. */
const room = Promise.withResolvers<void>();
let wallets = 0;
let answers = Promise.withResolvers<void>();
let shown: () => Promise<void> = async () => {};
/** Of the wait for Stellar that is on: asks once more, or gives up. */
let poll: { again: () => Promise<boolean>; giveUp: () => void } | undefined;
const board = (more: object) => ({ round: 1n, red: 0n, blue: 0n, red_rounds: 0n, blue_rounds: 0n, ms_left: null, lead: 25n, ...more });

mock.module("@flyby/sdk", { namedExports: {
  engineAddress: (at: string) => at,
  gas: () => 0n,
  needsTokens: (e: Error) => e.message === "Too few tokens",
  readOptions: () => ({}),
  run: async (_: unknown, call: (typeof calls)[number]) => {
    calls.push(call);
    await answers.promise;
    if (refuses) throw new Error(refuses);
  },
  until: (_: number, met: () => Promise<boolean>) => new Promise<void>((done, fail) => {
    const again = async () => {
      const isMet = await met().catch(() => false);
      if (isMet) done();
      return isMet;
    };
    poll = { again, giveUp: () => fail(new Error("This is taking longer than it should")) };
    void again();
  }),
} });
mock.module("../../join.ts", { namedExports: { join: async () => ({ contracts: { app: "APP", home: "HOME" }, flyby: {
  status: { operator: 3 }, client: {},
  wallet: () => { wallets++; return { account: { address: "ME" } }; },
  watch: ({ read, show }: { read: () => Promise<unknown>; show: (state: unknown) => void }) => {
    shown = async () => show(await read());
    void shown();
    return { again: () => shown() };
  },
} }) } });
mock.module("@flyby/sdk/bindings/stellar/board/index.js", { namedExports: { Client: class { rounds = async () => { if (isMute) throw new Error("fetch failed"); return { result: { unwrap: () => saved } }; }; } } });
mock.module("./board.ts", { namedExports: { Board: { v0_1: {
  board: { view: async ({ args }: { args: { delegation: bigint } }) => ({ value: here.get(args.delegation) ?? null }) },
  press: { invocation: (_: unknown, __: unknown, args: object) => args },
} } } });
mock.module("../../buttons.ts", { namedExports: { $: part, able: (button: Part, can: boolean) => { button.disabled = !can; }, whyNot: (e: Error) => e.message } });
mock.module("../../lent.ts", { namedExports: {
  keysFor: async (_: string, say: (why: string) => void) => {
    say("No room for the keys");
    await room.promise;
    return { player: new Uint8Array(32) };
  },
  recordOf: async () => {
    asked.push(locked);
    if (isDown) throw new Error("fetch failed");
    return locked && { delegation: locked, operator };
  },
} });
mock.module("../../storage.ts", { namedExports: { fund: async () => { funds++; await faucet; if (refuses) throw new Error("The faucet is empty"); } } });

const text = (id: string) => part(id).textContent;
const settle = async () => { for (let i = 0; i < 20; i++) await turn(); };
/** Lets the wait before the next look at Stellar pass. */
const wait = async () => { assert.deepEqual(timers.map(({ ms }) => ms), [3000]); timers.pop()!.then(); await settle(); };

await import("./main.ts");
await settle();

test("a page that opens before the board is there finds it once it is", async () => {
  assert.equal(part("red").disabled, true);
  assert.deepEqual(asked, [undefined]);
  // What is saved needs no session, and is asked for until Stellar answers.
  const first = poll;
  poll!.giveUp();
  await settle();
  assert.notEqual(poll, first);
  isMute = false;
  assert.equal(await poll!.again(), true);
  assert.equal(text("saved"), "Red 1, Blue 1");
  // Stellar has the lock some seconds before the session has the board.
  locked = 7n;
  saved = { red: 2, blue: 1, even: 0 };
  await wait();
  assert.equal(part("red").disabled, true);
  assert.equal(text("saved"), "Red 2, Blue 1", "also before the session has the board");
  here.set(7n, board({ red_rounds: 2n, blue_rounds: 1n, round: 4n }));
  await wait();
  assert.deepEqual(asked, [undefined, 7n, 7n]);
  assert.equal(part("red").disabled, false);
  assert.deepEqual([text("lead"), text("round"), text("won"), text("saved")], ["25", "4", "Red 2, Blue 1", "Red 2, Blue 1"]);
  assert.equal(timers.length, 0);
  assert.equal(funds, 0);
});

test("presses go out at once, five at a time, and for the round that is shown", async () => {
  for (let i = 0; i < 7; i++) press(i % 2 ? "blue" : "red");
  await settle();
  assert.deepEqual([calls.length, funds, text("notice")], [0, 0, "No room for the keys"]);
  room.resolve();
  await settle();
  assert.equal(wallets, 1);
  assert.deepEqual(calls, [false, true, false, true, false].map((blue) => ({ delegation: 7n, round: 4n, blue })));
  assert.equal(funds, 1);
  here.set(7n, board({ red_rounds: 2n, blue_rounds: 1n, round: 4n, red: 3n, blue: 2n, ms_left: 29_500n }));
  answers.resolve();
  await settle();
  assert.equal(text("notice"), "");
  assert.deepEqual([text("reds"), text("blues"), part("mark").style.left], ["3", "2", "48%"]);
  time += 10_000;
  tick();
  assert.equal(text("time"), "ends in 20 s");
  press("blue");
  await settle();
  assert.equal(calls.length, 6);
});

test("a round that ended is called saved only once Stellar has it", async () => {
  here.set(7n, board({ red_rounds: 3n, blue_rounds: 1n, round: 5n }));
  await shown();
  assert.equal(text("time"), "", "with the round that ended, not a moment later");
  await settle();
  assert.equal(text("notice"), "Red won round 4.");
  assert.equal(text("saved"), "Red 2, Blue 1. Round 4 isn't there yet");
  here.set(7n, board({ red_rounds: 3n, blue_rounds: 1n, round: 6n }));
  await shown();
  assert.equal(text("notice"), "Nobody won round 5.");
  saved = { red: 3, blue: 1, even: 0 };
  assert.equal(await poll!.again(), false);
  // It may take Stellar longer than one wait.
  const first = poll;
  poll!.giveUp();
  await settle();
  assert.notEqual(poll, first);
  // One commit has all that came before it.
  saved = { red: 3, blue: 1, even: 1 };
  assert.equal(await poll!.again(), true);
  assert.equal(text("saved"), "Red 3, Blue 1");
});

test("a page that missed some rounds names no winner", async () => {
  here.set(7n, board({ red_rounds: 4n, blue_rounds: 2n, round: 8n }));
  await shown();
  assert.deepEqual([text("won"), text("notice")], ["Red 4, Blue 2", ""]);
  saved = { red: 4, blue: 2, even: 1 };
  await poll!.again();
});

test("a board that went home and came back is found under its new number", async () => {
  here.set(7n, board({ red_rounds: 4n, blue_rounds: 2n, round: 8n, ms_left: 20_000n }));
  await shown();
  assert.equal(text("time"), "ends in 20 s");
  here.delete(7n);
  await shown();
  assert.equal(text("time"), "");
  await shown();
  assert.equal(part("blue").disabled, true);
  assert.match(text("notice"), /isn't on the session now/);
  assert.deepEqual([text("round"), text("reds"), text("won")], ["–", "–", "–"]);
  press("blue");
  assert.equal(calls.length, 6);
  await wait();
  locked = 8n;
  here.set(8n, board({ red_rounds: 4n, blue_rounds: 2n, round: 8n }));
  await wait();
  assert.equal(part("blue").disabled, false);
  press("blue");
  await settle();
  assert.equal(calls.at(-1)!.delegation, 8n);
});

test("what the owner took back on Stellar isn't said to be on its way, and a silent Stellar isn't a board that has gone", async () => {
  here.set(8n, board({ red_rounds: 5n, blue_rounds: 2n, round: 9n }));
  await shown();
  await settle();
  assert.equal(text("saved"), "Red 4, Blue 2. Round 8 isn't there yet");
  here.clear();
  locked = undefined;
  isDown = true;
  await shown();
  await wait();
  assert.match(text("notice"), /^Stellar doesn't answer/);
  assert.match(text("saved"), /isn't there yet$/);
  isDown = false;
  await wait();
  assert.match(text("notice"), /isn't on the session now/);
  assert.equal(await poll!.again(), true);
  assert.equal(text("saved"), "Red 4, Blue 2");
  // One that ended as the board went home.
  saved = { red: 4, blue: 3, even: 1 };
  await wait();
  assert.equal(text("saved"), "Red 4, Blue 3");
  locked = 9n;
  here.set(9n, board({ red_rounds: 4n, blue_rounds: 2n, round: 8n }));
  await wait();
  assert.equal(part("blue").disabled, false);
});

test("a board that another session has is said to be there", async () => {
  here.clear();
  operator = 4;
  locked = 10n;
  await shown();
  await wait();
  assert.match(text("notice"), /^Another session has the board now/);
  operator = 3;
  here.set(10n, board({ red_rounds: 4n, blue_rounds: 3n, round: 9n }));
  await wait();
  assert.equal(part("red").disabled, false);
});

test("a look that is still under way takes no board off the page that came meanwhile", async () => {
  const its = here.get(10n)!;
  here.clear();
  await shown();
  // Somebody else's press tells the page.
  here.set(10n, its);
  await shown();
  assert.equal(part("red").disabled, false);
  const before = asked.length;
  [isDown, locked] = [true, undefined];
  await wait();
  await shown();
  assert.deepEqual([part("red").disabled, timers.length, asked.length], [false, 0, before]);
  assert.match(text("notice"), /^Press for a side/);
  // Nor one that had asked already.
  isDown = false;
  here.clear();
  await shown();
  timers.pop()!.then();
  here.set(10n, its);
  await shown();
  await settle();
  assert.deepEqual([part("red").disabled, timers.length], [false, 0]);
  locked = 10n;
});

test("a press that fails says why, and the next one tries again", async () => {
  refuses = "No";
  answers = Promise.withResolvers<void>();
  answers.resolve();
  press("red");
  await settle();
  assert.equal(text("notice"), "No");
  refuses = "Too few tokens";
  press("red");
  await settle();
  assert.equal(funds, 1);
  refuses = "";
  press("red");
  await settle();
  assert.deepEqual([calls.length, funds, text("notice")], [10, 2, ""]);
});

test("a press that waits for the faucet counts in the round that is on by then", async () => {
  refuses = "Too few tokens";
  press("red");
  await settle();
  refuses = "";
  let gives = () => {};
  faucet = new Promise((done) => { gives = done; });
  press("blue");
  await settle();
  here.set(10n, board({ red_rounds: 5n, blue_rounds: 3n, round: 10n }));
  await shown();
  gives();
  await settle();
  assert.deepEqual(calls.at(-1), { delegation: 10n, round: 10n, blue: true });
});

test("presses that fail one after another for want of tokens ask the faucet once", async () => {
  const [first, second] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  for (const one of [first, second]) {
    answers = one;
    press("red");
    await settle();
  }
  const before = funds;
  let gives = () => {};
  faucet = new Promise((done) => { gives = done; });
  refuses = "Too few tokens";
  for (const one of [first, second]) {
    one.resolve();
    await settle();
    assert.equal(text("notice"), "Too few tokens");
    press("blue");
    await settle();
  }
  assert.equal(funds, before + 1);
  refuses = "";
  gives();
  await settle();
  assert.deepEqual([funds, text("notice")], [before + 1, ""]);
});
