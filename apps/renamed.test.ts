import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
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
  for (const from of ["dice", "auction", "predict", "budget", "stream"]) {
    const src = new URL(`./${from}/src/`, import.meta.url);
    const files = readdirSync(src).filter((file) => file.endsWith(".ts") && file !== `${from}.ts`);
    const lists = files.flatMap((file) => [...renamed(readFileSync(new URL(file, src), "utf8"), from, "payday").matchAll(/(?:import (?:type )?|const )\{([^}]*)\} (?:from |= await import\()"\.\/payday\.ts"/g)]);
    assert(lists.length, from);
    for (const [line, names] of lists) assert.doesNotMatch(names!, new RegExp(`\\b${from}\\b`), line);
  }
});
