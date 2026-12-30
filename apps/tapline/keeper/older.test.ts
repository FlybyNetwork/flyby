import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { CxsWriter } from "@thruputchain/protocol";
import { decodeEvent, Tapline, tapline } from "../src/tapline.ts";
import { LAYOUT, olderMarket } from "./older.ts";

const address = (n: number) => new Uint8Array(32).fill(n) as ContractAddress;
const app = toBase58(address(1));
/** As the keeper of 0.1.0 wrote one down, as earlier ones did, and as it does now. */
const OLD = { engine: "22".repeat(32), app, hash: "33".repeat(32), owner: "44".repeat(32), mostLost: 2500, funded: true, block: 5 };
const { mostLost: _, ...OLDER } = OLD;
const NEW = { ...OLD, layout: LAYOUT };

function folder(t: TestContext, files: Record<string, object | string>) {
  const dir = mkdtempSync(join(tmpdir(), "older-"));
  t.after(() => rmSync(dir, { recursive: true }));
  for (const [name, what] of Object.entries(files)) writeFileSync(join(dir, name), typeof what === "string" ? what : JSON.stringify(what));
  return dir;
}

test("a market from before 30 December 2026 can't be read, so its bets need the version that made it", () => {
  const { topics } = tapline.v0_1.TapEvent.filter({ addresses: [address(1)], topics: { player: address(4) } });
  const bet = new CxsWriter();
  bet.writeUint64(100n);
  bet.writeUint64(12_000n);
  // The stake and the payout. The height of the row came in place of the second.
  bet.writeInt128(10n);
  bet.writeInt128(30n);
  assert.throws(() => decodeEvent({ topics: [topics!.topic0![0]!, topics!.topic1![0]!], data: bet.finish() }), /Failed to decode TapEvent/);

  const settings = new CxsWriter();
  for (const one of [7, 8, 9]) settings.writeFixedOpaque(address(one), 32);
  // The height of a row, what the pool asks and the seconds that a column closes before it starts, then the least stake.
  for (const one of [200_000_000n, 60n, 1n]) settings.writeUint64(one);
  settings.writeInt128(1_000_000n);
  assert.throws(() => Tapline.v0_1.config.decodeReturn(settings.finish()), /Failed to decode Tapline\.config .*read past end/);
});

test("the number goes up with the form of what the contract logs and gives", () => {
  const code = readFileSync(new URL("../src/tapline.ts", import.meta.url), "utf8");
  const form = code.slice(code.indexOf("export interface Config "), code.indexOf("export interface TapEventFilter "));
  const hash = createHash("sha256").update(form).digest("hex").slice(0, 16);
  assert.deepEqual([LAYOUT, hash], [1, "1614a118e59526c0"], "If a program for the form before can't read this one, raise LAYOUT. Then put the new hash here.");
});

test("such a market is known by its file, whether it runs or is ending, and no other one is", (t) => {
  const found = (files: Record<string, object | string>, port = "P") => /\((.*)\)/.exec(olderMarket(folder(t, files), port) ?? "")?.[1]?.split(", ").map((file) => file.split("/").at(-1)) ?? [];
  assert.deepEqual(found({ "market-P.json": OLD, "market-xlm-P.json": NEW }), ["market-P.json"]);
  assert.deepEqual(found({ "market-P.json": NEW, "keeper-xlm-P.json": OLDER }), ["keeper-xlm-P.json"]);
  const { app: _app, ...unmade } = OLD;
  assert.deepEqual(found({ "market-P.json": NEW, "market-xlm-P.json": unmade, "keeper-P.json.APP.ended": OLD, "market-Q.json": OLD, "income-P.json": OLD }), []);
  assert.deepEqual(found({ "market-P.json": '{"engine":"secret' }), []);
  assert.equal(olderMarket(join(tmpdir(), "there is none"), "P"), undefined);
});

test("the keeper leaves such a market and its page alone, and ends with what to do", (t) => {
  const dir = folder(t, { "market-P.json": OLD });
  const page = fileURLToPath(new URL("../public", import.meta.url));
  const shown = () => { try { return readdirSync(page).map((name) => [name, readFileSync(join(page, name), "utf8")]); } catch { return []; } };
  const [saved, before] = [readFileSync(join(dir, "market-P.json"), "utf8"), shown()];
  const session = `export const lasting = async () => {};
    export const openFlyby = async () => ({ status: { port: "P", feeds: [], tokens: [] } });`;
  const hook = `import { registerHooks } from "node:module";
    registerHooks({ resolve: (what, from, next) => what === "@flyby/sdk" && from.parentURL?.endsWith("/keeper/main.ts")
      ? { url: "data:text/javascript,${encodeURIComponent(session)}", shortCircuit: true } : next(what, from) });`;
  const { status, stderr, stdout } = spawnSync(process.execPath, ["--import", `data:text/javascript,${encodeURIComponent(hook)}`, fileURLToPath(new URL("main.ts", import.meta.url)), "--dir", dir], { encoding: "utf8", timeout: 30_000 });
  assert.equal(status, 1, stderr);
  assert.match(stderr, /Only that version can settle the bets that are open there, so this one changed nothing\. Go back to it/);
  assert.equal(stdout, "");
  assert.deepEqual([readFileSync(join(dir, "market-P.json"), "utf8"), shown()], [saved, before]);
});
