// Secrets that this browser sent the hash of. The operator gives its part of the number without knowing them, and then they are
// opened. Kept in the browser until then, as whoever loses one loses what it was for.

import { checkSealed, engineAddress, type Flyby, gas, oldestKept, openedNumber, putSecret, randomKeyOf, randomSecret, type run, secretHash } from "@flyby/sdk";
import { FlybyRandom, flyby_engine } from "@flyby/sdk/bindings/flyby_random.ts";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { Told } from "./money.ts";
import { past } from "./past.ts";

const { sealed, open } = FlybyRandom.v0_1;
const { RandomEvent, RandomOpenEvent, RandomRequestEvent, RandomSealEvent } = flyby_engine.v0_1;

/** The answer is looked for this often: at first, and after `SLOW_MS`. */
const LOOK_MS = 15;
const SLOW_LOOK_MS = 500;
const SLOW_MS = 3000;
/** Calls that open one, before it is left to the player's next look. */
const OPEN_TRIES = 5;
/** A session that hasn't answered a call by then gets the secret over Stellar, where everybody can see that it was in time. */
const PUT_MS = 8000;
/** Longer than any app leaves for opening one. */
const KEPT_MS = 8 * 86_400_000;

const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
const unhex = (text: string) => Uint8Array.from(text.match(/../g) ?? [], (byte) => parseInt(byte, 16)) as Uint8Array & { readonly length: 32 };

interface Kept {
  secret: string;
  since: number;
  /** The operator's key, as Stellar had it before the hash was sent. */
  key?: string;
  /** The operator's part, as it was before this browser opened its secret. */
  part?: string;
  /** Whether the session has it. */
  isIn?: boolean;
  /** The payment that takes it to Stellar, signed, and whether Stellar has it. */
  sending?: string;
  isPut?: boolean;
}

/** What a number came from. Only `same` leaves no other one: `unread` if this browser had not noted the operator's part before it
 * opened its secret, or did not get the operator's key from Stellar. */
export type Draw = "same" | "unread" | "wrong";

/** Secrets on their way to Stellar from this page. */
const putting = new Map<string, Promise<void>>();

export class Secrets {
  #flyby;
  #app;
  #random;
  #place;
  #key?: Uint8Array;
  #opening = new Map<bigint, { now: Promise<void>; next?: Promise<void> }>();
  /** By hash. Only that the session has the secret stops one. */
  #late = new Map<string, ReturnType<typeof setTimeout>>();

  /** `name` is the app's, for what is kept in the browser. */
  constructor(flyby: Flyby, app: ContractAddress, name: string) {
    this.#flyby = flyby;
    this.#app = app;
    this.#random = engineAddress(flyby.status.random);
    this.#place = `${name}-secret-`;
    for (const place of Object.keys(localStorage)) {
      if (!place.startsWith(this.#place)) continue;
      const { since, part } = JSON.parse(localStorage.getItem(place)!) as Kept;
      if (!(Date.now() - since < KEPT_MS)) localStorage.removeItem(place);
      // The page was closed while one was on its way.
      else if (part) this.#putLater(place.slice(this.#place.length));
    }
  }

  #kept(hash: string): Kept | undefined {
    const kept = localStorage.getItem(this.#place + hash);
    return kept ? JSON.parse(kept) : undefined;
  }
  #keep = (hash: string, one: Kept) => localStorage.setItem(this.#place + hash, JSON.stringify(one));
  /** Adds to what is kept now, as another tab may have done meanwhile. */
  #note(hash: string, more: Partial<Kept>) {
    const kept = this.#kept(hash);
    if (kept) this.#keep(hash, { ...kept, ...more });
  }

  /** Reads the key that the operator has on Stellar, to call before anything is asked for. One that is read later proves less. */
  async readKey() {
    try {
      this.#key ??= (await randomKeyOf(this.#flyby.status))?.key;
    } catch (e) {
      console.warn(e);
    }
  }

  /** What to send the hash of. It is kept before its hash goes anywhere. */
  async make() {
    const { secret, hash } = await randomSecret();
    this.#keep(hex(hash), { secret: hex(secret), since: Date.now(), key: this.#key && hex(this.#key) });
    return hash;
  }

  forget = (hash: string) => localStorage.removeItem(this.#place + hash);

  /** Waits for the operator's part of the request with this tag and opens this browser's secret in it, by a call of this player's.
   * Done once it is open, or the request is over. Throws if the session doesn't take it. */
  open(tag: bigint, call: Call): Promise<void> {
    const opening = this.#opening.get(tag);
    // One on its way may be of the request before, so one more look comes after it.
    if (opening) return opening.next ??= opening.now.catch(() => {}).then(() => this.open(tag, call));
    const now = this.#open(tag, call).finally(() => this.#opening.delete(tag));
    this.#opening.set(tag, { now });
    return now;
  }

  async #open(tag: bigint, call: Call) {
    const began = Date.now();
    /** This browser's secret, once the session may have seen it. */
    let mine: string | undefined, tries = 0;
    const failed = async (e: unknown) => {
      if (!mine) throw e;
      if (++tries >= OPEN_TRIES) {
        await this.#put(mine);
        if (this.#kept(mine)?.isPut) throw new Told("The session hasn't taken your browser's secret so far. It's on Stellar now, where everybody can see that it was in time.", { cause: e });
        throw e;
      }
      await new Promise((done) => setTimeout(done, SLOW_LOOK_MS));
    };
    for (;;) {
      const look = await sealed.view({ client: this.#flyby.client, address: this.#random, args: { app: this.#app, tag } }).catch(failed);
      if (!look) continue;
      const { value } = look;
      if (!value) return;
      const hashes = value.hashes.map(hex);
      hashes.forEach((hash, i) => value.secrets[i] && this.#isIn(hash));
      // With all of them in and no number, somebody put them down and left the app out.
      const isDown = value.secrets.every(Boolean);
      const place = hashes.findIndex((hash, i) => (isDown || !value.secrets[i]) && this.#kept(hash));
      if (place < 0) {
        // This browser's is open, and the number waits for somebody else's.
        if (hashes.some((hash) => this.#kept(hash))) return;
        throw new Told("This browser doesn't have the secret behind this one, so only the browser that sent it can go on.");
      }
      if (!value.answer) {
        await new Promise((done) => setTimeout(done, Date.now() - began > SLOW_MS ? SLOW_LOOK_MS : LOOK_MS));
        continue;
      }
      const hash = hashes[place]!, kept = this.#kept(hash)!;
      if (!isDown) {
        // Noted before the secret goes out, for the check.
        this.#note(hash, { part: hex(value.answer.value), isIn: undefined });
        this.#putLater(hash);
        mine = hash;
      }
      try {
        await call(open.invocation(this.#random, gas(), { app: this.#app, tag, place: BigInt(place), secret: unhex(kept.secret) }), open);
        this.#isIn(hash);
        return;
      } catch (e) {
        // It may have run without an answer, which the next look shows.
        mine = hash;
        await failed(e);
      }
    }
  }

  #isIn(hash: string) {
    clearTimeout(this.#late.get(hash));
    this.#late.delete(hash);
    if (!this.#kept(hash)?.isIn) this.#note(hash, { isIn: true });
  }

  #putLater(hash: string) {
    const kept = this.#kept(hash);
    if (!kept || kept.isIn || kept.isPut || this.#late.has(hash)) return;
    this.#late.set(hash, setTimeout(async () => {
      await this.#put(hash);
      this.#late.delete(hash);
      this.#putLater(hash);
    }, PUT_MS));
  }

  /** Puts a secret on Stellar that the session has not taken. One that was on its way when the page was closed is asked for there. */
  #put(hash: string) {
    const place = this.#place + hash, kept = this.#kept(hash);
    if (!kept || kept.isIn || kept.isPut) return;
    const now = putting.get(place) ?? putSecret(this.#flyby.status, unhex(kept.secret), {
      get: () => this.#kept(hash)?.sending, set: (sending) => this.#note(hash, { sending }),
    }).then(() => this.#note(hash, { isPut: true, sending: undefined }))
      .catch((e) => console.warn("Could not put it on Stellar:", e))
      .finally(() => putting.delete(place));
    putting.set(place, now);
    return now;
  }

  /** What the session's events say of the request that this hash was in, and whether its number `is` the only one it could have.
   * Nothing if it has no number yet. With `since` it looks from that block on. */
  async check(tag: bigint, hash: string, since?: bigint) {
    const kept = this.#kept(hash);
    const about = { addresses: [this.#random], topics: { app: this.#app } };
    let isCut = false, isGone = false;
    const tell = (event: Parameters<typeof RandomEvent.decode>[0], block: bigint) => {
      const one = { block, asked: RandomRequestEvent.decode(event), seal: RandomSealEvent.decode(event), answered: RandomEvent.decode(event), opened: RandomOpenEvent.decode(event) };
      const { fields } = one.asked ?? one.seal ?? one.answered ?? one.opened ?? {};
      return fields?.tag === tag ? { ...one, count: fields.count } : undefined;
    };
    const find = (seen: NonNullable<ReturnType<typeof tell>>[]) => {
      // Anybody can send the same hash in a request of theirs.
      const seal = seen.find(({ seal }) => seal?.fields.hashes.some((one) => hex(one) === hash));
      const its = seen.filter(({ count }) => count === seal?.count);
      return { seal, asked: its.find((one) => one.asked), answered: its.find((one) => one.answered), opens: its.filter((one) => one.opened), last: its.find((one) => one.opened?.fields.value) };
    };
    const filters = [RandomRequestEvent, RandomSealEvent, RandomEvent, RandomOpenEvent].map((kind) => kind.filter(about));
    const look = (from?: bigint) => past(this.#flyby.client, filters, tell, (seen) => {
      const { asked, answered, last } = find(seen);
      return !!asked && !!answered && !!last;
    }, undefined, () => { isCut = true; }, from, () => { isGone = true; });
    const seen = await look(since).catch((e) => {
      if (oldestKept(e) === undefined) throw e;
      isGone = true;
      // It can have come long after `since`.
      return look();
    });
    const { seal, asked, answered, opens, last } = find(seen);
    if (!seal || !asked || !answered || !last) {
      if (isGone && !asked) throw new Told("This one is older than this session keeps, so it can't be checked any more.");
      if (isCut) throw new Told("The page couldn't find this one among so many others, so it can't check it.");
      if (seal) return;
      throw new Told("The session no longer has this one, or never got it, so it can't be checked.");
    }
    const { terms, hashes } = seal.seal!.fields;
    const secrets = hashes.map((_, i) => opens.find(({ opened }) => Number(opened!.fields.place) === i)?.opened!.fields.secret);
    const part = answered.answered!.fields.value, number = last.opened!.fields.value!, { key } = asked.asked!.fields;
    const isRight = async () => {
      if (!secrets.every((secret) => !!secret) || kept?.part !== undefined && kept.part !== hex(part)) return false;
      const hashed = await Promise.all(secrets.map(async (secret) => hex(await secretHash(secret))));
      return hashed.every((one, i) => one === hex(hashes[i]!)) && hex(await openedNumber(part, secrets)) === hex(number)
        && await checkSealed(asked.asked!, { terms, hashes }, answered.answered!, kept?.key ? unhex(kept.key) : key);
    };
    const is: Draw = !(await isRight()) ? "wrong" : kept?.part && kept.key ? "same" : "unread";
    return {
      is, number, part: hex(part), secrets: secrets.map((secret) => hex(secret!)), hashes: hashes.map(hex), key: hex(key),
      asked: asked.block, answered: answered.block, opened: last.block,
    };
  }
}

/** What to say of it, and how the panel looks. `it` is what was drawn. */
export function sayDraw(draw: Draw, it: string) {
  const text = {
    same: `${it} checks out. The operator gave its part before your browser opened its secret, and with the key it has on Stellar it could give no other. Your browser worked it out just now.`,
    unread: "The number fits the secrets and the operator's key. But this browser didn't note the operator's part before the secret was opened, or didn't have the key from Stellar yet. So it can't rule out another number.",
    wrong: `${it} does not check out. It isn't what your browser sent, or the secret and the operator's key do not give this number.`,
  }[draw];
  return [text, draw === "same" ? "right" : draw === "wrong" ? "wrong" : "part"] as const;
}

type Call = (invocation: Parameters<typeof run>[1], method?: Parameters<typeof run>[2], timeoutMs?: number) => Promise<unknown>;
