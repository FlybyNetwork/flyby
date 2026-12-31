import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, globSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, matchesGlob } from "node:path";
import { test } from "node:test";
import { build, isFileServingAllowed, resolveConfig, type Rolldown } from "vite";
import { IGNORED, isKey } from "../sdk/src/project.ts";
import { BLANK, license } from "./preview.ts";

const root = join(import.meta.dirname, "..");
const pages = ["site", ...readdirSync(join(root, "apps")).map((name) => `apps/${name}`)].filter((at) => existsSync(join(root, at, "index.html")));

test("no page's server hands out keys, and each is built with the licences of what is in it", async () => {
  assert(pages.length > 8);
  for (const at of pages) {
    const config = await resolveConfig({ root: join(root, at), configFile: join(root, at, "vite.config.ts"), logLevel: "silent" }, "serve");
    const served = (file: string) => isFileServingAllowed(config, `/@fs${join(root, file)}`);
    for (const file of ["gateway/data/testnet/keys.json", "gateway/data/local/chain/groundhog-faucet.key", `${at}/data/local/app.json`, ".env", "live/server.pem", ".git/config"]) {
      assert(!served(file), `${at} serves ${file}`);
    }
    assert(served("sdk/src/index.ts") && served(`${at}/index.html`), at);
    assert.deepEqual(config.build.license, license, at);
  }
});

/** The one package under the AGPL that our pages carry, for people with an xBull wallet. We use it unchanged, and the list says so, with its source
 * and its licence. Another version needs another link there. */
const XBULL = "@creit.tech/xbull-wallet-connect", OURS_TO_NAME = [`${XBULL} - 0.4.0 (AGPL-3.0-or-later)`];
/** What Node has and a browser doesn't. */
const NODES = ["Buffer", "process", "global", "setImmediate", "require", "__dirname", "__filename"];
test("no page of ours, nor what the SDK gives a page, uses what only Node has, or brings along GPL code or code without a licence but for the one we name", async () => {
  const found: string[] = [], unclear: string[] = [];
  const sdk = { configFile: false as const, input: { input: join(root, "sdk/src/index.ts"), preserveEntrySignatures: "strict" as const } };
  for (const at of [...pages, "sdk"]) {
    const { configFile, input } = at === "sdk" ? sdk : { configFile: join(root, at, "vite.config.ts"), input: undefined };
    const { output } = (await build({
      root: join(root, at), configFile, logLevel: "silent", build: { write: false, minify: false, rolldownOptions: input },
      // Only where a file has nothing of its own by that name.
      define: Object.fromEntries(NODES.flatMap((name) => [name, `globalThis.${name}`].map((it) => [it, `NODES_${name}`]))),
    })) as Rolldown.RolldownOutput;
    const list = output.find((file) => file.fileName === license.fileName) as Rolldown.OutputAsset | undefined;
    if (at !== "sdk") assert(list, `${at} has no ${license.fileName}`);
    const listed = String(list?.source ?? "");
    for (const [, named] of listed.matchAll(/^## (\S+ - \d.*)$/gm)) if (!OURS_TO_NAME.includes(named!) && !/\((?!.*GPL).+\)$/.test(named!)) unclear.push(`${at}: ${named}`);
    if (listed.includes(XBULL)) assert.match(listed, /^## @creit\.tech\/xbull-wallet-connect - 0\.4\.0 \(AGPL-3\.0-or-later\)\n\nCopyright \(C\) 2021 Creit Tech[^]*connect\/tree\/0\.4\.0\n[^]*?GNU AFFERO GENERAL PUBLIC LICENSE\n +Version 3/m, at);
    assert.deepEqual([...listed.matchAll(BLANK)].map(([, name]) => name), [], `${at} doesn't have the licence's text of these`);
    // A worker comes as one piece.
    for (const file of output) for (const [id, code] of file.type === "chunk" ? Object.entries(file.modules).map(([id, { code }]) => [id, code] as const) : file.fileName.endsWith(".js") ? [[file.fileName, String(file.source)] as const] : []) {
      // Packages look whether it's there first.
      if (id.includes("/node_modules/")) continue;
      for (const [name] of code?.matchAll(/NODES_\w+|__vite[-_]browser[-_]external\S*/g) ?? []) found.push(`${at}: ${id.replace(root, "")} ${name}`);
    }
  }
  assert.deepEqual(found, []);
  assert.deepEqual(unclear, []);
});

/** What our programs write that holds no key. A new name is either here or kept in. */
const OPEN = `copied package tsconfig .package-lock package-lock index schema release match settings session accounts numbers numbers-commits names banned-names stopped-feeds ways-out usual-prices newest members differs change
  alive -kept app house shop game market oracle counter ADDRESS`.split(/\s+/).map((name) => `${name}.json`);

const noGit = spawnSync("git", ["--version"], { stdio: "ignore" }).status !== 0 && "git is not here";
test("a file with keys stays out of git, the image and the dev server, wherever its folder is moved outside public/", { skip: noGit }, async (t) => {
  const names = new Set<string>();
  for (const file of globSync(["*.ts", "{apps,evidence,gateway,sdk,site}/**/*.ts"], { cwd: root, exclude: (path) => ["node_modules", "dist", "page", "public", "test"].includes(basename(path)) })) {
    let text = readFileSync(join(root, file), "utf8");
    if (file.endsWith(".test.ts") || !/\b(save|load|writeFile(Sync)?|values\.dir)\b/.test(text)) continue;
    // One within another too.
    for (let was = ""; was !== text; ) text = (was = text).replace(/\$\{[^{}]*\}/g, "ADDRESS");
    for (const [, name] of text.matchAll(/["`/]([^"`/\s]+\.(?:json|key))["`]/g)) names.add(name!);
  }
  const held = [...names].filter((name) => !OPEN.includes(name));
  for (const name of ["house", "opener", "host", "maker", "shop", "app", "agent", "oracle", "market"]) assert(held.some((one) => one.startsWith(`${name}-ADDRESS`)), `${name}'s file is not found`);
  assert(held.includes("keys.json") && held.includes("key.json"));
  // The shortest that an address can be. The last ones no program of ours writes any more, or yet.
  const files = [...held.map((name) => name.replaceAll("ADDRESS", "1".repeat(32))), "keeper.json", "host.json", "site.json", "owner.json", "groundhog-faucet.key", "server.pem", "server.crt"].flatMap((name) => (name.endsWith(".json") ? ["", ".new", ".ended"] : [""]).map((more) => `apps/budget/old/${name}${more}`));
  const project = mkdtempSync(join(tmpdir(), "ignored-"));
  t.after(() => rmSync(project, { recursive: true }));
  spawnSync("git", ["init", "-q"], { cwd: project });
  writeFileSync(join(project, ".gitignore"), IGNORED.join("\n"));
  const own = ["keyboard.json", "key-bindings.json", "keys.en.json", "keys/index.json", "level-one-of-the-underground-garden-with-water.json"].map((name) => `apps/budget/old/${name}`);
  const ignored = (cwd: string, some: string[]) => spawnSync("git", ["check-ignore", "--no-index", "--stdin"], { cwd, input: some.join("\n"), encoding: "utf8" }).stdout.split("\n").filter(Boolean);
  assert.deepEqual(ignored(root, [...files, ...own]), files);
  // A new project's keys are in data, and all else is its own.
  const kept = files.map((file) => file.replace("/old/", "/data/dev/"));
  assert.deepEqual(ignored(project, [...files, ...own, ...kept]), kept);
  // Nor does it keep what its setup and its program write beside the page.
  const beside = ["app.json", "app-kept.json", "alive.json", "app.json.new", "app-kept.json.new", "alive.json.new"].map((name) => `apps/garden/public/${name}`);
  assert.deepEqual(ignored(project, beside), beside);
  assert.deepEqual([...files, ...own].filter((file) => isKey(basename(file))), files);
  const lines = readFileSync(join(root, ".dockerignore"), "utf8").trim().split("\n").filter((line) => !/^[#!]/.test(line));
  const tracked = spawnSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).stdout.trim().split("\n");
  assert(tracked.length > 500);
  assert.deepEqual(ignored(root, tracked), [], "git leaves out a file that it has");
  assert.deepEqual(tracked.filter((file) => lines.some((line) => /json|key/.test(line) && matchesGlob(file, line))), [], "the image lacks a file");
  assert.deepEqual([...files, ...own].filter((file) => lines.some((line) => matchesGlob(file, line))), files);
  const config = await resolveConfig({ root: join(root, "apps/budget"), configFile: join(root, "apps/budget/vite.config.ts"), logLevel: "silent" }, "serve");
  assert.deepEqual([...files, ...own].filter((file) => !isFileServingAllowed(config, `/@fs${join(root, file)}`)), files);
});

test("the image takes along no log and nothing that a program wrote for this machine's session, and lacks no file that a page needs", { skip: noGit }, () => {
  const lines = readFileSync(join(root, ".dockerignore"), "utf8").trim().split("\n").filter((line) => !line.startsWith("#"));
  // Docker leaves out all that is in a folder too, and the last line that fits a file decides, where ! takes it back in.
  const leftOut = (file: string) => {
    const last = lines.findLast((line) => [line, `${line}/**`].some((one) => matchesGlob(file, one.replace("!", ""))));
    return !!last && !last.startsWith("!");
  };
  const git = readFileSync(join(root, ".gitignore"), "utf8").split("\n");
  const written = git.filter((line) => /^(apps|site)\/.*public\//.test(line)).map((line) => line.replace("apps/*", "apps/auction").replace("/*-", "/oracle-").replace(/\/$/, "/item.json"));
  assert(written.length > 9);
  // Copies of a session's folder, by `npm run backup -- save monday` here or in the gateway's, and what a session writes in one that is put elsewhere.
  const session = ["session", "keys", "accounts", "banned-names", "change", "copied", "differs", "members", "names", "newest", "numbers", "numbers-commits", "settings", "stopped-feeds", "usual-prices", "ways-out"].map((name) => `${name}.json`);
  session.push("refused.jsonl", "payments-8402.db-wal", "blocks/1.zst", "accounts/own.json", "cache/1", "chain/1", "chain.next/1", "index-before/1", "index-next/1", "index-next.made/1", "state/0-123.snap", "orphan-committed-1.outbox");
  const copied = [...["", "gateway/", "site/", "apps/auction/"].flatMap((at) => session.map((name) => `${at}monday/${name}`)), "gateway/anything", "gateway/monday/anything"];
  assert.deepEqual([...written, ...copied, "npm-debug.log", "gateway/run.log", "apps/auction/public/app.json.new"].filter((file) => !leftOut(file)), []);
  const tracked = spawnSync("git", ["ls-files"], { cwd: root, encoding: "utf8" }).stdout.trim().split("\n");
  assert.deepEqual(tracked.filter(leftOut), []);
  // The build takes these where they are, and else makes plain shapes without a word on the page.
  assert(!leftOut("apps/holdfast/game/page/packs/index.json"));
  // The operator's guide has the engine there, and without it a server doesn't start.
  assert.deepEqual([".engine/thruput", ".engine/hog-devnode"].filter(leftOut), []);
});

test("what lets people use a wallet or a passkey brings no GPL code along but for the one we name", async () => {
  const { output } = (await build({
    configFile: false,
    logLevel: "silent",
    build: { write: false, license: { fileName: "all.json" }, rolldownOptions: { input: ["wallet.ts", "passkey.ts"].map((file) => join(import.meta.dirname, file)), preserveEntrySignatures: "strict" } },
  })) as Rolldown.RolldownOutput;
  const list = output.find((file) => file.fileName === "all.json") as Rolldown.OutputAsset;
  const licenses: { name: string; identifier?: string }[] = JSON.parse(String(list.source));
  assert(licenses.some(({ name }) => name === "@creit.tech/stellar-wallets-kit") && licenses.some(({ name }) => name === "smart-account-kit"));
  assert.deepEqual(licenses.filter(({ name, identifier }) => name !== XBULL && (!identifier || identifier.includes("GPL"))), []);
});
