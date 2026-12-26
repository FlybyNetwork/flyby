import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { isPacked, openArena } from "../host/arena.ts";
import { load, sameCode, save } from "../../saved.ts";

test("a new contract gets a new arena once the page is packed for it, and the old one's keys are kept", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "arena-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const room = join(dir, "host.json");
  let made = 0;
  const kinds: unknown[] = [];
  const open = (code: string, packed: boolean, refuses = true) => openArena(room, async (report) => {
    const saved = load<{ app?: string; hash?: string }>(room, () => ({}));
    sameCode(saved, [Buffer.from(code)], (event) => report({ ...event, refuses }));
    saved.app ??= `arena${++made}`;
    save(room, saved);
    return saved.app;
  }, (event) => kinds.push(event.kind), packed);
  assert.equal(await open("one", true), "arena1");
  assert.equal(await open("one", true), "arena1");
  assert.deepEqual(kinds, []);
  assert.equal(await open("two", false), "arena1");
  assert.deepEqual(kinds.splice(0), ["old page", "old contract"]);
  assert.equal(await open("two", true), "arena2");
  assert.deepEqual(kinds, ["new arena"]);
  assert.equal(JSON.parse(readFileSync(`${room}.arena1`, "utf8")).app, "arena1");
  assert.equal(await open("two", true), "arena2");
  // Only the contract that keeps the standings is another one.
  assert.equal(await open("three", true, false), "arena2");

  await assert.rejects(openArena(room, async () => { throw new Error("no session"); }, () => {}, true), /no session/);
  assert.ok(existsSync(room));
});

test("a page counts as packed for this contract only if it says so", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "page-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const mark = join(dir, "contract.sha256");
  assert.equal(isPacked(mark, join(dir, "none")), true);
  assert.equal(isPacked(mark, dir), false);
  writeFileSync(mark, "00\n");
  assert.equal(isPacked(mark, dir), false);
  const code = readFileSync(new URL("../../../contracts/engine/holdfast.rv32a", import.meta.url));
  writeFileSync(mark, `${createHash("sha256").update(code).digest("hex")}\n`);
  assert.equal(isPacked(mark, dir), true);
});
