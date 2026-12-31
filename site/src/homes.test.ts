import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { APPS } from "../../apps/preview.ts";
import { appNow, FILES, homes } from "./homes.ts";

const at = (letter: string) => `C${letter.repeat(55)}`;

test("a contract has the name of the app that says it's its own, whichever others don't answer", async (t) => {
  const says: Record<string, object> = {
    "https://roulette/app.json": { hub: at("H"), operator: 1, home: at("R"), app: "9BdJ5QwMSK9QvpP7P8MvW77H29Z47jk9aUDpZfA4N1VW", waysOut: ["fwyLVA4z9q6"] },
    "https://outgrow/game.json": { hub: at("H"), home: at("G"), rounds: at("A"), network: { rpcUrl: "" } },
    "https://tapline/market-xlm.json": { hub: at("H"), home: at("X") },
  };
  t.mock.method(globalThis, "fetch", async (url: string) => {
    if (url.startsWith("https://budget")) return new Promise<Response>(() => {});
    if (url.startsWith("https://dice")) throw new TypeError("Failed to fetch");
    return says[url] ? Response.json(says[url]) : new Response("<!doctype html>", { status: 404 });
  });
  const apps = Object.fromEntries(["roulette", "outgrow", "tapline", "dice", "budget"].map((name) => [name, `https://${name}`]));
  const found: [string, string][] = [];
  void homes(apps, { hub: at("H"), operator: 1 }, (address, app) => found.push([address, app]));
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(found.sort(), [["9BdJ5QwMSK9QvpP7P8MvW77H29Z47jk9aUDpZfA4N1VW", "roulette"], [at("A"), "outgrow"], [at("G"), "outgrow"], [at("R"), "roulette"], [at("X"), "tapline"]]);
});

test("an app is to be asked again until each of its files names this session, and its contracts have their name already", async (t) => {
  const files: Record<string, object> = {
    "https://roulette/app.json": { hub: at("H"), operator: 1, home: at("R") },
    "https://dice/app.json": { hub: at("H"), operator: 2, home: at("D") },
    "https://tapline/market.json": { hub: at("H"), operator: 2, home: at("T") },
    "https://tapline/market-xlm.json": { hub: at("A"), operator: 1, home: at("X") },
  };
  t.mock.method(globalThis, "fetch", async (url: string) => (files[url] ? Response.json(files[url]) : new Response("", { status: 404 })));
  const apps = Object.fromEntries(["roulette", "tapline", "dice", "budget"].map((name) => [name, `https://${name}`]));
  const found: string[] = [];
  assert.deepEqual(await homes(apps, { hub: at("H"), operator: 2 }, (_, app) => found.push(app)), { left: { budget: "https://budget", roulette: "https://roulette", tapline: "https://tapline" }, isBehind: true });
  assert.deepEqual(found.sort(), ["dice", "roulette", "tapline", "tapline"]);
  files["https://tapline/market-xlm.json"] = files["https://dice/app.json"]!;
  t.mock.method(globalThis, "fetch", async (url: string) => (files[url] ? Response.json(files[url]) : new Response("null")));
  assert.deepEqual(await homes({ dice: "https://dice", tapline: "https://tapline", budget: "https://budget" }, { hub: at("H"), operator: 2 }, () => {}), { left: { budget: "https://budget" }, isBehind: false });
});

test("an app counts as well only if it names its contract on this session", async (t) => {
  const answers = (says: (url: string) => Response) => t.mock.method(globalThis, "fetch", async (url: string) => says(url));
  const session = { hub: at("H"), operator: 2 };
  const named = (more = {}) => Response.json({ ...session, app: "9BdJ", ...more });
  const xlm = (of: () => Response) => (url: string) => (url.endsWith("/market-xlm.json") ? of() : named());
  const now = (app = "dice", on: typeof session | undefined = session) => appNow(app, `https://${app}`, 100, on);
  const good = [true, "Its site answers and names this session"];
  answers(() => named());
  assert.deepEqual([await now(), await now("tapline")], [good, good]);

  const behind = ["behind", "It still names an earlier session, so it can't be used on this one yet"];
  for (const other of [{ hub: at("A") }, { operator: 1 }]) {
    answers(() => named(other));
    assert.deepEqual(await now(), behind);
    answers(xlm(() => named(other)));
    assert.deepEqual(await now("tapline"), behind);
  }
  answers(() => named());
  assert.deepEqual(await appNow("dice", "https://dice", 100, undefined), [undefined, "Its site answers. For which session is unknown until the session answers"]);

  const stopped = ["stopped", "Its site answers and names this session. It takes nothing new right now"];
  answers(() => named({ stopped: true }));
  assert.deepEqual(await now(), stopped);
  answers(() => named({ stopped: true, operator: 1 }));
  assert.deepEqual(await now(), behind);

  const error = [false, "Its site answers with an error, 503"];
  answers(() => new Response("", { status: 503 }));
  assert.deepEqual([await now(), await now("tapline"), await appNow("dice", "https://dice", 100, undefined)], [error, error, error]);
  answers(() => Response.json({ ...session, app: "9BdJ" }, { status: 503 }));
  assert.deepEqual(await now(), error);
  answers(() => { throw new TypeError("Failed to fetch"); });
  assert.deepEqual(await now(), [false, "Its site isn't answering this page"]);

  const nameless = [false, "Its site doesn't name its contract"];
  for (const body of ["{}", "null", '{"app":""}', "<!doctype html>"]) {
    answers(() => new Response(body));
    assert.deepEqual(await now(), nameless, body);
  }

  // It opens only once its pool is full. Some servers answer with a page of their own instead of 404.
  for (const none of [() => new Response("", { status: 404 }), () => new Response("<!doctype html>")]) {
    answers(xlm(none));
    assert.deepEqual(await now("tapline"), [null, "Its site answers and names this session. Its XLM board isn't open"]);
    answers((url) => (url.endsWith("/market.json") ? named({ operator: 1 }) : none()));
    assert.deepEqual(await now("tapline"), behind);
  }
  answers(xlm(() => new Response("", { status: 503 })));
  assert.deepEqual(await now("tapline"), error);
  answers(xlm(() => Response.json({})));
  assert.deepEqual(await now("tapline"), nameless);
  answers((url) => (url.endsWith("/market.json") ? new Response("", { status: 404 }) : named()));
  assert.deepEqual(await now("tapline"), [false, "Its site answers with an error, 404"]);
});

test("every app writes the file that it is asked for", () => {
  const read = (path: string) => (existsSync(new URL(path, import.meta.url)) ? readFileSync(new URL(path, import.meta.url), "utf8") : "");
  const web = read("../../live/region.Caddyfile");
  for (const [app] of APPS) for (const file of FILES[app] ?? ["app.json"]) {
    const from = ["deploy", "keeper/main", "maker/main", "host/main", "src/market"].map((name) => read(`../../apps/${app}/${name}.ts`)).join();
    assert(from.includes(file), `${app}: ${file}`);
    assert(web.includes(` /${file}`), `other sites may read ${file}`);
  }
});
