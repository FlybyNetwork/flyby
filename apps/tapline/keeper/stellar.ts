// What the keeper does on Stellar itself: a contract that keeps a market's totals, the record it hands over, and what became of the totals.

import { readFileSync } from "node:fs";
import { clientOptions, type Flyby, uploadCode } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/tapline/index.js";
import type { Keypair } from "@stellar/stellar-sdk";
import type { ContractAddress } from "@thruputchain/client";
import { guardOf } from "../../guarded.ts";
import { dollarOf, type Pair } from "../src/market.ts";
import { answerOf } from "../src/totals.ts";
import type { Verdict } from "../src/verdict.ts";

const CODE = new URL("../../../contracts/stellar/flyby_tapline.wasm", import.meta.url);

export const onStellar = {
  async make(flyby: Flyby, owner: Keypair, pair: Pair) {
    const { network, hub } = flyby.status;
    const wasmHash = await uploadCode(network, owner, readFileSync(CODE));
    const asset = pair.feed.split("/")[0]!;
    const made = await Home.deploy({ hub, owner: owner.publicKey(), dollar: dollarOf(flyby).stellar, asset, guard: await guardOf(network, owner) }, { ...clientOptions(network, owner), wasmHash });
    return (await made.signAndSend()).result.options.contractId;
  },
  /** Gives the number that its record goes by on the session. */
  async open({ status: { network, operator } }: Flyby, owner: Keypair, contractId: string, app: ContractAddress) {
    const home = new Home({ ...clientOptions(network, owner), contractId });
    return (await (await home.open({ operator, engine_app: Buffer.from(app) })).signAndSend()).result;
  },
  verdict: (flyby: Flyby, home: string, last: Verdict | undefined, app: ContractAddress) => answerOf(flyby, home, app, last),
  /** This call keeps the contract for 30 more days once it is sent, and not only tried. */
  async renew({ status: { network } }: Flyby, owner: Keypair, contractId: string) {
    const home = new Home({ ...clientOptions(network, owner), contractId });
    await (await home.totals()).signAndSend({ force: true });
  },
};
