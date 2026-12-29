import { gas, run, type Wallet } from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import type { ContractAddress } from "@thruputchain/client";

/** A number on the session that a player can add to before anything is locked: how much of a token the player lets itself take from
 * itself. So no contract has to know them first, no money moves, and it is nowhere near the real counter. */
export class Practice {
  count = 0n;
  readonly wallet: Wallet;
  readonly token: ContractAddress;

  constructor(wallet: Wallet, token: ContractAddress) {
    [this.wallet, this.token] = [wallet, token];
  }

  add() {
    return run(this.wallet, ERC20.v0_1.adjustAllowance.invocation(this.token, gas(), { spender: this.wallet.account.address, difference: 1n }));
  }

  async read(client: Parameters<typeof ERC20.v0_1.allowance.view>[0]["client"]) {
    const { address } = this.wallet.account;
    const { value } = await ERC20.v0_1.allowance.view({ client, address: this.token, args: { owner: address, spender: address } });
    // It only goes up, so a lower one is an answer from before.
    if (value > this.count) this.count = value;
  }
}
