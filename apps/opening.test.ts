import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { mock, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import * as sdk from "@flyby/sdk";
import { StrKey } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { address, anything, localStorage, session, Store } from "./pretend.ts";
import * as signin from "./signin.ts";
import { Player } from "./tapline/src/player.ts";
import { Tapline } from "./tapline/src/tapline.ts";

/** How many pages were opened. Each stops once the next one is. */
let visits = 0;
// A second here takes ten milliseconds.
const { setTimeout: later } = globalThis;
Object.assign(globalThis, { setInterval: () => 0, setTimeout: (work: () => void, ms = 0) => {
  const mine = visits;
  return later(() => { if (mine === visits) work(); }, ms / 100).unref();
} });

registerHooks({
  resolve(name, context, next) {
    if (name.startsWith("@fontsource")) return { url: "none:.css", shortCircuit: true };
    const found = next(name, context);
    // Each page has its own, as it notes what the page watches.
    return found.url.endsWith("/apps/moved.ts") ? { ...found, url: `${found.url}?${visits}` } : found;
  },
  load(url, context, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    // Node gives no source for an old module without a type.
    if (url.endsWith("/nacl-fast.js")) return { format: "commonjs", source: readFileSync(new URL(url)), shortCircuit: true };
    const loaded = next(url, context);
    return /\/src\/(main|chrome)\.ts/.test(url) ? { ...loaded, source: Buffer.from(loaded.source as Uint8Array).toString().replaceAll("import.meta.env", "({})") } : loaded;
  },
});

/** The page's parts, by their names. */
const parts = new Map<string, { textContent: string; hidden?: boolean }>();
const part = (id: string) => parts.get(id) ?? parts.set(id, anything({ textContent: "" })).get(id)!;
let reloads = 0;
let draws = false;
const place = { hash: "", search: "", hostname: "page.test", pathname: "/", href: "http://page.test/", origin: "http://page.test", reload: () => void reloads++ };
Object.assign(globalThis, {
  window: globalThis, addEventListener() {}, requestAnimationFrame: (draw: (at: number) => void) => (draws ? Number(setTimeout(() => draw(performance.now()), 1000)) : 0), cancelAnimationFrame() {}, matchMedia: () => ({ matches: false, addEventListener() {} }),
  location: place, scrollY: 0, sessionStorage: new Store(), innerWidth: 1000, innerHeight: 800, devicePixelRatio: 1,
  getComputedStyle: () => anything(), ResizeObserver: class { observe() {} }, HTMLElement: class {}, Option: class {},
  document: anything({ hidden: false, addEventListener() {}, getElementById: part, fonts: { ready: Promise.resolve(), load: async () => {} } }),
});
/** Not the usual one, which ends with each test. */
const modules = new (mock.constructor as new () => typeof mock)();
modules.method(console, "warn", () => {});
const { flyby } = session();
const named = (n: number) => toBase58(address(n));
Object.assign(flyby, { onCrowded: () => () => {}, follow: () => () => {}, watch: () => ({ again: async () => {} }), saw() {} });
Object.assign(flyby.status, { feeds: ["BTC/USD", "XLM/USD"].map((name) => ({ name, engine: named(5) })) });
/** The session, which is silent for the pages that only wait for it. */
let answers: () => Promise<typeof flyby> = () => new Promise(() => {});
modules.module("@flyby/sdk", { namedExports: { ...sdk, openFlyby: () => answers() } });
/** The real sign-in, for the pages that need it. */
let signs: typeof signin.startSignIn | undefined;
modules.module(new URL("./signin.ts", import.meta.url).href, { namedExports: { ...signin, startSignIn: (options: signin.SignInOptions) => signs?.(options) ?? anything({ who: undefined, wanted: () => undefined }) } });

const pages: [name: string, file: string, open: (visit: number) => unknown, search?: string, hasSeen?: () => boolean][] = [
  ["the templates", "/app.json", async (visit) => (await import(`./join.ts?${visit}`)).join()],
  ["Offer", "/app.json", (visit) => import(`./offer/src/main.ts?${visit}`)],
  ["Exchange", "/market.json", (visit) => import(`./exchange/src/main.ts?${visit}`)],
  ["Exchange's about page", "/market.json", (visit) => import(`./exchange/src/about.ts?${visit}`)],
  ["Outgrow's about page", "/game.json", (visit) => import(`./outgrow/src/about.ts?${visit}`)],
  ["Tapline's fair page", "/market.json", (visit) => import(`./tapline/src/fair-page.ts?${visit}`)],
  ["Tapline", "/market.json", (visit) => import(`./tapline/src/main.ts?${visit}`)],
  ["Tapline's XLM", "/market-xlm.json", (visit) => import(`./tapline/src/main.ts?${visit}`), "?xlm"],
  // Bitcoin's is made anew with every session, XLM's may not be.
  ["Tapline's XLM, by Bitcoin's board", "/market.json", (visit) => import(`./tapline/src/main.ts?${visit}`), "?xlm"],
  // It goes over once the session has said that nothing of the player is left in the old arena.
  ["Outgrow", "/game.json", (visit) => import(`./outgrow/src/main.ts?${visit}`), "", () => part("play").textContent === "Opening the new version"],
];
for (const [name, file, open, search = "", hasSeen = () => reloads === 1] of pages) test(`${name}: a page that loaded one version starts over with the next, also if its first look for that failed`, async () => {
  /** The reads that are sent as the page opens. Only the one that the page loads its app by gets an answer. */
  let first: ((answer: Response | Error) => void)[] | undefined = [];
  const caches: unknown[] = [];
  globalThis.fetch = (async (path: string, { cache }: RequestInit = {}) => {
    if (path !== file) return path.endsWith(".json") ? Response.json({ app: named(7), hub: "hub", operator: 1 }) : Promise.reject(new TypeError("fetch failed"));
    caches.push(cache);
    if (!first) return Response.json({ app: named(8) });
    const answer = await new Promise<Response | Error>((done) => first!.push(done));
    if (answer instanceof Error) throw answer;
    return answer;
  }) as typeof fetch;
  [reloads, place.search] = [0, search];
  void open(++visits);
  while (!first.length) await sleep(5);
  await sleep(20);
  const [load, ...looks] = first.reverse();
  first = undefined;
  load!(Response.json({ app: named(7), hub: "hub", operator: 1 }));
  for (const look of looks) look(new TypeError("fetch failed"));
  await sleep(600);
  assert.ok(hasSeen());
  // Else a page that the browser has kept the old file for would start over again and again.
  assert.deepEqual(new Set(caches), new Set(["no-store"]));
});

test("a page that opens on the next version while it waits for the session doesn't start over for that one, but for the one after", async () => {
  let app = named(7);
  globalThis.fetch = (async () => Response.json({ app, hub: "hub", operator: 1 })) as typeof fetch;
  [reloads, answers] = [0, async () => { throw new Error("The session doesn't answer"); }];
  void (await import(`./join.ts?${++visits}`)).join();
  await sleep(20);
  // It tries again every 3 seconds, and looks for a next version every 15.
  app = named(8);
  await sleep(400);
  assert.equal(reloads, 0);
  answers = () => new Promise(() => {});
  await sleep(100);
  app = named(9);
  await sleep(400);
  assert.equal(reloads, 1);
});

test("Outgrow, which waits before it starts over, goes on with the next version if it opened on that meanwhile", async () => {
  let app = named(7), refuse!: (why: Error) => void;
  globalThis.fetch = (async (path: string) => {
    if (path.endsWith(".json")) return Response.json({ app, home: StrKey.encodeContract(address(5) as never), hub: "hub", operator: 1 });
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  [answers, place.search] = [() => new Promise((_, no) => { refuse = no; }), ""];
  parts.clear();
  void import(`./outgrow/src/main.ts?${++visits}`);
  await sleep(50);
  app = named(8);
  await sleep(300);
  assert.equal(part("play").textContent, "Opening the new version");
  answers = async () => flyby;
  refuse(new Error("The session doesn't answer"));
  await sleep(200);
  assert.equal(part("play").textContent, "Play for 5 XLM");
  app = named(9);
  await sleep(400);
  assert.equal(part("play").textContent, "Opening the new version");
});

test("an answer that was on its way while the page opened on the next version has it start over for nothing", async () => {
  const waiting: ((answer: Response) => void)[] = [];
  globalThis.fetch = (() => new Promise((done) => waiting.push(done))) as typeof fetch;
  reloads = 0;
  const { startOver } = await import(`./moved.ts?own=${++visits}`) as typeof import("./moved.ts");
  startOver("/game.json", "7");
  while (!waiting.length) await sleep(5);
  startOver("/game.json", "8");
  waiting.shift()!(Response.json({ app: "7" }));
  while (!waiting.length) await sleep(5);
  assert.equal(reloads, 0);
  waiting.shift()!(Response.json({ app: "9" }));
  await sleep(20);
  assert.equal(reloads, 1);
});

const BLOCKED = "This browser doesn't let the site keep your key, so you can't play with test dollars. Allow site data and reload.";
const ROOMLESS = "This browser's storage is full, so the site can't keep your key and you can't play with test dollars. Free some space on this device, then reload.";
for (const [how, says] of [["blocks the site's data", BLOCKED], ["is full", ROOMLESS], ["is full, with a sign-in that waits for room", ROOMLESS]] as const) test(`Tapline opens for practice in a browser that ${how}, and says why it's no more than that`, async (t) => {
  answers = async () => flyby;
  t.mock.method(Tapline.v0_1.config, "view", (async () => ({ value: { lead: 5n, row: 10n ** 9n } })) as never);
  const tells: ((who: undefined) => void)[] = [];
  signs = (options) => ({ ...signin.startSignIn(options), onChange: (tell) => void tells.push(tell) });
  t.after(() => { signs = undefined; });
  if (says === BLOCKED) {
    const own = (["localStorage", "sessionStorage"] as const).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)!] as const);
    // There the page can't even name it.
    for (const [name] of own) Object.defineProperty(globalThis, name, { configurable: true, get() { throw new DOMException("The operation is insecure.", "SecurityError"); } });
    t.after(() => { for (const [name, is] of own) Object.defineProperty(globalThis, name, is); });
  } else {
    if (how !== "is full") {
      localStorage.setItem("tapline-test-keys", "keys of the guest");
      localStorage.setItem("flyby-signed-in", JSON.stringify({ address: StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 1)), how: "wallet", id: "xbull" }));
    }
    t.mock.method(localStorage as Pick<typeof localStorage, "setItem">, "setItem", () => { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); });
  }
  let looks = 0;
  globalThis.fetch = (async (path: string) => {
    if (path.endsWith("/status")) looks++;
    if (path.endsWith(".json")) return Response.json({ app: named(7), hub: "hub", operator: 1 });
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  place.search = "";
  parts.clear();
  void import(`./tapline/src/main.ts?${++visits}`);
  for (let i = 0; i < 100 && !looks; i++) await sleep(10);
  assert.ok(looks, "it goes on beside the open session");
  assert.doesNotMatch(part("closed").textContent, /This browser/);
  (part("real") as unknown as { onclick(): void }).onclick();
  assert.equal(part("notice").textContent, says);
  // Whoever logs in once there is room plays with test dollars after all.
  reloads = 0;
  for (const tell of tells) tell(undefined);
  assert.equal(reloads, 1);
});

test("on a phone Tapline says why the dollars don't come, and its first words stay away from whoever has tapped", async (t) => {
  const was = [globalThis.matchMedia, flyby.faucet, answers] as const;
  t.after(() => {
    signs = undefined;
    [globalThis.matchMedia, flyby.faucet, answers] = was;
    localStorage.removeItem("tapline-falls");
  });
  Object.assign(globalThis, { matchMedia: () => ({ matches: true, addEventListener() {} }) });
  answers = async () => flyby;
  flyby.faucet = async () => { throw new sdk.FaucetEmpty("The faucet has no test dollars right now"); };
  t.mock.method(Tapline.v0_1.config, "view", (async () => ({ value: { lead: 5n, row: 10n ** 9n } })) as never);
  t.mock.method(Player.prototype, "funds", async () => ({ held: 0n, may: 0n }));
  let hasTapped = false;
  t.mock.getter(Player.prototype, "hasTapped", () => hasTapped);
  let given!: signin.SignInOptions, tells: () => void = () => {};
  signs = (options) => {
    given = options;
    return anything({ who: { address: "G", how: "wallet" }, wanted: () => undefined, onChange: (tell: () => void) => { tells = tell; } });
  };
  globalThis.fetch = (async (path: string) => {
    if (path.endsWith(".json")) return Response.json({ app: named(7), hub: "hub", operator: 1 });
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  localStorage.setItem("tapline-falls", "1");
  place.search = "";
  parts.clear();
  void import(`./tapline/src/main.ts?${++visits}`);
  for (let i = 0; i < 100 && !given; i++) await sleep(10);
  await assert.rejects((await given.arrival!()).bring(() => {}), sdk.FaucetEmpty);
  assert.equal(part("notice").textContent, "The test faucet is empty right now. Try again in a few minutes.");
  tells();
  assert.equal(part("start").hidden, false);
  hasTapped = true;
  // The dollars are there, and no square is open any more.
  tells();
  assert.equal(part("start").hidden, true);
});

test("Tapline's fair page asks once for a board that isn't there", async () => {
  const asked: string[] = [];
  globalThis.fetch = (async (path: string) => {
    asked.push(path);
    // A server may answer with a page of its own.
    return path === "/market.json" ? Response.json({ app: named(7), hub: "hub", operator: 1 }) : new Response("<!doctype html>");
  }) as typeof fetch;
  place.search = "";
  void import(`./tapline/src/fair-page.ts?${++visits}`);
  await sleep(500);
  assert.equal(asked.filter((path) => path === "/market-xlm.json").length, 1);
  assert.ok(asked.filter((path) => path === "/market.json").length > 1);
});

test("Tapline's fair page follows a new session also if it couldn't read the first one's file", async () => {
  let app = "";
  globalThis.fetch = (async () => {
    if (!app) throw new TypeError("fetch failed");
    return Response.json({ app });
  }) as typeof fetch;
  [reloads, place.search] = [0, ""];
  void import(`./tapline/src/fair-page.ts?${++visits}`);
  await sleep(50);
  app = named(7);
  await sleep(200);
  assert.equal(reloads, 0);
  app = named(8);
  await sleep(400);
  assert.ok(reloads);
});

test("a file that names nothing at first is compared with what the page loads from it later, not with what is heard first", async () => {
  let app: string | undefined;
  globalThis.fetch = (async () => Response.json({ app })) as typeof fetch;
  reloads = 0;
  const { startOver } = await import(`./moved.ts?own=${++visits}`) as typeof import("./moved.ts");
  startOver("/market.json");
  startOver("/market.json", "8");
  app = "9";
  await sleep(200);
  assert.equal(reloads, 1);
});

test("Tapline's page has the browser load no file early that it watches, as it would get a kept copy of it", () => {
  assert.doesNotMatch(readFileSync(new URL("./tapline/index.html", import.meta.url), "utf8"), /preload[^>]*\.json/);
});

const FULL: [app: string, does: string, says: string][] = [
  ["exchange", "trade", "closed"], ["outgrow", "play", "phase"],
  ...["starter", "offer"].map((app) => [app, "lend anything", "notice"] as [string, string, string]),
  ...["budget", "stream", "auction", "coinflip", "predict", "dice", "roulette"].map((app) => [app, "start", "notice"] as [string, string, string]),
];
for (const [app, does, says] of FULL) test(`${app}: a first visit in a browser whose storage is full is told that, and goes on once there is room`, async (t) => {
  let looks = 0, fails = false;
  globalThis.fetch = (async (path: string) => {
    if (path.endsWith(".json") && !fails) return Response.json({ app: named(7), maker: named(6), home: StrKey.encodeContract(address(5) as never), hub: "hub", operator: 1, network: flyby.status.network });
    if (path.endsWith(".json")) fails = false;
    if (path.endsWith("/status")) looks++;
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  answers = async () => flyby;
  t.mock.method(Tapline.v0_1.config, "view", (async () => ({ value: { lead: 5n, row: 10n ** 9n } })) as never);
  let isFull = "QuotaExceededError";
  const { setItem } = localStorage;
  t.mock.method(localStorage as Pick<typeof localStorage, "setItem">, "setItem", (key: string, value: string) => {
    if (isFull) throw new DOMException("The quota has been exceeded.", isFull);
    setItem.call(localStorage, key, value);
  });
  place.search = "";
  parts.clear();
  draws = app === "outgrow";
  const notice = part(says);
  void import(`./${app}/src/main.ts?${++visits}`);
  // Outgrow shows an example until then. Budget doesn't say that they can log in, which needs a key too.
  const beside = (text: string) => `${draws ? "Example. " : ""}${text}`;
  const until = async (is: () => boolean) => { for (let i = 0; i < 100 && !is(); i++) await sleep(10); };
  const tells = async (text: string) => {
    await until(() => notice.textContent === beside(text));
    assert.equal(notice.textContent, beside(text));
  };
  const told = `This browser's storage is full, so the site can't keep your key and you can't ${does}. Free some space on this device, and this page goes on by itself.`;
  await tells(told);
  // A read that fails meanwhile ends nothing. The starter and Offer read theirs once.
  if (does !== "lend anything") {
    fails = true;
    await until(() => !fails);
    assert.ok(!fails);
  }
  // As Firefox calls it.
  isFull = "NS_ERROR_DOM_QUOTA_REACHED";
  notice.textContent = "";
  await tells(told);
  isFull = "SecurityError";
  await tells(`This browser doesn't let the site keep your key, so you can't ${does}. Allow site data and reload.`);
  assert.equal(looks, 0, "nothing goes on beside a page that isn't open");
  assert.ok(!Object.keys(localStorage).length);
  isFull = "";
  const hasKeys = () => Object.keys(localStorage).some((key) => key.includes("test-key"));
  await until(hasKeys);
  assert.ok(hasKeys());
  const isOver = () => !notice.textContent.includes("This browser") || !!notice.hidden;
  await until(isOver);
  assert.ok(isOver());
});

test("whoever has keys in this browser gets in, also if its storage is full since", async (t) => {
  globalThis.fetch = (async () => Response.json({ app: named(7), hub: "hub", operator: 1 })) as typeof fetch;
  answers = async () => flyby;
  localStorage.setItem("dice-test-keys", "{}");
  t.mock.method(localStorage as Pick<typeof localStorage, "setItem">, "setItem", () => { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); });
  assert.equal((await (await import(`./join.ts?${++visits}`)).join()).flyby, flyby);
});
