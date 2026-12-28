// New signing keys, by the guide in site/docs/operator, for a session with a council of one.
// Needs a local Stellar network; see NETWORKS.local in the SDK.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { contract, Keypair, rpc } from "@stellar/stellar-sdk";
import { Ed25519Signer, toBase58 } from "@thruputchain/client";
import { ERC20, FlybyToken } from "@flyby/sdk/bindings/flyby_token.ts";
import { Client as Hub } from "@flyby/sdk/bindings/stellar/hub/index.js";
import { clientOptions, friendbot, fund, gas, NETWORKS, openHub, openRpc, openWallet, run, toEngine, TOKEN, uploadCode } from "@flyby/sdk";
import { MOST_BLOCKS } from "../src/journal.ts";
import { startMember } from "../src/member.ts";
import { startSession } from "../src/session.ts";
import { signersMessage } from "../src/stellar.ts";
import { toText } from "../src/text.ts";

const net = NETWORKS.local;
const root = mkdtempSync(join(tmpdir(), "flyby-"));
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

test("a session goes on with new keys, and pays what waited once", async (t) => {
  const { real, quick } = quickHub();
  // A member joins only a hub that runs our code to the byte.
  mock.method(rpc.Server.prototype, "getContractWasmByContractId", async () => real);
  let session: Awaited<ReturnType<typeof startSession>> | undefined;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, "http://session");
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
  const watch = () => startMember({
    session: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, dir: join(root, "member"), host: "127.0.0.1", port: 9670, stellar: net,
    report: (event) => log.push(event), onExit: (why) => log.push({ why }),
  });
  let member = await watch();
  t.after(async () => {
    await member.stop();
    await session?.stop();
    server.close();
    mock.restoreAll();
    rmSync(root, { recursive: true, force: true });
  });

  const [user, sender] = [Keypair.random(), Keypair.random()];
  await Promise.all([user, sender].map((key) => friendbot(net, key.publicKey())));
  const wasmHash = await uploadCode(net, sender, quick);
  const id = (await (await Hub.deploy({ ...clientOptions(net, sender), wasmHash })).signAndSend()).result.options.contractId;
  const open = () => startSession({
    dir: join(root, "session"), stellar: net, hub: id, port: 9674, blockMs: 100, council: { urls: [member.url], threshold: 2 },
    report: (event) => log.push(event), onError: (e) => log.push({ e: String(e) }),
  });
  session = await open();
  const { operator, tokens: [xlm] } = session;
  const seed = randomBytes(32);
  const wallet = openWallet(session.client, Ed25519Signer.fromSeed(seed));
  const player = Buffer.from(wallet.account.address);
  await fund(session.wallet, wallet.account.address, 10n * TOKEN);
  const deposit = { from: user.publicKey(), operator, token: xlm!.stellar, player, amount: 50n * TOKEN };
  (await (await session.hub.deposit(deposit, clientOptions(net, user))).signAndSend()).result.unwrap();
  const balance = { client: session.client, address: xlm!.engine, args: { addr: wallet.account.address } };
  await until("the credit", async () => (await ERC20.v0_1.getBalanceOf.view(balance)).value === 50n * TOKEN);
  const paid = async () => (await session!.hub.paid({ operator, token: xlm!.stellar, player, to: user.publicKey() })).result;
  const exit = (amount: bigint) => run(wallet, FlybyToken.v0_1.exit.invocation(xlm!.engine, gas(), { to: toEngine(user.publicKey()), amount }));

  const load = (...path: string[]) => JSON.parse(readFileSync(join(root, ...path), "utf8"));
  const edit = (path: string[], change: (value: any) => void) => {
    const value = load(...path);
    change(value);
    writeFileSync(join(root, ...path), JSON.stringify(value));
  };
  const key = (hex: string) => Keypair.fromRawEd25519Seed(Buffer.from(hex, "hex"));
  const { owner, signer } = load("session", "keys.json");
  const fresh = [1, 2].map(() => randomBytes(32).toString("hex")) as [string, string];
  const next = fresh.map(key);
  const hub = openHub(net, id, sender);
  const change = { number: 1n, signers: next.map((k) => k.rawPublicKey()), threshold: 2 };
  const signed = (step: "change" | "accept", by: Keypair[]) =>
    by.map((k, i) => ({ signer: i, signature: k.sign(signersMessage(hub, step, operator, change)) }));
  const call = await hub.change_signers({ operator, ...change, signatures: signed("change", [key(signer), key(load("member", "key.json").signer)]) });
  const { signAuthEntry } = contract.basicNodeSigner(key(owner), net.passphrase);
  await call.signAuthEntries({ address: key(owner).publicKey(), signAuthEntry });
  const from = (await call.signAndSend()).result.unwrap();
  await exit(20n * TOKEN);
  await until("a cash-out by the old keys meanwhile", async () => (await paid()) === 20n * TOKEN);

  // Step 4 of the guide, with a cash-out that waits.
  session.hold(true);
  await exit(7n * TOKEN);
  await until("the wait", () => session!.cashOuts().waiting === 1);
  await session.stop();
  session = undefined;
  await member.stop();
  await until("the ledger", async () => (await openRpc(net).getLatestLedger()).sequence > from);
  (await (await hub.accept_signers({ operator, signatures: signed("accept", next) })).signAndSend()).result.unwrap();

  await assert.rejects(open(), /The hub has other signing keys/);
  edit(["session", "keys.json"], (keys) => (keys.signer = fresh[0]));
  edit(["session", "session.json"], ({ council }) => (council.members[0].key = next[1]!.publicKey()));
  edit(["member", "key.json"], (keys) => (keys.signer = fresh[1]));
  edit(["member", "session.json"], (kept) => delete kept.signer);
  assert.equal((await hub.paid({ operator, token: xlm!.stellar, player, to: user.publicKey() })).result, 20n * TOKEN);
  member = await watch();
  session = await open();
  await until("what waited", async () => (await paid()) === 27n * TOKEN);
  const again = openWallet(session.client, Ed25519Signer.fromSeed(seed));
  await run(again, FlybyToken.v0_1.exit.invocation(xlm!.engine, gas(), { to: toEngine(user.publicKey()), amount: TOKEN }));
  await until("the next one", async () => (await paid()) === 28n * TOKEN);
  assert.equal((await session.hub.pool({ operator, token: xlm!.stellar })).result.paid, 28n * TOKEN);
});
