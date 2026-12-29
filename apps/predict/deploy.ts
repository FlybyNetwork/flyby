// Puts the market on Stellar and on a session: once per session, and again with --replace when its contracts change.
// Usage: node deploy.ts [--gateway http://127.0.0.1:8787] [--dir data/dev] [--out public/app.json]

import { gas } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/predict/index.js";
import { guardOf } from "../guarded.ts";
import { launch } from "../launch.ts";
import { owes } from "./owes.ts";
import { Predict } from "./src/predict.ts";

await launch({
  stellar: "flyby_predict",
  engine: "predict.rv32a",
  Home,
  owes,
  made: async (network, owner) => ({ guard: await guardOf(network, owner) }),
  initialize: (at, { port, home, tasks, xlm, feed }) =>
    Predict.v0_1.initialize.invocation(at, gas(), { config: { port, home, tasks, token: xlm, feed } }),
  waysOut: [Predict.v0_1.settle],
  join: (home, session) => home.open(session),
  lends: { key: "market", close: (home) => home.close(), rollback: (home) => home.rollback() },
});
