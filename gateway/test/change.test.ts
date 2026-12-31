// A member that joins a council while its session runs, and one that leaves, without an address or an open port for any of them.
// Needs a local Stellar network; see NETWORKS.local in the SDK.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair, rpc } from "@stellar/stellar-sdk";
import { Ed25519Signer, toBase58 } from "@thruputchain/client";
import { FlybyToken } from "@flyby/sdk/bindings/flyby_token.ts";
import { Client as Hub } from "@flyby/sdk/bindings/stellar/hub/index.js";
import { clientOptions, friendbot, fund, gas, isAtWork, NETWORKS, openRpc, openWallet, run, toEngine, TOKEN, uploadCode } from "@flyby/sdk";
import { approve, finish, gather, joiningIn, propose } from "../src/change.ts";
import { askCouncil, said, refusedLately } from "../src/council.ts";
import { MOST_BLOCKS } from "../src/journal.ts";
import { type Call, openLine } from "../src/line.ts";
import { startMember, unsignedIn } from "../src/member.ts";
import { asOwner } from "../src/operator.ts";
import { startSession } from "../src/session.ts";
import { toText } from "../src/text.ts";

const net = NETWORKS.local;
const log: any[] = [];

/** Our built hub, except that its days have 5 ledgers and not 17,280. */
function quickHub() {
  const real = readFileSync(new URL("../../contracts/stellar/flyby_hub.wasm", import.meta.url));
  // i32.const, and the number in as many bytes.
  const [day, five] = [Buffer.from([0x41, 0x80, 0x87, 0x01]), Buffer.from([0x41, 0x85, 0x80, 0x00])];
  const quick = Buffer.from(real);
  for (let at = -1; (at = real.indexOf(day, at + 1)) >= 0; ) five.copy(quick, at);
  assert(!quick.equals(real), "the wait is in the built hub");
  return { real, quick };
}

const members: Awaited<ReturnType<typeof startMember>>[] = [];
async function until(what: string, read: () => unknown, seconds = 400) {
  for (const end = Date.now() + seconds * 1000; !(await read()); await sleep(200)) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}; ${toText(members.map((m) => m.report())).slice(0, 2500)} ${toText(log.slice(-8)).slice(0, 2500)}`);
  }
}

/** A Stellar server that has forgotten all events up to now, as one does after seven days. */
async function forgetful(t: TestContext) {
  const { sequence: oldest } = await openRpc(net).getLatestLedger();
  const server = createServer(async (request, response) => {
    const asked = JSON.parse(await new Response(request as never).text());
    const { startLedger, pagination } = asked.params ?? {};
    const from = pagination?.cursor ? Number(BigInt(pagination.cursor.split("-")[0]) >> 32n) : startLedger;
    const isGone = asked.method === "getEvents" && from < oldest;
    const answer = isGone
      ? { jsonrpc: "2.0", id: asked.id, error: { code: -32600, message: `startLedger must be within the ledger range: ${oldest} - ${oldest + 9}` } }
      : await (await fetch(net.rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(asked) })).json();
    if (asked.method === "getHealth") answer.result.oldestLedger = oldest;
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(answer));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => (server.close(), server.closeAllConnections()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}

test("a member joins a running session and another leaves, and payments go on", async (t: TestContext) => {
  const root = mkdtempSync(join(tmpdir(), "flyby-"));
  const { real, quick } = quickHub();
  // A member joins only a hub that runs our code to the byte.
  mock.method(rpc.Server.prototype, "getContractWasmByContractId", async () => real);
  const dir = join(root, "session");
  let session: Awaited<ReturnType<typeof startSession>> | undefined;
  let line = openLine(join(dir, "members.json"));
  let joining: string[] = [];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, "http://session"), now = session;
    if (!now) return void response.writeHead(503).end();
    if (request.method === "POST") {
      const left = new AbortController();
      response.once("close", () => left.abort());
      const keys = [...(now.council?.members ?? []).map(({ key }) => key), ...joining];
      const answer = await line.take(await said(new Response(request as never), 1_000_000) as Call, keys, left.signal).catch(() => undefined);
      return void response.writeHead(answer ? 200 : 403).end(JSON.stringify(answer ?? {}));
    }
    // The test can stop the session while this waits for its answer.
    const answer = url.pathname === "/status"
      ? await now.client.getChainTip().then(({ blockHeight }) => ({
          network: net, hub: now.hub.options.contractId, operator: now.operator, account: now.account, networkHash: now.networkHash,
          port: toBase58(now.port), tasks: toBase58(now.tasks), random: toBase58(now.random), keys: toBase58(now.keys),
          tokens: now.tokens.map((token) => ({ ...token, engine: toBase58(token.engine) })), block: Number(blockHeight), blockMs: 100,
        }), () => undefined)
      : await now.journal.blocks(Number(url.searchParams.get("from")), MOST_BLOCKS, Number(url.searchParams.get("call"))).catch(() => undefined);
    if (url.pathname !== "/status") response.setHeader("newest-block", now.journal.newest);
    response.writeHead(answer ? 200 : 503).end(JSON.stringify(answer));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const watch = (name: string, port: number, rpcUrl = net.rpcUrl) => startMember({
    session: url, dir: join(root, name), host: "127.0.0.1", port, stellar: { ...net, rpcUrl }, who: { name },
    report: (event) => log.push({ name, ...event }), onExit: (why) => log.push({ name, why }),
  });
  t.after(async () => {
    await Promise.all(members.map((m) => m.stop()));
    await session?.stop();
    server.close();
    server.closeAllConnections();
    mock.restoreAll();
    rmSync(root, { recursive: true, force: true });
  });
  const [user, sender] = [Keypair.random(), Keypair.random()];
  await Promise.all([user, sender].map((key) => friendbot(net, key.publicKey())));
  const wasmHash = await uploadCode(net, sender, quick);
  const id = (await (await Hub.deploy({ ...clientOptions(net, sender), wasmHash })).signAndSend()).result.options.contractId;
  members.push(...await Promise.all([watch("first", 9680), watch("second", 9682)]));
  const open = async (council?: { urls: string[]; threshold: number }) => session = await startSession({
    dir, stellar: net, hub: id, port: 9684, blockMs: 100, council, line,
    report: (event) => log.push(event), onError: (e) => log.push({ e: String(e) }),
  });
  await open({ urls: members.map(({ key }) => key), threshold: 3 });
  const { operator, tokens: [xlm] } = session!;
  const seed = randomBytes(32);
  const wallet = openWallet(session!.client, Ed25519Signer.fromSeed(seed));
  const player = Buffer.from(wallet.account.address);
  await fund(session!.wallet, wallet.account.address, 10n * TOKEN);
  (await (await session!.hub.deposit({ from: user.publicKey(), operator, token: xlm!.stellar, player, amount: 50n * TOKEN }, clientOptions(net, user))).signAndSend()).result.unwrap();
  await until("the credit", () => log.some((e) => e.kind === "credited" && e.player === toBase58(wallet.account.address)));
  const paid = async () => (await session!.hub.paid({ operator, token: xlm!.stellar, player, to: user.publicKey() })).result;
  const exit = (amount: bigint) => run(openWallet(session!.client, Ed25519Signer.fromSeed(seed)), FlybyToken.v0_1.exit.invocation(xlm!.engine, gas(), { to: toEngine(user.publicKey()), amount }));
  await exit(5n * TOKEN);
  await until("a payment that both signed on their lines", async () => (await paid()) === 5n * TOKEN);
  assert.equal(members[0]!.report().signed?.what, "cash-out");

  members.push(...await Promise.all([watch("third", 9686), watch("fourth", 9688), watch("fifth", 9690)]));
  const keys = members.map(({ key }) => key);
  const areThere = async (keys: string[]) => {
    const block = Number((await session!.client.getChainTip()).blockHeight);
    return keys.every((key) => line.report(key) && isAtWork({ ...line.report(key)!, signs: true }, block, { hub: id, operator: session!.operator }));
  };
  await until("those who are not members to hear so", () => ["third", "fourth"].every((name) => log.some((e) => e.name === name && e.how === "unknown")));
  await assert.rejects(finish(dir, net), /Another gateway is using/);
  line.keep();
  await assert.rejects(propose(dir, net, { add: [`${keys[0]}@https://moved.example`], drop: [] }), /like that already.*change its url in session\.json/);
  await assert.rejects(propose(dir, net, { add: [keys[2]!, keys[2]!], drop: [] }), /Two of them have the same key/);
  const { line: asked, more, accept } = await propose(dir, net, { add: [`${keys[2]}@https://typo.example`, ...keys.slice(3)], drop: [keys[1]!] });
  assert.equal(more, 2);
  assert.deepEqual(accept, [keys[0], keys[2], keys[3], keys[4]].toSorted((a, b) => accept.indexOf(a!) - accept.indexOf(b!)));
  // Asked again it gives the same line, so nobody has to sign twice, and takes another address of a member.
  const asksAt = () => JSON.parse(readFileSync(join(dir, "change.json"), "utf8")).council.members.map(({ url }: { url?: string }) => url);
  assert.deepEqual(asksAt(), [undefined, "https://typo.example/", undefined, undefined]);
  assert.equal((await propose(dir, net, { add: keys.slice(2), drop: [keys[1]!] })).line, asked);
  assert.deepEqual(asksAt(), Array(4).fill(undefined));
  joining = await joiningIn(dir, keys.slice(0, 2));
  assert.deepEqual(new Set(joining), new Set(keys.slice(2)));
  const print = mock.method(console, "log", () => {});
  const quiet = mock.method(console, "error", () => {});
  await until("its session", () => existsSync(join(root, "first", "session.json")));
  // Signed now, it would keep until that number comes.
  const ahead = { ...JSON.parse(Buffer.from(asked, "base64url").toString()), number: "2" };
  await assert.rejects(approve(join(root, "first"), Buffer.from(JSON.stringify(ahead)).toString("base64url"), true), /not for the hub's next change/);
  const lines: string[] = [];
  for (const name of ["first", "second", "third", "fourth", "fifth"]) {
    await until("its session", () => existsSync(join(root, name, "session.json")));
    assert.equal(await approve(join(root, name), asked, true), 0);
    lines.push(String(print.mock.calls.at(-1)!.arguments[0]));
  }
  const shown = String(quiet.mock.calls[0]!.arguments[0]);
  assert.match(shown, new RegExp(`leaves  second \\(${keys[1]}\\)`));
  assert.match(shown, /Then 4 of 5 have to sign, the operator among them\. Now it's 3 of 3/);
  print.mock.restore();
  quiet.mock.restore();
  assert.equal((await gather(dir, net, lines.slice(0, 1))).from, undefined);
  await assert.rejects(gather(dir, net, [Buffer.from(JSON.stringify({ key: keys[1], change: Buffer.alloc(64).toString("base64") })).toString("base64url")]), /something else than what is proposed/);
  // A line without a signature takes back nothing.
  await assert.rejects(gather(dir, net, [Buffer.from(JSON.stringify({ key: keys[0] })).toString("base64url")]), /has no signature in it/);
  const { from, accept: missing } = await gather(dir, net, lines.slice(1, 4));
  assert(from);
  assert.deepEqual(missing, [keys[4]]);
  assert.equal((await propose(dir, net, { add: keys.slice(2), drop: [keys[1]!] })).line, asked);
  await assert.rejects(propose(dir, net, { add: keys.slice(2, 4), drop: [keys[1]!] }), /has announced another change already/);
  await exit(5n * TOKEN);
  await until("a payment by the present members", async () => (await paid()) === 10n * TOKEN);
  await until("the new ones to catch up", () => areThere(keys.slice(2)));
  await until("the ledger", async () => (await openRpc(net).getLatestLedger()).sequence > from);
  await session!.stop();
  session = undefined;
  line.keep();
  await assert.rejects(finish(dir, net), new RegExp(`have not agreed yet: ${keys[4]}`));
  await gather(dir, net, lines.slice(4));
  // One that was not heard for a while before the gateway stopped may be gone.
  const heard = readFileSync(join(dir, "members.json"), "utf8");
  const older = JSON.parse(heard);
  older[keys[3]!].at -= 1_800_000;
  writeFileSync(join(dir, "members.json"), JSON.stringify(older));
  await assert.rejects(finish(dir, net), new RegExp(`${keys[3]} is not ready: .*last heard 1\\d{3} seconds before`));
  writeFileSync(join(dir, "members.json"), heard);
  await finish(dir, net);
  await assert.rejects(finish(dir, net), /Nothing is proposed/);
  line = openLine(join(dir, "members.json"));
  joining = [];

  // One of the four is off from here on, and the other three are enough.
  await Promise.all([members[1]!, members[4]!].map((m) => m.stop()));
  members.splice(4, 1);
  members.splice(1, 1);
  await open();
  assert.deepEqual([session!.council!.threshold, session!.council!.members.length], [4, 4]);
  await until("the new ones to see their keys on the hub", () => members.every((m) => m.report().signs));
  await exit(5n * TOKEN);
  await until("a payment that the new members signed too", async () => (await paid()) === 15n * TOKEN);
  assert(members.every((m) => m.report().signed));
  // Whoever has the operator's key asks them to pay out what nobody cashed out.
  const signer = Keypair.fromRawEd25519Seed(Buffer.from(JSON.parse(readFileSync(join(dir, "keys.json"), "utf8")).signer, "hex"));
  const theft = { out: { token: xlm!.stellar, player: wallet.account.address, to: sender.publicKey(), total: 35n * TOKEN, amount: 35n * TOKEN } };
  assert(members.every(({ key }) => !refusedLately(line.last(key))));
  await assert.rejects(askCouncil(session!.council!, signer, theft, Buffer.alloc(1), undefined, line), /Only 1 of 4 signatures/);
  for (const name of ["first", "third", "fourth"]) {
    await until("the refusal", () => unsignedIn(join(root, name)).some(({ is }) => is === "refused"));
    assert.deepEqual(unsignedIn(join(root, name)).map(({ body }) => body), [toText(theft)]);
  }
  await until("the session to hear of it", () => members.every(({ key }) => refusedLately(line.last(key))));
  assert(!refusedLately(line.last(members[0]!.key), Date.now() + 301_000));

  // The one that is off has lost its folder for good, and another takes its place. By then the session is older than Stellar's events.
  rmSync(join(root, "fifth"), { recursive: true });
  members.push(await watch("sixth", 9692, await forgetful(t)));
  const { key: sixth } = members.at(-1)!;
  const { line: again } = await propose(dir, net, { add: [sixth], drop: [keys[4]!] });
  joining = [sixth];
  await until("its session", () => existsSync(join(root, "sixth", "session.json")));
  const told = mock.method(console, "log", () => {});
  mock.method(console, "error", () => {});
  for (const name of ["first", "third", "fourth", "sixth"]) assert.equal(await approve(join(root, name), again, true), 0);
  const agreed = told.mock.calls.map((call) => String(call.arguments[0])).filter((text) => /^[\w-]{40,}$/.test(text));
  told.mock.restore();
  assert.equal(agreed.length, 4);
  // The owner's key is no longer on the server. A copy of the change, in a folder with nothing else, is enough to announce it.
  const [owner, away] = [Keypair.random(), join(root, "away")];
  const { owner: seedOfOwner } = JSON.parse(readFileSync(join(dir, "keys.json"), "utf8"));
  const giving = await asOwner(net, id, Keypair.fromRawEd25519Seed(Buffer.from(seedOfOwner, "hex")));
  await giving.send(giving.hub.offer_owner({ operator, to: owner.publicKey() }));
  const taking = await asOwner(net, id, owner);
  await taking.send(taking.hub.accept_owner({ operator }));
  await assert.rejects(gather(dir, net, agreed), new RegExp(`Only the operator's owner can announce it, ${owner.publicKey()}.*--key`));
  mkdirSync(away);
  cpSync(join(dir, "change.json"), join(away, "change.json"));
  const key = join(root, "owner.json");
  writeFileSync(key, JSON.stringify({ owner: Buffer.from(owner.rawSecretKey()).toString("hex") }));
  // What is proposed here meanwhile gets the same number, as the hub knows of neither.
  const first = readFileSync(join(dir, "change.json"));
  await propose(dir, net, { add: [sixth], drop: [keys[4]!], threshold: 5 });
  const { from: announced } = await gather(away, net, [], key);
  await assert.rejects(gather(dir, net, []), /announced another change/);
  await assert.rejects(propose(dir, net, { add: [sixth], drop: [keys[4]!], threshold: 5 }), /announced another change/);
  writeFileSync(join(dir, "change.json"), first);
  const change = await gather(dir, net, []);
  assert.deepEqual([change.from, change.accept], [announced, []]);
  await exit(5n * TOKEN);
  await until("a payment without the lost one", async () => (await paid()) === 20n * TOKEN);
  await until("the sixth to catch up", () => areThere([sixth]));
  await until("the ledger", async () => (await openRpc(net).getLatestLedger()).sequence > change.from!);
  await session!.stop();
  session = undefined;
  line.keep();
  await finish(dir, net);
  line = openLine(join(dir, "members.json"));
  joining = [];
  await open();
  assert.deepEqual(new Set(session!.council!.members.map(({ key }) => key)), new Set([keys[0], keys[2], keys[3], sixth]));
  await until("the sixth to see its key on the hub", () => members.at(-1)!.report().signs);
  // One of the others is off now, so the sixth has to sign.
  await members.shift()!.stop();
  await exit(5n * TOKEN);
  await until("a payment that the sixth signed", async () => (await paid()) === 25n * TOKEN);
  assert.equal(members.at(-1)!.report().signed?.what, "cash-out");

  // Two off are too many.
  await members.shift()!.stop();
  const before = log.length;
  await exit(TOKEN);
  await until("the wait", () => log.slice(before).some((e) => /Only 3 of 4 signatures/.test(`${e.why} ${e.e}`)));
  assert.equal(await paid(), 25n * TOKEN);

  // What was announced by mistake is taken back. The members that are off still have their keys.
  const agree = async (line: string) => {
    const told = mock.method(console, "log", () => {});
    mock.method(console, "error", () => {});
    for (const name of ["first", "third", "fourth", "sixth"]) assert.equal(await approve(join(root, name), line, true), 0);
    const lines = told.mock.calls.map((call) => String(call.arguments[0]));
    mock.restoreAll();
    return lines;
  };
  await assert.rejects(propose(dir, net, { add: [], drop: [], instead: true }), /like that already/);
  await assert.rejects(propose(dir, net, { add: [], drop: [sixth], threshold: NaN }), /from \d to \d have to sign/);
  const wrong = await propose(dir, net, { add: [], drop: [sixth] });
  assert((await gather(dir, net, await agree(wrong.line), key)).from);
  await assert.rejects(propose(dir, net, { add: [], drop: [] }), /With --instead alone .* cancelled/);
  const cancel = await propose(dir, net, { add: [], drop: [], instead: true });
  assert.match(cancel.text, /stays as it is/);
  assert.deepEqual(await gather(dir, net, await agree(cancel.line), key), { from: undefined, latest: 0, more: 0, can: [], accept: [], isCancelled: true });
  const [now, last] = await Promise.all([session!.hub.operator({ operator }), session!.hub.signer_change({ operator })]);
  assert.deepEqual(last.result!.signers, now.result.unwrap().signers);
  await assert.rejects(finish(dir, net), /Another gateway is using/);
});
