import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { document, Element, turns } from "../../pretend.page.ts";
import type { Kept } from "./kept.ts";
import type { Held } from "./proof.ts";

Object.assign(globalThis, { innerHeight: 1000 });
const elements: Record<string, Element> = {};
Object.assign(document, { getElementById: (id: string) => (elements[id] ??= Object.assign(new Element(), { hidden: id === "look", contains: () => false, scrollIntoView() {} })) });
let kept: Partial<Kept>;
let older: unknown;
let is: Held = "only";
const proofs = await import("./proof.ts");
mock.module("./proof.ts", { namedExports: { ...proofs, openProofs: () => ({
  roundAt: async (i: number, latest: { round: number }) => latest.round - i,
  prove: async (round: number, number: number) => ({ round, number, digest: "ab", value: "", all: "", is, asked: { after: 1, block: 1 }, answered: { after: 2, block: 2 }, landed: { after: 3300, block: 3 }, ledger: { after: 3000, sequence: 77 } }),
}) } });
mock.module("./kept.ts", { namedExports: { readKept: async () => kept, readOlder: async () => older } });
const { startLook } = await import("./look.ts");
const look = startLook({ status: { network: { passphrase: "Test" } } } as never, { app: "", home: "" }, () => true);

/** What the row about Stellar has in it. */
const row = () => elements["look-facts"]!.children.find(({ children }) => children[0]!.textContent === "On Stellar")!.children[1]!;
const LATEST = { round: 9, numbers: [17, 0] };

test("the newest number is compared with what Stellar holds", async () => {
  kept = { round: 9, digest: "ab" };
  await look.number(0, LATEST);
  assert.match(row().textContent, /^The same SHA-256/);
  assert.equal(row().children.some(({ tag }) => tag === "button"), false);
});

test("what an older record doesn't have is not made up", async () => {
  kept = { ledger: 1, numbers: [17], round: 9, digest: "ab", spins: 1n, staked: 2n, paid: 3n, bank: 4n, owed: 5n };
  const names = async () => {
    await look.stellar();
    return elements["look-facts"]!.children.map(({ children }) => children[0]!.textContent).filter((name) => /bank|Owed|Who/.test(name));
  };
  assert.deepEqual(await names(), ["The bank", "Owed to players", "Who says so"]);
  kept = { ...kept, bank: undefined, owed: undefined };
  assert.deepEqual(await names(), ["Who says so"]);
});

test("the newest number has its commit looked up if the next round is on Stellar already", async () => {
  kept = { round: 10, digest: "cd" };
  await look.number(0, LATEST);
  assert.equal(elements["look-facts"]!.children.filter(({ children }) => children[0]!.textContent === "On Stellar").length, 1);
  const button = row().children[0]!;
  assert.deepEqual([button.tag, button.textContent], ["button", "Look up its commit"]);
  older = { round: 9, digest: "ab", commit: { tx: "a".repeat(64), ledger: 990, at: new Date() } };
  button.press();
  await turns();
  assert.match(row().textContent, /^The same SHA-256 .*: It is in commit  of ledger 990\.$/);
  is = "unread";
  await look.number(0, LATEST);
  row().children[0]!.press();
  await turns();
  assert.match(row().textContent, /: Another number can't be ruled out\. It is in commit  of ledger 990\.$/);
});

test("only a round that is proven is shown as right, and only a proof that fails as wrong", async () => {
  for (const [held, style] of [["only", "right"], ["unread", ""], ["late", ""], ["early", ""], ["open", ""], ["wrong", "wrong"]] as const) {
    is = held;
    // Not the newest, so nothing is read from Stellar.
    await look.number(1, { round: 9, numbers: [3, 7] });
    const { verdict, limits } = proofs.sayHeld(held, 7);
    assert.deepEqual([elements["look-verdict"]!.className, elements["look-verdict"]!.textContent, elements["look-limits"]!.textContent], [style, verdict, limits]);
  }
});
