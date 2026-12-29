// Puts the table on Stellar and on a session: once per session, and again with --replace when its contracts change.
// Usage: node deploy.ts [--gateway http://127.0.0.1:8787] [--dir data/dev] [--out public/app.json]

import { gas } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/roulette/index.js";
import { launch } from "../launch.ts";
import { owes } from "./owes.ts";
import { Roulette } from "./src/roulette.ts";

const { initialize, collect, takeBack, spin, void: giveBack } = Roulette.v0_1;

await launch({
  stellar: "flyby_roulette",
  engine: "roulette.rv32a",
  Home,
  owes,
  initialize: (at, { port, home, tasks, random, token }) =>
    initialize.invocation(at, gas(), { config: { port, home, tasks, random, token: token("TESTUSD") } }),
  // Nothing can be collected from a round whose ball is stuck until one of the last two is called.
  waysOut: [collect, takeBack, spin, giveBack],
  join: (home, session) => home.open(session),
  lends: { key: "table", close: (home) => home.close(), rollback: (home) => home.rollback() },
});
