// The page while the session doesn't answer: budgets for shops on the web are on Stellar alone, so their owner can end them all the same.

import assert from "node:assert/strict";
import { register } from "node:module";
import { mock, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { NETWORKS, TOKEN } from "@flyby/sdk";
import { Asset } from "@stellar/stellar-sdk";
import { anything, Store } from "../../pretend.ts";
import type { SignInOptions } from "../../signin.ts";

type Part = { textContent: string; value: string; type: string; children: Part[]; onclick?: () => Promise<void> };
const parts = new Map<string, Part>();
const part = (id = "") => {
  const children: Part[] = [];
  const all = (of: Part): Part[] => of.children.flatMap((one) => [one, ...all(one)]);
  const it: Part = anything({
    id, value: "", textContent: "", type: "", hidden: false, ariaDisabled: "false", children, addEventListener() {}, dataset: {},
    append: (...more: Part[]) => void children.push(...more), replaceChildren: (...more: Part[]) => void children.splice(0, Infinity, ...more),
    get lastElementChild() { return children.at(-1) ?? part(); }, querySelector: (of: string) => partOf(of), querySelectorAll: () => all(it).filter(({ type }) => type === "button"),
  });
  return it;
};
const partOf = (id: string) => parts.get(id) ?? parts.set(id, part(id)).get(id)!;
Object.assign(globalThis, {
  document: anything({ hidden: false, activeElement: null, getElementById: partOf, createElement: () => part(), querySelectorAll: () => [] }),
  sessionStorage: new Store(), localStorage: new Store(), setInterval: () => 0, matchMedia: () => ({ matches: true }), requestAnimationFrame: () => 0,
});
const main = new URL("./main.ts", import.meta.url).href;
register(`data:text/javascript,${encodeURIComponent(`export async function load(url, context, next) {
  if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
  const found = await next(url, context);
  return url === ${JSON.stringify(main)} ? { ...found, source: String(found.source).replace("import.meta.env", "({})") } : found;
}`)}`);

const net = NETWORKS.testnet, owner = "CDBTL4QFCAHHKGPL67HLNF7AIP3JMKCAYWVLLURQMX2XU465TPOUW4JR";
let tries = 0;
mock.module("../../join.ts", { namedExports: { join: async (without: (contracts: object, isAway: boolean) => string) => {
  // It keeps trying, and tells of it each time.
  while (tries++ < 5) {
    await wait(1);
    partOf("notice").textContent = without({ network: net, tokens: [] }, tries > 2);
  }
  await new Promise(() => {});
} } });
let options!: SignInOptions, logIn!: () => Promise<object>;
let isIn = false;
const tokens: string[] = [];
const who = { address: owner, how: "passkey", signer: async () => "passkey" };
mock.module("../../signin.ts", { namedExports: {
  ...(await import("../../signin.ts")), startSignIn: (given: SignInOptions) => {
    options = given;
    const told: (() => void)[] = [];
    logIn = async () => {
      isIn = (await given.network()) === net;
      for (const tell of told) tell();
      return who;
    };
    return { get who() { return isIn ? who : undefined; }, onChange: (tell: () => void) => void told.push(tell), need: logIn };
  },
} });
mock.module("../../trust.ts", { namedExports: { ...(await import("../../trust.ts")), payable: async (_: object, __: object, token: string) => void tokens.push(token), heldThere: async () => 0n } });
mock.module("../../passkey.ts", { namedExports: { ...(await import("../../passkey.ts")), fundedPayer: async () => "payer" } });
let [left, ends] = [3n * TOKEN, 4_000_000_000n];
const closed: unknown[] = [];
mock.module("../web/budgets.ts", { namedExports: {
  MOST_SHOPS: 20, keepReady: async () => {}, open: async () => "",
  budgetsOf: async (on: object, by: string) => ({ all: on === net && by === owner ? ["C0"] : [], next: 1 }),
  look: async () => ({ left, total: 5n * TOKEN, spent: 2n * TOKEN, ends, agent: "G" }),
  close: async (on: object, signer: string, at: string) => {
    closed.push([on === net, signer, at]);
    // Ending it early ends its time too.
    [left, ends] = [0n, 1n];
    return 3n * TOKEN;
  },
} });

test("while the session doesn't answer, the owner of a budget for shops on the web signs in and ends it", async () => {
  void import("./main.ts");
  const until = async (is: () => unknown) => { for (let i = 0; !is(); i++) await (assert.ok(i < 2000, "in time"), wait(5)); };
  await until(() => partOf("notice").textContent);
  assert.match(partOf("notice").textContent, /^You can still log in, and open and end budgets/);
  // The sign-in goes on without the money that only the session gives.
  await assert.rejects(async () => options.arrival!(), /doesn't answer/);
  await logIn();
  const list = partOf('[data-web="list"]');
  await until(() => list.children.length);
  const end = () => list.children[0]!.children.find(({ type }) => type === "button")!;
  assert.equal(end().textContent, "End it now");
  await end().onclick!();
  assert.deepEqual([closed, list.children.length], [[[true, "passkey", "C0"]], 0]);
  assert.match(partOf('[data-web="notice"]').textContent, /^It's over, and 3 XLM is back/);
  assert.deepEqual(tokens, [Asset.native().contractId(net.passphrase)]);
});
