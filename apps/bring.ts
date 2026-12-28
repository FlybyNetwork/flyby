// How start.ts brings the apps up. One whose contracts are older than this code must not hold up the others.

import type { ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";

export interface Part {
  spawn: () => ChildProcess;
  /** What is in the line that it prints once it is ready. */
  ready: string;
  /** Whether it is started again if it stops. */
  again: boolean;
  isStopping: () => boolean;
  /** Stops everything. */
  stop: () => void;
}

/**
 * Runs a part and waits until it is ready. If it stops, everything does, unless it is `again`. One that says its contracts are
 * older than this code may not work with them: if it stops, everything else goes on without it.
 * Gives whether it said so.
 */
export function untilReady(name: string, { spawn, ready, again, isStopping, stop }: Part) {
  return new Promise<boolean>((done) => {
    let old = false;
    const run = () => {
      const child = spawn();
      // Its last lines come before this, and after its exit.
      child.once("close", async (code) => {
        if (isStopping()) return;
        console.error(`${name} stopped (${code})`);
        if (old) done(true);
        if (!again) return old ? undefined : stop();
        await sleep(5000);
        if (!isStopping()) run();
      });
      createInterface(child.stdout!).on("line", (line) => {
        console.log(`${name}: ${line}`);
        old ||= line.includes('"kind":"old contract"');
        if (line.includes(ready)) done(old);
      });
    };
    run();
  });
}

export interface Template {
  setUp: () => Promise<unknown>;
  /** Whether the setup left contracts in use that are older than this code. */
  isOld: () => boolean;
  /** Runs what plays or works beside the contracts, until it is ready. */
  program?: () => Promise<unknown>;
  page: (old: boolean) => Promise<unknown>;
  say: (text: string) => void;
  network: string;
}

/** Brings up an app that a deploy.ts sets up. Its program is made for the contracts in this code, so it does not run beside older ones. */
export async function bringUp(name: string, { setUp, isOld, program, page, say, network }: Template) {
  await setUp();
  const old = isOld();
  if (program && old) {
    say(`${name}: its program is made for the contracts in this code, and older ones are in use, so it does not run. The rest goes on. To use the new ones: (cd apps/${name} && node deploy.ts --dir data/${network} --replace), then start again. What users left in the old ones stays there.`);
  } else await program?.();
  await page(old);
}
