// The trip of the offer's prices: their seller on Stellar, the seller's key on the session.

import { addressOf, type Flyby, clientOptions, engineAddress, gas, openRpc, readOptions, run, type StellarNetwork, TOKEN, until } from "@flyby/sdk";
import { Client as StellarOffer } from "@flyby/sdk/bindings/stellar/offer/index.js";
import { Address, Asset, contract, type Keypair, nativeToScVal, Operation, scValToNative, TransactionBuilder, type xdr } from "@stellar/stellar-sdk";
import { bringHome, instanceOf, recordOf, standing, stillThere } from "../../lent.ts";
import { Told } from "../../money.ts";
import { send } from "../../send.ts";
import { fund, STORAGE } from "../../storage.ts";
import { Offer, type offer } from "./offer.ts";

const { prices, updtPrice, commit } = Offer.v0_1;
type Prices = offer.v0_1.record.Prices;
const KEY = new TextEncoder().encode("prices");
/** The price of a new offer, and of one that has lost its price: $0.250. */
export const FIRST = { sell_price: 1000, buy_price: 250 };
/** Whatever is committed, nobody buys 1 XLM for less than $0.200. */
const FLOOR = { sell_price: 1000, buy_price: 200 };
/** What a new offer has to sell, in XLM. */
const STOCK = 1000n * TOKEN;

interface Contracts {
  network: StellarNetwork;
  hub: string;
  operator: number;
  home: string;
  app: string;
}

/** The hub that has the prices, whichever session they were lent to. Nothing while they are home. */
export async function hubOf(network: StellarNetwork, home: string): Promise<string | undefined> {
  const kept = (await instanceOf(network, home))?.storage?.find(({ key }) => String(scValToNative(key)) === "Lent");
  return kept && scValToNative(kept.val).hub;
}

/** The offer on Stellar, and the ways to get its prices back, which need nothing of a session. */
export class Loan {
  readonly contracts;
  protected readonly user;
  protected readonly home;

  constructor(contracts: Contracts, seller: Keypair) {
    this.contracts = contracts;
    this.user = addressOf(seller);
    this.home = new StellarOffer({ ...clientOptions(contracts.network, seller), contractId: contracts.home });
  }

  /** The offer that trades on Stellar go by. */
  async there() {
    // Not with the seller's key, whose account a new visitor doesn't have yet.
    const { network, home } = this.contracts;
    return (await new StellarOffer({ ...readOptions(network), contractId: home }).get_offer()).result;
  }

  /** Whether this seller made it. */
  isMine = (offer: { seller: string }) => offer.seller === this.user;

  /** What the hub keeps of the prices while they are lent, by whichever session. */
  protected async record() {
    const { network, home } = this.contracts;
    const hub = await hubOf(network, home);
    return hub ? recordOf({ network, hub }, home, KEY) : undefined;
  }

  /** How it stands with their loan, and whether `takeBack` would work. */
  async loan() {
    return standing(this.contracts.network, await this.record());
  }

  async bringHome() {
    await send(await this.home.request_undelegation());
  }

  /** Takes home the last prices that reached Stellar, from a session that didn't give them back in time. */
  async takeBack() {
    await send(await this.home.rollback());
  }
}

export class Trip extends Loan {
  delegation?: bigint;
  readonly flyby;
  isReady = false;
  #ready?: Promise<void>;
  #seller;
  #player;
  #app;

  constructor(flyby: Flyby, contracts: Contracts, seller: Keypair, key: Uint8Array) {
    super(contracts, seller);
    this.flyby = flyby;
    this.#seller = seller;
    this.#player = flyby.wallet(key);
    this.#app = engineAddress(contracts.app);
  }

  /** Gets the account and the session key ready, and an offer that has something to sell. Once, or again if it failed. */
  prepare() {
    return (this.#ready ??= this.#prepare().then(() => { this.isReady = true; }, (e) => {
      this.#ready = undefined;
      throw e;
    }));
  }

  async #prepare() {
    const exists = await openRpc(this.flyby.status.network).getAccount(this.user).then(() => true, () => false);
    const { address } = this.#player.account;
    await (exists ? fund(this.flyby, address) : this.flyby.faucet(address, this.user, STORAGE));
    const made = await this.#made();
    if (made && !this.isMine(made)) return;
    const [xlm, dollar] = [this.#token("XLM").stellar, this.#token("TESTUSD").stellar];
    // Or nobody could pay the seller.
    await this.#dollars();
    const [from, to] = [this.user, this.contracts.home].map((address) => new Address(address).toScVal());
    const held = (await this.#call<bigint>(xlm, "balance", to!)).result;
    if (held < STOCK / 10n) await send(await this.#call(xlm, "transfer", from!, to!, nativeToScVal(STOCK - held, { type: "i128" })));
    if (!made) await send(await this.home.create({ seller: this.user, sell_token: xlm, buy_token: dollar, ...FIRST }));
  }

  /** The offer, if there is one. No answer is not taken for none. */
  async #made() {
    const tx = await this.home.get_offer();
    if (tx.simulation && "error" in tx.simulation) return;
    return tx.result;
  }

  /** Buys XLM for `pays` at the price on Stellar, and gives how much came. Anybody can, not only the seller. */
  async buy(pays: bigint) {
    await this.prepare();
    if ((await this.#dollars()) < pays) {
      const token = engineAddress(this.#token("TESTUSD").engine);
      const { receipt } = await this.flyby.withdraw(this.#player, token, this.user, 10n * pays);
      await this.flyby.paidOut(token, receipt);
    }
    const { sell_price, buy_price } = await this.there();
    if (!buy_price) throw new Told("The offer has no valid price, so nobody can buy.");
    const comes = (pays * BigInt(sell_price)) / BigInt(buy_price);
    await send(await this.home.trade({ buyer: this.user, buy_token_amount: pays, min_sell_token_amount: comes }));
    return comes;
  }

  /** The TESTUSD of this account on Stellar, which it needs a trustline for. */
  async #dollars() {
    const token = this.#token("TESTUSD").stellar;
    const held = await this.#call<bigint>(token, "balance", new Address(this.user).toScVal()).then((tx) => tx.result).catch(() => undefined);
    if (held !== undefined) return held;
    const { network } = this.contracts;
    const [code, issuer] = (await this.#call<string>(token, "name")).result.split(":");
    const rpc = openRpc(network);
    const tx = new TransactionBuilder(await rpc.getAccount(this.user), { fee: "100000", networkPassphrase: network.passphrase })
      .addOperation(Operation.changeTrust({ asset: new Asset(code!, issuer) })).setTimeout(60).build();
    tx.sign(this.#seller);
    const { status } = await rpc.pollTransaction((await rpc.sendTransaction(tx)).hash, { attempts: 60 });
    if (status !== "SUCCESS") throw new Error(`The trustline for TESTUSD: ${status}`);
    return 0n;
  }

  #token = (symbol: string) => this.flyby.status.tokens.find((token) => token.symbol === symbol)!;

  #call<T>(contractId: string, method: string, ...args: xdr.ScVal[]) {
    return contract.AssembledTransaction.build<T>({ ...clientOptions(this.contracts.network, this.#seller), contractId, method, args, parseResultXdr: scValToNative });
  }

  async lend() {
    if (await this.resume()) return;
    await this.flyby.hasRoom();
    const { hub, operator, app } = this.contracts;
    const id = await send(await this.home.lend({ to: hub, operator, engine_app: engineAddress(app), player: this.#player.account.address, floor: FLOOR }));
    let isOnStellar = false;
    // Not before a server of Stellar's has shown the loan, as one that is behind doesn't know of it yet.
    const isHome = async () => {
      const isLent = (await this.record())?.delegation === id;
      isOnStellar ||= isLent;
      return isOnStellar && !isLent;
    };
    if (!(await this.flyby.arrived(id, isHome))) throw new Told("The session sent the prices straight home. Try again in a few minutes.");
    this.delegation = id;
  }

  /** For an offer that came home without a valid price. */
  async setPrice() {
    await send(await this.home.updt_price(FIRST));
  }

  /** Goes on with prices that are still on the session. */
  async resume() {
    this.delegation = await stillThere(this.flyby, this.contracts.app, () => this.record());
    return this.delegation !== undefined;
  }

  change = (to: Prices) => run(this.#player, updtPrice.invocation(this.#app, gas(), { ...this.#which, prices: to }), updtPrice);

  /** The prices on the session, right now. */
  async here() {
    return (await prices.view({ client: this.flyby.client, address: this.#app, args: this.#which })).value;
  }

  async commit() {
    const before = (await this.record())?.commits;
    await run(this.#player, commit.invocation(this.#app, gas(), this.#which), commit);
    await until(1000, async () => (await this.record())?.commits !== before);
  }

  async isAway() {
    return Boolean(await this.record());
  }

  override async bringHome() {
    await bringHome(() => this.isAway(), this.delegation !== undefined, () => super.bringHome(), { loan: () => this.loan(), takeBack: () => this.takeBack() });
    this.delegation = undefined;
  }

  get #which() {
    if (this.delegation === undefined) throw new Error("The prices are not on the session");
    return { delegation: this.delegation };
  }
}
