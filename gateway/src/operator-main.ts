// Does what only an operator's owner may. The gateway may run meanwhile.
// Usage: npm run operator -- <what> [--network testnet|local] [--dir data/testnet | --hub C… --operator 1] [--key owner.json]
//        [--rpc https://…]
//   show                    who owns it, its limits, and whether it is closed
//   pause <hours>           no deposits and no cash-outs, for up to 72 hours. Nothing ends it early
//   limit XLM=<a day>       the most of a token that is paid out in a day
//   cap XLM=<most>          the most of a token that the hub may hold for the session. Zero takes no more deposits
//   url <https://…>         where the session answers
//   app-records <a day>     the most records that each app may bring in a day
//   new-key <file>          makes a key for a new owner, to be kept away from the server
//   hand-over <G…>          offers the operator to a new owner
//   accept --key <file>     takes it, as that owner
//   sender <G…>             the only account that may send commits from now on
//   rest XLM[=<some>] --from <contract> [--to <G…>]   once the operator is closed: what the hub still counts for a contract of the
//                           session by the last results, and pays it out. A player with a key takes theirs at /leave/
//   before-going-back       with the gateway stopped: lets an earlier version of it go on in this folder

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { engineAddress, NETWORKS, openHub, openRpc, TOKEN } from "@flyby/sdk";
import { goBack, ledgerOf } from "./backup.ts";
import { asOwner } from "./operator.ts";
import { checkOptions, takesOnly } from "./options.ts";
import { hubCalls, lacksCall } from "./stellar.ts";
import { load, save } from "./text.ts";

const { values, tokens, positionals: [what, given] } = parseArgs({
  tokens: true,
  allowPositionals: true,
  options: {
    network: { type: "string", default: "testnet" },
    dir: { type: "string" },
    rpc: { type: "string" },
    hub: { type: "string" },
    operator: { type: "string" },
    key: { type: "string" },
    from: { type: "string" },
    to: { type: "string" },
  },
});
/** npm starts this in the gateway's folder, and a file is named from where the operator is. */
const named = (path: string) => resolve(process.env.INIT_CWD ?? ".", path);
const LEDGERS_AN_HOUR = 720;
const COMMON = ["network", "dir", "rpc"];
const ITS = [...COMMON, "hub", "operator"];
/** The options of each command. All others take the owner's key too. */
const TAKES: Record<string, string[]> = { "new-key": [], "before-going-back": COMMON, show: ITS, rest: [...ITS, "from", "to"] };

function need<T>(value: T | undefined | false | null | "", why: string): T {
  if (!value) throw new Error(why);
  return value;
}
const whole = (text: string | undefined, why: string) => Number(need(/^\d{1,9}$/.test(text ?? "") && text, why));
const account = (text: string | undefined) => need(StrKey.isValidEd25519PublicKey(text ?? "") && text, `Name an account as G…, not ${text}`);

async function main() {
  checkOptions(tokens);
  takesOnly(tokens, ["show", "accept", "before-going-back"].includes(what!) ? 1 : 2, TAKES[what!] ?? [...ITS, "key"]);
  if (what === "new-key") {
    const file = named(need(given, "Name the file for the new key"));
    if (existsSync(file)) throw new Error(`${file} is there already`);
    const key = Keypair.random();
    save(file, { owner: Buffer.from(key.rawSecretKey()).toString("hex") });
    return `${file} has the key of ${key.publicKey()}. Keep it away from the server, with a copy. Nobody can replace it`;
  }
  const { network } = values;
  if (network !== "local" && network !== "testnet") throw new Error(`Unknown network ${network}`);
  const net = { ...NETWORKS[network], ...(values.rpc && { rpcUrl: values.rpc }) };
  const dir = values.dir ? named(values.dir) : join("data", network);
  if (what === "before-going-back") return `An earlier version can go on in ${dir} now. ${await goBack(dir, ledgerOf(openRpc(net)))} commits wait for Stellar in it`;
  const session = join(dir, "session.json");
  const saved: { hub: string; operator: number; tokens: { symbol: string; stellar: string }[]; council?: object } | undefined = existsSync(session) ? load(session) : undefined;
  const contractId = need(values.hub ?? saved?.hub, `There is no ${session}. Name the session's folder with --dir, or --hub and --operator`);
  const operator = values.operator ? whole(values.operator, "Give --operator its number") : need(saved?.operator, "Give the operator's number with --operator");
  const reader = openHub(net, contractId);
  const token = (symbol: string) => need(saved?.tokens.find((t) => t.symbol === symbol)?.stellar ?? (StrKey.isValidContract(symbol) && symbol), `This session has no ${symbol}`);
  const amount = () => {
    const [, symbol, most] = need(/^([A-Z0-9]+)=(\d{1,15})$/.exec(given ?? ""), `Write it as XLM=5000, not ${given}`);
    return { symbol: symbol!, most: BigInt(most!) };
  };
  const isHere = saved?.hub === contractId && saved.operator === operator;
  if (what === "limit" || what === "cap") {
    const { symbol, most } = amount(), address = token(symbol);
    // Deposits of any token may be turned away.
    const isShut = what === "cap" && !most;
    const why = isShut ? ". If it hasn't, a limit of 0 stops none of its deposits" : what === "cap" ? ". Whatever is deposited of a token that the session doesn't know stays on the hub until the operator is closed" : "";
    if (isHere && !saved.tokens.some((t) => t.stellar === address)) {
      if (!isShut) throw new Error(`This session has no token ${symbol}${why}`);
      console.warn(`This session has no token ${symbol}, so a limit of 0 stops none of its deposits`);
    }
    if (!isHere) {
      // Only a hint: a session that began with a limit of zero has a token of which the hub knows nothing yet.
      const pool = await reader.pool({ operator, token: address }).then((r) => r.result).catch(() => undefined);
      if (!pool) console.warn(`Couldn't ask the hub whether the session has the token ${symbol}${why}`);
      else if (!pool.cap && !pool.deposited) console.warn(`Whether the session has the token ${symbol} can't be checked from here, only in its folder${why}`);
    }
  }

  if (what === "show") {
    const [{ owner }, next, sender, paused, records, { sequence }, standing] = await Promise.all([
      reader.operator({ operator }).then((r) => r.result.unwrap()),
      reader.next_owner({ operator }).then((r) => r.result),
      reader.sender({ operator }).then((r) => r.result.unwrap()),
      reader.paused({ operator }).then((r) => r.result),
      reader.app_records({ operator }).then((r) => r.result),
      openRpc(net).getLatestLedger(),
      reader.standing({ operator }).then((r) => r.result).catch((e) => {
        if (!lacksCall(e)) throw e;
      }),
    ]);
    if (standing?.closed) return `Owner: ${owner}\nClosed for good. Nobody can open it again, and its players leave by themselves`;
    const limits = await Promise.all((saved?.tokens ?? []).map(async ({ symbol, stellar }) => {
      const limit = (await reader.limit({ operator, token: stellar })).result;
      if (!limit) return `${symbol}: no limit a day`;
      const { most, next, next_from } = limit;
      const say = (n: bigint) => (n > 10n ** 30n ? "no limit" : `${n / TOKEN} a day`);
      return `${symbol}: ${say(sequence >= next_from ? next : most)}${sequence < next_from ? `, and ${say(next)} from ledger ${next_from}` : ""}`;
    }));
    return [
      `Owner: ${owner}${next ? `, offered to ${next}` : ""}`,
      `Commits are sent by: ${sender}`,
      paused && sequence < paused.until ? `Paused until ledger ${paused.until}, in about ${Math.ceil((paused.until - sequence) / LEDGERS_AN_HOUR)} hours` : "Not paused",
      ...(standing?.close_from != null ? [`Somebody asked for a sign of life. Unless the gateway posts one, anyone can close it for good from ledger ${standing.close_from}`] : []),
      ...limits,
      `Records of each app: ${records === undefined ? "no limit a day" : `${records} a day`}`,
    ].join("\n");
  }

  if (what === "rest") {
    const [, symbol, some] = need(/^([A-Z0-9]+)(?:=(\d{1,15}))?$/.exec(given ?? ""), `Write it as XLM or XLM=25, not ${given}`);
    const player = Buffer.from(engineAddress(need(values.from, "Name the contract with --from")));
    if (!(await reader.standing({ operator })).result.closed) throw new Error("The operator isn't closed, so its session pays by itself");
    const { deposited, result, paid } = (await reader.account({ operator, token: token(symbol!), player })).result;
    const due = deposited + result - paid;
    const say = (n: bigint) => `${Number(n) / Number(TOKEN)} ${symbol}`;
    if (!values.to) return `The hub counts ${say(due)} for it`;
    if (saved?.council) throw new Error("A council signs only what its members saw in the session, so it can't pay this out");
    const [to, amount] = [account(values.to), some ? BigInt(some) * TOKEN : due];
    if (amount <= 0n || amount > due) throw new Error(`The hub counts only ${say(due)} for it`);
    const [signer, payer] = (["signer", "payer"] as const).map((name) => Keypair.fromRawEd25519Seed(Buffer.from((load(join(dir, "keys.json")) as Record<string, string>)[name]!, "hex"))) as [Keypair, Keypair];
    const calls = hubCalls({ stellar: openRpc(net), hub: reader, operator, owner: payer, payer, signer });
    const before = (await reader.paid({ operator, token: token(symbol!), player, to })).result;
    const done = await calls.cashOut({ token: token(symbol!), player, to, amount, total: before + amount });
    return `${say(done.paid)} went to ${to}`;
  }

  const file = values.key ? named(values.key) : join(dir, "keys.json");
  const { owner: seed } = load(file) as { owner: string };
  const key = Keypair.fromRawEd25519Seed(Buffer.from(seed, "hex"));
  const isAccepting = what === "accept";
  const owner = isAccepting ? (await reader.next_owner({ operator })).result : (await reader.operator({ operator })).result.unwrap().owner;
  if (owner !== key.publicKey()) {
    throw new Error(isAccepting ? `The operator was offered to ${owner ?? "nobody"}, and ${file} has the key of ${key.publicKey()}` : `The operator belongs to ${owner}, and ${file} has the key of ${key.publicKey()}. Name the owner's with --key`);
  }
  const send = async <T>(call: (hub: ReturnType<typeof openHub>) => Parameters<Awaited<ReturnType<typeof asOwner>>["send"]>[0]) => {
    const signed = await asOwner(net, contractId, key);
    return (await signed.send(call(signed.hub))) as T;
  };
  switch (what) {
    case "pause": {
      const hours = whole(given, "For how many hours? 72 at most");
      const until = await send<number>((hub) => hub.pause({ operator, ledgers: hours * LEDGERS_AN_HOUR }));
      const { sequence } = await openRpc(net).getLatestLedger();
      return `No deposits and no cash-outs until ledger ${until}, in about ${Math.round((until - sequence) / LEDGERS_AN_HOUR)} hours. Then they go on by themselves`;
    }
    case "limit": {
      const { symbol, most } = amount();
      const from = await send<number>((hub) => hub.set_limit({ operator, token: token(symbol), most: most * TOKEN }));
      const { sequence } = await openRpc(net).getLatestLedger();
      return `At most ${most} ${symbol} a day, or a tenth of what the hub holds of it if that is more. ${from > sequence + 10 ? `It is more than before, so it counts from ledger ${from}, in about a day` : "It counts from now"}`;
    }
    case "cap": {
      const { symbol, most } = amount();
      await send((hub) => hub.set_cap({ operator, token: token(symbol), cap: most * TOKEN }));
      return `The hub may hold ${most} ${symbol} for this session`;
    }
    case "url":
      await send((hub) => hub.set_url({ operator, url: need(given, "Name the address") }));
      return `The hub says that the session answers at ${given}`;
    case "app-records": {
      const most = whole(given, "How many records may each app bring in a day?");
      await send((hub) => hub.set_app_records({ operator, most }));
      return `Each app may bring ${most} records a day`;
    }
    case "hand-over": {
      const to = account(given);
      await send((hub) => hub.offer_owner({ operator, to }));
      return `Offered to ${to}. Nothing changes until that one takes it: npm run operator -- accept --key <its file>`;
    }
    case "accept":
      await send((hub) => hub.accept_owner({ operator }));
      return `The operator belongs to ${key.publicKey()} now. The account that sent the commits goes on, so the gateway needs nothing new`;
    case "sender": {
      const sender = account(given);
      await send((hub) => hub.set_sender({ operator, sender }));
      return `Only ${sender} may send commits now`;
    }
    default:
      throw new Error("Say what to do: show, pause, limit, cap, url, app-records, new-key, hand-over, accept, sender, rest or before-going-back. The top of gateway/src/operator-main.ts explains each");
  }
}

main().then(console.log, (e) => {
  console.error(lacksCall(e) ? "This session's hub is from before owners could do this, and can't learn it" : e instanceof Error ? e.message : e);
  process.exitCode = 1;
});
