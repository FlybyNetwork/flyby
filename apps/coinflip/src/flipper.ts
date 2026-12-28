// Flips on the session, by whoever signed in.

import { checkRandom, engineAddress, type Flyby, gas, randomSeed, TOKEN } from "@flyby/sdk";
import { FlybyRandom, flyby_engine } from "@flyby/sdk/bindings/flyby_random.ts";
import { toBase58 } from "@thruputchain/client";
import { sha256 } from "@noble/hashes/sha2.js";
import { Account } from "../../account.ts";
import { Coinflip, coinflip } from "./coinflip.ts";

const { flip, leave, giveBack, look, count } = Coinflip.v0_1;
const { LandEvent, TossEvent } = coinflip.v0_1;
const { RandomEvent, RandomRequestEvent } = flyby_engine.v0_1;
export const START = 100;
export const STAKES = [1n, 5n, 10n, 25n].map((xlm) => xlm * TOKEN);
/** As in contract/src/lib.rs. */
export const LOST_MS = 60_000;

export type Flip = coinflip.v0_1.Flip;
export interface Landed {
  flip: Flip;
  /** Whether it shows heads. Nothing if it never landed. */
  heads: boolean | null;
}

/** A stake that waits for a person. */
export interface Seat {
  heads: boolean;
  stake: bigint;
  /** What tells its flip from others. */
  seed: string;
  since: number;
}
/** What the contract refuses with, for whoever pressed. */
const WHY: Record<string, string> = {
  NotHere: "The coin is on its way to Stellar",
  InTheAir: "Your last coin has not landed yet",
  SeatTaken: "Somebody waits on that side already",
  BankTooSmall: "It is more than our computer takes",
};

export const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const same = (a: Uint8Array, b: Uint8Array) => hex(a) === hex(b);
/** As `is_heads`, `tag` and `both` in contract/src/lib.rs. */
export const isHeads = (value: Uint8Array) => value[0]! < 128;
export const tagOf = (player: Uint8Array) => new DataView(player.buffer, player.byteOffset).getBigUint64(0);
export const seedOf = ({ player, rival }: Pick<Flip, "player" | "rival">) =>
  rival ? sha256(new Uint8Array([...rival.seed, ...player.seed])) : player.seed;

export class Flipper extends Account {
  #random;
  #key?: Uint8Array;

  constructor(flyby: Flyby, contracts: { app: string }) {
    const token = engineAddress(flyby.status.tokens[0]!.engine);
    super(flyby, engineAddress(contracts.app), { name: "coinflip", start: BigInt(START) * TOKEN, spends: [token] });
    this.#random = engineAddress(flyby.status.random);
  }

  #seat = () => this.mine("coinflip-seat");
  /** What this player left for a person. Somebody may come while this page is closed. */
  get waits(): Seat | undefined {
    const kept = localStorage.getItem(this.#seat());
    return kept ? JSON.parse(kept, (key, value) => (key === "stake" ? BigInt(value) : value)) : undefined;
  }
  set waits(seat) {
    if (seat) localStorage.setItem(this.#seat(), JSON.stringify({ ...seat, stake: String(seat.stake) }));
    else localStorage.removeItem(this.#seat());
  }

  get #at() {
    return { client: this.flyby.client, address: this.app };
  }

  /** The coin as it is for this player, and who waits with one of these stakes. */
  async look(stakes: bigint[]) {
    return (await look.view({ ...this.#at, args: { player: this.address, stakes } })).value;
  }

  async count() {
    return (await count.view({ ...this.#at, args: undefined })).value ?? undefined;
  }

  /** `waits` leaves the stake for a person if nobody is there with the same on the other side. */
  async flip(heads: boolean, stake: bigint, seed: ReturnType<typeof randomSeed>, waits = false) {
    // Read before the first flip: a key that was read after it proves less.
    this.#key ??= await this.#readKey();
    await this.call(flip.invocation(this.app, gas(), { heads, stake, seed, waits }), flip).catch((e) => {
      throw e.message in WHY ? new Error(WHY[e.message], { cause: e }) : e;
    });
  }

  async leave(heads: boolean, stake: bigint) {
    await this.call(leave.invocation(this.app, gas(), { heads, stake }), leave);
  }

  async giveBack({ player }: Flip) {
    await this.call(giveBack.invocation(this.app, gas(), { player: player.address }), giveBack);
  }

  /** Whether this player has a side of it. */
  isMine = ({ player, rival }: Flip) => same(player.address, this.address) || !!rival && same(rival.address, this.address);

  /** This player's side. */
  side = (flip: Flip) => flip.heads === same(flip.player.address, this.address);

  /** The seed in it that is said to be this player's. */
  seedIn = ({ player, rival }: Flip) => hex(same(player.address, this.address) ? player.seed : rival!.seed);

  /** Who has the other side, and nobody if it is the bank. */
  other({ player, rival }: Flip) {
    const other = same(player.address, this.address) ? rival : player;
    return other && toBase58(other.address);
  }

  #readKey = async () => (await FlybyRandom.v0_1.key.view({ client: this.flyby.client, address: this.#random, args: undefined })).value;

  /** How the flip ended that this player gave this seed, for a page that did not hear of it. */
  async landed(seed: string): Promise<Landed | undefined> {
    const { events } = await this.flyby.client.getContractEvents({
      event: LandEvent, addresses: [this.app], start: { order: "descending", anchor: { kind: "atEnd" } }, limit: 200,
    });
    return events.find(({ fields: { flip } }) => [flip.player, flip.rival].some((one) => one && hex(one.seed) === seed))?.fields;
  }

  /** The number behind a flip, and whether it is the only one there could be, with the seed that this browser `sent`, and
   * lands on this side. */
  async proof({ flip, heads }: Landed, sent: string) {
    const about = {
      addresses: [this.#random], topics: { app: this.app }, start: { order: "descending", anchor: { kind: "atEnd" } }, limit: 50,
    } as const;
    const [asks, answers] = await Promise.all([
      this.flyby.client.getContractEvents({ event: RandomRequestEvent, ...about }),
      this.flyby.client.getContractEvents({ event: RandomEvent, ...about }),
    ]);
    const [seed, tag] = [seedOf(flip), tagOf(flip.player.address)];
    const asked = asks.events.find(({ fields }) => fields.tag === tag && same(fields.seed, seed));
    const answered = answers.events.find(({ fields }) => fields.tag === tag && fields.count === asked?.fields.count);
    if (!asked || !answered) throw new Error("too many others flipped since");
    const key = this.#key ?? await this.#readKey();
    const { value } = answered.fields;
    return {
      value: hex(value), seed: hex(seed), key: hex(key), asked: asked.blockHeight, answered: answered.blockHeight,
      isRight: this.seedIn(flip) === sent && isHeads(value) === heads && await checkRandom(asked, answered, key),
    };
  }
}

export { LandEvent, TossEvent };
