import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { sessionClock } from "../../clock.ts";
import { body, dialog, Element, press, turns } from "../../pretend.page.ts";
import { localStorage } from "../../pretend.ts";
import { startSignIn } from "../../signin.ts";
import { roundNow, seated, takes, tappedBefore } from "./seat.ts";
import { closes } from "./table.ts";

const local = { rpcUrl: "", passphrase: "Standalone Network ; February 2017", friendbot: "" };
const button = new Element();
const signIn = startSignIn({ app: "roulette", name: "Roulette", line: "", network: async () => local, button: button as never });
const said: string[] = [];
const none = () => {};
const say = (text: string) => void said.push(text);
const tap = { spot: 17, chip: 5, round: 8 };
/** Bets are open on this round. */
const open = (round: number) => async (of: number) => of === round;
afterEach(() => body.replaceChildren());

test("one who closes the dialog bets nothing, and leaves nothing behind", async () => {
  const closed = seated(signIn, tap, open(8), say);
  await press("Close");
  assert.equal(await closed, false);
  assert.deepEqual(Object.keys(localStorage), []);
});

test("a chip goes down after the sign-in if its round still takes bets, and in the next one only after another tap", async () => {
  const later = seated(signIn, tap, open(9), say);
  await turns();
  await press("Use a Test Account");
  assert.equal(await later, false);
  assert.match(said.pop()!, /^You're logged in, but bets on that round have closed\. Tap number 17 again/);
  assert.equal(await seated(signIn, tap, open(8), say), true);
  assert.equal(dialog(), undefined);
});

test("a chip from before the page started over goes down in its own round only, however long the money takes", async () => {
  const picked: number[] = [];
  const pick = ({ spot }: { spot: number }) => void picked.push(spot);
  let round = 8;
  let arrive = () => {};
  const page = (wanted?: object) => ({
    wanted: () => wanted && JSON.stringify(wanted),
    need: () => new Promise<never>((done, fail) => { arrive = () => done({} as never); close = () => fail(new Error("closed")); }),
  });
  let close = () => {};
  const isOpen = async (of: number) => of === round;
  const before = tappedBefore(page(tap), isOpen, say, pick);
  assert.deepEqual(picked, [17], "at once");
  arrive();
  assert.deepEqual(await before, tap);
  assert.deepEqual(said, []);
  const late = tappedBefore(page(tap), isOpen, say, pick);
  round = 9;
  arrive();
  assert.equal(await late, undefined);
  assert.match(said.pop()!, /Tap number 17 again/);
  const shut = tappedBefore(page(tap), isOpen, say, pick);
  close();
  assert.equal(await shut, undefined);
  assert.equal(await tappedBefore(page(), isOpen, say, pick), undefined);
  assert.deepEqual(said, []);
});

test("a round is told by the session's clock, also right after the page opened on a device whose own is off", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: closes(8) + 60_000 });
  const clock = sessionClock();
  const [isTaken, round] = [takes(clock, 8), roundNow(clock, none)];
  await turns();
  clock.heard(BigInt(closes(8) - 5000) * 1_000_000n);
  assert.deepEqual([await isTaken, await round, await takes(clock, 9)], [true, 8, false]);
});

test("while no price comes, the device's clock has to do after a few seconds", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: closes(8) - 5000 });
  const clock = sessionClock();
  const tap = roundNow(clock, say), more = [roundNow(clock, say), roundNow(clock, say)];
  await turns();
  assert.deepEqual(said.splice(0), ["One moment, the table is checking the time."]);
  assert.deepEqual(await Promise.all(more), [undefined, undefined], "three taps, one chip");
  t.mock.timers.tick(3000);
  assert.equal(await tap, 8);
  assert.deepEqual(said.splice(0), [""]);
  // Nothing waits a second time.
  assert.deepEqual([await takes(clock, 8), await roundNow(clock, say), said], [true, 8, []]);
});
