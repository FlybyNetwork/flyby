// What a session answers about its disk and about events that its engine has let go, with a pretend engine that answers as ours does.

import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { type AddressInfo } from "node:net";
import { test } from "node:test";
import { type Client, connect, NETWORKS, oldestKept } from "@flyby/sdk";
import type { Pace } from "../src/pace.ts";
import { type ServerOptions, startServer } from "../src/server.ts";
import { lasting } from "../src/space.ts";

const GONE = { code: -32013, message: "History unavailable", data: { kind: "historyUnavailable" } };

const OPENING: Record<string, unknown> = {
  getVersionInfo: { implementation: "test", wireFormat: "14.0.0", supportedMethods: ["getVersionInfo", "getNetworkInfo", "getChainTip", "getEvents", "getServerLimits", "faucet_requestAirdrop"] },
  getServerLimits: { maxSimulationGas: "100000000", maxSimulationCalldataBytes: "65536", maxEventsPerPage: 200, maxTransactionsPerPage: 200, maxCursorBytes: "1024" },
  getNetworkInfo: { networkHash: "1".repeat(32) },
};

const none = async () => undefined;
const options = {
  host: "127.0.0.1", port: 9716, node: "http://127.0.0.1:1", oldest: () => 1, packs: { blocks: async () => [], oldest: async () => undefined }, state: none, waits: () => 0,
  journal: { askChecked: async (url: string, body: string) => { const answer = await fetch(url, { method: "POST", body }); return { status: answer.status, text: await answer.text() }; } },
  client: { getChainTip: async () => ({ blockHeight: 900n }) } as unknown as Client,
  pace: { blockMs: () => 10, called: none, shown() {}, held() {}, alone: () => false, wanted() {}, resting: () => false } as unknown as Pace,
  behindProxy: false, limits: { callsPerSecond: 2000, faucet: 1 }, onError: () => {},
  status: { network: NETWORKS.local, hub: "", operator: 0, account: "", port: "", tokens: [], feeds: [], tasks: "", random: "", keys: "", blockMs: 10 },
  room: () => ({}), cashOuts: () => ({ waiting: 0, seconds: 0, failed: 0 }), link: () => ({ waiting: 0, seconds: 0, refused: 0, heard: 1 }),
  isLow: () => false, isFull: () => false, xlmLeft: async () => 0, waysOut: () => new Map(), names: {}, faucet: async () => false, callers: { tells: false, ran() {} },
} as unknown as ServerOptions;

test("the status says how long the disk lasts, or for how many hours blocks are kept, as those let go make room again", async (t) => {
  const told = async (keepHours?: number) => {
    const lastsFor = lasting(keepHours);
    // It fills by 4 GB in an hour.
    lastsFor(30e9, 0);
    t.after(await startServer({ ...options, port: keepHours ? 9717 : 9718, status: { ...options.status, keepHours }, room: () => ({ freeGb: 26, hoursLeft: lastsFor(26e9, 3_600_000) }) }));
    const { freeGb, hoursLeft, keepHours: kept } = await (await fetch(`http://127.0.0.1:${keepHours ? 9717 : 9718}/status`)).json();
    return { freeGb, hoursLeft, keepHours: kept };
  };
  assert.deepEqual(await told(), { freeGb: 26, hoursLeft: 6, keepHours: undefined });
  assert.deepEqual(await told(24), { freeGb: 26, hoursLeft: undefined, keepHours: 24 });
});

test("whoever asks for events that are gone is told where to go on", async (t) => {
  const node = createServer(async (request, response) => {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part);
    const { id, method } = JSON.parse(Buffer.concat(parts).toString());
    response.end(JSON.stringify({ jsonrpc: "2.0", id, ...(method in OPENING ? { result: OPENING[method] } : { error: GONE }) }));
  }).listen(0, "127.0.0.1");
  await once(node, "listening");
  t.after(() => node.close());
  const at = `http://127.0.0.1:${(node.address() as AddressInfo).port}`;
  let oldest = 700;
  t.after(await startServer({ ...options, node: at, oldest: () => oldest }));
  const client = await connect("http://127.0.0.1:9716/rpc");
  const ask = () => client.getEvents({ filters: [{ addresses: [new Uint8Array(32) as never] }], limit: 1, start: { order: "ascending", anchor: { kind: "atHeight", blockHeight: 5n } } })
    .then(() => assert.fail("there were events"), (e: unknown) => oldestKept(e));
  assert.equal(await ask(), 700n);
  // A session that keeps all has another reason to answer so, and nothing to go on from.
  oldest = 1;
  assert.equal(await ask(), undefined);
});
