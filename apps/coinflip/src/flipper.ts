// Flips on the session, by whoever signed in.

import { checkRandom, engineAddress, type Flyby, gas, NotTaken, randomSeed, refusal, TOKEN } from "@flyby/sdk";
import { FlybyRandom, flyby_engine } from "@flyby/sdk/bindings/flyby_random.ts";
import { toBase58 } from "@thruputchain/client";
import { sha256 } from "@noble/hashes/sha2.js";
import { Account } from "../../account.ts";
import { Told } from "../../money.ts";
import { past } from "../../past.ts";
import { Coinflip, coinflip } from "./coinflip.ts";
import { LOST_MS, STAKES } from "./stakes.ts";

const { flip, leave, giveBack, look, count } = Coinflip.v0_1;
const { LandEvent, TossEvent } = coinflip.v0_1;
const { RandomEvent, RandomRequestEvent } = flyby_engine.v0_1;
const { request } = FlybyRandom.v0_1;
export const START = 100;

export type Flip = coinflip.v0_1.Flip;
export interface Landed {
  flip: Flip;
  /** Whether it shows heads. Nothing if it never landed. */
  heads: boolean | null;
}

/** A stake that this browser sent. */
export interface Sent {
  heads: boolean;
  stake: bigint;
  /** What tells its flip from others. */
  seed: string;
  since: number;
}

/** Whether a call that failed changed nothing for sure. */
export const isSure = (e: unknown) => e instanceof NotTaken || refusal(e);

export const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const same = (a: Uint8Array, b: Uint8Array) => hex(a) === hex(b);
/** When a flip began, by the session's clock. */
export const began = ({ at }: Flip) => Number(at / 1_000_000n);
/** As `is_heads`, `tag` and `both` in contract/src/lib.rs. */
export const isHeads = (value: Uint8Array) => value[0]! < 128;
export const tagOf = (player: Uint8Array) => new DataView(player.buffer, player.byteOffset).getBigUint64(0);
export const seedOf = ({ player, rival }: Pick<Flip, "player" | "rival">) =>
  rival ? sha256(new Uint8Array([...rival.seed, ...player.seed])) : player.seed;

type Asked = NonNullable<ReturnType<typeof RandomRequestEvent.decode>> & { blockHeight: bigint };
type Answered = NonNullable<ReturnType<typeof RandomEvent.decode>> & { blockHeight: bigint };

export class Flipper extends Account {
  #random;
  #key?: Uint8Array;

  constructor(flyby: Flyby, contracts: { app: string }) {
    const token = engineAddress(flyby.status.tokens[0]!.engine);
    super(flyby, engineAddress(contracts.app), { name: "coinflip", start: BigInt(START) * TOKEN, spends: [token] });
    this.#random = engineAddress(flyby.status.random);
  }

  #seat = () => this.mine("coinflip-seat");
  /** The last stake whose end this player has not seen. It may come while this page is closed. */
  get sent(): Sent | undefined {
    const kept = localStorage.getItem(this.#seat());
    return kept ? JSON.parse(kept, (key, value) => (key === "stake" ? BigInt(value) : value)) : undefined;
  }
  set sent(one) {
    if (one) localStorage.setItem(this.#seat(), JSON.stringify({ ...one, stake: String(one.stake) }));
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
    await this.call(flip.invocation(this.app, gas(), { heads, stake, seed, waits }), {
      // What the random contract refuses comes through as it is.
      decodeException: (data) => {
        const own = flip.decodeException(data);
        return own.kind === "unknown" ? request.decodeException(data) : own;
      },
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

  /** How the flip ended that this player gave this seed, sent at `since`, for a page that did not hear of it. */
  async landed(seed: string, since: number): Promise<Landed | undefined> {
    const is = ({ flip: { player, rival } }: Landed) => [player, rival].some((one) => one && hex(one.seed) === seed);
    // One that began long before it did not land after it.
    const all = await past(this.flyby.client, [LandEvent.filter({ addresses: [this.app] })], (e) => LandEvent.decode(e)?.fields,
      (seen) => seen.some(is) || began(seen.at(-1)!.flip) < since - 2 * LOST_MS);
    return all.find(is);
  }

  /** The number behind a flip, and whether it is the only one there could be, with the seed that this browser `sent`, and
   * lands on this side. */
  async proof({ flip, heads }: Landed, sent: string) {
    const [seed, tag] = [seedOf(flip), tagOf(flip.player.address)];
    const about = { addresses: [this.#random], topics: { app: this.app } };
    const asks: Asked[] = [], answers: Answered[] = [];
    // The newest first, so each answer comes before what asked for it.
    await past(this.flyby.client, [RandomRequestEvent.filter(about), RandomEvent.filter(about)], (e, blockHeight) => {
      const [ask, answer] = [RandomRequestEvent.decode(e), RandomEvent.decode(e)];
      if (answer?.fields.tag === tag) answers.push({ ...answer, blockHeight });
      if (ask?.fields.tag === tag && same(ask.fields.seed, seed)) asks.push({ ...ask, blockHeight });
      return true;
    }, () => asks.length > 0);
    const [asked] = asks;
    const answered = answers.find(({ fields }) => fields.count === asked?.fields.count);
    if (!asked || !answered) throw new Told("Too many others have flipped since, so it can't be checked any more.");
    const key = this.#key ?? await this.#readKey();
    const { value } = answered.fields;
    return {
      value: hex(value), seed: hex(seed), key: hex(key), asked: asked.blockHeight, answered: answered.blockHeight,
      isRight: this.seedIn(flip) === sent && isHeads(value) === heads && await checkRandom(asked, answered, key),
    };
  }
}

export { LandEvent, LOST_MS, STAKES, TossEvent };
