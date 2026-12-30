import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { type StellarNetwork, type StellarSigner, TOKEN } from "@flyby/sdk";
import type { SignedIn } from "./signin.ts";
import { Account, Asset, contract, Keypair, rpc, type Transaction, TransactionBuilder, type xdr } from "@stellar/stellar-sdk";
import { Told } from "./money.ts";
import { localStorage } from "./pretend.ts";
import { checkFrozen, heldThere, isTrusting, payable, roomFor, trust } from "./trust.ts";

const net: StellarNetwork = { rpcUrl: "http://127.0.0.1:1", passphrase: "Test SDF Network ; September 2015", friendbot: "http://127.0.0.1:1/friendbot" };
const asset = new Asset("TESTUSD", Keypair.random().publicKey());
const token = asset.contractId(net.passphrase);

/** Stellar as far as `trust` sees it. */
function stellar({ balance = 10n ** 11n, holds = 0, exists = true, trusts = false, hasMemo = false, limit = 2n ** 63n - 1n, flags = 1, buying = 0n, ext = { type: "v0" } as object, name = `TESTUSD:${asset.getIssuer()}` } = {}) {
  const seen = { made: 0, sent: 0, asked: 0 };
  const now = () => Math.floor(Date.now() / 1000);
  mock.method(contract.AssembledTransaction, "build", async () => ({ result: name }));
  mock.method(globalThis, "fetch", async () => {
    seen.made++;
    exists = true;
    return { ok: true };
  });
  mock.method(rpc.Server.prototype, "getAccount", async (address: string) => {
    if (!exists) throw new Error("Account not found");
    return new Account(address, "1");
  });
  mock.method(rpc.Server.prototype, "getAccountEntry", async () => ({ balance, numSubEntries: holds, ext }));
  mock.method(rpc.Server.prototype, "getLatestLedger", async () => ({ closeTime: String(now()) }));
  mock.method(rpc.Server.prototype, "getLedgerEntries", async (key: xdr.LedgerKey) => ({ entries: (key.type === "account" ? exists : key.type === "data" ? hasMemo : trusts) ? [{ val: { value: { balance: 990n, flags, limit, ext: buying ? { type: "v1", v1: { liabilities: { buying, selling: 0n } } } : { type: "v0" } } } }] : [] }));
  mock.method(rpc.Server.prototype, "getTransaction", async () => ({ status: trusts ? "SUCCESS" : "NOT_FOUND", latestLedgerCloseTime: now() }));
  mock.method(rpc.Server.prototype, "sendTransaction", async () => {
    seen.sent++;
    trusts = true;
    return { status: "PENDING" };
  });
  return seen;
}

function wallet(seen: { asked: number }, key = Keypair.random(), signs = key): StellarSigner {
  return {
    address: key.publicKey(),
    signTransaction: async (xdr) => {
      seen.asked++;
      const tx = TransactionBuilder.fromXdr(xdr, net.passphrase) as Transaction;
      tx.sign(signs);
      return { signedTxXdr: tx.toXdr() };
    },
  };
}

test("a new account is made and approves its trustline once, and never again", async () => {
  const seen = stellar({ exists: false });
  const owner = wallet(seen);
  let told = 0;
  await trust(net, owner, token, () => told++);
  await trust(net, owner, token, () => told++);
  assert.deepEqual([seen, told], [{ made: 1, sent: 1, asked: 1 }, 1]);
  assert.deepEqual(Object.keys(localStorage), []);
});

test("an account whose XLM is all spoken for gets some before it approves", async () => {
  const full = stellar({ balance: 60_000_000n, holds: 10 });
  await trust(net, wallet(full), token);
  assert.equal(full.made, 1);
  const roomy = stellar({ balance: 60_000_000n, holds: 2 });
  await trust(net, wallet(roomy), token);
  assert.equal(roomy.made, 0);
  const reserves = (numSponsoring: number, numSponsored: number, selling = 0n) => ({ type: "v1", v1: { liabilities: { buying: 0n, selling }, ext: { type: "v2", v2: { numSponsoring, numSponsored } } } });
  for (const [ext, gets] of [[reserves(8, 0), 1], [reserves(8, 8), 0], [reserves(0, 0, 40_000_000n), 1]] as const) {
    const seen = stellar({ balance: 60_000_000n, holds: 2, ext });
    await trust(net, wallet(seen), token);
    assert.equal(seen.made, gets);
  }
});

test("a trustline that its owner gave a limit gets one with room, as a payment over it would never arrive", async () => {
  const seen = stellar({ trusts: true, limit: 1000n });
  await trust(net, wallet(seen), token);
  assert.equal(seen.asked, 1);
  const offers = stellar({ trusts: true, limit: 200_000n * 10_000_000n, buying: 199_900n * 10_000_000n });
  await trust(net, wallet(offers), token);
  assert.equal(offers.asked, 1, "what it offers to buy takes room, too");
  for (const limit of [undefined, 1_000_000n * 10_000_000n]) {
    const roomy = stellar({ trusts: true, limit });
    await trust(net, wallet(roomy), token);
    assert.equal(roomy.asked, 0);
  }
});

test("a trustline that landed after the page was closed does not count when its owner sets a limit later", async () => {
  const seen = stellar();
  const owner = wallet(seen);
  mock.method(rpc.Server.prototype, "getTransaction", async () => { throw new Error("the page was closed"); }, { times: 1 });
  await assert.rejects(trust(net, owner, token), /page was closed/);
  await trust(net, owner, token);
  const limited = stellar({ trusts: true, limit: 1000n });
  await trust(net, wallet(limited, Keypair.random()), token);
  assert.equal(limited.asked, 1);
  // Raised, and lowered again before the page is back.
  const lowered = stellar({ trusts: true, limit: 1000n });
  const both = wallet(lowered);
  mock.method(rpc.Server.prototype, "getTransaction", async () => { throw new Error("the page was closed"); }, { times: 1 });
  await assert.rejects(trust(net, both, token), /page was closed/);
  localStorage.setItem(`trustline-${both.address}-${token}`, "landed");
  await trust(net, both, token);
  assert.deepEqual([lowered.asked, Object.keys(localStorage)], [2, []]);
  localStorage.setItem(`trustline-${owner.address}-${token}`, "landed");
  const good = stellar({ trusts: true });
  await trust(net, owner, token);
  assert.deepEqual([good.asked, Object.keys(localStorage)], [0, []]);
});

test("a trustline approved before a reload goes on without asking again", async () => {
  const seen = stellar();
  const owner = wallet(seen);
  mock.method(rpc.Server.prototype, "getTransaction", async () => { throw new Error("the page was closed"); }, { times: 1 });
  await assert.rejects(trust(net, owner, token), /page was closed/);
  await trust(net, owner, token);
  assert.deepEqual(seen, { made: 0, sent: 1, asked: 1 });
});

test("a trustline that was approved before a reload, and is gone again, is asked for anew", async () => {
  const seen = stellar(), owner = wallet(seen);
  mock.method(rpc.Server.prototype, "getTransaction", async () => { throw new Error("the page was closed"); }, { times: 1 });
  await assert.rejects(trust(net, owner, token), /page was closed/);
  const { getLedgerEntries } = rpc.Server.prototype;
  // It landed, and its owner has removed it since.
  mock.method(rpc.Server.prototype, "getLedgerEntries", async function (this: rpc.Server, key: xdr.LedgerKey) {
    return key.type === "trustline" && seen.asked < 2 ? { entries: [], latestLedger: 1 } : getLedgerEntries.call(this, key);
  });
  await trust(net, owner, token);
  assert.equal(seen.asked, 2);
});

test("a trustline that landed isn't asked for again while Stellar's server is a ledger behind", async () => {
  const seen = stellar();
  const owner = wallet(seen);
  mock.method(rpc.Server.prototype, "getTransaction", async () => { throw new Error("the page was closed"); }, { times: 1 });
  await assert.rejects(trust(net, owner, token), /page was closed/);
  const { getLedgerEntries } = rpc.Server.prototype;
  let looks = 0;
  mock.method(rpc.Server.prototype, "getLedgerEntries", async function (this: rpc.Server, key: xdr.LedgerKey) {
    // The first look is before the kept one goes on, and the next still doesn't show it.
    return key.type === "trustline" && ++looks <= 2 ? { entries: [], latestLedger: 1 } : getLedgerEntries.call(this, key);
  });
  await trust(net, owner, token);
  assert.equal(seen.asked, 1);
});

test("nothing is sent when another account signed, or when the token is not what its name says", async () => {
  let seen = stellar();
  await assert.rejects(trust(net, wallet(seen, Keypair.random(), Keypair.random()), token), /did not sign this transaction/);
  assert.equal(seen.sent, 0);
  assert.deepEqual(Object.keys(localStorage), []);
  seen = stellar({ name: `TESTUSD:${Keypair.random().publicKey()}` });
  await assert.rejects(trust(net, wallet(seen), token), /is not the asset/);
  assert.equal(seen.asked, 0);
});

test("an account that dropped its trustline is not one that can be paid, and a contract's always is", async () => {
  const owner = Keypair.random().publicKey();
  stellar();
  assert.equal(await isTrusting(net, owner, token), false);
  assert.equal(await isTrusting(net, token, token), true);
  stellar({ trusts: true });
  assert.equal(await isTrusting(net, owner, token), true);
  stellar({ trusts: true, limit: 1000n });
  assert.deepEqual([await isTrusting(net, owner, token, 10n), await isTrusting(net, owner, token, 11n)], [true, false]);
  const XLM = Asset.native().contractId(net.passphrase);
  assert.equal(await isTrusting(net, owner, XLM), true);
  stellar({ exists: false });
  assert.equal(await isTrusting(net, owner, XLM), false);
  assert.deepEqual([await isTrusting(net, owner, XLM, TOKEN - 1n), await isTrusting(net, owner, XLM, TOKEN)], [false, true], "one more opens it");
});

test("a trustline that its issuer has frozen is told from a missing one, and nothing is asked or sent", async () => {
  // Not allowed at all, or only to keep the offers it has.
  for (const flags of [0, 2]) {
    const seen = stellar({ trusts: true, flags }), owner = wallet(seen);
    const who = { address: owner.address, how: "wallet" as const, signer: async () => owner };
    assert.equal(await roomFor(net, owner.address, token), "frozen");
    assert.equal(await isTrusting(net, owner.address, token), false);
    await assert.rejects(trust(net, owner, token), (e) => e instanceof Told && /issuer .*frozen/.test(e.message) && !/sent/.test(e.message));
    await assert.rejects(payable(net, who, token, () => {}), /issuer .*frozen/);
    await assert.rejects(payable(net, who, token, () => {}, true), /issuer .*frozen.*Nothing was sent\. Withdraw to another address\.$/);
    await assert.rejects(checkFrozen(net, who, token), (e) => e instanceof Told && /issuer .*frozen.*Nothing was sent/.test(e.message));
    assert.deepEqual([seen.asked, seen.sent], [0, 0]);
  }
  const seen = stellar(), owner = wallet(seen);
  assert.equal(await roomFor(net, owner.address, token), undefined);
  await trust(net, owner, token);
  assert.equal(seen.sent, 1);
});

test("a trustline that comes frozen, as its issuer allows each by hand, ends with that answer and isn't approved again", async () => {
  const seen = stellar({ flags: 0 }), owner = wallet(seen);
  // A withdrawal would wait at the hub for the issuer.
  await assert.rejects(payable(net, { address: owner.address, how: "wallet", signer: async () => owner }, token, () => {}, true), /issuer .*frozen.*Nothing was sent\. Withdraw to another address\.$/);
  await assert.rejects(trust(net, owner, token), /issuer .*frozen/);
  assert.deepEqual([seen.asked, seen.sent], [1, 1]);
});

test("a deposit is only kept back if the coin is known to be frozen", async () => {
  const check = (how: SignedIn["how"] = "wallet", what = token) => checkFrozen(net, { how, address: Keypair.random().publicKey() }, what);
  stellar({ trusts: true });
  await check();
  stellar();
  await check();
  mock.method(rpc.Server.prototype, "getLedgerEntries", async () => { throw new Error("503"); });
  await check();
  mock.timers.enable({ apis: ["setTimeout"] });
  mock.method(rpc.Server.prototype, "getLedgerEntries", () => new Promise(() => {}));
  const slow = check();
  for (let i = 0; i < 10; i++) await new Promise((done) => setImmediate(done));
  mock.timers.tick(5000);
  await slow;
  mock.timers.reset();
  // Neither has a trustline.
  await check("passkey");
  await check("wallet", Asset.native().contractId(net.passphrase));
});

test("a trustline that was approved and doesn't show ends with that, as it may have come frozen", async () => {
  for (const answer of ["none", "error", "never"]) {
    const seen = stellar(), owner = wallet(seen), entries = rpc.Server.prototype.getLedgerEntries as unknown as (...key: xdr.LedgerKey[]) => Promise<object>;
    mock.method(rpc.Server.prototype, "getLedgerEntries", async (key: xdr.LedgerKey) => {
      if (!seen.sent || key.type !== "trustline" || answer === "none") return key.type === "trustline" ? { entries: [] } : entries(key);
      return answer === "error" ? Promise.reject(new Error("503")) : new Promise(() => {});
    });
    mock.timers.enable({ apis: ["setTimeout"] });
    let ended = "";
    void payable(net, { address: owner.address, how: "wallet", signer: async () => owner }, token, () => {}, true).then(() => (ended = "sent"), (e: Error) => (ended = e.message));
    let ms = 0;
    for (; !ended && ms < 60_000; ms += 500) {
      for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done));
      mock.timers.tick(500);
    }
    mock.timers.reset();
    assert.equal(ended, "You approved it, but Stellar doesn't show it on your account yet, so nothing was sent. Try again in a moment.", answer);
    assert(ms < 20_000, `${answer} took ${ms} ms`);
    assert.equal(seen.asked, 1);
  }
});

test("no trustline is nothing, and no answer from Stellar is not", async () => {
  const seen = stellar();
  const owner = wallet(seen);
  assert.equal(await heldThere(net, owner.address, token), 0n);
  // As the SDK's own `getTrustline` would hide.
  mock.method(rpc.Server.prototype, "getLedgerEntries", async () => { throw new Error("429 Too Many Requests"); });
  await assert.rejects(heldThere(net, owner.address, token), /429/);
  await assert.rejects(isTrusting(net, owner.address, token), /429/);
  await assert.rejects(trust(net, owner, token), /429/);
  assert.equal(seen.asked, 0, "nobody approves a trustline that they may have");
  stellar({ trusts: true });
  assert.equal(await heldThere(net, owner.address, token), 990n);
  const ext = { type: "v1", v1: { liabilities: { buying: 5n, selling: 100n } } };
  mock.method(rpc.Server.prototype, "getLedgerEntries", async () => ({ entries: [{ val: { value: { balance: 990n, ext } } }] }));
  assert.equal(await heldThere(net, owner.address, token), 890n, "without what is in an open offer");
});

test("whoever signed in with a passkey is paid once their account is made, and a wallet once it may hold the token", async () => {
  const seen = stellar();
  mock.method(rpc.Server.prototype, "getLedgerEntries", async () => ({ entries: [] }));
  let isMade = false;
  const passkey = { address: `C${"A".repeat(55)}`, how: "passkey", signer: async () => ((isMade = true), {}) } as unknown as SignedIn;
  await payable(net, passkey, token, () => {});
  // To pay them, nobody has to sign.
  let asked = 0;
  await payable(net, { address: passkey.address, how: "passkey", signer: () => assert.fail(), takesPayment: async () => void asked++ }, token, () => {}, true);
  assert.equal(asked, 1);
  assert(isMade);
  assert.equal(seen.sent, 0);
  const theirs = stellar(), owner = wallet(theirs);
  const steps: string[] = [];
  await payable(net, { address: owner.address, how: "wallet", signer: async () => owner }, token, (text) => steps.push(text));
  assert.deepEqual([theirs.asked, theirs.sent], [1, 1]);
  assert.match(steps.at(-1)!, /Approve one thing/);
});

test("a wallet is asked for nothing to be paid XLM, and its account is made if it is new", async () => {
  const seen = stellar({ exists: false });
  mock.method(rpc.Server.prototype, "getLedgerEntries", async () => ({ entries: [] }));
  const owner = wallet(seen);
  await payable(net, { address: owner.address, how: "wallet", signer: async () => owner }, Asset.native().contractId(net.passphrase), () => {});
  assert.deepEqual([seen.made, seen.asked, seen.sent], [1, 0, 0]);
});

test("XLM leaves for an account that is missing also if Friendbot can't make it, and nothing comes in from it", async () => {
  const seen = stellar({ exists: false }), owner = wallet(seen), who = { address: owner.address, how: "wallet" as const, signer: async () => owner }, XLM = Asset.native().contractId(net.passphrase);
  mock.method(globalThis, "fetch", async () => { throw new TypeError("fetch failed"); });
  const wait = globalThis.setTimeout;
  const fast = mock.method(globalThis, "setTimeout", (work: () => void) => wait(work, 0));
  await payable(net, who, XLM, () => {}, true);
  await assert.rejects(payable(net, who, XLM, () => {}));
  fast.mock.restore();
});

test("an account that asks for a memo by now is paid nothing, also while Stellar doesn't say", async () => {
  const seen = stellar({ trusts: true, hasMemo: true });
  const { getLedgerEntries } = rpc.Server.prototype;
  const owner = wallet(seen), who = { address: owner.address, how: "wallet" as const, signer: async () => owner };
  for (const coin of [token, Asset.native().contractId(net.passphrase)]) await assert.rejects(payable(net, who, coin, () => {}), /needs a memo/);
  mock.method(rpc.Server.prototype, "getLedgerEntries", async function (this: rpc.Server, key: xdr.LedgerKey) {
    if (key.type === "data") throw new Error("Request failed with status code 503");
    return getLedgerEntries.call(this, key);
  });
  await assert.rejects(payable(net, who, token, () => {}), /503/);
  await assert.rejects(payable(net, who, token, () => {}, true), /^Error: Stellar didn't answer, so nothing was sent/);
  assert.deepEqual(seen, { made: 0, sent: 0, asked: 0 });
});

test("a wallet's own account gets nothing once no key can move money out of it", async () => {
  const seen = stellar({ trusts: true }), owner = wallet(seen), who = { address: owner.address, how: "wallet" as const, signer: async () => owner };
  const { getLedgerEntries } = rpc.Server.prototype;
  let weight = 0;
  mock.method(rpc.Server.prototype, "getLedgerEntries", async function (this: rpc.Server, key: xdr.LedgerKey) {
    return key.type === "account" ? { entries: [{ val: { type: "account", account: { thresholds: { toBytes: () => [weight, 0, 0, 0] }, signers: [] }, value: {} } }] } : getLedgerEntries.call(this, key);
  });
  for (const coin of [token, Asset.native().contractId(net.passphrase)]) {
    weight = 0;
    await assert.rejects(payable(net, who, coin, () => {}, true), /^Error: Your account on Stellar is locked.*Nothing was sent/);
    weight = 1;
    await payable(net, who, coin, () => {}, true);
  }
});

test("XLM is read from the account itself, and one that is not there has none", async () => {
  const key = Keypair.random().publicKey(), XLM = Asset.native().contractId(net.passphrase);
  stellar({ trusts: true });
  assert.equal(await heldThere(net, key, XLM), 990n);
  stellar({ exists: false });
  assert.equal(await heldThere(net, key, XLM), 0n);
});

test("an account is made only if Stellar says that it isn't there, and nothing leaves for one that may be locked", async () => {
  const seen = stellar();
  const owner = wallet(seen), who = { address: owner.address, how: "wallet" as const, signer: async () => owner };
  for (const status of [503, 429]) {
    mock.method(rpc.Server.prototype, "getLedgerEntries", async () => { throw new Error(`Request failed with status code ${status}`); });
    for (const coin of [Asset.native().contractId(net.passphrase), token]) await assert.rejects(payable(net, who, coin, () => {}, true), /^Error: Stellar didn't answer, so nothing was sent\. Try again in a moment\.$/);
    mock.method(rpc.Server.prototype, "getLedgerEntries", async ({ type }: xdr.LedgerKey) => {
      if (type === "trustline") throw new Error(`Request failed with status code ${status}`);
      return { entries: type === "account" ? [{ val: { value: {} } }] : [] };
    });
    // Dollars wait at the hub if the trustline is missing after all. Nothing new comes in on a guess.
    await payable(net, who, token, () => {}, true);
    await assert.rejects(payable(net, who, token, () => {}), /status code/);
  }
  assert.deepEqual(seen, { made: 0, sent: 0, asked: 0 });
});

test("a withdrawal asks for the trustline only if Stellar says that it isn't there, and stops if it doesn't come", async () => {
  const seen = stellar(), key = Keypair.random(), owner = wallet(seen, key);
  const by = (signTransaction: StellarSigner["signTransaction"]) => ({ address: owner.address, how: "wallet" as const, signer: async () => ({ ...owner, signTransaction }) });
  await assert.rejects(payable(net, by(async () => { throw new Error("The user said no"); }), token, () => {}, true), /said no/);
  assert.equal(seen.sent, 0);
  const { sendTransaction } = rpc.Server.prototype;
  mock.method(rpc.Server.prototype, "sendTransaction", async () => ({ status: "ERROR" }));
  await assert.rejects(payable(net, by(owner.signTransaction), token, () => {}, true));
  mock.method(rpc.Server.prototype, "sendTransaction", sendTransaction);
  await payable(net, by(owner.signTransaction), token, () => {}, true);
  assert.equal(seen.sent, 1);
  await payable(net, by(async () => assert.fail("it is there")), token, () => {}, true);
  assert.equal(seen.sent, 1);
});

test("while Stellar hangs, a withdrawal waits ten seconds to hear that the account isn't locked, needs no memo and can take the coin, and five for the rest", async (t) => {
  const seen = stellar({ trusts: true, hasMemo: true }), owner = wallet(seen), who = { address: owner.address, how: "wallet" as const, signer: async () => owner };
  const XLM = Asset.native().contractId(net.passphrase), { getLedgerEntries } = rpc.Server.prototype;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  /** Whether it is through by then. */
  const after = async (ms: number, going: Promise<unknown>) => {
    let isThrough = false;
    void going.then(() => (isThrough = true), () => (isThrough = true));
    const settled = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); };
    await settled();
    t.mock.timers.tick(ms);
    await settled();
    return isThrough;
  };
  const only = (...types: string[]) => mock.method(rpc.Server.prototype, "getLedgerEntries", async function (this: rpc.Server, key: xdr.LedgerKey) {
    if (key.type === "data" && types.includes("no memo")) return { entries: [] };
    return types.includes(key.type) ? getLedgerEntries.call(this, key) : new Promise(() => {});
  });
  for (const [one, coin] of [[[], XLM], [[], token], [["account"], XLM], [["no memo"], token]] as const) {
    only(...one);
    const refused = assert.rejects(payable(net, who, coin, () => {}, true), /^Error: Stellar didn't answer, so nothing was sent/);
    assert.deepEqual([await after(9999, refused), await after(1, refused)], [false, true]);
    await refused;
    only();
    const comes = payable(net, who, coin, () => {});
    assert.equal(await after(20_000, comes), false, "what comes in is not sent on a guess");
  }
  only("account", "no memo");
  const goes = payable(net, who, token, () => {}, true);
  assert.deepEqual([await after(9999, goes), await after(1, goes)], [false, true]);
  assert.equal(await goes, undefined);
  only("account", "data");
  const refused = assert.rejects(payable(net, who, token, () => {}, true), /needs a memo/);
  await after(10_000, refused);
  await refused;
  only("account", "trustline", "no memo");
  const going = payable(net, who, token, () => {}, true);
  await after(5000, going);
  assert.equal(await going, 2n ** 63n - 1n - 990n);
  assert.deepEqual(seen, { made: 0, sent: 0, asked: 0 });

  // A frozen account is found out by a slow server too, and only without an answer the withdrawal goes on.
  stellar({ trusts: true, flags: 0 });
  const { getLedgerEntries: answers } = rpc.Server.prototype;
  for (const [ms, isFound] of [[9000, true], [11_000, false]] as const) {
    mock.method(rpc.Server.prototype, "getLedgerEntries", async function (this: rpc.Server, key: xdr.LedgerKey) {
      if (key.type === "data") return { entries: [] };
      if (key.type === "trustline") await new Promise((done) => setTimeout(done, ms));
      return answers.call(this, key);
    });
    const ends = payable(net, who, token, () => {}, true).then((room) => room, (e: Error) => e.message);
    assert.equal(await after(9000, ends), isFound);
    await after(1000, ends);
    if (isFound) assert.match(String(await ends), /issuer .*frozen.*Nothing was sent/);
    else assert.equal(await ends, undefined);
  }
});
