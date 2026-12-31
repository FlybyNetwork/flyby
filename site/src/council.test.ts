import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { Account, Contract, Keypair, nativeToScVal, Networks, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import type { CouncilReport } from "@flyby/sdk";
import { askedBy } from "../../gateway/src/council.ts";

mock.module("./pulse.ts", { namedExports: { ANSWER_MS: 4000 } });
const { seatOf, seatText, signersIn, trustText, works } = await import("./council.ts");

const HUB = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const place = { hub: HUB, operator: 1 };
const now = 1_800_000_000_000;
const keys = Array.from({ length: 6 }, () => Keypair.random());
const told = (key: Keypair, more: Partial<CouncilReport> = {}, on = true) => {
  const said = JSON.stringify({ state: "watching", block: 5000, signs: true, time: now, ...place, ...more });
  return { key: key.publicKey(), said, by: askedBy(key, said), on, ago: 1 };
};
const council = (threshold: number, ...members: Partial<CouncilReport>[]) => ({ threshold, joining: [], isOnHub: true, members: members.map((m, i) => seatOf(told(keys[i]!, m), place)) });
const [ours, theirs] = [{ ours: true, by: "Flyby" }, { by: "Ada" }];

test("the page counts only what a member signed for this session", () => {
  const good = told(keys[0]!, { name: "Attic" });
  assert.equal(seatOf(good, place).report!.name, "Attic");
  assert(seatOf(good, place).on);
  const { block: _, ...lacks } = JSON.parse(good.said);
  const partly = JSON.stringify(lacks);
  for (const bad of [{ key: good.key, said: partly, by: askedBy(keys[0]!, partly), on: true }, { ...good, said: good.said.replace("Attic", "Cellar") }, { ...good, key: keys[1]!.publicKey() }, { ...good, by: "x" }, { key: good.key, on: true }]) {
    assert.deepEqual(seatOf(bad, place), { key: bad.key, on: false });
  }
  assert.equal(seatOf(good, { ...place, operator: 2 }).report, undefined);
  // A number, but no date.
  for (const more of [{ time: 9e15 }, { signed: { what: "commit", time: 9e15 } }, { refused: { why: "x", time: -9e15 } }] as const) assert.equal(seatOf(told(keys[0]!, more), place).report, undefined);
});

const text = (its: Parameters<typeof trustText>[0]) => trustText(its, 5010, now);

test("the members' words are compared with the session's clock, and a visitor hears if that differs from theirs", () => {
  const its = council(4, ours, ours, ours, theirs);
  assert.equal(trustText({ ...its, time: now }, 5010, now + 200_000), text(its));
  const early = trustText({ ...its, time: now }, 5010, now + 400_000);
  assert.match(early, /^4 members check every block.* The session's clock and yours are 7 minutes apart\. If yours is right, don't rely on this\. /);
  // One that answers with its members' old words can't do so unseen.
  assert.match(trustText({ ...its, time: now }, 5010, now + 86_400_000), /are 1,440 minutes apart/);
  assert.match(trustText(its, 5010, now + 400_000), /None of them is at work now/);
});

test("it says whom one has to trust with nobody, one, and four members", () => {
  assert.equal(text(council(1)), "The operator signs alone, and nobody checks it.");
  assert.match(text(council(2, ours)), /^1 member checks every block, and 1 has to sign with the operator\. The operator runs it itself\./);
  assert.match(text(council(2, theirs)), /runs none of them, so at least one other has to sign too\.$/);
  assert.match(text(council(4, ours, ours, ours, ours)), /^4 members check every block, and 3 have to sign.* runs all of them itself.* but not the operator\.$/);
  assert.match(text(council(4, ours, ours, ours, theirs)), /runs 3 of them, which is enough without the other\. It can't stop a wrong result/);
  assert.match(text(council(5, ours, ours, ours, theirs, theirs)), /runs 3 of them, so at least one other has to sign too\.$/);
  assert.match(text(council(4, theirs, theirs, theirs, theirs)), /runs none of them, so at least 3 others have to sign too\.$/);
  const [first, ...rest] = council(4, ours, ours, ours, theirs).members;
  const some = { threshold: 4, joining: [], isOnHub: true, members: [{ ...first!, on: false }, ...rest] };
  assert.match(text(some), /^3 of the council's 4 members have to sign with the operator\. 3 of them are at work now\. By their own word, the operator runs 3/);
  // Only what a member can sign now counts, whatever the session says of it.
  const cases: Partial<CouncilReport>[] = [{ state: "waiting" }, { signs: false }, { block: 4010 }, { time: now - 301_000 }];
  for (const no of cases) {
    const none = council(4, ...[ours, ours, ours, theirs].map((m) => ({ ...m, ...no })));
    assert.match(text(none), /^3 of .* None of them is at work now, so nothing is paid or committed until more are\. /, JSON.stringify(no));
  }
  assert.match(text({ ...some, isOnHub: false }), /^The hub on Stellar has other keys/);
  assert.match(text({ ...some, isOnHub: undefined }), /couldn't compare that with the hub/);
  // Nobody is called independent who has never said a word.
  const silent = council(4, ours, ours, ours, theirs);
  silent.members[3] = { key: keys[3]!.publicKey(), on: false };
  assert.match(text(silent), /runs all of them itself/);
});

test("a row says whose a member is and what it does", () => {
  const row = (more: Partial<CouncilReport>, on = true) => seatText(seatOf(told(keys[0]!, more, on), place), 5010, now);
  assert.deepEqual(row({ ...ours, name: "US server", where: "Portland", signed: { what: "commit", time: now - 120_000 } }), ["US server", "The operator, Flyby", "Portland", "On, at block 5,000", "A commit, 2 minutes ago"]);
  assert.equal(row({ ...ours, signed: { what: "cash-out", time: now - 120_000 } }).at(-1), "A withdrawal, 2 minutes ago");
  assert.equal(row(theirs)[1], "Ada, by its own word");
  assert.equal(row({})[1], "Not the operator, by its own word");
  assert.equal(row({}, false)[3], "Off, last heard 1 second ago, at block 5,000");
  assert.equal(row({ block: 10, signs: false })[3], "Catching up, at block 10, 5,000 behind");
  assert.equal(row({ signs: false })[3], "Caught up, at block 5,000");
  assert.equal(row({ refused: { why: "Our engine says something else of commit 1 of 4", time: now - 60_000 } })[3], "On, at block 5,000. Its engine got something else than it was asked to sign, 60 seconds ago: Our engine says something else of commit 1 of 4");
  // Whatever became of it since.
  assert.equal(row({ from: 4000 })[3], "On, at block 5,000. Signs no results, as it began with block 4,000");
  assert.equal(row({ except: "Signs nothing more of 1 of the session's contracts. It left a secret out" })[3], "On, at block 5,000. Signs nothing more of 1 of the session's contracts. It left a secret out");
  assert.equal(row({ open: 1 })[3], "On, at block 5,000. 1 request it can't decide on yet");
  assert.match(row({ open: 2, left: 3 })[3], /2 requests it can't decide on yet\. 3 requests it could neither sign nor call wrong, or had no room for$/);
  const refused = { why: "Our engine says something else of commit 1 of 4", time: now - 60_000 };
  for (const [more, on] of [[{ block: 10 }, true], [{ why: "The next block takes in arrival 3" }, true], [{ state: "waiting" }, true], [{ state: "stopped", why: "Block 7 differs" }, true], [{}, false]] as const) {
    assert.match(row({ ...more, refused }, on)[3], /asked to sign, 60 seconds ago: Our engine says something else/);
  }
  assert.match(row({ time: now - 2_400_000 })[3], /^Can't tell: it last spoke at 2027-01-15 07:20 UTC by its own clock, at block 5,000$/);
  assert.match(row({ state: "stopped", why: "Block 7 comes out differently" })[3], /^Refuses to sign: Block 7/);
  assert.match(row({ why: "The session's clock is 40 seconds ahead of this member's. One of the two is wrong" })[3], /^Waits at block 5,000: The session's clock/);
  assert.equal(seatText({ key: keys[0]!.publicKey(), on: false }, 1)[3], "Not heard since the session last started");
  assert.match(row({ why: "Its disk is nearly full" }, false)[3], /^Off, last heard 1 second ago, at block 5,000\. It last said: Its disk is nearly full$/);
  // Whatever one of them says, the others are shown.
  const odd = { state: "watching", block: 1, signs: true, time: 9e15 } as const;
  assert.equal(seatText({ key: keys[0]!.publicKey(), on: true, report: odd }, 5010, now)[3], "What it said can't be shown");
});

test("only a member that can sign now counts as at work", () => {
  const does = (more: Partial<CouncilReport>, on = true) => works(seatOf(told(keys[0]!, more, on), place), 5010, now);
  assert(does({}));
  // What it said long ago, shown again as new, is not enough.
  const cases: Partial<CouncilReport>[] = [{ block: 4010 }, { signs: false }, { state: "stuck" }, { why: "Its Stellar server doesn't answer" }, { time: now - 301_000 }, { time: now + 301_000 }];
  for (const more of cases) assert(!does(more), JSON.stringify(more));
  assert(!does({}, false));
});

test("a transaction tells who signed it", () => {
  const signatures = [0, 1, 3].map((signer) => ({ signer, signature: Buffer.alloc(64) }));
  const tx = new TransactionBuilder(new Account(keys[0]!.publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(new Contract(HUB).call("commit", nativeToScVal(1, { type: "u32" }), xdr.ScVal.scvVec(signatures.map((one) => nativeToScVal(one, { type: { signer: ["symbol", "u32"], signature: ["symbol", "bytes"] } }))))).setTimeout(0).build();
  assert.deepEqual(signersIn(tx.toXdr(), Networks.TESTNET, HUB), [0, 1, 3]);
  assert.equal(signersIn(tx.toXdr(), Networks.TESTNET, new Contract("CBSWHC3CNQT4O7UYOPUMPSU6YPMIKNESLQCPFVBMBA6LLCWZDYVV6T6P").contractId()), undefined);
});
