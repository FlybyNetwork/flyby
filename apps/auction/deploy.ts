// Puts the auction house on Stellar and on a session: once per session, and again with --replace when its contracts change.
// Usage: node deploy.ts [--gateway http://127.0.0.1:8787] [--dir data/dev] [--out public/app.json]

import { gas } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/auction/index.js";
import { launch } from "../launch.ts";
import { Auction } from "./src/auction.ts";

if (process.argv.includes("--replace")) {
  console.log("Let the running lots end before you replace the auction's contracts: nobody opens bids on the old ones.");
  console.log("If the old one has a refund call, bids that were never opened get their money back only that way: site/docs/operator/index.html#old-auction has the steps.");
}
await launch({
  stellar: "flyby_auction",
  engine: "auction.rv32a",
  Home,
  initialize: (at, { port, home, tasks, xlm }) =>
    Auction.v0_1.initialize.invocation(at, gas(), { config: { port, home, tasks, token: xlm } }),
  waysOut: [Auction.v0_1.open, Auction.v0_1.openAll, Auction.v0_1.settle],
  join: (home, session) => home.set_session(session),
});
