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
/** Of a round that the session has let go of, nothing is found. */
let isGone = false, isDown = false;
const proofs = await import("./proof.ts");
mock.module("./proof.ts", { namedExports: { ...proofs, openProofs: () => ({
  roundAt: async (i: number, latest: { round: number }) => (isGone ? undefined : latest.round - i),
  prove: async (round: number, number: number) => isDown ? Promise.reject(new Error("offline")) : isGone ? undefined : ({ round, number, digest: "ab", value: "", all: "", is, asked: { after: 1, block: 1 }, answered: { after: 2, block: 2 }, landed: { after: 3300, block: 3 }, ledger: { after: 3000, sequence: 77 } }),
}) } });
mock.module("./kept.ts", { namedExports: { readKept: async () => kept, readOlder: async () => older } });
const { startLook } = await import("./look.ts");
const look = startLook({ status: { network: { passphrase: "Test" } } } as never, { app: "", home: "CTABLE" }, () => true);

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
  const says = elements["look-facts"]!.children.find(({ children }) => children[0]!.textContent === "Who says so")!;
  assert.equal(says.children[1]!.textContent, "The operator. Stellar keeps these amounts and checks only signatures.");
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

test("a round that is older than the session keeps is said to be, with a link to the table's commits on Stellar", async (t) => {
  t.mock.method(console, "warn", () => {});
  isGone = true;
  await look.number(1, LATEST);
  assert.deepEqual([elements["look-about"]!.textContent, elements["look-verdict"]!.textContent], ["Its round is no longer known", "This round is older than this session keeps, so there's nothing left to check here."]);
  assert.match(row().textContent, /^The table's commits stay there for good\. See /);
  assert.equal(row().children[0]!.href, "https://testnet.stellarindex.io/contracts/CTABLE");
  // The newest one can be that old too, if nobody played since.
  kept = { ledger: 1, numbers: [17], round: 9, digest: "ab", spins: 1n, staked: 2n, paid: 3n };
  const compared = async () => {
    await look.stellar();
    return elements["look-facts"]!.children.find(({ children }) => children[0]!.textContent === "Round 9")!.children[1]!.textContent;
  };
  assert.equal(await compared(), "It is older than this session keeps, so there's nothing left to compare.");
  [isGone, isDown] = [false, true];
  assert.equal(await compared(), "The session isn't answering. Open it again in a moment.");
  isDown = false;
});
