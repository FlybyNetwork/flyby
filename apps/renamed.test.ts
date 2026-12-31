import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { renamed } from "./renamed.ts";

const payday = (text: string) => renamed(text, "stream", "payday");

test("a new app imports its own bindings, in whatever order the template lists them", () => {
  const lists = [
    "{ stream, Streams }", "{ Streams, stream }", "{ stream }", "{ type stream, Streams }", "{ Streams, type stream }",
    "{ stream as types, Streams }", "{ Streams, stream as types }", "{\n  stream,\n  Streams,\n}",
  ];
  for (const list of lists) {
    for (const start of ["import", "import type"]) {
      assert.equal(payday(`${start} ${list} from "./stream.ts";`), `${start} ${list.replace("stream", "payday")} from "./payday.ts";`);
    }
  }
  assert.equal(payday('const { Streams, stream } = await import("./stream.ts");'), 'const { Streams, payday } = await import("./payday.ts");');
  assert.equal(payday("const { CollectEvent } = stream.v0_1;"), "const { CollectEvent } = payday.v0_1;");
  assert.equal(payday("use flyby_stream::{Error, record};\nuse ::stream::Config;"), "use flyby_payday::{Error, record};\nuse ::payday::Config;");
  // Words of its own code.
  for (const other of ['import { stream } from "node:stream";', "const { stream: read, fund } = Streams.v0_1;", "topics: { stream: id }"]) assert.equal(payday(other), other);
});

test("no template keeps a name that its copy's bindings do not have", () => {
  for (const from of ["dice", "auction", "predict", "budget", "stream", "board"]) {
    const src = new URL(`./${from}/src/`, import.meta.url);
    const files = readdirSync(src).filter((file) => file.endsWith(".ts") && file !== `${from}.ts`);
    const lists = files.flatMap((file) => [...renamed(readFileSync(new URL(file, src), "utf8"), from, "payday").matchAll(/(?:import (?:type )?|const )\{([^}]*)\} (?:from |= await import\()"\.\/payday\.ts"/g)]);
    assert(lists.length, from);
    for (const [line, names] of lists) assert.doesNotMatch(names!, new RegExp(`\\b${from}\\b`), line);
  }
});

test("a copy's page never goes by the template's name", () => {
  for (const from of ["budget", "stream"]) {
    const page = renamed(readFileSync(new URL(`./${from}/src/main.ts`, import.meta.url), "utf8"), from, "payday");
    assert.match(page, /joinOrLeave\(\{\s*name: "payday",/);
    // The other one is what its link to a stream has.
    assert.deepEqual(page.match(new RegExp(`.*"${from}".*`, "g")) ?? [], from === "stream" ? ['const link = new URLSearchParams(location.search).get("stream");'] : []);
  }
});

test("nothing is renamed without two names and the new app's folder", () => {
  const apps = mkdtempSync(join(tmpdir(), "renamed-"));
  cpSync(new URL("./renamed.ts", import.meta.url), join(apps, "renamed.ts"));
  for (const name of ["dice", "payday"]) {
    mkdirSync(join(apps, name));
    writeFileSync(join(apps, name, "deploy.ts"), 'import { launch } from "../launch.ts"; import { dice } from "./dice.ts";');
  }
  const run = (...names: string[]) => spawnSync(process.execPath, [join(apps, "renamed.ts"), ...names], { encoding: "utf8" });
  const text = (name: string) => readFileSync(join(apps, name, "deploy.ts"), "utf8");
  const before = text("dice");
  for (const names of [["dice"], [], ["dice", "."], ["dice", "../apps"], ["dice", "dice"], ["dice", "nowhere"]]) {
    const { status, stderr } = run(...names);
    assert.equal(status, 1, String(names));
    assert.match(stderr, /^Usage: /);
  }
  assert.deepEqual([text("dice"), text("payday")], [before, before]);
  assert.equal(run("dice", "payday").status, 0);
  assert.deepEqual([text("dice"), text("payday")], [before, before.replaceAll("dice", "payday")]);
  rmSync(apps, { recursive: true });
});
