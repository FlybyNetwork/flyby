// One player's game: their score lives on Stellar, and is lent to the session while they play.

import { clientOptions, engineAddress, type Flyby, friendbot, gas, lateBy, openHub, openRpc, randomSeed, readOptions, run, TOKEN, until } from "@flyby/sdk";
import { FlybyRandom, flyby_engine } from "@flyby/sdk/bindings/flyby_random.ts";
import { Client as Home } from "@flyby/sdk/bindings/stellar/dice/index.js";
import { Address, Keypair, scValToNative } from "@stellar/stellar-sdk";
import { inTurn } from "../../account.ts";
import { sendAs } from "../../agree.ts";
import type { Guesses } from "../../buttons.ts";
import { Ahead, checkDraw, NO_SEED, type Slot } from "../../draws.ts";
import { Told } from "../../money.ts";
import { send } from "../../send.ts";
import type { SignedIn } from "../../signin.ts";
import { fund, STORAGE } from "../../storage.ts";
import { Dice, dice } from "./dice.ts";

const { play, roll, bank } = Dice.v0_1;
const { RollEvent } = dice.v0_1;
const { RandomEvent, RandomRequestEvent } = flyby_engine.v0_1;

/** After this long Stellar takes an offer no more, and a press waits no longer for it. Twice as long where the clock is slow. */
const OFFER_S = 30;
/** Ledgers to look for a commit in: about two minutes. */
const BACK = 24;
/** How many landings to look at for a roll of this tab, as others may have rolled in between. */
const LANDINGS = 6;
/** And how many requests, those of all players. */
const REQUESTS = 50;
const xdrOf = (address: string) => new Address(address).toScVal().toXdr();
/** A player's word that their best round goes under this account, as `keep` in stellar/src/lib.rs reads it. */
export const wordOf = (player: Keypair, home: string, account: string) => player.sign(new Uint8Array([...xdrOf(home), ...xdrOf(account)]));
const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/** A roll of this page: its game and seed, and as they were before it, the operator's key and which request it would be, unless
 * they got no answer by then. */
export interface Rolled {
  delegation: bigint;
  seed: string;
  key?: Uint8Array;
  slot?: Slot;
  /** The newest block that the page knew of before it, so it is in a later one. */
  since: bigint;
}

export class Game {
  #delegation?: bigint;
  #next = new Ahead((signal) => {
    void this.#readKey();
    const { delegation } = this.#which;
    return roll.view({ client: this.#flyby.client, address: this.#app, args: { delegation, seed: NO_SEED }, caller: this.#player.account.address, signal });
  });
  readonly user: string;
  readonly contracts;
  #flyby;
  #owner;
  #player;
  #app;
  #home;
  /** The block of the newest read of a game. */
  #seen = 0n;
  /** How many rolls this page has sent, and whether one still has no answer. */
  #rolls = 0;
  #isSending = false;
  /** Whether this player can pay for calls. */
  isFunded = false;
  #key?: Uint8Array;
  /** The last call to Stellar with the browser's key. */
  #sent: Promise<unknown> = Promise.resolve();

  constructor(
    flyby: Flyby,
    contracts: { home: string; app: string },
    /** Of a throwaway test account, and of the player on the session. */
    keys: { stellar: Uint8Array; engine: Uint8Array },
  ) {
    const owner = Keypair.fromRawEd25519Seed(keys.stellar);
    this.#owner = owner;
    this.#flyby = flyby;
    this.contracts = contracts;
    this.user = owner.publicKey();
    this.#player = flyby.wallet(keys.engine);
    this.#app = engineAddress(contracts.app);
    this.#home = new Home({ ...clientOptions(flyby.status.network, owner), contractId: contracts.home });
  }

  /** The game that is open. A roll goes with the game it was in. */
  get delegation() { return this.#delegation; }
  set delegation(id) {
    if (id !== this.#delegation) this.#next.know(undefined);
    this.#delegation = id;
  }

  /** Has one call to Stellar wait for the other, also in other tabs. Made at once, both would have the same number, and Stellar takes one. */
  #inTurn<T>(call: () => Promise<T>) {
    const done = this.#sent.then(() => inTurn(`stellar-${this.user}`, call));
    this.#sent = done.catch(() => {});
    return done;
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
    // The first of its tag, as nobody has rolled in it yet.
    this.#next.know({ tag: id, count: 1n });
  }

  /** Goes on with a game that is still open. False once the score is home. */
  async resume() {
    void this.#readKey();
    const held = await this.#record();
    if (!held) return false;
    const isHome = async () => (await this.#record())?.delegation !== held.delegation;
    if (held.rollback_from) {
      // It was asked to come home, so the session lets go of it any moment.
      await until(500, isHome);
      return false;
    }
    if (!(await this.#flyby.arrived(held.delegation, isHome))) return false;
    this.delegation = held.delegation;
    void this.#next.read();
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

  async #readKey() {
    const { client, status } = this.#flyby;
    try {
      this.#key ??= (await FlybyRandom.v0_1.key.view({ client, address: engineAddress(status.random), args: undefined })).value;
    } catch (e) {
      console.warn(e);
    }
  }

  /** Rolls. `asking` is told of the roll before anything is sent: with what is read by now, as a press waits for nothing. */
  async roll(asking: (roll: Rolled) => void) {
    const { delegation } = this.#which;
    const seed = randomSeed();
    asking({ delegation, seed: hex(seed), key: this.#key, slot: this.#next.take(), since: this.#seen });
    this.#rolls++;
    this.#isSending = true;
    await run(this.#player, roll.invocation(this.#app, gas(), { delegation, seed })).finally(() => { this.#isSending = false; });
  }
  bank = () => run(this.#player, bank.invocation(this.#app, gas(), this.#which));

  /** Calls back with each side this player's die lands on, and the block. */
  watch(guess: Guesses, landed: (face: number, pot: number, lost: number, block: bigint) => void, show: (now: Awaited<ReturnType<Game["now"]>>) => void) {
    let lay = false;
    return this.#flyby.watch({
      contracts: [this.#app],
      read: async () => {
        const { mark } = guess, before = this.#isSending ? undefined : this.#rolls;
        return { mark, before, now: await this.now() };
      },
      show: ({ mark, before, now }) => {
        if (guess.isOld(mark)) return;
        // What was read before the roll that is on its way, or beside it, knows nothing of it.
        const lies = !!now && !now.rolling && before === this.#rolls;
        if (lies) this.#next.refresh(!lay);
        lay = lies;
        show(now);
      },
      take: (events) => {
        let mine = false;
        for (const e of events) {
          const roll = RollEvent.decode(e);
          if (!roll || roll.topics.delegation !== this.delegation) continue;
          mine = true;
          void this.#next.read();
          landed(Number(roll.fields.face), Number(roll.fields.pot), Number(roll.fields.lost), BigInt(e.block));
        }
        return mine;
      },
    });
  }

  /** The face that a roll of this page had on the session, what it took, the number behind it, what that `is`, wrong also if it says
   * another face and nothing if the page had no key before the roll, and whether nobody rolled in its game since. Nothing if it
   * hasn't landed. */
  async proof({ delegation, seed, key, slot, since }: Rolled) {
    const { client, status } = this.#flyby;
    const from = (blockHeight: bigint, order: "ascending" | "descending") => ({ start: { order, anchor: { kind: "atHeight", blockHeight } as const }, limit: REQUESTS });
    const rolls = { event: RollEvent, addresses: [this.#app], topics: { delegation } };
    const random = { addresses: [engineAddress(status.random)], topics: { app: this.#app } };
    // Anybody can send the same seed in a game of theirs.
    const isIts = ({ fields }: { fields: { tag: bigint; seed: Uint8Array } }) => fields.tag === delegation && hex(fields.seed) === seed;
    const [landings, { events: [last] }] = await Promise.all([
      client.getContractEvents({ ...rolls, ...from(since, "ascending"), limit: LANDINGS }),
      client.getContractEvents({ ...rolls, start: { order: "descending", anchor: { kind: "atEnd" } }, limit: 1 }),
    ]);
    let isCut = landings.events.length === LANDINGS;
    for (const landed of landings.events) {
      const [asks, answers] = await Promise.all([
        client.getContractEvents({ event: RandomRequestEvent, ...random, ...from(landed.blockHeight, "descending") }),
        client.getContractEvents({ event: RandomEvent, ...random, ...from(landed.blockHeight, "descending") }),
      ]);
      const asked = asks.events.find(isIts);
      // It lands in the transaction that answers it.
      const answered = answers.events.find(({ blockHeight, fields }) => blockHeight === landed.blockHeight && fields.tag === delegation && fields.count === asked?.fields.count);
      if (!asked || !answered) {
        isCut ||= asks.events.length === REQUESTS;
        continue;
      }
      const { value } = answered.fields;
      // As `face` in contract/src/lib.rs.
      const first = new DataView(value.buffer, value.byteOffset).getUint32(0);
      const face = Number(landed.fields.face);
      const is = !key ? undefined : 1 + first % 6 === face ? await checkDraw(asked, answered, { app: this.#app, key, slot }) : "wrong" as const;
      return {
        face, lost: Number(landed.fields.lost), isLast: last?.blockHeight === landed.blockHeight, value: hex(value), first, seed, key: key && hex(key),
        asked: asked.blockHeight, answered: answered.blockHeight, is,
      };
    }
    const asks = await client.getContractEvents({ event: RandomRequestEvent, ...random, ...from(since, "ascending") });
    const isThere = asks.events.some(isIts);
    if (isCut || !isThere && asks.events.length === REQUESTS) throw new Told("The page couldn't find this roll among so many others, so it can't check it.");
    if (!isThere) throw new Told("The session no longer has this roll, or never got it, so it can't be checked.");
  }

  /** Ends the loan. What was not banked is lost. Says whether the session has let go of the score. */
  async bringHome() {
    if (await this.#record()) {
      await this.#inTurn(async () => send(await this.#home.request_undelegation({ user: this.user })));
      const home = await until(1000, () => this.#record().then((r) => !r, () => false)).then(() => true, () => false);
      if (!home) return false;
    }
    this.delegation = undefined;
    return true;
  }

  /** Takes home the last score that reached Stellar, from a session that did not give it back in time. */
  async takeBack() {
    (await this.#inTurn(async () => send(await this.#home.rollback({ user: this.user })))).unwrap();
    this.delegation = undefined;
  }

  /** Whether the score is on loan, and which loan, was asked to come home, and whether `takeBack` would work. */
  async loan() {
    const record = await this.#record();
    const from = record?.rollback_from;
    const late = !!from && (await openRpc(this.#flyby.status.network).getLatestLedger()).sequence >= from;
    return { away: !!record, delegation: record?.delegation, asked: !!from, late };
  }

  /** Puts this player's best round, now and later, under the account of whoever signed in, who signs once. */
  async keep(who: SignedIn) {
    const { network } = this.#flyby.status;
    const from = await who.signer();
    // A wallet's account pays for the call, and may be new.
    if (!("payer" in from)) await openRpc(network).getAccount(from.address).catch(() => friendbot(network, from.address));
    const home = new Home({ ...clientOptions(network, "payer" in from ? from.payer : from), contractId: this.contracts.home });
    (await sendAs(await home.keep({ user: this.user, account: who.address, signature: wordOf(this.#owner, this.contracts.home, who.address) }), from)).unwrap();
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
    for (let last; last !== this.#sent;) await (last = this.#sent);
    (await this.#inTurn(async () => send(await this.#home.offer({ who }, { timeoutInSeconds: OFFER_S + Math.min(OFFER_S, late) })))).unwrap();
  }

  async #delegate() {
    await this.#flyby.hasRoom();
    const player = this.#player.account.address;
    return (await this.#inTurn(async () => send(await this.#home.delegate({ user: this.user, player })))).unwrap();
  }

  #record() {
    return this.#flyby.record(this.contracts.home, xdrOf(this.user));
  }

  get #which() {
    if (this.delegation === undefined) throw new Error("No game is open");
    return { delegation: this.delegation };
  }
}
