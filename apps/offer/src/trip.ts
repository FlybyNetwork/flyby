// The trip of the offer's prices: their seller on Stellar, the seller's key on the session.

import { addressOf, type Flyby, clientOptions, engineAddress, gas, openRpc, run, until } from "@flyby/sdk";
import { Client as StellarOffer } from "@flyby/sdk/bindings/stellar/offer/index.js";
import type { Keypair } from "@stellar/stellar-sdk";
import { send } from "../../send.ts";
import { fund, STORAGE } from "../../storage.ts";
import { Offer, type offer } from "./offer.ts";

const { prices, updtPrice, commit } = Offer.v0_1;
type Prices = offer.v0_1.record.Prices;
const KEY = new TextEncoder().encode("prices");

export class Trip {
  delegation?: bigint;
  readonly flyby;
  readonly contracts;
  #user;
  #player;
  #app;
  #home;

  constructor(flyby: Flyby, contracts: { hub: string; operator: number; home: string; app: string }, seller: Keypair, key: Uint8Array) {
    this.flyby = flyby;
    this.contracts = contracts;
    const { network } = flyby.status;
    this.#user = addressOf(seller);
    this.#player = flyby.wallet(key);
    this.#app = engineAddress(contracts.app);
    this.#home = new StellarOffer({ ...clientOptions(network, seller), contractId: contracts.home });
  }

  /** Makes the offer, unless there is one. False if it is somebody else's. */
  async prepare() {
    const exists = await openRpc(this.flyby.status.network).getAccount(this.#user).then(() => true, () => false);
    const { address } = this.#player.account;
    await (exists ? fund(this.flyby, address) : this.flyby.faucet(address, this.#user, STORAGE));
    const made = await this.there().catch(() => undefined);
    if (made) return made.seller === this.#user;
    const [sell, buy] = ["XLM", "TESTUSD"].map((symbol) => this.flyby.status.tokens.find((token) => token.symbol === symbol)!.stellar);
    await send(await this.#home.create({ seller: this.#user, sell_token: sell!, buy_token: buy!, sell_price: 1000, buy_price: 250 }));
    return true;
  }

  async lend() {
    if (await this.resume()) return;
    await this.flyby.hasRoom();
    const { hub, operator, app } = this.contracts;
    const id = await send(await this.#home.lend({ to: hub, operator, engine_app: engineAddress(app), player: this.#player.account.address }));
    await this.flyby.arrived(id);
    this.delegation = id;
  }

  /** Goes on with prices that are still on the session. */
  async resume() {
    const held = await this.#record();
    if (!held) return false;
    if (!(await this.flyby.arrived(held.delegation, async () => !(await this.#record())))) return false;
    this.delegation = held.delegation;
    return true;
  }

  change = (to: Prices) => run(this.#player, updtPrice.invocation(this.#app, gas(), { ...this.#which, prices: to }), updtPrice);

  /** The prices on the session, right now. */
  async here() {
    return (await prices.view({ client: this.flyby.client, address: this.#app, args: this.#which })).value;
  }

  /** The offer that trades on Stellar go by. */
  async there() {
    return (await this.#home.get_offer()).result;
  }

  async commit() {
    const before = (await this.#record())?.commits;
    await run(this.#player, commit.invocation(this.#app, gas(), this.#which), commit);
    await until(1000, async () => (await this.#record())?.commits !== before);
  }

  async bringHome() {
    await send(await this.#home.request_undelegation());
    await until(1000, async () => !(await this.#record()));
    this.delegation = undefined;
  }

  #record() {
    return this.flyby.record(this.contracts.home, KEY);
  }

  get #which() {
    if (this.delegation === undefined) throw new Error("The prices are not on the session");
    return { delegation: this.delegation };
  }
}
