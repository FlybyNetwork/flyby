import assert from "node:assert/strict";
import { mock, test } from "node:test";
import * as sdk from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { FlybyRandom, flyby_engine } from "@flyby/sdk/bindings/flyby_random.ts";

const address = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const [APP, RANDOM] = [address(7), address(2)];
const prover = sdk.randomProver(new Uint8Array(32).fill(3));
/** What the operator's account on Stellar says. */
let onStellar: Uint8Array | undefined = await prover.key;
/** What pages put on Stellar, and why that fails. */
const put: string[] = [];
let noStellar: Error | undefined;
mock.module("@flyby/sdk", { namedExports: { ...sdk, putSecret: async (_: unknown, secret: Uint8Array) => { if (noStellar) throw noStellar; put.push(hex(secret)); }, randomKeyOf: async () => onStellar && { key: onStellar, since: 1 } } });
const kept = new Map<string, string>();
Object.assign(globalThis, { localStorage: new Proxy({
  getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key),
}, { ownKeys: () => [...kept.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) }) });
const { Secrets } = await import("./secrets.ts");

const TERMS = address(9);
type Asked = { count: bigint; hashes: Uint8Array[]; secrets: (Uint8Array | null)[]; part?: Uint8Array };

/** A session whose random contract has one request, with tag 5, and the events of all it had. */
function session(prove = prover.prove) {
  const events: object[] = [];
  let request: Asked | undefined, count = 0n, opens = 0;
  const { RandomRequestEvent, RandomSealEvent, RandomEvent, RandomOpenEvent } = flyby_engine.v0_1;
  for (const [name, kind] of Object.entries({ RandomRequestEvent, RandomSealEvent, RandomEvent, RandomOpenEvent })) {
    mock.method(kind, "filter", () => ({}));
    mock.method(kind, "decode", (event: { name: string }) => (event.name === name ? event : null));
  }
  mock.method(FlybyRandom.v0_1.sealed, "view", async () => ({
    value: request ? { terms: TERMS, hashes: request.hashes, secrets: request.secrets, answer: request.part ? { value: request.part, at: 0n } : null } : null,
  }));
  mock.method(FlybyRandom.v0_1.open, "invocation", (_to: unknown, _gas: unknown, args: object) => args);
  const say = (name: string, fields: object) => events.unshift({ event: { name, topics: { app: APP }, fields: { tag: 5n, count, ...fields } }, blockHeight: BigInt(events.length + 1) });
  const flyby = {
    status: { random: toBase58(RANDOM) },
    client: { getEvents: async () => ({ events, nextCursor: null }) },
  } as unknown as sdk.Flyby;
  return {
    secrets: new Secrets(flyby, APP, "test"),
    opens: () => opens,
    async ask(...hashes: Uint8Array[]) {
      count++;
      request = { count, hashes, secrets: hashes.map(() => null) };
      const seed = await seedOf(hashes);
      say("RandomRequestEvent", { seed, key: await prover.key });
      say("RandomSealEvent", { terms: TERMS, hashes });
    },
    async answer() {
      const proof = await prove({ app: APP, tag: 5n, count, seed: await seedOf(request!.hashes) });
      const value = new Uint8Array(await crypto.subtle.digest("SHA-256", Buffer.concat([Buffer.from("flyby_random/val"), proof.point])));
      say("RandomEvent", { proof, value });
      request!.part = value;
    },
    async open({ place, secret }: { place: bigint; secret: Uint8Array }) {
      opens++;
      request!.secrets[Number(place)] = secret;
      const isLast = request!.secrets.every(Boolean);
      const value = isLast ? await sdk.openedNumber(request!.part!, request!.secrets as Uint8Array[]) : null;
      say("RandomOpenEvent", { place, secret, value });
      if (isLast) request = undefined;
    },
  };
}
const seedOf = async (hashes: Uint8Array[]) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", Buffer.concat([Buffer.from("flyby_random/sea"), TERMS, ...hashes]))) as never;

test("a secret goes out only after the operator's part", async () => {
  const it = session();
  await it.secrets.readKey();
  const hash = await it.secrets.make();
  await it.ask(hash);
  const opened = it.secrets.open(5n, (args) => it.open(args as never));
  await new Promise((done) => setTimeout(done, 60));
  assert.equal(it.opens(), 0);
  assert.equal(await it.secrets.check(5n, hex(hash)), undefined, "it has no number yet");
  await it.answer();
  await opened;
  assert.equal(it.opens(), 1);
  assert.equal((await it.secrets.check(5n, hex(hash)))?.is, "same");
  // What is over is not opened again.
  await it.secrets.open(5n, async () => assert.fail("opened twice"));
});

test("a call whose answer was lost is not sent again if it ran, and is if it didn't", async () => {
  for (const runs of [true, false]) {
    const it = session();
    const hash = await it.secrets.make();
    await it.ask(hash);
    await it.answer();
    let calls = 0;
    await it.secrets.open(5n, async (args) => {
      if (!calls++) {
        if (runs) await it.open(args as never);
        throw new sdk.NoAnswer("lost");
      }
      await it.open(args as never);
    });
    assert.deepEqual([calls, it.opens()], [runs ? 1 : 2, 1]);
  }
});

test("with two on one number the number waits for the other one's secret", async () => {
  const it = session();
  await it.secrets.readKey();
  const mine = await it.secrets.make();
  const theirs = await sdk.randomSecret();
  await it.ask(theirs.hash, mine);
  await it.answer();
  const open = () => it.secrets.open(5n, (args) => it.open(args as never));
  await open();
  // A reload looks again.
  await open();
  assert.equal(it.opens(), 1);
  assert.equal(await it.secrets.check(5n, hex(mine)), undefined);
  await it.open({ place: 0n, secret: theirs.secret });
  assert.equal((await it.secrets.check(5n, hex(mine)))!.is, "same");
});

test("a secret that this browser doesn't have can't be opened, and it says so", async () => {
  const it = session();
  const hash = await it.secrets.make();
  await it.ask(hash);
  await it.answer();
  it.secrets.forget(hex(hash));
  await assert.rejects(it.secrets.open(5n, async () => assert.fail("opened")), /doesn't have the secret/);
  await assert.rejects(it.secrets.check(5n, "00"), /can't be checked/);
});

test("the check tells what this browser can't rule out, and what is wrong", async () => {
  const run = async (it: ReturnType<typeof session>) => {
    const hash = await it.secrets.make();
    await it.ask(hash);
    await it.answer();
    await it.secrets.open(5n, (args) => it.open(args as never));
    return hex(hash);
  };
  let it = session();
  // Without the key from Stellar.
  let hash = await run(it);
  assert.equal((await it.secrets.check(5n, hash))?.is, "unread");
  // In another browser.
  await it.secrets.readKey();
  hash = await run(it);
  it.secrets.forget(hash);
  assert.equal((await it.secrets.check(5n, hash))?.is, "unread");
  // The operator uses another key than the one on Stellar.
  it = session(sdk.randomProver(new Uint8Array(32).fill(4)).prove);
  await it.secrets.readKey();
  assert.equal((await it.secrets.check(5n, await run(it)))?.is, "wrong");
  // It showed another part before the secret was out.
  it = session();
  await it.secrets.readKey();
  hash = await run(it);
  const place = `test-secret-${hash}`;
  kept.set(place, JSON.stringify({ ...JSON.parse(kept.get(place)!), part: "00".repeat(32) }));
  assert.equal((await it.secrets.check(5n, hash))?.is, "wrong");
});

test("secrets of long ago are forgotten", async () => {
  const it = session();
  const hash = hex(await it.secrets.make());
  const place = `test-secret-${hash}`;
  session();
  assert(kept.has(place));
  kept.set(place, JSON.stringify({ ...JSON.parse(kept.get(place)!), since: Date.now() - 9 * 86_400_000 }));
  session();
  assert(!kept.has(place));
});

test("a secret that the session doesn't take goes to Stellar, once", async (t) => {
  t.mock.method(console, "warn", () => {});
  const it = session(), hash = await it.secrets.make();
  await it.ask(hash);
  await it.answer();
  const refuse = async () => { throw new Error("No"); };
  noStellar = new Error("No answer from Stellar");
  await assert.rejects(it.secrets.open(5n, refuse), /^Error: No$/);
  noStellar = undefined;
  await assert.rejects(it.secrets.open(5n, refuse), /It's on Stellar now/);
  await assert.rejects(it.secrets.open(5n, refuse), /It's on Stellar now/);
  assert.equal(put.length, 1);
  assert.equal(hex(await sdk.secretHash(Buffer.from(put[0]!, "hex"))), hex(hash));
});

test("a call that hangs doesn't keep the secret from Stellar, and one that is through does", async (t) => {
  put.length = 0;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const turns = async () => { for (let i = 0; i < 50; i++) await new Promise(setImmediate); };
  for (const [hangs, count] of [[false, 0], [true, 1]] as const) {
    const it = session(), hash = await it.secrets.make();
    await it.ask(hash);
    await it.answer();
    let done = () => {};
    const opened = it.secrets.open(5n, async (args) => {
      if (hangs) await new Promise<void>((then) => { done = then; });
      await it.open(args as never);
    });
    await turns();
    t.mock.timers.tick(8001);
    await turns();
    assert.equal(put.length, count);
    done();
    await opened;
  }
});

test("a number whose secrets were only put down is asked for by whoever has one of them", async () => {
  const it = session(), [mine, theirs] = [await it.secrets.make(), await it.secrets.make()];
  await it.ask(mine, theirs);
  await it.answer();
  const { value } = await FlybyRandom.v0_1.sealed.view({} as never);
  value!.secrets.fill(new Uint8Array(32) as never);
  await it.secrets.open(5n, (args) => it.open(args as never));
  assert.equal(it.opens(), 1);
});
