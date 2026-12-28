import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { test } from "node:test";

/** Runs a program that takes `ms` to stop and is given a second for it, and tells it again and again to end. `beside` is what else it stops. */
async function ended(ms: number, beside = "") {
  const code = `import { endAfter } from ${JSON.stringify(join(import.meta.dirname, "ending.ts"))};
    const stop = async () => { console.log("stopping"); await new Promise((done) => setTimeout(done, ${ms})); console.log("done"); };
    endAfter(() => [${beside} stop()], "a job", 1);
    setInterval(() => {}, 1000);
    console.log("ready");`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "pipe"] });
  let said = "";
  child.stderr.on("data", (chunk) => (said += chunk));
  child.stdout.on("data", (chunk) => {
    said += chunk;
    if (String(chunk).includes("ready")) child.kill("SIGINT");
    if (String(chunk).includes("stopping")) for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) child.kill(signal);
  });
  return [await once(child, "close"), said];
}

test("a program that is told twice to stop still finishes what it does then", async () => {
  assert.deepEqual(await ended(300), [[0, null], "ready\nstopping\ndone\n"]);
});

test("a program whose stop never ends is over in time, and says what may not be done", { timeout: 20_000 }, async () => {
  assert.deepEqual(await ended(2 ** 30), [[1, null], "ready\nstopping\nEnded after 1 s, before it was done: a job\n"]);
});

test("a stop that fails cuts no other short, and the program says what may not be done", async () => {
  const [how, said] = await ended(300, 'Promise.reject("the disk is full"),');
  assert.deepEqual([how, said], [[1, null], "ready\nstopping\ndone\nEnded, but not all was done: a job the disk is full\n"]);
});
