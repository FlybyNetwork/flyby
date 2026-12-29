import { createHash } from "node:crypto";
import { constants, createReadStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from "node:fs";
import { copyFile, readdir, stat } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { pipeline } from "node:stream/promises";
import { holdFolder, stopLeftover } from "./node.ts";
import { accountsIn, checkRecords } from "./session.ts";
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
}

/** The number of the last transaction that Stellar has from an account. */
type LastUsed = (account: string) => Promise<bigint>;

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
  await finish(part);
  rmSync(to, { recursive: true, force: true });
  renameSync(part, to);
}

/** Throws if the accounts have sent anything since the folder was at work. Its engine still holds what was paid out since
 * then, and it would sign other states under numbers that were used. */
async function checkNewest(dir: string, lastUsed: LastUsed) {
  const numbers = load(join(dir, "numbers.json")) as Record<string, bigint | { number: bigint }>;
  for (const account of accountsIn(dir)) {
    const known = numbers[account]!;
    const last = typeof known === "bigint" ? known : known.number;
    if ((await lastUsed(account)) > last) {
      throw new Error(`This copy is too old. The session has sent Stellar more since, and the copy would pay some cash-outs again. Nothing can bring it up to date, so it can't be used. Go on with the newest folder there is`);
    }
  }
}

function checkSession(dir: string) {
  if (existsSync(join(dir, "seen.db")) || existsSync(join(dir, "key.json"))) {
    throw new Error(`${dir} belongs to a member of a council. Nobody can tell whether a copy of it is the newest, and an older one could sign twice under one number. So a member that lost its folder starts with an empty one, and the operator puts its new key in place of the old`);
  }
  if (!existsSync(join(dir, "session.json"))) throw new Error(`${dir} has no session in it`);
  checkRecords(dir, accountsIn(dir));
}

/** Copies the folder of a session that is stopped. */
export async function saveCopy(from: string, to: string) {
  const [dir, copy] = [resolve(from), resolve(to)];
  checkSession(dir);
  if (`${copy}${sep}`.startsWith(`${dir}${sep}`)) throw new Error("The copy can't be inside the folder itself");
  const letGo = holdFolder(dir);
  try {
    await stopLeftover(join(dir, "chain"));
    const files = await filesIn(dir);
    await copyAll(dir, copy, files, async (part) => {
      const list: List = { at: Date.now(), files: {} };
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
export async function restoreCopy(from: string, to: string, lastUsed: LastUsed) {
  const [copy, dir] = [resolve(from), resolve(to)];
  if (!existsSync(join(copy, LIST))) throw new Error(`${copy} is no whole copy: it has no ${LIST}`);
  const { at, files } = load(join(copy, LIST)) as List;
  const there = await filesIn(copy);
  const [missing, strange] = [Object.keys(files).filter((path) => !there.includes(path)), there.filter((path) => !(path in files))];
  if (missing.length || strange.length) throw new Error(`${copy} is not as it was made: ${missing.length ? `${missing[0]} is missing` : `${strange[0]} was added`}`);
  checkSession(copy);
  await checkNewest(copy, lastUsed);
  await copyAll(copy, dir, there, async (part) => {
    for (const path of there) if ((await sum(join(part, path))) !== files[path]) throw new Error(`${path} is damaged in the copy, so it can't be used`);
  });
  return at;
}
