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
    return { json: async () => ({ rounds: "C1", network }) };
  },
});
mock.module("./rounds.ts", { namedExports: { rowOf: () => [], sumOf: () => "the sum", readRounds: async (...from: unknown[]) => (asked.push(from), []) } });

test("the rounds are read from Stellar while the session is away", async () => {
  await import("./about.ts");
  assert.deepEqual(asked, [[network, "C1"]]);
  assert.deepEqual([page.rounds.hidden, page.sum.textContent], [false, "the sum"]);
  assert.equal(page.keeper.href, "https://testnet.stellarindex.io/contracts/C1");
});
