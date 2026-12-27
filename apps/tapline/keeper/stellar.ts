// What the keeper does on Stellar itself: a contract that keeps a market's totals, and the record it hands over.

import { readFileSync } from "node:fs";
import { clientOptions, type Flyby, uploadCode } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/tapline/index.js";
import type { Keypair } from "@stellar/stellar-sdk";
import type { ContractAddress } from "@thruputchain/client";

const CODE = new URL("../../../contracts/stellar/flyby_tapline.wasm", import.meta.url);

export const onStellar = {
  async make({ status: { network, hub } }: Flyby, owner: Keypair) {
    const wasmHash = await uploadCode(network, owner, readFileSync(CODE));
    const made = await Home.deploy({ hub, owner: owner.publicKey() }, { ...clientOptions(network, owner), wasmHash });
    return (await made.signAndSend()).result.options.contractId;
  },
  /** Gives the number that its record goes by on the session. */
  async open({ status: { network, operator } }: Flyby, owner: Keypair, contractId: string, app: ContractAddress) {
    const home = new Home({ ...clientOptions(network, owner), contractId });
    return (await (await home.open({ operator, engine_app: Buffer.from(app) })).signAndSend()).result;
  },
};
