import { createHmac, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { Asset, contract, hash, Keypair, type rpc, scValToNative, StrKey, Transaction } from "@stellar/stellar-sdk";
import { type ContractAddress, Ed25519Signer, toBase58 } from "@thruputchain/client";
import type { FixedBytes } from "@thruputchain/client/contract";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import { Client as Hub } from "@flyby/sdk/bindings/stellar/hub/index.js";
import { Unknown, whatCame } from "./absence.ts";
import { type BridgeEvent, heardUpTo, MOST_OUT, type Progress, remembered, startBridge } from "./bridge.ts";
import {
  bytes32,
  type Client,
  clientOptions,
  connect,
  deploy,
  engineAddress,
  friendbot,
  fund,
  gas,
  lasting,
  NETWORKS,
  openHub,
  openRpc,
  openWallet,
  refill,
  run,
  type StellarNetwork,
  toEngine,
  TOKEN,
  validatorsOf,
  type Wallet,
} from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { FlybyKeys } from "@flyby/sdk/bindings/flyby_keys.ts";
import { FlybyRandom } from "@flyby/sdk/bindings/flyby_random.ts";
import { engineCode, sessionCode } from "./artifacts.ts";
import { ledgerClock } from "./clock.ts";
import type { Line } from "./line.ts";
import { type Council, isCouncil, meetCouncil, place } from "./council.ts";
import { Journal } from "./journal.ts";
import { FIRST_KEY, holdFolder, KEEPS_ALL, newestState, startNode } from "./node.ts";
import { startNewest } from "./newest.ts";
import { AnotherCopy, askNumbers, Numbers, numbersIn, numbersOf } from "./numbers.ts";
import { Packs } from "./packs.ts";
import { hasTable, Payments, timesWritten } from "./payments.ts";
import { openBooks } from "./results.ts";
import { checkCaps, DOLLAR } from "./options.ts";
import { startSaver } from "./saver.ts";
import { type Owed, startServices } from "./services.ts";
import { came, startStock } from "./stock.ts";
import { Memos } from "./memos.ts";
import { assetContract, hubCalls, isThere, lacksCall, land, letsLeave, newSigners, payRent, Refused, tellRandomKey, uploadCode } from "./stellar.ts";
import { GAP_MS } from "./pace.ts";
import { startProver } from "./prover.ts";
import { kept, load, replaceAside, save, toText } from "./text.ts";
import { Turns } from "./turns.ts";
import { hasAll, type InFile, Waiting, type Waits } from "./waiting.ts";
import { answered } from "./within.ts";

const CLOSED = "This session's operator was closed on Stellar, as nothing came from it for a day after somebody asked. So the session is over, and players take out what the hub counts for them at https://flyby.network/leave/. Start a new one in another folder. See https://flyby.network/docs/operator/#closed";
/** Most of a token the hub will hold for this operator. */
const CAP = 1_000_000n * TOKEN;
/** All the XLM there is. On a test network it is worth nothing, and the faucet brings more of it for as long as people come. */
const ALL_XLM = 100_000_000_000n * TOKEN;
/** What the faucet keeps, and what it gives each time. */
const STOCK = 1_000_000n * TOKEN;
const GIFT = 1000n * TOKEN;
const XLM_STOCK = 9000n * TOKEN;
/** A new session lets people in once the faucet has this much XLM. */
const XLM_ENOUGH = (3n * XLM_STOCK) / 2n;
/** And meanwhile it goes on ordering up to this: a player of the exchange gets 1,000. */
const XLM_FULL = 20n * XLM_STOCK;
/** In larger orders then, as commits wait for each. */
const XLM_MOST = 5n * XLM_STOCK;
/** With this much a session without a limit orders no more. */
export const XLM_LOW = (XLM_FULL * 3n) / 4n;
/** How long an order may take to land, as the other token's waits for it. */
const ORDER_SECONDS = 60;
/** How long another Stellar server may take to show new signing keys. */
const BEHIND_MS = 10_000;
/** And how long the engine may take to say what the faucet has, while commits wait. */
const ANSWER_MS = 10_000;
/** What each of our engine contracts is given to pay for its storage. Strangers can use
 * it up, at about 800 entries a token, and a deposit waits while there is none; this is
 * more than the engine could write between two top-ups. */
const STORAGE = 1_000_000n * TOKEN;
/** Too little to store anything of note. The engine refuses a transfer from an account with about 5, and anyone can send it some. */
const FIRST_LEFT = 10n * TOKEN;

/** In the order `status.feeds` lists them, which apps may rely on. */
export const FEEDS: readonly string[] = ["BTC/USD", "XLM/USD"];

export interface SessionOptions {
  /** Keys, addresses and the engine's chain live here; reusing it resumes the session. */
  dir: string;
  stellar: StellarNetwork;
  /** An existing hub; without one a new hub is deployed. */
  hub?: string;
  port: number;
  blockMs: number;
  /** Where the members of the council answer, and how many must sign with the operator
   * among them. What the session was set up with, or the hub's keys were changed to since. */
  council?: { urls: string[]; threshold: number };
  /** Where members call that have no address. */
  line?: Line;
  /** Names of feeds to have besides our own. New ones are added to a session that runs already. */
  feeds?: string[];
  /** Where everyone can reach the gateway, which the hub then tells whoever looks for a record. */
  url?: string;
  /** The most of each token that the hub may hold for this session, by symbol. Kept until another is given. */
  caps?: Map<string, bigint>;
  /** Goes on from this number of the owner's account, which something other than this folder used. */
  takeOver?: bigint;
  /** For how many hours of running it keeps each block. Without it, for as long as the session lasts. */
  keepHours?: number;
  /** Take no more deposits until `caps` sets a limit again. All else goes on, so that everyone can leave. */
  closing?: boolean;
  /** The most stroops that one app's commits may cost in a day, and the most payouts that one holder gets. */
  appFees?: bigint;
  cashOuts?: number;
  /** Pay nobody before `hold(false)`, when someone has seen that Stellar holds what is owed. */
  holdFirst?: boolean;
  /** While its disk or memory is nearly full, timers and random values wait and records go back: what they call may store more. */
  isFull?: () => boolean;
  /** While little is left of them, apps' timers and random values get less of it. */
  isLow?: () => boolean;
  /** Once the engine runs, and before anything more is stored in it. */
  onEngine?: () => Promise<void>;
  report: (event: BridgeEvent) => void;
  onError: (error: unknown) => void;
  /** The engine or the keeper of signatures stopped by itself, and the session with it. */
  onExit?: (log: string) => void;
  /** The operator was closed on the hub, so the session has to stop. */
  onClosed?: (why: string) => void;
}

export interface Saved {
  /** What its contracts were made from. */
  code?: string;
  hub: string;
  operator: number;
  council?: Council;
  port: string;
  feeds: { name: string; engine: string }[];
  tasks: string;
  random: string;
  keys: string;
  tokens: { symbol: string; stellar: string; engine: string }[];
  progress: Omit<Progress, keyof Waits> & InFile;
  owed: Owed;
  /** Set up, but nobody was let in yet, as the faucet waited for its first stock. */
  isNew?: boolean;
  /** Whether its limits on the hub are ours of today, or its operator's. */
  raised?: boolean;
  /** Whether it takes no more deposits, as it is about to end. */
  closing?: boolean;
  /** A block that the engine had made for good when this was written, as far as it had been read or later. */
  last?: { height: bigint; hash: Uint8Array };
  /** How often a withdrawal had been added to the payments by then, and the journal been written, and were on the disk. With less they are older copies. */
  written?: { payments: number; journal: number };
  /** Whether the hub took none of them any more after that. A limit there is then a later one of its owner's. */
  shut?: boolean;
  /** Whether the owner's account sends the next commit. An earlier version knows no other, and only so finds out that a copy it made is old. */
  isOwnersTurn?: boolean;
}

const JOURNAL = "journal.db";

/** Starts an engine, sets it up on first use, and links it to Stellar. */
export async function startSession(options: SessionOptions) {
  const { stellar: net } = options;
  if (options.caps) checkCaps(options.caps);
  // The node runs in this folder, so its paths cannot be relative.
  const dir = resolve(options.dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // First, so that of two started at once only one makes the keys.
  const letGo = holdFolder(dir);
  let keys: Keys;
  let node: Awaited<ReturnType<typeof startNode>>;
  let stellar: rpc.Server;
  let clock: ReturnType<typeof ledgerClock>;
  try {
    keys = loadKeys(dir);
    checkRecords(dir, [keys.owner, keys.payer].map((key) => key.publicKey()));
    // Those of a session that is gone, and that the new one owes nothing. Before there is a chain, or they would seem to be of this one.
    if (!existsSync(join(dir, "session.json"))) for (const file of Object.values(numbersIn(dir))) rmSync(file, { force: true });
    stellar = openRpc(net);
    clock = ledgerClock(await checkClock(stellar, options.onError));
    node = await startNode({ ...options, dir, operator: toBase58(keys.engine.publicKey.ed25519), networkHash: toBase58(randomBytes(32)) });
  } catch (e) {
    letGo();
    throw e;
  }
  try {
    if (options.keepHours && !node.forgets) throw new Error(KEEPS_ALL);
    await options.onEngine?.();
    const file = join(dir, "session.json");
    const isKnown = existsSync(file);
    const journal = new Journal(join(dir, JOURNAL), node.url, (why) => options.onExit?.(`It can keep no more signatures, so no call can be sent: ${why}`), isKnown ? (load(file) as Saved).written?.journal : undefined);
    const client = await connect(node.url, { fetch: journal.fetch });
    const wallet = openWallet(client, keys.engine, node.onDemand ? GAP_MS : options.blockMs || 10);
    if (node.hasFirstKey) await takeFirst(client, wallet.account.address);
    const numbersFile = numbersIn(dir).own;
    if (!isKnown) save(file, await setUp(options, keys, wallet, numbersFile));
    const saved: Saved = load(file);
    const tip = await checkChain(client, saved, dir);
    // Operators write them by hand too.
    for (const member of saved.council?.members ?? []) if (member.url) member.url = place(member.url);
    if (options.hub && options.hub !== saved.hub) {
      throw new Error(`${dir} already belongs to hub ${saved.hub}; use another folder`);
    }
    if (options.council && !saved.council) {
      throw new Error(`The session in ${dir} has no council, or none any more. Start it without --council and --threshold, or without COUNCIL for live/compose.yaml. A council from the start takes a new session, in another folder`);
    }
    if (options.council && !isCouncil(saved.council!, options.council)) {
      throw new Error(`${dir} has another council or threshold than --council and --threshold say. Start it without them, or without COUNCIL for live/compose.yaml, and it keeps its own. If a member moved, change its url in session.json`);
    }
    if (saved.code && saved.code !== sessionCode()) {
      options.onError(new Error("This session's own contracts were made from other code than is here, and stay as they are. If calls to them fail, go back to that code"));
    }
    if (isKnown) await findHub(stellar, saved.hub, dir, options.onError);
    // It would miss deposits, and records asked for or taken back, while the hub sent it more.
    const { oldestLedger } = await patiently(() => stellar.getHealth(), options.onError);
    const wasOff = !remembered(saved.progress, oldestLedger);
    const { operator } = saved;
    const hasResults = await patiently(() => letsLeave(stellar, saved.hub), options.onError);
    // Before the numbers, as a rest that was paid by hand has used one.
    if (hasResults && (await patiently(() => openHub(net, saved.hub).standing({ operator }), options.onError)).result.closed) throw new Error(CLOSED);
    const usedBy = async (key: Keypair) => BigInt((await stellar.getAccount(key.publicKey())).sequenceNumber());
    const used = await patiently(() => Promise.all([keys.owner, keys.payer].map(async (key) => [key.publicKey(), await usedBy(key)] as const)), options.onError);
    const channelNumbers = () => numbersOf(stellar, keys.channels.map((key) => key.publicKey()));
    // They tell of another copy too, so what Stellar has of them must be known.
    const made = await patiently(channelNumbers, options.onError);
    const all = [keys.owner, keys.payer, ...keys.channels].map((key) => key.publicKey());
    const accounts = { getTransaction: (hash: string) => stellar.getTransaction(hash), used: () => askNumbers(stellar, all) };
    const numbers = Numbers.open(dir, new Map(used), made, accounts, { account: keys.owner.publicKey(), takeOver: options.takeOver }, clock);
    /** An order takes a while, and one that is still on its way to Stellar must not hold up a stop. */
    let stopped = false;
    const hub = countedHub(net, saved.hub, keys.owner, async (tx) => {
      if (stopped) throw new Error("The session stopped before this was sent");
      await numbers.sending(tx);
    });
    await patiently(() => checkVersion(hub), options.onError, (e) => e instanceof WrongHub);
    const known = [keys.signer.publicKey(), ...(saved.council?.members ?? []).map((m) => m.key)];
    const isOurs = async () => {
      const { signers, threshold } = (await patiently(() => hub.operator({ operator }), options.onError)).result.unwrap();
      return signers.map((key) => StrKey.encodeEd25519PublicKey(key)).join() === known.join() && threshold === (saved.council?.threshold ?? 1);
    };
    if (!(await comesTrue(isOurs, BEHIND_MS))) {
      throw new Error(`The hub has other signing keys for this session than keys.json and session.json in ${dir}, so it would refuse all that is sent. See https://flyby.network/docs/operator/#new-keys`);
    }
    const waiting = new Waiting(paymentsFile(dir, saved));
    let waits = waiting.read(saved.progress);
    const missed = wasOff ? await whatCame({
      hub, operator, client, port: engineAddress(saved.port), progress: { ...saved.progress, ...waits }, patiently: (ask) => patiently(ask, options.onError, lacksCall),
      say: (why) => options.report({ kind: "note", why }),
    }).catch((e) => {
      if (!(e instanceof Unknown)) throw e;
      const from = saved.progress.cursor ? heardUpTo(saved.progress.cursor) + 1 : saved.progress.ledger;
      throw new Error(`This session was off for longer than ${net.rpcUrl} keeps events. ${e.message}. Start it once with --rpc and the address of a Stellar server that has the events from ledger ${from} on. Until then keep ${dir}: only its keys can pay out what the hub holds`, { cause: e });
    }) : undefined;
    if (missed) options.report({ kind: "note", why: `This session was off for longer than Stellar's servers keep events, and goes on from what the hub says: ${missed.events.length} things happened meanwhile` });
    const ours = keys.owner.publicKey();
    const isOwner = (await patiently(() => hub.operator({ operator }), options.onError)).result.unwrap().owner === ours;
    const sender = await patiently(async () => (await hub.sender({ operator })).result.unwrap(), options.onError, lacksCall).catch((e) => {
      if (!lacksCall(e)) throw e;
    });
    if (sender && sender !== ours) {
      options.onError(new Error(`The hub takes this session's commits only from ${sender}, so none of its own land. Its owner can change that: npm run operator -- sender ${ours}`));
    }
    const isElsewhere = !!options.url && (await patiently(() => hub.url({ operator }), options.onError)).result !== options.url;
    if (isElsewhere && !isOwner) {
      options.onError(new Error(`The hub says another address than ${options.url}, and only the operator's owner can change it: npm run operator -- url ${options.url} --key <the owner's file>`));
    } else if (isElsewhere) {
      // For a minute, as an order from before the start can still be on its way.
      await patiently(async () => (await (await hub.set_url({ operator, url: options.url! })).signAndSend()).result.unwrap(), options.onError, undefined, 8);
    }
    const onHub = await Promise.all(saved.tokens.map(async ({ stellar: token }) => (await patiently(() => hub.pool({ operator, token }), options.onError)).result.cap));
    const closing = isClosing(options, saved, onHub);
    // Before the limits, so that a start that fails between them still ends closed.
    if (closing && !saved.closing) {
      saved.closing = true;
      save(file, saved);
    }
    let isRaised = true;
    const caps = new Map<string, bigint>();
    for (const [i, { symbol, stellar: token }] of saved.tokens.entries()) {
      const asked = closing ? 0n : options.caps?.get(symbol);
      const cap = onHub[i]!;
      // On the hub, so that it counts for every program that would send a deposit.
      const wanted = asked ?? (saved.raised ? cap : raised(symbol, net, cap));
      caps.set(symbol, wanted);
      if (wanted === cap) continue;
      if (!isOwner) {
        if (asked === undefined) {
          caps.set(symbol, cap);
          continue;
        }
        throw new Error(`Only the operator's owner can change what the hub may hold. Do that first, and start again: npm run operator -- cap ${symbol}=${wanted / TOKEN} --key <the owner's file>`);
      }
      const set = async () => (await (await hub.set_cap({ operator, token, cap: wanted })).signAndSend()).result.unwrap();
      // As long as for the address, as Stellar can also be busy.
      const done = patiently(set, options.onError, undefined, 8);
      // A session with too low a limit still works.
      await (asked !== undefined ? done : done.catch((e) => {
        options.onError(e);
        caps.set(symbol, cap);
        isRaised = false;
      }));
    }
    if (closing && !saved.shut) {
      saved.shut = true;
      save(file, saved);
    }
    // Once, as from then on the old limit is one that its operator chose.
    if (!closing && ((!saved.raised && isRaised) || saved.closing)) {
      if (saved.closing) {
        const limits = saved.tokens.map(({ symbol }) => `${caps.get(symbol)! / TOKEN} ${symbol}`).join(" and ");
        options.report({ kind: "note", why: `This session was closed, and takes deposits again: the hub may now hold ${limits} for it` });
      }
      saved.raised ||= isRaised;
      saved.closing = saved.shut = false;
      save(file, saved);
    }
    const port = engineAddress(saved.port);
    for (const name of options.feeds ?? []) {
      if (saved.feeds.some((f) => f.name === name)) continue;
      saved.feeds.push(await openFeed(wallet, name));
      await lasting({ client });
      save(file, saved);
    }
    const feeds = saved.feeds.map((f) => ({ name: f.name, engine: engineAddress(f.engine) }));
    const tokens = saved.tokens.map((t) => ({ ...t, engine: engineAddress(t.engine) }));
    const tasks = engineAddress(saved.tasks);
    const random = engineAddress(saved.random);
    const passes = engineAddress(saved.keys);
    // Named after the port: a new session in this folder does not owe what an old one did.
    const payments = new Payments(paymentsFile(dir, saved), options.cashOuts, clock);
    if (saved.progress.bundles) saved.isOwnersTurn = true;
    const saver = startSaver({
      height: async () => (await client.getChainTip()).blockHeight,
      write: async (text) => {
        // As far as the text was read or further, and with a block after it, so no kill can undo it.
        const height = saved.progress.block - 1n;
        const hash = height > 0n ? await hashOf(client, height) : undefined;
        const now: Partial<Saved> = { ...(hash && { last: { height, hash } }), written: { payments: payments.written, journal: journal.written } };
        // Of two by one name the later counts.
        await replaceAside(file, `${text.slice(0, -1)},${toText(now).slice(1)}`);
      },
      onError: options.onError,
    });
    const store = () => saver.save(...waiting.write(saved, waits));
    const prover = keys.draws(port);
    // Before anyone can ask for one: from here on every value is settled.
    await patiently(async () => tellRandomKey(net, keys.owner, saved.port, await prover.key, (tx) => numbers.sending(tx)), options.onError, (e) => e instanceof Refused, 8);
    const stopServices = await startServices({
      client,
      wallet,
      tasks,
      random,
      port,
      key: await prover.key,
      prove: prover.prove,
      stellar,
      memos: new Memos(stellar, net.passphrase, async () => (await openHub(net, saved.hub).operator({ operator: saved.operator })).result.unwrap().owner, [keys.owner.publicKey()]),
      blockMs: options.blockMs,
      isFull: options.isFull,
      isLow: options.isLow,
      shared: [passes, ...tokens.map((token) => token.engine)],
      owed: saved.owed,
      save: (owed) => {
        saved.owed = owed;
        store();
      },
      onError: options.onError,
    });
    /** Nobody has looked yet while it is undefined. */
    let held = options.holdFirst ? undefined : false;
    // Named like `payments`, but it can be made again from the engine while that has all blocks.
    const books = hasResults ? openBooks(node.url, resultsFile(dir, saved), tokens) : undefined;
    const channels: Keypair[] = [];
    const calls = hubCalls({ stellar, hub, operator: saved.operator, council: saved.council, line: options.line, hasResults, isAlike: node.hasFirstKey, sending: (tx) => numbers.sending(tx), ...keys, channels: () => (saved.isOwnersTurn ? [] : channels) });
    /** Without some of them the others send the commits, and without any the owner's account does. */
    const openChannels = async (known: Map<string, bigint>) => {
      await Promise.all(keys.channels.filter((key) => !channels.includes(key)).map(async (key) => {
        const account = key.publicKey();
        try {
          if (!known.has(account)) await friendbot(net, account);
          numbers.add(account, known.get(account) ?? await usedBy(key));
          channels.push(key);
        } catch (e) {
          options.onError(e instanceof AnotherCopy ? e : new Error(`An account that sends commits could not be made, so fewer go at once until it is tried again: ${e instanceof Error ? e.message : e}`));
        }
      }));
    };
    await openChannels(made);
    /** Stellar takes one transaction of an account at a time. What meets an order of the faucet's is lost, which shows only after a minute. */
    const turns = new Turns(1, 1);
    const bridge = startBridge({
      clock,
      onLedger: clock.heard,
      held: () => held !== false,
      isFull: options.isFull,
      appFees: options.appFees,
      missed,
      payments,
      books,
      stellar,
      settled: (signal) => numbers.settled([keys.owner.publicKey(), ...made.keys()], signal),
      calls: {
        ...calls,
        commit: async (bundle, signal, since) => {
          const go = () => calls.commit(bundle, signal, since);
          if (channels.length && !saved.isOwnersTurn) return go();
          const done = await turns.run("", go, signal);
          saved.isOwnersTurn = undefined;
          return done;
        },
      },
      client,
      wallet,
      port,
      tokens,
      progress: { ...saved.progress, ...waits },
      tip,
      save: ({ bundles, offers, ...progress }: Progress) => {
        waits = { bundles, offers };
        saved.progress = progress;
        store();
      },
      report: options.report,
      onClosed: () => options.onClosed?.(CLOSED),
    });
    let newKeys: number | undefined;
    const lookForKeys = async () => {
      newKeys = await newSigners(hub, operator);
    };
    const contracts = [port, tasks, random, passes, ...[...feeds, ...tokens].map((c) => c.engine)];
    const fill = () => {
      const accounts = [keys.owner, keys.payer, ...channels].map((key) => key.publicKey());
      void topUp(client, wallet, contracts).catch(options.onError);
      for (const account of accounts) void refill(options.stellar, account).catch(options.onError);
      if (channels.length < keys.channels.length) void channelNumbers().then(openChannels).catch(options.onError);
      void lookForKeys().catch(options.onError);
      void payRent(net, keys.payer, saved.hub, (tx) => numbers.sending(tx)).catch(options.onError);
    };
    fill();
    const dollar = tokens.find((t) => t.symbol === DOLLAR)!;
    const xlm = tokens.find((t) => t.symbol === "XLM")!;
    /** Those whose limit on the hub the log has told of. */
    const told = new Set<string>();
    /** What the faucet gives comes from Stellar like anyone's, so it can go back there. */
    const stocked = (token: typeof dollar, unit: bigint, enough: bigint, full = enough, most = unit, before = async (_amount: bigint) => {}) => {
      const [limit, least] = [caps.get(token.symbol)!, leastLimit(unit, enough)];
      if (limit < least) {
        if (!closing) options.onError(new Error(`The faucet brings no ${token.symbol}: the hub may hold ${limit / TOKEN} for this session, and that takes a limit of ${least / TOKEN} or more`));
        return;
      }
      const held = () => balanceOf(client, token.engine, wallet.account.address);
      const size = async () => {
        const [{ result: { cap, deposited, paid } }, has] = await Promise.all([hub.pool({ operator, token: token.stellar }), held()]);
        // Half of what the hub takes is left for everyone's own deposits.
        const amount = orderSize({ has, enough, full, unit, most, room: cap / 2n - (deposited - paid) });
        if (amount) told.delete(token.symbol);
        else if (has < enough && !told.has(token.symbol)) {
          options.onError(new Error(`The faucet brings no more ${token.symbol}, as half of the ${cap / TOKEN} that the hub may hold is kept for deposits`));
          told.add(token.symbol);
        }
        return amount;
      };
      return startStock({
        held,
        enough,
        low: refillBelow(limit, unit, enough, full),
        due: async () => (await FlybyPort.v0_1.nextArrival.view({ client, address: port })).value,
        newest: async () => (await hub.operator({ operator })).result.unwrap().arrivals,
        order: async (queued) => {
          const wanted = await size();
          if (!wanted) return;
          await before(wanted);
          return turns.run("", async () => {
            // Others may have made deposits since. An engine that does not answer must not hold up the commits.
            const now = await answered(size(), ANSWER_MS);
            const amount = now < wanted ? now : wanted;
            if (!amount) return;
            const args = { from: keys.owner.publicKey(), operator, token: token.stellar, player: wallet.account.address, amount };
            const tx = await hub.deposit(args, { timeoutInSeconds: ORDER_SECONDS });
            // What the hub refuses is not sent.
            tx.result.unwrap();
            await tx.sign();
            return scValToNative((await land(stellar, tx.signed!, { queued })).returnValue!) as bigint;
          });
        },
        onError: options.onError,
      });
    };
    const stock = stocked(dollar, STOCK, STOCK / 2n);
    const give = (token: typeof dollar, receiver: ContractAddress, amount: bigint) =>
      run(wallet, ERC20.v0_1.transfer.invocation(token.engine, gas(), { receiver, amount }));
    const filling = setInterval(fill, 600_000);
    // From test accounts, each of which starts with 10,000.
    const coins = stocked(xlm, XLM_STOCK, XLM_ENOUGH, XLM_FULL, XLM_MOST, async (amount) => {
      for (let has = 0n; has < amount; has += XLM_STOCK) await refill(options.stellar, keys.owner.publicKey(), amount + 500n * TOKEN);
    });
    // Whoever asks the faucet first must not find it empty. A session that people use already does not keep them waiting.
    if (saved.isNew) {
      await Promise.all([stock?.ready(), coins?.ready()]);
      saved.isNew = undefined;
      store();
    }
    const packs = new Packs(join(dir, "blocks"));
    const newest = startNewest({
      dir,
      hours: options.keepHours,
      tip: async () => Number((await client.getChainTip()).blockHeight),
      unread: () => neededFrom(load(file)),
      copied: node.copied,
      count: async (height) => (books ? Number(await books.count(BigInt(height))) : height),
      pack: (from, to, signal) => packs.add(from, to, (at, count, call) => journal.blocks(at, count, call, signal)),
      forget: (from, to, signal) => journal.forget(from, to, signal),
      onError: options.onError,
    });
    const stop = async () => {
      stopped = true;
      clearInterval(filling);
      await newest.stop();
      stock?.stop();
      coins?.stop();
      await Promise.all([bridge.stop(), stopServices(), saver.stop()]);
      await prover.stop();
      await books?.stop();
      waiting.close();
      payments.close();
      await journal.close();
      await node.stop();
      letGo();
    };
    return {
      url: node.url,
      client,
      wallet,
      journal,
      oldest: newest.oldest,
      packs,
      state: () => newestState(dir),
      hub,
      operator: saved.operator,
      account: toBase58(keys.engine.publicKey.ed25519),
      networkHash: toBase58(client.network.networkHash),
      council: saved.council,
      port,
      feeds,
      tasks,
      random,
      keys: passes,
      tokens,
      closing,
      owes: () => payments.owes(),
      cashOuts: () => {
        const closed = bridge.closed(), unpaidAge = bridge.age();
        return { ...payments.health(bridge.shut), unpaid: payments.sums(tokens.map(({ stellar }) => stellar)), ...(unpaidAge !== undefined && { unpaidAge }), ...(held && { held }), ...(held === undefined && { uncounted: true }), ...(Object.keys(closed).length && { closed }) };
      },
      link: () => ({ ...bridge.health(), ...(newKeys !== undefined && { newKeys }) }),
      late: bridge.late,
      /** Pays nobody until told otherwise. What is owed is kept. */
      unpaid: () => payments.unpaid(),
      hold: (yes: boolean) => void (held = yes),
      /** What the faucet has of it. */
      xlmLeft: async () => Number((await balanceOf(client, xlm.engine, wallet.account.address)) / TOKEN),
      giveDollars: (receiver: ContractAddress) => give(dollar, receiver, GIFT),
      /** Whether it came. Throws `Unsure` if nobody knows. */
      giveXlm: (receiver: ContractAddress, amount: bigint) => came(give(xlm, receiver, amount), options.onError),
      stop,
      onDemand: node.onDemand,
    };
  } catch (e) {
    await node.stop();
    letGo();
    throw e;
  }
}

/** The least limit with which a stock can be filled from half of it. */
export const leastLimit = (amount: bigint, low: bigint) => 2n * amount * ((low + amount - 1n) / amount);

/** A stock is ordered for once a quarter of it is gone, as an order for each gift would hold up the commits: of `full`, or of
 * as many whole orders as half of a smaller limit takes. */
export const refillBelow = (cap: bigint, unit: bigint, enough: bigint, full: bigint) => {
  const most = (cap / 2n / unit) * unit;
  const low = ((most < full ? most : full) * 3n) / 4n;
  return low > enough ? low : enough;
};

/** What to order now, in whole units: one while people wait for it, and up to `most` once there is enough. Nothing without room for it. */
export function orderSize({ has, enough, full, unit, most, room }: Record<"has" | "enough" | "full" | "unit" | "most" | "room", bigint>) {
  const lacks = ((full - has + unit - 1n) / unit) * unit;
  const amount = [has < enough ? unit : most, lacks, (room / unit) * unit].reduce((a, b) => (a < b ? a : b));
  return amount > 0n ? amount : 0n;
}

/** Whether a session takes no more deposits: from a start with `--closing` until a `--cap`, or its owner on the hub, lets that hold something.
 * `limits` are those on the hub. */
export const isClosing = ({ closing, caps }: Pick<SessionOptions, "closing" | "caps">, saved: Pick<Saved, "closing" | "shut">, limits: bigint[] = []) =>
  Boolean(closing || (saved.closing && ![...(caps?.values() ?? []), ...(saved.shut ? limits : [])].some((cap) => cap > 0n)));

/** Throws if Stellar says again and again that it doesn't have a session's hub, as after a reset. A read that fails says nothing. */
export async function findHub(server: Parameters<typeof isThere>[0], hub: string, dir: string, onError: (error: unknown) => void, ms = BEHIND_MS) {
  if (await comesTrue(() => patiently(() => isThere(server, hub), onError), ms)) return;
  throw new Error(`Stellar says that it has no contract ${hub}, which is this session's hub. Keep ${dir}, as only its keys can pay out what the hub holds. Check first that this is the right network and that its server is in order. After a reset of a test network the hub is gone with all in it, and a new session takes another folder`);
}

/** What a limit on the hub should be now. Only the one that every session used to get is raised,
 * as any other was set by the session's operator. */
export function raised(symbol: string, { passphrase }: StellarNetwork, cap: bigint) {
  const isTest = [NETWORKS.local, NETWORKS.testnet].some((net) => net.passphrase === passphrase);
  return symbol === "XLM" && isTest && cap === CAP ? ALL_XLM : cap;
}

async function balanceOf(client: Client, token: ContractAddress, addr: ContractAddress) {
  return (await ERC20.v0_1.getBalanceOf.view({ client, address: token, args: { addr } })).value;
}

/** Leaves nothing with the key that everyone knows, before anyone else can reach the engine. */
export async function takeFirst(client: Client, to: ContractAddress) {
  const first = openWallet(client, FIRST_KEY);
  const left = async () => (await client.getBalance({ address: first.account.address })).rawBalance;
  for (let tries = 0; await left() > FIRST_LEFT; tries++) {
    if (tries === 5) throw new Error("The tokens of the engine's first account can't be taken");
    await fund(first, to, await left() - TOKEN / 2n);
  }
}

/** Everyone's records and timers use up our contracts' storage. */
async function topUp(client: Client, wallet: Wallet, contracts: ContractAddress[]) {
  for (const address of contracts) {
    const { rawBalance } = await client.getBalance({ address });
    if (rawBalance < STORAGE / 2n) await fund(wallet, address, STORAGE - rawBalance);
  }
}

/** Tries for a quarter of an hour. Starting again would read the whole history again, which can take longer. */
export async function patiently<T>(ask: () => Promise<T>, onError: (error: unknown) => void, final: (error: unknown) => boolean = () => false, tries = 60) {
  for (let i = 1; ; i++) {
    try {
      return await ask();
    } catch (e) {
      if (final(e) || i >= tries) throw e;
      onError(new Error("Stellar does not answer; trying again", { cause: e }));
      await sleep(Math.min(15_000, 1000 * 2 ** (i - 1)));
    }
  }
}

/** Asks again for `ms` after the first no, as a Stellar server can be a few ledgers behind another. */
export async function comesTrue(ask: () => Promise<boolean>, ms: number, pauseMs = 1000) {
  for (let end: number | undefined; !(await ask()); await sleep(pauseMs)) {
    end ??= performance.now() + ms;
    if (performance.now() > end) return false;
  }
  return true;
}

/** Seconds that this clock may be off Stellar's newest ledger. A server that counts as healthy can be half a minute late. */
const MOST_OFF = 60;

/** For how many seconds this clock is ahead of the Stellar server's own, which goes on while the network stands still. */
export async function clockOff(url: string) {
  const answer = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: '{"jsonrpc":"2.0","id":1,"method":"getHealth"}', signal: AbortSignal.timeout(10_000) });
  await answer.body?.cancel();
  return Math.floor((Date.now() - Date.parse(answer.headers.get("date") ?? "")) / 1000);
}

/** What to tell of a clock that is so many seconds ahead, or behind with less than none. */
export const clockFault = (off: number) =>
  off > MOST_OFF ? `This computer's clock is ${off} seconds ahead of the Stellar server's. The engine writes that time into its blocks for good, so streams pay out and sales end too early`
  : off < -MOST_OFF ? `This computer's clock is ${-off} seconds behind Stellar. Until it's right, no commit or cash-out reaches Stellar`
  : undefined;

/** The engine writes this computer's time into its blocks for good, and by that streams pay out and sales end. Gives the right time, also if this clock is behind. */
export async function checkClock(server: Pick<rpc.Server, "getLatestLedger" | "serverURL">, onError: (error: unknown) => void, ms = BEHIND_MS) {
  let ahead = 0;
  const isRight = async () => {
    const closed = Number((await patiently(() => server.getLatestLedger(), onError)).closeTime);
    ahead = closed ? Math.floor(Date.now() / 1000) - closed : 0;
    return ahead <= MOST_OFF;
  };
  if (await comesTrue(isRight, ms)) {
    const why = clockFault(ahead);
    if (why) onError(new Error(why));
    return ahead < -MOST_OFF ? Date.now() - ahead * 1000 : Date.now();
  }
  const off = await clockOff(String(server.serverURL)).catch(() => NaN);
  if (Math.abs(off) <= MOST_OFF) {
    onError(new Error(`Stellar's newest ledger is ${ahead} seconds old, though this computer's clock is right by its server. Commits and cash-outs wait until Stellar goes on`));
    return Date.now();
  }
  throw new Error(`This computer's clock is ${ahead} seconds ahead of Stellar's newest ledger. The engine would write that time into its blocks for good, and pay out streams and end sales too early. Set the clock right. If it is, then this Stellar server is behind, so start again later`);
}

const hashOf = async (client: Client, blockHeight: bigint) => (await client.getBlockByHeight({ blockHeight }))?.blockHash;

/** The engine's newest block. Throws if its chain isn't the one that the session's files were written beside. What was cashed out in the blocks between
 * would be lost, or paid twice. The engine makes blocks before anyone can look, so its height alone doesn't tell. */
export async function checkChain(client: Client, { progress, last }: Pick<Saved, "progress" | "last">, dir: string) {
  const tip = (await client.getChainTip()).blockHeight;
  const needs = last && last.height >= progress.block ? last.height : progress.block - 1n;
  const why = tip < needs
    ? `ends at block ${tip}, but this session was read up to ${needs}`
    : last && !Buffer.from(last.hash).equals((await hashOf(client, last.height)) ?? Buffer.alloc(0)) && `has another block ${last.height} than the one this session was read from`;
  if (why) throw new Error(`The engine in ${dir} ${why}: its chain is an older copy. Bring back files that were copied while it was stopped`);
  return tip;
}

/** The oldest block that the next start asks the engine for: where it reads on, and the one that `checkChain` compares. */
export const neededFrom = ({ progress, owed, last }: Pick<Saved, "progress" | "owed" | "last">) =>
  Math.min(Number(progress.block), Number(owed.block), Number(last?.height ?? progress.block));

class WrongHub extends Error {}

/** A hub that does not number actions would run one again after a crash. */
export async function checkVersion(hub: ReturnType<typeof openHub>) {
  const { contractId } = hub.options;
  try {
    void (await hub.held({ operator: 0, app: contractId })).result;
  } catch (e) {
    if (!lacksCall(e)) throw e;
    throw new WrongHub(`${contractId} is not a hub this version can use. Bring everything home with the version that made it, then start in a new folder`, { cause: e });
  }
}

type Keys = ReturnType<typeof loadKeys>;

async function setUp(
  { stellar: net, hub: given, council: asked }: SessionOptions,
  { owner, payer, signer, draws }: Keys,
  wallet: ReturnType<typeof openWallet>,
  numbersFile: string,
): Promise<Saved> {
  // First, as a member that does not answer would cost another hub with every try.
  const council = asked && (await meetCouncil(asked.urls, asked.threshold));
  await Promise.all([owner, payer].map((k) => friendbot(net, k.publicKey())));
  const { sequence: ledger } = await openRpc(net).getLatestLedger();
  const contractId = given ?? (await deployHub(net, owner));
  let last = 0n;
  const hub = countedHub(net, contractId, owner, async (tx) => void (last = BigInt(tx.sequence)));
  await checkVersion(hub);
  const members = (council?.members ?? []).map((m) => Keypair.fromPublicKey(m.key).rawPublicKey());
  const registered = await hub.register_operator({
    owner: owner.publicKey(),
    signers: [signer.rawPublicKey(), ...members],
    threshold: council?.threshold ?? 1,
  });
  const operator = (await registered.signAndSend()).result.unwrap();

  const me = wallet.account.address;
  const port = await deploy(wallet, engineCode("flyby_port"), STORAGE, (at) =>
    FlybyPort.v0_1.initialize.invocation(at, gas(), { operator: me }),
  );
  const tokens: Saved["tokens"] = [];
  for (const [symbol, asset] of [
    ["XLM", Asset.native()],
    [DOLLAR, new Asset(DOLLAR, owner.publicKey())],
  ] as const) {
    const stellar = await assetContract(net, owner, asset);
    const engine = await deploy(wallet, engineCode("flyby_token"), STORAGE, (at) =>
      ERC20.v0_1.initialize.invocation(at, gas(), { administrator: port }),
    );
    tokens.push({ symbol, stellar, engine: toBase58(engine) });
  }
  const feeds: Saved["feeds"] = [];
  for (const name of FEEDS) feeds.push(await openFeed(wallet, name));
  const tasks = await deploy(wallet, engineCode("flyby_tasks"), STORAGE);
  const drawn = await draws(port).key;
  const trusted = { network: bytes32(hash(Buffer.from(net.passphrase))), keys: await validatorsOf(net) };
  const random = await deploy(wallet, engineCode("flyby_random"), STORAGE, (at) =>
    FlybyRandom.v0_1.initialize.invocation(at, gas(), { key: drawn, stellar: trusted }),
  );
  const place = new TextEncoder().encode(`operator ${operator} of ${contractId}`);
  const passes = await deploy(wallet, engineCode("flyby_keys"), STORAGE, (at) =>
    FlybyKeys.v0_1.initialize.invocation(at, gas(), { place }),
  );
  for (const { symbol, stellar, engine } of tokens) {
    const added = { stellar: toEngine(stellar), token: engineAddress(engine) };
    await run(wallet, FlybyPort.v0_1.addToken.invocation(port, gas(), added));
    // Opened last: a deposit is accepted only once the engine can credit it.
    const cap = symbol === DOLLAR ? 1000n * STOCK : raised(symbol, net, CAP);
    (await (await hub.set_cap({ operator, token: stellar, cap })).signAndSend()).result.unwrap();
  }
  // A server that is behind would say an older one.
  save(numbersFile, { [owner.publicKey()]: last });
  return {
    code: sessionCode(),
    hub: contractId,
    operator,
    council,
    port: toBase58(port),
    feeds,
    tasks: toBase58(tasks),
    random: toBase58(random),
    keys: toBase58(passes),
    tokens,
    progress: { ledger, block: 0n, releases: [], takenBack: [], delegated: 0n },
    owed: { block: "0", tasks: [], requests: [] },
    raised: true,
    isNew: true,
  };
}

/** The hub as its operator's owner calls it, who hears of each transaction before it is sent. */
function countedHub(net: StellarNetwork, id: string, owner: Keypair, sending: (tx: Transaction) => Promise<void>) {
  const { signTransaction } = contract.basicNodeSigner(owner, net.passphrase);
  return openHub(net, id, {
    address: owner.publicKey(),
    signTransaction: async (xdr, options) => {
      await sending(new Transaction(xdr, net.passphrase));
      return signTransaction(xdr, options);
    },
  });
}

async function openFeed(wallet: Wallet, name: string) {
  const engine = await deploy(wallet, engineCode("flyby_feed"), STORAGE, (at) =>
    FlybyFeed.v0_1.initialize.invocation(at, gas(), { keeper: wallet.account.address }),
  );
  return { name, engine: toBase58(engine) };
}

export async function deployHub(net: StellarNetwork, owner: Keypair) {
  const wasmHash = await uploadCode(net, owner, "flyby_hub");
  const tx = await Hub.deploy({ ...clientOptions(net, owner), wasmHash });
  return (await tx.signAndSend()).result.options.contractId;
}

export const paymentsFile = (dir: string, { port }: Pick<Saved, "port">) => join(dir, `payments-${port}.db`);
const resultsFile = (dir: string, { port }: Pick<Saved, "port">) => join(dir, `results-${port}.db`);

/** What says that a session was at work here, whatever else is gone. */
function traceOf(dir: string) {
  const payments = readdirSync(dir).find((name) => /^payments-.+\.db$/.test(name));
  if (payments) return payments;
  // A set-up that was cut short has only the owner's number beside its chain. An old session's numbers without a chain are taken over.
  const numbers = kept(numbersIn(dir).own);
  return existsSync(join(dir, "chain")) && numbers && Object.keys(numbers).length > 1 ? "numbers.json" : undefined;
}

/** Made anew, they would say that nobody waits for a cash-out, and that no other copy of this folder has paid any.
 * They are complete once a session has let anyone in. */
export function checkRecords(dir: string, accounts: string[]) {
  const file = join(dir, "session.json");
  const saved: Saved | undefined = kept(file);
  if (!saved) {
    if (existsSync(file)) throw new Error(`${file} is not complete, so nobody knows which session this is. Bring back the whole folder as it was when the session last stopped. Delete nothing here`);
    const left = traceOf(dir);
    if (left) throw new Error(`${file} is missing, and ${left} says that there was a session here. A new one would forget who waits for a cash-out, so put the file back as it was last. For a new session name another folder, and keep this one`);
    return;
  }
  // Set up and never at work. Older versions did not say that it is new.
  if (saved.isNew || saved.progress.block === 0n) return;
  const { own: numbers, channels } = numbersIn(dir);
  const known = kept(numbers);
  const missing = [
    ...(existsSync(channels) && !kept(channels) ? [`${channels}, which says what this session last committed,`] : []),
    ...(accounts.every((account) => known?.[account] !== undefined) ? [] : [`${numbers}, which says what this session last sent to Stellar,`]),
    ...(hasTable(paymentsFile(dir, saved), "payment") ? [] : [`${paymentsFile(dir, saved)}, which says who waits for a cash-out,`]),
    ...(hasTable(join(dir, JOURNAL), "signature") ? [] : [`${join(dir, JOURNAL)}, which has the signatures of all calls,`]),
    ...(hasAll(paymentsFile(dir, saved), saved.progress) ? [] : [`What ${paymentsFile(dir, saved)} has of what waits for Stellar and for apps`]),
  ];
  if (missing.length) {
    throw new Error(`${missing.join(" and ")} is missing or not complete. Without it a cash-out could be forgotten or paid twice, or the session's blocks never be checked again, so it doesn't start. Look for it where the folder was before, and bring back the whole folder as it was when the session last stopped, not an older copy. Delete nothing here. See https://flyby.network/docs/operator/#missing-files`);
  }
  const [payments, journal] = [paymentsFile(dir, saved), join(dir, JOURNAL)];
  // A journal without a signature is one that the operator made anew, as the old one is lost.
  const older = [
    ...(timesWritten(payments) < (saved.written?.payments ?? 0) ? [[payments, "a cash-out that somebody still waits for could be forgotten"]] : []),
    ...(timesWritten(journal) < (saved.written?.journal ?? 0) && hasTable(journal, "signature", true) ? [[journal, "signatures would be missing that the session's blocks are checked with, unless you made it anew yourself while an earlier version ran: then take \"written\" out of session.json"]] : []),
  ];
  if (older.length) {
    throw new Error(`${older.map(([name, why]) => `${name} is older than ${file}, so ${why}`).join(", and ")}. So the session doesn't start. Bring back the whole folder as it was when the session last stopped, and never a single file. Delete nothing here. See https://flyby.network/docs/operator/#missing-files`);
  }
}

/** The accounts on Stellar that every session has. */
export function accountsIn(dir: string) {
  const { owner, payer } = loadKeys(dir);
  return [owner, payer].map((key) => key.publicKey());
}

/** Those that send its commits, as far as they are made yet. */
export const channelsIn = (dir: string) => loadKeys(dir).channels.map((key) => key.publicKey());

/** They send the commits, which the key `owner` signs too. Made from that key, so that a session from before has them as well. */
export const channelsOf = (owner: string) =>
  Array.from({ length: MOST_OUT }, (_, i) => Keypair.fromRawEd25519Seed(createHmac("sha256", Buffer.from(owner, "hex")).update(`flyby_channel/${i}`).digest()));

function loadKeys(dir: string) {
  const file = join(dir, "keys.json");
  if (!existsSync(file)) {
    if (existsSync(join(dir, "session.json")) || traceOf(dir)) throw new Error(`${file} is missing. Only its keys can pay out what this session holds, so put it back from a copy`);
    const fresh = () => randomBytes(32).toString("hex");
    save(file, { owner: fresh(), payer: fresh(), signer: fresh(), engine: fresh() });
  }
  const seeds: Record<"owner" | "payer" | "signer" | "engine", string> | undefined = kept(file);
  // Without what JSON.parse says of it, as that can show a piece of a key.
  if (!seeds || !(["owner", "payer", "signer", "engine"] as const).every((name) => /^[0-9a-f]{64}$/i.test(seeds[name]))) throw new Error(`${file} is not complete. Only its keys can pay out what this session holds, so put it back from a copy`);
  const stellar = (seed: string) => Keypair.fromRawEd25519Seed(Buffer.from(seed, "hex"));
  return {
    /** Bound to the port: a new session with old keys must not give the values of the last one. */
    draws: (port: ContractAddress) =>
      startProver(createHmac("sha256", Buffer.from(seeds.engine, "hex")).update(`flyby_random/${toBase58(port)}`).digest()),
    owner: stellar(seeds.owner),
    payer: stellar(seeds.payer),
    signer: stellar(seeds.signer),
    channels: channelsOf(seeds.owner),
    engine: Ed25519Signer.fromSeed(Buffer.from(seeds.engine, "hex")),
  };
}
