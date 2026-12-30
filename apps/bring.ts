// How start.ts brings the apps up. One whose contracts are older than this code must not hold up the others.

import { type ChildProcess, execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { lastOf } from "./reason.ts";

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
  /** One that takes longer is ended, and not tried again. */
  limit?: number;
  isStopping: () => boolean;
  /** Told when a part without a `stop` stops after it was ready. */
  lost?: () => void;
  /** Stops everything. Without it, everything else goes on: a part that never got ready or done throws, in one line. */
  stop?: () => void;
}

/** Holds back what a part says on a piped stderr, until it is known whether it fails. */
function hold({ stderr }: ChildProcess) {
  let text = "";
  let failed: string | undefined;
  let isOut = false;
  if (stderr) {
    createInterface(stderr).on("line", (line) => {
      // As failed.ts has it.
      if (line.startsWith('{"kind":"failed"')) failed = (JSON.parse(line) as { why: string }).why;
      else if (isOut) process.stderr.write(`${line}\n`);
      else text += `${line}\n`;
    });
  }
  return {
    letOut: (tell: (said: string) => unknown = (said) => process.stderr.write(said)) => {
      if (!isOut) tell(text);
      isOut = true;
    },
    /** For the end of a line that says that it failed. */
    why: () => {
      const reason = failed ?? (isOut ? undefined : lastOf(text));
      return reason ? `: ${reason}` : "";
    },
  };
}

/** Ends a program that is not `over` in time, unless it `mayGoOn` by then. */
function timed(child: ChildProcess, limit: number | undefined, mayGoOn: () => boolean) {
  let isLate = false;
  const end = limit && setTimeout(() => {
    if (mayGoOn()) return;
    isLate = true;
    child.kill("SIGKILL");
  }, limit);
  return { over: () => clearTimeout(end), isLate: () => isLate };
}

/**
 * Runs a part and waits until it is ready. If it stops, everything does, unless it is `again` or has no `stop`. One whose contracts
 * are older than this code may not work with them: if it stops, or never gets ready, everything else goes on.
 * Gives whether they are older.
 */
export function untilReady(name: string, { spawn, ready, again, old = false, patience = PATIENCE_MS, tries = TRIES, pause = PAUSE_MS, limit, isStopping, lost, stop }: Part) {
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
      const time = timed(child, limit, () => old);
      // Its last lines come before this, and after its exit.
      child.once("close", async (code) => {
        time.over();
        if (isStopping()) return;
        const more = !again && !old && !isReady && !time.isLate() && --tries > 0;
        const what = `${name} ${time.isLate() ? `was not ready after ${limit! / 60_000} minutes` : `stopped (${code})`}${errors.why()}`;
        const isLeftOut = !again && !more && !old && !stop;
        if (isLeftOut && !isReady) return fail(new Error(what));
        console.error(`${what}${more ? ". Trying again" : isLeftOut ? ". Everything else goes on. Start again to have it back" : ""}`);
        if (isLeftOut) lost?.();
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
        time.over();
        errors.letOut();
        done(old);
      });
    };
    run();
  });
}

/** A setup left this session without its app, and said why. Trying again changes nothing. */
export class NotHere extends Error {}
/** The exit code that says so: NOT_HERE in launch.ts. */
const NOT_HERE = 3;

/** Runs a part that finishes by itself. One that fails is tried again, a few times until it stops everything or throws, or without end if it is `again`. */
export function untilDone(name: string, { spawn, again, pause = PAUSE_MS, limit, isStopping, stop, tell }: Pick<Part, "spawn" | "pause" | "limit" | "isStopping" | "stop"> & { again: () => boolean; /** Told what a run said is wrong, or nothing. */ tell?: (text: string) => void }) {
  return new Promise<void>((done, fail) => {
    let failed = 0;
    const run = () => {
      const child = spawn();
      const errors = hold(child);
      const time = timed(child, limit, again);
      child.once("close", async (code) => {
        time.over();
        if (code === 0) {
          errors.letOut(tell && ((text) => tell(text.trimEnd())));
          return done();
        }
        if (isStopping()) return;
        if (code === NOT_HERE) {
          errors.letOut();
          return fail(new NotHere(`${name} left the app where it is, for the reason above`));
        }
        const isLast = ++failed >= TRIES || time.isLate();
        const ends = isLast && !again();
        const what = `${name} ${time.isLate() ? `was not ready after ${limit! / 60_000} minutes` : `failed (${code})`}${errors.why()}`;
        if (ends && !stop) return fail(new Error(what));
        (tell ?? console.error)(`${what}${ends ? "" : ". Trying again"}`);
        if (ends) return stop?.();
        await sleep(isLast ? 6 * pause : pause);
        if (!isStopping()) run();
      });
    };
    run();
  });
}

/** The processes that one started: those in its group, which stay there when it is gone, and all that they started. With `folder`, also
 * the engines on that folder: one is in a group of its own, and has no parent once what ran it is gone. */
export function ranBy(pid: number, folder?: string) {
  let all: { one: number; parent: number; group: number; command: string }[];
  try {
    all = execFileSync("ps", ["-Awwo", "pid=,ppid=,pgid=,args="], { encoding: "utf8", maxBuffer: 1 << 26 }).trim().split("\n").map((line) => {
      const [, one, parent, group, command] = /^\s*(\d+)\s+(\d+)\s+(\d+) ?(.*)$/.exec(line) ?? [];
      return { one: Number(one), parent: Number(parent), group: Number(group), command: command ?? "" };
    });
  } catch {
    // A stop goes on without `ps`.
    return [];
  }
  const found = new Set([pid]);
  for (let before = 0; before < found.size;) {
    before = found.size;
    for (const { one, parent, group, command } of all) {
      if (group === pid || found.has(parent) || (folder && `${command} `.includes(` --data-dir ${folder} `))) found.add(one);
    }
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

const appIn = (file: string) => (JSON.parse(readFileSync(file, "utf8")) as { app?: string }).app;
/** Those of the files whose app is another than when they were last asked for. */
export function newApps(folder: string, files: string[]) {
  const known = new Map<string, string | undefined>();
  return () => files.filter((name) => {
    const file = join(folder, name);
    if (!existsSync(file) || known.get(name) === appIn(file)) return false;
    known.set(name, appIn(file));
    return true;
  });
}
/** Gives a page that is up what the setup says now, such as that its contracts are old: `live/check.ts` goes by it. One that was made for
 * another contract would call this one wrongly, so it's left alone, and the answer is false. `isNew` if it was just made for this one. */
export function tell(served: string, file: string, isNew = false) {
  const to = join(served, basename(file));
  if (!existsSync(to)) return true;
  if (!isNew && appIn(to) !== appIn(file)) return false;
  put(file, to);
  return true;
}
/** Copies it whole or not at all, as a page may ask for it at any time. */
export function put(file: string, to: string) {
  copyFileSync(file, `${to}.new`);
  renameSync(`${to}.new`, to);
}

/** Writes down what a page reads of its contract, also for the page that is up. One for another contract is made again. */
export function publish(file: string, its: { app: string; [more: string]: unknown }, served?: string) {
  writeFileSync(`${file}.new`, JSON.stringify(its));
  renameSync(`${file}.new`, file);
  if (served) tell(served, file);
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
    say(`${name}: its contracts are older than this code, so its program may not work with them. Everything else goes on. To use the new ones: (cd apps/${name} && node deploy.ts --dir data/${network} --replace), then start again. If users still have something in the old ones, that stops and says how to go on.`);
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
