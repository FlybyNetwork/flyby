import assert from "node:assert/strict";
import { register } from "node:module";
import { mock, test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { anything } from "../../pretend.ts";
import { closes, inUnits } from "./table.ts";
import "../../errors.ts";

/** What the page does ten times a second. */
let tick = () => {};
const settled = async () => { for (let i = 0; i < 30; i++) await turn(); };
Object.assign(globalThis, {
  document: anything({ hidden: false }), window: globalThis, setInterval: (then: () => void) => (tick = then, 0), addEventListener() {}, matchMedia: () => anything({ matches: false }),
  ResizeObserver: class { observe() {} }, requestAnimationFrame: () => 0, scrollY: 0, innerWidth: 1000,
});
register("data:text/javascript,export const load = (url, context, next) => url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : next(url, context)");
/** Their first dollars are here, and the dialog closes. */
let arrive = () => {};
let pick: (chip: number) => void;
let [at, isTold] = [closes(8) - 5000, true];
const saw: number[] = [];
const bets: unknown[][] = [];
mock.module("../../signin.ts", { namedExports: { NotSignedIn: Error, startSignIn: () => ({
  who: {}, onChange() {}, wanted: () => JSON.stringify({ round: 8, spot: 17, chip: 5 }), need: () => new Promise<void>((done) => { arrive = done; }),
}) } });
mock.module("../../join.ts", { namedExports: { join: async () => ({ contracts: { app: "11111111111111111111111111111111" }, flyby: {
  status: { feeds: [{ engine: "11111111111111111111111111111111" }] }, watch: () => ({ again: async () => {} }),
} }) } });
mock.module("../../clock.ts", { namedExports: { sessionClock: () => ({ isSet: true, get isTold() { return isTold; }, told: async () => {}, heard() {}, now: () => at }) } });
mock.module("./player.ts", { namedExports: { whyNot: String, Player: class {
  ready = async () => false;
  chips = { last: () => undefined };
  bet = async (...given: unknown[]) => void bets.push(given);
} } });
const buttons = await import("../../buttons.ts");
mock.module("../../buttons.ts", { namedExports: { ...buttons, choices: (_group: object, _all: object, _first: object, _name: object, take: typeof pick) => {
  pick = take;
  return () => {};
} } });
mock.module("./cash.ts", { namedExports: { startCash: () => () => {} } });
mock.module("./draw.ts", { namedExports: { startWheel: () => () => {} } });
mock.module("./grid.ts", { namedExports: { layTable: () => () => {} } });
mock.module("./look.ts", { namedExports: { startLook: () => anything({ saw: (round: number) => saw.push(round) }) } });
mock.module("./sounds.ts", { namedExports: { startSounds: () => () => {} } });

test("the chip that was tapped before the page started over goes down, also if another one is picked while the money comes", async () => {
  await import("./main.ts");
  await settled();
  pick(25);
  arrive();
  await settled();
  assert.deepEqual(bets, [[8, 17, inUnits(5)]]);
});

test("a round counts as seen open only until its bets close, and once the session told the time", () => {
  saw.length = 0;
  tick();
  at = closes(8);
  tick();
  [at, isTold] = [closes(9) - 1, false];
  tick();
  assert.deepEqual(saw, [8]);
  isTold = true;
  tick();
  assert.deepEqual(saw, [8, 9]);
});
