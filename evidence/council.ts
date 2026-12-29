// A council at work on Stellar testnet: a session of its own, whose four members sign its commits and refuse a wrong one.
// Usage: node evidence/council.ts [port] [milliseconds between blocks]
// It takes about twelve minutes. It needs our build of the engine, flyby.2 or newer, in the folder that FLYBY_ENGINE names, some 7 GB of memory, and 14 free ports from 9881 on.
// One person runs all of it here, so it shows that the check works, and not that its members are independent.

import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, openSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair, scValToNative } from "@stellar/stellar-sdk";
import { engineAddress, friendbot, gas, openFlyby, openHub, run, TOKEN } from "@flyby/sdk";
import { Counter as EngineCounter } from "@flyby/sdk/bindings/flyby_counter.ts";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { askCouncil, type Claim, hashOf } from "../gateway/src/council.ts";
import type { Block } from "../gateway/src/journal.ts";
import type { Call } from "../gateway/src/line.ts";
import { unsignedIn } from "../gateway/src/member.ts";
import { checkForCouncil } from "../gateway/src/node.ts";
import { bundleMessage, cashOutMessage, runsOurs } from "../gateway/src/stellar.ts";
import { toText } from "../gateway/src/text.ts";
import { BAD_SIGNATURE, callOf, check, family, landed, link, net, newCounter, refused, say, server, txOf, until } from "./testnet.ts";

checkForCouncil("testnet");
const COUNT = 4;
const port = Number(process.argv[2] ?? 9881);
/** Slower than our public session: on most disks, members on one machine can't follow a block every 10 ms. */
const blockMs = Number(process.argv[3] ?? 100);
const root = join(import.meta.dirname, "..");
const dir = mkdtempSync(join(tmpdir(), "flyby-council-"));
const at = (p: number) => `http://127.0.0.1:${p}/`;
const now = () => new Date().toISOString();
/** Members look at Stellar through servers that aren't the operator's. */
const SERVERS = ["https://soroban-rpc.testnet.stellar.gateway.fm", "https://rpc.ankr.com/stellar_testnet_soroban"];
const median = (all: number[]) => [...all].sort((a, b) => a - b)[Math.floor(all.length / 2)]!;

const running = new Set<number>();
function start(name: string, args: string[]) {
  const log = openSync(join(dir, `${name}.log`), "a");
  const child = spawn(process.execPath, args, { cwd: root, stdio: ["ignore", log, log] });
  const pid = child.pid!;
  running.add(pid);
  child.once("exit", () => running.delete(pid));
  return { child, pid, stop: async () => {
    if (!running.has(pid)) return;
    const ended = once(child, "exit");
    child.kill("SIGTERM");
    await ended;
  } };
}
process.once("exit", () => {
  for (const pid of [...running].flatMap(family)) try { process.kill(pid, "SIGKILL"); } catch {}
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => process.exit(1));

/** Stands between a member and the gateway and passes everything on, so that this script can time it, hold it back or change it. */
function door(from: number, to: string, pass: (path: string, ask: () => Promise<{ status: number; body: string }>, sent: string) => Promise<{ status: number; body: string }>) {
  createServer(async (request, response) => {
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part);
    const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => name.startsWith("x-flyby-"))) as Record<string, string>;
    const ask = async () => {
      const answer = await fetch(new URL(request.url!.slice(1), to), { method: request.method!, headers, ...(parts.length && { body: Buffer.concat(parts) }) });
      return { status: answer.status, body: await answer.text() };
    };
    const { status, body } = await pass(request.url!, ask, Buffer.concat(parts).toString()).catch((e) => ({ status: 502, body: JSON.stringify({ error: String(e) }) }));
    response.writeHead(status, { "content-type": "application/json" }).end(body);
  }).listen(from, "127.0.0.1");
}

/** While it holds them back, the operator's questions reach no member. */
let holding = false;
let answers: { member: number; ms: number }[] = [];
/** Shown to the last member only. */
let falsify = (blocks: Block[]) => blocks;

const members = Array.from({ length: COUNT }, (_, i) => {
  const name = `member ${i + 1}`;
  const [own, sees] = [port + 2 + 2 * i, port + 10 + i];
  const rpc = SERVERS[i % SERVERS.length]!;
  /** When each question passed. */
  const asked = new Map<string, number>();
  door(sees, at(port), async (path, ask, sent) => {
    if (path.startsWith("/council")) {
      for (const { hash, signature } of (JSON.parse(sent) as Call).answers) {
        if (signature && asked.has(hash)) answers.push({ member: i + 1, ms: performance.now() - asked.get(hash)! });
        asked.delete(hash);
      }
    }
    const answer = await ask();
    if (answer.status !== 200) return answer;
    if (path.startsWith("/blocks") && i === COUNT - 1) return { ...answer, body: JSON.stringify(falsify(JSON.parse(answer.body))) };
    if (!path.startsWith("/council")) return answer;
    const said = JSON.parse(answer.body) as { ask?: { body: string }[] };
    if (holding && said.ask?.length) {
      // The gateway answers at once while a question waits, so a member that gets none of them would call without end.
      await sleep(500);
      return { ...answer, body: JSON.stringify({ ...said, ask: [] }) };
    }
    for (const { body } of said.ask ?? []) if (!asked.has(hashOf(body))) asked.set(hashOf(body), performance.now());
    return answer;
  });
  const begin = () => start(name, ["gateway/src/member-main.ts", "--network", "testnet", "--session", at(sees),
    "--rpc", rpc, "--dir", join(dir, name), "--port", String(own)]);
  const look = async () => (await (await fetch(at(own))).json()) as { key: string; state: string; why?: string; block: number };
  return { name, url: at(own), rpc, begin, look, process: begin() };
});
const keys = await Promise.all(members.map((m) => until(`${m.name}'s key`, async () => (await m.look()).key)));
const open = (...more: string[]) => start("gateway", ["gateway/src/main.ts", "--network", "testnet", "--dir", join(dir, "gateway"), "--port", String(port), "--block-ms", String(blockMs),
  "--council", keys.join(), ...more]);
let gateway = open();
await until("the session", async () => {
  if (gateway.child.exitCode !== null) {
    console.error(readFileSync(join(dir, "gateway.log"), "utf8").slice(-2000));
    process.exit(1);
  }
  return (await fetch(`${at(port)}status`)).ok;
}, 900);
const flyby = await openFlyby(at(port).slice(0, -1));
const { hub: hubId, operator, tokens } = flyby.status;
const token = tokens[0]!;
check(await runsOurs(server, hubId, "flyby_hub"), "the hub runs contracts/stellar/flyby_hub.wasm");
await until("the members", async () => (await Promise.all(members.map((m) => m.look()))).every((m) => m.state === "watching"), 300);

say(`${now()}  Stellar testnet. ${cpus()[0]?.model.trim()}, one machine for the session and all its members`);
say(`Hub ${hubId}, new, and byte for byte contracts/stellar/flyby_hub.wasm`);
const hub = openHub(net, hubId);
/** How many blocks the member furthest behind has yet to run. */
const behind = async () => {
  const { block } = (await (await fetch(`${at(port)}status`)).json()) as { block: number };
  return block - Math.min(...(await Promise.all(members.map((m) => m.look()))).map((m) => m.block));
};
const there = performance.now();
await until("the members to catch up", async () => (await behind()) < 100, 900);
const caughtUp = ((performance.now() - there) / 1000).toFixed(0);
const { signers, threshold } = (await hub.operator({ operator })).result.unwrap();
check(keys.every((key, i) => Keypair.fromPublicKey(key).rawPublicKey().every((b, n) => signers[i + 1]![n] === b)), "the hub knows the members' keys");
say(`The hub wants ${threshold} signatures from operator ${operator}: its own, and those of any ${threshold - 1} of these ${signers.length - 1} members`);
for (const [i, m] of members.entries()) say(`  ${m.name}  ${keys[i]}, asks ${new URL(m.rpc).host}`);
say(`Before the first commit they had to run what was made while the session opened, which took them ${caughtUp} s`);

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
/** Who signed what landed, as Stellar shows it to anyone. */
const signedBy = async (hash: string) => {
  const signatures = scValToNative((await landed(hash)).call.args.at(-1)!) as { signer: number }[];
  return `signed by the operator and members ${signatures.slice(1).map((s) => s.signer).join(", ")}`;
};
const { increment, commit } = EngineCounter.v0_1;
let count = 0n;
const tap = async (times: number) => {
  for (let i = 0; i < times; i++) await run(player, increment.invocation(game, gas(), { delegation }));
  count += BigInt(times);
};
const send = () => run(player, commit.invocation(game, gas(), { delegation }));
const lands = (seconds = 180) => until(`${count} on Stellar`, async () => (await onStellar()) === count, seconds);

const engine = execFileSync("thruput", ["--version"], { encoding: "utf8", env: { ...process.env, PATH: `${process.env.FLYBY_ENGINE ?? join(root, ".tools/bin")}:${process.env.PATH}` } }).trim();
say(`Engine ${engine}, a block every ${blockMs} ms at most`);

say("\nIt signs what is right");
const delegation = (await (await counter.delegate({ user: owner.publicKey(), player: Buffer.from(me) })).signAndSend()).result.unwrap();
await until("the counter to arrive", async () =>
  (await FlybyPort.v0_1.delegation.view({ client: flyby.client, address: engineAddress(flyby.status.port), args: { delegation } })).value);
say(`The owner locks the counter for the session, at 0\n${link(await newest("delegated"))}`);
await tap(5);
await send();
await lands();
const committed = await newest("committed");
say(`Five taps, and a commit of 5, ${await signedBy(committed)}\n${link(committed)}`);
const coin = engineAddress(token.engine);
await flyby.deposit(owner, token.stellar, me, 50n * TOKEN);
await until("the credit", async () => (await flyby.balance(coin, me)) === 50n * TOKEN);
const { receipt } = await flyby.withdraw(player, coin, friend.publicKey(), 20n * TOKEN);
await flyby.paidOut(coin, receipt);
const cashedOut = await newest("cashed_out");
say(`20 of 50 deposited XLM are cashed out to a friend, ${await signedBy(cashedOut)}\n${link(cashedOut)}`);

say("\nWhat it costs");
answers = [];
const COMMITS = 10;
const took: number[] = [];
const height = async () => (await members[0]!.look()).block;
const [from, since] = [await height(), performance.now()];
for (let i = 0; i < COMMITS; i++) {
  const before = answers.length;
  await tap(1);
  const began = performance.now();
  await send();
  await lands();
  took.push(performance.now() - began);
  check(answers.length - before >= threshold - 1, "the members signed it");
}
const ms = answers.map((a) => a.ms);
say(`${COMMITS} commits one after another. A member's answer took ${Math.round(median(ms))} ms at the median and ${Math.round(Math.max(...ms))} at most (${ms.length} answers).`);
say(`  The members ran ${Math.round(((await height()) - from) / (performance.now() - since) * 1000)} blocks a second, and were ${await behind()} behind at the end`);
say(`  They are asked all at once. From the call to Stellar showing the new count: ${(median(took) / 1000).toFixed(1)} s at the median`);
const used = (pid: number) => {
  const all = execFileSync("ps", ["-o", "rss=,comm=", "-p", family(pid).join()], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split("\n").map((l) => l.trim().split(/\s+/));
  const mb = (which: (name: string) => boolean) => Math.round(all.reduce((sum, [kb, name]) => sum + (which(name!) ? Number(kb) : 0), 0) / 1024);
  const node = (name: string) => /node$/.test(name) && !/devnode/.test(name) || /MainThread/.test(name);
  return `${mb(() => true)} MB, ${mb((name) => !node(name))} of it its engine's`;
};
say(`Memory after ${await height()} blocks:`);
for (const m of members) say(`  ${m.name}  ${used(m.process.pid)}`);
say(`  the session ${used(gateway.pid)}`);

say("\nWhen members are away");
const [third, fourth] = [members[2]!, members[3]!];
await fourth.process.stop();
await tap(1);
await send();
await lands();
const without = await newest("committed");
say(`Member 4 is off. A commit of ${count} lands all the same, ${await signedBy(without)}\n${link(without)}`);
await third.process.stop();
const before = count;
await tap(1);
await send();
await sleep(30_000);
check((await onStellar()) === before, "nothing lands with two members off");
await tap(1);
say(`Member 3 is off too. The session plays on, and counts ${count}. After 30 s Stellar still has ${before}`);
say(`  "${readFileSync(join(dir, "gateway.log"), "utf8").match(/Only \d of \d signatures/g)?.at(-1)}"`);
const back = performance.now();
for (const m of [third, fourth]) m.process = m.begin();
await until("the commit that waited", async () => (await onStellar()) === before + 1n, 300, 200);
const waited = await newest("committed");
say(`Both are back, and ${((performance.now() - back) / 1000).toFixed(0)} s later the commit that waited lands, ${await signedBy(waited)}\n${link(waited)}`);
// With faster blocks they may stay this far behind, as the session hurries again from there.
await until("both to catch up", async () => (await behind()) < (blockMs < 100 ? 100 : 20), 300);

// From here on this script is the operator, turned bad: it has the operator's keys, and none of the members'.
const own = JSON.parse(readFileSync(join(dir, "gateway", "keys.json"), "utf8"));
const [account, signer] = [own.owner, own.signer].map((seed: string) => Keypair.fromRawEd25519Seed(Buffer.from(seed, "hex"))) as [Keypair, Keypair];
/** Asks one member after another. */
async function ask(claim: Claim, message: Uint8Array) {
  let signed = 0;
  for (const [i, m] of members.entries()) {
    const why = await askCouncil({ threshold: 2, members: [{ url: m.url, key: keys[i]! }] }, signer, claim, message).then(() => void signed++, (e: Error) => e.message);
    say(`  ${m.name}  ${why ? `refuses: "${why.split(`${m.url}: `).at(-1)}"` : "signs"}`);
  }
  return signed;
}
/** The operator's signature, and its own again in the place of three members'. */
const alone = (message: Uint8Array) => [{ signer: 0, signature: Buffer.from(signer.sign(message)) }];
const forged = (message: Uint8Array) => [0, 1, 2, 3].map((n) => ({ signer: n, signature: Buffer.from(signer.sign(message)) }));

say("\nIt refuses what is wrong");
holding = true;
const last = count;
await tap(3);
await send();
const { commits } = (await hub.record({ app, key })).result!;
const claimOf = (value: bigint) => {
  const state = Buffer.alloc(8);
  state.writeBigUInt64BE(value);
  return { app, commits: [{ key, delegation, after: commits, number: commits + 1n, state, release: false }], actions: [] };
};
const [right, wrong] = [claimOf(count), claimOf(1_000_000n)];
say(`Three more taps and a commit: the session counts ${count}. The operator asks each member to sign that Stellar should have 1,000,000`);
check((await ask({ bundle: wrong }, bundleMessage(hub, operator, wrong))) === 0, "no member signs a wrong count");
say(`Asked about the same commit with ${count}`);
check((await ask({ bundle: right }, bundleMessage(hub, operator, right))) === COUNT, "every member signs the right count");
const likeCommit = await landed(waited);
const sendWrong = (signatures: object[]) => callOf(hub, "commit", { operator, ...wrong, signatures });
await refused("The operator sends the 1,000,000 to Stellar with its own signature alone", "NotEnoughSignatures", account, sendWrong(alone(bundleMessage(hub, operator, wrong))), likeCommit.touches);
await refused("It sends it again, with three signatures it made itself in the members' names", BAD_SIGNATURE, account, sendWrong(forged(bundleMessage(hub, operator, wrong))), likeCommit.touches);

const { deposited, paid } = (await hub.pool({ operator, token: token.stellar })).result;
const all = deposited - paid;
const theft = { token: token.stellar, player: me, to: friend.publicKey(), total: 20n * TOKEN + all, amount: all };
say(`It asks them to sign that all ${Number(all) / Number(TOKEN)} XLM deposited with it go to the friend, who is owed nothing`);
check((await ask({ out: theft }, cashOutMessage(hub, operator, theft))) === 0, "no member signs the theft");
await until("every member to have run what came until then", async () => members.every(({ name }) => unsignedIn(join(dir, name)).some(({ why, body }) => why && body === toText({ out: theft }))));
const keeps = members.map(({ name }) => unsignedIn(join(dir, name)).filter(({ why }) => why).at(-1)?.body);
check(keeps.every((body) => body === toText({ out: theft })), "every member keeps the theft it was asked for");
await until("the gateway's warning", async () => readFileSync(join(dir, "gateway.log"), "utf8").includes("got something else than it was asked to sign"));
say("Each keeps that question with the operator's signature under it, and the session's log warns of it");
const steal = callOf(hub, "cash_out", { operator, token: theft.token, player: Buffer.from(me), to: theft.to, total: theft.total, signatures: alone(cashOutMessage(hub, operator, theft)) });
await refused("It sends that to Stellar with its own signature alone", "NotEnoughSignatures", account, steal, (await landed(cashedOut)).touches);
check((await onStellar()) === last - 1n, "Stellar has the count of before");

holding = false;
await until("the gateway to notice", async () => readFileSync(join(dir, "gateway.log"), "utf8").includes("--take-over"));
// It may have noticed the first of the wrong transactions, and has to be told the number of the last.
const number = (await server.getAccount(account.publicKey())).sequenceNumber();
say("The gateway, held back meanwhile, sees that somebody used its operator's account, and commits nothing until it is started again with --take-over");
await gateway.stop();
gateway = open("--take-over", number);
await lands(600);
const honest = await newest("committed");
say(`Started again, it asks for the right one, and ${count} lands, ${await signedBy(honest)}\n${link(honest)}`);

say("\nIt sees a block that was changed");
let changed = 0;
falsify = (blocks) => blocks.map((b) => (changed ||= b.height) === b.height ? { ...b, eventsHash: b.storageHash } : b);
const stopped = await until("member 4 to stop", async () => {
  const seen = await fourth.look();
  return seen.state === "stopped" ? seen : undefined;
});
say(`Member 4 is shown block ${changed} with another result. It stops signing, and its page says "${stopped.why}"`);

say("\nHome");
await (await counter.request_undelegation({ user: owner.publicKey() })).signAndSend();
await until("the release", async () => !(await hub.record({ app, key })).result, 300);
const released = await newest("committed");
check((await onStellar()) === count, "the counter is home with the last count");
say(`The owner asks for the counter, and has it back at ${count}. The release is ${await signedBy(released)}\n${link(released)}`);
const plus = await (await counter.increment({ user: owner.publicKey() })).signAndSend();
check(plus.result.unwrap() === count + 1n, "it counts on Stellar again");
say(`It counts on Stellar again: ${count + 1n}\n${link(plus.getTransactionResponse!.txHash)}`);
say(now());
await Promise.all([gateway, ...members.map((m) => m.process)].map((p) => p.stop()));
rmSync(dir, { recursive: true, force: true });
process.exit(0);
