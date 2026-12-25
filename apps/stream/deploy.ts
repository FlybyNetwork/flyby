// Puts streams on Stellar and on a session: once per session, and again with --replace when their contracts change.
// Usage: node deploy.ts [--gateway http://127.0.0.1:8787] [--dir data/dev] [--out public/app.json]

import { gas } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/stream/index.js";
import { launch } from "../launch.ts";
import { Streams } from "./src/stream.ts";

await launch({
  stellar: "flyby_stream",
  engine: "stream.rv32a",
  Home,
  initialize: (at, { port, home, tasks, xlm }) =>
    Streams.v0_1.initialize.invocation(at, gas(), { config: { port, home, tasks, token: xlm } }),
  waysOut: [Streams.v0_1.collect, Streams.v0_1.close],
  join: (home, session) => home.set_session(session),
});
