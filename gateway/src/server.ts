// The public side of a session: engine calls, live events, status and faucet.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { isIPv6 } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { type Client, engineAddress, type Status } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { StrKey } from "@stellar/stellar-sdk";
import { type Journal, MOST_BLOCKS } from "./journal.ts";
import type { Pace } from "./pace.ts";
import { type EngineEvent, tail } from "./tail.ts";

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
const MAX_STREAMS = 1000;
const MAX_STREAMS_EACH = 50;
/** Different contracts watched from one place: each 25 cost a query every few milliseconds. */
const MAX_WATCHED_EACH = 50;
/** Reads of whole blocks at once, each of which is hundreds of questions to the engine. */
const MAX_BLOCK_READS = 32;
const MAX_BLOCK_READS_EACH = 8;
const ALIVE_MS = 25_000;
const MAX_CONTRACTS = 8;
/** A reader this far behind is cut off; it reconnects and reads the state afresh. */
const MAX_BACKLOG = 1_000_000;
const POLL_MS = 5;
const VIEW_TRIES = 20;
/** How long a question about an unfinished transaction is held for an answer,
 * so callers need not ask over and over. */
const HOLD_MS = 500;
/** What the node says when a block lands while it runs a view. */
export const TORN = /retry the view|simulation could not complete|kSyscallErrorCodeInvalidSyscallInput/;
const UNFINISHED = /"status":"(pending|retry|recentFailure|unknown)"/;
/** What the node says of a call that lost to another in its block. It soon forgets
 * such a call, so the gateway sends it again; one signed call never runs twice. */
const CLASHED = /"status":"(retry|unknown)"/;
const RESEND_MS = 20;
/** Longer than a call stays valid at full speed, and more bytes than calls that clash have. */
const KEEP_MS = 10_000;
const KEEP_BYTES = 16_384;

export interface ServerOptions {
  port: number;
  host: string;
  /** The private node, and what keeps the signatures of the calls it is sent. */
  node: string;
  journal: Journal;
  client: Client;
  pace: Pace;
  status: Omit<Status, "block" | "freeGb" | "cashOuts">;
  freeGb: () => Promise<number>;
  cashOuts: () => Status["cashOuts"];
  /** Funds an engine account, and a Stellar one if given. */
  faucet: (engine: ContractAddress, stellar?: string) => Promise<void>;
  /** Take the caller's address from the proxy in front of this server. */
  behindProxy: boolean;
  limits?: { callsPerSecond: number; faucetPerHour: number; streams?: number };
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
  contracts: ContractAddress[];
  wanted: Set<string>;
  response: ServerResponse;
  ready: boolean;
}

export async function startServer(options: ServerOptions) {
  const { client, pace, limits = { callsPerSecond: 300, faucetPerHour: 30 } } = options;
  const calls = allowance(limits.callsPerSecond, limits.callsPerSecond * 2);
  const gifts = allowance(limits.faucetPerHour / 3600, limits.faucetPerHour);
  const streams = new Set<Stream>();
  const maxStreams = limits.streams ?? MAX_STREAMS;
  /** Where each read of blocks going on was asked from. */
  const readers: string[] = [];
  /** Counted once a second at most, as there can be a million. */
  let counted: { at: number; value: Status["cashOuts"] } | undefined;
  const cashOuts = () => {
    if (!counted || performance.now() > counted.at + 1000) counted = { at: performance.now(), value: options.cashOuts() };
    return counted.value;
  };

  /** Calls sent lately, by hash, oldest first. */
  const sent = new Map<string, { params: unknown; until: number; next: number }>();

  const stopTail = tail(
    client,
    () => {
      const all = new Map<string, ContractAddress>();
      for (const stream of streams) {
        for (const c of stream.contracts) all.set(toBase58(c), c);
        // Said only now that every later read includes this stream's contracts.
        if (!stream.ready) stream.response.write(": ready\n\n");
        stream.ready = true;
      }
      return [...all.values()];
    },
    POLL_MS,
    (events) => {
      const wire = events.map(toWire);
      for (const stream of streams) {
        const mine = wire.filter((e) => stream.wanted.has(e.contract));
        if (!mine.length) continue;
        write(stream.response, `data: ${JSON.stringify(mine)}\n\n`);
      }
    },
    options.onError,
  );

  const server = createServer(async (request, response) => {
    response.setHeader("access-control-allow-origin", "*");
    response.setHeader("access-control-allow-headers", "content-type");
    response.setHeader("access-control-max-age", "86400");
    if (request.method === "OPTIONS") return void response.writeHead(204).end();
    try {
      await route(request, response);
    } catch (e) {
      const known = e instanceof Refusal;
      if (!known) options.onError(e);
      if (response.headersSent) return void response.destroy();
      // The rest of an unread request would be taken for the caller's next one.
      if (!request.complete) response.setHeader("connection", "close");
      response.writeHead(known ? e.code : 502, { "content-type": "text/plain" });
      response.end(known ? e.message : "The session did not answer");
    }
  });

  async function route(request: IncomingMessage, response: ServerResponse) {
    const url = new URL(request.url ?? "/", "http://gateway");
    const who = caller(request, options.behindProxy);
    if (!calls(who)) throw new Refusal(429, "Too many calls");
    const background = url.searchParams.has("background");
    switch (`${request.method} ${url.pathname}`) {
      case "GET /status": {
        const [{ blockHeight }, freeGb] = await Promise.all([client.getChainTip(), options.freeGb()]);
        return json(response, { ...options.status, block: Number(blockHeight), freeGb, cashOuts: cashOuts() });
      }
      case "POST /rpc":
        if (!background) await pace.called();
        return json(response, await forward(await body(request)));
      case "GET /blocks": {
        const from = Number(url.searchParams.get("from"));
        if (!Number.isSafeInteger(from) || from < 1) throw new Refusal(400, "Name the first block with from=");
        if (readers.length >= MAX_BLOCK_READS || readers.filter((r) => r === who).length >= MAX_BLOCK_READS_EACH) {
          throw new Refusal(429, "Too many reads of blocks at once");
        }
        readers.push(who);
        try {
          return json(response, await options.journal.blocks(from, MOST_BLOCKS));
        } finally {
          readers.splice(readers.indexOf(who), 1);
        }
      }
      case "GET /events":
        return open(who, url.searchParams.getAll("contract"), response, background);
      case "POST /faucet": {
        const { engine, stellar } = await body(request);
        const to = parseAddress(engine);
        if (stellar !== undefined && !StrKey.isValidEd25519PublicKey(stellar)) {
          throw new Refusal(400, "Not a Stellar account");
        }
        if (!gifts(who)) throw new Refusal(429, "Too many faucet requests; try again later");
        await options.faucet(to, stellar);
        return json(response, {});
      }
      default:
        throw new Refusal(404, "Not found");
    }
  }

  async function forward({ id, method, params }: Record<string, unknown>) {
    if (typeof method !== "string" || !ALLOWED.has(method)) {
      return { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } };
    }
    const signal = AbortSignal.timeout(10_000);
    const hold = Date.now() + HOLD_MS;
    const ask = async (method: string, params: unknown) => {
      // Rebuilt from its parts, so nothing unchecked reaches the node.
      const answer = await options.journal.fetchChecked(options.node, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
        signal,
      });
      const text = await answer.text();
      if (!answer.ok) throw new Error(`The engine answered ${answer.status}`);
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
      const again =
        method === "getTransactionStatus"
          ? UNFINISHED.test(text) && Date.now() < hold
          : method.startsWith("simulate") && TORN.test(text) && tries < VIEW_TRIES;
      if (!again) return text;
      await sleep(POLL_MS);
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
    const of = Map.groupBy(streams, (s) => s.who);
    const mine = of.get(who) ?? [];
    const watched = new Set([...mine.flatMap((s) => [...s.wanted]), ...contracts.map((c) => toBase58(c))]);
    if (mine.length >= MAX_STREAMS_EACH || watched.size > MAX_WATCHED_EACH) {
      throw new Refusal(429, "Too many streams from one place");
    }
    if (streams.size >= maxStreams) {
      // Whoever has the most makes room, so that a few places cannot keep everyone else out.
      const most = [...of.values()].reduce((a, b) => (b.length > a.length ? b : a));
      if (most.length <= mine.length + 1) throw new Refusal(503, "Too many streams");
      streams.delete(most[0]!);
      most[0]!.response.destroy();
    }
    const stream = { who, contracts, wanted: new Set(contracts.map((c) => toBase58(c))), response, ready: false };
    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      "x-accel-buffering": "no",
    });
    streams.add(stream);
    if (!background) void pace.called();
    // Anything between here and there may cut a stream that stays silent.
    const alive = setInterval(() => write(response, ":\n\n"), ALIVE_MS);
    response.on("close", () => {
      clearInterval(alive);
      streams.delete(stream);
    });
    response.flushHeaders();
  }

  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(options.port, options.host, done);
  });
  return async () => {
    server.close();
    server.closeAllConnections();
    await stopTail();
  };
}

function write(response: ServerResponse, text: string) {
  response.write(text);
  if (response.writableLength > MAX_BACKLOG) response.destroy();
}

function json(response: ServerResponse, value: unknown) {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(typeof value === "string" ? value : JSON.stringify(value));
}

async function body(request: IncomingMessage): Promise<Record<string, any>> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of request) {
    size += part.length;
    if (size > MAX_BODY) throw new Refusal(413, "Too large");
    parts.push(part);
  }
  try {
    const value = JSON.parse(Buffer.concat(parts).toString());
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {}
  throw new Refusal(400, "Expected one JSON object");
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

function caller(request: IncomingMessage, behindProxy: boolean) {
  // The last entry is the one our own proxy added; earlier ones can be made up.
  const forwarded = behindProxy && String(request.headers["x-forwarded-for"] ?? "").split(",");
  const address = (forwarded && forwarded.at(-1)?.trim()) || request.socket.remoteAddress || "";
  if (!isIPv6(address) || address.includes(".")) return address;
  // A home or a server is given a whole range that shares the first four parts.
  const [start = [], end] = address.split("::").map((side) => side.split(":").filter(Boolean));
  const zeros = end ? Array(8 - start.length - end.length).fill("0") : [];
  return [...start, ...zeros, ...(end ?? [])].slice(0, 4).join(":").toLowerCase();
}

/** Lets each caller do `perSecond` things on average and `most` at once. */
function allowance(perSecond: number, most: number) {
  const left = new Map<string, { count: number; at: number }>();
  return (who: string) => {
    const now = Date.now() / 1000;
    if (left.size > 10_000) {
      for (const [key, { count, at }] of left) {
        if (count + (now - at) * perSecond >= most) left.delete(key);
      }
    }
    const { count, at } = left.get(who) ?? { count: most, at: now };
    const have = Math.min(most, count + (now - at) * perSecond);
    left.set(who, { count: have < 1 ? have : have - 1, at: now });
    return have >= 1;
  };
}
