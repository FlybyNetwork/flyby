// Puts streams on Stellar and on a session: once per session, and again with --replace when their contracts change.
// Usage: node deploy.ts [--gateway http://127.0.0.1:8787] [--dir data/dev] [--out public/app.json]

import { gas } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/stream/index.js";
import { launch } from "../launch.ts";
import { owes } from "./owes.ts";
import { Streams } from "./src/stream.ts";

await launch({
  stellar: "flyby_stream",
  engine: "stream.rv32a",
  Home,
  owes,
  initialize: (at, { port, home, tasks, xlm }) =>
    Streams.v0_1.initialize.invocation(at, gas(), { config: { port, home, tasks, token: xlm } }),
  // A pause too, or a full session would have the payer go on paying.
  waysOut: [Streams.v0_1.collect, Streams.v0_1.close, Streams.v0_1.pause],
  join: (home, session) => home.set_session(session),
});
