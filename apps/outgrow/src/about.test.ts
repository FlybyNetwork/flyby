import assert from "node:assert/strict";
import { mock, test } from "node:test";

const network = { rpcUrl: "http://stellar", passphrase: "Test SDF Network ; September 2015", friendbot: "" };
const element = () => ({ hidden: true, title: "", href: "", textContent: "", querySelector: () => ({ replaceChildren() {} }) });
const page = { rounds: element(), keeper: element(), table: element(), sum: element() };
const asked: unknown[] = [];
Object.assign(globalThis, {
  location: { hash: "" },
  document: { getElementById: (id: keyof typeof page) => page[id] },
  fetch: async (url: string) => {
    if (url !== "/game.json") throw new Error(`${url} is away`);
    return { json: async () => ({ app: "1", rounds: "C1", network }) };
  },
});
const watched: unknown[] = [];
// The real one looks for as long as the page is open.
mock.module("../../moved.ts", { namedExports: { startOver: (...one: unknown[]) => void watched.push(one) } });
mock.module("./rounds.ts", { namedExports: { rowOf: () => [], sumOf: () => "the sum", readRounds: async (...from: unknown[]) => (asked.push(from), []) } });

test("the rounds are read from Stellar while the session is away", async () => {
  await import("./about.ts");
  assert.deepEqual(asked, [[network, "C1"]]);
  assert.deepEqual(watched, [["/game.json", "1"]], "it starts over with the next session");
  assert.deepEqual([page.rounds.hidden, page.sum.textContent], [false, "the sum"]);
  assert.equal(page.keeper.href, "https://testnet.stellarindex.io/contracts/C1");
});
