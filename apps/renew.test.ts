import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Account, Address, Keypair, type Operation, StrKey, type Transaction, xdr } from "@stellar/stellar-sdk";
import { instance } from "./pretend.ts";
import { keepRenewed, renew, renewed, renewer } from "./renew.ts";

const DAY = 17_280, NOW = 1_000_000;
const net = { rpcUrl: "http://127.0.0.1:1", passphrase: "Test", friendbot: "" };
const payer = Keypair.random();
const [app, other, guard] = [1, 2, 3].map((n) => StrKey.encodeContract(Buffer.alloc(32, n))) as [string, string, string];
const wasmOf = (id: string) => Buffer.from(StrKey.decodeContract(id)).toString("hex");
const nameOf = (key: xdr.LedgerKey) => key.type === "contractData" ? Address.fromScAddress(key.contractData.contract).toString() : key.type === "contractCode" ? `code of ${StrKey.encodeContract(Buffer.from(key.contractCode.hash.toBytes()))}` : "";

/** Stellar with contracts that it keeps for so many more days: each its instance and its code. `asks` is the guard that one asks. */
function stellar(days: Record<string, [number, number]>, { fee = "1000", asks = {} as Record<string, string> } = {}) {
  const lives = new Map(Object.entries(days).flatMap(([id, [its, code]]): [string, number][] => [[id, its * DAY], [`code of ${id}`, code * DAY]]));
  /** What was sent: the operation, and what it names. */
  const sent: [string, ...string[]][] = [];
  const landed = new Set<string>();
  const server = {
    getLedgerEntries: async (...keys: xdr.LedgerKey[]) => ({
      latestLedger: NOW,
      entries: keys.map(nameOf).filter((name) => lives.has(name)).map((name) => {
        const its = { key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Guard")]), val: asks[name] ? new Address(asks[name]).toScVal() : xdr.ScVal.scvVoid() };
        return { liveUntilLedgerSeq: NOW + lives.get(name)!, ...(name in days && instance(wasmOf(name), [its])) };
      }),
    }),
    getLatestLedger: async () => ({ sequence: NOW, closeTime: String(Math.floor(Date.now() / 1000)) }),
    getAccount: async () => new Account(payer.publicKey(), "1"),
    prepareTransaction: async (tx: Transaction) => Object.defineProperty(tx, "fee", { value: fee }),
    sendTransaction: async (tx: Transaction) => {
      const operation = tx.operations[0]!, envelope = tx.toEnvelope();
      const { readOnly, readWrite } = envelope.type === "envelopeTypeTx" && envelope.v1.tx.ext.type === "sorobanData" ? envelope.v1.tx.ext.sorobanData.resources.footprint : assert.fail();
      const names = [...readOnly, ...readWrite].map(nameOf);
      sent.push([operation.type, ...names]);
      // A restored one gets the least there is, a week.
      for (const name of names) lives.set(name, Math.max(lives.get(name)!, operation.type === "restoreFootprint" ? 7 * DAY : (operation as Operation.ExtendFootprintTTL).extendTo));
      const hash = Buffer.from(tx.hash()).toString("hex");
      landed.add(hash);
      return { status: "PENDING", hash };
    },
    getTransaction: async (hash: string) => ({ status: landed.has(hash) ? "SUCCESS" : "NOT_FOUND", latestLedgerCloseTime: Math.floor(Date.now() / 1000) }),
  };
  return { sent, lives, work: (contracts = [app]) => renew(net, payer, contracts, server as never) };
}

test("a contract gets 30 days again with 24 left, its code as well", async () => {
  const { sent, lives, work } = stellar({ [app]: [30, 24.1], [other]: [30, 24] });
  await work([app, other]);
  assert.deepEqual(sent, [["extendFootprintTtl", other, `code of ${other}`]]);
  assert.equal(lives.get(`code of ${other}`), 30 * DAY);
});

test("a run every seven days renews each time, also if ledgers take a bit longer than usual", async () => {
  const { sent, lives, work } = stellar({ [app]: [30, 30] });
  for (let week = 1; week <= 4; week++) {
    for (const [name, left] of lives) lives.set(name, left - (7 * 86_400) / 5.5);
    await work();
    assert.equal(sent.length, week);
  }
});

test("one that can't be renewed holds up no other, and is told of", async () => {
  const { sent, work } = stellar({ [other]: [5, 5], [guard]: [5, 5] });
  await assert.rejects(work([app, other, guard, other]), new RegExp(`doesn't have ${app}$`));
  assert.deepEqual(sent.map(([, contract]) => contract), [other, guard]);
});

test("the guard that a contract asks is renewed with it", async () => {
  const { sent, work } = stellar({ [app]: [30, 30], [guard]: [20, 20] }, { asks: { [app]: guard } });
  await work();
  assert.deepEqual(sent, [["extendFootprintTtl", guard, `code of ${guard}`]]);
});

test("one that Stellar has archived is brought back", async () => {
  const { sent, lives, work } = stellar({ [app]: [5, -1] });
  await work();
  assert.deepEqual(sent.map(([what]) => what), ["restoreFootprint", "extendFootprintTtl"]);
  assert.deepEqual([...lives.values()], [30 * DAY, 30 * DAY]);
});

test("it says which one isn't there, and signs nothing that costs too much", async () => {
  const none = stellar({});
  await assert.rejects(none.work(), new RegExp(`doesn't have ${app}`));
  const dear = stellar({ [app]: [5, 5] }, { fee: "200000001" });
  await assert.rejects(dear.work(), /over 20 XLM/);
  assert.equal(dear.sent.length, 0);
});

test("a program looks once an hour, and it's trouble once that failed twice in a row", async (t) => {
  let now = 0, asked = 0, works = false;
  t.mock.method(performance, "now", () => now);
  const told: { job?: unknown }[] = [];
  const look = renewer(async () => {
    asked++;
    if (!works) throw new Error("Stellar is away");
  }, (event) => told.push(event));
  assert.deepEqual([await look(), await look(), asked], [true, true, 1]);
  now += 3_600_000;
  assert.deepEqual([await look(), await look(), asked], [false, false, 2]);
  assert.deepEqual(told.map(({ job }) => job), ["renew", "renew"]);
  works = true;
  now += 3_600_000;
  assert.equal(await look(), true);
  works = false;
  now += 3_600_000;
  assert.equal(await look(), true, "only two in a row count");
});

test("one that never ends is a miss as well", async (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const look = renewer(() => new Promise(() => {}), () => {});
  void look();
  assert.equal(await look(), true);
  now += 3_600_000;
  void look();
  assert.equal(await look(), false);
});

test("a clock that was weeks ahead when the program began, and is then set right, puts off no look", async (t) => {
  let passed = 0, ahead = 60 * 86_400_000, asked = 0;
  t.mock.method(Date, "now", () => ahead + passed);
  t.mock.method(performance, "now", () => passed);
  const look = renewer(async () => void asked++, () => {});
  await look();
  ahead = 0;
  passed += 3_599_000;
  await look();
  assert.equal(asked, 1, "within the hour");
  passed += 1000;
  await look();
  assert.equal(asked, 2, "an hour later");
});

test("the alarm hears of it from a program without a loop of its own, until that stops", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1 });
  t.mock.method(performance, "now", () => Date.now());
  const heard: boolean[] = [];
  const stop = keepRenewed(async () => { throw new Error("Stellar is away"); }, () => {}, { went: (_job, well) => void heard.push(well), over() {}, alive() {} });
  const minutes = async (count: number) => {
    for (let i = 0; i < count; i++) {
      t.mock.timers.tick(60_000);
      await new Promise(setImmediate);
    }
  };
  await minutes(59);
  assert.ok(heard.every((well) => well));
  await minutes(2);
  assert.equal(heard.at(-1), false);
  stop();
  const { length } = heard;
  await minutes(5);
  assert.equal(heard.length, length);
});

test("a setup notes when that last went well, beside each file of the page that is there", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "renew-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const [file, none] = [join(dir, "app.json"), join(dir, "built/app.json")];
  writeFileSync(file, "{}");
  const said = t.mock.method(console, "error", () => {});
  let now = 5;
  t.mock.method(Date, "now", () => now);
  const note = () => JSON.parse(readFileSync(join(dir, "app-kept.json"), "utf8"));
  // Its first failure is noted too, or nobody would hear of an app where it never worked.
  await renewed(async () => { throw new Error("Stellar is away"); }, [file, none], true);
  assert.deepEqual(note(), { at: 5, alone: true });
  now = 6;
  await renewed(async () => { throw new Error("Stellar is away"); }, [file, none], true);
  assert.deepEqual([note(), said.mock.callCount()], [{ at: 5, alone: true }, 2]);
  await renewed(async () => {}, [file, none], false);
  assert.deepEqual(note(), { at: 6, alone: false });
  // A clock that was ahead noted that it went well, and is set right.
  now = 1_000_000;
  await renewed(async () => {}, [file, none], false);
  for (now = 7; now < 9; now++) await renewed(async () => { throw new Error("Stellar is away"); }, [file, none], false);
  assert.deepEqual(note(), { at: 7, alone: false });
});
