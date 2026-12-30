// Puts budgets on Stellar and on a session: once per session, and again with --replace when their contracts change.
// Usage: node deploy.ts [--gateway http://127.0.0.1:8787] [--dir data/dev] [--out public/app.json]

import { gas } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/budget/index.js";
import { launch } from "../launch.ts";
import { owes } from "./owes.ts";
import { Budgets } from "./src/budget.ts";

await launch({
  stellar: "flyby_budget",
  engine: "budget.rv32a",
  Home,
  owes,
  isPair: true,
  initialize: (at, { port, home, tasks, xlm }) =>
    Budgets.v0_1.initialize.invocation(at, gas(), { config: { port, home, tasks, token: xlm } }),
  waysOut: [Budgets.v0_1.close],
  also: ["flyby_allowance"],
  join: (home, session) => home.set_session(session),
});
