// Puts the counter on Stellar and on a session. Usage: see ../launch.ts

import { gas } from "@flyby/sdk";
import { Counter } from "@flyby/sdk/bindings/flyby_counter.ts";
import { Client as Home } from "@flyby/sdk/bindings/stellar/counter/index.js";
import { launch } from "../launch.ts";

await launch({
  stellar: "flyby_counter",
  engine: "flyby_counter.rv32a",
  Home,
  initialize: (at, { port, home, tasks, random }) =>
    Counter.v0_1.initialize.invocation(at, gas(), { config: { port, home, tasks, random } }),
  join: (home, session) => home.set_session(session),
});
