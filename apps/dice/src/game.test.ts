import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import * as sdk from "@flyby/sdk";
import { localStorage } from "../../pretend.ts";
import { Address, contract, Keypair, nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";

/** What went to Stellar. */
const sent: { call: { user: string; account: string; signature: Uint8Array }; payer: string; from: object }[] = [];
/** The calls of the browser's key, as they are made and as Stellar takes them. */
const calls: { name: string; answer: (isTaken: boolean) => void }[] = [];
const slow = (name: string) => {
  const { promise, resolve: answer } = Promise.withResolvers<boolean>();
  calls.push({ name, answer });
  return { sign: async () => {}, send: async () => {
    if (!(await promise)) throw new contract.SentTransaction.Errors.SendFailed("Refused");
    return { result: { unwrap: () => 8n } };
  } };
};
/** How long Stellar has for each offer, and how many seconds its clock is ahead of this one. */
const limits: number[] = [];
let ahead = 0;
const funded: string[] = [];
/** What the contract answers of whom. */
let bests: Record<string, { account?: string; best: number }> = {};
/** The accounts that Stellar knows. */
const known = new Set<string>();
let events: { value: xdr.ScVal; txHash: string }[] = [];
let asked: { filters: { contractIds: string[]; topics: string[][] }[]; startLedger: number } | undefined;
mock.module("@flyby/sdk", { namedExports: {
  ...sdk,
  randomKeyOf: async () => undefined,
  friendbot: async (_: unknown, address: string) => void funded.push(address),
  openRpc: () => ({
    getAccount: async (address: string) => { if (!known.has(address)) throw new Error("Not found"); },
    getLatestLedger: async () => ({ sequence: 100, closeTime: Math.floor(Date.now() / 1000) + ahead }),
    getEvents: async (ask: typeof asked) => (asked = ask, { events }),
  }),
} });
mock.module("@flyby/sdk/bindings/stellar/dice/index.js", { namedExports: { Client: class {
  options;
  constructor(options: { publicKey: string }) { this.options = options; }
  keep = async (call: object) => ({ call, payer: this.options.publicKey });
  offer = async (_: object, { timeoutInSeconds }: { timeoutInSeconds: number }) => (limits.push(timeoutInSeconds), slow("offer"));
  delegate = async () => slow("delegate");
  request_undelegation = async () => slow("bring home");
  rollback = async () => slow("take back");
  best_of = async ({ who }: { who: string }) => ({ result: { unwrap: () => ({ user: who, best: 0, ...bests[who] }) } });
  table = async () => ({ result: [] });
} } });
mock.module("../../agree.ts", { namedExports: { sendAs: async (tx: object, from: object) => (sent.push({ ...tx, from } as never), { unwrap() {} }) } });
const { Game, wordOf } = await import("./game.ts");
type Rolled = import("./game.ts").Rolled;
const { Secrets } = await import("../../secrets.ts");
const { Dice, dice } = await import("./dice.ts");

const contracts = { home: "CDD427BKSTWLHQEQ3UNRNBP2JNIP7UAWEYOEOKPB2A3F642LHZHRHGXI", app: "11111111111111111111111111111111" };
const keys = { stellar: new Uint8Array(32).fill(7), engine: new Uint8Array(32).fill(8) };

test("the page signs what the contract on Stellar reads", () => {
  // The contract's own test takes the same file.
  const [user, home, account, signature] = readFileSync(new URL("../stellar/src/keep.txt", import.meta.url), "utf8").split("\n");
  const seed = new Uint8Array(32).fill(1);
  const player = Keypair.fromRawEd25519Seed(seed);
  assert.equal(player.publicKey(), user);
  assert.equal(Buffer.from(wordOf(player, home!, account!)).toString("hex"), signature);
});

/** A session on which dice landed in these blocks, those of game 1 among those of others. */
function landedOn(...all: { game?: bigint; face: number; block: bigint }[]) {
  mock.method(dice.v0_1.RollEvent, "filter", ((about: object) => about) as never);
  mock.method(dice.v0_1.RollEvent, "decode", ((e: object) => e) as never);
  const client = { getEvents: async ({ filters, start }: { filters: { topics: { delegation: bigint } }[]; start: { order: string; anchor: { blockHeight?: bigint } } }) => {
    const mine = all.filter(({ game = 1n, block }) => game === filters[0]!.topics.delegation && block >= (start.anchor.blockHeight ?? 0n));
    const events = mine.map(({ face, block }) => ({ event: { fields: { face: BigInt(face), lost: 7n } }, blockHeight: block }));
    return { events: start.order === "descending" ? events.reverse() : events, nextCursor: null };
  } };
  const sentTo: unknown[] = [];
  const game = new Game({ client, status: { network, random: contracts.app }, wallet: () => ({ account: { address: "P" }, executeAndWait: async ({ invocation }: { invocation: unknown }) => sentTo.push(invocation) }) } as never, contracts, keys);
  return { game, all, sentTo };
}
const ROLL = { delegation: 1n, hash: "09".repeat(32), since: 13n };

test("the proof is of this roll, and holds only with the face it had on the session", async (t) => {
  // It begins with 2, which is a 3.
  const number = Uint8Array.from([0, 0, 0, 2, ...new Uint8Array(28)]);
  let found: object | undefined = { is: "same", number, opened: 20n };
  const check = t.mock.method(Secrets.prototype, "check", (async () => found) as never);
  const { game, all } = landedOn({ face: 5, block: 10n }, { game: 2n, face: 6, block: 20n }, { face: 3, block: 20n });
  const { face, lost, isLast, first, is } = (await game.proof(ROLL))!;
  assert.deepEqual([face, lost, isLast, first, is], [3, 7, true, 2, "same"]);
  assert.deepEqual(check.mock.calls[0]!.arguments, [1n, ROLL.hash, 14n]);
  all.push({ face: 4, block: 25n });
  assert.equal((await game.proof(ROLL))!.isLast, false, "another tab has rolled since");
  all[2]!.face = 4;
  assert.equal((await game.proof(ROLL))!.is, "wrong");
  // Somebody put the secret down, and the die landed later.
  [all[2]!.face, all[2]!.block] = [3, 22n];
  assert.equal((await game.proof(ROLL))!.is, "same");
  all.splice(2, 2);
  await assert.rejects(game.proof(ROLL), /shows no die for this number/);
  found = undefined;
  assert.equal(await game.proof(ROLL), undefined, "it hasn't landed");
});

test("a roll sends the hash of a secret that this browser keeps, and says so before it does", async (t) => {
  t.mock.method(Dice.v0_1.play, "view", (async () => ({ value: {}, stateBlockHeight: 40n })) as never);
  t.mock.method(Dice.v0_1.roll, "invocation", ((_app: unknown, _gas: unknown, { hash }: { hash: Uint8Array }) => Buffer.from(hash).toString("hex")) as never);
  const { game, sentTo } = landedOn();
  Object.assign(game, { delegation: 7n });
  await game.now();
  let roll: Rolled | undefined;
  await game.roll((asked) => {
    assert.deepEqual(sentTo, []);
    roll = asked;
  });
  assert.deepEqual([sentTo, roll!.delegation, roll!.since], [[roll!.hash], 7n, 40n]);
  const kept = JSON.parse(localStorage.getItem(`dice-secret-${roll!.hash}`)!) as { secret: string };
  assert.equal(Buffer.from(await sdk.secretHash(Buffer.from(kept.secret, "hex"))).toString("hex"), roll!.hash);
});

const hub = "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F";
const network = { rpcUrl: "http://127.0.0.1:1", passphrase: "Test", friendbot: "" };
const player = () => new Game({ status: { network, hub, operator: 3, random: contracts.app }, wallet: () => ({}) } as never, contracts, keys);

test("an account that keeps a round signs the call itself, and a wallet's pays for it and may be new", async () => {
  const game = player();
  const [wallet, passkey, payer] = [Keypair.random().publicKey(), hub, Keypair.random()];
  const signers = [{ address: wallet }, { address: wallet }, { address: passkey, payer }];
  for (const from of signers) {
    await game.keep({ address: from.address, how: "wallet", signer: async () => from as never });
    known.add(wallet);
  }
  assert.deepEqual(funded, [wallet], "once, and never a passkey's account");
  assert.deepEqual(sent.map(({ payer, from }) => [payer, from]), [[wallet, signers[0]], [wallet, signers[1]], [payer.publicKey(), signers[2]]]);
  for (const { call: { user, account, signature } } of sent) {
    assert.equal(user, game.user);
    assert.deepEqual(signature, wordOf(Keypair.fromRawEd25519Seed(keys.stellar), contracts.home, account));
  }
  assert.deepEqual(sent.map(({ call }) => call.account), [wallet, wallet, passkey]);
});

test("the best round is this player's or that of the account that is signed in, whichever is better", async () => {
  const [game, account] = [player(), Keypair.random().publicKey()];
  bests = { [game.user]: { best: 40 }, [account]: { best: 60 } };
  assert.deepEqual(await game.onStellar(), { mine: { account: undefined, best: 40n }, best: 40n, table: [] });
  assert.deepEqual(await game.onStellar(account), { mine: { account: undefined, best: 40n }, best: 60n, table: [] });
  bests = { [game.user]: { account, best: 60 } };
  assert.deepEqual((await game.onStellar()).mine, { account, best: 60n });
});

test("the commit is the last of this player's, among those of this game and operator", async () => {
  const game = player();
  const by = (user: string, txHash: string) => ({ txHash, value: nativeToScVal({ key: Buffer.from(new Address(user).toScVal().toXDR()) }) });
  const other = Keypair.random().publicKey();
  events = [by(game.user, "old"), by(game.user, "new"), by(other, "theirs")];
  assert.equal(await game.commit(), "new");
  const [{ contractIds, topics }] = asked!.filters as [{ contractIds: string[]; topics: string[][] }];
  assert.deepEqual([contractIds, asked!.startLedger], [[hub], 76]);
  const words = topics[0]!.filter((topic) => topic !== "*").map((topic) => scValToNative(xdr.ScVal.fromXDR(topic, "base64")));
  assert(words.includes(3) && words.includes(contracts.home), String(words));
  events = [by(other, "theirs")];
  assert.equal(await game.commit(), undefined);
});

test("the calls of the browser's key go to Stellar one after the other, and a press before what nobody pressed for", async () => {
  let record: { delegation: bigint; rollback_from?: number } | undefined;
  const flyby = { status: { network, hub, operator: 3, random: contracts.app }, wallet: () => ({ account: { address: "P" } }), record: async () => record, hasRoom: async () => {}, arrived: async () => true };
  const game = new Game(flyby as never, contracts, keys);
  const settled = async () => { for (let i = 0; i < 20; i++) await turn(); };
  const names = () => calls.map(({ name }) => name);
  const first = game.offer("A");
  await settled();
  const second = game.offer("B").catch((e) => e);
  const start = game.start(() => {});
  await settled();
  assert.deepEqual(names(), ["offer"], "Stellar has not answered yet");
  calls[0]!.answer(true);
  await first;
  await settled();
  assert.deepEqual(names(), ["offer", "delegate"]);
  calls[1]!.answer(true);
  await start;
  await settled();
  assert.deepEqual(names(), ["offer", "delegate", "offer"]);
  // One that is refused holds nobody up.
  record = { delegation: 8n };
  const home = game.bringHome();
  calls[2]!.answer(false);
  assert((await second) instanceof contract.SentTransaction.Errors.SendFailed);
  await settled();
  assert.equal(names().at(-1), "bring home");
  record = undefined;
  calls[3]!.answer(true);
  assert.equal(await home, true);
  // Another tab has the same key.
  const other = new Game(flyby as never, contracts, keys);
  ahead = 20;
  const theirs = other.offer("C");
  await settled();
  const again = game.start(() => {});
  await settled();
  assert.deepEqual(names().slice(4), ["offer"]);
  calls[4]!.answer(true);
  await theirs;
  await settled();
  assert.deepEqual(names().slice(4), ["offer", "delegate"]);
  calls[5]!.answer(true);
  await again;
  ahead = 3600;
  const last = game.offer("D");
  await settled();
  calls[6]!.answer(true);
  await last;
  assert.deepEqual(limits.slice(0, 2), [30, 30]);
  assert(limits[2]! >= 49 && limits[2]! <= 50, "a slow clock would end it before it is sent");
  assert.equal(limits[3], 60, "and no press waits for longer");
  // Each has its answer from Stellar, or it would not know that it worked.
  assert.equal(game.delegation, 8n);
  const back = game.takeBack();
  await settled();
  calls[7]!.answer(true);
  await back;
  assert.deepEqual([names().at(-1), game.delegation], ["take back", undefined]);
});

test("a roll goes with the game it was in, however that ends or the next one opens", async () => {
  let record: { delegation: bigint } | undefined = { delegation: 7n };
  const flyby = { status: { network, hub, operator: 3, random: contracts.app }, wallet: () => ({ account: { address: "P" } }), record: async () => record, arrived: async () => true };
  const game = new Game(flyby as never, contracts, keys);
  await game.resume();
  assert.equal(game.delegation, 7n);
  // Another tab ended it and opened the next.
  record = { delegation: 8n };
  await game.resume();
  assert.equal(game.delegation, 8n);
  record = undefined;
  await game.bringHome();
  assert.equal(game.delegation, undefined);
});
