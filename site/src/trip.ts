// One visitor's counter: its owner on Stellar, its player on the session.

import { type Flyby, clientOptions, engineAddress, gas, openHub, run } from "@flyby/sdk";
import { Counter } from "@flyby/sdk/bindings/flyby_counter.ts";
import { FlybyPort } from "@flyby/sdk/bindings/flyby_port.ts";
import { Client as StellarCounter } from "@flyby/sdk/bindings/stellar/counter/index.js";
import { Address, Keypair } from "@stellar/stellar-sdk";

const { count, increment, countEvery, roll, commit } = Counter.v0_1;
export const TIMER = { ms: 50n, times: 20n };

export class Trip {
  delegation?: bigint;
  #funded = false;
  #user = Keypair.random();
  #player;
  #app;
  #home;
  #hub;

  constructor(
    readonly flyby: Flyby,
    readonly contracts: { home: string; app: string },
  ) {
    const { network, hub } = flyby.status;
    this.#player = flyby.wallet(crypto.getRandomValues(new Uint8Array(32)));
    this.#app = engineAddress(contracts.app);
    this.#home = new StellarCounter({
      ...clientOptions(network, this.#user),
      contractId: contracts.home,
    });
    this.#hub = openHub(network, hub, this.#user);
  }

  /** A test account on Stellar and a session key. */
  async prepare() {
    if (this.#funded) return;
    await this.flyby.faucet(this.#player.account.address, this.#user.publicKey());
    this.#funded = true;
  }

  async handOver() {
    if (this.delegation === undefined) {
      // An earlier try may have worked without an answer.
      this.delegation = (await this.#record())?.delegation ?? (await this.#delegate());
    }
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
  async here() {
    const ask = { client: this.flyby.client, address: this.#app, args: this.#which };
    return (await count.view(ask)).value;
  }

  /** What Stellar says: the last committed count while the counter is away. */
  async there() {
    return (await this.#home.count({ user: this.#user.publicKey() })).result.unwrap();
  }

  /** Commits and returns the count Stellar then holds. */
  async commit() {
    const commits = async () => (await this.#record())?.commits;
    const before = await commits();
    await this.#play(commit.invocation(this.#app, gas(), this.#which));
    await until(1000, async () => (await commits()) !== before);
    return this.there();
  }

  async bringHome() {
    const isAway = async () => Boolean(await this.#record());
    if (await isAway()) {
      await (await this.#home.request_undelegation({ user: this.#user.publicKey() })).signAndSend();
      await until(1000, async () => !(await isAway()));
    }
    return this.there();
  }

  async #delegate() {
    const tx = await this.#home.delegate({
      user: this.#user.publicKey(),
      player: this.#player.account.address,
    });
    return (await tx.signAndSend()).result.unwrap();
  }

  async #record() {
    const key = new Address(this.#user.publicKey()).toScVal().toXdr();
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
