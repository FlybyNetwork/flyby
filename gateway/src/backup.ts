import { createHash } from "node:crypto";
import { constants, createReadStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { copyFile, readdir, stat } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import type { rpc } from "@stellar/stellar-sdk";
import { stopwatch } from "./clock.ts";
import { holdFolder, stopLeftover } from "./node.ts";
import { checkChannels, hasSent, lastIn, numbersIn, numbersOf, wasOurs } from "./numbers.ts";
import { accountsIn, channelsIn, checkRecords, paymentsFile, type Saved } from "./session.ts";
import { VALID_SECONDS } from "./stellar.ts";
import { load, save } from "./text.ts";
import { sizeOf, Waiting } from "./waiting.ts";

/** Written last, so a copy without it was cut short. */
const LIST = "copied.json";
/** The lock belongs to a process, and the engine makes its spare copies of the index anew. */
const isLeftOut = (path: string) => /^(lock\.db.*|index-.*|.*\.new|copied\.json)$/.test(path.split(sep)[0]!);

/** How long Stellar's server has to get past the time until which what was sent can land. It may be behind. */
const SETTLED_MS = VALID_SECONDS * 1000 + 30_000;

interface List {
  /** In milliseconds since 1970. */
  at: number;
  /** The SHA-256 of each file, by its path. */
  files: Record<string, string>;
  /** The accounts whose last transaction had landed. */
  landed?: string[];
}

/** What Stellar says: the number of the last transaction of each account that it has, and whether a transaction landed. No answer is an error. */
export interface Ledger {
  used(accounts: string[]): Promise<Map<string, bigint>>;
  getTransaction: rpc.Server["getTransaction"];
}

export const ledgerOf = (server: rpc.Server): Ledger => ({
  used: (accounts) => numbersOf(server, accounts),
  getTransaction: (hash) => server.getTransaction(hash),
});

async function sum(file: string) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(file), hash);
  return hash.digest("hex");
}

async function filesIn(dir: string) {
  const found: string[] = [];
  const paths = (await readdir(dir, { recursive: true })).filter((path) => !isLeftOut(path));
  for (const path of paths.sort()) if ((await stat(join(dir, path))).isFile()) found.push(path);
  return found;
}

/** Copies the files under another name first, so that what has the right name is whole. */
async function copyAll(from: string, to: string, files: string[], finish: (part: string) => Promise<void>) {
  if (existsSync(to) && readdirSync(to).length) throw new Error(`${to} is not empty. Name a new folder`);
  const part = `${to}.part`;
  rmSync(part, { recursive: true, force: true });
  mkdirSync(part, { recursive: true, mode: 0o700 });
  for (const path of files) {
    mkdirSync(dirname(join(part, path)), { recursive: true, mode: 0o700 });
    await copyFile(join(from, path), join(part, path), constants.COPYFILE_FICLONE);
  }
  await finish(part).catch((e) => {
    rmSync(part, { recursive: true, force: true });
    throw e;
  });
  rmSync(to, { recursive: true, force: true });
  renameSync(part, to);
}

/** What each account that Stellar has sent last, as the folder has it and as Stellar does. */
async function compare(dir: string, ledger: Ledger) {
  const [own, channels] = [accountsIn(dir), channelsIn(dir)];
  const saved = lastIn(dir);
  const used = await ledger.used([...own, ...channels]);
  const gone = own.find((account) => !used.has(account));
  if (gone) throw new Error(`Stellar has no account ${gone}`);
  return [...used].map(([account, number]) => ({ account, used: number, last: saved.own[account] ?? saved.channels[account] }));
}

/** The accounts whose last transaction landed, and why that isn't known of all of them. One that is still on its way is waited for: once
 * Stellar has forgotten it, nobody could tell whether another copy used its number. */
async function landedIn(dir: string, ledger: Ledger, clock: typeof stopwatch) {
  const channels = channelsIn(dir);
  const landed = new Set<string>();
  for (const end = clock.now() + SETTLED_MS; ; await clock.sleep(1000)) {
    let [isOnItsWay, isBehind] = [false, false];
    let unknown: string | undefined;
    const failed = (e: unknown) => void (unknown = e instanceof Error ? e.message : String(e));
    const known = (await compare(dir, ledger).catch(failed)) ?? [];
    checkChannels(dir, known.flatMap(({ account, used }) => (channels.includes(account) ? used : [])));
    await Promise.all(known.map(async ({ account, used, last }) => {
      if (last ? used === last.number && landed.has(account) : !hasSent(used)) return;
      isBehind ||= !last || used > last.number;
      if (last && used < last.number) {
        const answers = await Promise.all(last.hashes.map((hash) => ledger.getTransaction(hash)));
        // By Stellar's clock, as `at` is, and not by the computer's. One that landed since is seen the next time.
        if (answers.some((one) => one.status !== "NOT_FOUND" || one.latestLedgerCloseTime * 1000 <= last.at + VALID_SECONDS * 1000)) isOnItsWay = true;
        return;
      }
      // One that Stellar has forgotten counts as landed, or no copy of a quiet session would be good. If another copy sent it, and nothing
      // else since, that stays unseen, as it does when the session itself goes on.
      if (last && used === last.number && (await wasOurs(last, ledger)) !== false) return void landed.add(account);
      throw new Error(`${account} has sent something that this folder doesn't know of`);
    }).map((one) => one.catch(failed)));
    if (isBehind || (!unknown && !isOnItsWay)) return { landed: [...landed], unknown };
    if (clock.now() >= end) return { landed: [...landed], unknown: unknown ?? "what the session sent last may have landed, and this server hasn't got as far" };
  }
}

/** Throws if the accounts have sent anything since the folder was at work. Its engine still holds what was paid out since
 * then, and it would sign other states under numbers that were used. */
async function checkNewest(dir: string, landed: string[], ledger: Ledger) {
  for (const { account, used, last } of await compare(dir, ledger)) {
    // One that the folder doesn't know was made since, and anyone can make one.
    const isOurs = last ? used < last.number || (used === last.number && (landed.includes(account) || (await wasOurs(last, ledger)))) : !hasSent(used);
    if (isOurs) continue;
    if (isOurs === undefined) {
      throw new Error(`Nobody can tell any more whether the session went on after this copy: what it last sent was still on its way when it was copied, and this Stellar server has forgotten it. If it did, the copy would pay some cash-outs again. Name a server that keeps more with --rpc`);
    }
    throw new Error(`This copy is too old. The session has sent Stellar more since, and the copy would pay some cash-outs again. Nothing can bring it up to date, so it can't be used. Go on with the newest folder there is`);
  }
}

function checkKind(dir: string) {
  if (existsSync(join(dir, "seen.db")) || existsSync(join(dir, "key.json"))) {
    throw new Error(`${dir} belongs to a member of a council. Nobody can tell whether a copy of it is the newest, and an older one could sign twice under one number. So a member that lost its folder starts with an empty one, and the operator puts its new key in place of the old`);
  }
  if (!existsSync(join(dir, "session.json"))) throw new Error(`${dir} has no session in it`);
  const numbers = numbersIn(dir).own;
  const known = existsSync(numbers) ? (load(numbers) as object) : {};
  const { isNew, progress } = load(join(dir, "session.json")) as { isNew?: boolean; progress: { block: bigint } };
  if ((isNew || progress.block === 0n) && accountsIn(dir).some((account) => !(account in known))) {
    throw new Error(`The session in ${dir} never let anyone in, so there is nothing to bring back. Start a new one in an empty folder`);
  }
}

/** Copies the folder of a session that is stopped. `unknown` says why Stellar didn't confirm that the folder is the newest, if so. */
export async function saveCopy(from: string, to: string, ledger: Ledger, clock = stopwatch) {
  const [dir, copy] = [resolve(from), resolve(to)];
  checkKind(dir);
  if (`${copy}${sep}`.startsWith(`${dir}${sep}`)) throw new Error("The copy can't be inside the folder itself");
  const letGo = holdFolder(dir);
  try {
    checkRecords(dir, accountsIn(dir));
    await stopLeftover(join(dir, "chain"));
    const { landed, unknown } = await landedIn(dir, ledger, clock);
    const files = await filesIn(dir);
    await copyAll(dir, copy, files, async (part) => {
      const list: List = { at: Date.now(), files: {}, landed };
      for (const path of files) {
        list.files[path] = await sum(join(part, path));
        if (list.files[path] !== (await sum(join(dir, path)))) throw new Error(`${path} came out differently. Try again`);
      }
      save(join(part, LIST), list);
    });
    return { files: files.length, unknown };
  } finally {
    letGo();
  }
}

/** Makes a session's folder from a copy, unless the copy is damaged or the session went on after it. Returns when it was made. */
export async function restoreCopy(from: string, to: string, ledger: Ledger) {
  const [copy, dir] = [resolve(from), resolve(to)];
  if (!existsSync(join(copy, LIST))) throw new Error(`${copy} is no whole copy: it has no ${LIST}`);
  const { at, files, landed = [] } = load(join(copy, LIST)) as List;
  const there = await filesIn(copy);
  const [missing, strange] = [Object.keys(files).filter((path) => !there.includes(path)), there.filter((path) => !(path in files))];
  if (missing.length || strange.length) throw new Error(`${copy} is not as it was made: ${missing.length ? `${missing[0]} is missing` : `${strange[0]} was added`}`);
  checkKind(copy);
  await checkNewest(copy, landed, ledger);
  await copyAll(copy, dir, there, async (part) => {
    for (const path of there) if ((await sum(join(part, path))) !== files[path]) throw new Error(`${path} is damaged in the copy, so it can't be used`);
    // Not in the copy, as the payments can't be read where nothing may be written.
    checkRecords(part, accountsIn(part));
  });
  return at;
}

/** How much can wait in an earlier version's file. It writes the file as one text, and Node.js makes none of over 537 million characters. */
const MOST_TO_GO_BACK = 400_000_000;

/** Writes what waits into the session's file, as a version from before `Waiting` reads it. Such a one doesn't start without, and doesn't
 * see whether the folder is an old copy, as it knows no accounts for commits. Returns how much that is. */
export async function goBack(dir: string, ledger: Ledger, clock = stopwatch, most = MOST_TO_GO_BACK) {
  const file = join(dir, "session.json");
  if (!existsSync(file)) throw new Error(`There is no ${file}. Name the session's folder with --dir`);
  const letGo = holdFolder(dir);
  try {
    checkRecords(dir, accountsIn(dir));
    const saved: Saved = load(file);
    const size = sizeOf(paymentsFile(dir, saved), saved.progress);
    if (size > most) {
      const mb = (characters: number) => Math.ceil(characters / 1e6);
      throw new Error(`An earlier version can't go on here: what waits for Stellar and for apps is ${mb(size)} MB, and it can hold ${mb(most)} MB. Nothing was changed and nothing is lost: the session goes on with this version`);
    }
    const { unknown } = await landedIn(dir, ledger, clock);
    if (unknown) throw new Error(`Stellar didn't confirm that ${dir} is the newest folder of its session, and an earlier version wouldn't notice if it isn't: ${unknown}. Nothing was changed. --rpc names another server`);
    const waiting = new Waiting(paymentsFile(dir, saved));
    const waits = waiting.read(saved.progress);
    waiting.close();
    save(file, { ...saved, progress: { ...saved.progress, ...waits, waiting: undefined, offered: undefined } });
    return waits.bundles.length;
  } finally {
    letGo();
  }
}
