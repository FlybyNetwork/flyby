// What a setup does with a contract on Stellar that is there already: which one it keeps, what it tells it, and when it leaves all as it is.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, mock, test } from "node:test";
import * as sdk from "@flyby/sdk";
import { StrKey } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import type { App } from "./launch.ts";
import { address, toldOf } from "./pretend.ts";

const code = (path: string) => readFileSync(new URL(`../contracts/${path}`, import.meta.url));
const hashOf = (...files: string[]) => createHash("sha256").update(Buffer.concat(files.map(code))).digest("hex");
const [session, stellar] = ["engine/dice.rv32a", "stellar/flyby_dice.wasm"];
const built = hashOf(session, stellar);
const PORT = toBase58(address(8));
const HOME = "CDD427BKSTWLHQEQ3UNRNBP2JNIP7UAWEYOEOKPB2A3F642LHZHRHGXI";

const flyby = {
  record: async () => lentTo.get(HOME),
  status: {
    network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" }, hub: HOME, operator: 1, port: PORT,
    tasks: toBase58(address(4)), random: toBase58(address(5)), keys: toBase58(address(9)), tokens: [{ engine: toBase58(address(6)) }], feeds: [{ engine: toBase58(address(7)) }],
  },
  faucet: async () => {},
  client: { getBalance: async () => ({ rawBalance: 1000n * sdk.TOKEN }) },
  wallet: () => ({ account: { address: address(2) } }),
};
/** What Stellar has of the contract there: its code, and the contract on the session that it knows. Nothing if it is gone. */
let there: { wasm: string; app?: number } | undefined;
beforeEach(() => { there = { wasm: hashOf(stellar), app: 1 }; });
let isDown = false;
/** What each hub has of the record that is asked for. */
const lentTo = new Map<string, object | Error>();
/** The hub that the contract on Stellar says its record is lent through. */
let lentThrough: string | undefined;
let stale = false;
/** How many records of the contract the hub has for the session. */
let areLent = 0;
/** The XLM in the contract on Stellar. */
let holds = 0n;
let canDeploy = false;
mock.module("node:timers/promises", { namedExports: { setTimeout: async () => {} } });
mock.module("./stale.ts", { namedExports: { isStale: () => stale } });
mock.module("./owed.ts", { namedExports: { leftIn: async () => undefined } });
mock.module("@flyby/sdk", { namedExports: { ...sdk, openFlyby: async () => flyby, deploy: async () => canDeploy ? address(3) : Promise.reject(new Error("no session")), lasting: async () => {}, uploadCode: async () => new Uint8Array(32), openHub: (_: unknown, hub: string) => ({ held: async () => ({ result: { records: areLent } }), record: async () => { const held = lentTo.get(hub); if (held instanceof Error) throw held; return { result: held }; } }), openRpc: () => ({ getSACBalance: async () => holds < 0n ? Promise.reject(new Error("fetch failed")) : ({ balanceEntry: holds && { amount: String(holds) } }), getContractData: async (home: string) => there && home !== GONE ? toldOf(there.wasm, there.app === undefined ? undefined : { operator: 1, engine_app: address(there.app) }) : Promise.reject(isDown ? new Error("fetch failed") : { code: 404 }) }) } });
/** A contract that Stellar doesn't know. */
const GONE = "GONE";
/** What was renewed on Stellar, and whether that fails. */
let renewed: string[] = [], canRenew = true;
mock.module("./renew.ts", { namedExports: { ...(await import("./renew.ts")), renew: async (_net: object, _payer: object, contracts: string[]) => {
  if (!canRenew) throw new Error("Stellar is away");
  renewed.push(...contracts);
} } });
const { launch } = await import("./launch.ts");

/** Runs the setup of an app whose contracts are on Stellar and on the session already. */
async function again(saved: object, result: () => unknown = () => null, ...flags: string[]) {
  return set(saved, { join: async () => ({ signAndSend: async () => ({ get result() { return result(); } }) }) }, ...flags);
}
async function set(saved: object, { page, ...app }: { page?: object; [part: string]: unknown }, ...flags: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "launch-"));
  const [file, out] = [join(dir, `app-${PORT}.json`), join(dir, "app.json")];
  const seeds = { stellar: "11".repeat(32), engine: "22".repeat(32) };
  writeFileSync(file, JSON.stringify({ ...seeds, home: HOME, app: toBase58(address(1)), funded: true, ...saved }));
  if (page) writeFileSync(out, JSON.stringify(page));
  const args = process.argv;
  process.argv = ["node", "deploy.ts", "--dir", dir, "--out", out, ...flags];
  class Home {}
  try {
    await launch({
      stellar: "flyby_dice", engine: "dice.rv32a", Home, initialize: () => ({}),
      ...app,
    } as unknown as App<Home>).catch((e: Error) => {
      // Then `npm run dev` opens the page that is there.
      if (!page || !flags.includes("--replace") || e.message !== "exit 3") throw e;
    });
    return JSON.parse(readFileSync(out, "utf8"));
  } finally {
    process.argv = args;
    Object.assign(saved, JSON.parse(readFileSync(file, "utf8")));
    rmSync(dir, { recursive: true });
  }
}

test("a page is told whether its contracts are older than the ones it would be built for", async () => {
  const at = { network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" }, hub: HOME, operator: 1, tokens: flyby.status.tokens, home: HOME, app: toBase58(address(1)) };
  assert.deepEqual(await again({ hash: built }), at);
  assert.deepEqual(await again({ hash: "of other code" }), { ...at, old: true });
});

test("each setup renews the contract on Stellar that is there, and goes on if that fails", async (t) => {
  renewed = [];
  await again({ hash: built });
  assert.deepEqual(renewed, [HOME]);
  // Someone may still have something in one that was replaced. Those from before have no address on Stellar.
  renewed = [];
  await again({ hash: built, before: [{ home: "OLD", app: "a" }, { app: "b" }] });
  assert.deepEqual(renewed, [HOME, "OLD"]);
  const said = t.mock.method(console, "error", () => {});
  canRenew = false;
  assert.equal((await again({ hash: built })).home, HOME);
  canRenew = true;
  assert.match(String(said.mock.calls[0]!.arguments[0]), /could not be renewed.*Stellar is away$/);
});

test("a replaced contract of another network isn't renewed, and one that Stellar doesn't know is said once and is no trouble", async (t) => {
  const [said, trouble] = [t.mock.method(console, "log", () => {}), t.mock.method(console, "error", () => {})];
  canDeploy = true;
  t.after(() => { canDeploy = false; });
  // The page is still the one of another network, as after `npm start -- --network local`.
  const page = { ...PAGE, network: { ...flyby.status.network, passphrase: "Another" }, operator: 7 };
  areLent = 1;
  const saved = { home: undefined, app: undefined, before: undefined as object[] | undefined };
  await set(saved, { deploy, page }, "--replace", "--leave-open");
  areLent = 0;
  assert.deepEqual(saved.before, [{ home: HOME, app: PAGE.app, operator: 7, network: "Another" }]);
  // Beside it two from a file of before, which say nothing of a network.
  const mine = { hash: built, before: [{ home: "ELSEWHERE", network: "Another" }, { home: GONE }, { home: "OLD" }] as object[] };
  for (let run = 0; run < 2; run++) {
    renewed = [];
    await again(mine);
    assert.deepEqual(renewed, [HOME, "OLD"]);
  }
  assert.equal(said.mock.calls.filter(({ arguments: [text] }) => String(text).includes(`doesn't know ${GONE}`)).length, 1);
  assert.equal(trouble.mock.callCount(), 0);
});

test("the contract on Stellar is told of the session unless it says that it knows it, whatever was saved", async () => {
  let joins = 0;
  const result = () => void joins++;
  await again({ hash: built }, result);
  assert.equal(joins, 0);
  // Also after the app was on another session meanwhile.
  for (const app of [undefined, 2]) {
    there = { wasm: hashOf(stellar), app };
    await again({ hash: built }, result);
  }
  assert.equal(joins, 2);
  await assert.rejects(again({ hash: built }, () => { throw new Error("Transaction failed!"); }), /Transaction failed/);
});

test("an app that was set up starts while Stellar doesn't answer, and nothing new does", async (t) => {
  [there, isDown] = [undefined, true];
  t.after(() => { isDown = false; });
  t.mock.method(console, "warn", () => {});
  const page = await again({ hash: built }, () => { throw new Error("joined"); });
  assert.deepEqual([page.home, page.old], [HOME, undefined]);
  // Also one on older contracts, and one with a record of its own.
  assert.equal((await again({ hash: "of other code" }, () => { throw new Error("joined"); })).old, true);
  await set({ hash: built }, { also: ["not_there"], lends: { key: "table", close() {}, rollback() {} }, join: () => { throw new Error("joined"); } });
  for (const [saved, ...flags] of [[{ hash: built, app: undefined }], [{ hash: "of other code" }, "--replace"], [{ hash: "of other code" }, "--keep-stellar"]] as [object, ...string[]][]) {
    await assert.rejects(again(saved, undefined, ...flags), /fetch failed/);
  }
});

test("a contract changed after its build never goes out, and one that is out stays in use", async (t) => {
  stale = true;
  t.after(() => { stale = false; });
  const said: string[] = [];
  t.mock.method(console, "error", (text: string) => void said.push(text));
  t.mock.method(process, "exit", () => { throw new Error("exit"); });
  await again({ hash: built });
  for (const [saved, ...flags] of [[{ app: undefined }], [{ hash: built }, "--replace"], [{ hash: "of other code" }, "--keep-stellar"]] as [object, ...string[]][]) {
    await assert.rejects(again(saved, undefined, ...flags), /^Error: exit$/);
    assert.equal(said.pop(), "The contracts of dice were changed after they were built. Build them first: npm run contracts -- dice");
  }
});

test("a deployment says that it takes a while, and a start with nothing to deploy doesn't", async (t) => {
  const said: string[] = [];
  t.mock.method(console, "log", (text: string) => void said.push(text));
  await again({ hash: built });
  assert.equal(said.filter((line) => line.startsWith("Deploying")).length, 0);
  await assert.rejects(again({ hash: built, app: undefined, home: undefined }));
  assert.equal(said.at(-1), "Deploying dice to the session and Stellar, which takes about 20 seconds");
});

/** Sets an app up on this session that was on another one before, whose hub was `hub`. */
async function moved(hub: string, joins: unknown[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "launch-"));
  const out = join(dir, "app.json");
  writeFileSync(join(dir, "app-before.json"), JSON.stringify({ stellar: "33".repeat(32), engine: "44".repeat(32), hash: built, home: HOME, app: toBase58(address(1)), funded: true }));
  writeFileSync(out, JSON.stringify({ hub, home: HOME }));
  const args = process.argv;
  process.argv = ["node", "deploy.ts", "--dir", dir, "--out", out, "--keep-stellar"];
  mock.method(process, "exit", () => { throw new Error("exit"); });
  class Home {}
  try {
    await launch({
      stellar: "flyby_dice", engine: "dice.rv32a", Home, initialize: () => ({}),
      deploy: () => { throw new Error("a new contract on Stellar"); },
      join: async (_: Home, to: unknown) => (joins.push(to), { signAndSend: async () => ((there = { wasm: hashOf(stellar), app: 3 }), { result: null }) }),
    } as unknown as App<Home>);
    return { page: JSON.parse(readFileSync(out, "utf8")), saved: JSON.parse(readFileSync(join(dir, `app-${PORT}.json`), "utf8")) };
  } finally {
    process.argv = args;
    mock.restoreAll();
    rmSync(dir, { recursive: true });
  }
}

test("a contract on Stellar stays with --keep-stellar, and is told of the new one on the session", async () => {
  canDeploy = true;
  const joins: unknown[] = [];
  const { page, saved } = await moved(HOME, joins);
  assert.deepEqual([page.home, page.app], [HOME, toBase58(address(3))]);
  assert.equal(saved.stellar, "33".repeat(32));
  assert.notEqual(saved.engine, "44".repeat(32));
  assert.deepEqual(joins, [{ operator: 1, engine_app: Buffer.from(address(3)) }]);
  // Also with a file from before, which has one hash for both, and `npm run dev` after it.
  const before = { hash: "of other code" };
  for (const flag of ["--keep-stellar", "--replace"]) {
    const replaced = await again(before, undefined, flag);
    assert.deepEqual([replaced.home, replaced.app, replaced.old], [HOME, toBase58(address(3)), undefined]);
  }
});

test("a contract that goes by another hub can't be kept", async () => {
  await assert.rejects(moved(`C${"B".repeat(55)}`), /exit/);
});

test("a changed contract on Stellar that stayed is only replaced on purpose, and the page is made for the new one on the session", async () => {
  canDeploy = true;
  const other = StrKey.encodeContract(Buffer.alloc(32, 9));
  const deploy = async () => ({ signAndSend: async () => ({ result: { options: { contractId: other } } }) });
  const saved = { hash: "before" };
  const join = async () => ({ signAndSend: async () => ({ result: null }) });
  for (const now of [{ wasm: "00".repeat(32) }, undefined]) {
    there = now;
    const kept = await again(saved, undefined, "--keep-stellar");
    assert.deepEqual([kept.home, kept.app, kept.old], [HOME, toBase58(address(3)), undefined]);
    assert.notEqual(saved.hash, built);
    assert.equal((await again(saved)).old, undefined);
    const page = await set(saved, { deploy, join }, "--replace", "--leave-open");
    assert.deepEqual([page.home, page.old, saved.hash], [other, undefined, built]);
    Object.assign(saved, { hash: "before", code: "before", home: HOME });
  }
});

const other = StrKey.encodeContract(Buffer.alloc(32, 9));
const deploy = async () => ({ signAndSend: async () => ({ result: { options: { contractId: other } } }) });
/** Whose record only its page brings home. Its contract says which hub has it. */
const lends = { key: "prices", hub: async () => lentThrough };
const PAGE = { network: { rpcUrl: "http://127.0.0.1:2", passphrase: "Old" }, hub: "OLD HUB", home: HOME, app: toBase58(address(1)) };

test("npm run dev leaves a contract whose record is lent, through whatever hub, and its page as it is", async (t) => {
  canDeploy = true;
  const said: string[] = [];
  for (const how of ["error", "log"] as const) t.mock.method(console, how, (text: string) => void said.push(text));
  t.mock.method(process, "exit", (code: number) => { throw new Error(`exit ${code}`); });
  t.after(() => { lentTo.clear(); lentThrough = undefined; });
  for (const through of ["OLD HUB", HOME]) {
    lentTo.clear();
    lentTo.set(lentThrough = through, { operator: 2 });
    // A build that changed; a session that is new; and one where --keep-stellar was refused before.
    for (const saved of [{ code: "before" }, { home: undefined, app: undefined }, { app: undefined }] as { code?: string; home?: string; app?: string; kept?: boolean }[]) {
      const isNewSession = "home" in saved, had = "app" in saved ? undefined : PAGE.app;
      assert.deepEqual(await set(saved, { deploy, lends, page: PAGE }, "--replace"), PAGE);
      assert.match(said.at(-1)!, /still on session 2, so that contract stays\. Bring what you lent home first, on its page, in the browser that lent it, and run this again\. .* --replace --leave-open\. This is its page\.$/);
      assert.equal(saved.app, had);
      // There is no file of the session before to keep it with.
      if (isNewSession) continue;
      await assert.rejects(set(saved, { deploy, lends, page: PAGE }, "--keep-stellar"), { message: "exit 1" });
      assert.match(said.at(-1)!, /Bring what you lent home first, .* --replace --leave-open$/);
      assert.deepEqual([saved.app, saved.kept], [had, true]);
    }
  }
  const saved = { app: undefined, kept: true };
  assert.equal((await set(saved, { deploy, lends, page: PAGE }, "--replace", "--leave-open")).home, other);
  assert(!saved.kept);
  // Home again, it goes on with the new session, also if that was refused before.
  lentThrough = undefined;
  assert.equal((await set({ app: undefined, kept: true }, { deploy, lends, page: PAGE }, "--replace")).home, HOME);
});

test("npm run dev never replaces a contract on Stellar that was kept, and says how to", async (t) => {
  canDeploy = true;
  const said: string[] = [];
  t.mock.method(console, "log", (text: string) => void said.push(text));
  const join = async () => ({ signAndSend: async () => ({ result: null }) });
  const saved = { code: "before", app: toBase58(address(1)) };
  there = { wasm: "00".repeat(32) };
  await set(saved, { deploy, join }, "--keep-stellar");
  await set(saved, { deploy, join });
  // Nothing has changed since, and then the contract on the session has.
  for (const code of [undefined, "changed"]) {
    if (code) saved.code = code;
    said.length = 0;
    const page = await set(saved, { deploy, join }, "--replace");
    assert.deepEqual([page.home, page.old], [HOME, undefined]);
    assert(said.some((line) => line.startsWith(`${HOME} stays on Stellar, with its older code. To deploy both`)));
  }
  assert.equal((await set(saved, { deploy, join }, "--replace", "--leave-open")).home, other);
});

test("after a --keep-stellar that ended before its deployment, the next setup goes on with the one that was kept, and says that it's older", async (t) => {
  const said: string[] = [];
  t.mock.method(console, "log", (text: string) => void said.push(text));
  t.after(() => { canDeploy = true; });
  const join = async () => ({ signAndSend: async () => ({ result: null }) });
  there = { wasm: "00".repeat(32) };
  for (const [flags, home] of [[["--keep-stellar"], HOME], [[], HOME], [["--replace"], HOME], [["--replace", "--leave-open"], other]] as [string[], string][]) {
    canDeploy = false;
    there = { wasm: "00".repeat(32) };
    const saved: { home?: string; app?: string; hash?: string } = { hash: "before" };
    await assert.rejects(set(saved, { deploy, join }, "--keep-stellar"), /no session/);
    assert.deepEqual([saved.home, saved.app, saved.hash === built], [HOME, undefined, false]);
    // Otherwise the next file gets one, as at each start here.
    saved.app = undefined;
    canDeploy = true;
    said.length = 0;
    const page = await set(saved, { deploy, join }, ...flags);
    assert.deepEqual([page.home, page.app, saved.hash === built], [home, toBase58(address(3)), home === other]);
    assert.equal(said.some((line) => line.startsWith(`${HOME} stays on Stellar, with its older code. To deploy both`)), home === HOME);
  }
});

test("whether a record is lent has to be known, unless its chain may be gone with an earlier session", async (t) => {
  canDeploy = true;
  t.mock.method(console, "warn", () => {});
  t.after(() => { lentTo.clear(); });
  t.after(() => { lentThrough = undefined; });
  lentTo.set(lentThrough = "OLD HUB", new Error("fetch failed"));
  await assert.rejects(set({ app: undefined }, { deploy, lends }, "--replace"), /fetch failed/);
  assert.equal((await set({ home: undefined, app: undefined }, { deploy, lends, page: PAGE }, "--replace")).home, other);
});

test("two contracts that only work together aren't kept apart", async (t) => {
  canDeploy = true;
  const said: string[] = [];
  t.mock.method(console, "error", (text: string) => void said.push(text));
  t.mock.method(process, "exit", () => { throw new Error("exit"); });
  const join = async () => ({ signAndSend: async () => ({ result: null }) });
  there = { wasm: "00".repeat(32) };
  const saved = { hash: "before" };
  await assert.rejects(set(saved, { deploy, join, isPair: true }, "--keep-stellar"), /^Error: exit$/);
  assert.match(said.at(-1)!, /from before this code.*both have to be replaced\..*--replace --leave-open$/);
  assert.equal(saved.hash, "before");
  // Only the one on the session has changed.
  there = { wasm: hashOf(stellar) };
  assert.equal((await set(saved, { deploy, join, isPair: true }, "--keep-stellar")).app, toBase58(address(3)));
});

test("a session without one of the app's tokens is told before anything is kept or deployed", async (t) => {
  canDeploy = true;
  const said: string[] = [];
  t.mock.method(console, "error", (text: string) => void said.push(text));
  t.mock.method(process, "exit", () => { throw new Error("exit"); });
  const poor = { initialize: (_: unknown, { token }: { token: (symbol: string) => unknown }) => token("TESTUSD"), join: () => { throw new Error("joined"); } };
  for (const [saved, ...flags] of [[{ hash: "before" }, "--replace"], [{ hash: "before" }, "--keep-stellar"], [{ hash: undefined, code: undefined, home: undefined, app: undefined }]] as [object, ...string[]][]) {
    const { hash } = saved as { hash?: string };
    await assert.rejects(set(saved, { ...poor, deploy }, ...flags), /^Error: exit$/);
    assert.equal((saved as { hash?: string }).hash, hash);
  }
  assert.deepEqual(said, Array(3).fill("This session has no TESTUSD"));
});

test("npm run dev leaves a contract whose users lent something, and says how to go on", async (t) => {
  canDeploy = true;
  t.after(() => { areLent = 0; });
  const said: string[] = [];
  t.mock.method(console, "log", (text: string) => void said.push(text));
  t.mock.method(console, "error", (text: string) => void said.push(text));
  t.mock.method(process, "exit", (code: number) => { throw new Error(`exit ${code}`); });
  const join = async () => ({ signAndSend: async () => ({ result: null }) });
  for (const [count, says] of [[1, "A record of"], [3, "3 records of"]] as const) {
    areLent = count;
    said.length = 0;
    const saved = { hash: "before" };
    // Its page stays as it is, and opens.
    assert.deepEqual(await set(saved, { deploy, join, page: PAGE }, "--replace"), PAGE);
    assert.equal(saved.hash, "before");
    assert.match(said.join(), new RegExp(`^${says} ${HOME} .* still on session 1, so that contract stays\\. Bring what you lent home first, .*: node deploy\\.ts --dir \\S+ --out \\S+ --replace --leave-open\\. This is its page\\.$`));
  }
  // Also if the file was another contract's.
  assert.equal((await set({ hash: "before" }, { deploy, join, page: { ...PAGE, app: toBase58(address(9)) } }, "--replace")).app, toBase58(address(1)));
  // One that holds money too, such as an auction whose lot has no bid yet.
  await assert.rejects(set({ hash: "before" }, { deploy, join, owes: async () => ({ parts: [] }) }, "--replace"), /exit/);
  assert.match(said.at(-1)!, /3 records of .* are still on session 1\. Wait until nothing is left\. To leave it to them there, /);
  assert.equal((await set({ hash: "before" }, { deploy, join }, "--replace", "--leave-open")).home, other);
  assert.equal((await set({ hash: built }, { deploy, join }, "--replace")).home, HOME);
  areLent = 0;
  assert.equal((await set({ hash: "before" }, { deploy, join }, "--replace")).home, other);
});

test("a first setup that ended between its two contracts leaves none of the code before for the next one", async () => {
  const join = async () => ({ signAndSend: async () => ({ result: null }) });
  there = { wasm: "00".repeat(32) };
  for (const isPair of [true, false]) {
    canDeploy = false;
    const saved: { home?: string; app?: string; hash?: string; code?: string } = { app: undefined, home: undefined };
    await assert.rejects(set(saved, { deploy, join, isPair }), /no session/);
    assert.equal(saved.home, other);
    canDeploy = true;
    const next = { ...saved, app: undefined, home: HOME, hash: "before", code: "before" };
    assert.equal((await set(next, { deploy, join, isPair })).home, other);
    assert.equal(next.hash, built);
  }
});

test("a page hears that its contracts are old also if only the one on Stellar has changed, unless that one was kept", async () => {
  canDeploy = true;
  there = { wasm: "00".repeat(32), app: 1 };
  const code = hashOf(session);
  assert.equal((await again({ hash: "before", code })).old, true);
  assert.equal((await again({ hash: code, code, kept: true })).old, undefined);
  // Those only work with the one they came with.
  assert.equal((await set({ hash: code, code, kept: true }, { isPair: true })).old, true);
});

test("after a --keep-stellar that ended early, the next setup leaves an app that another session has by now", async (t) => {
  canDeploy = true;
  const said: string[] = [];
  t.mock.method(console, "log", (text: string) => void said.push(text));
  t.after(() => lentTo.clear());
  lentTo.set(HOME, { operator: 2, engine_app: address(9) });
  const lends = { key: "table", close: () => { throw new Error("closed"); }, rollback: () => { throw new Error("taken back"); } };
  const deploy = () => { throw new Error("deployed"); }, join = () => { throw new Error("joined"); };
  const saved: { app?: string } = Object.assign({ app: undefined }, { kept: true, hash: "before", code: "before" });
  t.mock.method(console, "error", (text: string) => void said.push(text));
  t.mock.method(process, "exit", (code: number) => { throw new Error(`exit ${code}`); });
  // For start.ts it isn't there, and npm run dev opens the page of the other one.
  await assert.rejects(set(saved, { deploy, join, lends, page: PAGE }), { message: "exit 3" });
  await assert.rejects(set(saved, { deploy, join, lends }, "--replace"), { message: "exit 1" });
  saved.app = undefined;
  assert.deepEqual(await set(saved, { deploy, join, lends, page: PAGE }, "--replace"), PAGE);
  for (const line of said) assert.match(line, /^Another session has dice now, and this one leaves it there\. .* --keep-stellar$/);
  assert.equal(saved.app, undefined);
});

test("what a setup says to run fits the folder and the script that it was run with, as for the site's counter", async (t) => {
  canDeploy = true;
  areLent = 1;
  const cwd = process.cwd();
  t.after(() => { areLent = 0; process.chdir(cwd); });
  process.chdir(new URL("../site", import.meta.url).pathname);
  const said: string[] = [];
  t.mock.method(console, "error", (text: string) => void said.push(text));
  t.mock.method(process, "exit", (code: number) => { throw new Error(`exit ${code}`); });
  const [node, args] = [process.argv[0], process.argv];
  const real = Object.getOwnPropertyDescriptor(process, "argv")!;
  // `set` runs a deploy.ts of the folder.
  Object.defineProperty(process, "argv", { configurable: true, get: () => args, set: (its: string[]) => { args.splice(0, Infinity, node!, "../apps/starter/deploy.ts", ...its.slice(2)); } });
  t.after(() => Object.defineProperty(process, "argv", real));
  await set({ hash: "before" }, { deploy, join: async () => {}, page: PAGE }, "--replace");
  assert.match(said.at(-1)!, /run this in site: node \.\.\/apps\/starter\/deploy\.ts --dir /);
});

test("the XLM that a contract on Stellar holds is told when that contract goes, and doesn't hold a new one up", async (t) => {
  canDeploy = true;
  holds = 1000n * sdk.TOKEN + 1n;
  t.after(() => { holds = 0n; });
  const said: string[] = [];
  t.mock.method(console, "log", (text: string) => void said.push(text));
  const says = `${HOME} on Stellar holds 1,000.0000001 XLM`;
  const app = { deploy, lends: { key: "prices" }, page: { ...PAGE, network: flyby.status.network, operator: 7 } };
  const saved: { home?: string; app?: string; before?: object[] } = { home: undefined, app: undefined };
  assert.equal((await set(saved, app, "--replace")).home, other);
  assert(said.includes(`${says}. That stays there. The page showed ${HOME} on Stellar and ${PAGE.app} on session 7 until now.`));
  assert.deepEqual(saved.before, [{ home: HOME, app: PAGE.app, operator: 7 }]);
  // On the same session, and not if it's kept.
  for (const [flag, isTold] of [["--replace", true], ["--keep-stellar", false]] as const) {
    said.length = 0;
    await set({ hash: "before" }, { deploy, lends: { key: "prices" } }, flag);
    assert.equal(said.some((line) => line.endsWith(` ${says}.`)), isTold);
  }
  // Also where the setup before ended without a contract on the session.
  said.length = 0;
  there = { wasm: "00".repeat(32) };
  const half: { app?: string; kept?: boolean; before?: object[] } = { app: undefined, kept: true };
  assert.equal((await set(half, { deploy, lends: { key: "prices" } }, "--replace", "--leave-open")).home, other);
  assert(said.includes(`${says}. That stays there, as ${HOME} is replaced.`));
  assert.deepEqual(half.before, [{ home: HOME }]);
});

test("what is known to be left is told and written down, also if something else can't be read", async (t) => {
  canDeploy = true;
  [holds, areLent] = [-1n, 3];
  t.after(() => { [holds, areLent] = [0n, 0]; });
  const said: string[] = [];
  for (const how of ["log", "warn"] as const) t.mock.method(console, how, (text: string) => void said.push(text));
  const saved: { home?: string; app?: string; before?: object[] } = { home: undefined, app: undefined };
  const page = { ...PAGE, network: flyby.status.network, hub: HOME, operator: 7 };
  await assert.rejects(set({ ...saved }, { deploy, page }, "--replace"), /fetch failed/);
  assert.equal((await set(saved, { deploy, page }, "--replace", "--leave-open")).home, other);
  assert(said.some((line) => line.startsWith(`Nobody can tell all that users still have in ${HOME} on Stellar and ${PAGE.app} on session 7`)));
  assert(said.some((line) => line.startsWith(`Nobody can tell what ${HOME} on Stellar holds. 3 records of ${HOME} are still on session 7. That stays there.`)));
  assert.deepEqual(saved.before, [{ home: HOME, app: PAGE.app, operator: 7 }]);
  // Nor the contract itself.
  [there, isDown] = [undefined, true];
  t.after(() => { isDown = false; });
  Object.assign(saved, { home: undefined, app: undefined, before: undefined });
  await set(saved, { deploy, page }, "--replace", "--leave-open");
  assert.deepEqual(saved.before, [{ home: HOME, app: PAGE.app, operator: 7 }]);
});
