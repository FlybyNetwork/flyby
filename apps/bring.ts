// How start.ts brings the apps up. One whose contracts are older than this code must not hold up the others.

import type { ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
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
  /** Stops everything. */
  stop: () => void;
}

/**
 * Runs a part and waits until it is ready. If it stops, everything does, unless it is `again`. One whose contracts are older than
 * this code may not work with them: if it stops, or never gets ready, everything else goes on.
 * Gives whether they are older.
 */
export function untilReady(name: string, { spawn, ready, again, old = false, patience = PATIENCE_MS, tries = TRIES, pause = PAUSE_MS, isStopping, stop }: Part) {
  return new Promise<boolean>((done) => {
    const isOld = () => {
      old = true;
      setTimeout(() => done(true), patience).unref();
    };
    if (old) isOld();
    let isReady = false;
    const run = () => {
      const child = spawn();
      // Its last lines come before this, and after its exit.
      child.once("close", async (code) => {
        if (isStopping()) return;
        const more = !again && !old && !isReady && --tries > 0;
        console.error(`${name} stopped (${code})${more ? ". Trying again" : ""}`);
        if (old) done(true);
        if (!again && !more) return old ? undefined : stop();
        await sleep(pause);
        if (!isStopping()) run();
      });
      createInterface(child.stdout!).on("line", (line) => {
        console.log(`${name}: ${line}`);
        if (!old && line.includes('"kind":"old contract"')) isOld();
        if (!line.includes(ready)) return;
        isReady = true;
        done(old);
      });
    };
    run();
  });
}

/** Runs a part that finishes by itself. One that fails is tried again, a few times until it stops everything, or without end if it is `again`. */
export function untilDone(name: string, { spawn, again, pause = PAUSE_MS, isStopping, stop }: Pick<Part, "spawn" | "pause" | "isStopping" | "stop"> & { again: () => boolean }) {
  return new Promise<void>((done) => {
    let failed = 0;
    const run = () => spawn().once("exit", async (code) => {
      if (code === 0) return done();
      if (isStopping()) return;
      const isLast = ++failed >= TRIES;
      const ends = isLast && !again();
      console.error(`${name} failed (${code})${ends ? "" : ". Trying again"}`);
      if (ends) return stop();
      await sleep(isLast ? 6 * pause : pause);
      if (!isStopping()) run();
    });
    run();
  });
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

/** Writes down what a page reads of its contract, also for the page that is up, unless that is about another contract: it is made again then. */
export function publish(file: string, its: { app: string; [more: string]: unknown }, served?: string) {
  writeFileSync(`${file}.new`, JSON.stringify(its));
  renameSync(`${file}.new`, file);
  const up = served && join(served, basename(file));
  if (up && existsSync(up) && JSON.parse(readFileSync(up, "utf8")).app === its.app) tell(served, file);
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
