import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { TOKEN } from "@flyby/sdk";
import { Account, Keypair, type Operation, rpc, scValToNative, StrKey, type Transaction } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { address, localStorage, session, signer } from "../../pretend.ts";
import type { SignedIn } from "../../signin.ts";
import { earned, needed, Payer } from "./payer.ts";
import type { stream as types } from "./stream.ts";

const at = (seconds: number) => BigInt(seconds) * 1_000_000_000n;
const stream = { per_second: 5n, since: at(100), ends: at(160), left: 200n, owed: 3n, paid: 10n } as types.v0_1.Stream;

test("a page counts on from the contract's last sum", () => {
  assert.equal(earned(stream, 99_000), 13n);
  assert.equal(earned(stream, 100_000), 13n);
  assert.equal(earned(stream, 102_500), 25n);
  // Not past what is there, nor past the end.
  assert.equal(earned(stream, 150_000), 213n);
  assert.equal(earned({ ...stream, left: 1000n }, 500_000), 313n);
});

test("money added later still covers the signed rate until the end", () => {
  assert.equal(needed(stream, 100_000), 300n);
  assert.equal(needed(stream, 129_500), 155n);
  assert.equal(needed(stream, 170_000), 5n);
});

test("the first money is all that was promised, however long the signing took", () => {
  for (const now of [100_000, 115_000, 170_000]) assert.equal(needed({ ...stream, left: 0n, owed: 0n, paid: 0n }, now), 300n);
});

const [home, passkey] = [StrKey.encodeContract(new Uint8Array(32).fill(3)), StrKey.encodeContract(new Uint8Array(32).fill(4))];
const place = `stream-last-${home}-1`;

/** A payer whose calls to Stellar are noted, and go no further. */
function payer() {
  const { flyby } = session();
  Object.assign(flyby.client, { getBalance: async () => ({ rawBalance: 100n * TOKEN }) });
  const asked: { source: string; args: unknown[] }[] = [];
  mock.method(rpc.Server.prototype, "getAccount", async (id: string) => new Account(id, "7"));
  mock.method(rpc.Server.prototype, "simulateTransaction", async ({ source, operations: [call] }: Transaction) => {
    const { func } = call as Operation.InvokeHostFunction;
    assert(func.type === "hostFunctionTypeInvokeContract");
    asked.push({ source, args: func.invokeContract.args.map((arg) => scValToNative(arg)) });
    throw new Error("far enough");
  });
  return { me: new Payer(flyby, { home, app: toBase58(address(1)) }), asked };
}

test("the terms name whoever signed in as the payer, who gets back what nobody earns", async () => {
  const { me, asked } = payer();
  const sender = Keypair.random();
  const who = { address: passkey, how: "passkey", signer: async () => ({ address: passkey, payer: sender }) } as unknown as SignedIn;
  await assert.rejects(me.open(who, passkey, 5n, 40), /far enough/);
  assert.deepEqual(asked, [{ source: sender.publicKey(), args: [passkey, passkey, 5n, 40n] }]);
});

test("each player has a stream of their own, and one from before there was a sign-in is ended with the key that opened it", async () => {
  const another = `${place}-${toBase58(address(5))}`;
  localStorage.setItem(another, "theirs");
  localStorage.setItem(place, JSON.stringify({ id: "1", session: "2" }));
  const { me, asked } = payer();
  const account = Keypair.random().publicKey();
  const who: SignedIn = { address: account, how: "wallet", signer: async () => signer(account) };
  assert.deepEqual(me.place, { id: 1n, session: 2n, payer: undefined });
  await assert.rejects(me.end(who), /far enough/);
  localStorage.setItem(`${place}-${toBase58(address(2))}`, JSON.stringify({ id: "3", session: "4", payer: account }));
  await assert.rejects(me.end(who), /far enough/);
  assert.deepEqual(asked.map(({ args }) => args), [[1n], [3n]]);
  assert.notEqual(asked[0]!.source, account);
  assert.equal(asked[1]!.source, account);
  assert.equal(localStorage.getItem(place), null);
  assert.equal(localStorage.getItem(another), "theirs");
});

test("of a stream kept here and one that an old tab still kept as before, the later one is shown", () => {
  localStorage.setItem(`${place}-${toBase58(address(2))}`, JSON.stringify({ id: "9", session: "4" }));
  const { me } = payer();
  localStorage.setItem(place, JSON.stringify({ id: "10", session: "5" }));
  assert.equal(me.place!.id, 10n);
  localStorage.setItem(place, JSON.stringify({ id: "2", session: "1" }));
  assert.equal(me.place!.id, 10n);
  assert.equal(localStorage.getItem(place), null);
});
