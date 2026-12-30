import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import * as sdk from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import * as room from "../../room.ts";
import * as made from "../src/outgrow.ts";
import * as real from "../src/game.ts";
import * as minds from "../src/minds.ts";
import { STILL } from "../src/rules.ts";

/** How the host has its contract begin. */
let begins!: Parameters<typeof room.openRoom>[4]["start"];
/** What the session is told, by the name of the call, and what it answers. */
const calls: string[] = [];
let status: object = {}, fails: Error | undefined, isStopped = false, game: real.Game;
const { v0_1 } = made.Outgrow, nameOf = (method: unknown) => Object.entries(v0_1).find(([, one]) => one === method)?.[0] ?? "transfer";
mock.module("@flyby/sdk", { namedExports: { ...sdk, clientOptions: () => ({}), lasting: async () => {}, refill: async () => {}, run: async (_wallet: object, _call: object, method: unknown) => {
  calls.push(nameOf(method));
  if (fails) throw fails;
} } });
mock.module("../src/outgrow.ts", { namedExports: { ...made, Outgrow: { v0_1: Object.assign(v0_1, { books: { view: async () => ({ value: { arena: 0n, dots: 0n } }) } }) } } });
mock.module("../../room.ts", { namedExports: { ...room, openRoom: async (...all: Parameters<typeof room.openRoom>) => ((begins = all[4].start), { app: "1".repeat(32), home: "C1" }), closeRoom: async () => calls.push("close") } });
/** Whom the bots leave alone, as of their last look. */
let spared: ReadonlySet<number> | undefined;
/** Whether a bot was on its way out, as of its last move. */
let leaves = false;
mock.module("../src/minds.ts", { namedExports: { ...minds, think: (_seat: number, sight: minds.Sight) => ((spared = sight.spared), STILL) } });
mock.module("../src/game.ts", { namedExports: { ...real, keptOf: async () => ({ life: 1, call: 0, wish: STILL }), Cell: class extends real.Cell {
  override steer = async (...[, , wish]: Parameters<real.Cell["steer"]>) => { leaves = !!wish.leaves; return {} as never; };
  override enter = async () => { calls.push("enter"); return {} as never; };
}, Game: class extends real.Game {
  constructor() {
    super();
    game = this;
    this.isRead = true;
  }
  override now = () => 0;
  override isStopped = () => isStopped;
} } });
/** The contracts on Stellar that were renewed, and whether that fails. */
const renewed: string[] = [];
let isRefused = false;
mock.module("../../renew.ts", { namedExports: { ...(await import("../../renew.ts")), renew: async (_net: object, _payer: object, contracts: string[]) => {
  if (isRefused) throw new Error("Stellar is away");
  renewed.push(...contracts);
} } });
const { spend, startHost } = await import("./host.ts");
let allowed = 0n, isAway = false;
mock.method(ERC20.v0_1.allowance, "view", async () => {
  if (isAway) throw new Error("the session is away");
  return { value: allowed };
});

test("the hourly limit holds over a new start of the host, and what was refused does not count", () => {
  const saved = {};
  assert.ok(spend(saved, "given", 40n, 100n, 0));
  spend(saved, "given", 50n, 100n, 1000)!();
  assert.ok(spend(saved, "given", 60n, 100n, 2000));
  const again = JSON.parse(JSON.stringify(saved));
  assert.equal(spend(again, "given", 1n, 100n, 3000), undefined);
  assert.ok(spend(again, "pocketed", 100n, 100n, 3000), "each has its own");
  assert.ok(spend(again, "given", 40n, 100n, 3_600_000), "the first is an hour old");
});

test("a limit that was spent while the clock was a day ahead holds nothing back once that is set right", () => {
  const saved = {}, day = 86_400_000;
  assert.ok(spend(saved, "given", 100n, 100n, day));
  assert.equal(spend(saved, "given", 1n, 100n, day + 1000), undefined, "within the hour");
  assert.ok(spend(saved, "given", 60n, 100n, 2000));
  assert.equal(spend(saved, "given", 41n, 100n, 3000), undefined, "what it gave since counts");
  assert.deepEqual(JSON.parse(JSON.stringify(saved)), { given: [{ at: 2000, amount: "60" }] });
});

/** Both clocks go by the mocked time: the computer's, and the one that nobody sets. Gives back what ends that. */
function mockClocks(apis: ("setInterval" | "setTimeout")[]) {
  mock.timers.enable({ apis: [...apis, "Date"], now: 1_000_000_000 });
  const time = Date.now, began = time(), passing = mock.method(performance, "now", () => time() - began + 1);
  return () => {
    passing.mock.restore();
    mock.timers.reset();
  };
}

/** A host with an empty arena, a purse and a Stellar that takes each deposit once, however often it is asked. */
async function withPurse(purse: number, deposit: string | undefined, work: (at: { purse: number; has: number; isLate: boolean; fails: boolean; sent: string[]; kept(): string | undefined; given(): unknown[]; after(ms: number): Promise<string[]>; told: unknown[]; approvals: bigint[]; wrong: Set<string>; well: string[] }) => Promise<void>, bots: string[] = [], rounds?: string) {
  const dir = mkdtempSync(join(tmpdir(), "outgrow-")), file = join(dir, "host.json"), key = "11".repeat(32);
  writeFileSync(file, JSON.stringify({ stellar: key, engine: key, bots, deposit, rounds }));
  const endClocks = mockClocks(["setInterval", "setTimeout"]);
  mock.method(globalThis, "fetch", async () => ({ json: async () => status }));
  const at = {
    purse, has: 0, isLate: false, fails: false, sent: [] as string[], told: [] as unknown[], approvals: [] as bigint[], wrong: new Set<string>(), well: [] as string[],
    kept: () => JSON.parse(readFileSync(file, "utf8")).deposit,
    given: () => JSON.parse(readFileSync(file, "utf8")).given,
    after: async (ms: number) => {
      calls.length = 0;
      for (let i = 0; i < ms; i += 50) {
        mock.timers.tick(50);
        for (let n = 0; n < 5; n++) await turn();
      }
      return calls.filter((call) => call === "give");
    },
  };
  const flyby = {
    url: "", client: {}, wallet: (key: Uint8Array) => ({ account: { address: new Uint8Array(32).fill(key[0]!) } }), approve: async (_wallet: object, _token: object, _spender: object, amount: bigint) => void (at.approvals.push(amount), (allowed += amount)), balance: async (_token: object, of: Uint8Array) => BigInt(of[0] === 0x22 ? at.has : at.purse) * sdk.TOKEN, follow: () => () => {},
    status: { port: "1".repeat(32), tasks: "1".repeat(32), tokens: [{ engine: "1".repeat(32), stellar: "XLM" }] },
    deposit: async (_from: object, _token: string, _to: object, amount: bigint, { get, set }: sdk.Kept) => {
      if (!get()) {
        at.sent.push(`deposit ${at.sent.length + 1}`);
        set(at.sent.at(-1));
        if (!at.isLate) at.purse += Number(amount / sdk.TOKEN);
      }
      if (at.fails) throw new sdk.NoAnswer("nobody knows");
    },
  };
  // Its first look at the purse is over before it answers, which takes the time that is made up here.
  let host: Awaited<ReturnType<typeof startHost>> | undefined;
  const signs = { went: (job: string, well: boolean) => void (well ? (at.wrong.delete(job), at.well.push(job)) : at.wrong.add(job)), over: (job: string) => void at.wrong.delete(job), alive() {} };
  const starts = startHost(flyby as never, file, ({ job }) => void (job && at.told.push(job)), signs).then((one) => (host = one));
  try {
    while (!host) await at.after(500);
    game.sitters[0] = { name: "ann", life: 1, isIn: true };
    game.round = { number: 1, ends: 150_000, isOver: false };
    await work(at);
  } finally {
    (await starts).stop();
    endClocks();
    rmSync(dir, { recursive: true });
  }
}

test("a deposit that landed while no host ran is over at the next start, and the next one is a new one", async () => {
  await withPurse(480, "the earlier", async (at) => {
    await at.after(6000);
    assert.deepEqual([at.kept(), at.sent], [undefined, []]);
    at.purse = 40;
    await at.after(6000);
    assert.deepEqual([at.kept(), at.sent, at.purse], [undefined, ["deposit 1"], 540]);
  });
});

test("so is one that came only after the host had stopped waiting for it", async () => {
  await withPurse(480, undefined, async (at) => {
    [at.purse, at.isLate] = [40, true];
    for (let i = 0; i < 2200 && !at.told.includes("stock"); i++) await at.after(50);
    assert.deepEqual([at.kept(), at.sent, at.told], ["deposit 1", ["deposit 1"], ["stock"]]);
    // For as long as it waits for the deposit again.
    await at.after(6000);
    assert.deepEqual([...at.wrong], ["stock"]);
    // Before its next try.
    [at.purse, at.isLate] = [540, false];
    await at.after(6000);
    assert.deepEqual([at.kept(), at.sent, [...at.wrong]], [undefined, ["deposit 1"], []]);
    at.purse = 40;
    await at.after(6000);
    assert.deepEqual([at.kept(), at.sent, at.purse], [undefined, ["deposit 1", "deposit 2"], 540]);
  });
});

test("the standings and the rounds on Stellar are looked at once an hour, also while the purse cannot be filled", async () => {
  [isAway, isRefused] = [true, true];
  renewed.length = 0;
  await withPurse(480, undefined, async (at) => {
    isRefused = false;
    await at.after(6000);
    assert.deepEqual([renewed, at.told.filter((job) => job === "renew")], [[], ["renew"]]);
    // One try that failed is no trouble yet, as they last for weeks.
    assert(!at.wrong.has("renew"));
    // Only the clock moves on, or every timer would run through the hour.
    const now = performance.now.bind(performance);
    const clock = mock.method(performance, "now", () => now() + 3_600_000);
    await at.after(6000);
    assert.deepEqual(renewed, ["C1", "C2"]);
    clock.mock.restore();
    assert.ok(at.told.includes("stock"));
  }, [], "C2");
  isAway = false;
});

test("they aren't renewed before a deposit that is signed and not through, but an hour later", async () => {
  renewed.length = 0;
  await withPurse(480, "the earlier", async (at) => {
    await at.after(6000);
    assert.deepEqual([at.kept(), renewed, at.told], [undefined, [], ["renew"]]);
    const now = performance.now.bind(performance);
    const clock = mock.method(performance, "now", () => now() + 3_600_000);
    await at.after(6000);
    clock.mock.restore();
    assert.deepEqual(renewed, ["C1", "C2"]);
  }, [], "C2");
});

test("so are they in a session that is full or ends, and it's told if that fails", async () => {
  for (const its of [{ full: true }, { closing: true }]) {
    [status, isRefused] = [its, true];
    renewed.length = 0;
    await withPurse(480, undefined, async (at) => {
      let hours = 0;
      const now = performance.now.bind(performance);
      const clock = mock.method(performance, "now", () => now() + hours * 3_600_000);
      try {
        await at.after(11_000);
        assert(!at.wrong.has("renew"));
        hours++;
        await at.after(11_000);
        assert.ok(at.wrong.has("renew"));
        isRefused = false;
        hours++;
        await at.after(11_000);
        assert.deepEqual([renewed, at.wrong.has("renew")], [["C1", "C2"], false]);
      } finally {
        clock.mock.restore();
        [status, isRefused] = [{}, false];
      }
    }, [], "C2");
  }
});

test("a bot without the stake stays out until it has it", async () => {
  await withPurse(480, undefined, async (at) => {
    at.has = 4;
    await at.after(9000);
    assert.ok(!calls.includes("enter"));
    at.has = 25;
    await at.after(9000);
    assert.ok(calls.includes("enter"));
  }, ["22".repeat(32)]);
});

test("the bots and the gifts go on when a clock that was a day ahead is set right, and a newcomer is left alone for no longer", async () => {
  await withPurse(480, undefined, async (at) => {
    at.has = 25;
    game.frames.push({ time: 0, players: new Map(), pieces: new Map(), lunges: new Map(), viruses: [], shots: [], dots: [] });
    game.sitters[1] = { name: toBase58(new Uint8Array(32).fill(0x22) as ContractAddress), life: 1, isIn: true };
    fails = new sdk.NotTaken("no");
    const now = Date.now, clock = mock.method(Date, "now", () => now() + 86_400_000);
    assert.deepEqual(await at.after(5000), ["give"]);
    assert.ok(spared!.has(0));
    fails = undefined;
    clock.mock.restore();
    spared = undefined;
    assert.deepEqual(await at.after(9000), ["give"]);
    assert.ok(spared!.has(0), "the bot goes on");
    await at.after(78_000);
    assert.ok(!spared!.has(0));
  }, ["22".repeat(32)]);
});

test("what a clock that was a day ahead noted as given is dropped once that is set right, also if nothing is given then", async () => {
  await withPurse(480, undefined, async (at) => {
    game.frames.push({ time: 0, players: new Map(), pieces: new Map(), lunges: new Map(), viruses: [], shots: [], dots: [] });
    const now = Date.now, clock = mock.method(Date, "now", () => now() + 86_400_000);
    assert.deepEqual(await at.after(5000), ["give"]);
    assert.equal(at.given().length, 1);
    game.sitters[0] = undefined;
    clock.mock.restore();
    assert.deepEqual(await at.after(61_000), []);
    assert.deepEqual(at.given(), []);
  });
});

test("the bots go a minute after the last person, also if a clock that was a day ahead is set right meanwhile", async () => {
  await withPurse(480, undefined, async (at) => {
    game.sitters[1] = { name: toBase58(new Uint8Array(32).fill(0x22) as ContractAddress), life: 1, isIn: true };
    game.frames.push({ time: 0, players: new Map(), pieces: new Map(), lunges: new Map(), viruses: [], shots: [], dots: [] });
    const now = Date.now, clock = mock.method(Date, "now", () => now() + 86_400_000);
    await at.after(5000);
    game.sitters[0] = undefined;
    await at.after(1000);
    clock.mock.restore();
    await at.after(50_000);
    assert.ok(!leaves);
    await at.after(12_000);
    assert.ok(leaves);
  }, ["22".repeat(32)]);
});

test("the bots leave each newcomer alone for 90 seconds", async () => {
  await withPurse(480, undefined, async (at) => {
    game.sitters[1] = { name: toBase58(new Uint8Array(32).fill(0x22) as ContractAddress), life: 1, isIn: true };
    game.frames.push({ time: 0, players: new Map(), pieces: new Map(), lunges: new Map(), viruses: [], shots: [], dots: [] });
    await at.after(88_000);
    assert.ok(spared!.has(0));
    await at.after(4000);
    assert.ok(!spared!.has(0));
    game.sitters[0] = { name: "ann", life: 2, isIn: true };
    await at.after(1000);
    assert.ok(spared!.has(0), "each life is new");
    await at.after(92_000);
    assert.ok(!spared!.has(0));
    // Lives are counted by seat, so another one can give them the same number.
    [game.sitters[0], game.sitters[2]] = [undefined, { name: "ann", life: 2, isIn: true }];
    await at.after(1000);
    assert.ok(spared!.has(2), "also in another seat");
  }, ["22".repeat(32)]);
});

test("the contract hears which players are the host's bots", async (t) => {
  const { invocation } = v0_1.initialize;
  t.mock.method(v0_1.initialize, "invocation", (...[at, limit, args]: Parameters<typeof invocation>) => ({ ...invocation(at, limit, args), args }));
  const rounds = "CD5X5YJSUQU4SIIJINZH55NZOVQUZCOOSYVROQW5LV3QT77TKNVACC57";
  await withPurse(480, undefined, async () => {
    const { args } = (await begins(sdk.toEngine(rounds)))(new Uint8Array(32) as ContractAddress) as unknown as { args: { config: { bots: Uint8Array[]; house: Uint8Array } } };
    assert.deepEqual(args.config.bots.map((bot) => bot[0]), [0x22, 0x33]);
    assert.equal(args.config.house[0], 0x11);
  }, ["22".repeat(32), "33".repeat(32)], rounds);
});

test("what the arena may take is renewed before it runs out", async () => {
  allowed = 0n;
  await withPurse(480, undefined, async (at) => {
    await at.after(20_000);
    assert.deepEqual(at.approvals, [1_000_000n * sdk.TOKEN], "once");
    allowed = 20n * sdk.TOKEN;
    await at.after(6000);
    assert.equal(at.approvals.length, 2);
  });
});

test("the house gives nothing while nobody knows what became of a deposit", async () => {
  await withPurse(480, undefined, async (at) => {
    [at.purse, at.isLate, at.fails] = [40, true, true];
    await at.after(6000);
    game.round = { number: 2, ends: 1e12, isOver: false };
    assert.deepEqual([at.kept(), await at.after(9000)], ["deposit 1", []]);
    [at.purse, at.fails] = [540, false];
    assert.deepEqual([await at.after(9000), at.kept(), at.sent], [["give"], undefined, ["deposit 1"]]);
  });
});

test("a gift that fails goes wrong until one goes through, however often it's tried", async () => {
  await withPurse(480, undefined, async (at) => {
    fails = new sdk.NotTaken("no");
    try {
      let gifts = 0;
      for (let i = 0; i < 60; i++) {
        gifts += (await at.after(1000)).length;
        assert.equal(at.wrong.has("fill"), gifts > 0);
      }
      assert(gifts > 3 && !at.well.includes("fill"), "in between it's never well");
    } finally {
      fails = undefined;
    }
    await at.after(11_000);
    assert(!at.wrong.has("fill"));
  });
});

test("the house and the timer: a gift is tried again after a pause and counts only if it may have gone, and a session that ends is left", async () => {
  const dir = mkdtempSync(join(tmpdir(), "outgrow-")), file = join(dir, "host.json");
  const endClocks = mockClocks(["setInterval"]);
  mock.method(globalThis, "fetch", async () => ({ json: async () => status }));
  const wallet = () => ({ account: { address: new Uint8Array(32) } });
  const flyby = { url: "", client: {}, wallet, approve: async () => {}, balance: async () => 1000n * sdk.TOKEN, follow: () => () => {}, status: { port: "1".repeat(32), tasks: "1".repeat(32), tokens: [{ engine: "1".repeat(32) }] } };
  const { stop } = await startHost(flyby as never, file, () => {});
  const after = async (ms: number) => {
    calls.length = 0;
    for (let i = 0; i < ms; i += 50) {
      mock.timers.tick(50);
      for (let n = 0; n < 5; n++) await turn();
    }
    return calls.filter((call) => call !== "enter" && call !== "steer");
  };
  const counted = () => JSON.parse(readFileSync(file, "utf8")).given.length;
  try {
    game.sitters[0] = { name: "ann", life: 1, isIn: true };
    game.round = { number: 1, ends: 150_000, isOver: false };
    fails = new sdk.NotTaken("no");
    assert.deepEqual(await after(9000), ["give"]);
    assert.equal(counted(), 0, "it certainly was not sent");
    fails = new sdk.NoAnswer("nobody knows");
    assert.deepEqual(await after(9000), ["give"]);
    assert.equal(counted(), 1);
    fails = undefined;
    assert.deepEqual([await after(9000), await after(20_000)], [["give"], []]);
    isStopped = true;
    assert.deepEqual(await after(10_000), ["wake"]);
    status = { full: true };
    await after(10_000);
    await after(20_000);
    assert.deepEqual(calls, [], "nothing would come of it, also not for the computers");
    status = { closing: true };
    assert.ok((await after(20_000)).every((call) => call === "close") && calls.length);
  } finally {
    stop();
    endClocks();
    rmSync(dir, { recursive: true });
  }
});
