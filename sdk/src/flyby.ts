import type { Keypair } from "@stellar/stellar-sdk";
import { blockHeight, type ContractAddress, Ed25519Signer, fromBase58, toBase58 } from "@thruputchain/client";
import { FlybyKeys } from "./bindings/flyby_keys.ts";
import { FlybyPort } from "./bindings/flyby_port.ts";
import { ERC20, FlybyToken, flyby_engine } from "./bindings/flyby_token.ts";
import { blocksIn, type Client, connect, FaucetEmpty, gas, isCrowded, NoAnswer, NotTaken, openWallet, run, type Wallet } from "./engine.ts";
import { type MessageSigner, signKey } from "./keys.ts";
import { ANSWER_MS, type Reach, reachOf } from "./reach.ts";
import {
  addressOf, checkAllowed, checkPayee, checkTransfer, clientOptions, type ContractSigner, fromEngine, isCall, isLocked, type Kept, lateBy, needsMemo, openHub, openRpc, sendSurely, signFor, trustlineTrouble, type StellarNetwork,
  type StellarSigner, toEngine,
} from "./stellar.ts";

/** What a council's member says of itself, and signs with its key. */
export interface CouncilReport {
  hub?: string;
  operator?: number;
  /** It signs while it's `watching`. A `stuck` one missed something and signs only what came before, and a `stopped` one saw something wrong. */
  state: "waiting" | "watching" | "stuck" | "stopped";
  /** What keeps it from signing anything new. */
  why?: string;
  /** The last block that its own engine ran and that came out the same. */
  block: number;
  /** The block whose state it began with, if that isn't the first. It signs no results. */
  from?: number;
  /** Whether the hub has its key. */
  signs: boolean;
  /** By its own clock, in milliseconds. */
  time: number;
  /** The contracts that it signs nothing more of, and why. It signs for all others. */
  except?: string;
  /** What it signed last. */
  signed?: { what: "commit" | "cash-out" | "results"; time: number };
  /** The last time it was asked to sign something that its own engine did not get. */
  refused?: { why: string; time: number };
  /** Questions that it could not tell of yet: its own engine hadn't come that far, or was started again and has yet to run a new block
   * that comes out right, before it calls results or a state wrong. */
  open?: number;
  /** Questions that it didn't sign and that it can't decide on for some other reason, or had no room for. */
  left?: number;
  name?: string;
  /** Who runs it, and where. */
  by?: string;
  where?: string;
  /** The session's operator runs it. */
  ours?: boolean;
}

const isTime = (value: unknown) => Number.isSafeInteger(value) && !Number.isNaN(new Date(value as number).getTime());
const isText = (value: unknown, most: number) => value === undefined || (typeof value === "string" && value.length <= most);
/** Whether something that a member signed has all that a report needs, and nothing too long to show. */
export function isCouncilReport(value: any): value is CouncilReport {
  return ["waiting", "watching", "stuck", "stopped"].includes(value?.state) && Number.isSafeInteger(value.block) && isTime(value.time) && typeof value.signs === "boolean"
    && [value.from, value.open, value.left].every((n) => n === undefined || (Number.isSafeInteger(n) && n >= 0)) && [value.name, value.by, value.where].every((text) => isText(text, 60)) && isText(value.why, 1000) && isText(value.except, 1000)
    && (value.signed === undefined || (isTime(value.signed?.time) && ["commit", "cash-out", "results"].includes(value.signed.what)))
    && (value.refused === undefined || (isTime(value.refused?.time) && typeof value.refused.why === "string" && value.refused.why.length <= 1000));
}
/** Whether a member can sign what the session `its` has just made. `block` is that one's newest. */
export const isAtWork = ({ state, why, signs, block: at, hub, operator }: CouncilReport, block: number, its: Pick<Status, "hub" | "operator">) =>
  state === "watching" && !why && signs && at > block - 1000 && hub === its.hub && operator === its.operator;

/** What a gateway says about the session it runs. Engine addresses are base58. */
export interface Status {
  network: StellarNetwork;
  hub: string;
  operator: number;
  /** The version of the engine it runs. Older gateways do not say. */
  engine?: string;
  /** The account the operator acts with on the engine. */
  account: string;
  /** What this session's calls are signed for, in base58, so that none of them runs on another. Older gateways do not say. */
  networkHash?: string;
  /** Who else signs what goes to Stellar, if anyone, and how many must, the operator included. `on` members are at work now, and
   * `refusing` ones found something wrong or missed something. GET /council says more of each. */
  council?: { threshold: number; members: { url?: string; key: string }[]; on?: number; refusing?: number };
  port: string;
  tokens: { symbol: string; stellar: string; engine: string }[];
  /** `unsettled` while the exchanges that the price is made from are too few or unusually far apart, and five seconds more. If there is none,
   * `missing` says why and for how many seconds. Both change from one second to the next, so ask `feeds()` before you sell on a price:
   * `status` is from when you opened the session. */
  feeds: { name: string; engine: string; unsettled?: boolean; missing?: { why: string; seconds: number } }[];
  /** Accounts of the operator's own programs, tests and bots, only with `/status?accounts`. */
  accounts?: { ours: string[]; bots: string[] };
  /** Contracts that call an app back: on a timer, and with random values. */
  tasks: string;
  random: string;
  /** Knows which Stellar account a key acts for. */
  keys: string;
  /** The time a block aims for, or the least between two if they come `onDemand`: as soon as there is a call. */
  blockMs: number;
  onDemand?: boolean;
  /** Nobody is there. It may post prices only once a second, and is back at full speed with the first call. */
  resting?: boolean;
  /** It is about to end: it takes no more deposits, and everyone should cash out. */
  closing?: boolean;
  block: number;
  /** The first block whose calls and events it still has. Left out while it has all of them. */
  oldestBlock?: number;
  /** For how many hours of running it keeps them. Left out if it keeps them all. */
  keepHours?: number;
  /** Room left on the disk of the session, in GB. */
  freeGb: number;
  /** For how many hours that lasts, until it takes only cash-outs, if the disk goes on filling as in the last hour. Left out while that can't be told, and with `keepHours`. */
  hoursLeft?: number;
  /** The share of the engine's memory in use, if it runs on Linux: above 0.55 it takes only cash-outs. */
  memory?: number;
  /** Its disk or memory is nearly full, so it takes only cash-outs until its operator makes room. */
  full?: boolean;
  /** The clock of the session's computer was set back, and its blocks go on from where they were. So for this many seconds it takes no calls, but
   * for those that bring money out. */
  waits?: number;
  /** Price contracts without a price from the last minute, by name. Left out if there are none, and by older gateways. */
  noPrice?: string[];
  /** Cash-outs that Stellar has not paid yet: those not tried or not refused before, how long the first
   * of them has waited, and those that failed and are tried again. Of these, `noTrustline` go to an account without a
   * trustline, `tooLittle` would open one with less than 1 XLM, and `fullOrFrozen` go to one that takes no more of the token.
   * Those `spaced` are of holders who have had their share of today.
   * After a start nobody is paid while the hub's books are `uncounted`, which takes a few seconds.
   * `closed` says of which tokens the hub pays nobody for now: its owner paused it, or the limit of the day is reached,
   * and about how long it stays so. That time isn't in `seconds`. `unpaid` has the `amount` of all that wait, for each token by its contract on
   * Stellar, in its smallest unit. Some of it may have been paid by now, as it's on its way. `unpaidAge` is how many seconds ago the newest
   * block was made whose cash-outs are in it. Older gateways do not say. */
  cashOuts: { waiting: number; seconds: number; failed: number; noTrustline?: number; tooLittle?: number; fullOrFrozen?: number; spaced?: number; held?: boolean; uncounted?: boolean; closed?: Record<string, { why: "paused" | "limit"; seconds: number }>; unpaid?: Record<string, { amount: string }>; unpaidAge?: number };
  /** The link to Stellar: for how many seconds commits wait without any landing, how many the app has that waits `longest` for one of its own,
   * how many records Stellar refuses, `againstRules` of them as they break a rule of their app, and how long ago its events and the session's
   * were `heard` and `read`. `over` counts the apps whose commits wait as they have cost their share of today's fees. With `reset`, Stellar's
   * network has begun again and the session's hub is gone. `newKeys` is the ledger from which other keys that were announced can sign in place
   * of the operator's and its council's. `index` is there once the engine's index of events is five minutes behind: for how many seconds, in
   * which nobody hears of new commits and cash-outs. Older gateways do not say. */
  link?: { waiting: number; seconds: number; longest?: number; refused: number; againstRules?: number; heard: number; read?: number; over?: number; reset?: boolean; newKeys?: number; index?: number; results?: { seconds?: number; failing?: number; putOff?: number; closeFrom?: number; closed?: boolean } };
}

/** An event as it comes off the stream; pass it to a contract binding's `decodeEvent`. */
export interface StreamEvent {
  contract: string;
  topics: Uint8Array[];
  data: Uint8Array;
  block: number;
  tx: string;
}

export interface FollowOptions {
  contracts: ContractAddress[];
  take: (events: StreamEvent[]) => void;
  /** Called each time the stream (re)connects, and after `take` threw. Events before this moment may be
   * missing, so read the state you follow again here. If that fails it is called
   * again each second, for as long as this connection lasts. */
  connected?: () => unknown;
  /** Called with every sign that the session goes on: before each batch of events, and
   * about twice a second without any, or once a second at rest. When it stops, the line or the session has. */
  heard?: () => void;
}

/** What a view gives as of a block or later: a busy engine confirms a block, and streams
 * its events, some milliseconds before reads show it. With `flyby.turn`, one that fails waits for the session before the next. */
export async function asOf<T>(since: bigint, view: () => Promise<{ value: T; stateBlockHeight: bigint }>, turn?: () => Promise<void>) {
  for (const end = Date.now() + 2000; ; await new Promise((done) => setTimeout(done, 10))) {
    const late = Date.now() > end;
    const read = await view().catch(async (e) => {
      if (Date.now() > end) throw e;
      await turn?.().catch(() => {});
    });
    if (read && read.stateBlockHeight >= since) return read.value;
    if (late) throw new Error(`The session does not show block ${since} yet`);
  }
}

/** When the session made a block, in its own nanoseconds. The engine writes its list of blocks a little after it makes them, so one that
 * isn't on it yet is asked for again. The last question starts right after two seconds, so on a slow line it all takes longer. The time
 * can be that old then, so it is not for setting a clock by. */
export async function blockTime(blockHeight: bigint, ask: Client["getBlockByHeight"]) {
  for (const end = performance.now() + 2000; ; await new Promise((done) => setTimeout(done, 50))) {
    const late = performance.now() > end;
    const block = await ask({ blockHeight });
    if (block) return BigInt(block.blockTimepoint);
    if (late) throw new Error(`The session does not show block ${blockHeight} yet`);
  }
}

/** What to keep on the page, and what may change it. */
export interface WatchOptions<T> {
  contracts: ContractAddress[];
  read: () => Promise<T>;
  show: (state: T) => void;
  /** Given each batch of events. Return false when they change nothing that `read` reads. */
  take?: (events: StreamEvent[]) => boolean | void;
}

/** Whether a session is the one that a page was made for. It may have got more tokens since. */
const isExpected = (now: Status, { hub, operator, network, tokens = [] }: NonNullable<OpenOptions["expect"]>) =>
  now.hub === hub && now.operator === operator && (!network || now.network.passphrase === network.passphrase) &&
  tokens.every((t) => now.tokens.some(({ symbol, stellar, engine }) => symbol === t.symbol && stellar === t.stellar && engine === t.engine));

export type Flyby = Awaited<ReturnType<typeof openFlyby>>;

export interface OpenOptions {
  /** For a program that runs all day: its calls and streams do not keep the
   * session at full speed when nobody else is there. */
  background?: boolean;
  /** What you know the session to be, from its `status`. Without it, deposits go wherever the gateway says, and a council
   * protects only against an operator, not against someone who takes the gateway's address over. */
  expect?: Pick<Status, "hub" | "operator"> & Partial<Pick<Status, "network" | "tokens">>;
}

const FRESH_MS = 2000;

let ran = { wall: Date.now(), page: performance.now(), slept: 0 };
/** Milliseconds that only go forward. While a computer sleeps `performance.now()` stands still in some browsers and `Date.now()` does not. */
function clock() {
  const [wall, page] = [Date.now(), performance.now()];
  const more = wall - ran.wall - (page - ran.page);
  ran = { wall, page, slept: ran.slept + (more > 1000 ? more : 0) };
  return page + ran.slept;
}
/** Without a touch for this long, nobody is taken to be at a page any more. */
const ALONE_MS = 900_000;
/** A little less than a session stays at full speed after a call. */
const AWAKE_MS = 240_000;

/** When each page was last touched, and what wakes its sessions then: one for each, however often it is opened.
 * By the clock that goes on while a computer sleeps. */
const touches = new WeakMap<Document, { at: number; wake: Map<string, (isBack: boolean) => void> }>();

function touchesOf(page: Document) {
  const known = touches.get(page);
  if (known) return known;
  const touch = { at: Date.now(), wake: new Map<string, (isBack: boolean) => void>() };
  touches.set(page, touch);
  // Coming back to the page is a touch too.
  for (const kind of ["pointerdown", "pointermove", "keydown", "wheel", "visibilitychange"]) {
    page.addEventListener(kind, () => {
      touch.at = Date.now();
      for (const wake of touch.wake.values()) wake(kind === "visibilitychange");
    }, { capture: true, passive: true });
  }
  return touch;
}

const CROWDED = "Too many calls from your network. Wait a few seconds and try again";

async function statusOf(url: string): Promise<Status> {
  const signal = AbortSignal.timeout(ANSWER_MS);
  const answer = await reachOf(url).ask(() => fetch(`${url}/status`, { signal }), signal);
  if (answer.status === 429) throw new NotTaken(CROWDED);
  if (!answer.ok) throw new Error(`No Flyby gateway at ${url}: ${answer.status}`);
  return answer.json();
}

function hasRoom({ full, waits }: Status) {
  if (waits) throw new NotTaken(`The clock of this session's computer was set back, so it takes calls again in ${waits} seconds`);
  if (full) throw new NotTaken("This session has nearly run out of room, so it takes nothing in for now");
}

/** Connects to a Flyby gateway. */
export async function openFlyby(url: string, { background = false, expect }: OpenOptions = {}) {
  const asked = clock();
  const reach = reachOf(url);
  const answer = statusOf(url);
  /** Whether this session is not to be asked any more. */
  let isOff = false;
  const page = globalThis.document as Document | undefined;
  const touch = page && !background ? touchesOf(page) : undefined;
  /** The last call that keeps the session at full speed. */
  let called = Number.NEGATIVE_INFINITY;
  // A page that nobody is at must not keep the engine at full speed.
  const alone = () => background || !!touch && (page!.hidden || Date.now() > touch.at + ALONE_MS);
  // Asked at the same time, as someone far away waits for every trip.
  const opening = connect(`${url}/rpc?receipt`, {
    // Sent as JSON, a browser asks the gateway's leave first, which is a whole trip more, and some do so each time.
    headers: { "Content-Type": "text/plain" },
    // One lost answer must not hold up all that comes after it.
    timeoutMs: ANSWER_MS,
    fetch: async (rpc, init) => {
      if (isOff) throw new Error("The session was not opened");
      if (alone()) return reach.ask(() => fetch(`${rpc}&background`, init), init?.signal);
      called = Date.now();
      return reach.ask(() => fetch(rpc, init), init?.signal);
    },
  }).catch((e) => {
    throw isCrowded(e) ? new NotTaken(CROWDED, { cause: e }) : e;
  });
  opening.catch(() => {});
  const status = await answer.catch((e) => {
    isOff = true;
    throw e;
  });
  if (expect && !isExpected(status, expect)) {
    isOff = true;
    throw new Error(`${url} is operator ${status.operator} of the hub ${status.hub} on "${status.network.passphrase}", and not the session that was expected, or has other tokens`);
  }
  const client = await opening;
  // A new session took this one's place between the two answers.
  if (status.networkHash && status.networkHash !== toBase58(client.network.networkHash)) {
    isOff = true;
    throw new Error(`Another session has just started at ${url}. Open it again`);
  }
  const showFrom = readFrom(client);
  /** The engine had made no block beyond `height` at `at`, by `clock()`, so a call's expiry counted from there is never past already. */
  let tip = { height: BigInt(status.block), at: asked };
  const heardOf = (height: bigint, at: number) => {
    showFrom(height);
    // What is true of a lower block at a later time is true of this one too.
    if (height >= tip.height) tip = { height, at: Math.max(at, tip.at) };
  };
  // Any call wakes the engine, and this page may have none to make. Whoever comes back to it may tap before its stream is open again.
  touch?.wake.set(url, (isBack) => {
    const sent = clock();
    if (alone() || !(Date.now() > called + AWAKE_MS || (isBack && sent - tip.at > FRESH_MS))) return;
    client.getChainTip().then(({ blockHeight }) => heardOf(blockHeight, sent), () => {});
  });
  const hub = openHub(status.network, status.hub);

  const turn = () => reach.turn();
  const balance = (token: ContractAddress, addr: ContractAddress, since = 0n) =>
    asOf(since, () => ERC20.v0_1.getBalanceOf.view({ client, address: token, args: { addr } }), turn);

  /** The streams of this page that are refused, and who has too many open. */
  const crowded = new Map<object, Full>();
  /** Whom to tell so, each with what it heard last. */
  const tellCrowded = new Map<(isCrowded: boolean, full?: Full) => void, Full | undefined>();
  function tell() {
    for (const [told, heard] of tellCrowded) {
      // Asked anew for each, as the one before may have stopped its stream.
      const [full] = crowded.values();
      if (heard === full) continue;
      tellCrowded.set(told, full);
      try {
        told(!!full, full);
      } catch (e) {
        console.error("The app failed at what onCrowded told it:", e);
      }
    }
  }

  function followed(options: FollowOptions) {
    const crowd = (full?: Full) => {
      if (full) crowded.set(crowd, full);
      else crowded.delete(crowd);
      tell();
    };
    const take = (events: StreamEvent[]) => {
      for (const { block } of events) showFrom(BigInt(block));
      options.take(events);
    };
    return follow(url, reach, { ...options, take }, alone, showFrom, heardOf, crowd);
  }

  /** Saves asking for the newest block before a call, while we know of one that is hardly older. */
  function expiring(request: Parameters<Wallet["executeAndWait"]>[0]) {
    const age = clock() - tip.at;
    const { expiryBlocks, ...rest } = request;
    if (!expiryBlocks || age > FRESH_MS) return request;
    const blocks = blocksIn(expiryBlocks, status.blockMs);
    return { ...rest, blockExpiryHeight: blockHeight(tip.height + blocks + BigInt(Math.ceil(age / status.blockMs))) };
  }

  /** Waits until reads show a call. It has landed, so nothing here may fail it. */
  async function shown(token: ContractAddress, sent: Awaited<ReturnType<typeof run>>) {
    await balance(token, token, sent.receipt.blockHeight).catch(() => {});
    return sent;
  }

  return {
    url,
    status,
    client,

    /** Tell it of a block that you read elsewhere, as from the session's status, and by `Date.now()` when you asked: the answer may have been
     * long on its way. For two seconds from then, a call needs no trip to ask for the newest. */
    saw: (block: bigint | number, at = Date.now()) => heardOf(BigInt(block), clock() - Math.max(0, Date.now() - at)),

    /** A session key: it signs on the engine only and never holds anything on Stellar. */
    wallet(seed: Uint8Array): Wallet {
      const signer = Ed25519Signer.fromSeed(seed);
      const wallet = openWallet(client, signer, status.blockMs);
      const executeAndWait: Wallet["executeAndWait"] = async (request, wait) => {
        const sent = clock();
        const done = await wallet.executeAndWait(expiring(request), wait);
        heardOf(done.receipt.blockHeight, sent);
        return done;
      };
      return { ...wallet, executeAndWait };
    },

    /** Asks for free engine tokens, which pay for storage, and optionally a
     * funded test account on Stellar. Ask for 6 `tokens` for a player: requests for more, so
     * also for the usual 20, get at most half of what a network address may have. `xlm` asks for that much test XLM on the session at
     * once, 1 to 1000. Returns whether it came: the faucet can be out of it, your address may have had its share for
     * the hour, or it asked for more than a third of what is left right now. A deposit from Stellar always works. Throws
     * `NoAnswer` if nobody knows what came: look at the balance before you ask again. */
    async faucet(engine: ContractAddress, stellar?: string, tokens?: number, xlm?: number) {
      const body = JSON.stringify({ engine: toBase58(engine), stellar, tokens, xlm });
      const unknown = (why: string, cause?: unknown) => new NoAnswer(`No answer from the faucet: ${why}`, { cause });
      const lost = (e: Error) => { throw unknown(e.message, e); };
      const answer = await fetch(`${url}/faucet`, { method: "POST", body, signal: AbortSignal.timeout(60_000) }).catch(lost);
      const { status } = answer;
      if (answer.ok) return ((await answer.json().catch(lost)) as { xlm?: boolean }).xlm === true;
      const text = await answer.text().catch(() => "");
      if (status === 429) throw new FaucetEmpty(text);
      if (status === 424 || status === 507) throw new NotTaken(text);
      if (status < 500) throw new NotTaken(`The faucet refused: ${text || `status ${status}`}`);
      // A proxy may have given up on it, with whatever status it likes.
      throw unknown(text || `status ${status}`);
    },

    /** Moves tokens from a Stellar account, by its key, a wallet or a passkey, to a player on the engine. With `kept`,
     * a retry finishes an earlier deposit instead of making a second one. It stands
     * for one deposit: clear it once that is done, before you make another. Throws `NotTaken` for a token that isn't in `status.tokens`. */
    async deposit(
      from: Keypair | StellarSigner | ContractSigner, token: string, player: ContractAddress, amount: bigint, kept?: Kept,
    ) {
      const { network, operator } = status;
      const payer = "payer" in from ? from.payer : from;
      const hub = openHub(network, status.hub, payer);
      const args = { from: addressOf(from), operator, token, player, amount };
      const earlier = kept?.get();
      if (earlier && !isCall(network, earlier, hub, "deposit", args)) {
        throw new Error("`kept` holds a different deposit. Clear it once that one is done");
      }
      // A person has to read and approve it.
      const seconds = "address" in from ? 300 : 60;
      const takes = async () => {
        // A session that was replaced can neither credit it nor give it back.
        const now = await statusOf(url);
        if (!isExpected(now, status)) throw new NotTaken("Another session runs here now. Open it before you deposit");
        if (now.closing) throw new NotTaken("This session is closing and takes no more deposits");
        hasRoom(now);
        if (now.cashOuts.held) throw new NotTaken("This session pays nobody out for now, so it takes no deposits either");
        // The hub may take it all the same, and then holds it until the operator is closed.
        if (!now.tokens.some(({ stellar }) => stellar === token)) throw new NotTaken(`This session knows no token ${token}, so nothing was sent. Give the \`stellar\` address of one in \`status.tokens\``);
      };
      const sign = async () => {
        if (earlier) kept!.anew?.();
        await takes();
        const timeoutInSeconds = seconds + (await lateBy(openRpc(network)));
        const tx = await hub.deposit(args, { ...clientOptions(network, payer), timeoutInSeconds });
        await checkTransfer(network, tx, token);
        checkAllowed(tx, token, args.from, status.hub, amount);
        return signFor(tx, from);
      };
      let xdr: string | undefined;
      // Asked again before it is sent, as the approval may take minutes, and one that is kept may be from before.
      const stillTakes = () => takes().catch((e) => {
        // Only turned away for a moment, which must not cost an approval.
        throw e.message === CROWDED ? new Error(CROWDED) : e;
      });
      return sendSurely(network, sign, kept ?? { get: () => xdr, set: (now) => { xdr = now; } }, undefined, undefined, stillTakes);
    },

    /** Sends a player's tokens back out to any Stellar account that can receive them. One that needs a memo, such as an exchange's, is refused, and
     * one that no key can move money out of. Throws `NotTaken` if the account has no trustline for the token, or one that its issuer has
     * frozen, unless `status.tokens` does not have that token. With `check: false` that is not looked up, and the tokens wait until it has a
     * good one. Less than 1 XLM to an account that
     * does not exist waits too, until it exists or this player is owed 1 XLM there. An address that starts with C is not looked at: only pay one
     * whose contract can send the money on, as many can't. For a passkey's account ask `passkeyOf` first. */
    async withdraw(wallet: Wallet, token: ContractAddress, to: string, amount: bigint, { check = true } = {}) {
      checkPayee(to);
      if (to === status.hub) throw new Error("The hub cannot give back what is cashed out to it");
      if (status.tokens.some(({ stellar }) => stellar === to)) throw new Error("A token's own contract cannot give back what is sent to it");
      const known = check && status.tokens.find((t) => t.engine === toBase58(token));
      const trouble = known && trustlineTrouble(status.network, known.stellar, to);
      const looks = (tries: number): Promise<[hasMemo: boolean, isStuck: boolean]> => Promise.all([needsMemo(status.network, to), isLocked(status.network, to)]).catch(async (cause) => {
        if (tries === 1) throw new NotTaken("Stellar doesn't say whether this address can be paid, so nothing was sent. Try again in a moment", { cause });
        await new Promise((done) => setTimeout(done, 1000));
        return looks(tries - 1);
      });
      const [hasMemo, isStuck] = await looks(3);
      if (hasMemo) {
        throw new Error("This address needs a memo, which a cash-out cannot carry. Use a wallet of your own instead of an exchange's address");
      }
      if (isStuck) throw new Error("This account is locked: no key can move money out of it any more. Use another one");
      const why = known && await trouble;
      if (why) {
        const [lacks, needs] = why === "missing" ? ["has no trustline for", "Its owner has to add one on Stellar first"] : ["has a frozen trustline for", "The issuer has frozen it or hasn't allowed that account yet, and only the issuer can change that"];
        throw new NotTaken(`${to} ${lacks} ${known.symbol}, so nothing was sent. ${needs}. With \`check: false\` the tokens are sent now and wait for it`);
      }
      const exit = FlybyToken.v0_1.exit.invocation(token, gas(), { to: toEngine(to), amount });
      return shown(token, await run(wallet, exit));
    },

    /** Waits until Stellar has paid a cash-out, for ten minutes at most, not counting those the computer sleeps. Takes the token and the
     * receipt that `withdraw` gave. If an app's call paid several accounts, `to` says which one is waited for. */
    async paidOut(token: ContractAddress, receipt: Pick<Awaited<ReturnType<typeof run>>["receipt"], "events">, to?: string) {
      const { stellar } = status.tokens.find((t) => t.engine === toBase58(token))!;
      const { ExitEvent } = flyby_engine.v0_1;
      const exit = to === undefined ? ExitEvent.singleFromReceipt(receipt, { address: token })
        // Each says what was sent there in all, so the last one has the most.
        : ExitEvent.allFromReceipt(receipt, { address: token }).findLast((exit) => fromEngine(exit.fields.to) === to);
      if (!exit) throw new Error(`This call paid ${to} nothing`);
      const { topics, fields } = exit;
      const paid = { operator: status.operator, token: stellar, player: topics.player, to: fromEngine(fields.to) };
      let why: unknown;
      for (let left = 600_000; left > 0;) {
        const from = Date.now();
        try {
          // Both count everything this player ever sent there.
          if ((await hub.paid(paid)).result >= fields.total) return;
        } catch (e) {
          why = e;
        }
        await new Promise((done) => setTimeout(done, 2000));
        // More than a minute for one look is sleep.
        left -= Math.min(Date.now() - from, 60_000);
      }
      throw new Error("Stellar does not show the cash-out yet", { cause: why });
    },

    /** Lets a contract take up to `amount` more of the wallet's tokens. */
    async approve(wallet: Wallet, token: ContractAddress, spender: ContractAddress, amount: bigint) {
      const allow = ERC20.v0_1.adjustAllowance.invocation(token, gas(), { spender, difference: amount });
      return shown(token, await run(wallet, allow));
    },

    /** Lets a session key act for a Stellar account in one app. The owner signs a text once, which
     * is no transaction and costs nothing; `account` then tells the app's contract whose key it is.
     * An account has one key at a time in each app. 30 days is the longest.
     * Its signers on Stellar are not looked at: its first key counts even if the owner took its rights away there. */
    async allowKey(wallet: Wallet, app: ContractAddress, owner: Keypair | MessageSigner, seconds = 86_400) {
      const { place, allow } = FlybyKeys.v0_1;
      const address = engineAddress(status.keys);
      const name = (await place.view({ client, address, args: undefined })).value;
      // The session's clock: an account's newest approval counts, and its devices may disagree on the time.
      const { blockHeight } = await client.getChainTip();
      const issued = Number(await blockTime(blockHeight - 1n, client.getBlockByHeight) / 1_000_000_000n);
      const signed = await signKey(owner, {
        app, key: wallet.account.address, place: new TextDecoder().decode(name), issued, ends: issued + seconds,
      });
      return run(wallet, allow.invocation(address, gas(), signed), allow);
    },

    /** The session key no longer acts for anyone in this app. */
    async dropKey(wallet: Wallet, app: ContractAddress) {
      const { leave } = FlybyKeys.v0_1;
      return run(wallet, leave.invocation(engineAddress(status.keys), gas(), { app }), leave);
    },

    /** The Stellar account a key acts for in an app right now, if any. */
    async accountOf(app: ContractAddress, key: ContractAddress) {
      const ask = { client, address: engineAddress(status.keys), args: { app, key } };
      const { value } = await FlybyKeys.v0_1.account.view(ask);
      return value ? fromEngine(value) : undefined;
    },

    /** What the hub keeps of a record while it is away: its delegation, how often it was
     * committed and the last state. Nothing once it is home. `key` is what the app's
     * contract on Stellar names it by. Throws if another session has it, as its number means
     * another record here. */
    async record(app: string, key: Uint8Array) {
      const held = (await hub.record({ app, key })).result;
      if (held && held.operator !== status.operator) throw new Error("Another session has this record: open it with `findSession`");
      return held;
    },

    /** The feeds as they are now. */
    async feeds() {
      return (await statusOf(url)).feeds;
    },

    /** Throws a `NotTaken` while the session is nearly out of room, or waits for its computer's clock. Ask before you hand a record over, as it would come
     * straight back. */
    async hasRoom() {
      hasRoom(await statusOf(url));
    },

    /** Waits until the session has a record that was handed to it. One from an earlier visit
     * may be on its way home instead: then `left` says when it got there, and this is false. */
    async arrived(delegation: bigint, left?: () => Promise<boolean>) {
      const ask = { client, address: engineAddress(status.port), args: { delegation } };
      let [here, isLater] = [false, false];
      await until(left ? 500 : 100, async () => {
        // The first look is for whoever waits, the others are a loop's.
        if (isLater) await reach.turn();
        isLater = true;
        here = Boolean((await FlybyPort.v0_1.delegation.view(ask)).value);
        return here || Boolean(await left?.());
      });
      return here;
    },

    /** Wait for this before each look of a loop of your own. It takes no time while the session answers. While it doesn't, this waits up to
     * a second for it and then throws, and one question goes out for all loops of the page. */
    turn,

    /** What a player holds. After a call or an event, pass its block as `since`. */
    balance,

    /** Streams new events of some contracts until the returned function is called. */
    follow: followed,

    /** Tells once too many streams are open for this page to get its own, on the visitor's network or in the whole session, also if that is
     * so already, and once it has it or follows nothing any more. Returns a function that ends that. */
    onCrowded(told: (isCrowded: boolean, full?: "network" | "session") => void) {
      // Two parts of a page may give the same function.
      const one: typeof told = (...now) => told(...now);
      tellCrowded.set(one, undefined);
      tell();
      return () => { tellCrowded.delete(one); };
    },

    /** Keeps `show` up to date with what `read` gives: at first, and after events of the contracts.
     * Reads never overlap, so an older state never replaces a newer one. `again` reads once more,
     * and is done once a read that began after it is shown. One that fails is tried again each second. */
    watch<T>({ contracts, read, show, take }: WatchOptions<T>) {
      let stopped = false;
      const again = oneAtATime(async () => {
        while (!stopped) {
          try {
            await reach.turn();
            if (stopped) return;
            const state = await read();
            if (!stopped) show(state);
            return;
          } catch (e) {
            console.warn("Could not read the state, trying once more:", e);
            await reach.rest(1000);
          }
        }
      });
      const soon = () => void again();
      const unfollow = followed({
        contracts,
        connected: soon,
        take: (events) => {
          let reads = true;
          try {
            reads = take?.(events) !== false;
          } finally {
            if (reads) soon();
          }
        },
      });
      // A gateway that is full may refuse the stream, and still answer this.
      soon();
      const stop = () => {
        stopped = true;
        unfollow();
      };
      return { again, stop };
    },
  };
}

/** Makes every read of a client show at least the newest block it was told of: a busy engine
 * confirms a block, and streams its events, some milliseconds before reads show it. */
function readFrom(client: Client) {
  let seen = 0n;
  async function fresh<T extends { stateBlockHeight: bigint }>(read: () => Promise<T>) {
    const wanted = seen;
    for (const end = Date.now() + 2000; ; await new Promise((done) => setTimeout(done, 10))) {
      const answer = await read();
      if (answer.stateBlockHeight >= wanted) return answer;
      if (Date.now() < end) continue;
      // An engine that stopped may have lost its last blocks.
      if (seen === wanted) seen = answer.stateBlockHeight;
      return answer;
    }
  }
  const { simulateInvocation, simulateInvocations } = client;
  Object.assign(client, {
    simulateInvocation: (...ask: Parameters<typeof simulateInvocation>) => fresh(() => simulateInvocation(...ask)),
    simulateInvocations: (...ask: Parameters<typeof simulateInvocations>) => fresh(() => simulateInvocations(...ask)),
  });
  return (block: bigint) => {
    if (block > seen) seen = block;
  };
}

/** Those who ask while the work runs share one more run, begun after it. */
function oneAtATime(work: () => Promise<void>) {
  let running: Promise<void> | undefined;
  let next: Promise<void> | undefined;
  return function ask(): Promise<void> {
    if (!running) return (running = work().finally(() => (running = undefined)));
    return (next ??= running.catch(() => {}).then(() => {
      next = undefined;
      return ask();
    }));
  };
}

/** Opens the session that holds a record now, wherever it runs: the hub on Stellar knows the
 * operator, and where it answers. `on` can be any session's `status`. Gives nothing if the record is home. */
export async function findSession(on: Pick<Status, "network" | "hub">, app: string, key: Uint8Array, options?: OpenOptions) {
  const hub = openHub(on.network, on.hub);
  const held = (await hub.record({ app, key })).result;
  if (!held) return;
  const { operator } = held;
  const url = (await hub.url({ operator })).result;
  if (!url) throw new Error(`Operator ${operator} has the record, and has not said where it answers`);
  return openFlyby(url.replace(/\/+$/, ""), { ...options, expect: { hub: on.hub, operator, network: on.network } });
}

/** Asks again every so many milliseconds, for a minute and a half at most. An ask that fails is only one more try. */
export async function until(every: number, met: () => Promise<boolean>) {
  let why: unknown;
  for (const end = Date.now() + 90_000; Date.now() < end; await new Promise((done) => setTimeout(done, every))) {
    try {
      if (await met()) return;
      why = undefined;
    } catch (e) {
      why = e;
    }
  }
  throw new Error("This is taking longer than it should", { cause: why });
}

export function engineAddress(base58: string) {
  const address = fromBase58(base58, 32) as ContractAddress;
  // The decoder does not check the length itself.
  if (address.length !== 32) throw new Error(`Not an engine address: ${base58}`);
  return address;
}

/** Who has too many streams open. */
type Full = "network" | "session";

/** A line is given up on after this long without a word, and sooner at a gateway that tells twice a second that it goes on. */
const SILENT_MS = 60_000;
const BEATLESS_MS = 8000;
/** One that is refused is asked for this often as closely as any other, ten seconds long, and then with growing pauses up to this. */
const CLOSE_TRIES = 20;
const REFUSED_MS = 30_000;
/** The longest pause if the session is full: it may start anew meanwhile, with room, and nothing tells the page. */
const FULL_MS = 5000;

function follow(
  url: string,
  reach: Reach,
  { contracts, take, connected, heard }: FollowOptions,
  alone: () => boolean,
  showFrom: (block: bigint) => void,
  heardOf: (block: bigint, at: number) => void,
  crowd: (full?: Full) => void,
) {
  const query = contracts.map((c) => `contract=${toBase58(c)}`).join("&");
  const page = globalThis.document as Document | undefined;
  const stop = new AbortController();
  let turn = new AbortController();
  /** Ends the pause before the next try. */
  let goOn = () => {};
  page?.addEventListener("visibilitychange", () => (turn.abort(), goOn()), { signal: stop.signal });
  let refusals = 0;
  let refusedWith = 0;
  /** One more, or the first for this reason. */
  const refusedFor = (status: number) => (refusals = status === refusedWith ? refusals + 1 : 1, refusedWith = status, refusals);
  let { returns } = reach;
  let longest = REFUSED_MS;
  // It may be another network, which refused nothing.
  if (page) globalThis.addEventListener?.("online", () => (refusals = 0, goOn()), { signal: stop.signal });
  let failed = false;
  let pause = 500;
  let failedAt = Number.NEGATIVE_INFINITY;
  /** Runs what the app gave. Its mistake is no lost line: to open another would lose events and hide it.
   * It may have missed the rest of the events, though, so it reads its state again. */
  function own(run: () => void) {
    try {
      return run();
    } catch (e) {
      console.error("The app failed at an event of Flyby's stream:", e);
    }
    if (failed) return;
    failed = true;
    // One that fails at every event would ask all the time.
    pause = performance.now() - failedAt > 60_000 ? 500 : Math.min(2 * pause, 30_000);
    failedAt = performance.now();
    setTimeout(() => {
      failed = false;
      void ready();
    }, pause);
  }
  async function ready() {
    const mine = turn;
    for (let isAgain = false; mine === turn && !mine.signal.aborted; isAgain = true) {
      try {
        if (isAgain) await reach.turn(mine.signal);
        return await connected?.();
      } catch (e) {
        console.warn("Could not read the state again, trying once more:", e);
        await reach.rest(1000, mine.signal);
      }
    }
  }
  void (async () => {
    let silence: ReturnType<typeof setTimeout> | undefined;
    let most = SILENT_MS;
    while (!stop.signal.aborted) {
      turn = new AbortController();
      // A lost network does not say so.
      const wait = () => {
        clearTimeout(silence);
        silence = setTimeout((mine: AbortController) => (reach.lost(), mine.abort()), most, turn);
      };
      try {
        await reach.turn(turn.signal);
        wait();
        const quiet = alone() ? "&background" : "";
        let opened = clock();
        let isAnswered = false;
        const { signal } = turn, mine = turn;
        // One that went out while the session was gone may hang long after it's back.
        void reach.rest(SILENT_MS, signal).then(() => isAnswered || mine.abort());
        const answer = await reach.ask(() => fetch(`${url}/events?${query}${quiet}`, { signal }).finally(() => (isAnswered = true)), signal);
        const why = answer.ok ? "" : await answer.text();
        // It has lost all its streams meanwhile, so there may be room.
        if (returns !== reach.returns) [refusals, returns] = [0, reach.returns];
        // A contract that logs too much gets the same status, and is not the network's.
        if (answer.status === 429 && why.startsWith("Too many")) {
          longest = REFUSED_MS;
          // The first may only be a page before this one that has just closed.
          if (refusedFor(429) > 1) crowd("network");
        } else if (why.startsWith("This session is full")) {
          longest = FULL_MS;
          if (refusedFor(503) > 1) crowd("session");
        } else if (answer.ok) {
          // Nothing else ends it, as a line that is lost in between.
          refusals = 0;
          crowd();
        }
        if (!answer.ok || !answer.body) throw new Error(why);
        // Not `for await`, which Safari learned late.
        const text = answer.body.pipeThrough(new TextDecoderStream()).getReader();
        let rest = "";
        for (;;) {
          const { done, value } = await text.read();
          if (done) break;
          wait();
          const lines = (rest + value).split("\n");
          rest = lines.pop()!;
          for (const line of lines) {
            if (line.startsWith(": at ")) {
              // It may have been on its way for seconds, so it says how long after it had our question it looked.
              const [block, after] = line.slice(5).split(" ");
              if (after) {
                // No answer comes before its question, so if this seems to, the gateway's clock runs faster than ours.
                opened = Math.min(opened, clock() - Number(after));
                heardOf(BigInt(block!), opened + Number(after));
              }
              if (most !== BEATLESS_MS) {
                most = BEATLESS_MS;
                wait();
              }
            }
            if (/^(data|: at|: ready)/.test(line)) own(() => heard?.());
            if (line.startsWith(": ready")) {
              // The gateway may be another version than before, which has to show anew that it tells this often.
              most = SILENT_MS;
              wait();
              // No event of that block or before will come, so what is read now has to show it.
              showFrom(BigInt(line.slice(7).trim() || 0));
              void ready();
            }
            if (line.startsWith("data: ")) {
              const events = JSON.parse(line.slice(6)).map(fromWire);
              own(() => take(events));
            }
          }
        }
      } catch (e) {
        if (stop.signal.aborted) return;
        if (turn.signal.aborted) {
          // The line may be that slow, so the next one gets longer.
          most = Math.min(SILENT_MS, 2 * most);
          continue;
        }
        console.warn("Flyby stream lost, reconnecting:", e);
        // Whoever comes back has refused nothing yet.
        if (reach.isGone) refusals = 0;
      } finally {
        clearTimeout(silence);
        // One that failed on our side is still open at the gateway, which allows only so many.
        turn.abort();
      }
      if (stop.signal.aborted) return;
      const pause = new AbortController();
      goOn = () => pause.abort();
      await reach.rest(Math.min(longest, 500 * 2 ** Math.max(0, refusals - CLOSE_TRIES)), pause.signal);
    }
  })();
  return () => {
    stop.abort();
    turn.abort();
    goOn();
    crowd();
  };
}

interface WireEvent {
  contract: string;
  topics: string[];
  data: string;
  block: number;
  tx: string;
}

function fromWire({ topics, data, ...rest }: WireEvent): StreamEvent {
  return { ...rest, topics: topics.map(fromHex), data: fromHex(data) };
}

function fromHex(hex: string) {
  return Uint8Array.from(hex.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16));
}
