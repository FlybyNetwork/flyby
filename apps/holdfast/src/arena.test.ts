import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openArena } from "../host/arena.ts";
import { load, sameCode, save } from "../../saved.ts";

test("a file with keys that was cut short is named, and stays as it is", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "arena-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, "host.json");
  for (const cut of ["", '{"key": "SECRET']) {
    writeFileSync(file, cut);
    assert.throws(() => load(file, () => ({})), (e: Error) => e.message.startsWith(`${file} is not complete. It holds keys`) && !e.message.includes("SECRET"));
    assert.equal(readFileSync(file, "utf8"), cut);
  }
});

test("a new contract gets a new arena, and the old one's keys are kept", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "arena-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const room = join(dir, "host.json");
  let made = 0;
  const kinds: unknown[] = [];
  const open = (code: string) => openArena(room, async (report) => {
    const saved = load<{ app?: string; hash?: string }>(room, () => ({}));
    sameCode(saved, [Buffer.from(code)], report);
    saved.app ??= `arena${++made}`;
    save(room, saved);
    return saved.app;
  }, (event) => kinds.push(event.kind));
  assert.equal(await open("one"), "arena1");
  assert.equal(await open("one"), "arena1");
  assert.deepEqual(kinds, []);
  assert.equal(await open("two"), "arena2");
  assert.deepEqual(kinds, ["new arena"]);
  assert.equal(JSON.parse(readFileSync(`${room}.arena1`, "utf8")).app, "arena1");
  assert.equal(await open("two"), "arena2");

  await assert.rejects(openArena(room, async () => { throw new Error("no session"); }, () => {}), /no session/);
  assert.ok(existsSync(room));
});
