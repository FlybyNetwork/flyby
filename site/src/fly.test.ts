import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import * as sdk from "@flyby/sdk";

const mocked = (t: { mock: { module: Function } }, path: string, namedExports: object) => t.mock.module(path, { namedExports });

test("the page passes each block that it reads on to the session it calls, with when it asked", async (t) => {
  const element = () => ({ textContent: "", hidden: false, addEventListener() {}, setAttribute() {}, replaceChildren() {}, prepend() {}, append() {} });
  const elements = new Map<string, object>();
  Object.assign(globalThis, { document: { hidden: false, getElementById: (id: string) => elements.get(id) ?? (elements.set(id, element()), elements.get(id)), addEventListener() {} }, setInterval: () => 0 });
  const listeners: ((s?: object, crowded?: boolean) => void)[] = [];
  const saw: { background?: boolean; block: bigint; at?: number }[] = [];
  const contracts = { hub: "HUB", operator: 1, home: "HOME", app: "APP" };
  mocked(t, "@flyby/sdk", { ...sdk, openFlyby: async (_: string, { background }: { background?: boolean }) => ({ status: {}, saw: (block: bigint, at?: number) => saw.push({ background, block, at }) }) });
  mocked(t, new URL("./shell.ts", import.meta.url).href, {});
  mocked(t, new URL("./hero.ts", import.meta.url).href, { hero: {} });
  mocked(t, new URL("../../apps/moved.ts", import.meta.url).href, { whenMoved() {} });
  mocked(t, new URL("./ledger.ts", import.meta.url).href, { readHub() {} });
  mocked(t, new URL("./kept.ts", import.meta.url).href, { forget() {}, keep() {}, kept() {}, keptOf() {}, leftBehind() {}, whereIs() {} });
  mocked(t, new URL("./entries.ts", import.meta.url).href, { learnNames: async () => contracts, ownContracts: async () => contracts, nameOf() {}, txLink() {} });
  mocked(t, new URL("./pulse.ts", import.meta.url).href, {
    GATEWAY: "", isLow() {}, isResting() {}, onBlock() {}, onLedger() {}, outOfReach() {}, paceText() {}, way: { text: () => "" },
    onSession: (take: (typeof listeners)[number]) => listeners.push(take),
  });
  await import("./fly.ts");
  await sleep(20);
  for (const take of listeners) {
    take({ status: {}, block: 1234, asked: 5000, perSecond: 90 });
    take(undefined, true);
  }
  assert.deepEqual(saw, [{ background: undefined, block: 1234n, at: 5000 }]);
});
