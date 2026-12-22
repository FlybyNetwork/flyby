// The queues between the engine and Stellar, with a pretend hub that refuses,
// fails and loses replies. Needs nothing running.

import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { ContractAddress } from "@thruputchain/client";
import { type BridgeEvent, type BridgeOptions, type Progress, startBridge } from "../src/bridge.ts";
import { type Bundle, type CashOut, type HubCalls, Refused } from "../src/stellar.ts";

/** Holds to the hub's rules: newer commits only, all of a bundle or nothing, totals only grow. */
class PretendHub {
  records = new Map<string, { delegation: bigint; commits: bigint }>();
  ran: string[] = [];
  paid = new Map<string, bigint>();
  /** Why it will not take a call, if so. */
  refuses: (b: Bundle) => string | false = () => false;
  refusesPayment: (out: CashOut) => boolean = () => false;
  /** What happens to a call on its way: it may fail before landing, or after. */
  trouble: () => "before" | "after" | undefined = () => undefined;

  give(app: string, delegation: bigint) {
    this.records.set(`${app}/${delegation}`, { delegation, commits: 0n });
  }

  calls: HubCalls = {
    operator: 1,
    hub: {
      record: async ({ app, key }: any) => ({ result: this.records.get(`${app}/${key[0]}`) }),
      paid: async ({ to }: any) => ({ result: this.paid.get(to) ?? 0n }),
      spec: { eventTopicFilter: () => [] },
      options: { contractId: "hub" },
    } as unknown as HubCalls["hub"],
    commit: (b) =>
      this.land(() => {
        for (const c of b.commits) {
          const record = this.records.get(`${b.app}/${c.key[0]}`);
          if (record?.delegation !== c.delegation || c.number <= record.commits) {
            throw new Refused("WrongCommit");
          }
        }
        const why = this.refuses(b);
        if (why) throw new Refused(why);
        for (const c of b.commits) {
          this.records.get(`${b.app}/${c.key[0]}`)!.commits = c.number;
        }
        this.ran.push(...b.actions.map((a) => a.contract));
      }),
    cashOut: (out) =>
      this.land(() => {
        if (this.refusesPayment(out)) throw new Refused("no trustline");
        if (out.total <= (this.paid.get(out.to) ?? 0n)) throw new Refused("NothingDue");
        this.paid.set(out.to, out.total);
      }),
  };

  private async land(change: () => void) {
    await sleep(1);
    const trouble = this.trouble();
    if (trouble === "before") throw new Error("lost on the way");
    change();
    if (trouble === "after") throw new Error("reply lost");
    return "hash";
  }
}

const bundle = (app: string, delegation: bigint, number: bigint, action?: string): Bundle => ({
  app,
  commits: [
    {
      key: Buffer.from([Number(delegation)]),
      delegation,
      number,
      state: Buffer.alloc(8),
      release: false,
    },
  ],
  actions: action ? [{ contract: action, data: Buffer.alloc(0) }] : [],
});
const together = (...bundles: Bundle[]): Bundle => ({
  app: bundles[0]!.app,
  commits: bundles.flatMap((b) => b.commits),
  actions: bundles.flatMap((b) => b.actions),
});
const cashOut = (to: string, total: bigint): CashOut => ({
  token: "xlm",
  player: new Uint8Array(32),
  to,
  total,
});

function open(hub: PretendHub, work: Partial<Progress>) {
  const events: BridgeEvent[] = [];
  const saved = { current: undefined as Progress | undefined };
  const progress: Progress = {
    ledger: 1,
    block: 1n,
    bundles: [],
    cashOuts: [],
    releases: [],
    ...work,
  };
  const stop = startBridge({
    stellar: { getEvents: async () => ({ events: [], cursor: "c" }) },
    client: {
      getEvents: async () => ({ events: [], latestIndexedBlockHeight: 0n, nextCursor: null }),
    },
    calls: hub.calls,
    wallet: {},
    port: new Uint8Array(32) as ContractAddress,
    tokens: [],
    progress,
    save: (p: Progress) => (saved.current = structuredClone(p)),
    report: (e: BridgeEvent) => events.push(e),
  } as unknown as BridgeOptions);
  return { events, saved, stop };
}

async function until(what: string, met: () => boolean, seconds = 10) {
  for (const end = Date.now() + seconds * 1000; !met(); await sleep(10)) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
  }
}

test("a record Stellar will not take holds up nobody else", async () => {
  const hub = new PretendHub();
  for (let d = 1n; d <= 9n; d++) hub.give("a", d);
  hub.give("b", 1n);
  hub.refuses = (b) => b.commits.some((c) => c.delegation === 3n) && "app trapped";
  const bundles = [1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n, 9n].map((d) => bundle("a", d, 1n, `a${d}`));
  bundles.push(bundle("b", 1n, 1n, "b1"));
  // The bad record shares one with good ones, which must be freed from it.
  bundles.push(together(bundle("a", 8n, 2n), bundle("a", 3n, 2n), bundle("a", 9n, 2n)));
  const b = open(hub, { bundles });
  const at = (id: string) => hub.records.get(id)!.commits;
  await until("the others", () => at("a/8") === 2n && at("a/9") === 2n && at("b/1") === 1n, 20);
  assert.deepEqual([...hub.ran].sort(), ["a1", "a2", "a4", "a5", "a6", "a7", "a8", "a9", "b1"]);
  assert.equal(at("a/3"), 0n);
  assert(b.events.some((e) => e.kind === "stuck" && e.what === "commit 1 of 3"));
  hub.refuses = () => false;
  await until("the record once its app takes it", () => at("a/3") === 2n, 20);
  await b.stop();
  assert.deepEqual(b.saved.current?.bundles, []);
});

test("an action too heavy for Stellar does not hold back the state", async () => {
  const hub = new PretendHub();
  hub.give("a", 1n);
  hub.refuses = (b) => b.actions.length > 0 && "too much work";
  const b = open(hub, { bundles: [bundle("a", 1n, 1n, "heavy")] });
  await until("the commit", () => hub.records.get("a/1")!.commits === 1n);
  await until("the report", () => b.events.some((e) => e.kind === "committed" && e.withoutActions));
  await b.stop();
  assert.deepEqual(hub.ran, []);
});

test("commits of a record taken back are dropped, and the rest go through", async () => {
  const hub = new PretendHub();
  hub.give("a", 2n);
  const gone = bundle("a", 1n, 4n);
  const b = open(hub, {
    bundles: [gone, together(bundle("a", 1n, 5n), bundle("a", 2n, 1n))],
  });
  await until("the other", () => hub.records.get("a/2")!.commits === 1n);
  await b.stop();
  assert.deepEqual(b.saved.current?.bundles, []);
  assert(!b.events.some((e) => e.kind === "stuck"));
});

test("a refused payment waits, is not forgotten, and stops no other", async () => {
  const hub = new PretendHub();
  hub.refusesPayment = (out) => out.to === "closed";
  const first = open(hub, { cashOuts: [cashOut("closed", 5n), cashOut("open", 7n)] });
  await until("the open one", () => hub.paid.get("open") === 7n);
  await first.stop();
  assert.deepEqual(
    first.saved.current?.cashOuts.map((c) => c.to),
    ["closed"],
  );
  hub.refusesPayment = () => false;
  const second = open(hub, first.saved.current!);
  await until("the one that was closed", () => hub.paid.get("closed") === 5n);
  await second.stop();
  assert.deepEqual(second.saved.current?.cashOuts, []);
});

test("lost replies and restarts repeat nothing and lose nothing", async () => {
  const hub = new PretendHub();
  const bundles: Bundle[] = [];
  const wanted: string[] = [];
  for (const app of ["a", "b", "c"]) {
    for (let d = 1n; d <= 5n; d++) hub.give(app, d);
    for (let n = 1n; n <= 200n; n++) {
      wanted.push(`${app}${n}`);
      bundles.push(bundle(app, (n % 5n) + 1n, n, `${app}${n}`));
    }
  }
  let i = 0;
  hub.trouble = () => (["before", undefined, "after", undefined, "after"] as const)[i++ % 5];
  let progress: Partial<Progress> = { bundles, cashOuts: [cashOut("x", 3n), cashOut("y", 4n)] };
  for (let left = 1, runs = 0; left > 0; runs++) {
    assert(runs < 60, "it does not get done");
    const b = open(hub, progress);
    await sleep(400);
    await b.stop();
    progress = b.saved.current ?? progress;
    left = progress.bundles!.length + progress.cashOuts!.length;
  }
  assert.deepEqual([...hub.ran].sort(), wanted.sort());
  for (const { commits } of hub.records.values()) assert(commits >= 196n);
  assert.deepEqual([...hub.paid].sort(), [["x", 3n], ["y", 4n]]);
});
