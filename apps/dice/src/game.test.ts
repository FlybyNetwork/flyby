import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import * as sdk from "@flyby/sdk";
import { FlybyRandom, flyby_engine } from "@flyby/sdk/bindings/flyby_random.ts";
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
const { sayDraw } = await import("../../draws.ts");
const { Dice, dice } = await import("./dice.ts");

const contracts = { home: "CDD427BKSTWLHQEQ3UNRNBP2JNIP7UAWEYOEOKPB2A3F642LHZHRHGXI", app: "11111111111111111111111111111111" };
const keys = { stellar: new Uint8Array(32).fill(7), engine: new Uint8Array(32).fill(8) };
const { key: secret, prove } = sdk.randomProver(new Uint8Array(32).fill(5));
const key = await secret;

test("the page signs what the contract on Stellar reads", () => {
  // The contract's own test takes the same file.
  const [user, home, account, signature] = readFileSync(new URL("../stellar/src/keep.txt", import.meta.url), "utf8").split("\n");
  const seed = new Uint8Array(32).fill(1);
  const player = Keypair.fromRawEd25519Seed(seed);
  assert.equal(player.publicKey(), user);
  assert.equal(Buffer.from(wordOf(player, home!, account!)).toString("hex"), signature);
});

/** A roll as the session's events tell it. */
async function rolled(seed: number, count: bigint, block: bigint) {
  const request = { app: new Uint8Array(32), tag: 1n, count, seed: new Uint8Array(32).fill(seed) };
  const proof = await prove(request);
  const name = new TextEncoder().encode("flyby_random/val");
  const value = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array([...name, ...proof.point])));
  const { app, ...fields } = request;
  return {
    face: 1 + new DataView(value.buffer).getUint32(0) % 6,
    asked: { topics: { app }, fields: { ...fields, key }, blockHeight: block },
    answered: { topics: { app }, fields: { tag: 1n, count, proof, value }, blockHeight: block + 3n },
  };
}

type Kind = "asked" | "answered" | "landed";
for (const [kind, of] of [["asked", flyby_engine.v0_1.RandomRequestEvent], ["answered", flyby_engine.v0_1.RandomEvent], ["landed", dice.v0_1.RollEvent]] as [Kind, typeof dice.v0_1.RollEvent][]) {
  mock.method(of, "filter", ((about: object) => ({ kind, ...about })) as never);
  mock.method(of, "decode", ((e: { kind: Kind; event: object }) => (e.kind === kind ? e.event : null)) as never);
}
/** The engine looks at this many events for a page, whether a filter lets them through or not. */
const LOOKS = 1000;
/** A session on which these rolls landed. Those of a `game` that isn't this one's are other players'. */
function landedOn(all: (Awaited<ReturnType<typeof rolled>> & { game?: bigint })[]) {
  type Look = { filters: { kind: Kind; topics: { delegation?: bigint } }[]; limit: number; cursor?: string; start?: { order: string; anchor: { blockHeight?: bigint } } };
  const client = { getEvents: async ({ filters, limit, cursor, start }: Look) => {
    const [order, at, skipped] = cursor ? JSON.parse(cursor) as [string, string | null, number] : [start!.order, start!.anchor.blockHeight?.toString() ?? null, 0];
    const kinds = filters.map(({ kind }) => kind);
    const log = all.flatMap(({ asked, answered, face, game = 1n }) => [
      { kind: "asked" as const, game, event: asked, blockHeight: asked.blockHeight }, { kind: "answered" as const, game, event: answered, blockHeight: answered.blockHeight },
      { kind: "landed" as const, game, event: { topics: { delegation: game }, fields: { face: BigInt(face), lost: 7n } }, blockHeight: answered.blockHeight },
    ]).filter(({ kind }) => kinds.includes(kind)).sort((a, b) => Number(a.blockHeight - b.blockHeight));
    if (order === "descending") log.reverse();
    const left = log.filter(({ blockHeight }) => at === null || (order === "ascending" ? blockHeight >= BigInt(at) : blockHeight <= BigInt(at))).slice(skipped);
    const events = [];
    let looked = 0;
    for (; looked < Math.min(LOOKS, left.length) && events.length < limit; looked++) {
      const { kind, game } = left[looked]!;
      if (kind !== "landed" || filters.some((one) => one.kind === kind && one.topics.delegation === game)) events.push({ event: left[looked], blockHeight: left[looked]!.blockHeight });
    }
    return { events, nextCursor: looked < left.length ? JSON.stringify([order, at, skipped + looked]) : null };
  } };
  return { all, game: new Game({ client, status: { network, random: contracts.app }, wallet: () => ({}) } as never, contracts, keys) };
}
const ROLL = { delegation: 1n, seed: "09".repeat(32), key, slot: { tag: 1n, count: 2n }, since: 13n };
/** Somebody else's, who has a game of their own. */
const theirs = async (seed: number, block: bigint) => {
  const roll = await rolled(seed, 1n, block);
  return { ...roll, game: 2n, asked: { ...roll.asked, fields: { ...roll.asked.fields, tag: 2n } }, answered: { ...roll.answered, fields: { ...roll.answered.fields, tag: 2n } } };
};

test("the proof is of this roll, and holds only with the face it had on the session and the operator's key", async () => {
  const [before, mine] = [await rolled(3, 1n, 10n), await rolled(9, 2n, 20n)];
  const { game, all } = landedOn([before, mine]);
  const { face, lost, isLast, is, asked, answered } = (await game.proof(ROLL))!;
  assert.deepEqual([face, lost, isLast, is, asked, answered], [mine.face, 7, true, "same", 20n, 23n]);
  // Somebody sent the same seed in a game of theirs, and both landed at once.
  all.push({ ...(await theirs(9, 20n)) });
  assert.deepEqual(await game.proof(ROLL).then((proof) => [proof!.is, proof!.face]), ["same", mine.face]);
  all[1] = { ...mine, face: mine.face % 6 + 1 };
  assert.equal((await game.proof(ROLL))!.is, "wrong");
  all[1] = mine;
  assert.equal((await game.proof({ ...ROLL, key: new Uint8Array(32).fill(4) }))!.is, "wrong");
  assert.equal((await game.proof({ ...ROLL, slot: { tag: 8n, count: 2n } }))!.is, "tag");
  // The page still has to know that it landed, and as what.
  const blind = (await game.proof({ ...ROLL, key: undefined }))!;
  assert.deepEqual([blind.face, blind.isLast, blind.is], [mine.face, true, undefined]);
  // Asked for under another contract.
  const other = { app: new Uint8Array(32).fill(6) } as typeof mine.asked.topics;
  all[1] = { ...mine, asked: { ...mine.asked, topics: other }, answered: { ...mine.answered, topics: other } };
  assert.equal((await game.proof(ROLL))!.is, "wrong");
  // It is in the air, or never got there.
  all[1] = { ...mine, game: 3n };
  assert.equal(await game.proof(ROLL), undefined);
  await assert.rejects(game.proof({ ...ROLL, seed: "aa".repeat(32) }), /no longer has this roll, or never got it/);
});

/** This many of other players, one in each block from there on. */
const crowd = async (many: number, block: bigint) => {
  const one = await theirs(100, 0n);
  return Array.from({ length: many }, (_, i) => ({
    ...one, asked: { ...one.asked, blockHeight: block + BigInt(i) }, answered: { ...one.answered, blockHeight: block + BigInt(i) },
  }));
};

test("any roll of the round is found, however many of others came before and after it, and also once the game is over", async () => {
  const mine = await rolled(9, 2n, 2000n);
  const tabs = [await rolled(4, 1n, 1990n), await rolled(5, 3n, 2010n)];
  const { game, all } = landedOn([...await crowd(1100, 100n), ...tabs, mine, ...await crowd(1100, 3000n)]);
  assert.equal(game.delegation, undefined);
  // From long before it, and from right before it.
  for (const since of [50n, 1995n]) {
    const { face, is, isLast } = (await game.proof({ ...ROLL, since }))!;
    assert.deepEqual([face, is, isLast], [mine.face, "same", false], "another tab rolled after it");
  }
  all.splice(all.indexOf(tabs[1]!), 1);
  assert.equal((await game.proof({ ...ROLL, since: 50n }))!.isLast, true, "nobody else rolled in this game");
});

test("a roll without an answer hasn't landed, and one that never arrived isn't there, however busy it is", async () => {
  // The page read the game in the block that the roll before landed in.
  const before = await rolled(3, 1n, 600n);
  const mine = await rolled(9, 2n, 610n);
  const { game, all } = landedOn([...await crowd(60, 500n), before, { ...mine, game: 3n }]);
  const roll = { ...ROLL, since: 603n };
  assert.equal(await game.proof(roll), undefined);
  all.pop();
  await assert.rejects(game.proof(roll), /no longer has this roll, or never got it/);
  // There is an end to how far it looks.
  all.push(...await crowd(21_000, 700n), await rolled(9, 2n, 30_000n));
  await assert.rejects(game.proof(roll), /couldn't find this roll among so many others/);
});

test("of all numbers that a seed and a key can give, only the one whose count was known before is the one", async () => {
  const faces = new Set<number>();
  for (let count = 1n; count <= 8n; count++) {
    const mine = await rolled(9, count, 20n), { game } = landedOn([mine]);
    faces.add(mine.face);
    const is = async (known?: bigint) => (await game.proof({ ...ROLL, slot: known === undefined ? undefined : { tag: 1n, count: known } }))!.is;
    assert.deepEqual([await is(3n), await is()], [count === 3n ? "same" : "count", "unread"], `count ${count}`);
  }
  assert(faces.size > 2, "others were to be had");
  // As when another tab rolls between the try and this roll.
  assert.match(sayDraw("count", "This 4", "rolls")[0], /can't rule out another number/);
  assert.doesNotMatch(sayDraw("count", "This 4", "rolls")[0], /checks out|picked|operator may/);
});

test("ahead of a roll the page has the session try one, and a press waits for no answer", async (t) => {
  t.mock.method(FlybyRandom.v0_1.key, "view", async () => ({ value: key }));
  t.mock.method(Dice.v0_1.roll, "invocation", () => ({}) as never);
  t.mock.method(flyby_engine.v0_1.RandomRequestEvent, "decode", ((fields: object) => ({ fields })) as never);
  t.mock.method(dice.v0_1.RollEvent, "decode", ((e: object) => e) as never);
  let height = 40n;
  t.mock.method(Dice.v0_1.play, "view", (async () => ({ value: {}, stateBlockHeight: height })) as never);
  const tried: { args: { seed: Uint8Array }; caller: string }[] = [];
  const says = (tag: bigint, count: bigint) => async () => ({ events: [{ tag, count }] });
  let answer: () => Promise<{ events: object[] }> = says(7n, 5n);
  t.mock.method(Dice.v0_1.roll, "view", ((asks: typeof tried[number]) => (tried.push(asks), answer())) as never);
  let page: { read(): Promise<object>; take(events: object[]): boolean; show(now: object): void };
  let sent = 0;
  const game = new Game({ status: { network, hub, operator: 3, random: contracts.app }, client: {}, record: async () => ({ delegation: 7n }), arrived: async () => true,
    wallet: () => ({ account: { address: "P" }, executeAndWait: async () => { sent = performance.now(); return {}; } }), watch: (given: typeof page) => { page = given; } } as never, contracts, keys);
  const blocks: bigint[] = [];
  game.watch({ isOld: () => false } as never, (_face, _pot, _lost, block) => blocks.push(block), () => {});
  const settled = async () => { for (let i = 0; i < 20; i++) await turn(); };
  const land = async (delegation = 7n) => { page.take([{ topics: { delegation }, fields: { face: 2n, pot: 2n, lost: 0n }, block: 30 }]); await settled(); };
  let roll: Rolled | undefined;
  const count = async () => { await game.roll((sent) => { roll = sent; }); return roll!.slot?.count; };
  await game.resume();
  await settled();
  assert.deepEqual([await count(), roll!.key], [5n, key]);
  assert.deepEqual([tried[0]!.caller, tried[0]!.args.seed.some(Boolean)], ["P", false], "the seed is not in it");
  answer = says(7n, 6n);
  await land(8n);
  assert.deepEqual([tried.length, blocks], [1, []], "another game's");
  await land();
  assert.deepEqual(blocks, [30n]);
  assert.deepEqual([await count(), await count()], [6n, undefined], "each is for one roll");
  answer = says(8n, 1n);
  await land();
  assert.deepEqual([await count(), roll!.slot?.tag], [1n, 8n], "it is another game's, which the proof says");
  // It is slow, or silent.
  const late: ((it: { events: object[] }) => void)[] = [];
  answer = () => new Promise((done) => late.push(done));
  await land();
  const start = performance.now();
  assert.equal(await count(), undefined);
  assert(sent - start < 5, `sent after ${sent - start} ms`);
  late[0]!({ events: [{ tag: 7n, count: 7n }] });
  await settled();
  assert.equal(await count(), undefined, "an answer from before the last roll says nothing of the next");
  // What failed is asked for again once the die lies there.
  answer = async () => { throw new Error("no answer"); };
  await land();
  answer = says(7n, 9n);
  const seen = async (rolling: boolean) => ({ ...(await page.read()), now: { rolling } });
  page!.show(await seen(true));
  const before = tried.length;
  // A roll is in a later block than any that was read before it.
  height = 30n;
  await page!.read();
  await count();
  assert.equal(roll!.since, 40n);
  // It was read before the last roll, or while that was being sent.
  const old = await seen(false);
  await count();
  page!.show(old);
  const sending = game.roll(() => {}), beside = await seen(false);
  await sending;
  page!.show(beside);
  assert.equal(tried.length, before);
  page!.show(await seen(false));
  await settled();
  assert.deepEqual([tried.length, await count()], [before + 1, 9n]);
});

test("the first roll of a new game is the first of its tag", async (t) => {
  t.mock.method(FlybyRandom.v0_1.key, "view", async () => ({ value: key }));
  t.mock.method(Dice.v0_1.roll, "invocation", () => ({}) as never);
  const game = new Game({ status: { network, hub, operator: 3, random: contracts.app }, client: {}, record: async () => undefined, arrived: async () => true, hasRoom: async () => {},
    wallet: () => ({ account: { address: "P" }, executeAndWait: async () => ({}) }) } as never, contracts, keys);
  const steps: string[] = [];
  const start = game.start((step) => steps.push(step));
  for (let i = 0; i < 20; i++) await turn();
  assert.deepEqual(steps, ["Locking your record on Stellar"]);
  calls.splice(0).forEach(({ answer }) => answer(true));
  await start;
  assert.deepEqual(steps.slice(1), ["Your record is locked. Waiting for the session"]);
  let first: Rolled | undefined;
  await game.roll((roll) => { first = roll; });
  assert.deepEqual([first!.delegation, first!.slot?.count, first!.key], [game.delegation, 1n, key]);
});

const hub = "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F";
const network = { rpcUrl: "http://127.0.0.1:1", passphrase: "Test", friendbot: "" };
const player = () => new Game({ status: { network, hub, operator: 3 }, wallet: () => ({}) } as never, contracts, keys);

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
  const flyby = { status: { network, hub, operator: 3 }, wallet: () => ({ account: { address: "P" } }), record: async () => record, hasRoom: async () => {}, arrived: async () => true };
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
  const flyby = { status: { network, hub, operator: 3 }, wallet: () => ({ account: { address: "P" } }), record: async () => record, arrived: async () => true };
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
