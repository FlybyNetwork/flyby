// A member of the council: runs a session's blocks again on an engine of its own, looks
// up on Stellar what came from there, and signs only what its own engine says too.
//
// The operator's word is taken for nothing but where its contracts are. The engine checks
// the players' signatures, so it cannot make up a call; what it lets in from Stellar has
// to be what the hub said; and its contracts have to be ours, byte for byte.

import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { Keypair, type rpc, StrKey } from "@stellar/stellar-sdk";
import { type ContractAddress, fromBase58, hashContract, isThruputError, rv32Contract, toBase58 } from "@thruputchain/client";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_port.ts";
import { flyby_engine as random_engine } from "@flyby/sdk/bindings/flyby_random.ts";
import { thruput_erc20_if } from "@flyby/sdk/bindings/flyby_token.ts";
import type { Arrival, ContractEvent } from "@flyby/sdk/bindings/stellar/hub/index.js";
import {
  type Client, connect, type CouncilReport, engineAddress, fromEngine, openHub, openRpc, type StellarNetwork, type Status, toEngine,
} from "@flyby/sdk";
import { isArchived, notedSince } from "./absence.ts";
import { engineCode } from "./artifacts.ts";
import { heardUpTo, remembered } from "./bridge.ts";
import { ASKED_BY, askedBy, type Claim, hashOf, MEMBER, MOST_BODY, OTHER_STATE, said, sessionId, type Sent, UNLIKE, whatIsAsked } from "./council.ts";
import { keepLine } from "./line.ts";
import { askAll, type Block, MOST_BLOCKS } from "./journal.ts";
import { Memos } from "./memos.ts";
import { startNewest } from "./newest.ts";
import { checkForRecent, clearPort, died, ENGINE_MEMORY, holdFolder, KEEPS_ALL, neededIn, type NodeOptions, startAt, startNode } from "./node.ts";
import { hasTable } from "./payments.ts";
import { bytesOf } from "./space.ts";
import { sentIn, toStellar } from "./sent.ts";
import { COUNT_LOST, openBooks, type OpenBooks, stateAfter } from "./results.ts";
import { bundleMessage, cashOutMessage, lacksCall, type Results, resultsMessage, runsOurs, wasTakenBack } from "./stellar.ts";
import { type EngineEvent, groups, readEvents } from "./tail.ts";
import { fromText, kept, load, save, toText } from "./text.ts";
import { answered, within } from "./within.ts";

/** A secret that is on Stellar for this long, once it could be opened, has to be on the session. */
const REFUSED_MS = 1_800_000;
/** How long a question is held while we have not come to its block yet. */
const HOLD_MS = 10_000;
const STATE_MS = 600_000;
/** What it keeps of the questions that it didn't sign: the first and the newest. Those that it refused have room of their own, or
 * the operator could push them out with others. */
const MOST_KEPT = { refused: { n: 100, size: 16_000_000 }, others: { n: 1000, size: 64_000_000 } };
const LOOK_MS = 50;
const ANSWER_MS = 30_000;
/** The same for a witness, and how long that rests after a server refused as it was asked too often. */
const WITNESS_LOOK_MS = 1000;
const WITNESS_REST_MS = 10_000;
/** Stellar's servers forget events after about a week, and refuse a place in them from before. */
const KEEP_UP_MS = 60_000;
/** How soon it tries again after that failed, and how long something holds a member up before it says so: an ordinary deposit takes some seconds. */
const AGAIN_MS = 10_000;
const HELD_MS = 20_000;
/** How often it looks for feeds that were added to the session. */
const FEEDS_MS = 600_000;
/** Its line brings the session a word at least twice a second. */
const LAST_MS = 1500;
/** How long an answer of the hub's is waited for before the events are read again. */
const HUB_MS = 1000;
/** Blocks run at once. */
const STEP = 20;
/** How far a block may be ahead of our own clock: time alone pays out money and ends sales. */
const AHEAD_MS = 5000;
/** How far the count of what players won stays behind the blocks. A round of results is about one block, and can take minutes. */
const COUNT_LATE_MS = 600_000;
/** How old a block may be whose results it signs. They say that the session is alive. */
const OLD_MS = 3_600_000;
/** How much later than its own block's time something may be, before a witness says so. */
export const LATE_MS = 300_000;
/** Records looked up on Stellar at once, as the operator's gateway waits for the answer. */
const AT_ONCE = 10;
/** Blocks whose digest is kept: far more than an engine can be behind after a crash. */
const KEPT = 10_000;

export interface MemberOptions {
  /** The contracts this member goes by; the ones beside it unless told otherwise. */
  code?: (name: string) => Uint8Array;
  /** The gateway of the session to watch over. */
  session: string;
  dir: string;
  host: string;
  port: number;
  stellar: StellarNetwork;
  /** What it says of itself to everybody. */
  who?: Pick<CouncilReport, "name" | "by" | "where" | "ours">;
  /** Nobody waits for what it signs. So it asks less often, and asks for a block again before it says that it's a wrong one. */
  isWitness?: boolean;
  /** The session's newest block when a witness last looked. */
  tip?: () => number;
  /** Installs the engine if it's missing, once the folder and the ports are free. */
  install?: (signal: AbortSignal, least: number) => Promise<void>;
  /** Begins at the newest state that the session gives, and not with its first block. Everything before is then taken on trust. */
  recent?: boolean;
  /** For how many hours of running its own engine keeps each block. Without it, for good. */
  keepHours?: number;
  report: (event: object) => void;
  /** It cannot go on, through no fault of the operator. Starting again carries on. */
  onExit: (why: string) => void;
}

/** What it found on its first look, and holds the operator to from then on. */
interface Session {
  /** Where it was found last. */
  address?: string;
  hub: string;
  operator: number;
  account: string;
  /** What its calls are signed for. Older gateways don't say. */
  networkHash?: string;
  port: string;
  tasks: string;
  random: string;
  keys: string;
  tokens: { stellar: string; engine: string }[];
  /** The contracts with its prices. A folder from before they were checked has none. */
  feeds?: string[];
  /** The session's newest block when it told of those. */
  listedAt?: number;
  /** The build that each of them had when it was checked. A folder from before that was kept has none. */
  passed?: Record<string, string>;
  /** The operator's own key, the first the hub knows. */
  signer?: string;
  /** The hashes of our own contracts then: ours may be built anew, and the session's stay as they are. */
  code?: Record<OurName, string>;
}
const { RandomTakenEvent } = random_engine.v0_1;
const { ReceiveEvent } = flyby_engine.v0_1;
const OUR_NAMES = ["flyby_port", "flyby_token", "flyby_feed", "flyby_tasks", "flyby_random", "flyby_keys"] as const;
type OurName = (typeof OUR_NAMES)[number];

/** Why a disagreement may be no lie: our `code` or engine is of another version, or the blocks came `garbled` over the line. */
export type Doubt = "code" | "engine" | "garbled";
/** The operator, or its engine, did something it could not have done honestly. */
class Disagreement extends Error {
  readonly doubt?: Doubt;
  readonly block?: Block;
  constructor(message: string, doubt?: Doubt, block?: Block) {
    super(message);
    this.doubt = doubt;
    this.block = block;
  }
}
/** What our own engine made is not what the session's blocks say, or what was signed on Stellar. That can come of a folder that lost something, and
 * is then no lie. All else is found wrong in what others gave. The next start begins from the first block after either. */
class OtherRun extends Disagreement {}
/** We were off when it came, and it is gone. Nothing after it can ever be vouched for. */
class Missed extends Error {}
/** What is asked for is not what our own engine said. */
export class Contradiction extends Error {}
/** Nobody here can tell whether it's right, now or later. */
class Unsure extends Error {}
/** What is asked for may be right, and our own engine isn't that far. */
class Unseen extends Error {}
/** Our own engine did not do its part, so it has to begin again. */
class Unfit extends Error {}
/** It did not make a block, which says nothing about those that it made. */
class Broken extends Error {}

const digest = (value: unknown) => createHash("sha256").update(toText(value)).digest("hex");
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const hex = (bytes: Uint8Array) => {
  // What is asked comes as text, and `Buffer.from` would make as many bytes as any object says it has.
  if (!(bytes instanceof Uint8Array)) throw new Error("These are not bytes");
  return Buffer.from(bytes).toString("hex");
};

/** Longer than any answer the gateway gives. */
const MOST_BLOCKS_BYTES = 40_000_000;
/** Longer than any block, which comes in parts. */
const MOST_BLOCK_CHARACTERS = 400_000_000;
/** Refuses what is not a list of blocks, as nothing the operator says may stop us. */
export function blocksIn(answer: unknown) {
  const text = (value: unknown) => typeof value === "string";
  const good = Array.isArray(answer) && answer.every((b) =>
    Number.isSafeInteger(b?.height) && /^\d{1,20}$/.test(b.time) && [b.txsHash, b.eventsHash, b.storageHash].every(text)
    && Array.isArray(b.calls) && b.calls.every(text) && (b.more === undefined || Number.isSafeInteger(b.more)));
  if (!good) throw new Error("The session does not answer with blocks");
  return answer as Block[];
}

/** The state after one of our engine's blocks, or null if that block went, so that there is nothing to compare. */
export async function keptState(client: Parameters<typeof stateAfter>[0], block: number, oldest: () => number) {
  return stateAfter(client, BigInt(block)).then(hex, (e) => {
    if (block < oldest()) return null;
    throw e;
  });
}

/** Asks for the rest of a block that came in part. */
export async function whole(blocks: Block[], ask: (height: number, call: number) => Promise<Block[]>) {
  const [first] = blocks;
  if (first?.more === undefined) return blocks;
  let size = 0;
  for (let part: Block | undefined = first; part?.more !== undefined; ) {
    [part] = await ask(first.height, part.more);
    size += part?.calls.reduce((sum, call) => sum + call.length, 0) ?? 0;
    if (!part?.calls.length || part.height !== first.height || size > MOST_BLOCK_CHARACTERS) {
      throw new Error(`The session does not give all of block ${first.height}`);
    }
    first.calls.push(...part.calls);
  }
  delete first.more;
  return [first];
}

/** An operator can run one chain after another, each with a port of its own. */
const nameOf = ({ hub, operator, port }: Pick<Session, "hub" | "operator" | "port">) => `operator ${operator} of hub ${hub} with port ${port}`;

async function statusOf(session: string) {
  const answer = await fetch(new URL("status", session), { signal: AbortSignal.timeout(5000) });
  if (!answer.ok) throw new Error(`The session answers ${answer.status}`);
  return await said(answer, MOST_BODY) as Status;
}

/** The member's key and all that it signed. One is no good without the other: a key that forgot could sign a second
 * history, in which what was paid out already is paid again. */
function remember(dir: string) {
  const [keyFile, seenFile, sessionFile] = ["key.json", "seen.db", "session.json"].map((name) => join(dir, name)) as [string, string, string];
  const hasKey = existsSync(keyFile);
  if (hasKey && !hasTable(seenFile, "said")) {
    throw new Error(`${keyFile} is here, but what it signed is not: ${seenFile} is missing or empty. Put that back if you have it as it was last. If not, this key can't sign any more. For a new session start with an empty folder, which gets a new key`);
  }
  if (!hasKey && existsSync(sessionFile)) throw new Error(`${keyFile} is missing. The session knows this member by it, so put it back from a copy`);
  const seen = new Seen(seenFile);
  try {
    const session: Session | undefined = existsSync(sessionFile) ? load(sessionFile) : undefined;
    if (!session && (seen.session || seen.height > 1)) {
      throw new Error(`${seenFile} remembers a session, and ${sessionFile}, which names it, is missing. Put that back. For a new session start with an empty folder`);
    }
    // What was said on one session is no reason to sign it for another.
    if (session && seen.session && seen.session !== nameOf(session)) {
      throw new Error(`${seenFile} remembers ${seen.session}, and ${sessionFile} names ${nameOf(session)}. Put back the one that belongs here. For a new session start with an empty folder`);
    }
    if (session && !seen.session) seen.session = nameOf(session);
    const seed: string | undefined = kept(keyFile)?.signer;
    // Without what JSON.parse says of it, as that can show a piece of the key.
    if (hasKey && !/^[0-9a-f]{64}$/i.test(seed ?? "")) throw new Error(`${keyFile} is not complete. The session knows this member by it, so put it back from a copy`);
    const signer = seed ? Keypair.fromRawEd25519Seed(Buffer.from(seed, "hex")) : Keypair.random();
    const [key, keys] = [signer.publicKey(), hasKey ? seen.keys : []];
    // An operator replaces a key that the hub has. Any other may have signed elsewhere, which nobody here remembers.
    if (keys.length && !keys.includes(key) && !seen.signer) {
      throw new Error(`${keyFile} has another key than this folder began with, and the hub never had that one. What the other one signed elsewhere isn't known here, so it can't sign. Put the folder's own key back, or start with an empty folder. The operator can then announce the key that it gets`);
    }
    if (!keys.includes(key)) seen.keys = [...keys, key];
    // After the memory, so that a stop between the two leaves no key without it, and room for no other.
    if (!hasKey) save(keyFile, { signer: hex(signer.rawSecretKey()) });
    return { seen, signer, session };
  } catch (e) {
    seen.close();
    throw e;
  }
}

/** Where the member in this folder found its session last. */
export function addressIn(folder: string): string | undefined {
  const file = join(folder, "session.json");
  return existsSync(file) ? load(file).address : undefined;
}

/** What the member in this folder didn't sign, with the operator's signature in each `header`. The member may be running. */
export function unsignedIn(folder: string) {
  // An older version wrote these down in a file, and only what it refused.
  const file = join(folder, "refused.jsonl");
  const older: Unsigned[] = existsSync(file) ? readFileSync(file, "utf8").split("\n").flatMap((line, i) => {
    if (!line) return [];
    try {
      return [{ is: "refused", ...JSON.parse(line) }];
    } catch {
      return console.error(`Line ${i + 1} of ${file} isn't whole, so it isn't shown here`), [];
    }
  }) : [];
  const db = new DatabaseSync(join(folder, "seen.db"), { readOnly: true });
  try {
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'asked'").get()) return older;
    return [...older, ...db.prepare(olderAsked(db) ?? "SELECT * FROM asked ORDER BY rowid").all()
      .map(({ time, ended, state, why, height, header, body }) => ({ at: new Date(time as number).toISOString(), ...(state === "refused" && { refusedAt: new Date(ended as number).toISOString() }), is: state, why, height, header, body }) as Unsigned)];
  } finally {
    db.close();
  }
}

/** The key of the member in this folder, made now if it has none: a session can name it from its first block. One that watches a session
 * already can't sign for another, so that needs to be the one that is asked for. */
export async function keyIn(folder: string, asked?: string) {
  const dir = resolve(folder);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const letGo = holdFolder(dir, "council member");
  try {
    const { signer, seen, session } = remember(dir);
    seen.close();
    const key = signer.publicKey();
    if (session) {
      const its = `The member in ${dir} watches ${nameOf(session)}, and its key ${key} can't sign for another session. For a new session start with an empty folder`;
      if (!asked) throw new Error(its);
      const now = await statusOf(asked).then(nameOf, (e) => `one that can't be read (${e instanceof Error ? e.message : e})`);
      if (now !== nameOf(session)) throw new Error(`${its}. At ${asked} is ${now}`);
    }
    return key;
  } finally {
    letGo();
  }
}

/** Only a key that the hub has signs, and a new one only once the hub no longer has the one before. */
export function takeKey(seen: Pick<Seen, "signer">, key: string, onHub: string[]) {
  if (!onHub.includes(key)) throw new Error(`The hub does not have ${key} among the operator's keys`);
  if (seen.signer && seen.signer !== key && onHub.includes(seen.signer)) throw new Error(`The hub still has ${seen.signer}, which signed here before ${key}`);
  seen.signer = key;
}

interface Differs { at: number; block: number; why: string; doubt?: Doubt; given?: Block }
/** What the operator asked for, as it signed that. Results name their `block`. */
interface Question { header: string; body: string; block?: number }
/** `open` until its own engine has come far enough to tell, and `unknown` if that can't tell for the reason in `why`. */
interface Unsigned { at: string; refusedAt?: string; is: "open" | "refused" | "unknown"; why?: string; height: number; header: string; body: string }

/** Which block was the newest at a time gone by, to within ten seconds. */
export class Marks {
  #all: { block: number; time: number }[] = [];

  add(at: { block: number; time: number }) {
    if (at.time >= (this.#all.at(-1)?.time ?? -Infinity) + 10_000) this.#all.push(at);
  }

  before(time: number) {
    while (this.#all[1] && this.#all[1].time <= time) this.#all.shift();
    return this.#all[0] && this.#all[0].time <= time ? this.#all[0].block : 1;
  }
}

/** Counts what players won while the blocks run, or the first results that a member is asked for would wait for all that came before. */
export async function countAlong({ count, upTo, tell, signal }: {
  count: (height: bigint) => Promise<bigint>; upTo: () => number; tell: (text?: string) => void; signal: AbortSignal;
}) {
  for (; ; await sleep(1000, undefined, { signal })) {
    for (let to = upTo(), come = 1; come < to; to = upTo()) {
      const was = come;
      come = Number(await count(BigInt(to)).catch(() => 0n));
      signal.throwIfAborted();
      if (come < to) tell(`It still counts what players won, and has come to block ${come.toLocaleString("en")} of ${to.toLocaleString("en")}`);
      if (come <= was) await sleep(1000, undefined, { signal });
    }
    tell();
  }
}

export async function startMember(options: MemberOptions) {
  if (options.recent && !options.install) await checkForRecent();
  const dir = resolve(options.dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const letGo = holdFolder(dir, "council member");
  const stop = new AbortController();
  const { signal } = stop;
  let own: ReturnType<typeof remember>;
  try {
    own = remember(dir);
  } catch (e) {
    letGo();
    throw e;
  }
  const { signer, seen } = own;

  /** The hub had this key, and no longer has it. */
  let isDropped = false;
  let state: "waiting" | "watching" | "stuck" | "stopped" = "waiting";
  let why: string | undefined;
  /** Our engine's height when it started. */
  let began: number | undefined;
  let hasFailed = false;
  /** Our engine ended, or did not make a block. What ended it may have nothing to do with its folder: a Ctrl-C reaches the engine first
   * at times. So the folder gets one more start, and goes if no block came of either. The next start sees that by the height. */
  const failed = () => {
    if (hasFailed) return;
    hasFailed = true;
    const { times, height } = seen.failed ?? { times: 0, height: Number.MAX_SAFE_INTEGER };
    // Without its own height it can't tell whether blocks came of the one before. The next start can, if it gets that far.
    if (began === undefined && times > 1) seen.spoiled = true;
    seen.failed = { times: times + 1, height: began ?? height };
  };
  /** The last block it ran and compared, and when the session says it was made. */
  let at: { block: number; time: number } | undefined;
  /** When a block was made, by the block itself, if our engine has run it. */
  let timeOf = async (_block: number): Promise<number | undefined> => undefined;
  let stateOf = async (_block: number): Promise<string | undefined | null> => undefined;
  /** Its engine is installed or reads back its own blocks, which can take long. */
  let isStarting = false;
  const sessionFile = join(dir, "session.json");
  const resultsFile = join(dir, "results.db");
  let { session } = own;
  let following: { client: Client; hub: ReturnType<typeof openHub>; stellar: Arrivals; session: Session; books: OpenBooks } | undefined;
  let node: Awaited<ReturnType<typeof startNode>> | undefined;
  let newest: ReturnType<typeof startNewest> | undefined;
  /** A block that came out differently, until the session has given it again. */
  let doubted: string | undefined;
  /** The session's clock is ahead of ours. */
  let early: string | undefined;
  /** The session's address leads to it, and not to another one: `elsewhere` says to which. */
  let isHere = false;
  let elsewhere: string | undefined;
  /** One of the session's contracts is in none of the blocks that it ran so far. */
  let missing: string | undefined;
  /** What it found wrong before it was started again. The first and the last of all are in the file, and the `newest` if it still has to come past a later one. */
  const differsFile = join(dir, "differs.json");
  const kept: { first: Differs; last: Differs; newest?: Differs; isPast?: boolean } | undefined = existsSync(differsFile) ? load(differsFile) : undefined;
  let differs = kept?.isPast ? undefined : kept?.last;
  /** The last block that it was given to run. That goes by how many came, as their own numbers may be wrong. */
  let given = seen.height;
  /** It has all but the session's last few blocks, and still counts what players won in them. */
  let isNear = false;
  let counting: string | undefined;
  /** Its engine's folder is from before this start, so it may have lost something in a power cut. No state that came of it since was the session's yet. */
  let isOld = false;
  /** Such a folder may be what is wrong. So a run that comes out differently begins again, and shows again what is really wrong. */
  const judged = (e: unknown) => (isOld && e instanceof OtherRun ? new Unfit(`${e.message}. Our engine's folder may have lost something, so it begins again`) : e);
  /** Our engine says something else than what is asked for. That stays open while the next block can still show whether the folder is good. */
  const against = (what: string) => (isOld && seen.isAlike && state !== "stuck"
    ? new Error(`${what}. This member was started again, and decides once its engine has run a new block`) : new Contradiction(what));
  /** Why it signs nothing now, though its engine may run. */
  const heldBy = () => elsewhere ?? missing ?? (differs && `It found something wrong at ${new Date(differs.at).toISOString().slice(0, 16).replace("T", " ")} UTC: ${differs.why}. It signs again once it has come past block ${differs.block.toLocaleString("en")}`);
  let signed: CouncilReport["signed"];

  const server = createServer(async (request, response) => {
    const answer = (code: number, value: object) =>
      response
        .writeHead(code, { "content-type": "application/json", "access-control-allow-origin": "*" })
        .end(JSON.stringify(value));
    try {
      if (request.method === "GET") {
        const { hub, operator, port, tasks, random, keys } = session ?? {};
        const its = report();
        return void answer(200, { key: signer.publicKey(), hub, operator, port, tasks, random, keys, ...its, why: its.why ?? its.except });
      }
      if (request.method !== "POST" || request.url !== "/sign") return void answer(404, { error: "Not found" });
      const hash = await asked(request.headers[ASKED_BY]);
      if (!hash) return void answer(401, { error: "Only the operator may ask" });
      let text = "";
      for await (const chunk of request.setEncoding("utf8")) {
        text += chunk;
        if (text.length > MOST_BODY) return void answer(413, { error: "Too large" });
      }
      if (hashOf(text) !== hash) return void answer(401, { error: "Only the operator may ask" });
      answer(200, { signature: await signatureFor(String(request.headers[ASKED_BY]), text) });
    } catch (e) {
      if (!response.headersSent) answer(409, { error: e instanceof Error ? e.message : String(e) });
    }
  });
  // Anyone can reach it, and a question from the operator arrives at once.
  server.headersTimeout = 5000;
  server.requestTimeout = 15_000;
  await new Promise<void>((done, failed) => {
    server.once("error", failed).listen(options.port, options.host, done);
  });

  /** Whoever runs it may pay for its server on Stellar with a key in the address, and errors repeat that. */
  const plain = (text?: string) => text?.replaceAll(options.stellar.rpcUrl, new URL(options.stellar.rpcUrl).origin).slice(0, 1000);
  const report = (): CouncilReport => ({
    ...options.who,
    hub: session?.hub, operator: session?.operator, state, why: plain(why ?? heldBy() ?? early ?? following?.stellar.holds ?? (isNear ? counting : undefined) ?? (isSilent && seen.unsigned.open ? SILENT : undefined)),
    // After a new start the engine may run again what is known already.
    block: following ? Math.min(seen.height, at?.block ?? 1) : seen.height,
    from: seen.from > 1 ? seen.from : undefined,
    signs: seen.signer === signer.publicKey() && !isDropped, time: Date.now(), signed, except: plain(seen.refusals()), ...seen.unsigned,
  });
  /** Its session doesn't know it, or does again, which may come of a change of the council. */
  async function lookForKey() {
    if (!following || seen.signer !== signer.publicKey()) return;
    const { hub, session: { operator } } = following;
    const { signers } = await patiently(async () => (await hub.operator({ operator })).result.unwrap());
    isDropped = !signers.some((key) => Buffer.from(key).equals(signer.rawPublicKey()));
  }
  /** The hash of what the operator asks of us, if it does. */
  async function asked(header: unknown) {
    if (!session?.signer) throw new Error("Not watching yet");
    return whatIsAsked(header, StrKey.decodeEd25519PublicKey(session.signer), signer.publicKey());
  }
  let asHub: ReturnType<typeof openHub> | undefined;
  /** What the hub would check, which can't be made of anything else than a claim. */
  const messageOf = (claim: Claim) => {
    const [hub, operator] = [asHub ??= openHub(options.stellar, session!.hub), session!.operator];
    if ("results" in claim) return resultsMessage(hub, operator, claim.results);
    return "out" in claim ? cashOutMessage(hub, operator, claim.out) : bundleMessage(hub, operator, claim.bundle);
  };
  const claimIn = (body: string): Claim => {
    let claim: Claim;
    try {
      claim = fromText(body);
      messageOf(claim);
      if ("results" in claim && typeof claim.results.block !== "bigint") throw new Error("Results need a block");
    } catch (e) {
      throw new Unsure(`Can't tell what is asked: ${e instanceof Error ? e.message : e}`);
    }
    // The hub would take a signature for it all the same.
    if (!hasBytes(claim)) throw new Contradiction("Asked for something with text where bytes belong, as no gateway does");
    return claim;
  };
  /** It goes against our own engine, and nobody else has a proof of it. */
  const refuse = (question: Question, why: string) => {
    if (seen.end(question, "refused", why)) options.report({ kind: "refused", why });
  };
  let settling: Promise<void> | undefined;
  /** Those that were open when the session had this block as its newest, and those whose block our engine has come to since. An operator asks
   * only for what is in a block already. No clock tells that, as any can be set. */
  let mark: { asked: string[]; block: number } | undefined;
  let due: string[] = [];
  /** An older gateway doesn't say which block is its newest. */
  let isSilent = false;
  /** Decides on what was open: on results of blocks that our engine has made, and on all else that is due. What can't be told now stays open. Our
   * own engine is asked first, so Stellar's silence hides nothing false. */
  const settle = () => {
    if (!at || at.block < seen.height) return;
    const upTo = at.block;
    if (mark && upTo >= mark.block) [due, mark] = [mark.asked, undefined];
    let end = 0, isLeft = false, isCounting = false;
    const late = () => {
      if (performance.now() > end) throw new Error("Our engine has not counted it yet");
    };
    /** Whether that went well, or `undefined` if it's left open. */
    const tried = async (question: Question, work: () => Promise<unknown>) => {
      try {
        await answered(work(), Math.max(1, end - performance.now()));
        return true;
      } catch (e) {
        if (e instanceof Contradiction) refuse(question, e.message);
        else if (e instanceof Unsure || e instanceof Disagreement) seen.end(question, "unknown", e.message);
        else {
          isLeft = true;
          // Whoever asked may still wait for Stellar, and has written down no reason.
          seen.end(question, "open", e instanceof Error ? e.message : String(e));
          return;
        }
        return false;
      }
    };
    settling ??= (async () => {
      const results: [Question, Results][] = [], sent: [Question, Sent][] = [];
      end = performance.now() + HOLD_MS;
      for (const question of seen.open(upTo, due)) {
        let claim: Claim, isCount = false;
        const isRight = await tried(question, async () => {
          claim = claimIn(question.body);
          if (!("results" in claim)) {
            if (!seen.supports(claim)) throw seen.notMade(claim);
            return;
          }
          const { block, tokens } = claim.results;
          isCount = tokens.length > 0;
          // The count can't go back to one that is still open.
          if (isCount && isCounting) throw new Error("It waits for an earlier one");
          if (Number(block) > upTo) throw new Contradiction(`Asked about results at block ${block}, which the session hadn't made: our engine is at block ${upTo}`);
          late();
          await compare(claim.results, late);
        });
        if (isRight === undefined && isCount) isCounting = true;
        if (isRight) "results" in claim! ? results.push([question, claim.results]) : sent.push([question, claim!]);
      }
      end = performance.now() + HOLD_MS;
      let standing: Promise<{ next: bigint; isBehind: boolean }> | undefined;
      const askHub = async () => {
        const { hub, session: { operator } } = following!, heard = heardUpTo(seen.cursor);
        const { result, simulation } = await hub.standing({ operator });
        return { next: result.number + 1n, isBehind: simulation!.latestLedger < heard };
      };
      for (const [question, { block, number, tokens }] of results) {
        const isRight = await tried(question, async () => {
          if (tokens.length && Number(block) < seen.resultsAt) throw signedNewer();
          const { next, isBehind } = await (standing ??= answered(askHub(), HOLD_MS / 2));
          if (number > next) throw isBehind ? new Error("Stellar's server is behind") : new Unsure(notNext(next, number));
        });
        if (isRight) seen.signed(question.body);
      }
      for (const [question, claim] of sent) if (await tried(question, () => checkSent(claim))) seen.signed(question.body);
      // Someone else's server isn't asked again at once.
      if (isLeft) await sleep(1000, undefined, { signal });
    })().catch(() => {}).finally(() => (settling = undefined));
  };
  /** Whatever becomes of it, a question with the operator's signature is written down first, and only what was signed goes again. */
  const signatureFor = async (header: string, body: string) => {
    let claim: Claim | undefined, wrong: unknown;
    try {
      claim = claimIn(body);
    } catch (e) {
      wrong = e;
    }
    const question = { header, body, block: claim && "results" in claim ? Number(claim.results.block) : undefined };
    // It's asked again with each round, which would push out all else that it keeps.
    if (claim && "results" in claim) knowsAll(claim.results);
    seen.ask(question);
    try {
      if (!claim) throw wrong;
      const signature = Buffer.from(await agree(claim)).toString("base64");
      seen.signed(body);
      isDropped = false;
      signed = { what: "results" in claim ? "results" : "out" in claim ? "cash-out" : "commit", time: Date.now() };
      return signature;
    } catch (e) {
      if (e instanceof Contradiction) refuse(question, e.message);
      // Whatever else kept it from signing, such as Stellar's server, says nothing of the question, so `settle` decides. Also after the next start.
      else if (!signal.aborted) seen.end(question, e instanceof Unsure || e instanceof Disagreement ? "unknown" : "open", e instanceof Error ? e.message : String(e));
      throw e;
    }
  };
  let line: string | undefined;
  if (!options.isWitness) keepLine({
    session: options.session, signer, report, signal,
    answer: async (header, body) => {
      if (body.length > MOST_BODY || await asked(header) !== hashOf(body)) throw new Error("Only the operator may ask");
      return signatureFor(header, body);
    },
    tell: (how, why) => {
      if (how !== line) options.report({ kind: "line", how, why, signs: seen.signer === signer.publicKey() });
      if (how !== line && (how === "unknown" || isDropped)) lookForKey().catch(() => {});
      line = how;
    },
  }).catch(() => {});

  /** Signs what our own engine comes to at the same block. It counts only as far as it is asked, or an earlier block would be gone. Results
   * keep an operator from being closed, so a member that no longer agrees signs none, none of long ago, and none for later. Those of nobody, which only say
   * that the session goes on, don't wait for the count. */
  async function agreeOn(results: Results) {
    const block = Number(results.block), end = performance.now() + HOLD_MS;
    const late = () => {
      stillSigns();
      if (performance.now() > end) throw new Unseen(`Not counted up to block ${block} yet`);
    };
    for (;; await sleep(20, undefined, { signal })) {
      late();
      // An engine that began again isn't known to run the same blocks before it has come past all that it ever ran.
      if (!following || !at || at.block < Math.max(block, seen.height)) continue;
      // What was asked earlier is about earlier blocks, and the count can't go back.
      if (!results.tokens.length || seen.firstOpen >= block) break;
      settle();
    }
    const { hub, session: { operator } } = following;
    await compare(results, late);
    const made = await timeOf(block);
    if (made === undefined || made < Date.now() - OLD_MS) throw new Unsure(`Block ${block} is from too long ago`);
    if (seen.signer !== signer.publicKey()) await checkKey(hub, operator);
    await checkNumber(hub, operator, results.number, end, signal);
    late();
    if (results.tokens.length) {
      // The count forgets where it was when the engine begins again, and the hub takes older ones too.
      if (block < seen.resultsAt) throw signedNewer();
      seen.resultsAt = block;
    }
    return seen.sign(signer, messageOf({ results }));
  }

  const signedNewer = () => new Unsure(`It signed results of block ${seen.resultsAt} already`);

  function knowsAll({ tokens }: Results) {
    if (seen.from > 1 && tokens.length) throw new Unsure(`This member began with the state of block ${seen.from}, so it can't know what was won before`);
  }

  /** Throws if our own engine says something else of these, or can't tell. */
  /** The newest that our engine found right. The count has gone past them, so they can't be compared again. */
  const equal = new Set<string>();
  async function compare(results: Results, late = () => {}) {
    const { block, tokens, state } = results;
    knowsAll(results);
    const key = hex(messageOf({ results: { ...results, number: 0n } }));
    if (equal.has(key)) return;
    const said = tokens.flatMap(({ token, players }) =>
      players.map(({ player, result }) => {
        if (hex(player).length !== 64) throw new Contradiction("This is no player");
        return { token, player: toBase58(player as Uint8Array as ContractAddress), result };
      }));
    for (let at; said.length && at !== block; late()) {
      const found = await following!.books.check(block, said);
      at = found.at;
      if (at > block) throw new Unsure(`Results are counted up to block ${at} already`);
      if (found.wrong) throw against(`Our engine says something else of what ${found.wrong.player} won`);
    }
    if (state) {
      const ours = await stateOf(Number(block));
      if (!ours) throw new Unsure(seen.isAlike ? `The state of block ${block} is gone here` : `The session's engine ${UNLIKE}`);
      if (ours !== hex(state)) throw against(`Our engine ${OTHER_STATE} ${block}`);
    }
    if (equal.add(key).size > 1000) equal.delete(equal.values().next().value!);
  }

  /** Throws once it signs nothing more. That can come while it waits for Stellar. */
  const stillSigns = () => {
    if (state === "stopped") throw new Unseen(`Signs nothing more: ${why}`);
    const held = heldBy();
    if (held) throw new Unseen(held);
  };

  /** Signs once our own engine has said the same. */
  async function agree(claim: Claim) {
    if ("results" in claim) return agreeOn(claim.results);
    let looked = 0;
    for (const end = performance.now() + HOLD_MS; ; await sleep(20, undefined, { signal })) {
      stillSigns();
      if (following && looked !== seen.height) {
        looked = seen.height;
        if (seen.supports(claim)) break;
      }
      if (performance.now() > end) throw new Unseen(seen.mayBeBefore(claim) ? seen.notMade(claim).message : `Not seen up to block ${seen.height}`);
    }
    const { hub, session: { operator } } = following;
    if (seen.signer !== signer.publicKey()) await checkKey(hub, operator);
    await checkSent(claim);
    stillSigns();
    return seen.sign(signer, messageOf(claim));
  }

  /** What our own engine's word isn't enough for. */
  async function checkSent(claim: Sent) {
    if ("out" in claim) return;
    const { hub, stellar, session: { operator } } = following!;
    const refused = seen.refusal(claim.bundle);
    if (refused) throw new Unsure(`Signs nothing more of ${claim.bundle.app}: ${refused}`);
    await checkRests(operator, claim.bundle, seen, hub, (ledger) => within(signal, HOLD_MS, (over) => stellar.hear(ledger, over)));
  }

  async function checkKey(hub: ReturnType<typeof openHub>, operator: number) {
    const { signers } = (await hub.operator({ operator })).result.unwrap();
    takeKey(seen, signer.publicKey(), signers.map((key) => StrKey.encodeEd25519PublicKey(Buffer.from(key))));
  }

  /** Also if nothing is asked: an operator may replace only a key that this memory knows to be on the hub. */
  async function noteKey(hub: ReturnType<typeof openHub>, operator: number) {
    for (; seen.signer !== signer.publicKey(); await sleep(KEEP_UP_MS, undefined, { signal })) await checkKey(hub, operator).catch(() => {});
  }

  async function follow() {
    if (options.install) {
      isStarting = true;
      await clearPort(join(dir, "engine"), options.port + 1, signal);
      await options.install(signal, neededIn(join(dir, "engine"), !!(options.recent || options.keepHours)));
      // Before it fetches a state, which can be large.
      if (options.recent) await checkForRecent();
      isStarting = false;
    }
    const session = await firstLook();
    const hub = openHub(options.stellar, session.hub);
    if (!session.signer) {
      const { signers } = await patiently(async () => (await hub.operator({ operator: session.operator })).result.unwrap());
      session.signer = StrKey.encodeEd25519PublicKey(Buffer.from(signers[0]!));
      save(sessionFile, session);
    }
    const hash = (name: OurName) => text(hashContract(rv32Contract((options.code ?? engineCode)(name))));
    // Which of its feeds an older folder checked is known, but not their builds, and the oldest checked none.
    const isOlder = !!session.code && !session.passed && !options.isWitness;
    if (isOlder && (!session.code!.flyby_feed || seen.height >= (session.listedAt ?? 0))) session.feeds?.forEach((feed) => unjudged.add(feed));
    if (!session.code) {
      // Another hub could pay out whatever its maker likes, with our signature or without.
      if (!(await patiently(() => runsOurs(openRpc(options.stellar), session.hub, "flyby_hub")))) {
        throw new Disagreement(`${session.hub} on Stellar is not our flyby_hub. A member joins only with the version of Flyby that its session was opened with, which the operator can name: in front of sh for live/member.sh as VERSION=…, or by git checkout in a clone`, "code");
      }
      session.code = Object.fromEntries(OUR_NAMES.map((name) => [name, hash(name)])) as Record<OurName, string>;
      session.passed = {};
      save(sessionFile, session);
    }
    // Now, as the engine can take hours to start. It ends by itself, or by being stopped.
    if (!options.isWitness) noteKey(hub, session.operator).catch(() => {});
    const tokens = session.tokens.map((t) => ({ ...t, engine: engineAddress(t.engine) }));
    const port = engineAddress(session.port);
    const stellar = new Arrivals(seen, hub, session.operator, openRpc(options.stellar), options.report, options.isWitness ? WITNESS_REST_MS : undefined, options.isWitness);
    isStarting = true;
    const { client, tip } = await startEngine(session).finally(() => (isStarting = false));
    const books = openBooks(node!.url, resultsFile, tokens);
    // After a power cut the count would else hold blocks that nobody here knows of, and the session could give others.
    following = { client, hub, stellar, session, books: { ...books,
      count: async (height) => (seen.flush(Number(height)), books.count(height)),
      check: async (height, results) => (seen.flush(Number(height)), books.check(height, results)),
    } };
    // Only the whole session again gives it that count.
    if (seen.from === 1) await books.count(1n).catch((e) => {
      if (String(e).includes(COUNT_LOST)) throw new Unfit("What players won before is not known here any more. The next start begins with the first block");
    });
    if (line === "unknown") lookForKey().catch(() => {});
    if (!options.isWitness) lookForFeeds().catch(() => {});
    state = "watching";
    options.report({ kind: "watching", hub: session.hub, operator: session.operator, block: tip });
    // However it ended, our engine can have blocks that nobody compared yet.
    let height = Math.min(tip, seen.compared);
    const canGoOn = async () => height === tip || !!(await client.getBlockByHeight({ blockHeight: BigInt(height + 1) }));
    // An older version doesn't write down what it compared, and lets those blocks go.
    if (!(await canGoOn())) height = Math.min(tip, seen.height);
    if (!(await canGoOn())) throw new Unfit(`Our engine has no block ${height + 1} any more`);
    seen.goFrom(height);
    let past = seen.past(height);
    // A feed can be from a newer version than the rest, as an operator can add one after an update.
    const passed: Record<string, string> = { ...session.passed };
    const isOurs = (address: string, name: OurName, found: string) => {
      if (name !== "flyby_feed") return found === session.code![name];
      if (![session.code![name], hash(name), passed[address]].includes(found)) {
        if (!unjudged.has(address)) return false;
        options.report({ kind: "feed", why: `The prices at ${address} have a build that this version doesn't know. An older version left them as they are, and so does this one` });
      }
      passed[address] = found;
      return true;
    };
    let unchecked: (readonly [ContractAddress, OurName])[] = [
      [port, "flyby_port"],
      ...tokens.map((t) => [t.engine, "flyby_token"] as const),
      ...(session.feeds ?? []).map(feedAt),
      [engineAddress(session.tasks), "flyby_tasks"],
      [engineAddress(session.random), "flyby_random"],
      [engineAddress(session.keys), "flyby_keys"],
    ];

    const random = engineAddress(session.random);
    const wanted = [...toStellar(port, tokens, thruput_erc20_if.v0_1.events.MintEvent), RandomTakenEvent.filter({ addresses: [random] })];
    const memos = new Memos(openRpc(options.stellar), options.stellar.passphrase, async () => (await hub.operator({ operator: session.operator })).result.unwrap().owner);
    const isFirst = (block: number) => block > 1 && block === seen.from;
    timeOf = async (block) => {
      if (isFirst(block)) return seen.fromTime;
      const head = await client.getBlockByHeight({ blockHeight: BigInt(block) });
      return head ? millis(head.blockTimepoint) : undefined;
    };
    /** Takes over what our engine said up to `height`, after comparing it with Stellar. */
    const take = async () => {
      while (height > seen.height) {
        const read = await readEvents(client, wanted, BigInt(seen.height + 1));
        const upTo = Math.min(height, Number(read.upTo));
        if (upTo > seen.height) await believe(read.events.filter((e) => e.blockHeight <= BigInt(upTo)), upTo);
        else await sleep(2, undefined, { signal });
      }
    };
    const believe = async (events: EngineEvent[], upTo: number) => {
      unchecked.push(...added.splice(0).map(feedAt));
      const isEarly = upTo < (session.listedAt ?? Infinity);
      if (unchecked.length && (events.length || !isEarly)) {
        unchecked = await checkCode(client, unchecked, isOurs, (name) => !options.isWitness || (isEarly && name === "flyby_feed"));
        const [address, name] = unchecked.find(([, name]) => !isEarly || name !== "flyby_feed") ?? [];
        missing = address && `The session names ${toBase58(address)} as its ${name}, which is in no block up to ${upTo}. This member signs once it's there`;
        if (Object.keys(passed).length > Object.keys(session.passed ?? {}).length) {
          save(sessionFile, { ...session, passed });
          session.passed = { ...passed };
        }
      }
      await checkArrivals(events, tokens, async (arrival, block) => {
        const found = await stellar.find(arrival, signal);
        // Members let a late clock pass, as an honest one can be late too. A witness goes by the blocks' times.
        if (options.isWitness && found.at) checkClock(block, (await timeOf(Number(block)))!, arrival, found.at);
        return found;
      });
      seen.held(events);
      const taken = await checkTaken(events.filter((e) => hex(e.event.address) === hex(random)),
        { read: (since) => patiently(() => memos.read(since, signal)), find: memos.find, get since() { return memos.since; } },
        async (block) => millis((await client.getBlockByHeight({ blockHeight: block }))!.blockTimepoint));
      for (const { app, why } of taken.refused) {
        seen.refuse(app, why);
        options.report({ kind: "secret", why });
      }
      for (const why of taken.unchecked) options.report({ kind: "unchecked", why });
      // One by one, to know which block said what.
      for (const [height, some] of Map.groupBy(events, (e) => e.blockHeight)) seen.add(Number(height), sentIn(some, tokens));
      seen.add(upTo, { bundles: [], exits: [] });
    };

    let isSigned = seen.from === 1;

    const after = (at: number, restMs = 0) => {
      let newest: number | undefined;
      const ask = (from: number, call = 0) => patiently(async () => {
        const query = `?from=${from}&call=${call}&of=${sessionId(session)}`;
        return within(signal, 20_000, (over) => readBlocks(query, { headers: { [MEMBER]: askedBy(signer, query) }, signal: over }, (block) => (newest = block)));
      });
      const blocks = sleep(restMs, undefined, { signal }).then(() => patiently(async () => {
        const asked = mark ? [] : seen.undecided();
        const blocks = await whole(await ask(at + 1), ask);
        if (asked.length && newest) mark ??= { asked, block: newest };
        if (mark && newest) mark.block = Math.min(mark.block, newest);
        // An answer from a packed file has no such block either, but it's never empty.
        if (newest) isSilent = false;
        else if (!blocks.length && asked.length && !isSilent) {
          isSilent = true;
          options.report({ kind: "unchecked", why: SILENT });
        }
        return blocks;
      }));
      // It is waited for later, and we may stop before.
      blocks.catch(() => {});
      return blocks;
    };
    // It ends only by being stopped.
    stellar.keepUp(signal).catch(() => {});
    await take();
    newest = startNewest({
      dir: join(dir, "engine"),
      hours: options.keepHours,
      tip: async () => height,
      unread: () => seen.compared,
      copied: node!.copied,
      // It can have the blocks from the session again. By now they are too old to be asked about, so counting them takes nothing away.
      count: async (height) => {
        if (seen.from > 1) return height;
        const upTo = Math.min(height, seen.firstOpen);
        // Not past what it has still to decide on.
        if (upTo < height) await sleep(1000, undefined, { signal });
        return Number(await following!.books.count(BigInt(upTo)));
      },
      pack: async () => {},
      forget: async () => {},
      onError: (e) => options.report({ kind: "retrying", why: String(e) }),
    });
    stateOf = async (block) => (isFirst(block) ? seen.state : block > height ? undefined : seen.isAlike ? keptState(client, block, newest!.oldest) : null);
    if (height > 1) at = { block: height, time: (await timeOf(height))! };
    const marks = new Marks();
    if (seen.from === 1 && !options.isWitness && height > 1) {
      // Which block was the newest that long ago. Those that the engine has let go are older.
      const time = at!.time - COUNT_LATE_MS;
      let [block, newer] = [1, height + 1];
      while (newer - block > 1) {
        const middle = (block + newer) >> 1;
        if (((await timeOf(middle)) ?? 0) <= time) block = middle;
        else newer = middle;
      }
      marks.add({ block, time });
      counting = "It still counts what players won";
    }
    if (seen.from === 1 && !options.isWitness) countAlong({ count: following.books.count, upTo: () => Math.min(marks.before((at?.time ?? 0) - COUNT_LATE_MS), seen.firstOpen), tell: (text) => (counting = text), signal }).catch(() => {});
    // By the block itself, to the nanosecond. The state that it began with came with whole milliseconds.
    const head = at && (await client.getBlockByHeight({ blockHeight: BigInt(at.block) }));
    let newestTime = head ? BigInt(head.blockTimepoint) : BigInt(at?.time ?? 0) * 1_000_000n;
    for (let coming = after(height); !signal.aborted; ) {
      const blocks = await coming;
      // The next ones are on their way while these run. A witness that has all but the last few waits for more of them.
      const upTo = blocks.at(-1)?.height ?? height;
      const isBehind = blocks.length >= (options.isWitness && upTo >= (options.tip?.() ?? 0) - MOST_BLOCKS ? MOST_BLOCKS : 1);
      coming = after(upTo, isBehind ? 0 : options.isWitness ? WITNESS_LOOK_MS : LOOK_MS);
      isNear = blocks.length < MOST_BLOCKS;
      if (blocks.length) {
        given = height + blocks.length;
        checkOrder(blocks, height, newestTime);
        newestTime = BigInt(blocks.at(-1)!.time);
        await untilTime(blocks);
        past = seen.keep(blocks, past);
        // In small steps, so that what they hold is signed soon.
        for (let i = 0; i < blocks.length; i += STEP) {
          const some = blocks.slice(i, i + STEP);
          await runAgain(client, node!.url, some, tip, options.isWitness ? async (height) => {
            doubted = `Block ${height} came out differently, and the session has not given it again since`;
            const [again] = await after(height - 1);
            doubted = undefined;
            return again;
          } : undefined, !options.isWitness && seen.isAlike ? () => void (isOld = false) : undefined);
          height = some.at(-1)!.height;
          await take().catch((e) => {
            // What it took of these before that came out right too, so it's still signed.
            const newest = e instanceof Missed && some.find((block) => block.height === seen.height);
            if (newest) at = { block: newest.height, time: millis(newest.time) };
            throw e;
          });
          seen.compared = height;
          // A witness compares that itself, and all of it.
          if (!options.isWitness && await stellar.isSigned(seen.from, height, stateOf) && !isSigned) {
            isSigned = true;
            options.report({ kind: "signed", why: "The state it began with led to one that was signed on Stellar" });
          }
          at = { block: height, time: millis(some.at(-1)!.time) };
          marks.add(at);
          if (height > tip && seen.failed) seen.failed = undefined;
          if (differs && height >= differs.block) {
            save(differsFile, { ...kept, isPast: true });
            differs = undefined;
          }
          if (!options.isWitness) settle();
        }
      }
    }
  }

  /** Waits rather than disagrees, as it may be our clock that is wrong. */
  async function untilTime(blocks: Block[]) {
    const last = Math.max(...blocks.map(({ time }) => Number(BigInt(time) / 1_000_000n)));
    for (let tries = 0; last - AHEAD_MS > Date.now(); tries++) {
      early = `The session's clock is ${Math.round((last - Date.now()) / 1000)} seconds ahead of this member's. One of the two is wrong`;
      if (tries % 60 === 1) options.report({ kind: "retrying", why: `The session's clock is ${last - Date.now()} ms ahead of ours` });
      await sleep(Math.min(1000, last - AHEAD_MS - Date.now() + 1), undefined, { signal });
    }
    early = undefined;
  }

  /** Whatever goes wrong with someone else's server goes away again. */
  async function patiently<T>(step: () => Promise<T>) {
    for (let tries = 0; ; tries++) {
      try {
        return await step();
      } catch (e) {
        signal.throwIfAborted();
        if (tries % 60 === 10) options.report({ kind: "retrying", why: e instanceof Error ? e.message : String(e) });
        await sleep(options.isWitness && /\b429\b/.test(String(e)) ? WITNESS_REST_MS : 1000, undefined, { signal });
      }
    }
  }

  const readStatus = () => statusOf(options.session);
  /** What the session says of itself, if it still is the one that this member watches. */
  async function readOwn(own: Session) {
    const status = await readStatus();
    isHere = nameOf(status) === nameOf(own);
    elsewhere = isHere ? undefined
      : `${options.session} is another session now, ${nameOf(status)}, and this member watches ${nameOf(own)}. Name the right address with --session, or for the new one start with an empty folder`;
    if (elsewhere) throw new Error(elsewhere);
    if (own.address !== options.session) {
      own.address = options.session;
      save(sessionFile, own);
    }
    return status;
  }
  /** Never another session's, as our engine could not go on from those. */
  async function readBlocks(query: string, how: RequestInit, heard?: (newest: number | undefined) => void) {
    if (!isHere) await readOwn(session!);
    const answer = await fetch(new URL(`blocks${query}`, options.session), how);
    heard?.(Number(answer.headers.get("newest-block")) || undefined);
    if (answer.status === 409) await readOwn(session!);
    if (!answer.ok) throw new Error(`The session answers ${answer.status}`);
    return blocksIn(await said(answer, MOST_BLOCKS_BYTES));
  }

  let asking: Promise<string | undefined> | undefined;
  /** Asks the session for its hash, which an older version of this program didn't keep. An older gateway doesn't say, and another session's is no use. */
  const askHash = (own: Session) => (asking ??= patiently(readStatus).then((status) => {
    if (!status.networkHash || nameOf(status) !== nameOf(own)) return;
    own.networkHash = status.networkHash;
    save(sessionFile, own);
    return status.networkHash;
  }));

  /** Feeds that an operator adds while the session runs, for `follow` to check. */
  const added: string[] = [];
  /** Those that nobody can say more of than that an older version of this member left them as they are. */
  const unjudged = new Set<string>();
  async function lookForFeeds() {
    for (const session = await firstLook(); ; await sleep(FEEDS_MS, undefined, { signal })) await patiently(async () => {
      const { feeds = [], block } = await readOwn(session);
      const known = session.feeds ?? [];
      const more = feeds.map(({ engine }) => engine).filter((engine) => !known.includes(engine));
      if (!more.length && (known.length || session.passed)) return;
      const next = { feeds: [...known, ...more], listedAt: block, ...(!more.length && { passed: {} }) };
      save(sessionFile, { ...session, ...next });
      if (!session.code?.flyby_feed && !session.passed) more.forEach((feed) => unjudged.add(feed));
      Object.assign(session, next);
      added.push(...more);
    });
  }

  async function firstLook(): Promise<Session> {
    if (session) {
      if (!session.networkHash) askHash(session).catch(() => {});
      return session;
    }
    const status = await patiently(readStatus);
    const { hub, operator, account, networkHash, port, tasks, random, keys, tokens, feeds = [], block: listedAt } = status;
    if (status.network.passphrase !== options.stellar.passphrase) throw new Error("The session is on another network");
    session = { address: options.session, hub, operator, account, networkHash, port, tasks, random, keys, tokens: tokens.map(({ stellar, engine }) => ({ stellar, engine })), feeds: feeds.map(({ engine }) => engine), listedAt };
    save(sessionFile, session);
    seen.session = nameOf(session);
    isHere = true;
    return session;
  }

  /** Keeps the state that the session gives now, so that an engine that has to begin again does so at the same block. */
  async function fetchState(to: string) {
    const got = `${to}.new`;
    const isThere = await patiently(() => within(signal, STATE_MS, async (signal) => {
      const answer = await fetch(new URL("state", options.session), { signal });
      if (answer.status === 404) return false;
      if (!answer.ok) throw new Error(`The session answers ${answer.status}`);
      const [, name] = /filename="(0-\d{1,20}\.snap)"/.exec(answer.headers.get("content-disposition") ?? "") ?? [];
      if (!name || !answer.body) throw new Error("The session does not answer with a state");
      rmSync(got, { recursive: true, force: true });
      mkdirSync(got);
      let left = bytesOf(ENGINE_MEMORY);
      await pipeline(answer.body, async function* (parts) {
        for await (const part of parts as AsyncIterable<Uint8Array>) {
          if ((left -= part.length) < 0) throw new Error("The session's state is larger than our engine's memory");
          yield part;
        }
      }, createWriteStream(join(got, name), { flush: true }));
      return true;
    }));
    if (!isThere) throw new Error("The session has no state to begin with yet. Leave out --recent, to begin with its first block");
    renameSync(got, to);
  }

  const blockOf = async (block: number) => {
    const [first] = await patiently(async () => {
      const blocks = await readBlocks(`?from=${block}&of=${sessionId(session!)}`, { signal: AbortSignal.timeout(20_000) });
      if (!blocks.length) throw new Error(`The session does not give block ${block} yet`);
      return blocks;
    });
    checkOrder([first!], block - 1);
    return { time: millis(first!.time), state: first!.storageHash };
  };

  /** The engine has checked that what it was given is the state with this hash. That its block has the same hash is the session's word. */
  async function begin({ block, hash }: { block: number; hash: string }) {
    const { time, state } = await blockOf(block);
    if (state !== hashOfState(Buffer.from(hash, "hex"))) throw new Disagreement(`The state that the session gave is not the one of its block ${block}`, "garbled");
    seen.begin(block, time, hash);
    options.report({ kind: "begins", block, state, ...(!options.isWitness && { why: "All before that is taken on trust. This member signs no results of players, as it can't know what they won before" }) });
  }

  /** Our engine holds nothing that cannot be made again, so when it will not start, or
   * went wrong before, it begins from the first block. What we signed is not forgotten. */
  async function startEngine(of: Session): Promise<{ client: Client; tip: number }> {
    const [own, given] = [join(dir, "engine"), join(dir, "state")];
    if (options.recent && !existsSync(given)) {
      if (existsSync(own) || seen.height > 1) throw new Error(`${dir} began with the session's first block, and goes on from there. Leave out --recent, or name an empty folder`);
      await fetchState(given);
    }
    const state = existsSync(given) ? readdirSync(given).map((name) => ({ name, path: join(given, name) }))[0] : undefined;
    if (seen.spoiled) {
      rmSync(own, { recursive: true, force: true });
      for (const end of ["", "-wal", "-shm"]) rmSync(resultsFile + end, { force: true });
      seen.failed = undefined;
    }
    let hadBlocks = false;
    const start = async () => {
      hadBlocks = existsSync(join(own, "chain"));
      mkdirSync(own, { recursive: true });
      const how: NodeOptions = {
        dir: own,
        operator: of.account,
        // A chain that is there has its own.
        networkHash: of.networkHash ?? (existsSync(join(own, "chain")) ? undefined : await askHash(of)),
        port: options.port + 1,
        signal,
        onExit: (log) => {
          // Ctrl-C reaches the engine too.
          if (signal.aborted) return;
          // A crash can leave events of a block that never was, on which it stops each time.
          failed();
          options.onExit(`The engine stopped: ${log}`);
        },
      };
      if (!state) return await startNode(how);
      const { node, begun } = await startAt(how, state);
      if (seen.from === 1) await begin(begun).catch(async (e) => {
        await node.stop();
        // Another start asks for a state again.
        if (e instanceof Disagreement) for (const it of [own, given]) rmSync(it, { recursive: true, force: true });
        throw e;
      });
      return node;
    };
    try {
      node = await start();
    } catch (e) {
      // Its port may be taken, which says nothing about what it holds.
      if (!died(e) || signal.aborted) throw e;
      options.report({ kind: "retrying", why: `Starting from ${state ? "the state it began with" : "the first block"}: ${e}` });
      rmSync(own, { recursive: true, force: true });
      seen.failed = undefined;
      node = await start();
    }
    if (options.keepHours && !node.forgets) throw new Error(KEEPS_ALL);
    seen.spoiled = false;
    // An engine that hangs from here on ends this member, which is then started again.
    const client = await answered(connect(node.url), ANSWER_MS);
    const tip = Number((await answered(client.getChainTip(), ANSWER_MS)).blockHeight);
    signal.throwIfAborted();
    const last = seen.failed;
    if (last && tip > last.height) seen.failed = undefined;
    else if (last && last.times > 1) {
      await node.stop();
      seen.spoiled = true;
      return startEngine(of);
    }
    began = tip;
    isOld = hadBlocks && !options.isWitness;
    // Of a folder from an older version it isn't known, and its first block may be gone.
    if (tip === 1) seen.isAlike = hashOfState(await stateAfter(client, 1n)) === (await blockOf(1)).state;
    return { client, tip };
  }

  const done = follow().catch((error) => {
    if (signal.aborted) return;
    const e = judged(error);
    why = e instanceof Error ? e.message : String(e);
    if (e instanceof Missed) {
      // It still signs what came before.
      state = "stuck";
      // No new block comes that would do it.
      void Promise.resolve(settling).then(settle);
      return options.report({ kind: "stuck", why });
    }
    state = "stopped";
    // An engine that ends breaks off a call at times before its end is known here.
    if (e instanceof Broken || (node && (e instanceof TypeError || isThruputError(e, "httpRequestFailed")))) failed();
    else if (e instanceof Unfit) seen.spoiled = true;
    if (error instanceof Disagreement && !options.isWitness) try {
      // Before its engine is thrown away, and with it what this could be seen by. Where the folder may be what is wrong, it holds up nothing.
      const its: Differs = { at: Date.now(), block: given, why, doubt: error.doubt, given: error.block };
      // What it still has to come past stays, unless something really wrong is later.
      const last = differs && (e instanceof Unfit || differs.block > its.block) ? differs : its;
      save(differsFile, { first: kept?.first ?? its, last, newest: last === its ? undefined : its, isPast: !differs && e instanceof Unfit });
    } catch (e) {
      options.report({ kind: "retrying", why: `What was wrong could not be written down: ${e}` });
    }
    if (!(e instanceof Disagreement)) return options.onExit(why);
    // Started again, it begins from the first block: what is really wrong shows again. Another build of a contract says nothing against
    // our own blocks, and shows again too, also in a folder that had let its feeds pass.
    if (e.doubt !== "code") seen.spoiled = true;
    else if (session) save(sessionFile, { ...session, passed: session.passed ?? {} });
    options.report({ kind: "disagrees", why, doubt: e.doubt });
  });
  return {
    url: `http://${options.host}:${options.port}/`,
    key: signer.publicKey(),
    report,
    get state() {
      return state;
    },
    get why() {
      return why;
    },
    get at() {
      return at;
    },
    get session() {
      return session;
    },
    /** How many blocks its engine keeps. Before it has looked, one that lets old ones go says none. */
    get blocks() {
      return newest ? seen.height - newest.oldest() : options.keepHours ? 0 : seen.height;
    },
    get isStarting() {
      return isStarting;
    },
    /** What holds up the next block, or has to be settled before it. */
    get waits() {
      return doubted ?? following?.stellar.waits;
    },
    timeOf: (block: number) => timeOf(block),
    /** The hash of all that contracts stored after a block that came out right, or `null` if ours can't be the session's. */
    stateOf: (block: number) => stateOf(block),
    seen: seen as Pick<Seen, "saidIn" | "hasSaid" | "rest" | "mayBeBefore" | "from" | "fromTime">,
    /** With `last`, the session hears first why it's off from now on. */
    stop: async (last?: string) => {
      if (last) {
        why = [why ?? heldBy(), last].filter(Boolean).join(". ");
        await sleep(LAST_MS);
      }
      stop.abort();
      await done;
      if ((state === "watching" || state === "stuck") && !hasFailed) seen.failed = undefined;
      server.close();
      server.closeAllConnections();
      await newest?.stop();
      await following?.books.stop();
      await node?.stop();
      seen.close();
      letGo();
    },
  };
}

/** `time` is when the block at `height` was made, in nanoseconds as in the blocks. */
export function checkOrder(blocks: Block[], height: number, time = 0n) {
  for (const block of blocks) {
    const { height: is, time: made } = block, wrong = (why: string) => new Disagreement(`Block ${height} can't be run: ${why}`, "garbled", block);
    if (is !== ++height) throw new Disagreement(`Block ${height} is missing, and the session gives block ${is} instead`, "garbled");
    // Our engine would not even read it, which looks like trouble of its own.
    if (String(BigInt.asUintN(64, BigInt(made))) !== made) throw wrong(`no engine writes a time as ${made}`);
    if (!block.calls.every(isCall)) throw wrong("no engine reads one of its calls");
    if (![block.txsHash, block.eventsHash, block.storageHash].every(isHash)) throw wrong("one of its hashes is none");
    // Our engine would not make it, and say nothing.
    if (BigInt(made) < time) throw wrong(`it says that it was made ${Math.ceil(Number(time - BigInt(made)) / 1e6)} ms before the block it follows`);
    time = BigInt(made);
  }
}

/** The engine reads requests of up to 10 MiB, and this is what a call can have of one. No gateway takes one that is nearly as long. */
export const MOST_CALL = 10 * 1024 * 1024 - 92;
/** Whether an engine reads it as a call at all: whole bytes in small letters. */
const isCall = (call: string) => call.length <= MOST_CALL && call.length % 2 === 0 && call.startsWith("0x") && !/[^0-9a-f]/.test(call.slice(2));
const isHash = (text: string) => {
  try {
    return fromBase58(text, 32).length === 32;
  } catch {
    return false;
  }
};

/** Why an engine does not take a call that says something about the call. All else is our engine's own trouble. */
const LASTING = new Set(["invalidParams", "transactionInvalid", "transactionRejected"]);

/** Runs the calls of the blocks past `tip`, and compares what came of all of them, one block after the other. With `again`, which asks for a block
 * once more, one that comes differently then is not held against the operator. With `onRight` the states are compared too, which can only be the same
 * if both engines began alike. It hears of each block past `tip` that is right in all. */
export async function runAgain(client: Client, url: string, blocks: Block[], tip = 0, again?: (height: number) => Promise<Block | undefined>, onRight?: () => void) {
  /** Those that our engine will never take make the block come out differently, which is seen below. */
  const refused = new Map<number, string>();
  let before: [string, object][] = [];
  const next = async (block?: Block) => {
    let calls = block?.calls.map((signedTransaction) => ["sendTransaction", { signedTransaction }] as [string, object]) ?? [];
    for (let tries = 1; before.length || calls.length; tries++) {
      const answers = (await askAll(url, [...before, ...calls])).map(({ error }) => error);
      const failed = answers.slice(0, before.length).find((e) => e);
      // Its next one has these calls in it too, which is not the operator's doing.
      if (failed) throw new Broken(`Our engine did not make a block: ${failed.message}`);
      const errors = answers.slice(before.length);
      before = [];
      const lasting = errors.find((e) => LASTING.has(e?.data?.kind ?? ""));
      if (lasting) refused.set(block!.height, lasting.message);
      calls = calls.filter((_, i) => errors[i] && !LASTING.has(errors[i].data?.kind ?? ""));
      // The block isn't made without them, so the next start goes on from here.
      if (calls.length && tries === 5) throw new Error(`Our engine did not take a call by block ${block!.height}: ${errors.find((e) => e && !LASTING.has(e.data?.kind ?? ""))!.message}`);
      if (calls.length) await sleep(100 * tries);
    }
  };
  for (const block of blocks) if (block.height > tip) {
    // Blocks are asked for together with the next calls there are.
    if (block.calls.length) await next(block);
    before.push(["dev_produceBlock", { blockTimepoint: block.time }]);
  }
  await next();
  // All at once, as a question for each block costs more than the answer.
  const answers = await askAll(url, blocks.map(({ height }) => ["getBlockByHeight", { blockHeight: String(height) }]));
  const networkHash = toBase58(client.network.networkHash);
  for (const [i, block] of blocks.entries()) {
    const { height, time, txsHash, eventsHash, storageHash } = block;
    const right = { blockHeight: String(height), networkHash, blockTimepoint: time, txsHash, eventsHash, storageHash };
    const isRight = Object.entries(right).every(([name, value]) => answers[i]?.result?.[name] === value);
    // Any other answer is asked for by the client, which knows one that is wrong from one that is none.
    const head = isRight ? { time: BigInt(time), txsHash, eventsHash, state: storageHash } : await made(client, height);
    // A block that our engine left out gives its height to the next one, and an empty one has the same hashes at any time.
    if (head.time !== BigInt(block.time)) throw new Unfit(`Our engine has block ${block.height} with another time than we gave it`);
    const isSame = head.txsHash === block.txsHash && head.eventsHash === block.eventsHash;
    if (!isSame || (onRight && head.state !== block.storageHash)) {
      // It was stopped before it compared this one, and may have lost something as it was.
      if (block.height <= tip) throw new Unfit(`Block ${block.height} came out differently before we were stopped`);
      if (isSame) throw new OtherRun(`Block ${block.height} comes out with another state than it says`, "engine", block);
      const why = refused.has(block.height) ? ` (${refused.get(block.height)})` : "";
      if (head.txsHash !== block.txsHash) throw new OtherRun(`Block ${block.height} comes out differently: the calls that the session gives with it are not the ones in its own hash${why}`, "garbled", block);
      const same = ({ time, txsHash, eventsHash, calls }: Partial<Block> = {}) => digest([time, txsHash, eventsHash, calls]);
      if (again && same(await again(block.height)) !== same(block)) {
        throw new OtherRun(`Block ${block.height} comes out differently, and the session gave another one when it was asked again`, "garbled", block);
      }
      throw new OtherRun(`Block ${block.height} comes out differently: its calls make something else than it says${why}`, "engine", block);
    }
    if (block.height > tip) onRight?.();
  }
}

/** A block just made is not always there to be read at once. */
async function made(client: Client, height: number) {
  for (let tries = 0; tries < 2000; tries++) {
    const block = await client.getBlockByHeight({ blockHeight: BigInt(height) });
    if (block) return { time: BigInt(block.blockTimepoint), txsHash: text(block.txsHash), eventsHash: text(block.eventsHash), state: text(block.storageHash) };
    await sleep(2);
  }
  throw new Error(`Our engine did not make block ${height}`);
}
/** Whether a claim has bytes wherever they belong: the hub's client takes text for them too, and nothing here does. */
export const hasBytes = (value: unknown, name = ""): boolean =>
  ["player", "key", "state", "data"].includes(name) ? value == null || value instanceof Uint8Array
  : value === null || typeof value !== "object" || Object.entries(value).every(([name, one]) => hasBytes(one, name));
const millis = (time: string | bigint) => Number(BigInt(time) / 1_000_000n);
/** As a block says it. What a session gives may be no hash at all, so that is only compared. */
const hashOfState = (state: Uint8Array) => toBase58(state as ContractAddress);
const text = (hash: Uint8Array | string) => (typeof hash === "string" ? hash : toBase58(hash));

function feedAt(feed: string): readonly [ContractAddress, OurName] {
  try {
    return [engineAddress(feed), "flyby_feed"];
  } catch {
    throw new Disagreement(`${feed} is not our flyby_feed`, "code");
  }
}

/** Another contract in their place could let out whatever it wants. Gives back those that are not there yet, if they `mayMiss`. */
async function checkCode(client: Client, contracts: (readonly [ContractAddress, OurName])[], isOurs: (address: string, name: OurName, found: string) => boolean, mayMiss: (name: OurName) => boolean) {
  const later: typeof contracts = [];
  for (const contract of contracts) {
    const [address, name] = contract;
    const found = (await client.getContractDeployment({ address }))?.deployment?.hash;
    if (!found && mayMiss(name)) later.push(contract);
    else if (!found || !isOurs(toBase58(address), name, text(found))) throw new Disagreement(`${toBase58(address)} is not our ${name}`, "code");
  }
  return later;
}

/** A block can't take in what was not on Stellar by then. With a clock that late, a witness could not tell what was made up afterwards. */
export function checkClock(block: bigint, made: number, arrival: bigint, landed: number) {
  if (landed - made <= LATE_MS) return;
  throw new Disagreement(`Block ${block} says it was made ${Math.floor((landed - made) / 60_000)} minutes before arrival ${arrival} was on Stellar, which it takes in. The session's clock is that late`);
}

/** What Stellar says of an arrival. Once its event is forgotten, the hub still has the SHA-256 of a record's state. */
type Arrived = Pick<ContractEvent, "name"> & { data: Partial<Record<string, any>>; stateHash?: string; at?: number };

/** Each record and deposit has to be the one Stellar sent, and tokens come from nowhere else. */
export async function checkArrivals(
  events: EngineEvent[],
  tokens: { stellar: string; engine: ContractAddress }[],
  onStellar: (arrival: bigint, block: bigint) => Promise<Arrived>,
) {
  const { CreditEvent } = flyby_engine.v0_1;
  const { MintEvent } = thruput_erc20_if.v0_1.events;
  /** Credits whose tokens have not been made yet. */
  const due = new Map<string, number>();
  const id = (e: EngineEvent, token: Uint8Array, player: Uint8Array, amount: bigint) =>
    [toBase58(e.transactionHash), hex(token), hex(player), amount].join();
  for (const e of events) {
    const token = tokens.find((t) => hex(t.engine) === hex(e.event.address));
    if (token) {
      const mint = MintEvent.decode(e.event);
      if (!mint) continue;
      const { amount } = mint.fields;
      const which = id(e, token.engine, mint.topics.to, amount);
      if (!due.get(which)) throw new Disagreement(`${amount} of ${token.stellar} came from nowhere`);
      due.set(which, due.get(which)! - 1);
      continue;
    }
    const credit = CreditEvent.decode(e.event);
    if (credit) {
      const { arrival } = credit.topics;
      const { stellar, token, player, amount } = credit.fields;
      const { name, data } = await onStellar(arrival, e.blockHeight);
      const known = tokens.find((t) => hex(t.engine) === hex(token))?.stellar;
      const same = name === "Deposited" && data.token === known && data.token === fromEngine(stellar) &&
        hex(data.player!) === hex(player) && data.amount === amount;
      if (!same) throw new Disagreement(`Deposit ${arrival} is not what Stellar says`);
      const which = id(e, token, player, amount);
      due.set(which, (due.get(which) ?? 0) + 1);
      continue;
    }
    const received = ReceiveEvent.decode(e.event);
    if (!received) continue;
    const { arrival } = received.topics;
    const { engine_app, app, key, state, data } = received.fields;
    const { name, data: sent, stateHash } = await onStellar(arrival, e.blockHeight);
    const refused = hex(engine_app) === hex(e.event.address);
    const same = name === "Delegated" && toText(toEngine(sent.app!)) === toText(app) &&
      hex(sent.key!) === hex(key) && (stateHash ?? sha256(sent.state!)) === hex(state) &&
      (refused || (hex(sent.engine_app!) === hex(engine_app) && sha256(sent.data!) === hex(data)));
    if (!same) throw new Disagreement(`Record ${arrival} is not what Stellar says`);
  }
}

/** No bet may end as if its player had kept their secret, while that was on Stellar all along: then the session refused it. Gives the
 * apps in which one did, and why the others can't be checked any more. */
export async function checkTaken(events: EngineEvent[], memos: Pick<Memos, "read" | "find" | "since">, timeOf: (block: bigint) => Promise<number>) {
  const taken = [], refused = new Map<string, { app: ContractAddress; why: string }>(), unchecked: string[] = [];
  for (const { event, blockHeight } of events) {
    const one = RandomTakenEvent.decode(event);
    const { hashes, secrets, answer } = one?.fields.sealed ?? {};
    const missing = hashes?.filter((_, i) => !secrets![i]) ?? [];
    if (!answer || !missing.length) continue;
    const [from, to] = [Number(answer.at), (await timeOf(blockHeight)) - REFUSED_MS];
    if (to > from) taken.push({ missing, from, to, blockHeight, app: one!.topics.app });
  }
  if (!taken.length) return { refused: [], unchecked };
  await memos.read(Math.min(...taken.map(({ from }) => from)));
  for (const { missing, from, to, blockHeight, app } of taken) {
    for (const hash of missing) {
      const at = memos.find(hash)?.at.find((at) => at >= from && at <= to);
      if (!at && from < memos.since) unchecked.push(`Block ${blockHeight} ends a draw of ${toBase58(app)} without a player's secret, and Stellar's server doesn't remember whether that was there. One that goes further back does`);
      if (!at || refused.has(toBase58(app))) continue;
      refused.set(toBase58(app), { app, why: `Block ${blockHeight} ends a draw of ${toBase58(app)} without a player's secret, which was on Stellar since ${new Date(at).toISOString()}: the memo with the SHA-256 ${hex(hash)}. The session didn't take it. If it was off all that time, this looks the same` });
    }
  }
  return { refused: [...refused.values()], unchecked };
}

/** A signature for a later number would keep, and could answer for the operator long after its members stopped agreeing. */
export async function checkNumber(hub: Pick<ReturnType<typeof openHub>, "standing">, operator: number, number: bigint, end: number, signal?: AbortSignal) {
  for (;; await sleep(500, undefined, { signal })) {
    const next = (await hub.standing({ operator })).result.number + 1n;
    if (number === next) return;
    if (number < next) throw new Error(`Results with the number ${number} are on Stellar already`);
    // Our server may not have the last ones yet.
    if (performance.now() > end) throw new Error(notNext(next, number));
  }
}
const SILENT = "The session doesn't say which block is its newest, so a commit or cash-out that is false stays open here and isn't called refused. Its gateway is older than this member";
const notNext = (next: bigint, number: bigint) => `The hub takes results ${next} next, not ${number}`;

/** An action may only run if the commit its app made with it is on Stellar, or goes there
 * with it. Or the record could be taken back as it was before what the action pays for. */
export async function checkRests(
  operator: number,
  { app, commits, actions }: Extract<Sent, { bundle: unknown }>["bundle"],
  seen: Pick<Seen, "rest" | "takenBack" | "cursor">,
  hub: Pick<ReturnType<typeof openHub>, "record" | "taken_back">,
  hear: (ledger: number) => Promise<void>,
) {
  /** The last commit that is needed of each record, so that Stellar is asked once for each. */
  const needed = new Map<bigint, { number: bigint; key: Buffer; action: bigint }>();
  for (const { number: action } of actions) {
    const rest = seen.rest(app, action);
    if (!rest) throw new Disagreement(`Action ${action} rests on no commit`);
    const { delegation, number, key } = rest;
    if (commits.some((c) => c.delegation === delegation && c.number >= number)) continue;
    if (number > (needed.get(delegation)?.number ?? -1n)) needed.set(delegation, { number, key, action });
  }
  const check = async ([delegation, { number, key, action }]: [bigint, { number: bigint; key: Buffer; action: bigint }]) => {
    const heard = heardUpTo(seen.cursor);
    const { result: record, simulation } = await hub.record({ app, key });
    // Every operator numbers its own.
    if (record?.delegation === delegation && record.operator === operator) {
      if (record.commits >= number) return;
      throw new Unsure(`Commit ${number} of ${delegation} is not on Stellar, which action ${action} rests on`);
    }
    // One of several servers may not have the record yet that another told us of, which is not the same as gone.
    if (simulation!.latestLedger < heard) throw new Error("Stellar's server is behind");
    // Gone home with a commit, unless Stellar said by then that it was taken back.
    const { latestLedger } = simulation!;
    await hear(latestLedger);
    if (seen.takenBack(delegation) && (await wasTakenBack(hub, operator, delegation, latestLedger)) !== false) throw new Unsure(`Record ${delegation} was taken back, which action ${action} rests on`);
  };
  for (const some of groups([...needed], AT_ONCE)) await Promise.all(some.map(check));
}

/** What the hub said came in for this operator, read from Stellar by ourselves. */
export class Arrivals {
  readonly #seen: Seen;
  readonly #hub: ReturnType<typeof openHub>;
  /** The hub's notes from the last time they were read, which goes back from the newest one. */
  #noted = new Map<bigint, Arrival>();
  readonly #operator: number;
  readonly #stellar: rpc.Server;
  readonly #report: (event: object) => void;
  readonly #restMs: number;
  /** It compares signed states elsewhere, so none is kept here. */
  readonly #isWitness: boolean;
  #reading?: Promise<boolean>;
  /** The hash of the session's state after some blocks, as it was signed on Stellar. */
  readonly #states: Map<number, string>;
  /** What the blocks take in and we haven't heard from Stellar, as long as that holds them up. */
  waits?: string;
  /** Stellar has forgotten the last one we looked for, so the hub is asked at once for the next. */
  #isLate = false;
  /** Since when it looks for that one, and since when its Stellar server fails. */
  #since = 0;
  #failing?: { since: number; why: string };

  constructor(seen: Seen, hub: ReturnType<typeof openHub>, operator: number, stellar: rpc.Server, report: (event: object) => void, restMs = 1000, isWitness = false) {
    this.#seen = seen;
    this.#states = new Map(seen.states);
    this.#hub = hub;
    this.#operator = operator;
    this.#stellar = stellar;
    this.#report = report;
    this.#restMs = restMs;
    this.#isWitness = isWitness;
  }

  /** Waits for it as long as it takes: our server may be behind the operator's. */
  async find(arrival: bigint, signal: AbortSignal): Promise<Arrived> {
    let isOver = false;
    this.#since = performance.now();
    return this.#find(arrival, signal, () => isOver).finally(() => (isOver = true));
  }

  async #find(arrival: bigint, signal: AbortSignal, isFound: () => boolean): Promise<Arrived> {
    let kept: Arrived | null | undefined, isAway = false, asking: Promise<void> | undefined;
    // An answer that took longer than its try waits for the next one.
    let isRead = true;
    let state = "it was not looked up on Stellar yet";
    for (let tries = 1; ; tries++) {
      const found = this.#seen.arrival(arrival);
      this.waits = found ? undefined : `The next block takes in arrival ${arrival}, and ${state}`;
      if (found) {
        this.#isLate = false;
        return found;
      }
      // They are read in order, so one with a later one here was gone before we came.
      const isPast = this.#seen.isPast(arrival);
      if (!asking && isRead && (isPast || (this.#isLate && tries === 1) || tries % 10 === 5)) {
        [kept, isAway] = [undefined, false];
        asking = this.#kept(arrival, signal, isFound).then((its) => void (kept = its), (e) => void (isAway = isArchived(e))).finally(() => (asking = undefined));
      }
      // Not for longer, as the event may come while the hub's answer doesn't.
      if (asking) await answered(asking, HUB_MS).catch(() => {});
      isRead = !asking;
      if (isAway && tries > 10) throw new Missed(`Stellar's server says that arrival ${arrival} is in its archive, and doesn't read it there. Start this member again with another server, named by --rpc`);
      if (kept) {
        this.#isLate = true;
        this.waits = undefined;
        return kept;
      }
      if (isPast && kept === null) {
        throw new Missed(`Stellar has forgotten arrival ${arrival}, which came while this member was off. It can sign nothing from then on, so ask the operator to put a new member in its place`);
      }
      let why = state = "Stellar does not show it";
      const more = await this.#read().catch((e) => {
        why = e instanceof Error ? e.message : String(e.message ?? e);
        state = `the Stellar server didn't say whether it has it: ${why}`;
      });
      if (more) state = "the Stellar server has not come to it yet";
      else {
        if (tries % 60 === 10) this.#report({ kind: "retrying", what: `arrival ${arrival}`, why });
        await sleep(/\b429\b/.test(why) ? this.#restMs : 1000, undefined, { signal });
      }
      signal.throwIfAborted();
    }
  }

  /** What the hub itself has kept of it, or `null` from a hub that keeps nothing. */
  async #kept(arrival: bigint, signal: AbortSignal, isOver: () => boolean): Promise<Arrived | null | undefined> {
    if (!this.#noted.has(arrival)) {
      const noted = await notedSince(this.#hub, this.#operator, arrival, async (ask) => {
        // Thousands of questions in a row hardly ever all go well, so each is asked until it does.
        for (let tries = 1; ; tries++) {
          try {
            return (await ask()).result;
          } catch (e) {
            if (lacksCall(e) || isArchived(e) || isOver()) throw e;
            if (tries % 60 === 10) this.#report({ kind: "retrying", what: `arrival ${arrival}`, why: e instanceof Error ? e.message : String(e) });
            await sleep(this.#restMs, undefined, { signal });
          }
        }
      });
      if (!noted) return null;
      this.#noted = noted;
    }
    const kept = this.#noted.get(arrival);
    if (!kept) return;
    if (kept.tag === "Deposit") {
      const [token, player, amount] = kept.values;
      return { name: "Deposited", data: { arrival, token, player, amount } };
    }
    const [app, key, engine_app, state, data] = kept.values;
    return { name: "Delegated", data: { arrival, app, key, engine_app, data }, stateHash: hex(state) };
  }

  /** Whether our engine came to a state that was signed on Stellar since the last time. It ends with one that it has otherwise. */
  async isSigned(from: number, upTo: number, stateOf: (block: number) => Promise<string | undefined | null>) {
    let is = false;
    for (const [block, state] of this.#states) {
      if (block > upTo) continue;
      if (block >= from) {
        const ours = await stateOf(block);
        if (ours !== null && ours !== state) throw new OtherRun(`Our engine has another state after block ${block} than the one that was signed on Stellar`);
        is ||= ours !== null;
      }
      this.#states.delete(block);
      this.#seen.states = [...this.#states];
    }
    return is;
  }

  /** Reads until everything up to a ledger is known. */
  async hear(ledger: number, signal: AbortSignal) {
    while (heardUpTo(this.#seen.cursor) < ledger) {
      if (!(await this.#read())) await sleep(500, undefined, { signal });
      signal.throwIfAborted();
    }
  }

  /** Why it can sign nothing new, unless that began only just now. */
  get holds() {
    const isLong = (since: number) => performance.now() - since > HELD_MS;
    if (this.waits && isLong(this.#since)) return this.waits;
    return this.#failing && isLong(this.#failing.since) ? `Its Stellar server doesn't answer: ${this.#failing.why}` : undefined;
  }

  /** Reads on while nothing comes in too, so that our place never gets too old. */
  async keepUp(signal: AbortSignal) {
    for (let rested = KEEP_UP_MS; !signal.aborted; rested += AGAIN_MS) {
      // Another question of ours may have failed since.
      if (this.#failing || rested >= KEEP_UP_MS) {
        while (await this.#read().catch(() => false)) signal.throwIfAborted();
        rested = 0;
      }
      await sleep(AGAIN_MS, undefined, { signal });
    }
  }

  /** Whether there was more to read. */
  #read() {
    return (this.#reading ??= this.#page().then((hasMore) => {
      this.#failing = undefined;
      return hasMore;
    }, (e) => {
      this.#failing = { since: this.#failing?.since ?? performance.now(), why: e instanceof Error ? e.message : String(e?.message ?? e) };
      throw e;
    }).finally(() => {
      this.#reading = undefined;
    }));
  }

  async #page() {
    const topics = ["Delegated", "Deposited", "RolledBack", "ResultsPosted"].map((name) =>
      this.#hub.spec.eventTopicFilter(name, { operator: this.#operator }),
    );
    const filters: rpc.Api.EventFilter[] = [
      { type: "contract", contractIds: [this.#hub.options.contractId], topics },
    ];
    const cursor = this.#seen.cursor;
    const after = (oldest: number) => this.#stellar.getEvents({ filters, startLedger: oldest + 10, limit: 100 });
    const page = await (cursor
      ? this.#stellar.getEvents({ filters, cursor, limit: 100 }).catch(async (e) => {
          if (!/within the ledger range/.test(String(e?.message))) throw e;
          const { oldestLedger } = await this.#stellar.getHealth();
          // This server is only behind the one we asked before.
          if (remembered({ cursor, ledger: 0 }, oldestLedger)) throw e;
          // We were away for too long. An arrival that is gone by now is missed when it is looked for.
          this.#seen.missed();
          return after(oldestLedger);
        })
      : this.#stellar.getHealth().then(({ oldestLedger }) => {
          // Of what came before we did, nobody here knows what became.
          this.#seen.missed();
          return after(oldestLedger);
        }));
    const events = page.events.flatMap(({ topic, value, ledgerClosedAt }) => {
      const event = this.#hub.parseEvent(topic, value);
      return event ? { ...event, at: Date.parse(ledgerClosedAt) } : [];
    });
    for (const { name, data } of events) {
      if (name === "ResultsPosted" && data.state && !this.#isWitness) this.#states.set(Number(data.block), hex(data.state as Uint8Array));
    }
    // First, as they are not read again after the cursor moved.
    this.#seen.states = [...this.#states];
    this.#seen.arrived(events, page.cursor);
    return page.cursor !== cursor;
  }
}

const ASKED = "CREATE TABLE IF NOT EXISTS asked (hash TEXT PRIMARY KEY, time INTEGER NOT NULL, height INTEGER NOT NULL, block INTEGER, state TEXT NOT NULL, why TEXT, ended INTEGER, header TEXT NOT NULL, body TEXT NOT NULL)";
/** Named in each insert, so that this version can still write after a later one has added a column. */
const COLUMNS = "hash, time, height, block, state, why, ended, header, body";

/** Reads an older version's `asked` as a table of today, or `undefined` if it's one. The first kept no state: a reason meant refused. What was open
 * then is `unknown`, as nobody waits for it any more. When it refused last is only in a note. */
function olderAsked(db: DatabaseSync) {
  const has = db.prepare("SELECT name FROM pragma_table_info('asked')").all().map(({ name }) => name);
  if (!has.length || has.includes("ended")) return;
  const [isRefused, isOpen] = has.includes("state") ? ["state = 'refused'", "state = 'open'"] : ["why > ''", "why IS NULL"];
  const last = `(SELECT MAX(rowid) FROM asked, note WHERE name = 'refused' AND ${isRefused} AND substr(why, 1, 1000) = value ->> 'why')`;
  return `SELECT hash, time, height, block, IIF(${isRefused}, 'refused', 'unknown') AS state, IIF(${isOpen}, 'This member was updated before it could tell', substr(why, 1, 1000)) AS why,
    IIF(rowid = ${last}, MAX(time, (SELECT value ->> 'time' FROM note WHERE name = 'refused')), time) AS ended, header, body FROM asked ORDER BY rowid`;
}

/** Everything that may be signed, and what it rests on. */
export class Seen {
  readonly #db: DatabaseSync;
  height: number;

  constructor(file: string) {
    this.#db = new DatabaseSync(file);
    const older = olderAsked(this.#db);
    if (older) this.#together(() => this.#db.exec(`CREATE TEMP TABLE older AS ${older}; DROP TABLE main.asked; ${ASKED}; INSERT INTO asked SELECT * FROM older ORDER BY rowid; DROP TABLE older`));
    const hasMade = !!this.#db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'made'").get();
    // Without `fullfsync` a Mac only hands it to the drive, which can still lose it. Elsewhere it changes nothing.
    this.#db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA fullfsync = ON;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS said (what TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS made (what TEXT, height INTEGER, total TEXT, PRIMARY KEY (what, height, total)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS arrival (number TEXT PRIMARY KEY, event TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS taken (delegation TEXT PRIMARY KEY) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS came (delegation TEXT PRIMARY KEY) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS held (delegation TEXT PRIMARY KEY, app TEXT NOT NULL) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS refused (app TEXT PRIMARY KEY, why TEXT NOT NULL) WITHOUT ROWID;
      ${ASKED};
      UPDATE asked SET why = 'It was stopped before it could tell' WHERE state = 'open' AND why IS NULL;
      CREATE TABLE IF NOT EXISTS past (height INTEGER PRIMARY KEY, digest TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS note (name TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID;
    `);
    this.height = Number(this.#note("height") ?? 1);
    // What an older version said before is not in `made`.
    if (!hasMade && this.height > 1) this.#write("unmade", "yes");
  }

  #note(name: string) {
    return this.#db.prepare("SELECT value FROM note WHERE name = ?").get(name)?.value as string | undefined;
  }

  #write(name: string, value: string) {
    this.#db.prepare("INSERT OR REPLACE INTO note VALUES (?, ?)").run(name, value);
  }

  #together(step: () => void) {
    this.#db.exec("BEGIN");
    try {
      step();
      this.#db.exec("COMMIT");
    } catch (e) {
      if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
      throw e;
    }
  }

  /** Doesn't wait for the disk, which can be slow. After a power cut the last of these are gone, all from some block on, and it runs those again. */
  #lightly(step: () => void) {
    this.#db.exec("PRAGMA synchronous = NORMAL");
    try {
      step();
    } finally {
      this.#db.exec("PRAGMA synchronous = FULL");
    }
  }

  /** The block up to which the disk has all that it knows. */
  #onDisk = 0;

  /** Waits until the disk has all that it knows, unless it has that up to this block. */
  flush(height = Infinity) {
    if (height <= this.#onDisk) return;
    // A write that waits takes all earlier ones with it, as they are in one log. One that changes nothing wouldn't wait.
    this.#write("signatures", String(Number(this.#note("signatures") ?? 0) + 1));
    this.#onDisk = this.height;
  }

  /** The disk has all that it knows before the signature exists, or it could sign something else after a power cut. */
  sign(signer: Keypair, message: Uint8Array) {
    this.flush();
    return signer.sign(message as Buffer);
  }

  get spoiled() {
    return this.#note("spoiled") === "yes";
  }

  set spoiled(value: boolean) {
    this.#write("spoiled", value ? "yes" : "no");
  }

  /** How many starts in a row failed with no block made before the last of them, and our engine's height when that one began. */
  get failed(): { times: number; height: number } | undefined {
    return JSON.parse(this.#note("failed") ?? "null") ?? undefined;
  }

  set failed(value: { times: number; height: number } | undefined) {
    this.#write("failed", JSON.stringify(value ?? null));
  }

  /** The block that our engine began after, and when that was made. */
  get from() {
    return Number(this.#note("from") ?? 1);
  }

  get fromTime() {
    return Number(this.#note("fromTime"));
  }

  /** How far the blocks of the engine's folder came out right, state and all. That can be far behind what an earlier folder signed. */
  get compared() {
    const block = Math.max(this.from, Number(this.#note("compared") ?? this.height));
    // An older version doesn't write it. If one ran on since, that block is no longer among those that are kept.
    return block === this.from || this.#db.prepare("SELECT 1 FROM past WHERE height = ?").get(block) ? block : this.height;
  }

  set compared(block: number) {
    this.#lightly(() => this.#write("compared", String(block)));
  }

  /** The hash of the state that it began with. */
  get state() {
    return this.#note("state");
  }

  /** Our engine's first block has the same state as the session's, so all later ones have to as well. */
  get isAlike() {
    return this.#note("alike") === "yes";
  }

  set isAlike(is: boolean) {
    this.#write("alike", is ? "yes" : "no");
  }

  /** The newest block of which it signed what players won. */
  get resultsAt() {
    return Number(this.#note("resultsAt") ?? 0);
  }

  set resultsAt(block: number) {
    this.#lightly(() => this.#write("resultsAt", String(block)));
  }

  /** Those signed on Stellar that our engine has still to come to, by block. */
  get states(): [number, string][] {
    return JSON.parse(this.#note("states") ?? "[]");
  }

  set states(states: [number, string][]) {
    this.#lightly(() => this.#write("states", JSON.stringify(states)));
  }

  begin(block: number, time: number, state: string) {
    this.#together(() => {
      this.#write("alike", "yes");
      this.#write("state", state);
      this.#write("from", String(block));
      this.#write("fromTime", String(time));
      this.#write("height", String(block));
    });
    this.height = block;
  }

  get cursor() {
    return this.#note("cursor");
  }

  /** The only one that this is the memory of. A folder from before it was kept has none until its next start. */
  get session(): string | undefined {
    return this.#note("session");
  }

  set session(name: string) {
    this.#write("session", name);
  }

  /** The keys that sign, or signed, with this memory. A folder from before they were kept has none. */
  get keys(): string[] {
    return JSON.parse(this.#note("keys") ?? "[]");
  }

  set keys(keys: string[]) {
    this.#write("keys", JSON.stringify(keys));
  }

  /** The last of them that the hub was seen to have. */
  get signer(): string | undefined {
    return this.#note("signer");
  }

  set signer(key: string) {
    this.#write("signer", key);
  }

  /** Writes down a question before it's checked. What was refused stays so, and is news again. */
  ask({ header, body, block }: Question) {
    this.#together(() => {
      this.#db.prepare(`INSERT INTO asked (${COLUMNS}) VALUES (?, ?, ?, ?, 'open', NULL, NULL, ?, ?) ON CONFLICT DO UPDATE SET
        ended = IIF(state = 'refused', excluded.time, ended), state = IIF(state = 'refused', state, 'open')`)
        .run(hashOf(body), Date.now(), this.height, Number.isSafeInteger(block) ? block! : null, header, body);
      this.#makeRoom("others");
    });
  }

  #makeRoom(of: keyof typeof MOST_KEPT) {
    // One that was open for long is among the newest when it's refused.
    const [which, order] = of === "refused" ? ["state = 'refused'", "ended, rowid"] : ["state <> 'refused'", "rowid"];
    for (;;) {
      const { n, size } = this.#db.prepare(`SELECT COUNT(*) AS n, SUM(octet_length(body)) AS size FROM asked WHERE ${which}`).get() as { n: number; size: number };
      if (n <= MOST_KEPT[of].n && size <= MOST_KEPT[of].size) break;
      this.#db.prepare(`DELETE FROM asked WHERE rowid = (SELECT rowid FROM asked WHERE ${which} ORDER BY ${order} LIMIT 1 OFFSET ?)`).run(n >> 1);
      this.#write("left", String(Number(this.#note("left") ?? 0) + 1));
    }
  }

  /** Says whether that is new. */
  end({ header, body, block }: Question, state: "open" | "refused" | "unknown", why: string) {
    const now = Date.now();
    let isNew = false;
    this.#together(() => {
      isNew = !!this.#db.prepare(`INSERT INTO asked (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET state = excluded.state, why = excluded.why, ended = excluded.ended WHERE state <> 'refused'`)
        .run(hashOf(body), now, this.height, Number.isSafeInteger(block) ? block! : null, state, why.slice(0, 1000), now, header, body).changes;
      this.#makeRoom(state === "refused" ? "refused" : "others");
    });
    return isNew;
  }

  /** It was right after all, too. */
  signed(body: string) {
    // If a power cut undoes that, it only looks into the question again.
    this.#lightly(() => {
      this.#db.prepare("DELETE FROM asked WHERE hash = ? AND state <> 'refused'").run(hashOf(body));
      this.#db.prepare("UPDATE asked SET ended = time WHERE hash = ?").run(hashOf(body));
    });
  }

  /** Those that can be decided: about results of blocks up to `upTo`, and all that are `due`. */
  open(upTo: number, due: string[]) {
    return this.#db.prepare("SELECT header, body, block FROM asked WHERE state = 'open' AND (block <= ? OR hash IN (SELECT value FROM json_each(?))) ORDER BY block, rowid").all(upTo, JSON.stringify(due)) as unknown as Question[];
  }

  /** The hashes of those that whoever asked no longer waits for. */
  undecided() {
    return this.#db.prepare("SELECT hash FROM asked WHERE state = 'open' AND why IS NOT NULL").all().map(({ hash }) => hash as string);
  }

  /** The first block that a question about results is open for. The count can't go past that. */
  get firstOpen() {
    return (this.#db.prepare("SELECT MIN(block) AS block FROM asked WHERE state = 'open'").get()!.block as number | null) ?? Infinity;
  }

  /** For whoever asks how it is: what it refused last, how many questions are open, and how many it could not decide on or keep. */
  get unsigned(): Pick<CouncilReport, "refused" | "open" | "left"> {
    const { open, unknown } = this.#db.prepare("SELECT COUNT(*) FILTER (WHERE state = 'open' AND why IS NOT NULL) AS open, COUNT(*) FILTER (WHERE state = 'unknown') AS unknown FROM asked").get() as { open: number; unknown: number };
    const refused = this.#db.prepare("SELECT why, ended AS time FROM asked WHERE state = 'refused' ORDER BY ended DESC, rowid DESC LIMIT 1").get() as CouncilReport["refused"];
    // Where an older version kept the last one. That can have another reason than its request has here.
    const older = JSON.parse(this.#note("refused") ?? "null") as CouncilReport["refused"] | null;
    const last = older && older.time > (refused?.time ?? 0) ? older : refused;
    return { refused: last && { ...last }, open: open || undefined, left: unknown + Number(this.#note("left") ?? 0) || undefined };
  }

  /** A digest of everything up to a block that our engine has already run. */
  past(height: number) {
    if (height === this.from) return "";
    const digest = this.#db.prepare("SELECT digest FROM past WHERE height = ?").get(height)?.digest;
    // Without it nothing after could be compared, so the engine begins again.
    if (!digest) throw new Unfit(`Block ${height} is not known`);
    return digest as string;
  }

  /** Blocks can be run again, but never become other ones: each digest covers all before
   * it, so the last few thousand are enough. Takes and returns the digest of the past. */
  keep(blocks: Block[], past: string) {
    this.#lightly(() => this.#together(() => {
      const known = this.#db.prepare("SELECT digest FROM past WHERE height = ?");
      const put = this.#db.prepare("INSERT INTO past VALUES (?, ?)");
      for (const { height, time, txsHash, eventsHash } of blocks) {
        past = digest([past, time, txsHash, eventsHash]);
        const before = known.get(height)?.digest;
        if (before && before !== past) {
          // Either may have come garbled, this one or the one that was kept.
          throw new Disagreement(`Block ${height}, or one before it, was another one before`, "garbled");
        };
        if (!before) put.run(height, past);
      }
      // Our engine can be far behind what we have seen, and has to know its own place too.
      const last = Math.min(this.height, blocks.at(-1)!.height);
      this.#db.prepare("DELETE FROM past WHERE height <= ?").run(last - KEPT);
    }));
    return past;
  }

  /** The engine goes on from this block, or begins again. What was given and never compared may have been garbled, so it says nothing against the
   * same blocks given again. Only the last ones up to where we signed did come out right. */
  goFrom(height: number) {
    // Waits for the disk, or a power cut could take it back once the engine has other blocks past it.
    this.#write("compared", String(height));
    this.#db.prepare("DELETE FROM past WHERE height > ? OR height > ? AND height <= ?").run(this.height, height, this.height - KEPT);
  }

  arrived(events: ContractEvent[], cursor: string) {
    this.#together(() => {
      const put = this.#db.prepare("INSERT OR IGNORE INTO arrival VALUES (?, ?)");
      const take = this.#db.prepare("INSERT OR IGNORE INTO taken VALUES (?)");
      const come = this.#db.prepare("INSERT OR IGNORE INTO came VALUES (?)");
      for (const { name, data } of events) {
        if (name === "RolledBack") take.run(String(data.delegation));
        // A delegation has the number it arrived with.
        if (name === "Delegated") come.run(String(data.arrival));
      }
      for (const event of events) if ("arrival" in event.data) put.run(String(event.data.arrival), toText(event));
      this.#write("cursor", cursor);
    });
  }

  arrival(number: bigint): (ContractEvent & { at?: number }) | undefined {
    const row = this.#db.prepare("SELECT event FROM arrival WHERE number = ?").get(String(number));
    return row && fromText(row.event as string);
  }

  /** Whether its app took a record back, or may have while we were away for too long. */
  takenBack(delegation: bigint) {
    const is = (table: string) => !!this.#db.prepare(`SELECT 1 FROM ${table} WHERE delegation = ?`).get(String(delegation));
    return is("taken") || (this.#note("missed") === "yes" && !is("came"));
  }

  /** What became of the records that came before this is not known. */
  missed() {
    this.#together(() => {
      this.#db.exec("DELETE FROM came");
      this.#write("missed", "yes");
    });
  }

  /** The commit its app made in the same transaction as an action, of the action's record. */
  rest(app: string, action: bigint): { delegation: bigint; number: bigint; key: Buffer } | undefined {
    const row = this.#db.prepare("SELECT value FROM said WHERE what = ?").get(restId(app, action));
    return row && fromText(row.value as string);
  }

  /** Which contract on the session each record went to. */
  held(events: EngineEvent[]) {
    const put = this.#db.prepare("INSERT OR REPLACE INTO held VALUES (?, ?)");
    this.#lightly(() => {
      for (const { event } of events) {
        const received = ReceiveEvent.decode(event);
        if (received) put.run(String(received.topics.arrival), toBase58(received.fields.engine_app));
      }
    });
  }

  /** From now on this contract gets no more signatures. */
  refuse(app: ContractAddress, why: string) {
    this.#db.prepare("INSERT OR IGNORE INTO refused VALUES (?, ?)").run(toBase58(app), why);
  }

  /** What it signs nothing more of, for whoever asks how it is. */
  refusals() {
    const whys = this.#db.prepare("SELECT why FROM refused ORDER BY app").all().map(({ why }) => why);
    return whys.length ? `Signs nothing more of ${whys.length} of the session's contracts. ${whys.join(". ")}`.slice(0, 1000) : undefined;
  }

  #wentTo(delegation: bigint) {
    const its = this.arrival(delegation) as { data: { engine_app?: Uint8Array } } | undefined;
    return its?.data.engine_app && toBase58(its.data.engine_app as ContractAddress);
  }

  /** Why a commit or an action of these records isn't signed, if one of them is at such a contract. */
  refusal({ app, commits, actions }: Extract<Sent, { bundle: unknown }>["bundle"]) {
    const all = this.#db.prepare("SELECT app, why FROM refused ORDER BY app").all() as { app: string; why: string }[];
    if (!all.length) return;
    const find = this.#db.prepare("SELECT app FROM held WHERE delegation = ?");
    for (const { delegation } of [...commits, ...actions.flatMap(({ number }) => this.rest(app, number) ?? [])]) {
      // An older version kept only what Stellar said of a record, and nothing if Stellar had forgotten it. Then it may be one of these.
      const its = (find.get(String(delegation))?.app as string | undefined) ?? this.#wentTo(delegation);
      // One that began with a later state never saw most of the older ones, and must not stop all of them for one contract.
      const found = its === undefined ? (this.from > 1 ? undefined : all[0]) : all.find(({ app }) => app === its);
      if (found) return found.why;
    }
  }

  isPast(number: bigint) {
    return !!this.#db.prepare("SELECT 1 FROM arrival WHERE CAST(number AS INTEGER) > ? LIMIT 1").get(number);
  }

  add(height: number, { bundles, exits }: ReturnType<typeof sentIn>) {
    this.#lightly(() => this.#together(() => {
      const put = this.#db.prepare("INSERT OR REPLACE INTO said VALUES (?, ?)");
      for (const [what, value] of bundles.flatMap(claims)) put.run(what, value);
      for (const { app, commits, actions } of bundles) {
        for (const a of actions) {
          const c = commits.findLast((c) => c.delegation === a.delegation);
          if (c) put.run(restId(app, a.number), toText({ delegation: c.delegation, number: c.number, key: c.key }));
        }
      }
      // In the order they were made, so the last total is the largest.
      for (const out of exits) put.run(exitId(out), String(out.total));
      if (this.from > 1) {
        // The first that it says of each tells where that was before.
        const first = this.#db.prepare("INSERT OR IGNORE INTO said VALUES (?, ?)");
        for (const c of bundles.flatMap(({ commits }) => commits)) first.run(firstOf(c.delegation), String(c.number));
        for (const out of exits) first.run(firstOf(exitId(out)), String(out.total - out.amount));
      }
      const make = this.#db.prepare("INSERT OR REPLACE INTO made VALUES (?, ?, ?)");
      for (const [what] of bundles.flatMap(claims)) make.run(what, height, "");
      for (const out of exits) make.run(exitId(out), height, String(out.total));
      this.#write("height", String(height));
    }));
    this.height = height;
  }

  /** Whether our own engine has said all of it. Throws a `Contradiction` if it said something else. */
  supports(claim: Sent) {
    const said = (what: string) =>
      this.#db.prepare("SELECT value FROM said WHERE what = ?").get(what)?.value as string | undefined;
    if ("out" in claim) return BigInt(said(exitId(claim.out)) ?? 0) >= claim.out.total && claim.out.total > 0n;
    const all = claims(claim.bundle);
    for (const [what, value] of all) {
      const known = said(what);
      if (known && known !== value) throw new Contradiction(`Our engine says something else of ${what}`);
      if (!known) return false;
    }
    return all.length > 0;
  }

  /** The first block by which our own engine had said all of it. A cash-out has to be one of the totals it said, as an honest
   * gateway sends no other. A member signs any up to the last, which takes nothing from anybody else. */
  saidIn(claim: Sent) {
    if (!this.supports(claim)) return;
    if (this.#note("unmade")) throw new Error("This folder is from an older version, which did not keep all that is needed. Name an empty one with --dir");
    const first = (what: string, total = "") =>
      this.#db.prepare("SELECT MIN(height) AS height FROM made WHERE what = ? AND total = ?").get(what, total)!.height as number | null;
    if ("out" in claim) return first(exitId(claim.out), String(claim.out.total)) ?? undefined;
    return Math.max(...claims(claim.bundle).map(([what]) => first(what)!));
  }

  /** For what our own engine never said, though it has run every block that this can be in. One that began with a later state can't tell
   * what was before it, and an operator who asks for something false can make it look so. It signs neither, but raises no alarm. */
  notMade(claim: Sent) {
    if (this.mayBeBefore(claim)) return new Unsure(`This member began with the state of block ${this.from}, so it can't check what is from before that`);
    return new Contradiction(`Not seen up to block ${this.height}: our engine made no such ${"out" in claim ? "cash-out" : "commit"}`);
  }

  /** Whether all of a claim that our engine never said can be from before it began, as far as what it said since can tell. */
  mayBeBefore(claim: Sent) {
    const { from } = this;
    if (from === 1) return false;
    const said = (what: string) => this.#db.prepare("SELECT value FROM said WHERE what = ?").get(what)?.value as string | undefined;
    const isUnder = (number: bigint, what: string) => number < BigInt(said(firstOf(what)) ?? number + 1n);
    if ("out" in claim) return isUnder(claim.out.total - 1n, exitId(claim.out));
    const { app, commits, actions } = claim.bundle;
    // A transaction can hold parts from both sides.
    const isEach = <T>(all: T[], one: (part: T) => [string, string], isBefore: (part: T) => boolean) => all.every((part) => {
      const [what, value] = one(part);
      const known = said(what);
      if (known && known !== value) throw new Contradiction(`Our engine says something else of ${what}`);
      return known !== undefined || isBefore(part);
    });
    return isEach(commits, (c) => claims({ app, commits: [c], actions: [] })[0]!, ({ delegation, number }) => isUnder(number, String(delegation)))
      && isEach(actions, (a) => claims({ app, commits: [], actions: [a] })[0]!, ({ number }) => number >> 20n <= BigInt(from));
  }

  /** Whether our own engine had said anything by then. */
  hasSaid(height: number) {
    return !!this.#db.prepare("SELECT 1 FROM made WHERE height <= ? LIMIT 1").get(height);
  }

  close() {
    this.#db.close();
  }
}

const firstOf = (what: string | bigint) => `first of ${what}`;
const restId = (app: string, action: bigint) => `rest of action ${action} of ${app}`;
const exitId = ({ token, player, to }: { token: string; player: Uint8Array; to: string }) =>
  `exit ${token} ${hex(player)} ${to}`;

/** What a bundle says, each part under a name of its own. */
function claims({ app, commits, actions }: Pick<Extract<Sent, { bundle: unknown }>["bundle"], "app" | "actions"> & {
  commits: Omit<Extract<Sent, { bundle: unknown }>["bundle"]["commits"][number], "after">[];
}): [what: string, value: string][] {
  return [
    ...commits.map(({ delegation, number, key, state, release }): [string, string] => [
      `commit ${number} of ${delegation}`,
      digest([app, key, state, release]),
    ]),
    ...actions.map(({ number, contract, data }): [string, string] => [
      `action ${number} of ${app}`,
      digest([contract, data]),
    ]),
  ];
}
