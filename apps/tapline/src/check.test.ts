import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { mock, test } from "node:test";
import { type Checked, comparedOf, saysOf } from "./proof.ts";

const START = 340_000_000 * 5;
const COMMIT = { tx: "ab".repeat(32), ledger: 7, from: START - 30, until: START + 40, hash: "cd".repeat(32), isSame: false, isOld: false };
/** All five prices are gone, though Stellar has a hash of them. */
const GONE: Checked = { bars: Array.from({ length: 5 }, (_, i) => ({ second: START + i, low: 0n, high: 0n })), end: undefined, commits: [COMMIT], isWhole: true, isSoon: false, isPast: false };

let found = GONE;
const app = "1".repeat(32);
const engine = { config: { view: async () => ({ value: { feed: new Uint8Array(32) } }) } };
mock.module("@flyby/sdk", { namedExports: { engineAddress: () => new Uint8Array(32), openFlyby: async () => ({ client: {}, status: { network: { passphrase: "Test" } } }) } });
const watched: unknown[] = [];
// The real one looks for as long as the page is open.
mock.module("../../moved.ts", { namedExports: { startOver: (...one: unknown[]) => void watched.push(one) } });
mock.module("./totals.ts", { namedExports: { homeOf: async () => "C".repeat(56), look: async () => ({}), rowsOf: () => [] } });
mock.module("./tapline.ts", { namedExports: { Tapline: { v0_1: engine } } });
mock.module("./proof.ts", { namedExports: { check: async () => found, comparedOf, saysOf } });
registerHooks({ load: (url, context, next) => (url.endsWith(".css") ? { format: "module", source: "", shortCircuit: true } : next(url, context)) });
mock.module("./chrome.ts", { namedExports: { GATEWAY: "", hubLink() {}, loadStatus: async () => { throw new Error("none"); }, startChrome() {}, stellarLink() {} } });

const DIFFER = /not the ones that went to Stellar: the hashes differ/;

test("the page tells of prices that are gone though Stellar has their hash, and of the transaction that has it", async (t) => {
  const elements: Record<string, { textContent: string; children: unknown[] }> = {};
  const element = () => ({
    textContent: "", hidden: false, children: [] as unknown[],
    append(...all: { textContent?: string }[]) { this.textContent += all.map((one) => one.textContent ?? one).join(""); },
    replaceChildren(...all: unknown[]) { this.children = all; },
    closest: () => ({ hidden: false }),
  });
  const $ = (id: string) => (elements[id] ??= element());
  t.mock.method(globalThis, "fetch", async () => Response.json({ app }));
  Object.assign(globalThis, {
    document: { getElementById: $, createElement: element, querySelectorAll: () => [] },
    location: { search: `?market=${app}&column=${START / 5}&row=6000&height=1000000000&end=won` },
  });
  await import("./fair-page.ts");
  for (let i = 0; i < 100 && !elements["c-commits"]; i++) await new Promise((done) => setTimeout(done, 10));
  assert.match($("c-says").textContent, DIFFER);
  assert.match((elements["c-commits"]!.children[0] as { textContent: string }).textContent, /^Transaction abababab…abab .* give another one\.$/);
  assert.equal($("c-bars").children.length, 5);
  assert.deepEqual(watched, [["/market.json", app], ["/market-xlm.json", app]], "it starts over with the next session");
});

test("so does the check from a terminal, and it fails", async (t) => {
  const lines: string[] = [];
  t.mock.method(console, "log", (line: string) => void lines.push(line));
  const exit = t.mock.method(process, "exit", (() => {}) as never);
  const { argv } = process;
  t.after(() => (process.argv = argv));
  process.argv = ["node", "check.ts", String(START / 5), "6000", "1000000000", "btc", "http://session", app];
  await import("../keeper/check.ts");
  assert.match(lines.at(-1)!, DIFFER);
  assert.ok(lines.some((line) => line.includes(COMMIT.tx) && /GIVE ANOTHER ONE/.test(line)));
  assert.deepEqual(exit.mock.calls[0]!.arguments, [1]);
});

test("a touched square that paid its stake is explained, and any other difference is told as one", () => {
  assert.equal(comparedOf("A", "won", "won"), "By these prices, A was touched, as the board said.");
  assert.equal(comparedOf("A", "won"), "By these prices, A was touched.");
  assert.equal(comparedOf("A", "won", "lost"), "By these prices, A was touched, but the board said missed.");
  assert.equal(comparedOf("A", "lost", "back"), "By these prices, A was missed, but the board said returned.");
  assert.match(comparedOf("A", "won", "back"), /^By these prices, A was touched, and the board said that the stake came back\. That's what a touch pays at 1x/);
});

test("a check says why there is nothing to compare only if that is so", () => {
  const says = (what: Partial<Checked>) => saysOf({ ...GONE, ...what });
  const [same, old] = [{ ...COMMIT, isSame: true }, { ...COMMIT, isOld: true }];
  assert.match(says({ commits: [], isWhole: false, isPast: true }), /keeps prices for a week, and these five seconds are older/);
  assert.match(says({ commits: [old], isPast: true }), /these five seconds are older/);
  assert.match(says({ commits: [], isWhole: false }), /^The session has no prices of these five seconds\. Stellar has no hash/);
  assert.match(says({ commits: [], isWhole: false, isSoon: true }), /has no prices .* isn't on Stellar yet/);
  assert.match(says({ end: "lost" }), DIFFER);
  assert.match(says({ end: "lost", commits: [old] }), /too old to check/);
  assert.match(says({ end: "lost", commits: [same] }), /it is the same/);
  assert.match(says({ end: "lost", commits: [], isWhole: false, isSoon: true }), /^Not all of them are on Stellar yet/);
  assert.match(says({ end: "lost", commits: [], isWhole: false }), /^Stellar has no hash of all five/);
});
