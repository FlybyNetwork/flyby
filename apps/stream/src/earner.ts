import { type Flyby, gas, lateBy, needsMemo, openRpc, run, sendOnce, TOKEN } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";
import { Asset, Keypair, Operation, StrKey, TransactionBuilder } from "@stellar/stellar-sdk";
import { keys } from "../../account.ts";
import { Streams } from "./stream.ts";

const { collect } = Streams.v0_1;
/** What stays behind: Stellar wants 1 XLM in an account, and fees come on top. */
const KEPT = 2n * TOKEN;

/** Someone who is paid. This one lives in the same browser, so that you can see both ends. */
export class Earner {
  /** Where the pay goes on Stellar. */
  readonly account: string;
  /** The only key to that pay, so the page has to offer a way out: `sendOn`. */
  #stellar: Keypair;
  #flyby: Flyby;
  #app: ContractAddress;
  #wallet: ReturnType<Flyby["wallet"]>;

  constructor(flyby: Flyby, app: ContractAddress) {
    const { stellar, engine } = keys("stream-earner-keys");
    this.#stellar = Keypair.fromRawEd25519Seed(stellar);
    this.account = this.#stellar.publicKey();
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

  /** Sends what the account on Stellar has to `to`, but for 2 XLM, and gives the amount. */
  async sendOn(to: string) {
    const { network } = this.#flyby.status;
    if (!StrKey.isValidEd25519PublicKey(to)) throw new Error("Enter a Stellar account. It starts with G");
    if (await needsMemo(network, to)) throw new Error("That address needs a memo, as an exchange's does, which this cannot carry");
    const server = openRpc(network);
    const { balance } = await server.getAccountEntry(this.account).catch((cause) => {
      throw new Error("The account does not exist yet, or Stellar did not answer", { cause });
    });
    const amount = balance - KEPT;
    if (amount <= 0n) throw new Error("There is nothing to send yet");
    const payment = Operation.payment({
      destination: to,
      asset: Asset.native(),
      amount: `${amount / TOKEN}.${String(amount % TOKEN).padStart(7, "0")}`,
    });
    let xdr: string | undefined;
    await sendOnce(network, async () => {
      const source = await server.getAccount(this.account);
      const tx = new TransactionBuilder(source, { fee: "10000", networkPassphrase: network.passphrase })
        .addOperation(payment)
        .setTimeout(60 + (await lateBy(server)))
        .build();
      tx.sign(this.#stellar);
      return tx;
    }, { get: () => xdr, set: (now) => { xdr = now; } });
    return amount;
  }
}
