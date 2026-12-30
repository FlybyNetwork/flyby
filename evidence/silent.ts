// People play on a session, its operator goes silent for good, and everybody leaves with what the last results count for them.
// Usage: node evidence/silent.ts <new folder> [--short], and the same without --short once more when the wait is over.
// The first run takes about seven minutes on Stellar testnet, with a hub and an operator of its own. It ends by killing the operator and
// asking it for a sign of life. The wait is 17,280 ledgers, about a day, or 5 with --short. The folder has the players' keys, so keep it.
// It needs the engine, which `npm start` installs, and two free ports: 9875 and 9876.

import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs, promisify } from "node:util";
import { Keypair, scValToNative } from "@stellar/stellar-sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { clientOptions, engineAddress, friendbot, gas, openFlyby, openHub, run, TOKEN, uploadCode, type Wallet } from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { Client as Hub } from "@flyby/sdk/bindings/stellar/hub/index.js";
import "../apps/pretend.ts";
import { Coinflip, coinflip } from "../apps/coinflip/src/coinflip.ts";
import { hex } from "../apps/coinflip/src/flipper.ts";
import { past } from "../apps/past.ts";
import { Secrets } from "../apps/secrets.ts";
import { engine } from "../gateway/src/node.ts";
import { quickHub } from "../gateway/test/quick.ts";
import { check, family, link, net, say, server, until } from "./testnet.ts";

interface Player {
  name: string;
  /** Their account on Stellar. */
  account: string;
  secret: string;
  /** On the session. */
  address: string;
  brought: bigint;
  /** What they had there when the operator was killed. */
  had: bigint;
}
interface State {
  hub: string;
  operator: number;
  token: string;
  coin: string;
  since: number;
  opens: number;
  players: Player[];
}

const { positionals: [given], values } = parseArgs({ allowPositionals: true, options: { short: { type: "boolean", default: false } } });
if (!given) throw new Error("Name a folder: node evidence/silent.ts <folder> [--short]");
const folder = resolve(given);
const root = join(import.meta.dirname, "..");
const file = join(folder, "keys.json");
const xlm = (amount: bigint) => `${Number(amount) / Number(TOKEN)} XLM`;
const signed = (amount: bigint) => `${amount > 0n ? "+" : ""}${xlm(amount)}`;
const now = () => new Date().toISOString().slice(0, 19).replace("T", " ");
const kept = (_: string, value: unknown) => (typeof value === "bigint" ? { n: String(value) } : value);
const back = (_: string, value: any) => (typeof value?.n === "string" ? BigInt(value.n) : value);
const table = (rows: string[][]) => {
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((row) => row[i]!.length)));
  for (const row of rows) say(row.map((cell, i) => cell.padEnd(widths[i]!)).join("  ").trimEnd());
};

/** The newest transaction in which the hub said this, of a player if one is named. */
const said = async (state: Pick<State, "hub" | "since">, name: string, player?: string) => until(name, async () => {
  const { events } = await server.getEvents({ startLedger: state.since, filters: [{ type: "contract", contractIds: [state.hub] }], limit: 10_000 });
  return events.findLast(({ topic, value }) => {
    const about = scValToNative(value);
    return scValToNative(topic[0]!) === name && (!player || (about.player && toBase58(new Uint8Array(about.player) as ContractAddress) === player));
  })?.txHash;
});

/** What a player runs, with the file that "Your money" saves in an app. */
async function leave({ name, account }: Player) {
  say(`$ npm run leave -- ${name}/key.json --to ${account}`);
  const { stdout } = await promisify(execFile)("npm", ["run", "--silent", "leave", "--", join(folder, name, "key.json"), "--to", account], { cwd: root });
  say(stdout.trim());
}

const countedOf = async (state: State) => {
  const hub = openHub(net, state.hub);
  return (player: string) => until("the hub", async () =>
    (await hub.account({ operator: state.operator, token: state.token, player: Buffer.from(engineAddress(player)) })).result);
};

async function play() {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const people = ["ann", "ben", "cem"].map((name) => ({ name, key: Keypair.random(), seed: randomBytes(32) }));
  await Promise.all(people.map(({ key }) => friendbot(net, key.publicKey())));
  const built = quickHub();
  const code = values.short ? built.quick : built.real;
  const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const first = people[0]!.key;
  const wasmHash = await uploadCode(net, first, code);
  const { sequence: since } = await server.getLatestLedger();
  const hubId = (await (await Hub.deploy({ ...clientOptions(net, first), wasmHash })).signAndSend()).result.options.contractId;

  const [port, log] = [9875, openSync(join(folder, "gateway.log"), "w")];
  const gateway = spawn(process.execPath, ["gateway/src/main.ts", "--network", "testnet", "--dir", join(folder, "session"), "--hub", hubId, "--port", String(port)], {
    cwd: root, stdio: ["ignore", log, log],
  });
  /** No goodbye, as when the power goes. */
  const kill = () => {
    const all = gateway.exitCode === null && gateway.signalCode === null ? family(gateway.pid!) : [];
    for (const pid of all) process.kill(pid, "SIGKILL");
    return all;
  };
  process.once("exit", kill);
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => process.exit(1));
  const url = `http://127.0.0.1:${port}`;
  await until("the session", async () => {
    if (gateway.exitCode !== null) {
      console.error(readFileSync(join(folder, "gateway.log"), "utf8").slice(-2000));
      process.exit(1);
    }
    return (await fetch(`${url}/status`)).ok;
  }, 900);
  const flyby = await openFlyby(url);
  const { operator, tokens } = flyby.status;
  const token = tokens.find(({ symbol }) => symbol === "XLM")!;
  const money = engineAddress(token.engine);
  say(`${now()} UTC, Stellar testnet`);
  say(await engine());
  say(`Hub ${hubId}, new. SHA-256 of its code: ${sha(code)}`);
  say(values.short
    ? `That is contracts/stellar/flyby_hub.wasm with one number changed: the source has "const DAY: u32 = 17_280;", and here it's 5 ledgers.\nSo the wait is half a minute and not a day. As built, its SHA-256 is ${sha(built.real)}.`
    : "That is contracts/stellar/flyby_hub.wasm as built, so the wait is 17,280 ledgers, about a day.");
  say(`Operator ${operator}, whose gateway and engine run only for this`);

  const out = join(folder, "app.json");
  await promisify(execFile)(process.execPath, ["deploy.ts", "--gateway", url, "--dir", join(folder, "coin"), "--out", out], { cwd: join(root, "apps/coinflip") });
  const coin = engineAddress(JSON.parse(readFileSync(out, "utf8")).app);
  const { look, flip } = Coinflip.v0_1;
  const { LandEvent } = coinflip.v0_1;
  const at = { client: flyby.client, address: coin };
  const looked = (wallet: Wallet) => look.view({ ...at, args: { player: wallet.account.address, stakes: [5n * TOKEN] } }).then((r) => r.value);
  await until("the coin", async () => (await looked(flyby.wallet(people[0]!.seed))).is_open);

  const state: State = { hub: hubId, operator, token: token.stellar, coin: toBase58(coin), since, opens: 0, players: [] };
  say("\nEach brings XLM from an account on Stellar");
  const wallets: Wallet[] = [];
  for (const [i, { name, key, seed }] of people.entries()) {
    const wallet = flyby.wallet(seed);
    wallets.push(wallet);
    const address = toBase58(wallet.account.address);
    const brought = [100n, 100n, 40n][i]! * TOKEN;
    await flyby.faucet(wallet.account.address);
    await flyby.deposit(key, token.stellar, wallet.account.address, brought);
    await until("the credit", async () => (await flyby.balance(money, wallet.account.address)) === brought);
    mkdirSync(join(folder, name), { mode: 0o700 });
    writeFileSync(join(folder, name, "key.json"), JSON.stringify({ app: "coinflip", network: net, hub: hubId, operator, tokens: [token.stellar], key: seed.toString("hex") }), { mode: 0o600 });
    state.players.push({ name, account: key.publicKey(), secret: key.secret(), address, brought, had: brought });
    say(`${name}  ${xlm(brought)}\n${link(await said(state, "deposited", address))}`);
  }
  const [ann, ben] = wallets as [Wallet, Wallet, Wallet];
  const secrets = new Map<Wallet, Secrets>();
  for (const wallet of [ann, ben]) {
    await run(wallet, ERC20.v0_1.adjustAllowance.invocation(money, gas(), { spender: coin, difference: 1000n * TOKEN }));
    const own = new Secrets(flyby, coin, `silent-${secrets.size}`);
    await own.readKey();
    secrets.set(wallet, own);
  }
  const put = async (wallet: Wallet, heads: boolean, stake: bigint, waits: boolean) => {
    const hash = await secrets.get(wallet)!.make();
    await run(wallet, flip.invocation(coin, gas(), { heads, stake, hash, waits }), flip);
    return hex(hash);
  };
  /** One flip for 5 XLM each, Ann on heads and Ben on tails. */
  const toss = async () => {
    await put(ben, false, 5n * TOKEN, true);
    await until("Ben's stake", async () => (await looked(ann)).seats.length === 1, 60, 100);
    const hers = await put(ann, true, 5n * TOKEN, false);
    const { tag } = await until("the toss", async () => (await looked(ann)).flip, 60, 100);
    for (const wallet of [ann, ben]) await secrets.get(wallet)!.open(tag, (...call) => run(wallet, ...call));
    const isIt = ({ flip }: { flip: { player: { hash: Uint8Array } } }) => hex(flip.player.hash) === hers;
    const { heads } = await until("the landing", async () =>
      (await past(flyby.client, [LandEvent.filter({ addresses: [coin] })], (e) => LandEvent.decode(e)?.fields, (some) => some.some(isIt))).find(isIt), 90, 200);
    check(heads !== null, "the coin landed");
    return heads ? "ann" : "ben";
  };
  /** What each has on the session, an open stake of Ann's included. */
  const having = async (open: bigint) => {
    const all = await Promise.all(wallets.map(({ account }) => flyby.balance(money, account.address)));
    all[0]! += open;
    return all;
  };
  const OPEN = 10n * TOKEN;

  say("\nCoin flip on the session: Ann and Ben against each other for 5 XLM each. Cem never plays");
  const before: string[] = [];
  for (let i = 0; i < 5; i++) before.push(await toss());
  say(`Five flips, won by ${before.join(", ")}`);
  await put(ann, false, OPEN, true);
  await until("Ann's stake", async () => (await flyby.balance(money, coin)) === OPEN);
  say(`Then Ann puts ${xlm(OPEN)} on a flip that nobody takes. It stays in the game's contract, which names her for it`);
  const then = await having(OPEN);
  const counted = await countedOf(state);
  await until("the results", async () => {
    const all = await Promise.all(state.players.map(({ address }) => counted(address)));
    return all.every(({ deposited, result }, i) => deposited + result === then[i]);
  }, 700, 2000);
  const posted = Date.now();
  say(`${now()} UTC  The operator has posted the results, as it does every five minutes`);
  say(link(await said(state, "results_posted")));
  const after: string[] = [];
  for (let i = 0; i < 3; i++) after.push(await toss());
  say(`Three more flips after that, won by ${after.join(", ")}`);
  const end = await having(OPEN);
  for (const [i, player] of state.players.entries()) player.had = end[i]!;

  const killed = kill();
  await until("the end of the operator", async () => !killed.some((pid) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  }), 20);
  await fetch(`${url}/status`).then(() => check(false, "the session is gone"), () => {});
  say(`\n${now()} UTC  The operator's gateway and engine are killed for good (processes ${killed.join(", ")}), ${Math.round((Date.now() - posted) / 1000)} seconds after the results`);
  const last = await Promise.all(state.players.map(({ address }) => counted(address)));
  for (const [i, { deposited, result }] of last.entries()) check(deposited + result === then[i], "the hub still says what the last results said");
  save(state);

  say("\nCem asks the operator for a sign of life");
  await leave(state.players[2]!);
  say(link(await said(state, "closing_requested")));
  state.opens = (await openHub(net, hubId).standing({ operator })).result.close_from!;
  save(state);
  return state;
}

const save = (state: State) => writeFileSync(file, JSON.stringify(state, kept), { mode: 0o600 });

async function takeOut(state: State) {
  const { hub: hubId, operator, token, players } = state;
  const { sequence } = await server.getLatestLedger();
  if (sequence < state.opens) {
    console.error(`It can be closed from ledger ${state.opens} on. Stellar is at ${sequence}`);
    process.exit(1);
  }
  // Stellar's server looks through only so many ledgers at once.
  state.since = sequence;
  const hub = openHub(net, hubId);
  const counted = await countedOf(state);
  const was = await Promise.all(players.map(({ address }) => counted(address)));
  check(was.every(({ paid }) => !paid), "nobody has been paid yet");
  say(`\n${now()} UTC, ledger ${sequence}. The operator has said nothing, and could be closed from ledger ${state.opens} on`);
  for (const [i, player] of players.entries()) {
    await leave(player);
    if (!i) say(`This closed the operator\n${link(await said(state, "operator_closed"))}\nand paid ${player.name}`);
    say(link(await said(state, "player_left", player.address)));
  }
  const is = await Promise.all(players.map(({ address }) => counted(address)));
  say("");
  table([
    ["", "Brought in", "Last results", "Got", "On the session at the end", "Not counted"],
    ...players.map(({ name, brought, had }, i) => {
      const { result, paid } = is[i]!;
      check(paid === brought + result, "each got what they brought in and the last results");
      return [name, xlm(brought), signed(result), xlm(paid), xlm(had), signed(had - paid)];
    }),
  ]);
  const sum = (all: bigint[]) => all.reduce((a, b) => a + b, 0n);
  const { deposited, paid } = (await hub.pool({ operator, token })).result;
  const theirs = sum(players.map((p) => p.brought));
  check(sum(is.map(({ result }) => result)) === 0n && paid === theirs && sum(is.map((one) => one.paid)) === theirs, "the sums add up");
  say(`Together they brought in ${xlm(theirs)}, and the hub has paid ${xlm(paid)} in all. What one won is what the other lost.`);
  say(`The other ${xlm(deposited - paid)} in the hub are the operator's own, which it brought in for its faucet.`);
  say("What isn't counted is what they won or lost after the last results.");
  say("\nThe first of them tries once more");
  await leave(players[0]!);
}

if (existsSync(file)) await takeOut(JSON.parse(readFileSync(file, "utf8"), back));
else {
  const { opens } = await play();
  say(`It can be closed from ledger ${opens} on`);
}
process.exit();
