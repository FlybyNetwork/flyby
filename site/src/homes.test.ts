import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { APPS } from "../../apps/preview.ts";
import { FILES, homes } from "./homes.ts";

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

test("every app writes the file that it is asked for", () => {
  const read = (path: string) => (existsSync(new URL(path, import.meta.url)) ? readFileSync(new URL(path, import.meta.url), "utf8") : "");
  const web = read("../../live/region.Caddyfile");
  for (const [app] of APPS) for (const file of FILES[app] ?? ["app.json"]) {
    const from = ["deploy", "keeper/main", "maker/main", "host/main", "src/market"].map((name) => read(`../../apps/${app}/${name}.ts`)).join();
    assert(from.includes(file), `${app}: ${file}`);
    assert(web.includes(` /${file}`), `other sites may read ${file}`);
  }
});
