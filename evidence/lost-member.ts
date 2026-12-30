// Members of a council are lost for good, one after the other: what still works, how the operator puts a new one in a lost one's place,
// and what is left once two are gone.
// Usage: node evidence/lost-member.ts [port]
// It takes about 20 minutes on a local Stellar network, see https://flyby.network/docs/local/, with a hub, a session and members of its own.
// It needs the engine, which `npm start` installs, some 7 GB of memory, and 16 free ports from 9921 on.
// The hub is ours with one number changed: its day has 420 ledgers. The members are told that it is the one we built, as they join no other.

import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { Keypair, type Operation, rpc, scValToNative, type Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { clientOptions, type CouncilReport, engineAddress, friendbot, isAtWork, NETWORKS, openFlyby, openHub, openRpc, TOKEN, uploadCode } from "@flyby/sdk";
import { Client as Hub } from "@flyby/sdk/bindings/stellar/hub/index.js";
import { engine } from "../gateway/src/node.ts";
import { quickHub } from "../gateway/test/quick.ts";
import { check, family, say, until } from "./testnet.ts";

/** More than five minutes, after which the gateway looks whether somebody asked for a sign of life. */
const DAY = 420;
const { real, quick } = quickHub(DAY);
if (process.argv[2] === "member") {
  process.argv.splice(2, 1);
  rpc.Server.prototype.getContractWasmByContractId = async () => real;
  await import("../gateway/src/member-main.ts");
} else await drill(Number(process.argv[2] ?? 9921));

async function drill(port: number) {
  const net = NETWORKS.local;
  const server = openRpc(net);
  const root = join(import.meta.dirname, "..");
  const dir = mkdtempSync(join(tmpdir(), "flyby-lost-"));
  const session = join(dir, "session");
  const url = `http://127.0.0.1:${port}`;
  const seconds = (since: number) => `${((performance.now() - since) / 1000).toFixed(1)} s`;
  const ledger = async () => (await server.getLatestLedger()).sequence;

  const running = new Set<number>();
  function start(name: string, args: string[]) {
    const log = openSync(join(dir, `${name}.log`), "a");
    const child = spawn(process.execPath, args, { cwd: root, stdio: ["ignore", log, log] });
    const pid = child.pid!;
    running.add(pid);
    child.once("exit", () => running.delete(pid));
    return child;
  }
  const killAll = () => {
    for (const pid of [...running].flatMap(family)) try { process.kill(pid, "SIGKILL"); } catch {}
  };
  process.once("exit", killAll);
  /** What was killed may be writing for a moment yet. */
  const remove = (folder: string) => rmSync(folder, { recursive: true, maxRetries: 10, retryDelay: 100 });
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => process.exit(1));

  /** What the operator or a member types, with all that it answers. */
  async function type(file: string, args: string[], shown = args.map((arg) => (arg.length > 60 && !arg.startsWith("/") ? `${arg.slice(0, 8)}…` : arg))) {
    say(`$ node ${file} ${shown.join(" ").replaceAll(`${dir}/`, "")}`);
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [file, ...args], { cwd: root }).catch((e) => e as { stdout: string; stderr: string });
    const error = /^Error: .*/m.exec(stderr)?.[0];
    return { stdout: stdout.trimEnd(), error };
  }
  const change = (step: string, ...args: string[]) => type("gateway/src/change-main.ts", [step, ...args, "--network", "local", "--dir", session]);
  const indented = (text: string) => say(text.replace(/[\w-]{100,}/g, (line) => `${line.slice(0, 8)}…`).replace(/^/gm, "  "));

  let last = 0;
  async function member() {
    const number = ++last, name = `member ${number}`, folder = join(dir, `member-${number}`), at = `http://127.0.0.1:${port + 2 * number}/`;
    const child = start(name, ["evidence/lost-member.ts", "member", "--network", "local", "--session", url, "--dir", folder, "--port", String(port + 2 * number), "--name", name]);
    const look = async () => (await (await fetch(at)).json()) as CouncilReport & { key: string };
    const { key } = await until(`${name}'s key`, look, 300);
    return { name, folder, key, look, lose: () => {
      for (const pid of family(child.pid!)) process.kill(pid, "SIGKILL");
      remove(folder);
      say(`${new Date().toISOString().slice(11, 19)}  ${name} is killed, and its folder with its key is deleted`);
    } };
  }
  type Member = Awaited<ReturnType<typeof member>>;

  const sender = Keypair.random(), ann = Keypair.random();
  await Promise.all([sender, ann].map((key) => friendbot(net, key.publicKey())));
  const wasmHash = await uploadCode(net, sender, quick);
  const hubId = (await (await Hub.deploy({ ...clientOptions(net, sender), wasmHash })).signAndSend()).result.options.contractId;
  const since = await ledger();
  const first = [await member(), await member(), await member(), await member()] as const;
  const open = (...more: string[]) => start("gateway", ["gateway/src/main.ts", "--network", "local", "--hub", hubId, "--dir", session, "--port", String(port), "--block-ms", "100", ...more]);
  const isOpen = (gateway: ReturnType<typeof open>) => until("the session", async () => {
    if (gateway.exitCode !== null) {
      console.error(readFileSync(join(dir, "gateway.log"), "utf8").slice(-2000));
      process.exit(1);
    }
    return (await fetch(`${url}/status`)).ok;
  }, 900);
  let gateway = open("--council", first.map(({ key }) => key).join());
  await isOpen(gateway);
  const flyby = await openFlyby(url);
  const { operator, tokens: [xlm] } = flyby.status;
  const hub = openHub(net, hubId);
  /** From signer 1 on, by the name of whoever has that key. */
  let council: Member[] = [...first];
  const isReady = (one: Member) => until(`${one.name} to be at work`, async () => {
    const { block } = await (await fetch(`${url}/status`)).json() as { block: number };
    return isAtWork({ ...await one.look(), signs: true }, block, { hub: hubId, operator });
  }, 900);
  await Promise.all(council.map(isReady));
  const present = async () => (await hub.operator({ operator })).result.unwrap();

  say(`${new Date().toISOString()}  A local Stellar network. ${cpus()[0]?.model.trim()}, one machine for the session and all its members`);
  say(await engine());
  say(`The hub is contracts/stellar/flyby_hub.wasm with one number changed: a day of it has ${DAY} ledgers and not 17,280`);
  const from = await ledger(), began = performance.now();
  await sleep(20_000);
  say(`A ledger takes ${((performance.now() - began) / 1000 / ((await ledger()) - from)).toFixed(1)} s here. The commands reckon with five, as on Stellar's public networks`);
  say(`It wants ${(await present()).threshold} signatures: the operator's, and those of any ${(await present()).threshold - 1} of members 1 to 4`);

  const seed = randomBytes(32), wallet = flyby.wallet(seed);
  const money = engineAddress(xlm!.engine), player = Buffer.from(wallet.account.address), to = ann.publicKey();
  await flyby.faucet(wallet.account.address);
  await flyby.deposit(ann, xlm!.stellar, wallet.account.address, 100n * TOKEN);
  await until("the credit", async () => (await flyby.balance(money, wallet.account.address)) === 100n * TOKEN);
  say("Ann deposits 100 XLM");
  const paid = async () => (await hub.paid({ operator, token: xlm!.stellar, player, to })).result;
  const signedBy = async () => {
    const { events } = await server.getEvents({ startLedger: since, filters: [{ type: "contract", contractIds: [hubId] }], limit: 10_000 });
    const { txHash } = events.findLast(({ topic }) => scValToNative(topic[0]!) === "cashed_out")!;
    const { envelopeXdr } = (await server.getTransaction(txHash)) as rpc.Api.GetSuccessfulTransactionResponse;
    const { func } = (TransactionBuilder.fromXdr(envelopeXdr.toXdr("base64"), net.passphrase) as Transaction).operations[0] as Operation.InvokeHostFunction;
    if (func.type !== "hostFunctionTypeInvokeContract") throw new Error(`${txHash} is no call`);
    const signatures = scValToNative(func.invokeContract.args.at(-1)!) as { signer: number }[];
    return `the operator, ${signatures.filter(({ signer }) => signer).map(({ signer }) => council[signer - 1]!.name).join(", ")}`;
  };
  let total = 0n;
  const cashOut = async () => {
    const asked = performance.now();
    const { receipt } = await flyby.withdraw(wallet, money, to, 5n * TOKEN);
    await flyby.paidOut(money, receipt);
    total += 5n * TOKEN;
    check((await paid()) === total, "the hub has paid what she took out");
    say(`Ann takes out 5 XLM. Paid after ${seconds(asked)}, signed by ${await signedBy()}`);
  };
  const agreed = async (line: string, who: Member[]) => {
    const lines: string[] = [];
    for (const one of who) {
      await until(`${one.name}'s session`, async () => existsSync(join(one.folder, "session.json")), 300);
      const { stdout, error } = await type("gateway/src/member-main.ts", ["--dir", one.folder, "--approve", line, "--yes"]);
      check(!error, `${one.name} agrees: ${error}`);
      lines.push(stdout.split("\n").at(-1)!);
    }
    return lines;
  };
  const lineIn = (text: string) => /--approve (\S+)/.exec(text)![1]!;
  const file = join(dir, "ann.json");
  writeFileSync(file, JSON.stringify({ network: net, hub: hubId, operator, tokens: [xlm!.stellar], key: seed.toString("hex") }), { mode: 0o600 });
  const leave = async () => indented((await type("examples/leave.ts", [file, "--to", to])).stdout);
  const standing = async () => (await hub.standing({ operator })).result;
  await cashOut();

  say("\nOne of the four is gone for good");
  first[3].lose();
  await cashOut();
  const { number } = await standing();
  say("Somebody asks for a sign of life, with Ann's file");
  await leave();
  const asked = performance.now();
  const isAlive = until("the sign of life", async () => (await standing()).close_from == null, 600).then(() => seconds(asked));

  say("\nThe operator puts a new member in its place");
  const fifth = await member();
  const proposed = await change("propose", "--add", fifth.key, "--drop", first[3].key);
  check(!proposed.error, `it is proposed: ${proposed.error}`);
  indented(proposed.stdout);
  indented((await change("gather", ...await agreed(lineIn(proposed.stdout), [...first.slice(0, 3), fifth]))).stdout);
  await cashOut();

  say("\nThe new one is lost too, before its key counts, so another takes its place");
  fifth.lose();
  const sixth = await member();
  const refused = await change("propose", "--add", sixth.key, "--drop", first[3].key);
  check(/add --instead to begin again/.test(refused.error ?? ""), `it asks for --instead: ${refused.error}`);
  indented(refused.error!);
  const again = await change("propose", "--add", sixth.key, "--drop", first[3].key, "--instead");
  check(!again.error, `it is proposed: ${again.error}`);
  indented(again.stdout);
  const waits = performance.now();
  indented((await change("gather", ...await agreed(lineIn(again.stdout), [...first.slice(0, 3), sixth]))).stdout);
  await cashOut();
  say(`The operator gave the sign of life ${await isAlive} after it was asked`);
  check((await standing()).number > number, "the operator has posted results");
  const { from: counts } = (await hub.signer_change({ operator })).result!;
  await until("the new key's ledger", async () => (await ledger()) >= counts!, 3000);
  await isReady(sixth);
  say(`Ledger ${await ledger()}, ${((performance.now() - waits) / 60_000).toFixed(1)} minutes later. ${sixth.name} has run every block since the session began`);
  const off = performance.now();
  const ended = once(gateway, "exit");
  gateway.kill("SIGTERM");
  await ended;
  const finished = await change("finish");
  check(!finished.error, `it finishes: ${finished.error}`);
  indented(finished.stdout);
  gateway = open();
  await isOpen(gateway);
  council = [first[0], first[1], first[2], sixth];
  const { signers, threshold } = await present();
  check(council.every(({ key }, i) => Keypair.fromPublicKey(key).rawPublicKey().every((b, n) => signers[i + 1]![n] === b)) && threshold === 4, "the hub has the new council");
  say(`The session was away for ${seconds(off)}. It goes on with members 1, 2, 3 and 6, and the hub still wants 4 signatures`);
  await until("the new one to sign", async () => (await sixth.look()).signs, 300);
  await cashOut();

  say("\nAnother is gone for good. Now nobody can do without the new one");
  first[0].lose();
  await cashOut();

  say("\nA second one is gone before the first is replaced");
  first[1].lose();
  const log = join(dir, "gateway.log");
  const before = readFileSync(log, "utf8").length;
  await flyby.withdraw(wallet, money, to, 5n * TOKEN);
  const why = await until("the refusal", async () => /Only \d of \d signatures[^"]*/.exec(readFileSync(log, "utf8").slice(before))?.[0], 300);
  await sleep(60_000);
  check((await paid()) === total, "nothing more is paid");
  say(`Ann asks for 5 XLM more. A minute later nothing is paid. The gateway's log: ${why.slice(0, 200)}`);
  const seventh = await member();
  const late = await change("propose", "--add", seventh.key, "--drop", first[0].key);
  check(!late.error, `it is proposed: ${late.error}`);
  const tried = await change("gather", ...await agreed(lineIn(late.stdout), [first[2], sixth, seventh]));
  indented(tried.stdout);
  check(/^To announce it, 1 more/.test(tried.stdout) && (await hub.signer_change({ operator })).result!.from == null, "the hub has announced nothing");

  say("\nThe operator can't give a sign of life either, so everybody leaves");
  await leave();
  const { close_from } = await standing();
  await until("the end of the wait", async () => (await ledger()) >= close_from!, 3000);
  await leave();
  check((await standing()).closed && (await hub.account({ operator, token: xlm!.stellar, player })).result.paid === 100n * TOKEN, "she has all that she brought in");
  say(`Ann has got ${total / TOKEN} XLM from the session and ${100n - total / TOKEN} from the hub: all 100, with those that the session couldn't pay any more`);
  killAll();
  await until("all to end", async () => !running.size);
  remove(dir);
  process.exit();
}
