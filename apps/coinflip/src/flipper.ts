// Flips on the session, by whoever signed in.

import { checkRandom, engineAddress, type Flyby, gas, needsTokens, NotTaken, randomSeed, refusal, TOKEN } from "@flyby/sdk";
import { FlybyRandom, flyby_engine } from "@flyby/sdk/bindings/flyby_random.ts";
import { type ContractAddress, isThruputError, toBase58 } from "@thruputchain/client";
import { sha256 } from "@noble/hashes/sha2.js";
import { Account } from "../../account.ts";
import { Told } from "../../money.ts";
import { past } from "../../past.ts";
import { fund } from "../../storage.ts";
import { Coinflip, coinflip } from "./coinflip.ts";
import { LOST_MS, STAKES } from "./stakes.ts";

const { flip, leave, giveBack, look, count } = Coinflip.v0_1;
const { CountEvent, LandEvent, TossEvent } = coinflip.v0_1;
const { RandomEvent, RandomRequestEvent } = flyby_engine.v0_1;
export const START = 100;

export type Flip = coinflip.v0_1.Flip;
/** What the random contract knows a request by, beside its seed: the number follows from these too. */
interface Slot {
  tag: bigint;
  count: bigint;
}
export interface Landed {
  flip: Flip;
  /** Whether it shows heads. Nothing if it never landed. */
  heads: boolean | null;
}

/** A stake that this browser sent. */
export interface Sent {
  heads: boolean;
  stake: bigint;
  /** What tells its flip from this player's others. */
  seed: string;
  /** The operator's key as it was before. One that is read after the flip proves less. */
  key: string;
  /** What its request would be known by, as read before. Nothing if that got no answer. */
  slot?: Slot;
  /** A block from before, and the time by this device's clock. */
  block: number;
  since: number;
  /** The player asked for it back, and got no answer. */
  left?: boolean;
}

/** What is left of a stake at a coin that another has replaced: it waits, or its coin is in the air, or has landed. */
export interface Older {
  app: ContractAddress;
  seat?: Waiting;
  flip?: Flip;
  landed?: Landed;
}

/** One that landed, with what this browser sent for it, if it did, and how long the answer took, if this page saw it. */
export interface Done extends Landed {
  won: boolean;
  stake: bigint;
  ms?: number;
  sent?: Sent;
}

/** A stake that waits for a person. */
export interface Waiting {
  heads: boolean;
  stake: bigint;
  /** The coin it waits at, if another has replaced that one. */
  app?: ContractAddress;
}

/** A coin that has just landed may not be among the past events yet. */
export const GONE_MS = 4000;

/** Whether a call that failed changed nothing for sure. */
export const isSure = (e: unknown) => e instanceof NotTaken || refusal(e);

export const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const unhex = (text: string) => Uint8Array.from(text.match(/../g) ?? [], (byte) => parseInt(byte, 16));
const same = (a: Uint8Array, b: Uint8Array) => hex(a) === hex(b);
/** When a flip began, by the session's clock. */
export const began = ({ at }: Flip) => Number(at / 1_000_000n);
/** Tells a flip from all others. A seed does not: anyone can use one again. */
export const idOf = ({ player, at }: Flip) => `${toBase58(player.address)}-${at}`;
/** As `is_heads` and `both` in contract/src/lib.rs. */
export const isHeads = (value: Uint8Array) => value[0]! < 128;
export const seedOf = ({ player, rival }: Pick<Flip, "player" | "rival">) =>
  rival ? sha256(new Uint8Array([...rival.seed, ...player.seed])) : player.seed;

/** As `link` in contract/src/lib.rs. */
export function link(before: Uint8Array, { tag, player, rival, stake, heads }: Flip, value: Uint8Array) {
  const bytes = new Uint8Array(217), numbers = new DataView(bytes.buffer);
  bytes.set(before);
  numbers.setBigUint64(32, tag);
  bytes.set(player.address, 40);
  bytes.set(player.seed, 72);
  if (rival) {
    bytes.set(rival.address, 104);
    bytes.set(rival.seed, 136);
  }
  // Of its 16 bytes the first 8 are none, as there are not that many tokens.
  numbers.setBigUint64(176, stake);
  bytes[184] = Number(heads);
  bytes.set(value, 185);
  return sha256(bytes);
}
const COIN = new TextEncoder().encode("coin");

type Asked = NonNullable<ReturnType<typeof RandomRequestEvent.decode>> & { blockHeight: bigint };
type Answered = NonNullable<ReturnType<typeof RandomEvent.decode>> & { blockHeight: bigint };

/** Where the last stake is kept, by coin and player. */
const SENT = "coinflip-sent-";
/** Where the last flip that landed is kept, by player. */
const DONE = "coinflip-done";
const NUMBERS = ["stake", "tag", "count", "at"];
const written = (one: object) => JSON.stringify(one, (_, value) => (typeof value === "bigint" ? String(value) : value instanceof Uint8Array ? `x${hex(value)}` : value));
const read = (kept: string) => JSON.parse(kept, (key, value) => (NUMBERS.includes(key) ? BigInt(value) : typeof value === "string" && value[0] === "x" ? unhex(value.slice(1)) : value));

export class Flipper extends Account {
  #random;
  #home: string;
  #key?: Promise<Uint8Array>;
  /** What the random contract will know this player's next coin by. */
  #slot?: Promise<Slot | undefined>;
  /** The last coin that this player tossed and that has landed. */
  #tossed?: Flip;
  /** The newest block that `look` has seen. */
  #block = 0;
  /** Where stakes were kept for coins that are gone with their session. */
  #over = new Set<string>();
  /** The last coin that was in the air at an older one. */
  #flew?: { place: string; flip: Flip; at: number };

  constructor(flyby: Flyby, contracts: { app: string; home: string }) {
    const token = engineAddress(flyby.status.tokens[0]!.engine);
    super(flyby, engineAddress(contracts.app), { name: "coinflip", start: BigInt(START) * TOKEN, spends: [token] });
    this.#random = engineAddress(flyby.status.random);
    this.#home = contracts.home;
  }

  #place = () => this.mine(SENT + toBase58(this.app));
  /** The last stake whose end this player has not seen. It may come while this page is closed. */
  get sent(): Sent | undefined {
    const kept = localStorage.getItem(this.#place());
    return kept ? read(kept) : undefined;
  }
  set sent(one) {
    if (one) localStorage.setItem(this.#place(), written(one));
    else localStorage.removeItem(this.#place());
  }

  /** The last flip that landed, for its proof after a reload. */
  get done(): Done | undefined {
    const kept = localStorage.getItem(this.mine(DONE));
    const { app, ...one } = kept ? read(kept) : {};
    return app === toBase58(this.app) ? one : undefined;
  }
  set done(one) {
    if (one) localStorage.setItem(this.mine(DONE), written({ ...one, app: toBase58(this.app) }));
    else localStorage.removeItem(this.mine(DONE));
  }

  get #at() {
    return { client: this.flyby.client, address: this.app };
  }

  /** The coin as it is for this player, and who waits with one of these stakes. */
  async look(stakes: bigint[]) {
    const { value, stateBlockHeight } = await look.view({ ...this.#at, args: { player: this.address, stakes } });
    this.#block = Number(stateBlockHeight);
    return value;
  }

  /** What this player still has at a coin which this one replaced. How one landed is told once. */
  async older(): Promise<Older | undefined> {
    const mine = `-${toBase58(this.address)}`;
    for (const place of Object.keys(localStorage)) {
      if (!place.startsWith(SENT) || !place.endsWith(mine) || place === this.#place() || this.#over.has(place)) continue;
      const app = engineAddress(place.slice(SENT.length, -mine.length));
      const sent = read(localStorage.getItem(place)!), { stake } = sent;
      let there;
      try {
        there = (await look.view({ client: this.flyby.client, address: app, args: { player: this.address, stakes: [stake] } })).value;
      } catch (e) {
        // Without an answer the next read asks again.
        if (isThruputError(e, "contractViewFailed")) this.#over.add(place);
        continue;
      }
      const seat = there.seats.find(({ player }) => same(player, this.address));
      if (seat) return { app, seat: { heads: seat.heads, stake, app } };
      if (there.flip) this.#flew = { place, flip: there.flip, at: Date.now() };
      const landed = there.flip ? undefined : await this.landed(sent, app);
      if (!landed && this.#flew?.place === place && Date.now() - this.#flew.at < GONE_MS) return { app, flip: this.#flew.flip };
      localStorage.removeItem(place);
      if (landed) return { app, landed };
    }
  }

  async count() {
    return (await count.view({ ...this.#at, args: undefined })).value ?? undefined;
  }

  /** What to keep of a stake before it is sent. */
  async note(heads: boolean, stake: bigint, seed: Uint8Array): Promise<Sent> {
    const key = await this.#readKey();
    const slot = await this.#slot ?? await this.ahead();
    return { heads, stake, seed: hex(seed), key: hex(key), slot, block: this.#block, since: Date.now() };
  }

  /** Reads the key and what the next coin will be known by, so that a flip need not wait for them. */
  ahead() {
    this.#readKey().catch(console.warn);
    return this.#slot = this.#readSlot().catch((e) => void console.warn(e));
  }

  /** The same after a coin that has landed. The session's past may not have that one yet, so what was sent for it says more. */
  after({ flip, heads }: Landed, sent?: Sent) {
    if (!same(flip.player.address, this.address) || (this.#tossed && flip.at < this.#tossed.at)) return;
    this.#tossed = flip;
    if (heads !== null && sent?.slot?.tag === flip.tag) this.#slot = Promise.resolve({ tag: flip.tag, count: sent.slot.count + 1n });
    else void this.ahead();
  }

  /** As `tag` and `give_back` in contract/src/lib.rs and `request` in engine/random/src/lib.rs have it: a coin that is given
   * back takes its tag with it, and any other is one more by the same. Nothing if the past does not tell. */
  async #readSlot(): Promise<Slot | undefined> {
    const first = BigInt(`0x${hex(this.address.slice(0, 8))}`), about = { addresses: [this.#random], topics: { app: this.app } };
    const isMine = (tag?: bigint) => tag !== undefined && BigInt.asUintN(64, tag - first) < 1000n;
    let last: Slot | undefined, isCut = false, isNew = !this.#tossed;
    /** What came after the last request, the newest first. */
    const ends: { tag: bigint; isBack: boolean }[] = [];
    await past(this.flyby.client, [
      RandomRequestEvent.filter(about), RandomEvent.filter(about), LandEvent.filter({ addresses: [this.app], topics: { player: this.address } }),
    ], (e) => {
      if (last) return;
      const [ask, answer, landed] = [RandomRequestEvent.decode(e)?.fields, RandomEvent.decode(e)?.fields, LandEvent.decode(e)?.fields];
      if (isMine(ask?.tag)) return last = { tag: ask!.tag, count: ask!.count };
      if (isMine(answer?.tag)) ends.push({ tag: answer!.tag, isBack: false });
      if (landed && same(landed.flip.player.address, this.address)) {
        ends.push({ tag: landed.flip.tag, isBack: landed.heads === null });
        isNew ||= landed.flip.at >= this.#tossed!.at;
      }
    }, () => !!last, undefined, () => (isCut = true));
    if (!isNew) return;
    if (!last) return isCut ? undefined : { tag: first, count: 1n };
    const { tag, count } = last, end = ends.findLast((one) => one.tag === tag);
    return end && (end.isBack ? { tag: BigInt.asUintN(64, tag + 1n), count: 1n } : { tag, count: count + 1n });
  }

  /** `waits` leaves the stake for a person if nobody is there with the same on the other side. */
  async flip(heads: boolean, stake: bigint, seed: ReturnType<typeof randomSeed>, waits = false) {
    await this.#paid(flip.invocation(this.app, gas(), { heads, stake, seed, waits }), flip);
  }

  async leave({ heads, stake, app = this.app }: Waiting) {
    await this.#paid(leave.invocation(app, gas(), { heads, stake }), leave);
  }

  async giveBack({ player }: Flip, app = this.app) {
    await this.#paid(giveBack.invocation(app, gas(), { player: player.address }), giveBack);
  }

  /** Calls are paid for with free session tokens. Once they have run out the faucet gives more. */
  async #paid(...call: Parameters<Account["call"]>) {
    try {
      await this.call(...call);
    } catch (e) {
      if (!needsTokens(e)) throw e;
      await fund(this.flyby, this.address);
      // Without an answer it may have run.
      if (!(e instanceof NotTaken)) throw e;
      await this.call(...call);
    }
  }

  /** Whether this player has a side of it. */
  isMine = ({ player, rival }: Flip) => same(player.address, this.address) || !!rival && same(rival.address, this.address);

  /** This player's side. */
  side = (flip: Flip) => flip.heads === same(flip.player.address, this.address);

  /** The seed in it that is said to be this player's. */
  seedIn = ({ player, rival }: Flip) => hex(same(player.address, this.address) ? player.seed : rival!.seed);

  /** Whether this player waited, and somebody else tossed it. */
  hasWaited = ({ rival }: Flip) => !!rival && same(rival.address, this.address);

  /** Who has the other side, and nobody if it is the bank. */
  other({ player, rival }: Flip) {
    const other = same(player.address, this.address) ? rival : player;
    return other && toBase58(other.address);
  }

  #readKey = () => this.#key ??= FlybyRandom.v0_1.key.view({ client: this.flyby.client, address: this.#random, args: undefined }).then(({ value }) => value, (e) => {
    this.#key = undefined;
    throw e;
  });

  /** How this player's flip ended, for a page that did not hear of it: this one, or the one that a stake went on. */
  async landed(one: Sent | Flip, app = this.app): Promise<Landed | undefined> {
    const isKnown = "player" in one;
    const is = ({ flip }: Landed) => (isKnown ? idOf(flip) === idOf(one) : this.isMine(flip) && this.seedIn(flip) === one.seed);
    const all = await past(this.flyby.client, [LandEvent.filter({ addresses: [app] })], (e, block) => {
      const landed = LandEvent.decode(e)?.fields;
      return landed && { ...landed, block };
    }, (seen) => {
      const oldest = seen.at(-1)!;
      // A coin is given back soon after it is lost, so one that began long before this one landed before it.
      return seen.some(is) || (isKnown ? began(oldest.flip) < began(one) - 2 * LOST_MS : oldest.block < one.block);
    });
    return all.find(is);
  }

  /** The number behind a flip, and whether it follows from the seed that this browser `sent` and lands on this side. It is the
   * only one there could be if its request also has the slot that was read before: any other gives another number. */
  async proof({ flip, heads }: Landed, sent: Pick<Sent, "seed" | "key" | "slot">) {
    const [seed, key, { tag }] = [seedOf(flip), unhex(sent.key), flip];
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
    const { value } = answered.fields, was = sent.slot;
    const slot: "theirs" | "unread" | "same" | "other" = this.hasWaited(flip) ? "theirs"
      : !was ? "unread" : was.tag === tag && was.count === asked.fields.count ? "same" : "other";
    // Another tab or device has gone ahead, so what this page knows is out of date.
    if (slot === "other") void this.ahead();
    return {
      slot,
      value: hex(value), seed: hex(seed), key: sent.key, asked: asked.blockHeight, answered: answered.blockHeight,
      isRight: this.seedIn(flip) === sent.seed && isHeads(value) === heads && await checkRandom(asked, answered, key),
    };
  }

  /** Whether the hash that Stellar has of all flips takes in this one, with the number it landed by: works it out again, from
   * this one to the last that Stellar was told of. Nothing if Stellar was not told of it yet, and without `isRight` if the
   * session's events do not reach as far as Stellar. */
  async onStellar({ flip }: Landed, value: string): Promise<{ number: bigint; flips: bigint; hash?: string; isRight?: boolean } | undefined> {
    // First, so that what it was told of is among the events.
    const state = (await this.flyby.record(this.#home, COIN))?.state;
    if (!state) throw new Told("The game has gone back to Stellar, so there's nothing to compare with right now.");
    if (state.length !== 64) return;
    const flips = new DataView(state.buffer, state.byteOffset).getBigUint64(0);
    const all = await past(this.flyby.client, [CountEvent.filter({ addresses: [this.app] })], (e) => CountEvent.decode(e)?.fields, (seen) => seen.some((one) => idOf(one.flip) === idOf(flip)));
    const mine = all.findIndex((one) => idOf(one.flip) === idOf(flip));
    if (mine < 0) throw new Told("It isn't among the last flips that were counted, so it can't be checked against Stellar.");
    const { number, before } = all[mine]!;
    if (flips < number) return;
    if (all[0]!.number < flips) return { number, flips };
    // This one as the page knows it, whatever the session says of it now.
    let hash = link(before, flip, unhex(value)), last = number, isInRow = true;
    for (const one of all.slice(0, mine).reverse()) {
      if (one.number > flips) break;
      isInRow &&= one.number === ++last;
      hash = link(hash, one.flip, one.value);
    }
    // The hash does not hold the numbers.
    return { number, flips, hash: hex(state.subarray(32)), isRight: isInRow && last === flips && same(hash, state.subarray(32)) };
  }
}

export { LandEvent, LOST_MS, STAKES, TossEvent };
