// One counter's trip: its owner on Stellar, its player on the session.

import { addressOf, type Flyby, clientOptions, engineAddress, gas, openHub, openRpc, run, type StellarSigner } from "@flyby/sdk";
import { Counter } from "@flyby/sdk/bindings/flyby_counter.ts";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { Client as StellarCounter } from "@flyby/sdk/bindings/stellar/counter/index.js";
import { Address, Keypair } from "@stellar/stellar-sdk";

const { count, increment, countEvery, roll, commit } = Counter.v0_1;
export const TIMER = { ms: 50n, times: 20n };

export class Trip {
  delegation?: bigint;
  #ready = false;
  #user;
  #player;
  #app;
  #home;
  #hub;

  constructor(
    readonly flyby: Flyby,
    readonly contracts: { home: string; app: string },
    /** Whose counter it is: a throwaway test account, unless a wallet signs. */
    readonly owner: Keypair | StellarSigner = Keypair.random(),
  ) {
    const { network, hub } = flyby.status;
    this.#user = addressOf(owner);
    this.#player = flyby.wallet(crypto.getRandomValues(new Uint8Array(32)));
    this.#app = engineAddress(contracts.app);
    this.#home = new StellarCounter({
      ...clientOptions(network, owner),
      contractId: contracts.home,
    });
    this.#hub = openHub(network, hub, owner);
  }

  /** Gets the owner's account and the session key ready, and the counter home. */
  async prepare() {
    if (this.#ready) return;
    const exists = await openRpc(this.flyby.status.network).getAccount(this.#user).then(() => true, () => false);
    await this.flyby.faucet(this.#player.account.address, exists ? undefined : this.#user);
    // Left on the session by an earlier visit, whose key is gone.
    if (exists) await this.bringHome();
    this.#ready = true;
  }

  async handOver() {
    // An earlier try may have worked without an answer, or been sent home.
    this.delegation = (await this.#record())?.delegation ?? (await this.#delegate());
    const ask = {
      client: this.flyby.client,
      address: engineAddress(this.flyby.status.port),
      args: { delegation: this.delegation },
    };
    await until(100, async () => Boolean((await FlybyPort.v0_1.delegation.view(ask)).value));
  }

  add = () => this.#play(increment.invocation(this.#app, gas(), this.#which));
  count = () => this.#play(countEvery.invocation(this.#app, gas(), { ...this.#which, ...TIMER }));
  roll = () => this.#play(roll.invocation(this.#app, gas(), this.#which));

  /** What the counter says on the session, right now. */
  async here(client = this.flyby.client) {
    const ask = { client, address: this.#app, args: this.#which };
    return (await count.view(ask)).value;
  }

  /** What Stellar says: the last committed count while the counter is away. */
  async there() {
    return (await this.#home.count({ user: this.#user })).result.unwrap();
  }

  /** Commits and returns the count Stellar then holds. */
  async commit() {
    const commits = async () => (await this.#record())?.commits;
    const before = await commits();
    await this.#play(commit.invocation(this.#app, gas(), this.#which));
    await until(1000, async () => (await commits()) !== before);
    return this.there();
  }

  async isAway() {
    return Boolean(await this.#record());
  }

  async bringHome() {
    if (await this.isAway()) {
      await (await this.#home.request_undelegation({ user: this.#user })).signAndSend();
      await until(1000, async () => !(await this.isAway()));
    }
    return this.there();
  }

  async #delegate() {
    const tx = await this.#home.delegate({
      user: this.#user,
      player: this.#player.account.address,
    });
    return (await tx.signAndSend()).result.unwrap();
  }

  async #record() {
    const key = new Address(this.#user).toScVal().toXdr();
    return (await this.#hub.record({ app: this.contracts.home, key })).result;
  }

  get #which() {
    if (this.delegation === undefined) throw new Error("The counter is not on the session");
    return { delegation: this.delegation };
  }

  #play(invocation: Parameters<typeof run>[1]) {
    return run(this.#player, invocation);
  }
}

async function until(every: number, met: () => Promise<boolean>) {
  for (const end = Date.now() + 90_000; !(await met()); ) {
    if (Date.now() > end) throw new Error("This is taking longer than it should");
    await new Promise((done) => setTimeout(done, every));
  }
}
