// The public side of a session: engine calls, live events, status and faucet.

import { open as openFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { isIPv6 } from "node:net";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { type Client, engineAddress, isAtWork, NoAnswer, NotTaken, type Status } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { StrKey } from "@stellar/stellar-sdk";
import { hashOf, MEMBER, whatIsAsked } from "./council.ts";
import type { Call, Line } from "./line.ts";
import { type Journal, MOST_BLOCKS, refused, type WaysOut } from "./journal.ts";
import { type Names, NotNamed } from "./names.ts";
import { startNews } from "./news.ts";
import type { Packs } from "./packs.ts";
import type { Pace } from "./pace.ts";
import { giftsFor, type Room, shortOf } from "./space.ts";
import { Unsure } from "./stock.ts";
import { allOf, byBlock, type EngineEvent, tail, UNWANTED_MS } from "./tail.ts";
import { TORN, VIEW_TRIES } from "./whole.ts";
import { within } from "./within.ts";

/** The node also answers calls that move its clock and mint tokens, so only
 * these get through. */
const ALLOWED = new Set([
  "getBalance",
  "getBlockByHeight",
  "getChainConfig",
  "getChainTip",
  "getContractArtifact",
  "getContractDeployment",
  "getEffectiveContract",
  "getEvents",
  "getNetworkInfo",
  "getRegisteredAuth",
  "getServerLimits",
  "getStorage",
  "getTransactionInput",
  "getTransactionReceipt",
  "getTransactionStatus",
  "getTransactionsByBlock",
  "getTransactionsByRootAddress",
  "getVersionInfo",
  "sendTransaction",
  "simulateInvocation",
  "simulateInvocations",
]);

const MAX_BODY = 1_000_000;
/** One who is still sending does not hear an answer, so this much is read of a request that is too large. */
const MOST_READ = 10 * MAX_BODY;
/** Bytes of requests not yet whole, from one place and from all, and how long one may take. */
const MAX_UNREADY_EACH = 16_000_000;
const MAX_UNREADY = 200_000_000;
const WHOLE_MS = 15_000;
/** A longer body counts as more calls, as it takes longer to read and write out again. */
export const BYTES_A_CALL = 20_000;
/** So does a long answer, which only has to be passed on. A page of 200 events is about this long. */
const ANSWERED_A_CALL = 100_000;
/** What a read of blocks counts as whose caller left before the end, as nobody knows how far it came. */
const LEFT_READ = 100;
const MAX_STREAMS = 1000;
const MAX_STREAMS_EACH = 250;
/** Different contracts watched from one place: each 25 cost a query every few milliseconds. */
const MAX_WATCHED_EACH = 50;
/** Reads of whole blocks at once, each of which is hundreds of questions to the engine. */
const MAX_BLOCK_READS = 32;
/** For a whole range too, or four times this would be all of them. */
const MAX_BLOCK_READS_EACH = 8;
/** Reads of the state at once, one from each place, and how long one may take. It can be many megabytes. */
const MAX_STATES = 8;
const STATE_MS = 600_000;
/** A question about an unfinished call is held for only this many at once from one place. */
export const MAX_HELD_EACH = 64;
/** With an engine that does not tell of its blocks, each of them asks it over and over. */
export const MAX_HELD_ASKING = 32;
/** Other questions to the engine at once from one place. */
const MAX_ASKED_EACH = 100;
/** Bytes of calls from one place, all of which stay on the disk: a second, and at once. */
export const KEPT_BYTES = 300_000;
const KEPT_BYTES_BURST = 10_000_000;
/** When the disk runs low, a byte counts for this many. */
const SCARCE = 20;
const FULL = "This session has nearly run out of room, so until its operator makes room it";
/** Cash-outs a second for each caller while nothing else is taken, how many at once (as many as fit one call), and how many times as much from all. */
const EXITS = 0.5;
const EXITS_BURST = 16;
const EXITS_FROM_ALL = 20;
/** Bytes of answers that one place, or all, may leave unread, and for how long. */
const MAX_UNREAD_EACH = 48_000_000;
const MAX_UNREAD = 400_000_000;
const UNREAD_MS = 30_000;
/** Contracts that log too much to be read with the others get a line of their own, so many at once. */
const MAX_LANES = 20;
const LANE_POLL_MS = 50;
/** Followers of a contract that stays this far behind are cut off, and read its state afresh. */
const BEHIND_MS = 10_000;
/** One that no line is left for is let alone for this long. */
const REST_MS = 60_000;
/** Names asked for at once, and new ones an hour: of one player, and from one place, where many may play. */
const MAX_NAMES = 100;
const RENAMES = 5;
const RENAMES_EACH = 300;
const ALIVE_MS = 25_000;
/** Every stream is told this often that the session goes on, as long as it makes blocks. */
const BEAT_MS = 500;
const MAX_CONTRACTS = 8;
/** A reader this far behind is cut off; it reconnects and reads the state afresh. */
const MAX_BACKLOG = 1_000_000;
const POLL_MS = 5;
/** So few calls at once are asked about more often, as each question costs the engine and us. */
const QUICK_MS = 2;
const QUICK_HELD = 8;
/** A call that has not run after a few blocks is asked about less often. */
const SLOW_AFTER_MS = 100;
const SLOW_POLL_MS = 25;
const RECEIPT_MS = 1;
/** How long a question about an unfinished transaction is held for an answer,
 * so callers need not ask over and over. */
const HOLD_MS = 500;
/** An engine that gives no answer for this long gives none. */
const ANSWER_MS = 10_000;
const UNFINISHED = /"status":"(pending|retry|recentFailure|unknown)"/;
/** What the node says of a call that lost to another in its block. It soon forgets
 * such a call, so the gateway sends it again; one signed call never runs twice. */
const CLASHED = /"status":"(retry|unknown)"/;
/** What it says of events that it has let go. It doesn't say which are left. */
const GONE = /"kind":"historyUnavailable"/;
/** What it says of a call that it refused, never saw, or gave up. */
const NOT_TAKEN = new Set(["unknown", "dropped", "recentFailure"]);
const RESEND_MS = 20;
/** How long a call that clashes is tried again, and more bytes than such calls have. */
const KEEP_MS = 10_000;
const KEEP_BYTES = 16_384;

/** What one address may do, unless the operator says otherwise. */
export const LIMITS: NonNullable<ServerOptions["limits"]> = { callsPerSecond: 400, faucetPerHour: giftsFor() };

export interface ServerOptions {
  /** Where members of the council call, and the keys of those who are to join it. */
  line?: Line;
  joining?: () => string[];
  port: number;
  host: string;
  /** The private node, and what keeps the signatures of the calls it is sent. */
  node: string;
  journal: Journal;
  /** The first block whose events and receipts the engine still has, and where those before it are. */
  oldest: () => number;
  packs: Pick<Packs, "blocks">;
  /** The file with what all contracts stored a while ago. */
  state: () => Promise<{ name: string; path: string } | undefined>;
  client: Client;
  pace: Pace;
  status: Omit<Status, "block" | "freeGb" | "memory" | "full" | "cashOuts" | "link">;
  room: () => Room;
  cashOuts: () => Status["cashOuts"];
  link: () => Status["link"];
  /** Whether little of the disk or of the engine's memory is left. */
  isLow: () => boolean;
  /** Whether they are too full for any call but a cash-out. */
  isFull: () => boolean;
  /** What may still be called then. */
  waysOut: () => WaysOut;
  names: Names;
  /** Funds an engine account, and a Stellar one if given, and tells whether the XLM came.
   * `own` is a program on this machine, or a member of the council. Without `tokens` it gets the usual gift. */
  faucet: (engine: ContractAddress, stellar: string | undefined, own: boolean, tokens?: number, xlm?: number) => Promise<boolean | void>;
  /** The XLM that the faucet has. */
  xlmLeft: () => Promise<number>;
  /** Take the caller's address from the proxy in front of this server. */
  behindProxy: boolean;
  limits?: { callsPerSecond: number; faucetPerHour: number; streams?: number };
  /** Without a proxy, all on this machine share one address: its apps, and whoever tries them. How many times as much they may do. */
  here?: number;
  onError: (error: unknown) => void;
}

class Refusal extends Error {
  code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

interface Stream {
  who: string;
  /** By name. */
  wanted: Map<string, ContractAddress>;
  response: ServerResponse;
  /** When it was asked for, by `performance.now()`. */
  opened: number;
  /** It is told what happens after this block. Not set until every read includes its contracts. */
  since?: bigint;
}

export async function startServer(options: ServerOptions) {
  const { client, pace, limits = LIMITS, here } = options;
  const mostHeld = () => (news.isOn() ? MAX_HELD_EACH : MAX_HELD_ASKING);
  const calls = allowance(limits.callsPerSecond, limits.callsPerSecond * 2, here);
  // With more memory more may come at once, but one address must not fill it within hours.
  const gifts = allowance(Math.min(limits.faucetPerHour, giftsFor("2G")) / 3600, limits.faucetPerHour, here);
  const coins = allowance(XLM_EACH / 3600, XLM_EACH, here);
  const bytes = allowance(KEPT_BYTES, KEPT_BYTES_BURST, here);
  const proofs = allowance(limits.callsPerSecond, limits.callsPerSecond * 2);
  const exiting = allowance(EXITS, EXITS_BURST);
  const renames = allowance(RENAMES / 3600, RENAMES);
  const renamesFrom = allowance(RENAMES_EACH / 3600, RENAMES_EACH, here);
  const its = (options.status.council?.members ?? []).map(({ key }) => key);
  /** Those who are to join run the session's blocks too, and as many as it has. */
  const councilKeys = () => [...its, ...(options.joining?.() ?? [])];
  const held = tally();
  const asked = tally();
  const unready = tally();
  const unread = tally();
  const lanes = new Map<string, { told: bigint; needed: number; close: () => void; stop: () => Promise<void> }>();
  /** Contracts that logged more than can be passed on, and until when they are left alone. */
  const busy = new Map<string, number>();
  const streams = new Set<Stream>();
  const maxStreams = limits.streams ?? MAX_STREAMS;
  const readers = tally();
  const states = new Set<string>();
  /** Counted once a second at most, as there can be a million. */
  let counted: { at: number; value: Status["cashOuts"] } | undefined;
  const cashOuts = () => {
    if (!counted || performance.now() > counted.at + 1000) counted = { at: performance.now(), value: options.cashOuts() };
    return counted.value;
  };

  const news = startNews(options.node, options.onError);
  const beat = byBlock(options.status.blockMs, POLL_MS);
  /** Ends the rest between two reads, for whoever comes meanwhile. */
  let look = () => {};
  const rest = (ms: number) =>
    new Promise<void>((done) => {
      const timer = setTimeout(done, ms);
      look = () => {
        clearTimeout(timer);
        done();
      };
    });

  let beaten = { at: 0, block: -1n };
  /** Says `block`, which was the newest `age` milliseconds ago, and how long after a stream's opening that was: only so can a page
   * tell a line that was held up. */
  function goesOn(block: bigint, age: number) {
    const at = performance.now();
    // Until a read has worked, nobody knows the age.
    if (!Number.isFinite(age) || block <= beaten.block || at < beaten.at + BEAT_MS) return;
    beaten = { at, block };
    for (const stream of streams) if (stream.since !== undefined) write(stream.response, `: at ${block} ${Math.floor(at - age - stream.opened)}\n\n`);
  }

  /** Calls sent lately, by hash, oldest first. */
  const sent = new Map<string, { params: unknown; until: number; next: number }>();

  const stopTail = tail(
    client,
    (told) => {
      const all = new Map<string, ContractAddress>();
      for (const stream of streams) {
        let since = told;
        for (const [name, c] of stream.wanted) {
          const lane = lanes.get(name);
          if (!lane) all.set(name, c);
          else if (lane.told > since) since = lane.told;
        }
        // Said only now that every later read includes this stream's contracts.
        if (stream.since === undefined) stream.response.write(`: ready ${since}\n\n`);
        stream.since ??= since;
      }
      return allOf([...all.values()]);
    },
    async (age, newest, isWanted) => {
      goesOn(newest, age);
      // One that came during the read is told at once from where it hears.
      return [...streams].some((s) => s.since === undefined) || (news.isOn() ? news.after(newest, HOLD_MS) : rest(isWanted ? beat(age) : UNWANTED_MS));
    },
    (events, behind) => {
      const wire = events.map(toWire);
      pass(wire);
      if (!behind) return;
      // They are read together, so one that logs without end would hold up every other.
      const [loudest] = [...Map.groupBy(wire, (e) => e.contract)].reduce((a, b) => (b[1].length > a[1].length ? b : a));
      if (lanes.size >= MAX_LANES) {
        // One that would keep up beside the others keeps none from a line. Its followers come back at once, to the shared one.
        const [name, lane] = [...lanes].reduce((a, b) => (b[1].needed < a[1].needed ? b : a));
        if (performance.now() > lane.needed + BEHIND_MS) {
          cutOff(name);
          lane.close();
        }
      }
      if (lanes.size < MAX_LANES) return setApart(loudest, BigInt(wire.at(-1)!.block));
      busy.set(loudest, Date.now() + REST_MS);
      cutOff(loudest);
    },
    options.onError,
  );

  function pass(events: ReturnType<typeof toWire>[]) {
    // Written out once for all who follow the same, as most of a crowd does.
    const lines = new Map<string, Buffer | undefined>();
    for (const stream of streams) {
      const { since } = stream;
      if (since === undefined) continue;
      const key = `${since < events[0]!.block ? "" : since} ${[...stream.wanted.keys()].join()}`;
      if (!lines.has(key)) {
        const mine = events.filter((e) => stream.wanted.has(e.contract) && e.block > since);
        lines.set(key, mine.length ? Buffer.from(`data: ${JSON.stringify(mine)}\n\n`) : undefined);
      }
      const line = lines.get(key);
      if (line) write(stream.response, line);
    }
  }

  function cutOff(contract: string) {
    for (const stream of streams) {
      if (!stream.wanted.has(contract)) continue;
      streams.delete(stream);
      stream.response.destroy();
    }
  }

  /** Reads a contract by itself from here on, for as long as anyone follows it. */
  function setApart(contract: string, told: bigint) {
    const filters = allOf([parseAddress(contract)]);
    let keptUp = performance.now();
    const close = () => {
      lanes.delete(contract);
      void lane.stop();
    };
    const lane = {
      told,
      needed: performance.now(),
      close,
      stop: tail(
        client,
        (told) => {
          lane.told = told;
          if (![...streams].some((s) => s.wanted.has(contract))) close();
          return filters;
        },
        LANE_POLL_MS,
        (events, behind) => {
          pass(events.map(toWire));
          lane.told = events.at(-1)!.blockHeight;
          if (behind) lane.needed = performance.now();
          else keptUp = performance.now();
          if (performance.now() < keptUp + BEHIND_MS) return;
          cutOff(contract);
          close();
        },
        options.onError,
        told + 1n,
      ),
    };
    lanes.set(contract, lane);
  }

  function json(who: string, response: ServerResponse, value: unknown) {
    if (hasLeft(response)) return;
    const answer = Buffer.from(typeof value === "string" ? value : JSON.stringify(value));
    if (!unread.fits(who, MAX_UNREAD_EACH, answer.length) || (unread.all() + answer.length > MAX_UNREAD && !isKnown(who))) {
      throw new Refusal(503, "Too many answers wait to be read");
    }
    unread.add(who, answer.length);
    const late = setTimeout(() => socketOf(response)?.destroy(), UNREAD_MS);
    whenGone(response, () => {
      clearTimeout(late);
      unread.add(who, -answer.length);
    });
    response.writeHead(200, { "content-type": "application/json" });
    response.end(answer);
  }

  const server = createServer(async (request, response) => {
    response.setHeader("access-control-allow-origin", "*");
    response.setHeader("access-control-allow-headers", "content-type");
    response.setHeader("access-control-max-age", "86400");
    if (request.method === "OPTIONS") return void response.writeHead(204).end();
    try {
      await route(request, response);
    } catch (e) {
      if (hasLeft(response)) return;
      const known = e instanceof Refusal || e instanceof NotNamed;
      if (!known) options.onError(e);
      if (response.headersSent) return void response.destroy();
      // The rest of an unread request would be taken for the caller's next one.
      if (!request.complete) response.setHeader("connection", "close");
      response.writeHead(known ? e.code : 502, { "content-type": "text/plain" });
      response.end(known ? e.message : "The session did not answer");
    }
  });

  /** No commit or cash-out goes to Stellar while the council is behind, so visitors must not crowd it out. */
  async function member(from: string, request: IncomingMessage, query: string) {
    const header = request.headers[MEMBER];
    const members = councilKeys();
    if (!header || !members.length || !proofs(from)) return;
    const hash = hashOf(query);
    if (!String(header).startsWith(hash)) return;
    for (const [i, key] of members.entries()) if (await whatIsAsked(header, StrKey.decodeEd25519PublicKey(key))) return `${KNOWN}${i + 1}`;
  }

  async function route(request: IncomingMessage, response: ServerResponse) {
    const url = URL.parse(request.url ?? "/", "http://gateway");
    const from = caller(request, options.behindProxy);
    const isTheirs = url?.pathname === "/blocks" || (url?.pathname === "/council" && request.method === "POST");
    const who = (isTheirs && await member(from, request, url.search)) || from;
    if (!calls(who)) throw new Refusal(429, "Too many calls");
    if (!url) throw new Refusal(400, "Not an address");
    const background = url.searchParams.has("background");
    switch (`${request.method} ${url.pathname}`) {
      case "GET /status": {
        if (url.searchParams.has("shown")) pace.shown();
        if (url.searchParams.has("open")) pace.held();
        const { blockHeight } = await client.getChainTip({}, { signal: AbortSignal.timeout(ANSWER_MS) });
        return json(who, response, { ...options.status, ...(options.status.council && options.line && { council: { ...options.status.council, ...atWork(options.line, its, Number(blockHeight)) } }), ...(pace.alone() && { resting: true }), block: Number(blockHeight), ...(options.oldest() > 1 && { oldestBlock: options.oldest() }), ...options.room(), ...(options.isFull() && { full: true }), cashOuts: cashOuts(), link: options.link() });
      }
      case "POST /rpc": {
        if (!background) await pace.called();
        const answer = await forward(who, await read(who, request), response, url.searchParams.has("receipt"));
        if (typeof answer === "string") calls(who, answer.length / ANSWERED_A_CALL, true);
        return json(who, response, answer);
      }
      case "GET /blocks": {
        const from = Number(url.searchParams.get("from"));
        if (!Number.isSafeInteger(from) || from < 1) throw new Refusal(400, "Name the first block with from=");
        const call = Number(url.searchParams.get("call") ?? 0);
        if (!Number.isSafeInteger(call) || call < 0) throw new Refusal(400, "Not a number of a call");
        if ((readers.all() >= MAX_BLOCK_READS && !isKnown(who)) || readers.of(rangeOf(who)) >= MAX_BLOCK_READS_EACH) {
          throw new Refusal(429, "Too many reads of blocks at once");
        }
        readers.add(who, 1);
        const left = new AbortController();
        whenGone(response, () => left.abort());
        try {
          const oldest = options.oldest();
          let blocks = from < oldest ? await options.packs.blocks(from, call) : await options.journal.blocks(from, MOST_BLOCKS, call, left.signal).catch((e) => {
            if (from >= options.oldest()) throw e;
            return [];
          });
          // They went while they were read, so that calls can be missing.
          if (from >= oldest && from < options.oldest()) blocks = await options.packs.blocks(from, call);
          if (from < options.oldest() && !blocks.length) throw new Refusal(410, `Block ${from} is older than this session keeps. The oldest that it has is ${options.oldest()}`);
          // Each is a few questions to the engine, and so is each call in it.
          calls(who, blocks.reduce((sum, block) => sum + 0.1 + block.calls.length / 4, 0), true);
          const answer = JSON.stringify(blocks);
          calls(who, answer.length / ANSWERED_A_CALL, true);
          return json(who, response, answer);
        } catch (e) {
          if (left.signal.aborted) calls(who, LEFT_READ, true);
          throw e;
        } finally {
          readers.add(who, -1);
        }
      }
      case "GET /state": {
        if (states.size >= MAX_STATES || states.has(rangeOf(who))) throw new Refusal(429, "Too many reads of the state at once");
        states.add(rangeOf(who));
        whenGone(response, () => states.delete(rangeOf(who)));
        const state = await options.state();
        if (!state) throw new Refusal(404, "The engine has written down no state yet. Begin with the first block");
        const file = await openFile(state.path);
        try {
          const { size } = await file.stat();
          calls(who, size / ANSWERED_A_CALL, true);
          response.writeHead(200, { "content-type": "application/octet-stream", "content-length": size, "content-disposition": `attachment; filename="${state.name}"` });
          // Its file stays readable while it is open, also once the engine has a newer one.
          return void await pipeline(file.createReadStream(), response, { signal: AbortSignal.timeout(STATE_MS) }).catch(() => response.destroy());
        } finally {
          await file.close();
        }
      }
      case "GET /events":
        return open(who, url.searchParams.getAll("contract"), response, background);
      case "POST /faucet": {
        const { engine, stellar, tokens, xlm } = await read(who, request);
        const to = parseAddress(engine);
        if (stellar !== undefined && !StrKey.isValidEd25519PublicKey(stellar)) {
          throw new Refusal(400, "Not a Stellar account");
        }
        if (tokens !== undefined && !(Number.isInteger(tokens) && tokens >= 1 && tokens <= GIFT)) {
          throw new Refusal(400, `Ask for 1 to ${GIFT} tokens`);
        }
        if (xlm !== undefined && !(Number.isInteger(xlm) && xlm >= 1 && xlm <= MOST_XLM)) {
          throw new Refusal(400, `Ask for 1 to ${MOST_XLM} XLM`);
        }
        // What it gives pays for more to be stored. Our own apps need it to start again.
        if (options.isFull() && !isOurs(who)) throw new Refusal(507, `${FULL} gives nothing away`);
        const unsent = (e: unknown) => {
          options.onError(e);
          return new Refusal(424, xlm === undefined ? "The session gave nothing. Ask again" : "The session gave no XLM. Ask again");
        };
        const share = xlm === undefined || who === HERE ? 1 : Math.min(1, (await options.xlmLeft().catch((e) => { throw unsent(e); })) / 3 / XLM_EACH);
        // The limit is there for what can be stored, and for Stellar's own faucet.
        const range = rangeOf(who);
        const size = Math.max(tokens ?? GIFT, COUNTED) / GIFT;
        if (!gifts(range, size)) {
          const minutes = Math.ceil(gifts.secondsTo(range, size) / 60);
          throw new Refusal(429, `Too many faucet requests from your network, which has had its share for now. Try again in ${minutes > 1 ? `${minutes} minutes` : "a minute"}`);
        }
        // Whoever is past it still gets the rest, and can bring XLM from Stellar.
        const more = xlm !== undefined && coins(range, xlm, false, share) ? xlm : undefined;
        // What did not come is not counted. What may have is.
        const giveBack = () => more && coins(range, -more, true);
        const came = await options.faucet(to, stellar, isOurs(who), tokens, more).catch((e) => {
          if (e instanceof Unsure) {
            options.onError(e);
            throw new Refusal(502, "Nobody knows whether the XLM came. Look at the balance before you ask again");
          }
          giveBack();
          // The XLM goes last, so it was not sent. The tokens may have come, and one who asked for no more has to look.
          if (!(e instanceof NotTaken || (e instanceof NoAnswer && xlm !== undefined))) throw e;
          throw unsent(e);
        });
        if (!came) giveBack();
        return json(who, response, { xlm: !!came });
      }
      case "GET /council": {
        const { threshold } = options.status.council ?? { threshold: 1 };
        return json(who, response, { threshold, members: options.line?.shown(its) ?? [], joining: options.line?.shown(councilKeys().slice(its.length)) ?? [] });
      }
      case "POST /council": {
        if (!options.line || !who.startsWith(KNOWN)) throw new Refusal(403, "Not a member");
        const left = new AbortController();
        whenGone(response, () => left.abort());
        const answer = await options.line.take(await read(who, request) as unknown as Call, councilKeys(), left.signal);
        if (!answer) throw new Refusal(403, "Not a member");
        return json(who, response, answer);
      }
      case "GET /names": {
        const accounts = (url.searchParams.get("of") ?? "").split(",");
        if (accounts.length > MAX_NAMES) throw new Refusal(400, `Ask for ${MAX_NAMES} names at most`);
        return json(who, response, { names: options.names.of(accounts), at: Date.now() });
      }
      case "POST /names":
        return json(who, response, {
          name: await options.names.set(await read(who, request), (account) => {
            if (!renamesFrom(who)) return "There are too many new names from your network. Try again in an hour.";
            if (!renames(account)) return "You've changed your name a few times already. Try again in an hour.";
          }),
        });
      default:
        throw new Refusal(404, "Not found");
    }
  }

  async function read(who: string, request: IncomingMessage): Promise<Record<string, any>> {
    const parts: Buffer[] = [];
    let size = 0, held = 0;
    try {
      for await (const part of request) {
        size += part.length;
        if (size > MAX_BODY) {
          parts.length = 0;
          unready.add(who, -held);
          held = 0;
          if (size > MOST_READ) break;
          continue;
        }
        held += part.length;
        unready.add(who, part.length);
        if (!unready.fits(who, MAX_UNREADY_EACH, 0) || unready.all() > MAX_UNREADY) {
          throw new Refusal(429, "Too many requests are still arriving");
        }
        parts.push(part);
      }
    } finally {
      unready.add(who, -held);
      // Also if it was no good, or its caller left.
      calls(who, size / BYTES_A_CALL, true);
    }
    if (size > MAX_BODY) throw new Refusal(413, "Too large");
    try {
      const value = JSON.parse(Buffer.concat(parts).toString());
      if (value && typeof value === "object" && !Array.isArray(value)) return value;
    } catch {}
    throw new Refusal(400, "Expected one JSON object");
  }

  async function forward(who: string, { id, method, params }: Record<string, unknown>, response: ServerResponse, settle: boolean) {
    if (typeof method !== "string" || !ALLOWED.has(method)) {
      return { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } };
    }
    if (method === "sendTransaction") {
      // The operator's own programs settle and pay out.
      if (options.isFull() && !isOurs(who)) {
        const { count, before, isSigned } = options.journal.exits(params, options.waysOut());
        // One it has may have run before the session was full, so it is not turned away as if it never did.
        const again = before !== undefined && (await hasTaken(before));
        if (!count && !again) return refused(id, `${FULL} takes only cash-outs, and the calls that bring money out of its own apps`);
        // They take room too, and a session that fills up stops for good.
        const tooMany = () => refused(id, "Too many cash-outs for a session with this little room. Try again in half a minute");
        if (!again) {
          if (!exiting(who, count)) return tooMany();
          // One that nobody signed is turned away below, and takes nothing from the others.
          if ((await isSigned()) && !exiting("all", count / EXITS_FROM_ALL)) return tooMany();
        }
      }
      const size = JSON.stringify(params ?? null).length;
      if (!bytes(who, options.isLow() ? size * SCARCE : size)) {
        const { low } = shortOf(options.room());
        throw new Refusal(429, `Too many bytes of calls${low ? `. ${low}, so each counts ${SCARCE} times until there is more room` : ""}`);
      }
    }
    const settles = settle && method === "sendTransaction" && held.fits(who, mostHeld());
    const waits = method === "getTransactionStatus" || settles;
    if (!waits && !asked.fits(who, MAX_ASKED_EACH)) throw new Refusal(429, "Too many questions at once");
    const holdMs = waits && held.fits(who, mostHeld()) ? HOLD_MS : 0;
    const left = new AbortController();
    // Nothing more is asked for someone who has left, but what they sent is sent.
    if (method !== "sendTransaction") whenGone(response, () => left.abort());
    const mine = waits ? held : asked;
    mine.add(who, 1);
    let got = 0;
    try {
      return await within(left.signal, ANSWER_MS, async (signal) => {
        const text = await answer(id, method, params, holdMs, signal, (more) => { got += more; });
        return settles ? await withReceipt(who, id, text, signal) : text;
      });
    } finally {
      mine.add(who, -1);
      if (left.signal.aborted) calls(who, got / ANSWERED_A_CALL, true);
    }
  }

  /** Whether the engine took this call and may have run it. One that it refused or gave up never ran, and would now. */
  async function hasTaken(transactionHash: string) {
    if (Date.now() < (sent.get(transactionHash)?.until ?? 0)) return true;
    const { text } = await options.journal.askChecked(options.node, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTransactionStatus", params: { transactionHash } }), AbortSignal.timeout(ANSWER_MS));
    return !NOT_TAKEN.has(JSON.parse(text).result.status);
  }

  async function answer(id: unknown, method: string, params: unknown, holdMs: number, signal: AbortSignal, heard?: (bytes: number) => void) {
    const began = Date.now();
    const ask = async (method: string, params: unknown) => {
      // Rebuilt from its parts, so nothing unchecked reaches the node.
      const { status, text } = await options.journal.askChecked(options.node, JSON.stringify({ jsonrpc: "2.0", id, method, params }), signal, heard);
      if (status !== 200) throw new Error(`The engine answered ${status}`);
      return text;
    };
    for (let tries = 1; ; tries++) {
      const text = await ask(method, params);
      if (method === "sendTransaction") keep(text, params);
      if (method === "getTransactionStatus" && CLASHED.test(text)) {
        const call = sent.get((params as { transactionHash?: string } | undefined)?.transactionHash ?? "");
        if (call && Date.now() >= call.next && Date.now() < call.until) {
          call.next = Date.now() + RESEND_MS * (0.5 + Math.random());
          await ask("sendTransaction", call.params);
        }
      }
      const waited = Date.now() - began;
      const isStatus = method === "getTransactionStatus";
      const again = isStatus
        ? UNFINISHED.test(text) && waited < holdMs
        : method.startsWith("simulate") && TORN.test(text) && tries < VIEW_TRIES;
      if (!again && options.oldest() > 1 && GONE.test(text)) {
        const said = JSON.parse(text);
        if (said.error?.data) said.error.data.oldestIndexedBlockHeight = String(options.oldest());
        return JSON.stringify(said);
      }
      if (!again) return text;
      // One whose block was told of already is about to show it.
      const waits = isStatus && news.isOn() && !(await news.receipt(String((params as { transactionHash?: string }).transactionHash), RESEND_MS));
      if (!waits) await sleep(waited >= SLOW_AFTER_MS ? SLOW_POLL_MS : isStatus && held.all() <= QUICK_HELD ? QUICK_MS : POLL_MS);
    }
  }

  /** The answer to a call that was sent, with its receipt if it runs soon. */
  async function withReceipt(who: string, id: unknown, text: string, signal: AbortSignal) {
    const said = JSON.parse(text);
    const transactionHash = said.result?.transactionHash;
    if (!transactionHash) return text;
    // It was sent, so nothing that goes wrong from here on may say otherwise.
    try {
      // One that tells of its blocks is asked less, and the players of an address share its limit.
      if (!news.isOn()) calls(who, 2, true);
      const whole = (receipt: unknown) => JSON.stringify({ ...said, result: { ...said.result, receipt } });
      const told = news.isOn() && (await news.receipt(transactionHash, RESEND_MS));
      if (told) return whole(told);
      const ask = async (method: string, holdMs: number) => JSON.parse(await answer(id, method, { transactionHash }, holdMs, signal)).result;
      if ((await ask("getTransactionStatus", HOLD_MS))?.status !== "committed") return text;
      let receipt = await ask("getTransactionReceipt", 0);
      // It is there some milliseconds later, sooner than its caller could ask again.
      for (const end = Date.now() + SLOW_AFTER_MS; !receipt && Date.now() < end; receipt = await ask("getTransactionReceipt", 0)) await sleep(held.all() <= QUICK_HELD ? RECEIPT_MS : QUICK_MS);
      return receipt ? whole(receipt) : text;
    } catch {
      return text;
    }
  }

  function keep(answer: string, params: unknown) {
    const now = Date.now();
    for (const [hash, { until }] of sent) {
      if (until > now) break;
      sent.delete(hash);
    }
    const hash = JSON.parse(answer).result?.transactionHash;
    if (!hash || JSON.stringify(params).length > KEEP_BYTES) return;
    sent.delete(hash);
    sent.set(hash, { params, until: now + KEEP_MS, next: now + RESEND_MS });
  }

  function open(who: string, names: string[], response: ServerResponse, background: boolean) {
    if (!names.length || names.length > MAX_CONTRACTS) {
      throw new Refusal(400, `Name 1 to ${MAX_CONTRACTS} contracts`);
    }
    const contracts = names.map(parseAddress);
    for (const [contract, until] of busy) if (until < Date.now()) busy.delete(contract);
    if (contracts.some((c) => busy.has(toBase58(c)))) throw new Refusal(429, "That contract logs too much to follow");
    const range = rangeOf(who);
    const inRange = [...streams].filter((s) => rangeOf(s.who) === range);
    const mine = inRange.filter((s) => s.who === who);
    const watched = (by: Stream[]) => new Set([...by.flatMap((s) => [...s.wanted.keys()]), ...contracts.map((c) => toBase58(c))]).size;
    if (mine.length >= MAX_STREAMS_EACH || watched(mine) > MAX_WATCHED_EACH || watched(inRange) > MAX_WATCHED_EACH * PLACES) {
      throw new Refusal(429, "Too many streams from one place");
    }
    if (streams.size >= maxStreams) {
      // Whoever has the most makes room, so that a few places cannot keep everyone else out: an address, or a range that has more than
      // its four places together. The operator's own programs run the apps for all.
      const others = [...streams].filter((s) => !isKnown(s.who));
      const top = (by: Stream[], of: (who: string) => string) => [...Map.groupBy(by, (s) => of(s.who)).values()].reduce((a, b) => (b.length > a.length ? b : a), []);
      const [one, wide] = [top(others, String), top(others, rangeOf)];
      const most = wide.length / PLACES > one.length ? top(wide, String) : one;
      if (!isKnown(who) && Math.max(one.length, wide.length / PLACES) <= Math.max(mine.length + 1, (inRange.length + 1) / PLACES)) throw new Refusal(503, "This session is full: it shows no more pages live right now. Try again in a minute");
      if (most[0]) {
        streams.delete(most[0]);
        most[0].response.destroy();
      }
    }
    const stream = { who, wanted: new Map(contracts.map((c) => [toBase58(c), c])), response, opened: performance.now() };
    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      "x-accel-buffering": "no",
    });
    streams.add(stream);
    news.wake();
    look();
    if (!background) void pace.called();
    // Anything between here and there may cut a stream that stays silent.
    const alive = setInterval(() => write(response, ":\n\n"), ALIVE_MS);
    whenGone(response, () => {
      clearInterval(alive);
      streams.delete(stream);
    });
    response.flushHeaders();
  }

  server.requestTimeout = WHOLE_MS;
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(options.port, options.host, done);
  });
  return async () => {
    server.close();
    server.closeAllConnections();
    await Promise.all([news.stop(), stopTail(), ...[...lanes.values()].map((lane) => lane.stop())]);
  };
}

/** A response behind another on its connection never says that it closed, if the caller leaves meanwhile. */
const hasLeft = (response: ServerResponse) => response.closed || (socketOf(response)?.destroyed ?? true);
/** A request that was given up on has let go of it, and a response that waits its turn has none yet. */
const socketOf = (response: ServerResponse) => response.socket ?? response.req.socket;

function whenGone(response: ServerResponse, act: () => void) {
  const socket = socketOf(response);
  if (!socket) return act();
  const once = () => {
    response.off("close", once);
    socket.off("close", once);
    act();
  };
  response.on("close", once);
  socket.on("close", once);
}

function write(response: ServerResponse, text: string | Buffer) {
  response.write(text);
  if (response.writableLength > MAX_BACKLOG) response.destroy();
}

function parseAddress(text: unknown) {
  try {
    return engineAddress(String(text));
  } catch {
    throw new Refusal(400, "Not an engine address");
  }
}

function toWire({ event, blockHeight, transactionHash }: EngineEvent) {
  return {
    contract: toBase58(event.address),
    topics: event.topics.map((t) => Buffer.from(t).toString("hex")),
    data: Buffer.from(event.data).toString("hex"),
    block: Number(blockHeight),
    tx: toBase58(transactionHash),
  };
}

/** Test XLM that one request may have on the session at once. */
const MOST_XLM = 1000;
/** And one address at once, and as much again over each hour: 100 for each of 300 players, as a school or an office has one address.
 * But at one moment no more than a third of what is left, so a quarter of what it found: others come too. Over time one address can
 * still empty a faucet that a small limit keeps from filling up. */
export const XLM_EACH = 30_000;
/** Session tokens that a stranger gets from the faucet, unless they ask for fewer. */
export const GIFT = 20;
/** Fewer count as this many, as the test dollars that come with them stay the same. */
const COUNTED = 6;
/** The operator's own programs, which run beside the gateway and do not come through its proxy. */
const OWN = "own";
/** How many of the council are at work, and how many have stopped signing for a reason of the session's. */
export function atWork(line: Line, keys: string[], block: number) {
  const reports = keys.map((key) => line.report(key));
  return {
    on: reports.filter((r) => r && isAtWork(r, block)).length,
    refusing: reports.filter((r) => r?.state === "stopped" || r?.state === "stuck").length,
  };
}

/** Before the number of a member of the council. No address begins like this. */
const KNOWN = "member ";
/** Any program on this machine, when no proxy is said to stand before the gateway. */
const HERE = "here";
const isKnown = (who: string) => who === OWN || who.startsWith(KNOWN);
/** Whether it may be one of the operator's own programs: with no proxy, all on this computer may. */
const isOurs = (who: string) => isKnown(who) || who === HERE;

function caller(request: IncomingMessage, behindProxy: boolean) {
  // One that a proxy we were not told of passed on comes from anywhere.
  if (!request.headers["x-forwarded-for"] && /^(::1$|(::ffff:)?127\.)/.test(request.socket.remoteAddress ?? "")) return behindProxy ? OWN : HERE;
  // The last entry is the one our own proxy added; earlier ones can be made up.
  const forwarded = behindProxy && String(request.headers["x-forwarded-for"] ?? "").split(",");
  const address = (forwarded && forwarded.at(-1)?.trim()) || request.socket.remoteAddress || "";
  if (!isIPv6(address) || address.includes(".")) return address;
  // A home or a server is given a whole range that shares the first four parts.
  const [start = [], end] = address.split("::").map((side) => side.split(":").filter(Boolean));
  const zeros = end ? Array(8 - start.length - end.length).fill("0") : [];
  return [...start, ...zeros, ...(end ?? [])].slice(0, 4).join(":").toLowerCase();
}

/** So many places a range of IPv6 addresses counts as, however many it has: anyone can rent one, and a mobile network has one for many phones. */
const PLACES = 4;
/** Who holds the address, as anyone can rent a range that shares three parts. */
const rangeOf = (who: string) => (who.includes(".") ? who : who.split(":").slice(0, 3).join(":"));

/** Lets each caller but the operator and its council do `perSecond` things on average and `most` at once,
 * and all who are `HERE` together some `times` as much. */
function allowance(perSecond: number, most: number, times = 1) {
  const left = new Map<string, { count: number; at: number; rate: number }>();
  let clearAt = 10_000;
  const now = () => Date.now() / 1000;
  /** What is left for the caller, and for its range. */
  const has = (who: string) => [...new Map([[rangeOf(who), PLACES], [who, who === HERE ? times : 1]])].map(([key, rate]) => {
    const { count, at } = left.get(key) ?? { count: most * rate, at: now() };
    return { key, rate, have: Math.min(most * rate, count + (now() - at) * perSecond * rate) };
  });
  /** Whether it may, for what it costs. What is `done` already is charged whatever is left, but its
   * debt is the caller's alone, as the others of its range did nothing. With a `share` it may use only that part of its allowance. */
  const may = (who: string, cost = 1, done = false, share = 1) => {
    if (isKnown(who)) return true;
    if (left.size > clearAt) {
      for (const [key, { count, at, rate }] of left) if (count + (now() - at) * perSecond * rate >= most * rate) left.delete(key);
      // Or a crowd that is all here lately would be gone through at each call.
      clearAt = Math.max(10_000, 2 * left.size);
    }
    const all = has(who);
    const yes = done || all.every(({ have, rate }) => have - cost >= most * rate * (1 - share));
    for (const { key, rate, have } of all) left.set(key, { count: !yes ? have : key === who ? have - cost : Math.max(0, have - cost), at: now(), rate });
    return yes;
  };
  return Object.assign(may, {
    /** How long until it may again. */
    secondsTo: (who: string, cost: number) => Math.max(...has(who).map(({ have, rate }) => (cost - have) / (perSecond * rate))),
  });
}

/** Adds up something that each caller has going on. */
function tally() {
  const counts = new Map<string, number>();
  let total = 0;
  const of = (who: string) => counts.get(who) ?? 0;
  return {
    of,
    /** Whether `most` for one place leaves room for this many `more` of it. */
    fits: (who: string, most: number, more = 1) => of(who) + more <= most && of(rangeOf(who)) + more <= most * PLACES,
    all: () => total,
    add(who: string, count: number) {
      total += count;
      for (const key of new Set([who, rangeOf(who)])) {
        const now = of(key) + count;
        if (now) counts.set(key, now);
        else counts.delete(key);
      }
    },
  };
}
