import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { Roulette } from "./roulette.ts";

test("every call that brings a player's money back goes on while the session is nearly full", async () => {
  let asked: { waysOut?: unknown[] } | undefined;
  mock.module("../../launch.ts", { namedExports: { launch: async (app: typeof asked) => void (asked = app) } });
  await import("../deploy.ts");
  const { collect, takeBack, spin, void: giveBack } = Roulette.v0_1;
  assert.deepEqual(new Set(asked!.waysOut), new Set([collect, takeBack, spin, giveBack]));
});
