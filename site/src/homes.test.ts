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
  void homes(apps, at("H"), (address, app) => found.push([address, app]));
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(found.sort(), [["9BdJ5QwMSK9QvpP7P8MvW77H29Z47jk9aUDpZfA4N1VW", "roulette"], [at("A"), "outgrow"], [at("G"), "outgrow"], [at("R"), "roulette"], [at("X"), "tapline"]]);
});

test("an app counts as well only if it names its own contract", async (t) => {
  const answers = (says: (url: string) => Response) => t.mock.method(globalThis, "fetch", async (url: string) => says(url));
  const named = () => Response.json({ hub: at("H"), app: "9BdJ" });
  const xlm = (of: () => Response) => (url: string) => (url.endsWith("/market-xlm.json") ? of() : named());
  const now = (app = "dice") => appNow(app, `https://${app}`, 100);
  answers(named);
  assert.deepEqual([await now(), await now("tapline")], [[true, "Its page answers"], [true, "Its page answers"]]);

  const error = [false, "Its page answers with an error, 503"];
  answers(() => new Response("", { status: 503 }));
  assert.deepEqual([await now(), await now("tapline")], [error, error]);
  answers(() => Response.json({ app: "9BdJ" }, { status: 503 }));
  assert.deepEqual(await now(), error);
  answers(() => { throw new TypeError("Failed to fetch"); });
  assert.deepEqual(await now(), [false, "Its page isn't answering"]);

  const nameless = [false, "Its page doesn't say which contract it's for"];
  for (const body of ["{}", "null", '{"app":""}', "<!doctype html>"]) {
    answers(() => new Response(body));
    assert.deepEqual(await now(), nameless, body);
  }

  // It opens only once its pool is full. Some servers answer with a page of their own instead of 404.
  for (const none of [() => new Response("", { status: 404 }), () => new Response("<!doctype html>")]) {
    answers(xlm(none));
    assert.deepEqual(await now("tapline"), [null, "Its page answers. Its XLM board isn't open"]);
  }
  answers(xlm(() => new Response("", { status: 503 })));
  assert.deepEqual(await now("tapline"), error);
  answers(xlm(() => Response.json({})));
  assert.deepEqual(await now("tapline"), nameless);
  answers((url) => (url.endsWith("/market.json") ? new Response("", { status: 404 }) : named()));
  assert.deepEqual(await now("tapline"), [false, "Its page answers with an error, 404"]);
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
