// Puts the market on Stellar and on a session: once per session, and again with --replace when its contracts change.
// Usage: node deploy.ts [--gateway http://127.0.0.1:8787] [--dir data/dev] [--out public/app.json]

import { gas } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/predict/index.js";
import { guardOf } from "../guarded.ts";
import { launch } from "../launch.ts";
import { Predict } from "./src/predict.ts";

await launch({
  stellar: "flyby_predict",
  engine: "predict.rv32a",
  Home,
  made: async (network, owner) => ({ guard: await guardOf(network, owner) }),
  initialize: (at, { port, home, tasks, xlm, feed }) =>
    Predict.v0_1.initialize.invocation(at, gas(), { config: { port, home, tasks, token: xlm, feed } }),
  // The only record of its contract, so it is open or it is home.
  joined: async (flyby, home) => !!(await flyby.record(home, new TextEncoder().encode("market"))),
  waysOut: [Predict.v0_1.settle],
  join: (home, session) => home.open(session),
});
