import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const js = (code: string) => `data:text/javascript,${encodeURIComponent(code)}`;

/** Runs the program with keepers whose pools take so many minutes to fill, or fail with a text. A minute lasts 20 ms. Gives what it said, and
 * the files of the page that is up. The page's folder and that of the build are not the project's. */
function runOf(t: TestContext, pools: Record<"btc" | "xlm", number | string>, { full = [] as string[], minutes = 30 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "tapline-"));
  t.after(() => rmSync(dir, { recursive: true }));
  for (const name of ["data", "public", "served"]) mkdirSync(join(dir, name));
  const fileOf = (name: string) => `market${name === "btc" ? "" : `-${name}`}`;
  // The page knows them from an earlier session.
  for (const name of ["btc", "xlm"]) {
    writeFileSync(join(dir, `data/${fileOf(name)}-P.json`), JSON.stringify({ app: name, layout: 1, funded: full.includes(name) }));
    writeFileSync(join(dir, `public/${fileOf(name)}.json`), '{"app":"earlier"}');
  }
  const parts: Record<string, string> = {
    "@flyby/sdk": 'export const openFlyby = async () => ({ status: { port: "P", feeds: [], tokens: [], hub: "C", operator: 1, network: "local" } });',
    "./keeper.ts": `const pools = ${JSON.stringify(pools)}, names = { BTC: "btc", XLM: "xlm" };
      export const startKeeper = async (_flyby, { pair, report }) => {
        const name = names[pair.feed.slice(0, 3)], takes = pools[name];
        report({ kind: "starts" });
        if (typeof takes === "string") throw new Error(takes);
        await new Promise((done) => setTimeout(done, takes * 60_000));
        report({ kind: "opens" });
        return { app: new Uint8Array(32).fill(name === "btc" ? 1 : 2), home: () => undefined, openTaps: () => 0, stop: async () => {} };
      };`,
    "./income.ts": `export const fileFor = () => "";
      export const startIncome = async (_flyby, { markets }) => {
        console.log(JSON.stringify({ kind: "notes", of: markets.map(({ name }) => name) }));
        return { stop: async () => console.log(JSON.stringify({ kind: "noted" })) };
      };`,
    "../../saved.ts": "export const topUp = async () => {};",
  };
  const hook = `import { registerHooks } from "node:module";
    const parts = ${JSON.stringify(Object.fromEntries(Object.entries(parts).map(([name, code]) => [name, js(code)])))};
    registerHooks({
      resolve: (what, from, next) => from.parentURL?.endsWith("/keeper/main.ts") && parts[what] ? { url: parts[what], shortCircuit: true } : next(what, from),
      load: (url, from, next) => {
        const its = next(url, from);
        return url.endsWith("/keeper/main.ts") ? { ...its, source: String(its.source).replace('new URL("../public/", import.meta.url)', ${JSON.stringify(`new URL(${JSON.stringify(pathToFileURL(`${join(dir, "public")}/`).href)})`)}) } : its;
      },
    });
    const [later, each] = [setTimeout, setInterval];
    globalThis.setTimeout = (what, ms, ...more) => later(what, ms / 3000, ...more);
    globalThis.setInterval = (what, ms, ...more) => each(what, ms / 3000, ...more);
    later(() => process.exit(0), ${minutes * 20});`;
  const { status, stdout, stderr } = spawnSync(process.execPath, ["--import", js(hook), fileURLToPath(new URL("main.ts", import.meta.url)), "--dir", join(dir, "data"), "--served", join(dir, "served")], { cwd: dir, encoding: "utf8", timeout: 60_000 });
  const said = stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line.slice(line.indexOf("{"))) as { kind: string; market?: string; of?: string[] })
    .map(({ kind, market, of }) => [kind, market ?? of?.join()].filter(Boolean).join(" "));
  const has = (folder: string) => ["btc", "xlm"].filter((name) => existsSync(join(dir, folder, `${fileOf(name)}.json`)) && !/earlier/.test(readFileSync(join(dir, folder, `${fileOf(name)}.json`), "utf8")));
  return { status, stderr, said, page: has("public"), served: has("served") };
}

test("Bitcoin's pool is filled first, and the page comes with both boards", (t) => {
  const { said, page, stderr } = runOf(t, { btc: 2, xlm: 3 });
  assert.deepEqual(said, ["starts btc", "opens btc", "starts xlm", "opens xlm", "notes btc,xlm", "ready"], stderr);
  assert.deepEqual(page, ["btc", "xlm"]);
});

test("a board whose pool takes longer comes to the page that is up, and to its notes", (t) => {
  const { said, page, served, stderr } = runOf(t, { btc: 1, xlm: 15 });
  assert.deepEqual(said, ["starts btc", "opens btc", "starts xlm", "notes btc", "ready", "opens xlm", "noted", "notes btc,xlm"], stderr);
  assert.deepEqual([page, served], [["btc", "xlm"], ["btc", "xlm"]]);
});

test("a board whose pool is full opens while Bitcoin's is still filling", (t) => {
  const { said, page, stderr } = runOf(t, { btc: 15, xlm: 0 }, { full: ["xlm"], minutes: 12 });
  assert.deepEqual(said, ["starts btc", "starts xlm", "opens xlm", "notes xlm", "ready"], stderr);
  assert.deepEqual(page, ["xlm"], "and nothing sends players to a market of an earlier session");
});

test("without XLM's market Bitcoin's goes on, and without Bitcoin's the program ends and says why", (t) => {
  const one = runOf(t, { btc: 0, xlm: "no room" });
  assert.deepEqual(one.said, ["starts btc", "opens btc", "starts xlm", "warning", "starts xlm", "warning", "notes btc", "ready"], one.stderr);
  assert.deepEqual([one.status, one.page], [0, ["btc"]]);
  const none = runOf(t, { btc: "The faucet gives no TESTUSD", xlm: 0 });
  assert.equal(none.status, 1);
  assert.match(none.stderr, /The faucet gives no TESTUSD/);
  assert.ok(!none.said.includes("ready"));
});
