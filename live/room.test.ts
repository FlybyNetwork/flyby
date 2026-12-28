import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("the alarm goes by the pace of the last day, and by what is left", async (t) => {
  let room: object = {};
  const server = createServer((_, res) => void res.end(JSON.stringify({ block: 7, resting: true, ...room }))).listen(0, "127.0.0.1");
  await new Promise((ok) => server.once("listening", ok));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`, file = join(mkdtempSync(join(tmpdir(), "room-")), "seen");
  const now = Math.floor(Date.now() / 1000);
  /** What it says with so much free, after it saw these: hours ago, and GB. */
  const says = (freeGb: number, seen: [number, number][], memory?: number, at = url) => {
    room = { freeGb, memory };
    writeFileSync(file, seen.map(([hours, gb]) => `${now - hours * 3600} ${gb}\n`).join(""));
    return new Promise<string>((ok, no) => execFile("sh", [join(import.meta.dirname, "room.sh"), at, file], (e, out) => (e ? no(e) : ok(out.trim()))));
  };
  assert.equal(await says(160, []), "ok: 160 GB free, no growth to tell yet, 0% of the memory in use");
  assert.equal(await says(158, [[20, 160]], 0.02), "ok: 158 GB free, 61.7 days until it slows down, 2% of the memory in use");
  assert.match(await says(130, [[12, 140]]), /^soon: 130 GB free, 6\.0 days/);
  assert.match(await says(110, [[12, 140]]), /^now: 110 GB free, 1\.7 days/);
  // Two days ago is not the last day.
  assert.match(await says(130, [[48, 400], [12, 131]]), /^ok: 130 GB free, 60\.0 days/);
  assert.equal(readFileSync(file, "utf8").split("\n").length, 3);
  // The disk grew seven hours ago, and then two.
  assert.match(await says(199, [[12, 40], [7, 200]]), /^ok: 199 GB free, 55\.1 days/);
  assert.match(await says(199, [[12, 40], [2, 200]]), /^ok: 199 GB free, no growth to tell yet/);
  assert.match(await says(29, [[12, 29]]), /^now: 29 GB free/);
  assert.match(await says(100, [], 0.31), /^soon: 100 GB free/);
  assert.equal(await says(100, [], 0, "http://127.0.0.1:1"), "now: http://127.0.0.1:1 doesn't answer");
});
