// Puts the game on Stellar and on a session: once per session, and again with --replace when its contracts change.
// Usage: node deploy.ts [--gateway http://127.0.0.1:8787] [--dir data/dev] [--out public/app.json]

import { gas } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/dice/index.js";
import { launch } from "../launch.ts";
import { Dice } from "./src/dice.ts";

await launch({
  stellar: "flyby_dice",
  engine: "dice.rv32a",
  Home,
  initialize: (at, { port, home, random }) =>
    Dice.v0_1.initialize.invocation(at, gas(), { config: { port, home, random } }),
  waysOut: [Dice.v0_1.bank],
  join: (home, session) => home.set_session(session),
});
