import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { test } from "node:test";
import * as sdk from "@flyby/sdk";
import * as titles from "./headline.ts";

test("the status page compares each app with the session it hears, and its title goes by what each row says", async (t) => {
  // Vite puts it there.
  registerHooks({
    load(url, context, next) {
      const file = next(url, context);
      return url.endsWith("/status.ts") ? { ...file, source: `import.meta.env = {}; ${Buffer.from(file.source as Uint8Array)}` } : file;
    },
  });
  const page = readFileSync(new URL("../status/index.html", import.meta.url), "utf8");
  const rows = [...page.matchAll(/data-check="(\w+)"/g)].map(([, check]) => {
    const parts: Record<string, { textContent: string }> = { dt: { textContent: check! }, dd: { textContent: "" } };
    return { dataset: { check: check! }, className: "", querySelector: (part: string) => parts[part]! };
  });
  const title = { textContent: "", hidden: false };
  const books = { dataset: {}, tHead: { rows: [{ cells: [] }] }, tBodies: [{ replaceChildren() {} }] };
  Object.assign(globalThis, { document: { hidden: false, addEventListener() {}, getElementById: (id: string) => (id === "books" ? books : title), querySelectorAll: () => rows } });
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });

  const app = (operator: number, more = {}) => Response.json({ hub: "HUB", operator, app: "9BdJ", ...more });
  const files: Record<string, () => Response> = {
    "https://dice/app.json": () => app(2),
    "https://auction/app.json": () => app(1, { stopped: true }),
    "https://budget/app.json": () => app(1),
    "https://tapline/market.json": () => app(1),
  };
  t.mock.method(globalThis, "fetch", async (url: string) => files[url]?.() ?? new Response("", { status: 404 }));

  let hears!: (session?: object) => void;
  let parts: Parameters<typeof titles.headline>[0] = [];
  const never = () => new Promise(() => {});
  const mocked = (path: string, namedExports: object) => t.mock.module(path.startsWith(".") ? new URL(path, import.meta.url).href : path, { namedExports });
  mocked("@flyby/sdk", { ...sdk, connect: never });
  mocked("./headline.ts", { headline: (all: typeof parts) => titles.headline((parts = all)) });
  mocked("./council.ts", { AWAY: "", NOBODY: "", UNREAD: "", readCouncil: never, seatText() {}, trustText() {}, works() {} });
  mocked("./pulse.ts", { ANSWER_MS: 4000, GATEWAY: "", LOW_GB: 10, LOW_MEMORY: 0.35, isLow() {}, isResting() {}, onLedger() {}, onSession: (take: typeof hears) => (hears = take), paceText() {} });
  mocked("./shell.ts", { APPS: Object.fromEntries(["dice", "auction", "budget", "tapline"].map((name) => [name, `https://${name}`])) });
  mocked("./signers.ts", { watchChange() {} });
  await import("./status.ts");
  const settled = async () => {
    for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done));
  };
  const goods = () => ["session", "btc", "dice", "auction", "budget", "tapline"].map((name) => parts.find((part) => part.name === name)!.good);
  const status = { hub: "HUB", operator: 1, network: {}, feeds: [], freeGb: 100 };

  hears({ status });
  await settled();
  assert.deepEqual(goods(), [true, undefined, "behind", "stopped", true, null]);
  assert.equal(title.textContent, "dice isn't on this session yet");

  const unknown = [undefined, undefined, undefined, undefined];
  hears({ status: { ...status, operator: 2 } });
  assert.deepEqual(goods().slice(2), unknown, "what an app was on the session before says nothing");
  t.mock.timers.tick(5000);
  await settled();
  assert.deepEqual(goods(), [true, undefined, true, "behind", "behind", "behind"]);
  assert.equal(title.textContent, "3 apps aren't on this session yet");

  let answer!: (says: Response) => void;
  t.mock.method(globalThis, "fetch", async (url: string) => (url.includes("dice") ? new Promise<Response>((done) => (answer = done)) : new Response("", { status: 503 })));
  t.mock.timers.tick(5000);
  await settled();
  const late = answer;
  hears({ status: { ...status, operator: 3 } });
  late(app(2));
  await settled();
  assert.equal(goods()[2], undefined, "an answer from before is compared with no session");
  answer(app(2));
  await settled();
  assert.equal(goods()[2], "behind");

  hears(undefined);
  assert.deepEqual(goods().slice(2), unknown);
  t.mock.method(globalThis, "fetch", async (url: string) => files[url]?.() ?? new Response("", { status: 404 }));
  t.mock.timers.tick(5000);
  await settled();
  assert.deepEqual(goods(), [false, undefined, undefined, undefined, undefined, undefined]);
  assert.equal(title.textContent, "session has a problem");
});
