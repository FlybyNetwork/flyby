/** For `--import`: stops a part when its input ends, which it does even if whoever started it is killed. Its threads load this too. */
export const ORPHANED = `data:text/javascript,${encodeURIComponent(
  'import { isMainThread } from "node:worker_threads";' +
    'if (isMainThread) process.stdin.once("end", () => process.kill(process.pid, "SIGTERM")).resume().unref();',
)}`;
