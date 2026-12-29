// A witness at work on Stellar testnet: it finds a session right, and then names the commit that the operator made up.
// Usage: node evidence/witness.ts [port]
// It takes about 10 minutes. It needs the engine, which `npm start` installs, some 3 GB of memory, and 4 free ports from 9861 on.
// One person runs all of it here, so it shows that the check works, and not that somebody independent did it.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair } from "@stellar/stellar-sdk";
import { engineAddress, friendbot, gas, openFlyby, openHub, run, TOKEN } from "@flyby/sdk";
import { Counter as EngineCounter } from "@flyby/sdk/bindings/flyby_counter.ts";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { engine } from "../gateway/src/node.ts";
import { hubCalls } from "../gateway/src/stellar.ts";
import { ENDS } from "../gateway/src/verdict.ts";
import { check, family, link, net, newCounter, say, txOf, until, server } from "./testnet.ts";

const port = Number(process.argv[2] ?? 9861);
const root = join(import.meta.dirname, "..");
const dir = mkdtempSync(join(tmpdir(), "flyby-witness-"));
const session = `http://127.0.0.1:${port}`;
/** Not the one that the operator asks. */
const RPC = "https://soroban-rpc.testnet.stellar.gateway.fm";
const now = () => new Date().toISOString();

const log = openSync(join(dir, "gateway.log"), "a");
const gateway = spawn(process.execPath, ["gateway/src/main.ts", "--network", "testnet", "--dir", join(dir, "gateway"), "--port", String(port), "--block-ms", "100"], { cwd: root, stdio: ["ignore", log, log] });
let witnessing: number | undefined;
process.once("exit", () => {
  for (const pid of [gateway.pid!, ...(witnessing ? [witnessing] : [])].flatMap(family)) try { process.kill(pid, "SIGKILL"); } catch {}
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => process.exit(1));

const height = async () => ((await (await fetch(`${session}/status`)).json()) as { block: number }).block;
/** Runs the command that anybody can run, up to the newest block, and shows all it says. */
async function witness() {
  const args = ["--session", session, "--to", String((await height()) - 1), "--rpc", RPC];
  say(`$ npm run witness -- ${args.join(" ")}`);
  const began = performance.now();
  const child = spawn(process.execPath, ["gateway/src/witness-main.ts", ...args, "--dir", join(dir, "witness"), "--port", String(port + 2)], { cwd: root, stdio: ["ignore", "pipe", log] });
  witnessing = child.pid;
  let said = "";
  child.stdout!.setEncoding("utf8").on("data", (text: string) => {
    said += text;
    process.stdout.write(text.replace(/^(?=.)/gm, "  "));
  });
  const [code] = await once(child, "close");
  witnessing = undefined;
  say(`It ended with ${code}, after ${((performance.now() - began) / 1000).toFixed(0)} s`);
  return { code: code as number, said };
}

await until("the session", async () => {
  if (gateway.exitCode !== null) {
    console.error(readFileSync(join(dir, "gateway.log"), "utf8").slice(-2000));
    process.exit(1);
  }
  return (await fetch(`${session}/status`)).ok;
}, 900);
const flyby = await openFlyby(session);
const { hub: hubId, operator, tokens } = flyby.status;
const hub = openHub(net, hubId);
say(await engine());
say(`${now()}  Stellar testnet. ${cpus()[0]?.model.trim()}, one machine for the session and the witness`);
say(`Hub ${hubId}, new. Operator ${operator} signs alone, and there is no council`);

const [owner, friend] = [Keypair.random(), Keypair.random()];
const player = flyby.wallet(randomBytes(32));
const me = player.account.address;
await flyby.faucet(me, owner.publicKey());
await friendbot(net, friend.publicKey());
const { counter, app, game, key } = await newCounter(flyby, owner, player);
say(`App ${app}\nOwner of the counter ${owner.publicKey()}`);
const { sequence: startLedger } = await server.getLatestLedger();
const newest = (name: string) => txOf(name, hubId, startLedger, app, me);
const onStellar = async () => (await counter.count({ user: owner.publicKey() })).result.unwrap();

say("\nAll is right");
const delegation = (await (await counter.delegate({ user: owner.publicKey(), player: Buffer.from(me) })).signAndSend()).result.unwrap();
await until("the counter to arrive", async () =>
  (await FlybyPort.v0_1.delegation.view({ client: flyby.client, address: engineAddress(flyby.status.port), args: { delegation } })).value);
const { increment, commit } = EngineCounter.v0_1;
for (let i = 0; i < 5; i++) await run(player, increment.invocation(game, gas(), { delegation }));
await run(player, commit.invocation(game, gas(), { delegation }));
await until("5 on Stellar", async () => (await onStellar()) === 5n, 180);
say(`A counter on Stellar is locked for the session, tapped five times there, and committed at 5\n${link(await newest("committed"))}`);
const coin = engineAddress(tokens[0]!.engine);
await flyby.deposit(owner, tokens[0]!.stellar, me, 50n * TOKEN);
await until("the credit", async () => (await flyby.balance(coin, me)) === 50n * TOKEN);
const { receipt } = await flyby.withdraw(player, coin, friend.publicKey(), 20n * TOKEN);
await flyby.paidOut(coin, receipt);
say(`20 of 50 deposited XLM are cashed out to a friend\n${link(await newest("cashed_out"))}`);
/** Stellar says when a ledger closed in whole seconds, and the block that is named has to be after it. */
const later = () => sleep(10_000);
await later();
check((await witness()).code === ENDS.right, "the witness finds it right");

say("\nThe operator commits a count that nobody tapped");
// From here on this script is the operator, turned bad: it has the operator's keys.
const own = JSON.parse(readFileSync(join(dir, "gateway", "keys.json"), "utf8"));
const keyOf = (seed: string) => Keypair.fromRawEd25519Seed(Buffer.from(seed, "hex"));
const bad = hubCalls({ stellar: server, hub, operator, owner: keyOf(own.owner), payer: keyOf(own.owner), signer: keyOf(own.signer) });
const { commits } = (await hub.record({ app, key })).result!;
const state = Buffer.alloc(8);
state.writeBigUInt64BE(1_000_000n);
await bad.commit({ app, commits: [{ key, delegation, after: commits, number: commits + 1n, state, release: false }], actions: [] });
await until("the false count", async () => (await onStellar()) === 1_000_000n);
const wrong = await newest("committed");
say(`${now()}  With its own right key, it commits 1,000,000. The hub takes it, as it wants no other signature here\n${link(wrong)}`);
await later();
const { code, said } = await witness();
check(code === ENDS.differs && said.includes(`DIFFERS: Transaction ${wrong} `), "the witness finds it wrong, and names that transaction");
say(`The transaction it names is the false one, ${wrong}. The count on Stellar is still ${(await onStellar()).toLocaleString("en")}: a witness shows a false commit, and doesn't undo it`);
say(now());
gateway.kill("SIGTERM");
await once(gateway, "exit");
rmSync(dir, { recursive: true, force: true });
process.exit(0);
