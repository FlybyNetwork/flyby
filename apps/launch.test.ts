import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test, type TestContext } from "node:test";
import * as sdk from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import type { App, Place } from "./launch.ts";
import { answering } from "./pretend.faucet.ts";
import { address, toldOf } from "./pretend.ts";

const code = (path: string) => readFileSync(new URL(`../contracts/${path}`, import.meta.url));
const built = createHash("sha256").update(code("engine/dice.rv32a")).update(code("stellar/flyby_dice.wasm")).digest("hex");
const PORT = toBase58(address(8));
const HOME = "CDD427BKSTWLHQEQ3UNRNBP2JNIP7UAWEYOEOKPB2A3F642LHZHRHGXI";

const flyby = {
  status: {
    network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" }, hub: HOME, operator: 1, port: PORT,
    tasks: toBase58(address(4)), random: toBase58(address(5)), keys: toBase58(address(9)), tokens: [{ engine: toBase58(address(6)) }], feeds: [{ engine: toBase58(address(7)) }],
  },
  faucet: async () => {},
  hasRoom: async () => {},
  arrived: async () => true,
  client: { getBalance: async () => ({ rawBalance: 1000n * sdk.TOKEN }) },
  wallet: () => ({ account: { address: address(2) } }),
};
let stale = false;
let canDeploy = false;
mock.module("./stale.ts", { namedExports: { isStale: () => stale } });
/** The app's record, while the hub has it as lent. One that was asked back goes home after so many looks. */
let record: { operator: number; engine_app: Uint8Array; rollback_from?: number; delegation?: bigint } | undefined, looks = 2;
const looked = () => { if (record?.rollback_from && !looks--) record = undefined; };
/** How far the pauses took the clock. */
let ahead = 0;
const real = Date.now;
Date.now = () => real() + ahead;
mock.module("node:timers/promises", { namedExports: { setTimeout: async (ms: number) => void (ahead += ms) } });
mock.module("@flyby/sdk", { namedExports: { ...sdk, uploadCode: async () => "hash", openRpc: () => ({ getSACBalance: async () => ({}), getLatestLedger: async () => ({ sequence: 0 }), getContractData: async () => toldOf(createHash("sha256").update(code("stellar/flyby_dice.wasm")).digest("hex")) }), openHub: () => ({ held: async () => ({ result: { records: 0 } }), url: async () => ({ result: undefined }), record: async () => (looked(), { result: record }) }), openFlyby: async () => flyby, deploy: async () => canDeploy ? address(3) : Promise.reject(new Error("no session")), lasting: async () => {} } });
/** What players still have in the old contract. */
let left: string | undefined;
let hasBets = false, holdsMoney = true;
/** What Stellar was sent. */
let sent: string[] = [];
mock.module("./owed.ts", { namedExports: { leftIn: async (_flyby: object, _owes: object, app: string) => (sent.push(`look ${app === toBase58(address(1)) ? "old" : "new"}${record ? " while it's open" : ""}`), left) } });
mock.module("./renew.ts", { namedExports: { renew: async () => {}, renewed: async () => {} } });
const { launch } = await import("./launch.ts");

/** What the contract on the session was told last about where it runs. */
let told: Place | undefined;
/** Runs the setup of an app whose contracts are on Stellar and on the session already. */
async function again(saved: object, result: () => unknown = () => null, ...flags: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "launch-"));
  const [file, out] = [join(dir, `app-${PORT}.json`), join(dir, "app.json")];
  const seeds = { stellar: "11".repeat(32), engine: "22".repeat(32) };
  writeFileSync(file, JSON.stringify({ ...seeds, home: HOME, app: toBase58(address(1)), funded: true, ...saved }));
  const args = process.argv;
  process.argv = ["node", "deploy.ts", "--dir", dir, "--out", out, ...flags];
  if (hasBets && saved && (saved as { joined?: boolean }).joined) record = { operator: 1, engine_app: address(1) };
  class Home { close = async () => ({ signAndSend: async () => { sent.push("close"); result(); Object.assign(record!, { rollback_from: 7 }); looks = 2; return { result: null }; } }); }
  try {
    await launch({
      stellar: "flyby_dice", engine: "dice.rv32a", Home, initialize: (_: unknown, place: Place) => (told = place, {}),
      deploy: async () => ({ signAndSend: async () => ({ result: { options: { contractId: HOME } } }) }),
      join: async (_: Home, { engine_app }: { engine_app: Uint8Array }) => ({ signAndSend: async () => { sent.push("join"); result(); if (hasBets) { assert(!record); record = { operator: 1, engine_app, delegation: 1n }; } return { result: null }; } }),
      owes: holdsMoney ? async () => ({ parts: [] }) : undefined,
      lends: hasBets ? { key: "table", close: (home: Home) => home.close(), rollback: () => assert.fail("it isn't gone") } : undefined,
    } as unknown as App<Home>);
    return JSON.parse(readFileSync(out, "utf8"));
  } finally {
    process.argv = args;
    Object.assign(saved, JSON.parse(readFileSync(file, "utf8")));
    rmSync(dir, { recursive: true });
  }
}

/** What the setup says, and why it ends. */
function heard(t: TestContext) {
  const [said, wrong]: [string[], string[]] = [[], []];
  t.mock.method(console, "log", (text: string) => void said.push(text));
  t.mock.method(console, "error", (text: string) => void wrong.push(text));
  t.mock.method(process, "exit", () => { throw new Error("exit"); });
  [canDeploy, record, sent, left] = [true, undefined, [], undefined];
  t.after(() => { [left, canDeploy, hasBets, holdsMoney, record] = [undefined, false, false, true, undefined]; });
  return { said, wrong };
}
type Kept = { hash: string; code?: string; app?: string; before?: object[]; stopped?: boolean; joined?: boolean };
const OLD = { hash: "of other code", home: HOME, app: toBase58(address(1)) };

test("a contract is replaced only once players have nothing in it, or when told to leave it there, and the old one is written down", async (t) => {
  const { said, wrong } = heard(t);
  left = "2 bets are open";
  for (const flag of ["--replace", "--keep-stellar"]) {
    const saved: Kept = { ...OLD };
    await assert.rejects(again(saved, undefined, flag), /^Error: exit$/);
    assert.match(wrong.pop()!, new RegExp(`2 bets are open.*node deploy.ts .* ${flag} --leave-open$`, "s"));
    assert.deepEqual([saved.app, saved.hash, saved.before], [OLD.app, OLD.hash, undefined]);
  }
  const saved: Kept = { ...OLD };
  sent = [];
  await again(saved, undefined, "--keep-stellar", "--leave-open");
  assert.equal(saved.app, toBase58(address(3)));
  assert.deepEqual(saved.before, [OLD]);
  // It still says what it leaves there.
  assert.deepEqual(sent, ["look old", "join", "look old"]);
  assert(said.some((line) => line.startsWith("2 bets are open")));
  left = undefined;
  said.length = 0;
  Object.assign(saved, { hash: "of newer code", code: "of newer code" });
  await again(saved, undefined, "--keep-stellar");
  assert.equal(saved.before?.length, 2);
  assert(!said.some((line) => line.includes("which was just replaced")));
});

test("a contract hears where the session keeps which Stellar account a key acts for", async (t) => {
  heard(t);
  told = undefined;
  await again({ ...OLD }, undefined, "--replace");
  assert.deepEqual(told!.keys, address(9));
});

test("what somebody put into the old contract while the new one came is told", async (t) => {
  const { said } = heard(t);
  // After the first look.
  const real = sent.push;
  sent.push = (...what: string[]) => { if (what[0] === "join") left = "Players still have 5 XLM there"; return real.apply(sent, what); };
  await again({ ...OLD }, undefined, "--replace");
  assert.deepEqual([...sent], ["look old", "join", "look old"]);
  assert(said.some((line) => line.startsWith(`In ${OLD.app}, which was just replaced: Players still have 5 XLM`)));
});

test("a contract that holds no money is replaced unasked, and its address is told", async (t) => {
  const { said } = heard(t);
  [holdsMoney, left] = [false, "2 bets are open"];
  const saved: Kept = { ...OLD };
  await again(saved, undefined, "--replace");
  assert.deepEqual(sent, ["join"]);
  assert(said.some((line) => line.startsWith("Replacing ") && line.includes(OLD.app)));
  assert.equal(saved.app, toBase58(address(3)));
});

test("an app with bets takes no new ones before it's looked at and replaced, and the new one does", async (t) => {
  const { wrong } = heard(t);
  hasBets = true;
  left = "2 bets are open";
  const saved: Kept = { ...OLD, joined: true };
  await assert.rejects(again(saved, undefined, "--replace"), /^Error: exit$/);
  assert.match(wrong.pop()!, /It takes no new bets now/);
  assert.deepEqual([sent, record], [["close", "look old"], undefined]);
  // Its next setups, which start.ts does by itself, don't open it again, and its page knows.
  saved.joined = undefined;
  sent = [];
  assert.equal((await again(saved)).stopped, true);
  assert.deepEqual(sent, []);
  left = undefined;
  const page = await again(saved, undefined, "--replace");
  assert.deepEqual([sent, page.stopped, page.app], [["look old", "join"], undefined, toBase58(address(3))]);
  assert.deepEqual(record, { operator: 1, engine_app: Buffer.from(address(3)), delegation: 1n });
});

test("one that can't be closed is left alone, unless told otherwise", async (t) => {
  const { wrong } = heard(t);
  hasBets = true;
  const saved: Kept = { ...OLD, joined: true };
  const refuses = () => { throw new Error("Transaction failed!"); };
  // One time isn't enough to say so.
  let times = 0;
  await again({ ...saved }, () => { if (!times++) refuses(); }, "--replace");
  assert.deepEqual([...sent], ["close", "close", "look old", "join"]);
  [sent, record] = [[], undefined];
  await assert.rejects(again(saved, refuses, "--replace"), /^Error: exit$/);
  assert.match(wrong.pop()!, /may still take bets\. The session that has its record hasn't let go of it yet\. Run this again in a minute\. To leave/);
  assert.deepEqual([[...new Set(sent)], saved.app], [["close"], OLD.app]);
});

test("a new contract on the session gets the record of the one before it, once that let go", async (t) => {
  heard(t);
  hasBets = true;
  const saved: Kept = { ...OLD, joined: true };
  await again(saved, undefined, "--keep-stellar");
  assert.deepEqual(sent, ["close", "look old", "join"]);
  assert.deepEqual(record, { operator: 1, engine_app: Buffer.from(address(3)), delegation: 1n });
});

test("an app that takes no new bets stays that way at the next setups, until it's told to go on", async (t) => {
  heard(t);
  hasBets = true;
  const saved: Kept = { hash: built, joined: true };
  assert.equal((await again(saved, undefined, "--stop")).stopped, true);
  saved.joined = undefined;
  for (let i = 0; i < 2; i++) assert.equal((await again(saved)).stopped, true);
  assert.deepEqual([sent, record], [["close"], undefined]);
  assert.equal((await again(saved, undefined, "--go-on")).stopped, undefined);
  await again(saved);
  assert.deepEqual([sent, record?.rollback_from], [["close", "join"], undefined]);
});

test("a session that is about to end gets no record back, and a record that stays away is told", async (t) => {
  const { said } = heard(t);
  hasBets = true;
  t.after(() => { Object.assign(flyby.status, { closing: undefined }); });
  record = { operator: 1, engine_app: address(1), rollback_from: 7 };
  looks = Infinity;
  Object.assign(flyby.status, { closing: true });
  await again({ hash: built });
  assert.deepEqual(sent, []);
  Object.assign(flyby.status, { closing: undefined });
  await again({ hash: built }, undefined, "--go-on");
  assert.deepEqual(sent, []);
  assert(said.some((line) => /can't go on here: .*in a minute/.test(line)));
});

test("a stop that Stellar doesn't take isn't told as one, and is asked for again at the next setup, and an app without bets has none", async (t) => {
  const { wrong } = heard(t);
  hasBets = true;
  const saved: Kept = { hash: built, joined: true };
  await assert.rejects(again(saved, () => { throw new Error("Transaction failed!"); }, "--stop"), /^Error: exit$/);
  assert.match(wrong.pop()!, /^dice was asked to stop, but bets may still be taken\./);
  [sent, saved.joined] = [[], undefined];
  record = { operator: 1, engine_app: address(1) };
  assert.equal((await again(saved)).stopped, true);
  assert.deepEqual([sent, record], [["close"], undefined]);
  hasBets = false;
  await assert.rejects(again({ hash: built, joined: true }, undefined, "--stop"), /^Error: exit$/);
  assert.match(wrong.pop()!, /^dice has no --stop/);
});

test("a full session gets no record, and one that it sent back is lent again by the next setup", async (t) => {
  const { said } = heard(t);
  hasBets = true;
  const was = { hasRoom: flyby.hasRoom, arrived: flyby.arrived };
  t.after(() => Object.assign(flyby, was));
  const saved: Kept & { lent?: boolean } = { hash: built };
  flyby.hasRoom = async () => { throw new sdk.NotTaken("This session has nearly run out of room"); };
  assert.equal((await again(saved)).stopped, true);
  assert.deepEqual([sent, saved.lent], [[], undefined]);
  assert(said.some((line) => /^dice can't go on here: This session has nearly run out of room$/.test(line)));
  flyby.hasRoom = was.hasRoom;
  flyby.arrived = async () => { record = undefined; return false; };
  assert.equal((await again(saved)).stopped, true);
  assert.deepEqual([sent, saved.lent], [["join"], undefined]);
  assert(said.some((line) => /the session sent its record back/.test(line)));
  flyby.arrived = was.arrived;
  assert.equal((await again(saved)).stopped, undefined);
  assert.deepEqual([sent, saved.lent], [["join", "join"], true]);
});

test("what a setup says to run for a contract that was kept keeps it, and what replaces it too says so", async (t) => {
  const { said, wrong } = heard(t);
  const HINT = "To leave it to them there";
  const saved: Kept & { kept?: boolean } = { ...OLD, kept: true };
  left = "2 bets are open";
  await assert.rejects(again(saved, undefined, "--replace"), /^Error: exit$/);
  assert.match(wrong.pop()!, new RegExp(`${HINT}, .* --keep-stellar --leave-open$`));
  await again(saved, undefined, "--keep-stellar", "--leave-open");
  const kept = `${HOME} on Stellar was kept until now`;
  assert.deepEqual([saved.app, saved.kept, said.some((line) => line.startsWith(kept))], [toBase58(address(3)), true, false]);
  Object.assign(saved, { hash: "of newer code", code: "of newer code" });
  await again(saved, undefined, "--replace", "--leave-open");
  assert(!saved.kept);
  assert(said.some((line) => line.startsWith(kept)));
});

test("a start asks the faucet for its key only to deploy, and goes on without a gift that it can do without", async (t) => {
  heard(t);
  const was = { faucet: flyby.faucet, client: flyby.client };
  t.after(() => { Object.assign(flyby, was); canDeploy = false; });
  const [KEY, APP] = [toBase58(address(2)), toBase58(address(1))];
  const PUBLIC = ["--gateway", "https://session.example.com"];
  let holds: Record<string, bigint> = {}, asked: string[] = [];
  Object.assign(flyby, {
    client: { getBalance: async ({ address }: { address: Uint8Array }) => ({ rawBalance: holds[toBase58(address as never)] ?? 10n * sdk.TOKEN }) },
    faucet: async (who: Uint8Array) => { asked.push(toBase58(who as never)); throw new sdk.FaucetEmpty("Too many faucet requests. Try again in 24 minutes"); },
  });
  holds = { [KEY]: 0n, [APP]: 9n * sdk.TOKEN };
  await again({ hash: built }, undefined, ...PUBLIC);
  assert.deepEqual(asked, []);
  holds = { [KEY]: 0n, [APP]: 8n * sdk.TOKEN };
  await again({ hash: built }, undefined, ...PUBLIC);
  assert.deepEqual(asked, [APP]);
  // One's own session has no other users, and gives an app what many players need.
  for (const own of ["http://127.0.0.1:8787", "http://127.0.0.2", "http://localhost:8787", "http://flyby.localhost:8787/", "http://[::1]:8787"]) {
    [holds, asked] = [{ [KEY]: 0n, [APP]: 399n * sdk.TOKEN }, []];
    await again({ hash: built }, undefined, "--gateway", own);
    assert.deepEqual(asked, [APP], own);
  }
  for (const other of ["https://localhost.example.com", "http://127.example.com"]) {
    asked = [];
    await again({ hash: built }, undefined, "--gateway", other);
    assert.deepEqual(asked, [], other);
  }

  canDeploy = true;
  [holds, asked] = [{ [KEY]: 19n * sdk.TOKEN }, []];
  await again({ hash: "of older code", code: "of older code" }, undefined, "--replace", ...PUBLIC);
  assert.deepEqual(asked, []);
  [holds, asked] = [{ [KEY]: 10n * sdk.TOKEN }, []];
  await assert.rejects(again({ hash: "of older code", code: "of older code" }, undefined, "--replace", ...PUBLIC), sdk.FaucetEmpty);
  assert.deepEqual(asked, [KEY]);

  // One gift is enough for a first start, though it comes a little short.
  [holds, asked] = [{ [KEY]: 0n }, []];
  flyby.faucet = async (...[who]: unknown[]) => { asked.push(toBase58(who as never)); holds[KEY] = (199_998n * sdk.TOKEN) / 10_000n; };
  await again({ funded: undefined, home: undefined, app: undefined }, undefined, ...PUBLIC);
  assert.deepEqual(asked, [KEY]);
});

test("a faucet that refuses holds up neither a start nor a stop, and one that doesn't answer does", async (t) => {
  const { said } = heard(t);
  hasBets = true;
  const was = { faucet: flyby.faucet, client: flyby.client };
  t.after(() => Object.assign(flyby, was));
  flyby.client = { getBalance: async () => ({ rawBalance: 8n * sdk.TOKEN }) };
  const isOpen = () => ({ operator: 1, engine_app: address(1) });
  for (const [status, text] of [[429, "Too many faucet requests"], [507, "It gives nothing away"], [424, "The session gave nothing"]] as const) for (const flags of [[], ["--stop"]]) {
    Object.assign(flyby, { faucet: (await answering(t, status, text)).faucet });
    [record, sent] = [isOpen(), []];
    const page = await again({ hash: built, lent: true }, undefined, "--gateway", "https://session.example.com", ...flags);
    assert.deepEqual([sent, page.stopped, !record], flags.length ? [["close"], true, true] : [[], undefined, false], `${status} ${flags}`);
    assert.equal(said.splice(0).filter((line) => line.includes(text)).length, 1, `${status} ${flags}`);
  }
  Object.assign(flyby, { faucet: (await answering(t)).faucet });
  [record, sent] = [isOpen(), []];
  await assert.rejects(again({ hash: built, lent: true }, undefined, "--stop"), sdk.NoAnswer);
  assert.deepEqual(sent, []);
});
