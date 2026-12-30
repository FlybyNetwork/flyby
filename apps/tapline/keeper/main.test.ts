import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const js = (code: string) => `data:text/javascript,${encodeURIComponent(code)}`;

/** What each try to open a board takes in minutes, and the reason if it fails then. The last one stands for all after it. */
type Tries = [number, string?][];

/** Runs the program for so many minutes of its own clock, which jumps to the next timer whenever nothing else is left to do. Gives what it said
 * with the minute, and the files of the page that is up. The page's folder and that of the build are not the project's.
 * The file `blocked` can't be written until a few seconds after the second minute. It's told to end after `stopped` minutes.
 * With `isOld`, Bitcoin's market is from before this code. That one takes `ends` ms to stop, and the notes of both boards take `noting` ms to start. */
function runOf(t: TestContext, boards: Record<"btc" | "xlm", Tries>, minutes = 30, blocked?: string, stopped = Infinity, isOld = false, ends = 0, noting = 0) {
  const dir = mkdtempSync(join(tmpdir(), "tapline-"));
  t.after(() => rmSync(dir, { recursive: true }));
  for (const name of ["data", "public", "served"]) mkdirSync(join(dir, name));
  const fileOf = (name: string) => `market${name === "btc" ? "" : `-${name}`}`;
  // The page knows them from an earlier session.
  for (const name of ["btc", "xlm"]) {
    writeFileSync(join(dir, `data/${fileOf(name)}-P.json`), JSON.stringify({ app: name, layout: 1 }));
    writeFileSync(join(dir, `public/${fileOf(name)}.json`), '{"app":"earlier"}');
  }
  const parts: Record<string, string> = {
    "@flyby/sdk": 'export const openFlyby = async () => ({ status: { port: "P", feeds: [], tokens: [], hub: "C", operator: 1, network: "local" } });',
    "../../rest.ts": "export const watchRest = () => ({ rests: () => false });",
    "./keeper.ts": `const boards = ${JSON.stringify(boards)}, names = { BTC: "btc", XLM: "xlm" };
      export const startKeeper = async (_flyby, { pair, report }) => {
        const name = names[pair.feed.slice(0, 3)], [takes, why] = boards[name].length > 1 ? boards[name].shift() : boards[name][0];
        report({ kind: "starts" });
        if (${isOld} && name === "btc") report({ kind: "old contract" });
        await new Promise((done) => setTimeout(done, takes * 60_000));
        if (why && takes) report({ kind: "filling the pool", has: 3, of: 5, why });
        if (why) throw new Error(why);
        report({ kind: "opens" });
        if (${!!blocked}) setTimeout(() => report({ kind: "kept" }), 1000);
        return { app: new Uint8Array(32).fill(name === "btc" ? 1 : 2), home: () => undefined, openTaps: () => 0, stop: async () => {
          report({ kind: "stops" });
          if (name === "btc") await new Promise((done) => setTimeout(done, ${ends}));
          report({ kind: "stopped" });
        } };
      };`,
    "./income.ts": `export const fileFor = () => "";
      export const startIncome = async (_flyby, { markets }) => {
        const of = markets.map(({ name }) => name);
        console.log(JSON.stringify({ kind: "notes", of }));
        if (${noting} && of.length > 1) await new Promise((done) => setTimeout(done, ${noting}));
        return { stop: async () => console.log(JSON.stringify({ kind: "noted", of })) };
      };`,
    "../../saved.ts": "export const topUp = async () => {};",
  };
  const hook = `import { mkdirSync, rmSync } from "node:fs"; import { registerHooks } from "node:module";
    const parts = ${JSON.stringify(Object.fromEntries(Object.entries(parts).map(([name, code]) => [name, js(code)])))};
    registerHooks({
      resolve: (what, from, next) => from.parentURL?.endsWith("/keeper/main.ts") && parts[what] ? { url: parts[what], shortCircuit: true } : next(what, from),
      load: (url, from, next) => {
        const its = next(url, from);
        return url.endsWith("/keeper/main.ts") ? { ...its, source: String(its.source).replace('new URL("../public/", import.meta.url)', ${JSON.stringify(`new URL(${JSON.stringify(pathToFileURL(`${join(dir, "public")}/`).href)})`)}) } : its;
      },
    });
    const due = [], { log } = console;
    let now = 0;
    const blocked = ${JSON.stringify(blocked ? join(dir, "public", blocked) : "")};
    if (blocked) mkdirSync(blocked);
    globalThis.setTimeout = (what, ms) => void due.push({ at: now + ms, what });
    globalThis.setInterval = (what, ms) => void due.push({ at: now + ms, what, ms });
    process.uptime = () => now / 1000;
    console.log = (...all) => log(Math.floor(now / 60_000), ...all);
    const next = () => {
      setImmediate(next);
      if (!due.length) return;
      const one = due.sort((a, b) => a.at - b.at).shift();
      // Two tries fail.
      if (blocked && now >= 125_000) rmSync(blocked, { recursive: true, force: true });
      if ((now = one.at) > ${minutes} * 60_000) process.exit(0);
      if (one.ms) due.push({ ...one, at: now + one.ms });
      if (now >= ${stopped === Infinity ? "Infinity" : stopped * 60_000}) process.emit("SIGTERM");
      one.what();
    };
    next();`;
  const { status, stdout, stderr } = spawnSync(process.execPath, ["--import", js(hook), fileURLToPath(new URL("main.ts", import.meta.url)), "--dir", join(dir, "data"), "--served", join(dir, "served")], { cwd: dir, encoding: "utf8", timeout: 100_000 });
  const said = stdout.split("\n").filter(Boolean).map((line) => [line.split(" ")[0], JSON.parse(line.slice(line.indexOf("{")))] as [string, { kind: string; market?: string; of?: string[] }])
    .map(([minute, { kind, market, of }]) => [minute, kind, market ?? of?.join()].filter(Boolean).join(" "));
  const has = (folder: string) => ["btc", "xlm"].filter((name) => existsSync(join(dir, folder, `${fileOf(name)}.json`)) && !/earlier/.test(readFileSync(join(dir, folder, `${fileOf(name)}.json`), "utf8")));
  return { status, stderr, said, page: has("public"), served: has("served") };
}

test("Bitcoin's board opens first, and the page comes with both", (t) => {
  const { said, page, stderr } = runOf(t, { btc: [[2]], xlm: [[3]] });
  assert.deepEqual(said, ["0 starts btc", "2 opens btc", "2 starts xlm", "5 opens xlm", "5 notes btc,xlm", "5 ready"], stderr);
  assert.deepEqual(page, ["btc", "xlm"]);
});

test("a board whose pool takes longer comes to the page that is up, and to its notes", (t) => {
  const { said, page, served, stderr } = runOf(t, { btc: [[7]], xlm: [[15]] });
  assert.deepEqual(said, ["0 starts btc", "7 opens btc", "7 starts xlm", "8 notes btc", "8 ready", "22 opens xlm", "22 noted btc", "22 notes btc,xlm"], stderr);
  assert.deepEqual([page, served], [["btc", "xlm"], ["btc", "xlm"]]);
  const slow = runOf(t, { btc: [[50]], xlm: [[15]] }, 60);
  assert.deepEqual(slow.said.slice(1), ["50 opens btc", "50 starts xlm", "50 notes btc", "50 ready"], slow.stderr);
  assert.deepEqual([slow.page, slow.served], [["btc"], ["btc"]], "and nothing sends players to a market of an earlier session");
});

test("also beside a market of Bitcoin's that is older than this code", (t) => {
  const { said, served, stderr } = runOf(t, { btc: [[1]], xlm: [[15]] }, 30, undefined, Infinity, true);
  assert.deepEqual(said.slice(-3), ["16 opens xlm", "16 noted btc", "16 notes btc,xlm"], stderr);
  assert.deepEqual(served, ["btc", "xlm"]);
});

test("XLM's board is never given up: it is tried again every few minutes, and joins in the end", (t) => {
  const fails = "The faucet gives no TESTUSD";
  const { said, page, served, status } = runOf(t, { btc: [[1]], xlm: [[45, fails], [45, fails], [0, fails], [2]] }, 110);
  assert.deepEqual(said.filter((line) => !/ (warning|note.*|filling.*)$/.test(line)), ["0 starts btc", "1 opens btc", "1 starts xlm", "8 ready", "46 starts xlm", "94 starts xlm", "97 starts xlm", "99 opens xlm"]);
  assert.deepEqual([status, said.at(-1), page, served], [0, "99 notes btc,xlm", ["btc", "xlm"], ["btc", "xlm"]]);
});

test("a market that's open isn't opened again if its file can't be written, only the file is", (t) => {
  const { said, page } = runOf(t, { btc: [[1]], xlm: [[1]] }, 5, "market-xlm.json.new");
  assert.deepEqual(said, ["0 starts btc", "1 opens btc", "1 starts xlm", "1 kept btc", "2 opens xlm", "2 retrying", "2 kept xlm", "2 retrying", "2 notes btc,xlm", "2 ready"]);
  assert.deepEqual(page, ["btc", "xlm"]);
});

test("a stop while XLM's pool still fills lets Bitcoin's market settle first, and one before any is open ends at once", (t) => {
  const slow = runOf(t, { btc: [[1]], xlm: [[45]] }, 30, undefined, 3);
  assert.deepEqual([slow.said, slow.status], [["0 starts btc", "1 opens btc", "1 starts xlm", "3 stops btc", "3 stopped btc"], 0], slow.stderr);
  const none = runOf(t, { btc: [[45]], xlm: [[1]] }, 30, undefined, 3);
  assert.deepEqual([none.said, none.status], [["0 starts btc"], 0], none.stderr);
  const up = runOf(t, { btc: [[1]], xlm: [[1]] }, 30, undefined, 3);
  assert.deepEqual(up.said.slice(-5).sort(), ["3 noted btc,xlm", "3 stopped btc", "3 stopped xlm", "3 stops btc", "3 stops xlm"], up.stderr);
});

test("a stop while the notes begin anew for a late board is for the new ones, not once more for those without it", (t) => {
  const { said, status, stderr } = runOf(t, { btc: [[7]], xlm: [[15]] }, 30, undefined, 22.5, false, 0, 40_000);
  assert.deepEqual([said.filter((line) => / note/.test(line)), status], [["8 notes btc", "22 noted btc", "22 notes btc,xlm", "22 noted btc,xlm"], 0], stderr);
});

test("a board that opens while the program ends is stopped too, and no other begins", (t) => {
  // XLM's comes up six seconds after the stop, and Bitcoin's needs nine.
  const late = runOf(t, { btc: [[1]], xlm: [[2.1]] }, 30, undefined, 3, false, 9000);
  assert.deepEqual([late.said.slice(3), late.status], [["3 stops btc", "3 opens xlm", "3 stops xlm", "3 stopped xlm", "3 stopped btc"], 0], late.stderr);
  const next = runOf(t, { btc: [[3.1]], xlm: [[0]] }, 30, undefined, 3, false, 9000);
  assert.deepEqual([next.said, next.status], [["0 starts btc"], 0], next.stderr);
  const fails = runOf(t, { btc: [[1]], xlm: [[2.1, "no room"], [0]] }, 30, undefined, 3, false, 15_000);
  assert.deepEqual([fails.said.slice(3), fails.status], [["3 stops btc", "3 filling the pool xlm", "3 warning", "3 stopped btc"], 0], fails.stderr);
});

test("what fails at once doesn't hold up the page", (t) => {
  const { said } = runOf(t, { btc: [[0]], xlm: [[0, "no room"]] }, 5);
  assert.deepEqual(said, ["0 starts btc", "0 opens btc", "0 starts xlm", "0 warning", "0 starts xlm", "0 warning", "0 notes btc", "0 ready", "3 starts xlm", "3 warning"]);
});

test("without Bitcoin's board none opens, and the program ends and says why", (t) => {
  const { status, stderr, said } = runOf(t, { btc: [[45, "The faucet gives no TESTUSD"]], xlm: [[0]] }, 90);
  assert.equal(status, 1);
  assert.match(stderr, /^Bitcoin's pool has 3 of 5 test dollars: The faucet gives no TESTUSD$/m);
  assert.deepEqual(said, ["0 starts btc", "45 filling the pool btc"]);
});
