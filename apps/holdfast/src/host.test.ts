import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import type { Flyby } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { SEATS } from "./game.ts";
import { Holdfast } from "./holdfast.ts";

const at = new Uint8Array(32).fill(9);
mock.module(new URL("../../room.ts", import.meta.url).href, {
  namedExports: {
    WASM: undefined,
    openRoom: async (_flyby: unknown, _saved: unknown, store: () => void, _report: unknown, { start }: { start: (home: unknown) => (at: unknown) => unknown }) => {
      store();
      start("home")(at);
      return { home: "home", app: "app" };
    },
  },
});
mock.module(new URL("../../renew.ts", import.meta.url).href, { namedExports: { keepRenewed: () => () => {}, renew: async () => {} } });
const { startHost } = await import("../host/host.ts");

test("the contract keeps the wins of a match's bots, and leaves out those that fill up an arena", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "host-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const made = t.mock.method(Holdfast.v0_1.initialize, "invocation", (() => {}) as never);
  const flyby = { status: { port: toBase58(at as never) }, wallet: (key: Uint8Array) => ({ account: { address: new Uint8Array(key) } }) } as unknown as Flyby;
  for (const isMatch of [true, false]) {
    const file = join(dir, `${isMatch}.json`);
    await startHost(flyby, file, () => {}, isMatch);
    const { config } = (made.mock.calls.at(-1)!.arguments as unknown as [unknown, unknown, { config: { bots: unknown[] } }])[2];
    assert.equal(JSON.parse(readFileSync(file, "utf8")).bots.length, isMatch ? SEATS : SEATS - 1);
    assert.equal(config.bots.length, isMatch ? 0 : SEATS - 1);
  }
});
