// Puts the coin on Stellar and on a session: once per session, and again with --replace when its contracts change.
// Usage: node deploy.ts [--gateway http://127.0.0.1:8787] [--dir data/dev] [--out public/app.json]

import { gas } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/coinflip/index.js";
import { launch } from "../launch.ts";
import { Coinflip } from "./src/coinflip.ts";

const { initialize, leave, giveBack } = Coinflip.v0_1;

await launch({
  stellar: "flyby_coinflip",
  engine: "coinflip.rv32a",
  Home,
  initialize: (at, { port, home, tasks, random, xlm }) => initialize.invocation(at, gas(), { config: { port, home, tasks, random, token: xlm } }),
  // The only record of its contract, so it is open or it is home.
  joined: async (flyby, home) => !!(await flyby.record(home, new TextEncoder().encode("coin"))),
  waysOut: [leave, giveBack],
  join: (home, session) => home.open(session),
});
