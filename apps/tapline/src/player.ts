import { Keypair } from "@stellar/stellar-sdk";
import { engineAddress, type Flyby, gas, openRpc, run } from "@flyby/sdk";
import type { ContractAddress } from "@thruputchain/client";
import { XLM } from "./market.ts";
import { Tapline } from "./tapline.ts";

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

  /** Puts test money in play; `at` is told each step as it starts. */
  async start(at: (step: number) => void) {
    at(0);
    const exists = await openRpc(this.flyby.status.network)
      .getAccount(this.stellar.publicKey())
      .then(() => true, () => false);
    await this.flyby.faucet(this.address, exists ? undefined : this.stellar.publicKey());
    at(1);
    const before = await this.balance();
    const token = this.flyby.status.tokens[0]!.stellar;
    const hash = await this.flyby.deposit(this.stellar, token, this.address, START);
    at(2);
    while ((await this.balance()) === before) await new Promise((done) => setTimeout(done, 100));
    at(3);
    await this.flyby.approve(this.wallet, this.coin, this.app, START * 1000n);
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
