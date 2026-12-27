// One counter's trip: its owner on Stellar, its player on the session.

import { addressOf, type Flyby, clientOptions, engineAddress, gas, openRpc, randomSeed, run, type StellarSigner, until } from "@flyby/sdk";
import { Counter } from "@flyby/sdk/bindings/flyby_counter.ts";
import { Client as StellarCounter } from "@flyby/sdk/bindings/stellar/counter/index.js";
import { Address, Keypair } from "@stellar/stellar-sdk";
import { send } from "../../send.ts";

const { count, increment, countEvery, roll, commit } = Counter.v0_1;
export const TIMER = { ms: 50n, times: 20n };

export class Trip {
  delegation?: bigint;
  #ready?: Promise<void>;
  #user;
  #player;
  #app;
  #home;

  constructor(
    readonly flyby: Flyby,
    readonly contracts: { home: string; app: string },
    /** Whose counter it is: a throwaway test account, unless a wallet signs. */
    readonly owner: Keypair | StellarSigner = Keypair.random(),
    /** The key of the player on the session. Keep it to find the counter there after a reload. */
    player = crypto.getRandomValues(new Uint8Array(32)),
  ) {
    const { network } = flyby.status;
    this.#user = addressOf(owner);
    this.#player = flyby.wallet(player);
    this.#app = engineAddress(contracts.app);
    this.#home = new StellarCounter({
      ...clientOptions(network, owner),
      contractId: contracts.home,
    });
  }

  /** Gets the owner's account and the session key ready, and the counter home. */
  prepare() {
    return (this.#ready ??= this.#prepare().catch((e) => {
      this.#ready = undefined;
      throw e;
    }));
  }

  async #prepare() {
    const exists = await openRpc(this.flyby.status.network).getAccount(this.#user).then(() => true, () => false);
    await this.flyby.faucet(this.#player.account.address, exists ? undefined : this.#user);
    // Left on the session by an earlier visit, whose key is gone.
    if (exists) await this.bringHome();
  }

  async handOver() {
    // An earlier try may have worked without an answer.
    if (await this.resume()) return;
    const id = await this.#delegate();
    await this.flyby.arrived(id);
    this.delegation = id;
  }

  /** Goes on with a counter that is still on the session. False if it is home, or gets there meanwhile. */
  async resume() {
    const id = (await this.#record())?.delegation;
    const isHome = async () => (await this.#record())?.delegation !== id;
    if (id === undefined || !(await this.flyby.arrived(id, isHome))) return false;
    this.delegation = id;
    return true;
  }

  add = () => this.#play(increment.invocation(this.#app, gas(), this.#which));
  count = () => this.#play(countEvery.invocation(this.#app, gas(), { ...this.#which, ...TIMER }));
  roll = () => this.#play(roll.invocation(this.#app, gas(), { ...this.#which, seed: randomSeed() }));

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
      await send(await this.#home.request_undelegation({ user: this.#user }));
      await until(1000, async () => !(await this.isAway()));
    }
    return this.there();
  }

  async #delegate() {
    await this.flyby.hasRoom();
    const tx = await this.#home.delegate({
      user: this.#user,
      player: this.#player.account.address,
    });
    return (await send(tx)).unwrap();
  }

  #record() {
    return this.flyby.record(this.contracts.home, new Address(this.#user).toScVal().toXdr());
  }

  get #which() {
    if (this.delegation === undefined) throw new Error("The counter is not on the session");
    return { delegation: this.delegation };
  }

  #play(invocation: Parameters<typeof run>[1]) {
    return run(this.#player, invocation);
  }
}
