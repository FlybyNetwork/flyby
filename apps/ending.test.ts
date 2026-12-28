import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { test } from "node:test";

test("a program that is told twice to stop still finishes what it does then", async () => {
  const code = `import { endAfter } from ${JSON.stringify(join(import.meta.dirname, "ending.ts"))};
    endAfter(async () => { console.log("stopping"); await new Promise((done) => setTimeout(done, 500)); console.log("done"); });
    setInterval(() => {}, 1000);
    console.log("ready");`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] });
  let said = "";
  child.stdout.on("data", (chunk) => {
    said += chunk;
    if (String(chunk).includes("ready")) child.kill("SIGINT");
    if (String(chunk).includes("stopping")) for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) child.kill(signal);
  });
  assert.deepEqual([await once(child, "close"), said], [[0, null], "ready\nstopping\ndone\n"]);
});
