import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import * as sdk from "@flyby/sdk";
import * as room from "../../room.ts";
import * as made from "../src/engulf.ts";
import * as real from "../src/game.ts";

/** What the session is told, by the name of the call, and what it answers. */
const calls: string[] = [];
let status: object = {}, fails: Error | undefined, isStopped = false, game: real.Game;
const { v0_1 } = made.Engulf, nameOf = (method: unknown) => Object.entries(v0_1).find(([, one]) => one === method)?.[0] ?? "transfer";
mock.module("@flyby/sdk", { namedExports: { ...sdk, lasting: async () => {}, run: async (_wallet: object, _call: object, method: unknown) => {
  calls.push(nameOf(method));
  if (fails) throw fails;
} } });
mock.module("../src/engulf.ts", { namedExports: { ...made, Engulf: { v0_1: Object.assign(v0_1, { books: { view: async () => ({ value: { arena: 0n, dots: 0n } }) } }) } } });
mock.module("../../room.ts", { namedExports: { ...room, openRoom: async () => ({ app: "1".repeat(32), home: "C1" }), closeRoom: async () => calls.push("close") } });
mock.module("../src/game.ts", { namedExports: { ...real, Cell: class extends real.Cell {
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
const { spend, startHost } = await import("./host.ts");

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

test("the house and the timer: a gift is tried again after a pause and counts only if it may have gone, and a session that ends is left", async () => {
  const dir = mkdtempSync(join(tmpdir(), "engulf-")), file = join(dir, "host.json");
  mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000_000 });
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
    mock.timers.reset();
    rmSync(dir, { recursive: true });
  }
});
