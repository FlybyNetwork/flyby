// One player's game: their score lives on Stellar, and is lent to the session while they play.

import { clientOptions, engineAddress, type Flyby, friendbot, gas, lateBy, openHub, openRpc, readOptions, run, TOKEN, until } from "@flyby/sdk";
import { Client as Home } from "@flyby/sdk/bindings/stellar/dice/index.js";
import { type Keypair, scValToNative } from "@stellar/stellar-sdk";
import { sendAs } from "../../agree.ts";
import type { Guesses } from "../../buttons.ts";
import { Told } from "../../money.ts";
import { past } from "../../past.ts";
import { Secrets } from "../../secrets.ts";
import { send } from "../../send.ts";
import type { SignedIn } from "../../signin.ts";
import { fund, STORAGE } from "../../storage.ts";
import { Dice, dice } from "./dice.ts";
import { Loan, xdrOf } from "./loan.ts";

const { play, roll, unroll, bank } = Dice.v0_1;
const { RollEvent } = dice.v0_1;

/** After this long Stellar takes an offer no more, and a press waits no longer for it. Twice as long where the clock is slow. */
const OFFER_S = 30;
/** Ledgers to look for a commit in: about two minutes. */
const BACK = 24;
/** A player's word that their best round goes under this account, as `keep` in stellar/src/lib.rs reads it. */
export const wordOf = (player: Keypair, home: string, account: string) => player.sign(new Uint8Array([...xdrOf(home), ...xdrOf(account)]));
const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/** A roll of this page: its game, and the hash of its secret. */
export interface Rolled {
  delegation: bigint;
  hash: string;
  /** The newest block that the page knew of before it, so it is in a later one. */
  since: bigint;
}

export class Game extends Loan {
  #delegation?: bigint;
  readonly contracts;
  #flyby;
  #player;
  #app;
  /** The block of the newest read of a game. */
  #seen = 0n;
  #secrets;
  /** Whether this player can pay for calls. */
  isFunded = false;

  constructor(
    flyby: Flyby,
    contracts: { home: string; app: string },
    /** Of a throwaway test account, and of the player on the session. */
    keys: { stellar: Uint8Array; engine: Uint8Array },
  ) {
    super(flyby.status, contracts.home, keys.stellar);
    this.#flyby = flyby;
    this.contracts = contracts;
    this.#player = flyby.wallet(keys.engine);
    this.#app = engineAddress(contracts.app);
    this.#secrets = new Secrets(flyby, this.#app, "dice");
  }

  /** The game that is open. A roll goes with the game it was in. */
  get delegation() { return this.#delegation; }
  set delegation(id) {
    this.#delegation = id;
  }

  /** Lends the score to the session, and tells which `step` it is at. */
  async start(step: (what: string) => void) {
    // An earlier try may have worked without an answer.
    if (await this.resume()) return;
    step("Locking your record on Stellar");
    const id = await this.#delegate();
    step("Your record is locked. Waiting for the session");
    await this.#flyby.arrived(id);
    this.delegation = id;
  }

  /** Goes on with a game that is still open. False once the score is home. */
  async resume() {
    void this.#secrets.readKey();
    const held = await this.record();
    if (!held) return false;
    const isHome = async () => (await this.record())?.delegation !== held.delegation;
    if (held.rollback_from) {
      // It was asked to come home, so the session lets go of it any moment.
      await until(500, isHome);
      return false;
    }
    if (!(await this.#flyby.arrived(held.delegation, isHome))) return false;
    this.delegation = held.delegation;
    return true;
  }

  /** Has the test faucet give this player what calls take, and an account on Stellar. Throws if it has nothing for now and they need it. */
  async fund() {
    if (this.isFunded) return;
    const { client, status } = this.#flyby;
    const { address } = this.#player.account;
    const exists = await openRpc(status.network).getAccount(this.user).then(() => true, () => false);
    await (exists ? fund(this.#flyby, address) : this.#flyby.faucet(address, this.user, STORAGE)).catch(async (e) => {
      // One who was here before may have enough left.
      if (!exists || (await client.getBalance({ address })).rawBalance <= 5n * TOKEN) throw e;
    });
    this.isFunded = true;
  }

  /** The game as it stands on the session, or nothing once it is on its way home. */
  async now() {
    if (this.delegation === undefined) return;
    const { value, stateBlockHeight } = await play.view({ client: this.#flyby.client, address: this.#app, args: this.#which });
    if (stateBlockHeight > this.#seen) this.#seen = stateBlockHeight;
    return value ?? undefined;
  }

  /** Rolls. `asking` is told of the roll before anything is sent. The die lands once `open` is done. */
  async roll(asking: (roll: Rolled) => void) {
    const { delegation } = this.#which;
    const hash = await this.#secrets.make();
    asking({ delegation, hash: hex(hash), since: this.#seen });
    await run(this.#player, roll.invocation(this.#app, gas(), { delegation, hash }));
  }
  /** Waits until the operator has given its part of the number and opens this browser's secret, which lands the die. */
  open = () => this.#secrets.open(this.#which.delegation, (...call) => run(this.#player, ...call));
  /** Takes back a roll that the operator never answered. The pot stays. */
  unroll = () => run(this.#player, unroll.invocation(this.#app, gas(), this.#which));
  bank = () => run(this.#player, bank.invocation(this.#app, gas(), this.#which));

  /** Calls back with each side this player's die lands on, and the block. */
  watch(guess: Guesses, landed: (face: number, pot: number, lost: number, block: bigint) => void, show: (now: Awaited<ReturnType<Game["now"]>>) => void) {
    return this.#flyby.watch({
      contracts: [this.#app],
      read: async () => {
        const { mark } = guess;
        return { mark, now: await this.now() };
      },
      show: ({ mark, now }) => {
        if (!guess.isOld(mark)) show(now);
      },
      take: (events) => {
        let mine = false;
        for (const e of events) {
          const roll = RollEvent.decode(e);
          if (!roll || roll.topics.delegation !== this.delegation) continue;
          mine = true;
          landed(Number(roll.fields.face), Number(roll.fields.pot), Number(roll.fields.lost), BigInt(e.block));
        }
        return mine;
      },
    });
  }

  /** The face that a roll of this page had on the session, what it took, the number behind it, what that `is`, wrong also if it says
   * another face, and whether nobody rolled in its game since. Nothing if it hasn't landed. */
  async proof({ delegation, hash, since }: Rolled) {
    const { client } = this.#flyby;
    const found = await this.#secrets.check(delegation, hash, since + 1n);
    if (!found) return;
    const landings = [RollEvent.filter({ addresses: [this.#app], topics: { delegation } })];
    const read = (event: Parameters<typeof RollEvent.decode>[0], block: bigint) => ({ block, landed: RollEvent.decode(event) });
    // It lands in the transaction that opens it, or later if the secret was only put down. No other roll of the game can come between.
    const [landing] = await past(client, landings, read, () => true, undefined, undefined, found.opened);
    const [last] = await past(client, landings, read, () => true);
    if (!landing) throw new Told("The session shows no die for this number, so it can't be checked.");
    const { face: side, lost } = landing.landed!.fields;
    // As `face` in contract/src/lib.rs.
    const first = new DataView(found.number.buffer, found.number.byteOffset).getUint32(0);
    const face = Number(side);
    return {
      ...found, face, lost: Number(lost), isLast: last?.block === landing.block, value: hex(found.number), first,
      is: 1 + first % 6 === face ? found.is : "wrong" as const,
    };
  }

  /** Ends the loan. What was not banked is lost. Says whether the session has let go of the score. */
  async bringHome() {
    if (await this.record()) {
      await this.ask();
      const home = await until(1000, () => this.record().then((r) => !r, () => false)).then(() => true, () => false);
      if (!home) return false;
    }
    this.delegation = undefined;
    return true;
  }

  override async takeBack() {
    await super.takeBack();
    this.delegation = undefined;
  }

  /** Puts this player's best round, now and later, under the account of whoever signed in, who signs once. */
  async keep(who: SignedIn, asks?: () => void) {
    const { network } = this.#flyby.status;
    const from = await who.signer(asks);
    // A wallet's account pays for the call, and may be new.
    if (!("payer" in from)) await openRpc(network).getAccount(from.address).catch(() => friendbot(network, from.address));
    const home = new Home({ ...clientOptions(network, "payer" in from ? from.payer : from), contractId: this.contracts.home });
    (await sendAs(await home.keep({ user: this.user, account: who.address, signature: wordOf(this.owner, this.contracts.home, who.address) }), from)).unwrap();
  }

  /** The transaction that last brought this player's score to Stellar, if that was just now. */
  async commit() {
    const { network, hub, operator } = this.#flyby.status;
    const server = openRpc(network);
    const { sequence } = await server.getLatestLedger();
    const topics = [openHub(network, hub).spec.eventTopicFilter("Committed", { operator, app: this.contracts.home })];
    const { events } = await server.getEvents({ filters: [{ type: "contract", contractIds: [hub], topics }], startLedger: sequence - BACK, limit: 1000 });
    const mine = hex(xdrOf(this.user));
    return events.findLast(({ value }) => hex(scValToNative(value).key) === mine)?.txHash;
  }

  /** What Stellar holds: this player's best round and the account that has it, if one does, the better one of theirs and that of the
   * account which is signed in, whatever its place, and the ten best of all. */
  async onStellar(signedIn?: string) {
    // Read without the account, which may not exist yet.
    const home = new Home({ ...readOptions(this.#flyby.status.network), contractId: this.contracts.home });
    const bestOf = async (who: string) => (await home.best_of({ who })).result.unwrap();
    const [mine, theirs, table] = await Promise.all([bestOf(this.user), signedIn ? bestOf(signedIn) : undefined, home.table()]);
    return { mine: { account: mine.account, best: BigInt(mine.best) }, best: BigInt(Math.max(mine.best, theirs?.best ?? 0)), table: table.result };
  }

  /** Asks the contract to put a player or an account back into the table, with the best round that it has of them. Nobody pressed
   * for it, so it waits until no press waits. */
  async offer(who: string) {
    const late = await lateBy(openRpc(this.#flyby.status.network));
    await this.idle();
    (await this.inTurn(async () => send(await this.stellar.offer({ who }, { timeoutInSeconds: OFFER_S + Math.min(OFFER_S, late) })))).unwrap();
  }

  async #delegate() {
    await this.#flyby.hasRoom();
    const player = this.#player.account.address;
    return (await this.inTurn(async () => send(await this.stellar.delegate({ user: this.user, player })))).unwrap();
  }

  protected override record() {
    return this.#flyby.record(this.contracts.home, xdrOf(this.user));
  }

  get #which() {
    if (this.delegation === undefined) throw new Error("No game is open");
    return { delegation: this.delegation };
  }
}
