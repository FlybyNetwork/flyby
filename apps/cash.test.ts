import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { TOKEN } from "@flyby/sdk";
import { cashOut } from "./cash.ts";

const ACCOUNT = "GABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLMNOPQRSWXYZ";
const GOING = "95 XLM is on its way to GABC…WXYZ on Stellar.";
const THERE = "95 XLM has arrived at GABC…WXYZ on Stellar.";
const testnet = { status: { network: { passphrase: "Test SDF Network ; September 2015" } } } as never;
/** Timers of the same length go off in order, so the second is after any that the page has set. */
const turn = () => new Promise((done) => setTimeout(() => setTimeout(done)));

const notice = { textContent: "", links: [] as { href: string }[], append(_: string, link: { href: string }) { this.links.push(link); } };
beforeEach(() => {
  Object.assign(notice, { textContent: "", links: [] });
  Object.assign(globalThis, { document: { getElementById: () => notice, createElement: () => ({}) } });
});

/** A player with 95 XLM, and what tells that Stellar has paid. */
function player() {
  const me = { account: ACCOUNT, paid: () => {}, cashOut: async (_to: string, paid?: () => void) => ((me.paid = paid!), 95n * TOKEN) };
  return me;
}

test("says that a cash-out has arrived, with a link, once Stellar has paid it", async () => {
  const me = player();
  notice.textContent = await cashOut(me, testnet, async () => {});
  await turn();
  assert.equal(notice.textContent, GOING);
  me.paid();
  await turn();
  assert.equal(notice.textContent, THERE);
  assert.deepEqual(notice.links.map(({ href }) => href), [`https://testnet.steexp.com/account/${ACCOUNT}`]);
});

test("the link of a passkey's account goes to a contract", async () => {
  const me = Object.assign(player(), { account: ACCOUNT.replace("G", "C") });
  notice.textContent = await cashOut(me, testnet, async () => {});
  me.paid();
  await turn();
  assert.deepEqual(notice.links.map(({ href }) => href), [`https://testnet.steexp.com/contract/${me.account}`]);
});

test("says so too when Stellar was quicker than the page", async () => {
  const me = player();
  notice.textContent = await cashOut(me, testnet, async () => me.paid());
  assert.equal(notice.textContent, GOING);
  await turn();
  assert.equal(notice.textContent, THERE);
});

test("leaves alone what the page says by then", async () => {
  const me = player();
  await cashOut(me, testnet, async () => {});
  notice.textContent = "It ended up. You won.";
  me.paid();
  await turn();
  assert.equal(notice.textContent, "It ended up. You won.");
});

test("arrival is told where the page has cleared its notice", async () => {
  const me = player();
  notice.textContent = await cashOut(me, testnet, async () => {});
  notice.textContent = "";
  me.paid();
  await turn();
  assert.equal(notice.textContent, THERE);
});

test("an earlier cash-out of as much does not count as this one", async () => {
  const [first, second] = [player(), player()];
  notice.textContent = await cashOut(first, testnet, async () => {});
  notice.textContent = await cashOut(second, testnet, async () => {});
  first.paid();
  await turn();
  assert.equal(notice.textContent, GOING);
  second.paid();
  await turn();
  assert.equal(notice.textContent, THERE);
});

test("has no link to an explorer that does not know the network", async () => {
  const me = player();
  notice.textContent = await cashOut(me, { status: { network: { passphrase: "Standalone Network ; February 2017" } } } as never, async () => {});
  me.paid();
  await turn();
  assert.equal(notice.textContent, THERE);
  assert.equal(notice.links.length, 0);
});
