// Puts the offer on Stellar and on a session. Usage: see ../launch.ts

import { gas } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/offer/index.js";
import { launch } from "../launch.ts";
import { Offer } from "./src/offer.ts";

await launch({
  stellar: "flyby_offer",
  engine: "offer.rv32a",
  Home,
  deploy: (_, options) => Home.deploy(options),
  initialize: (at, { port, home }) => Offer.v0_1.initialize.invocation(at, gas(), { config: { port, home } }),
  // The only record of its contract.
  joined: async (flyby, home) => !!(await flyby.record(home, new TextEncoder().encode("prices"))),
});
