import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { Client } from "@flyby/sdk";
import { tail } from "../src/tail.ts";

test("nobody is told that it follows before the block to begin from is known", async () => {
  let tips = 0;
  const client = {
    async getChainTip() {
      if (tips++ === 0) throw new Error("Not up yet");
      return { blockHeight: 7n };
    },
  } as unknown as Client;
  const known: number[] = [];
  const stop = tail(client, () => (known.push(tips), []), 1, () => {}, () => {});
  while (known.length < 2) await sleep(5);
  await stop();
  assert(known[0]! >= 2, `asked after ${known[0]} looks at the tip, the first of which failed`);
});
