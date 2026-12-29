// New signing keys, by the guide in site/docs/operator, for a session with a council and one without.
// Needs a local Stellar network; see NETWORKS.local in the SDK.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { contract, Keypair, rpc } from "@stellar/stellar-sdk";
import { Ed25519Signer, toBase58 } from "@thruputchain/client";
import { Counter as EngineCounter } from "@flyby/sdk/bindings/flyby_counter.ts";
import { ERC20, FlybyToken } from "@flyby/sdk/bindings/flyby_token.ts";
import { Client as Counter } from "@flyby/sdk/bindings/stellar/counter/index.js";
import { Client as Hub } from "@flyby/sdk/bindings/stellar/hub/index.js";
import { clientOptions, deploy, friendbot, fund, gas, NETWORKS, openHub, openRpc, openWallet, run, toEngine, TOKEN, uploadCode } from "@flyby/sdk";
import { engineCode } from "../src/artifacts.ts";
import { MOST_BLOCKS } from "../src/journal.ts";
import { startMember } from "../src/member.ts";
import { startSession } from "../src/session.ts";
import { signersMessage } from "../src/stellar.ts";
import { toText } from "../src/text.ts";
import { whole } from "../src/whole.ts";

const net = NETWORKS.local;
const log: any[] = [];

/** Our built hub, except that new keys wait 5 ledgers and not 17,280, which would take a day. */
function quickHub() {
  const real = readFileSync(new URL("../../contracts/stellar/flyby_hub.wasm", import.meta.url));
  // i32.const, and the number in as many bytes.
  const [day, five] = [Buffer.from([0x41, 0x80, 0x87, 0x01]), Buffer.from([0x41, 0x85, 0x80, 0x00])];
  const at = real.indexOf(day);
  assert(at > 0 && real.indexOf(day, at + 1) < 0, "the wait is in the built hub once");
  return { real, quick: Buffer.concat([real.subarray(0, at), five, real.subarray(at + day.length)]) };
}

async function until(what: string, read: () => unknown, seconds = 240) {
  for (const end = Date.now() + seconds * 1000; !(await read()); await sleep(200)) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}; ${toText(log.slice(-6)).slice(0, 2500)}`);
  }
}

test("a session goes on with new keys, and what waited lands once", (t) => goesOn(t, 1));
test("a session goes on without a member that was dropped, and what waited lands once", (t) => goesOn(t, 2));
test("a session without a council goes on with a new key, and what waited lands once", (t) => goesOn(t, 0));

/** The operator and its member, if it has one, take new keys, or the first of two members is dropped. */
async function goesOn(t: TestContext, before: 0 | 1 | 2) {
  const drops = before === 2;
  const root = mkdtempSync(join(tmpdir(), "flyby-"));
  const { real, quick } = quickHub();
  // A member joins only a hub that runs our code to the byte.
  mock.method(rpc.Server.prototype, "getContractWasmByContractId", async () => real);
  let session: Awaited<ReturnType<typeof startSession>> | undefined;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, "http://session");
    if (request.method === "POST") return void response.writeHead(403).end();
    const answer = url.pathname === "/status"
      ? session && {
          network: net, hub: session.hub.options.contractId, operator: session.operator, account: session.account,
          port: toBase58(session.port), tasks: toBase58(session.tasks), random: toBase58(session.random), keys: toBase58(session.keys),
          tokens: session.tokens.map((token) => ({ ...token, engine: toBase58(token.engine) })), block: 1, blockMs: 100,
        }
      : await session?.journal.blocks(Number(url.searchParams.get("from")), MOST_BLOCKS, Number(url.searchParams.get("call"))).catch(() => undefined);
    response.writeHead(answer ? 200 : 503).end(JSON.stringify(answer));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const watch = (name: string, port: number) => startMember({
    session: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, dir: join(root, name), host: "127.0.0.1", port, stellar: net,
    report: (event) => log.push(event), onExit: (why) => log.push({ why }),
  });
  const stays = () => watch("member", 9670);
  let members = await Promise.all([...(drops ? [watch("dropped", 9672)] : []), ...(before ? [stays()] : [])]);
  t.after(async () => {
    await Promise.all(members.map((m) => m.stop()));
    await session?.stop();
    server.close();
    mock.restoreAll();
    rmSync(root, { recursive: true, force: true });
  });

  const [user, sender] = [Keypair.random(), Keypair.random()];
  await Promise.all([user, sender].map((key) => friendbot(net, key.publicKey())));
  const wasmHash = await uploadCode(net, sender, quick);
  const id = (await (await Hub.deploy({ ...clientOptions(net, sender), wasmHash })).signAndSend()).result.options.contractId;
  const council = before ? { urls: members.map((m) => m.url), threshold: before + 1 } : undefined;
  const open = (council?: { urls: string[]; threshold: number }) => startSession({
    dir: join(root, "session"), stellar: net, hub: id, port: 9674, blockMs: 100, council,
    report: (event) => log.push(event), onError: (e) => log.push({ e: String(e) }),
  });
  session = await open(council);
  const { operator, tokens: [xlm] } = session;
  // Before anything is asked of it, or its key could not be replaced.
  for (const { url } of members) await until("the member to see its key on the hub", async () => (await (await fetch(url)).json()).signs === true);
  const seed = randomBytes(32);
  const wallet = openWallet(session.client, Ed25519Signer.fromSeed(seed));
  const player = Buffer.from(wallet.account.address);
  await fund(session.wallet, wallet.account.address, 10n * TOKEN);
  const deposit = { from: user.publicKey(), operator, token: xlm!.stellar, player, amount: 50n * TOKEN };
  (await (await session.hub.deposit(deposit, clientOptions(net, user))).signAndSend()).result.unwrap();
  const balance = { client: session.client, address: xlm!.engine, args: { addr: wallet.account.address } };
  await until("the credit", async () => (await whole(() => ERC20.v0_1.getBalanceOf.view(balance))).value === 50n * TOKEN);
  const paid = async () => (await session!.hub.paid({ operator, token: xlm!.stellar, player, to: user.publicKey() })).result;
  const exit = (amount: bigint) => run(wallet, FlybyToken.v0_1.exit.invocation(xlm!.engine, gas(), { to: toEngine(user.publicKey()), amount }));

  const homeHash = await uploadCode(net, user, readFileSync(new URL("../../contracts/stellar/flyby_counter.wasm", import.meta.url)));
  const made = await Counter.deploy({ hub: id, owner: user.publicKey() }, { ...clientOptions(net, user), wasmHash: homeHash });
  const counter = new Counter({ ...clientOptions(net, user), contractId: (await made.signAndSend()).result.options.contractId });
  const { port, tasks, random } = session;
  const game = await deploy(session.wallet, engineCode("flyby_counter"), 50n * TOKEN, (at) =>
    EngineCounter.v0_1.initialize.invocation(at, gas(), { config: { port, home: toEngine(counter.options.contractId), tasks, random } }));
  await (await counter.set_session({ operator, engine_app: Buffer.from(game) })).signAndSend();
  const delegation = (await (await counter.delegate({ user: user.publicKey(), player })).signAndSend()).result.unwrap();
  await until("the record", () => log.some((e) => e.kind === "arrived" && e.arrival === delegation));
  const count = async () => (await counter.count({ user: user.publicKey() })).result.unwrap();

  const load = (...path: string[]) => JSON.parse(readFileSync(join(root, ...path), "utf8"));
  const edit = (path: string[], change: (value: any) => void) => {
    const value = load(...path);
    change(value);
    writeFileSync(join(root, ...path), JSON.stringify(value));
  };
  const key = (hex: string) => Keypair.fromRawEd25519Seed(Buffer.from(hex, "hex"));
  const { owner, signer } = load("session", "keys.json");
  const kept = before ? load("member", "key.json").signer : undefined;
  const fresh = drops ? [signer, kept] : [signer, kept].flatMap((old) => (old ? randomBytes(32).toString("hex") : []));
  const next = fresh.map(key);
  const hub = openHub(net, id, sender);
  const change = { number: 1n, signers: next.map((k) => k.rawPublicKey()), threshold: next.length };
  const present = [signer, ...(drops ? [load("dropped", "key.json").signer] : []), ...(before ? [kept] : [])].map(key);
  const signatures = present.map((k, i) => ({ signer: i, signature: k.sign(signersMessage(hub, "change", operator, change)) }));
  const call = await hub.change_signers({ operator, ...change, signatures });
  const { signAuthEntry } = contract.basicNodeSigner(key(owner), net.passphrase);
  await call.signAuthEntries({ address: key(owner).publicKey(), signAuthEntry });
  const from = (await call.signAndSend()).result.unwrap();
  // By the guide, the new keys sign while everything still runs.
  const announced = (await hub.signer_change({ operator })).result!;
  const accepted = next.map((k, i) => ({ signer: i, signature: k.sign(signersMessage(hub, "accept", operator, announced)) }));
  await exit(20n * TOKEN);
  await until("a cash-out by the old keys meanwhile", async () => (await paid()) === 20n * TOKEN);

  // Step 5 of the guide, with a commit and a cash-out that wait.
  const unsent = mock.method(rpc.Server.prototype, "sendTransaction", async () => { throw new Error("Stellar is away"); });
  for (const call of [EngineCounter.v0_1.increment, EngineCounter.v0_1.commit]) await run(wallet, call.invocation(game, gas(), { delegation }));
  await until("the try", () => unsent.mock.callCount() > 0);
  session.hold(true);
  await exit(7n * TOKEN);
  await until("the wait", () => session!.cashOuts().waiting === 1);
  await session.stop();
  session = undefined;
  await Promise.all(members.map((m) => m.stop()));
  unsent.mock.restore();
  await until("the ledger", async () => (await openRpc(net).getLatestLedger()).sequence > from);
  /** What a Stellar server that is behind still says of the keys. */
  let isBehind = false;
  const { simulateTransaction } = rpc.Server.prototype;
  let old: rpc.Api.SimulateTransactionResponse | undefined;
  mock.method(rpc.Server.prototype, "simulateTransaction", async function (this: rpc.Server, ...args: Parameters<typeof simulateTransaction>) {
    if (!Buffer.from(args[0].toEnvelope().toXdr()).includes("\0\0\0\x08operator")) return simulateTransaction.apply(this, args);
    const answer = isBehind ? old! : await simulateTransaction.apply(this, args);
    isBehind = false;
    old ??= answer;
    return answer;
  });
  await hub.operator({ operator });
  (await (await hub.accept_signers({ operator, signatures: accepted })).signAndSend()).result.unwrap();

  assert.equal(await count(), 0n);
  await assert.rejects(open(council), /The hub has other signing keys/);
  edit(["session", "keys.json"], (keys) => (keys.signer = fresh[0]));
  // Without the last slash of its address, as a hand may leave it out.
  if (before) edit(["session", "session.json"], (saved) => (saved.council = { threshold: 2, members: [{ url: "http://127.0.0.1:9670", key: next[1]!.publicKey() }] }));
  if (before) edit(["member", "key.json"], (keys) => (keys.signer = fresh[1]));
  if (before) edit(["member", "session.json"], (kept) => delete kept.signer);
  assert.equal((await hub.paid({ operator, token: xlm!.stellar, player, to: user.publicKey() })).result, 20n * TOKEN);
  members = before ? [await stays()] : [];
  if (drops) await assert.rejects(open(council), /Start it without them/);
  if (!before) await assert.rejects(open({ urls: ["http://127.0.0.1:9670/"], threshold: 2 }), /has no council, or none any more\. Start it without/);
  // A member that starts may ask first, and would keep the old key.
  isBehind = !before;
  session = await open(drops ? undefined : council);
  assert(!isBehind, "it heard of the old keys first");
  if (before) assert.equal(session.council!.members[0]!.url, "http://127.0.0.1:9670/");
  await until("the cash-out that waited", async () => (await paid()) === 27n * TOKEN);
  await until("the commit that waited", async () => (await count()) === 1n);
  const again = openWallet(session.client, Ed25519Signer.fromSeed(seed));
  await run(again, FlybyToken.v0_1.exit.invocation(xlm!.engine, gas(), { to: toEngine(user.publicKey()), amount: TOKEN }));
  for (const call of [EngineCounter.v0_1.increment, EngineCounter.v0_1.commit]) await run(again, call.invocation(game, gas(), { delegation }));
  await until("the next ones", async () => (await paid()) === 28n * TOKEN && (await count()) === 2n);
  assert.equal((await session.hub.pool({ operator, token: xlm!.stellar })).result.paid, 28n * TOKEN);
}
