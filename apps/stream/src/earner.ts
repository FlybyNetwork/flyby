import { type Flyby, gas, run, TOKEN } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";
import { Keypair } from "@stellar/stellar-sdk";
import { keys } from "../../account.ts";
import { Streams } from "./stream.ts";

const { collect } = Streams.v0_1;

/** Someone who is paid. This one lives in the same browser, so that you can see both ends. */
export class Earner {
  /** Where the pay goes on Stellar. */
  readonly account: string;
  #flyby: Flyby;
  #app: ContractAddress;
  #wallet: ReturnType<Flyby["wallet"]>;

  constructor(flyby: Flyby, app: ContractAddress) {
    const { stellar, engine } = keys("stream-earner-keys");
    this.account = Keypair.fromRawEd25519Seed(stellar).publicKey();
    this.#flyby = flyby;
    this.#app = app;
    this.#wallet = flyby.wallet(engine);
  }

  /** Gets it what its calls cost on the session, and an account on Stellar to be paid into. */
  async ready() {
    const { address } = this.#wallet.account;
    const { rawBalance } = await this.#flyby.client.getBalance({ address });
    if (rawBalance < TOKEN) await this.#flyby.faucet(address, this.account);
  }

  /** Sends what stream `id` owes to Stellar. The contract lets anyone ask, as it pays only who earned it. */
  async collect(id: bigint) {
    await run(this.#wallet, collect.invocation(this.#app, gas(), { id }), collect);
  }
}
