import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, mock, test } from "node:test";
import * as sdk from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";

const address = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;
const hashWith = (path: string, made?: unknown) => createHash("sha256").update(readFileSync(new URL(`../contracts/${path}`, import.meta.url))).update(made ? JSON.stringify(made) : "").digest("hex");
const hashOf = (path: string) => hashWith(path);
const contract = (n: number) => sdk.fromEngine({ case: "Contract", value: [address(n)] });
const [HUB, HOME] = [contract(1), contract(2)];
const APP = toBase58(address(3));

/** What Stellar and the sessions are like, and what was done to them. */
let now = 0;
let ledger = 0;
let did: string[] = [];
let record: { operator: number; engine_app: Buffer; delegation: bigint; rollback_from?: number } | undefined;
/** Which operator answers at each address, and when the prices were saved last. */
let sessions: Record<string, number> = {};
let savedAt = 0;
/** What happens as time goes by. */
let later = () => {};
/** Which of the requests for the last ledger fail, by their number. */
let fails = (_request: number) => false;
let asked = 0;

const flyby = {
  status: { network: { rpcUrl: "http://127.0.0.1:1", passphrase: "Test" }, hub: HUB, operator: 1, port: toBase58(address(4)), tasks: toBase58(address(5)), feeds: [{ name: "BTC/USD", engine: toBase58(address(6)) }] },
  client: { getBalance: async () => ({ rawBalance: 1000n * sdk.TOKEN }) },
  wallet: () => ({ account: { address: address(8) } }),
  faucet: async () => {},
};
const hub = {
  record: async () => ({ result: record }),
  url: async ({ operator }: { operator: number }) => ({ result: `http://session-${operator}` }),
};
const does = (what: string, result: unknown = undefined, then = () => {}) => async () => ({
  signAndSend: async () => {
    if (what === breaks) throw new Error("Stellar is busy");
    did.push(what);
    then();
    return { result };
  },
});
class Stellar {
  static deploy = does("deploy", { options: { contractId: HOME } });
  close = async () => does("close", ledger + 720, () => (record!.rollback_from = ledger + 720))();
  rollback = does("rollback", undefined, () => {
    if (!record) throw new Error("NotDelegated");
    record = undefined;
  });
  upgrade = does("upgrade");
  open = async ({ operator, engine_app }: { operator: number; engine_app: Buffer }) =>
    does("open", { unwrap: () => 1n }, () => (record = { operator, engine_app, delegation: 1n }))();
  last_save = async () => ({ result: { second: BigInt(savedAt) } });
}
/** What the guard was made to ask, and whether it has a price. */
let sources: { kind: { tag: string }; address: string }[] = [];
let isRefused = false;
/** What fails when it is sent. */
let breaks = "";
/** What was renewed on Stellar, by run. */
let renewed: string[][] = [];
class Guard {
  static deploy = async (args: { sources: typeof sources }) => {
    sources = args.sources;
    return does("deploy guard", { options: { contractId: contract(10) } })();
  };
  look = async () => ({ ...(await does("ask guard")()), result: { answers: sources.map(({ kind }) => ({ source: { kind }, state: { tag: kind.tag === "Flyby" ? "Counted" : "Stale" } })) } });
}
class Worth {
  static deploy = async ({ guard }: { guard: string }) => {
    assert.equal(guard, contract(10));
    return does("deploy worth", { options: { contractId: contract(9) } })();
  };
  worth = async () => ({
    result: { isErr: () => isRefused, unwrap: () => 1n },
    signAndSend: async () => ({ result: { unwrap: () => 1n }, sendTransactionResponse: { hash: "worth-tx" } }),
  });
}
mock.module("node:timers/promises", { namedExports: { setTimeout: async (ms: number) => {
  now += ms;
  ledger = Math.floor(now / 5000);
  later();
} } });
mock.module("@flyby/sdk", { namedExports: {
  ...sdk,
  openFlyby: async () => flyby,
  openHub: () => hub,
  openRpc: () => ({
    getLatestLedger: async () => {
      if (fails(++asked)) throw new Error("Too many requests");
      return { sequence: ledger };
    },
  }),
  uploadCode: async () => new Uint8Array(32),
  friendbot: async () => {},
  lasting: async () => {},
  deploy: async () => (did.push("deploy app"), address(3)),
  run: async () => void did.push("wake"),
} });
mock.module("./renew.ts", { namedExports: { ...(await import("./renew.ts")), renew: async (_net: object, _payer: object, contracts: string[]) => {
  if (breaks === "renew") throw new Error("Stellar is away");
  renewed.push(contracts);
} } });
mock.module("@flyby/sdk/bindings/stellar/oracle/index.js", { namedExports: { Client: Stellar } });
mock.module("@flyby/sdk/bindings/stellar/guard/index.js", { namedExports: { Client: Guard } });
mock.module("@flyby/sdk/bindings/stellar/worth/index.js", { namedExports: { Client: Worth } });
mock.method(Date, "now", () => now);
mock.method(globalThis, "fetch", async (url: string) => {
  const operator = sessions[url.replace("/status", "")];
  if (!operator) throw new Error("Nobody answers");
  return Response.json({ operator });
});

const rust = (half: string) => readFileSync(new URL(`oracle/${half}/src/lib.rs`, import.meta.url), "utf8");
/** What the guard asks on testnet. */
const SOURCES = [{ kind: { tag: "Flyby" }, address: HOME }, ...(await import("./guarded.ts")).OTHERS];
/** Of an asset in the record, as both contracts say. */
const BYTES = 200;
const upToDate = { home: HOME, bytes: BYTES, hash: hashOf("stellar/flyby_oracle.wasm"), assets: ["BTC"], guard: { home: contract(10), hash: hashWith("stellar/flyby_guard.wasm", SOURCES) }, worth: { home: contract(9), hash: hashWith("stellar/flyby_worth.wasm", contract(10)), tx: "worth-tx" } };
const running = { app: APP, hash: hashOf("engine/oracle.rv32a"), madeFor: HOME, funded: true };
let runs = 0;
/** Runs the setup with these files, and returns what it left in them, what it said and what it wrote for the page. */
async function setUp({ home = upToDate as object, here = running as object, served = false, flags = [] as string[] } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "oracle-"));
  const [homeFile, hereFile, out] = [`oracle-${HUB}.json`, `oracle-${flyby.status.port}.json`, "oracle.json"].map((name) => join(dir, name)) as [string, string, string];
  writeFileSync(homeFile, JSON.stringify({ stellar: "11".repeat(32), ...home }));
  writeFileSync(hereFile, JSON.stringify({ engine: "22".repeat(32), ...here }));
  const site = join(dir, "site");
  if (served) mkdirSync(site);
  const said: string[] = [];
  const log = mock.method(console, "log", (text: string) => void said.push(text));
  const args = process.argv;
  process.argv = ["node", "deploy.ts", "--dir", dir, "--out", out, "--served", site, ...flags];
  const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));
  try {
    await import(`./oracle/deploy.ts?${runs++}`);
    return { home: read(homeFile), here: read(hereFile), page: read(out), served: served && read(join(site, "oracle.json")), said: said.join("\n") };
  } finally {
    process.argv = args;
    log.mock.restore();
    rmSync(dir, { recursive: true });
  }
}
const heldBy = (operator: number) => (record = { operator, engine_app: Buffer.from(address(operator === 1 ? 3 : 7)), delegation: 1n });

beforeEach(() => {
  now = 1_800_000_000_000;
  ledger = Math.floor(now / 5000);
  savedAt = 0;
  [did, sessions, record, later] = [[], {}, undefined, () => {}];
  [asked, fails] = [0, () => false];
  [sources, isRefused, breaks] = [[], false, ""];
});

test("a newer session that runs keeps the prices", async () => {
  heldBy(2);
  sessions["http://session-2"] = 2;
  assert.match((await setUp()).said, /newer session, of operator 2.*stop that one/);
  assert.deepEqual(did, []);
  // Its gateway may be off for a moment.
  sessions = {};
  savedAt = now / 1000 - 50;
  assert.match((await setUp()).said, /newer session/);
  assert.deepEqual(did, []);
});

test("going back to an earlier session takes the prices back from a newer one that is off", async () => {
  heldBy(2);
  savedAt = now / 1000 - 700;
  assert.match((await setUp()).said, /operator 2 has not released.*in about 59 minutes/);
  assert.deepEqual(did, ["close"]);
  now += 3_600_000;
  ledger = Math.floor(now / 5000);
  await setUp();
  assert.deepEqual(did, ["close", "rollback", "open"]);
  assert.equal(record?.operator, 1);
});

test("a newer session is off once this one answers at its address", async () => {
  heldBy(2);
  sessions["http://session-2"] = 1;
  savedAt = now / 1000 - 5;
  await setUp();
  assert.deepEqual(did, ["close"]);
});

test("the prices are waited for while the session before still runs", async () => {
  flyby.status.operator = 3;
  heldBy(2);
  sessions["http://session-2"] = 2;
  const start = now;
  later = () => {
    if (now - start > 200_000 && record?.operator === 2) record = undefined;
  };
  await setUp().finally(() => (flyby.status.operator = 1));
  assert.deepEqual(did, ["close", "open"]);
});

test("a contract on the session made for another one on Stellar is made again", async () => {
  // The file of the half on Stellar was moved away.
  const { here } = await setUp({ home: {}, here: { ...running, madeFor: contract(5) } });
  assert.deepEqual(did, ["deploy", "deploy app", "open"]);
  assert.equal(here.madeFor, HOME);
  did = [];
  heldBy(1);
  await setUp();
  assert.deepEqual(did, ["wake"]);
});

test("the version before this one finds its key where it looks for it", async () => {
  heldBy(1);
  const { home, here } = await setUp();
  assert.equal(here.stellar, home.stellar);
  assert.equal(here.home, undefined);
});

test("the oracle of the version before this one is closed", async () => {
  heldBy(1);
  const { here } = await setUp({ here: { ...running, madeFor: undefined, hash: "of both", stellar: "33".repeat(32), home: contract(5) } });
  assert.equal(did[0], "close");
  assert.equal(here.home, undefined);
});

test("a transaction found on a later run reaches the site that is built", async () => {
  heldBy(1);
  const { page, served } = await onTestnet({ home: { ...upToDate, worth: { ...upToDate.worth, tx: undefined } }, served: true });
  assert.deepEqual([did, page], [["wake"], { hub: HUB, home: HOME, guard: contract(10), worth: "worth-tx" }]);
  assert.deepEqual(served, page);
});

test("prices that are about to leave are opened again", async () => {
  heldBy(1);
  record!.rollback_from = ledger + 500;
  const start = now;
  later = () => {
    if (now - start > 10_000 && record?.rollback_from) record = undefined;
  };
  assert.match((await setUp()).said, /waiting up to 5 min for the session of operator 1 to release/);
  assert.deepEqual(did, ["open"]);
});

test("a changed build goes to the same address", async () => {
  heldBy(1);
  const { home } = await setUp({ home: { ...upToDate, hash: "of another build" } });
  assert.deepEqual(did, ["upgrade", "wake"]);
  assert.deepEqual([home.home, home.hash], [HOME, upToDate.hash]);
});

test("a build with another record leaves the oracle as it is", async () => {
  heldBy(1);
  const { said, page, home } = await setUp({ home: { ...upToDate, bytes: 184, hash: "of another build" }, here: { ...running, hash: "of another build" } });
  assert.match(said, /stay where they are: its record has 184 bytes, and this version keeps 200\. For a new oracle.*move /);
  // It may have run out of storage, and goes on as it is.
  assert.deepEqual(did, ["wake"]);
  assert.equal(home.hash, "of another build");
  assert.equal(page.home, HOME);
});

test("both contracts and the setup agree on the size of the record", async () => {
  const past = { contract: /PAST: usize = (\d+);/, stellar: /MINUTES: u32 = (\d+);/ };
  for (const [half, found] of Object.entries(past)) assert.equal((5 + 2 * Number(rust(half).match(found)?.[1])) * 8, BYTES, half);
  assert.equal((await setUp({ home: {}, here: {} })).home.bytes, BYTES);
});

test("a session without one of the oracle's feeds goes on, and the prices stay", async () => {
  heldBy(2);
  const { said, page } = await setUp({ home: { ...upToDate, assets: ["BTC", "SOL"], bytes: 2 * BYTES } });
  assert.match(said, /it carries SOL\/USD, which this session has no feed for/);
  assert.deepEqual(did, []);
  assert.equal(page.home, HOME);
});

test("the first run asks for the prices and does not wait for them", async () => {
  flyby.status.operator = 3;
  heldBy(2);
  sessions["http://session-2"] = 2;
  const start = now;
  const { said, page } = await setUp({ flags: ["--quick"] }).finally(() => (flyby.status.operator = 1));
  assert.match(said, /asked the session of operator 2 to release/);
  assert(now - start < 2000);
  assert.deepEqual(did, ["close"]);
  assert.equal(page.home, HOME);
});

test("a price from the future does not say that a session runs", async () => {
  heldBy(2);
  savedAt = now / 1000 + 3600;
  await setUp();
  assert.deepEqual(did, ["close"]);
});

test("one request that fails does not end the wait", async () => {
  heldBy(0);
  sessions["http://session-0"] = 0;
  savedAt = now / 1000 - 5;
  const start = now;
  fails = (request) => request === 100;
  later = () => {
    if (now - start > 200_000 && !record?.operator) record = undefined;
  };
  await setUp();
  assert(asked > 100);
  assert.deepEqual(did, ["close", "open"]);
});

test("requests that all fail end it, soon after the wait", async () => {
  heldBy(1);
  record!.rollback_from = ledger + 500;
  fails = () => true;
  const start = now;
  await assert.rejects(setUp(), /Too many requests/);
  assert(now - start >= 300_000 && now - start < 320_000);
});

test("prices that are released just before they are taken back are opened", async () => {
  heldBy(1);
  record!.rollback_from = ledger;
  // After the look at the record, and before the rollback.
  fails = () => {
    record = undefined;
    return false;
  };
  await setUp();
  assert.deepEqual(did, ["rollback", "open"]);
});

test("an oracle whose file was moved away is closed", async () => {
  heldBy(1);
  const { here, home } = await setUp({ home: {}, here: { ...running, stellar: "33".repeat(32), madeFor: contract(5) } });
  assert.deepEqual(did.slice(0, 2), ["close", "deploy"]);
  assert.deepEqual([here.stellar, here.madeFor], [home.stellar, HOME]);
});

test("a new oracle takes as many feeds as its contract does", async () => {
  const { feeds } = flyby.status;
  flyby.status.feeds = ["A", "B", "C", "D", "E"].map((name) => ({ name: `${name}/USD`, engine: feeds[0]!.engine }));
  const { home } = await setUp({ home: {}, here: {} }).finally(() => (flyby.status.feeds = feeds));
  assert.equal(home.assets.length, Number(rust("contract").match(/MOST: usize = (\d+);/)?.[1]));
});

/** Runs the setup as if this network was testnet. */
const onTestnet = async (options: Parameters<typeof setUp>[0]) => {
  const { passphrase } = flyby.status.network;
  flyby.status.network.passphrase = sdk.NETWORKS.testnet.passphrase;
  return setUp(options).finally(() => (flyby.status.network.passphrase = passphrase));
};
const { guard: _guard, worth: _worth, ...unguarded } = upToDate;
/** What the version before the guard left: its example compared ours with one other. */
const before = { ...unguarded, worth: { home: contract(9), hash: hashOf("stellar/flyby_worth.wasm"), tx: "old-tx" } };

test("on testnet the guard asks three other oracles, and the page hears of it", async () => {
  heldBy(1);
  const { page, said, home } = await onTestnet({ home: unguarded });
  assert.deepEqual(did, ["wake", "deploy guard", "deploy worth"]);
  assert.deepEqual(sources.map((s) => s.kind.tag), ["Flyby", "Reflector", "RedStone", "Chainlink"]);
  assert.equal(new Set(sources.map((s) => s.address)).size, 4);
  assert.equal(sources[0]!.address, HOME);
  assert.deepEqual(page, { hub: HUB, home: HOME, guard: contract(10), worth: "worth-tx" });
  assert.doesNotMatch(said, /one source/);
  did = [];
  assert.deepEqual((await onTestnet({ home })).page, page);
  assert.deepEqual(did, ["wake"]);
});

test("where there is no other oracle no guard is made, as it refuses one address for more than one source", async (t) => {
  heldBy(1);
  const warned = t.mock.method(console, "warn", () => {});
  const { page, said } = await setUp({ home: unguarded });
  assert.deepEqual([did, sources], [["wake"], []]);
  assert.deepEqual(page, { hub: HUB, home: HOME });
  assert.match(said, /one source here, ours/);
  assert.equal(warned.mock.callCount(), 0);
});

test("when the guard refuses, the setup says which oracle is to blame", async () => {
  heldBy(1);
  isRefused = true;
  const { page, said } = await onTestnet({ home: unguarded });
  assert.match(said, /no price for XLM now: Flyby counted, Reflector stale, RedStone stale, Chainlink stale/);
  assert.deepEqual(page, { hub: HUB, home: HOME, guard: contract(10) });
});

test("a run waits three minutes for the first price and says so once, and a quick one leaves that to the next", async () => {
  heldBy(1);
  const { home } = await onTestnet({ home: unguarded });
  const files = { ...home, worth: { ...home.worth, tx: undefined } };
  for (const [flags, after, waits, worth] of [[["--quick"], 0, 0, undefined], [[], 170_000, 171_000, "worth-tx"], [[], Infinity, 180_000, undefined]] as const) {
    const start = now;
    isRefused = true;
    later = () => void (isRefused = now - start < after);
    const { page, said } = await onTestnet({ home: files, flags: [...flags] });
    assert.deepEqual([now - start, page.worth], [waits, worth]);
    assert.equal(said.split("waiting up to 3 minutes").length - 1, waits ? 1 : 0);
    assert.equal(/no price for XLM now/.test(said), waits === 180_000);
  }
});

test("the guard does not wait for the prices to be here", async () => {
  heldBy(2);
  sessions["http://session-2"] = 2;
  isRefused = true;
  const start = now;
  const { page } = await onTestnet({ home: before, flags: ["--quick"] });
  assert.deepEqual(did, ["deploy guard", "deploy worth"]);
  assert.equal(now, start);
  // Not the transaction of the example before.
  assert.deepEqual(page, { hub: HUB, home: HOME, guard: contract(10) });
});

test("a transaction of an earlier example is never told as one of this", async () => {
  heldBy(1);
  for (const [what, done, left] of [["guard", [], {}], ["worth", ["deploy guard"], { guard: contract(10) }]] as const) {
    did = [];
    breaks = `deploy ${what}`;
    const { page, home } = await onTestnet({ home: before });
    assert.deepEqual(did, ["wake", ...done]);
    assert.deepEqual(page, { hub: HUB, home: HOME, ...left });
    // The next run goes on from there.
    [did, breaks] = [[], ""];
    assert.deepEqual((await onTestnet({ home })).page, { hub: HUB, home: HOME, guard: contract(10), worth: "worth-tx" });
    assert.deepEqual(did, ["wake", ...(what === "guard" ? ["deploy guard"] : []), "deploy worth"]);
  }
});

test("an oracle that moved gets a new guard, and a change of the example alone does not", async () => {
  heldBy(1);
  const { home } = await onTestnet({ home: unguarded });
  did = [];
  await onTestnet({ home: { ...home, worth: { ...home.worth, hash: "of another build" } } });
  assert.deepEqual(did, ["wake", "deploy worth"]);
  did = [];
  const moved = sources.map((s) => (s.kind.tag === "RedStone" ? { ...s, address: contract(12) } : s));
  const { page } = await onTestnet({ home: { ...home, guard: { home: contract(11), hash: hashWith("stellar/flyby_guard.wasm", moved) } } });
  assert.deepEqual(did, ["wake", "deploy guard", "deploy worth"]);
  assert.equal(page.guard, contract(10));
});

test("a guard before goes on while a new one cannot be made", async () => {
  heldBy(1);
  const { home } = await onTestnet({ home: unguarded });
  breaks = "deploy guard";
  const { page } = await onTestnet({ home: { ...home, guard: { home: contract(11), hash: "of another build" } } });
  // Without the example's transaction, which was with another guard.
  assert.deepEqual(page, { hub: HUB, home: HOME, guard: contract(11) });
});

test("each run renews the oracle and its guard, also while the guard refuses, without the example, and where they can't be", async () => {
  heldBy(1);
  const { home } = await onTestnet({ home: unguarded });
  renewed = [];
  isRefused = true;
  await onTestnet({ home });
  assert.deepEqual(renewed, [[HOME, contract(10)]]);
  // Nor does it need the example.
  breaks = "deploy worth";
  await onTestnet({ home: { ...home, worth: undefined } });
  assert.deepEqual(renewed[1], renewed[0]);
  breaks = "renew";
  const { page } = await onTestnet({ home });
  assert.equal(page.home, HOME);
});
