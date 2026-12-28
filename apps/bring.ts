// How start.ts brings the apps up. One whose contracts are older than this code must not hold up the others.

import { type ChildProcess, execFileSync } from "node:child_process";
import { copyFileSync, existsSync, renameSync } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

/** An app with older contracts is waited for so long. */
const PATIENCE_MS = 60_000;
/** A part that fails while all is coming up is tried this many times. */
const TRIES = 3;
const PAUSE_MS = 5000;

/** Does a few things at a time, in the order they were asked for. */
export function few(most: number) {
  const waiting: (() => void)[] = [];
  let busy = 0;
  return async <T>(work: () => Promise<T>) => {
    if (busy < most) busy++;
    else await new Promise<void>((next) => waiting.push(next));
    try {
      return await work();
    } finally {
      const next = waiting.shift();
      if (next) next();
      else busy--;
    }
  };
}

export interface Part {
  spawn: () => ChildProcess;
  /** What is in the line that it prints once it is ready. */
  ready: string;
  /** Whether it is started again if it stops. */
  again: boolean;
  /** Whether its contracts are older than this code. Some only say so themselves. */
  old?: boolean;
  patience?: number;
  /** How often it may stop before it was ready, until that stops everything. */
  tries?: number;
  pause?: number;
  isStopping: () => boolean;
  /** Stops everything. Without it, everything else goes on: a part that never got ready or done throws, in one line. */
  stop?: () => void;
}

/** What went wrong, in one line. Of an error that ended a program, that is its message and its cause. */
export function reasonOf(text: string) {
  const [error, cause] = [/^\w*Error\b.*?: (.+)$/m, /^ *\[cause\]: (?:\w*Error\b.*?: )?(.+)$/m].map((what) => what.exec(text)?.[1]);
  if (error) return cause ? `${error} (${cause})` : error;
  return text.split("\n").find((line) => line.trim() && !line.startsWith("("));
}

/** Holds back what a part says on a piped stderr, until it is known whether it fails. */
function hold({ stderr }: ChildProcess) {
  let text = "";
  let isOut = false;
  stderr?.on("data", (chunk: Buffer) => void (isOut ? process.stderr.write(chunk) : (text += chunk)));
  return {
    letOut: () => {
      if (!isOut) process.stderr.write(text);
      isOut = true;
    },
    /** For the end of a line that says that it failed. */
    why: () => {
      const reason = isOut ? undefined : reasonOf(text);
      return reason ? `: ${reason}` : "";
    },
  };
}

/**
 * Runs a part and waits until it is ready. If it stops, everything does, unless it is `again` or has no `stop`. One whose contracts
 * are older than this code may not work with them: if it stops, or never gets ready, everything else goes on.
 * Gives whether they are older.
 */
export function untilReady(name: string, { spawn, ready, again, old = false, patience = PATIENCE_MS, tries = TRIES, pause = PAUSE_MS, isStopping, stop }: Part) {
  return new Promise<boolean>((done, fail) => {
    const isOld = () => {
      old = true;
      setTimeout(() => done(true), patience).unref();
    };
    if (old) isOld();
    let isReady = false;
    const run = () => {
      const child = spawn();
      const errors = hold(child);
      if (old) errors.letOut();
      // Its last lines come before this, and after its exit.
      child.once("close", async (code) => {
        if (isStopping()) return;
        const more = !again && !old && !isReady && --tries > 0;
        const what = `${name} stopped (${code})${errors.why()}`;
        const isLeftOut = !again && !more && !old && !stop;
        if (isLeftOut && !isReady) return fail(new Error(what));
        console.error(`${what}${more ? ". Trying again" : isLeftOut ? ". Everything else goes on. Start again to have it back" : ""}`);
        if (old) done(true);
        if (!again && !more) return old ? undefined : stop?.();
        await sleep(pause);
        if (!isStopping()) run();
      });
      createInterface(child.stdout!).on("line", (line) => {
        console.log(`${name}: ${line}`);
        if (!old && line.includes('"kind":"old contract"')) {
          isOld();
          errors.letOut();
        }
        if (!line.includes(ready)) return;
        isReady = true;
        errors.letOut();
        done(old);
      });
    };
    run();
  });
}

/** Runs a part that finishes by itself. One that fails is tried again, a few times until it stops everything or throws, or without end if it is `again`. */
export function untilDone(name: string, { spawn, again, pause = PAUSE_MS, isStopping, stop }: Pick<Part, "spawn" | "pause" | "isStopping" | "stop"> & { again: () => boolean }) {
  return new Promise<void>((done, fail) => {
    let failed = 0;
    const run = () => {
      const child = spawn();
      const errors = hold(child);
      child.once("close", async (code) => {
        if (code === 0) {
          errors.letOut();
          return done();
        }
        if (isStopping()) return;
        const isLast = ++failed >= TRIES;
        const ends = isLast && !again();
        const what = `${name} failed (${code})${errors.why()}`;
        if (ends && !stop) return fail(new Error(what));
        console.error(`${what}${ends ? "" : ". Trying again"}`);
        if (ends) return stop?.();
        await sleep(isLast ? 6 * pause : pause);
        if (!isStopping()) run();
      });
    };
    run();
  });
}

/** The processes that one started: those in its group, which stay there when it is gone, and all that they started. */
export function ranBy(pid: number) {
  let all: number[][];
  try {
    all = execFileSync("ps", ["-Ao", "pid=,ppid=,pgid="], { encoding: "utf8" }).trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number));
  } catch {
    // A stop goes on without `ps`.
    return [];
  }
  const found = new Set([pid]);
  for (let before = 0; before < found.size;) {
    before = found.size;
    for (const [one, parent, group] of all) if (group === pid || found.has(parent!)) found.add(one!);
  }
  found.delete(pid);
  return [...found];
}

/** Waits until these processes have ended. Gives those that have not in time. */
export async function ended(pids: number[], patience = 20_000) {
  const isThere = (pid: number) => {
    try {
      return process.kill(pid, 0);
    } catch {
      return false;
    }
  };
  for (const end = Date.now() + patience; (pids = pids.filter(isThere)).length && Date.now() < end;) await sleep(100);
  return pids;
}

/** Which session answers there, if one does. */
export async function holder(gateway: string) {
  try {
    const { hub, network } = await (await fetch(`${gateway}/status`, { signal: AbortSignal.timeout(3000) })).json() as { hub: string; network: { passphrase: string } };
    return `a session on ${network.passphrase.startsWith("Test") ? "testnet" : "a local network"} whose hub is ${hub}`;
  } catch {
    return undefined;
  }
}

/** What the operator's list of ways out has for an app: the calls of its contract that bring players' money out. A contract that is
 * older than this code keeps those it had, as they are the ones it knows. */
export const waysOf = (listed: Record<string, string[]>, { app, waysOut }: { app: string; waysOut?: string[] }, old: boolean) =>
  (old && listed[app]) || waysOut || [];

/** Gives a page that is not made again what the setup says now, such as that its contracts are old: `live/check.ts` goes by it. */
export function tell(served: string, file: string) {
  const to = join(served, basename(file));
  if (!existsSync(to)) return;
  copyFileSync(file, `${to}.new`);
  renameSync(`${to}.new`, to);
}

export interface Template {
  setUp: () => Promise<unknown>;
  /** Whether the setup left contracts in use that are older than this code. */
  isOld: () => boolean;
  /** Runs what plays or works beside the contracts, until it is ready. */
  program?: (old: boolean) => Promise<unknown>;
  page: (old: boolean) => Promise<unknown>;
  say: (text: string) => void;
  network: string;
}

/** Brings up an app that a deploy.ts sets up. Its program runs beside older contracts too, and may do nothing there: the
 * auction's opens no bids then. */
export async function bringUp(name: string, { setUp, isOld, program, page, say, network }: Template) {
  await setUp();
  const old = isOld();
  if (program && old) {
    say(`${name}: its contracts are older than this code, so its program may not work with them. Everything else goes on. To use the new ones: (cd apps/${name} && node deploy.ts --dir data/${network} --replace), then start again. What users left in the old ones stays there.`);
  }
  await program?.(old);
  await page(old);
}

/** Brings up all, but one before the others: they wait until `up` says that its program runs, and no longer than `most`. */
export async function bringFirst(first: () => Promise<unknown>, up: Promise<unknown>, others: (() => Promise<unknown>)[], most = 5000) {
  const all = first();
  await Promise.race([up, all, sleep(most, undefined, { ref: false })]);
  await Promise.all([all, ...others.map((other) => other())]);
}
