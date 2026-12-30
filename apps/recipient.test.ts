// An address that somebody typed: whatever is wrong with it is said before anything is sent, as what is sent can't be had back.

import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mock, test } from "node:test";
import { type StellarNetwork, TOKEN } from "@flyby/sdk";
import { Account, Asset, contract, Keypair, MuxedAccount, rpc, StrKey, xdr } from "@stellar/stellar-sdk";
import "./pretend.ts";
import { addressIn, canReceive } from "./recipient.ts";
import { entryOf, heldThere, roomFor } from "./trust.ts";

const net: StellarNetwork = { rpcUrl: "http://127.0.0.1:1", passphrase: "Test SDF Network ; September 2015", friendbot: "" };
const asset = new Asset("TESTUSD", Keypair.random().publicKey());
const XLM = Asset.native().contractId(net.passphrase), DOLLARS = asset.contractId(net.passphrase);
const contractOf = () => StrKey.encodeContract(Keypair.random().rawPublicKey());
const ours = { hub: contractOf(), tokens: [{ symbol: "XLM", stellar: XLM }, { symbol: "TESTUSD", stellar: DOLLARS }] };
const to = Keypair.random().publicKey();

test("only an account's own address is taken, whatever is around it", () => {
  assert.equal(addressIn(to, ours), to);
  assert.equal(addressIn(` ${to}\n`, ours), to);
  const wrong = to.slice(0, 20) + (to[20] === "A" ? "B" : "A") + to.slice(21);
  for (const [text, says] of [
    ["  ", /Enter the address/],
    [Keypair.random().secret(), /secret key.*don't paste it anywhere/],
    [ours.hub, /Flyby's own contract/],
    [XLM, /coin's own contract/],
    [DOLLARS, /coin's own contract/],
    [contractOf(), /contract's address/],
    [new MuxedAccount(new Account(to, "1"), "7").accountId(), /starts with M/],
    [wrong, /letter or number in that address is wrong/],
    [to.toLowerCase(), /letter or number in that address is wrong/],
    [to.slice(0, 55), /isn't a Stellar address/],
    [`${to} ${to}`, /isn't a Stellar address/],
    ["alice*example.com", /isn't a Stellar address/],
  ] as const) assert.throws(() => addressIn(text, ours), says, text);
  // A page that looks at contracts gets those too, but never the ones that keep what they get.
  const contract = contractOf();
  assert.equal(addressIn(` ${contract} `, ours, true), contract);
  for (const lost of [ours.hub, XLM, DOLLARS]) assert.throws(() => addressIn(lost, ours, true), /own contract/);
  assert.throws(() => addressIn("alice", ours, true), /starts with G or C/);
});

/** Stellar, with what it has of that account. */
function stellar({ isThere = true, needsMemo = false, line = undefined as { balance: bigint; limit: bigint; flags: number; buying?: bigint } | undefined, isDown = false, weights = [1, 0, 0, 0], signers = [] as { weight: number }[] } = {}) {
  // One over another would be left behind.
  mock.restoreAll();
  mock.method(contract.AssembledTransaction, "build", async () => ({ result: `TESTUSD:${asset.getIssuer()}` }));
  mock.method(rpc.Server.prototype, "getLedgerEntries", async (key: xdr.LedgerKey) => {
    if (isDown) throw new Error("429 Too Many Requests");
    const kind = key.type;
    if (kind === "data") return { entries: needsMemo ? [{}] : [] };
    if (kind === "account") return { entries: isThere ? [{ val: { type: "account", account: { thresholds: { toBytes: () => weights }, signers }, value: { balance: TOKEN } } }] : [] };
    return { entries: line ? [{ val: { value: { ...line, ext: line.buying ? { type: "v1", v1: { liabilities: { buying: line.buying, selling: 0n } } } : { type: "v0" } } } }] : [] };
  });
}
const ask = (symbol: "XLM" | "TESTUSD", amount: bigint) => canReceive(to, { net, ours, token: symbol === "XLM" ? XLM : DOLLARS, symbol, amount });

test("an account that is there takes XLM, and one that is not is opened by 1 XLM or more", async () => {
  stellar();
  assert.deepEqual(await ask("XLM", 1n), { opens: false });
  stellar({ isThere: false });
  assert.deepEqual(await ask("XLM", TOKEN), { opens: true });
  await assert.rejects(ask("XLM", TOKEN - 1n), /at least 1 XLM/);
});

test("test dollars go only to an account that can hold that many", async () => {
  stellar({ isThere: false });
  await assert.rejects(ask("TESTUSD", TOKEN), /no account at that address yet, so it can't take TESTUSD/);
  stellar();
  await assert.rejects(ask("TESTUSD", TOKEN), /can't hold TESTUSD yet/);
  stellar({ line: { balance: 0n, limit: 10n * TOKEN, flags: 0 } });
  await assert.rejects(ask("TESTUSD", TOKEN), /issuer of TESTUSD doesn't let that account take it\. Nothing was sent/);
  stellar({ line: { balance: 4n * TOKEN, limit: 10n * TOKEN, flags: 1, buying: 5n * TOKEN } });
  assert.deepEqual(await ask("TESTUSD", TOKEN), { opens: false });
  await assert.rejects(ask("TESTUSD", TOKEN + 1n), /can't take that much TESTUSD\./);
  await assert.rejects(canReceive(to, { net, ours, token: DOLLARS, symbol: "TESTUSD", amount: TOKEN, before: 1n }), /can't take that much TESTUSD with what's on its way there already\./);
});

test("an account whose keys can't move money any more gets nothing", async () => {
  for (const [weights, signers, isOpen] of [
    [[1, 0, 0, 0], [], true], [[0, 0, 0, 0], [], false], [[0, 0, 0, 0], [{ weight: 1 }], true],
    [[1, 0, 3, 3], [{ weight: 1 }], false], [[1, 0, 3, 3], [{ weight: 1 }, { weight: 1 }], true],
  ] as const) {
    stellar({ weights: [...weights], signers: [...signers] });
    const asked = ask("XLM", TOKEN);
    await (isOpen ? asked : assert.rejects(asked, /That account is locked: no key can move money out of it any more/));
  }
});

test("an account that asks for a memo gets nothing, and neither does one that Stellar says nothing of", async () => {
  stellar({ needsMemo: true });
  await assert.rejects(ask("XLM", TOKEN), /needs a note with each payment/);
  stellar({ isDown: true });
  for (const symbol of ["XLM", "TESTUSD"] as const) await assert.rejects(ask(symbol, TOKEN), /Stellar didn't answer.*Nothing was sent/);
});

test("while Stellar hangs, a check of an address gives up after ten seconds", async (t) => {
  t.mock.method(rpc.Server.prototype, "getLedgerEntries", () => new Promise(() => {}));
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const refused = assert.rejects(ask("XLM", TOKEN), /Stellar didn't answer.*Nothing was sent/);
  t.mock.timers.tick(10_000);
  await refused;
});

test("a server that fails is not one that says there is no account, no trustline or no money", async (t) => {
  mock.method(contract.AssembledTransaction, "build", async () => ({ result: `TESTUSD:${asset.getIssuer()}` }));
  let answers: (id: unknown) => { status: number; body: string };
  const server = createServer(async (asked, answer) => {
    let text = "";
    for await (const part of asked) text += part;
    const { status, body } = answers(JSON.parse(text).id);
    answer.writeHead(status, { "content-type": "application/json" }).end(body);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => void (server.close(), server.closeAllConnections()));
  const there = { ...net, rpcUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  const reads = () => [
    entryOf(there, to), roomFor(there, to, DOLLARS), heldThere(there, to, XLM), heldThere(there, to, DOLLARS), heldThere(there, contractOf(), XLM), heldThere(there, contractOf(), DOLLARS),
  ];
  const pays = (token: string, symbol: string) => canReceive(to, { net: there, ours, token, symbol, amount: 5n * TOKEN });
  for (const status of [503, 429]) {
    answers = () => ({ status, body: "Try again later" });
    for (const [i, { status: became }] of (await Promise.allSettled(reads())).entries()) assert.equal(became, "rejected", `${status}, read ${i}`);
    for (const [token, symbol] of [[XLM, "XLM"], [DOLLARS, "TESTUSD"]] as const) await assert.rejects(pays(token, symbol), /Stellar didn't answer.*Nothing was sent/, `${status} ${symbol}`);
  }
  // Only an answer without the entry says that there is none.
  answers = (id) => ({ status: 200, body: JSON.stringify({ jsonrpc: "2.0", id, result: { entries: [], latestLedger: 5 } }) });
  assert.deepEqual(await Promise.all(reads()), [undefined, undefined, 0n, 0n, 0n, 0n]);
  assert.deepEqual(await pays(XLM, "XLM"), { opens: true });
  await assert.rejects(pays(DOLLARS, "TESTUSD"), /no account at that address yet/);
});
