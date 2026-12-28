// For `--import`: a part that an error ends says why in a line of its own first, for start.ts to read.

import { writeSync } from "node:fs";
import { isMainThread } from "node:worker_threads";
import { reasonOf } from "./reason.ts";

if (isMainThread) process.on("uncaughtExceptionMonitor", (e) => void writeSync(2, `${JSON.stringify({ kind: "failed", why: reasonOf(e) })}\n`));
