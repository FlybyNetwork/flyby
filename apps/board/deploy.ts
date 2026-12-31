// Puts the board on Stellar and lends it to a session. Usage: see ../launch.ts

import { gas } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/board/index.js";
import { launch } from "../launch.ts";
import { Board } from "./src/board.ts";

await launch({
  stellar: "flyby_board",
  engine: "board.rv32a",
  Home,
  initialize: (at, { port, home, tasks }) => Board.v0_1.initialize.invocation(at, gas(), { config: { port, home, tasks } }),
  join: (home, session) => home.open(session),
  lends: { key: "board", close: (home) => home.close(), rollback: (home) => home.rollback() },
});
