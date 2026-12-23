import { Keypair } from "@stellar/stellar-sdk";
import { engineAddress, type Flyby, gas, openRpc, run } from "@flyby/sdk";
import { ERC20 } from "@flyby/sdk/bindings/flyby_token.ts";
import type { ContractAddress } from "@thruputchain/client";
import { XLM } from "./market.ts";
import { decodeEvent, Tapline, tapline } from "./tapline.ts";

const KEY = "tapline-test-keys";
const START = 100n * XLM;

export const STEPS = [
  "Make a test account on Stellar",
  "Deposit 100 test XLM",
  "Wait for it to reach the game",
  "Allow the game to take your stakes",
];

/** A player with a throwaway Stellar account and a session key, both kept in this browser. */
export class Player {
  readonly address: ContractAddress;
  readonly stellar: Keypair;
  private flyby: Flyby;
  private wallet: ReturnType<Flyby["wallet"]>;
  private app: ContractAddress;
  private coin: ContractAddress;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(flyby: Flyby, app: ContractAddress) {
    const { stellar, engine } = keys();
    this.flyby = flyby;
    this.app = app;
    this.coin = engineAddress(flyby.status.tokens[0]!.engine);
    this.stellar = Keypair.fromRawEd25519Seed(stellar);
    this.wallet = flyby.wallet(engine);
    this.address = this.wallet.account.address;
  }

  balance() {
    return this.flyby.balance(this.coin, this.address);
  }

  /** What the game may still take from the balance as stakes. */
  async allowed() {
    const args = { owner: this.address, spender: this.app };
    return (await ERC20.v0_1.allowance.view({ client: this.flyby.client, address: this.coin, args })).value;
  }

  /** This player's latest taps and settlements, each oldest first. */
  async history() {
    const { TapEvent, SettleEvent } = tapline.v0_1;
    const read = async (event: typeof TapEvent | typeof SettleEvent) => {
      const filters = [event.filter({ addresses: [this.app], topics: { player: this.address } })];
      const start = { order: "descending", anchor: { kind: "atEnd" } } as const;
      const page = await this.flyby.client.getEvents({ filters, start });
      return page.events.reverse().map((e) => decodeEvent(e.event));
    };
    return Promise.all([read(TapEvent), read(SettleEvent)]);
  }

  /** Puts test money in play; `at` is told each step as it starts. A step an
   * earlier try finished is not done again. */
  async start(at: (step: number) => void) {
    at(0);
    const exists = await openRpc(this.flyby.status.network)
      .getAccount(this.stellar.publicKey())
      .then(() => true, () => false);
    await this.flyby.faucet(this.address, exists ? undefined : this.stellar.publicKey());
    at(1);
    const before = await this.balance();
    let hash: string | undefined;
    if (before < XLM) {
      const token = this.flyby.status.tokens[0]!.stellar;
      hash = await this.flyby.deposit(this.stellar, token, this.address, START);
      at(2);
      const end = Date.now() + 90_000;
      while ((await this.balance()) === before) {
        if (Date.now() > end) throw new Error("The deposit has not arrived");
        await new Promise((done) => setTimeout(done, 100));
      }
    }
    at(3);
    if ((await this.allowed()) < START) {
      await this.flyby.approve(this.wallet, this.coin, this.app, START * 1000n);
    }
    return hash;
  }

  /** Taps one after another: two in one block would clash over the balance. */
  tap(column: number, row: number, stake: bigint, least: bigint) {
    const args = { column: BigInt(column), row: BigInt(row), stake, least };
    const { tap } = Tapline.v0_1;
    const send = () => run(this.wallet, tap.invocation(this.app, gas(), args), tap);
    const sent = this.queue.then(send);
    this.queue = sent.catch(() => {});
    return sent;
  }

  async cashOut() {
    const amount = await this.balance();
    await this.flyby.withdraw(this.wallet, this.coin, this.stellar.publicKey(), amount);
    return amount;
  }
}

function keys() {
  const saved = localStorage.getItem(KEY);
  if (saved) {
    const { stellar, engine } = JSON.parse(saved);
    return { stellar: Uint8Array.from(stellar), engine: Uint8Array.from(engine) };
  }
  const fresh = {
    stellar: crypto.getRandomValues(new Uint8Array(32)),
    engine: crypto.getRandomValues(new Uint8Array(32)),
  };
  localStorage.setItem(
    KEY,
    JSON.stringify({ stellar: [...fresh.stellar], engine: [...fresh.engine] }),
  );
  return fresh;
}
