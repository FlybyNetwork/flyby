import { createHash } from "node:crypto";
import { constants, createReadStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { copyFile, readdir, stat } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import type { rpc } from "@stellar/stellar-sdk";
import { holdFolder, stopLeftover } from "./node.ts";
import { AnotherCopy, checkChannels, hasSent, lastIn, numbersIn, numbersOf, wasOurs } from "./numbers.ts";
import { accountsIn, channelsIn, checkRecords } from "./session.ts";
import { load, save } from "./text.ts";

/** Written last, so a copy without it was cut short. */
const LIST = "copied.json";
/** The lock belongs to a process, and the engine makes its spare copies of the index anew. */
const isLeftOut = (path: string) => /^(lock\.db.*|index-.*|.*\.new|copied\.json)$/.test(path.split(sep)[0]!);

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

/** The accounts whose last transaction is known to have landed. It may still be on its way, and then another copy could use its number. */
async function landedIn(dir: string, ledger: Ledger) {
  const known = await compare(dir, ledger);
  const channels = channelsIn(dir);
  checkChannels(dir, known.flatMap(({ account, used }) => (channels.includes(account) ? used : [])));
  const all = await Promise.all(known.map(async ({ account, used, last }) =>
    // One that Stellar has forgotten landed long before, and the session itself goes on after it too.
    last && used === last.number && (await wasOurs(last, ledger)) !== false ? [account] : []));
  return all.flat();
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

/** Copies the folder of a session that is stopped. */
export async function saveCopy(from: string, to: string, ledger: Ledger) {
  const [dir, copy] = [resolve(from), resolve(to)];
  checkKind(dir);
  checkRecords(dir, accountsIn(dir));
  if (`${copy}${sep}`.startsWith(`${dir}${sep}`)) throw new Error("The copy can't be inside the folder itself");
  const letGo = holdFolder(dir);
  try {
    await stopLeftover(join(dir, "chain"));
    // Without an answer it is asked when the copy is needed.
    const landed = await landedIn(dir, ledger).catch((e) => {
      if (e instanceof AnotherCopy) throw e;
      return [];
    });
    const files = await filesIn(dir);
    await copyAll(dir, copy, files, async (part) => {
      const list: List = { at: Date.now(), files: {}, landed };
      for (const path of files) {
        list.files[path] = await sum(join(part, path));
        if (list.files[path] !== (await sum(join(dir, path)))) throw new Error(`${path} came out differently. Try again`);
      }
      save(join(part, LIST), list);
    });
    return files.length;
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
