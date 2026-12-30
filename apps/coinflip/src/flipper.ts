// Flips on the session, by whoever signed in.

import { engineAddress, type Flyby, gas, needsTokens, NotTaken, TOKEN } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { sha256 } from "@noble/hashes/sha2.js";
import { Account } from "../../account.ts";
import { Told } from "../../money.ts";
import { beganAt, past } from "../../past.ts";
import { Secrets } from "../../secrets.ts";
import { fund } from "../../storage.ts";
import { Coinflip, coinflip } from "./coinflip.ts";
import { LOST_MS, lostAt, STAKES } from "./stakes.ts";

const { flip, leave, giveBack, look, count } = Coinflip.v0_1;
const { CountEvent, LandEvent, TossEvent } = coinflip.v0_1;
export const START = 100;

export type Flip = coinflip.v0_1.Flip;
export interface Landed {
  flip: Flip;
  /** Whether it shows heads. Nothing if it never landed. */
  heads: boolean | null;
  /** Whether whoever tossed it got both stakes. Nothing if each side got its own back. */
  won: boolean | null;
}

/** A stake that this browser sent. */
export interface Sent {
  heads: boolean;
  stake: bigint;
  /** Of its secret, which tells its flip from this player's others. */
  hash: string;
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
  /** The session has let go of how it ended. */
  isOld?: true;
}

/** One that landed, with what this browser sent for it, if it did, and how long the answer took, if this page saw it. */
export interface Done extends Omit<Landed, "won"> {
  /** Whether this player did. */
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

/** The session's clock and ours may differ by this. */
const SPARE_MS = 1000;
/** Coins land within this, but for those that waited for a session that was away. Never so many in a row. */
const LONG_MS = 7_200_000;
const MANY = 100;
/** A coin that has just landed may not be among the past events yet. */
export const GONE_MS = 4000;

export const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const unhex = (text: string) => Uint8Array.from(text.match(/../g) ?? [], (byte) => parseInt(byte, 16)) as Uint8Array & { readonly length: 32 };
const same = (a: Uint8Array, b: Uint8Array) => hex(a) === hex(b);
/** When a flip began, by the session's clock. */
export const began = ({ at }: Flip) => Number(at / 1_000_000n);
/** Tells a flip from all others. A hash does not: anyone can use one again. */
export const idOf = ({ player, at }: Flip) => `${toBase58(player.address)}-${at}`;
/** As `is_heads` in contract/src/lib.rs. */
export const isHeads = (value: Uint8Array) => value[0]! < 128;

/** As `link` in contract/src/lib.rs. */
export function link(before: Uint8Array, { tag, player, rival, stake, heads }: Flip, value: Uint8Array) {
  const bytes = new Uint8Array(217), numbers = new DataView(bytes.buffer);
  bytes.set(before);
  numbers.setBigUint64(32, tag);
  bytes.set(player.address, 40);
  bytes.set(player.hash, 72);
  if (rival) {
    bytes.set(rival.address, 104);
    bytes.set(rival.hash, 136);
  }
  // Of its 16 bytes the first 8 are none, as there are not that many tokens.
  numbers.setBigUint64(176, stake);
  bytes[184] = Number(heads);
  bytes.set(value, 185);
  return sha256(bytes);
}
const COIN = new TextEncoder().encode("coin");

/** Where the last stake is kept, by coin and player. */
const SENT = "coinflip-sent-";
/** Where the last flip that landed is kept, by player. */
const DONE = "coinflip-done";
const NUMBERS = ["stake", "tag", "at"];
const written = (one: object) => JSON.stringify(one, (_, value) => (typeof value === "bigint" ? String(value) : value instanceof Uint8Array ? `x${hex(value)}` : value));
const read = (kept: string) => JSON.parse(kept, (key, value) => (NUMBERS.includes(key) ? BigInt(value) : typeof value === "string" && value[0] === "x" ? unhex(value.slice(1)) : value));

export class Flipper extends Account {
  #home: string;
  /** By coin, as one can still be in the air at an older one. */
  #secrets = new Map<string, Secrets>();
  /** The newest block that `look` has seen. */
  #block = 0;
  /** Where stakes were kept for coins that are gone with their session. */
  #over = new Set<string>();
  /** The last coin that was in the air at an older one. */
  #flew?: { place: string; flip: Flip; at: number };

  constructor(flyby: Flyby, contracts: { app: string; home: string }) {
    const token = engineAddress(flyby.status.tokens[0]!.engine);
    super(flyby, engineAddress(contracts.app), { name: "coinflip", start: BigInt(START) * TOKEN, spends: [token] });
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
    return app && same(app, this.app) ? one : undefined;
  }
  set done(one) {
    const was = this.done;
    // Of two tabs, the one that did not send it knows less.
    if (one && !one.sent && was?.sent && idOf(was.flip) === idOf(one.flip)) return;
    if (one) localStorage.setItem(this.mine(DONE), written({ ...one, app: this.app }));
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
        // Without an answer it's asked again at the next event, at what this player does next, or after a reload.
        if (await this.isGone(app, e)) this.#over.add(place);
        continue;
      }
      const seat = there.seats.find(({ player }) => same(player, this.address));
      if (seat) return { app, seat: { heads: seat.heads, stake, app } };
      if (there.flip) this.#flew = { place, flip: there.flip, at: Date.now() };
      let isOld = false;
      const landed = there.flip ? undefined : await this.landed(sent, app, () => { isOld = true; });
      if (!landed && this.#flew?.place === place && Date.now() - this.#flew.at < GONE_MS) return { app, flip: this.#flew.flip };
      localStorage.removeItem(place);
      if (landed) return { app, landed };
      if (isOld) return { app, isOld };
    }
  }

  async count() {
    return (await count.view({ ...this.#at, args: undefined })).value ?? undefined;
  }

  #secretsAt(app = this.app) {
    const place = toBase58(app), secrets = this.#secrets.get(place) ?? new Secrets(this.flyby, app, "coinflip");
    this.#secrets.set(place, secrets);
    return secrets;
  }
  /** Reads what the proof of the next flip has to know from before it. */
  readKey = () => this.#secretsAt().readKey();

  /** What to keep of a stake before it is sent, with the hash of a new secret. */
  async note(heads: boolean, stake: bigint): Promise<Sent> {
    return { heads, stake, hash: hex(await this.#secretsAt().make()), block: this.#block, since: Date.now() };
  }

  /** `waits` leaves the stake for a person if nobody is there with the same on the other side. */
  async flip({ heads, stake, hash }: Sent, waits = false) {
    await this.#paid(flip.invocation(this.app, gas(), { heads, stake, hash: unhex(hash), waits }), flip);
  }

  /** Waits for the operator's part of the number and opens this player's secret, without which the coin can't land. */
  open = ({ tag }: Flip, app = this.app) => this.#secretsAt(app).open(tag, (...call) => this.#paid(...call));

  async leave({ heads, stake, app = this.app }: Waiting) {
    await this.#paid(leave.invocation(app, gas(), { heads, stake }), leave);
  }

  /** Sees to the end of a coin that didn't land in time, if that is so. */
  async giveBack(flip: Flip, app = this.app) {
    if (Date.now() <= (await lostAt(this.flyby, app, flip)) + SPARE_MS) return;
    await this.#paid(giveBack.invocation(app, gas(), { player: flip.player.address }), giveBack);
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

  /** The hash in it that is said to be this player's. */
  hashIn = ({ player, rival }: Flip) => hex(same(player.address, this.address) ? player.hash : rival!.hash);

  /** Whether this player got both stakes. Nothing if each side got its own back. */
  hasWon = ({ flip, won }: Landed) => (won === null ? undefined : won === same(flip.player.address, this.address));

  /** Who has the other side, and nobody if it is the bank. */
  other({ player, rival }: Flip) {
    const other = same(player.address, this.address) ? rival : player;
    return other && toBase58(other.address);
  }

  /** How this player's flip ended, for a page that did not hear of it: this one, or the one that a stake went on. `old` is called if
   * the session may have let go of that. */
  async landed(one: Sent | Flip, app = this.app, old = () => {}): Promise<Landed | undefined> {
    let oldest = undefined as bigint | undefined;
    const isKnown = "player" in one;
    const is = ({ flip }: Landed) => (isKnown ? idOf(flip) === idOf(one) : this.isMine(flip) && this.hashIn(flip) === one.hash);
    const all = await past(this.flyby.client, [LandEvent.filter({ addresses: [app] })], (e, block) => {
      const landed = LandEvent.decode(e)?.fields;
      return landed && { ...landed, block };
    }, (seen) => {
      if (seen.some(is)) return true;
      if (!isKnown) return seen.at(-1)!.block < one.block;
      // Few coins are in the air for longer, as after the session was away. So where all began long before this one, it isn't further back.
      return seen.length >= MANY && seen.slice(-MANY).every(({ flip }) => began(flip) < began(one) - LONG_MS);
    }, undefined, undefined, undefined, (block) => { oldest = block; });
    const found = all.find(is);
    if (!found && oldest !== undefined && (isKnown ? began(one) < await beganAt(this.flyby.client, oldest) : one.block < oldest)) old();
    return found;
  }

  /** The number behind a flip, and what it `is`: wrong also if it lands on the other side, or if the flip is not the one that
   * this browser `sent`. */
  async proof({ flip, heads }: Pick<Landed, "flip" | "heads">, sent: Pick<Sent, "hash" | "heads" | "stake">) {
    const found = await this.#secretsAt().check(flip.tag, sent.hash);
    if (!found) throw new Told("The session has no number for this flip, so it can't be checked.");
    const isIts = this.hashIn(flip) === sent.hash && this.side(flip) === sent.heads && flip.stake === sent.stake && isHeads(found.number) === heads;
    return { ...found, is: isIts ? found.is : "wrong" as const, value: hex(found.number) };
  }

  /** Whether the hash that Stellar has of all flips takes in this one, with the number it landed by: works it out again, from
   * this one to the last that Stellar was told of. Nothing if Stellar was not told of it yet, and without `isRight` if the
   * session's events do not reach as far as Stellar. */
  async onStellar({ flip }: Pick<Landed, "flip">, value: string): Promise<{ number: bigint; flips: bigint; hash?: string; isRight?: boolean } | undefined> {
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
