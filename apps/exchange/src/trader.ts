import { engineAddress, type Flyby, gas, run, TOKEN } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";
import { DefaultWallet } from "@thruputchain/client/contracts";
import { Account, type How } from "../../account.ts";
import { Exchange } from "./exchange.ts";

export const START = 1000;

export const steps = (how: How) => [
  {
    test: "Make a test account on Stellar",
    wallet: "Find your account on Stellar's test network",
    passkey: "Make your passkey, and an account on Stellar that only it can spend from",
  }[how],
  `Deposit ${START} test XLM` + { test: "", wallet: ", which you approve in your wallet", passkey: ", which you approve with your passkey" }[how],
  "Wait for it to reach the exchange",
  `Let the exchange take what you trade, up to ${(START * 1000).toLocaleString("en")} of each`,
];

export interface NewOrder {
  buy: boolean;
  price: number;
  lots: number;
  /** Whether what does not trade at once stays on offer. */
  rest: boolean;
}

export class Trader extends Account {
  private dollar: ContractAddress;

  constructor(flyby: Flyby, app: ContractAddress) {
    const token = (symbol: string) => {
      const found = flyby.status.tokens.find((t) => t.symbol === symbol);
      if (!found) throw new Error(`This session has no ${symbol}`);
      return engineAddress(found.engine);
    };
    const dollar = token("TESTUSD");
    super(flyby, app, { name: "exchange", start: BigInt(START) * TOKEN, spends: [token("XLM"), dollar] });
    this.dollar = dollar;
  }

  dollars() {
    return this.flyby.balance(this.dollar, this.address, this.since);
  }

  /** What the exchange may still take of whichever token it may take less of. */
  async mayTrade() {
    const [xlm, dollars] = await Promise.all([this.allowed(), this.allowed(this.dollar)]);
    return xlm < dollars ? xlm : dollars;
  }

  async orders() {
    const call = { client: this.flyby.client, address: this.app, args: { owner: this.address } };
    for (const end = Date.now() + 2000; ; await new Promise((done) => setTimeout(done, 10))) {
      const { value, stateBlockHeight } = await Exchange.v0_1.orders.view(call);
      if (stateBlockHeight >= this.since) return value;
      if (Date.now() > end) throw new Error("The session does not show the last order yet");
    }
  }

  protected override async inPlay() {
    const { bids, asks } = await this.orders();
    return bids.length + asks.length > 0;
  }

  place({ buy, price, lots, rest }: NewOrder) {
    const { place } = Exchange.v0_1;
    const orders = [{ buy, price: BigInt(price), lots: BigInt(lots), rest }];
    return this.inTurn(async () => {
      const { receipt } = await run(this.wallet, place.invocation(this.app, gas(), { orders, replace: false }), place);
      this.changed(receipt.blockHeight);
      // The account made the call, so the answer is inside its own.
      const [answer] = DefaultWallet.v0_1.execute.decodeReceipt(receipt).value;
      return place.decodeReturn(answer!)[0]!;
    });
  }

  cancel(order: bigint) {
    const { cancel } = Exchange.v0_1;
    return this.inTurn(async () => {
      const { receipt } = await run(this.wallet, cancel.invocation(this.app, gas(), { order }), cancel);
      this.changed(receipt.blockHeight);
    });
  }
}
