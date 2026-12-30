import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import type { Flyby } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { Keypair } from "@stellar/stellar-sdk";
import { Buyer } from "./buyer.ts";
import { contractAt, memory, NET } from "./chain.ts";
import { livePrice } from "./price.ts";

/** A budget that sells, and that nobody can look at right after. */
class Unseen extends Buyer {
  constructor() {
    super(NET, contractAt(1), Keypair.random(), memory());
  }
  override async buy(...[, , take]: Parameters<Buyer["buy"]>) {
    const bought = { id: "one", answer: Buffer.from(""), amount: 100_000n };
    await take(bought);
    return bought;
  }
  override async look(): Promise<never> {
    throw new Error("No answer");
  }
}

test("a purchase and a task that are done don't end as failures because nobody can tell what is left", async () => {
  mock.module("./buyer.ts", { namedExports: { alone: () => {}, Buyer: Unseen, inFolder: memory } });
  mock.module("./mind.ts", { namedExports: { served: () => {}, work: async () => "Done" } });
  mock.module("../../saved.ts", { namedExports: { load: () => ({ secret: Keypair.random().secret() }) } });
  const said: string[] = [], { argv } = process;
  for (const how of ["log", "error"] as const) mock.method(console, how, (text: string) => said.push(text));
  try {
    for (const [program, ...more] of [["buy.ts"], ["agent.ts", "--model", "any", "--at", "http://127.0.0.1:1/v1", "--task", "Buy"]] as const) {
      said.length = 0;
      process.argv = [argv[0]!, program, contractAt(1), "http://127.0.0.1:1/price", ...more];
      await import(`./${program}`);
      assert.deepEqual([process.exitCode, said.at(-1)], [undefined, "Stellar doesn't say what is left in the budget: No answer"]);
    }
  } finally {
    process.argv = argv;
    process.exitCode = undefined;
  }
});

test("a second program with the same payments buys nothing until the first has ended, however that ends", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "flyby-alone-"));
  t.after(() => rmSync(folder, { recursive: true }));
  const program = (then: string) => {
    const code = `import { alone } from ${JSON.stringify(new URL("./buyer.ts", import.meta.url).href)};
      try { alone(${JSON.stringify(folder)}); console.log("alone"); } catch (e) { console.log(e.message); }
      ${then}`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["pipe", "pipe", "ignore"] });
    t.after(() => child.kill("SIGKILL"));
    return { child, says: once(child.stdout, "data").then(([line]) => String(line).trim()) };
  };
  const first = program("process.stdin.resume();");
  assert.equal(await first.says, "alone");
  assert.match(await program("").says, /^Nothing was bought: another program/);
  first.child.kill("SIGKILL");
  await once(first.child, "exit");
  assert.equal(await program("").says, "alone");
});

test("the shop sells the live price also if the session doesn't list its newest block yet, but never an old one", async (t) => {
  const at = 1_800_000_000_000_000_000n;
  t.mock.method(FlybyFeed.v0_1.quote, "view", (async () => ({ value: { price: 6_000_000_000_000n, at } })) as never);
  let clock = 0;
  t.mock.method(performance, "now", () => clock);
  /** Asks at a time so long after the price was made, by a block that comes so much later with the second answer. */
  const ask = (age: number, late: number) => {
    const heights: bigint[] = [];
    const getBlockByHeight = async ({ blockHeight }: { blockHeight: bigint }) => {
      if (heights.push(blockHeight) > 1) return { blockTimepoint: at + BigInt(age) * 1_000_000n };
      clock += late;
      return null;
    };
    const flyby = { client: { getChainTip: async () => ({ blockHeight: 5n }), getBlockByHeight }, status: { feeds: [{ engine: "1".repeat(32) }] } };
    return livePrice(flyby as unknown as Flyby).finally(() => assert.deepEqual(heights, [4n, 4n]));
  };
  assert.deepEqual(JSON.parse(await ask(9_900, 100)), { pair: "BTC/USD", price: 60_000, at: "2027-01-15T08:00:00.000Z" });
  for (const [age, late] of [[10_001, 0], [9_900, 1900]] as const) await assert.rejects(ask(age, late), { message: "The session has no live price" });
});
