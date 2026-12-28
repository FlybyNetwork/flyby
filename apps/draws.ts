// What a page can say of a random value. It follows from the operator's key and the request: app, tag, count and seed. With one
// key and seed another count gives another value, so a page has to know tag and count before its seed goes out.

import { checkRandom } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_random.ts";

const { RandomRequestEvent } = flyby_engine.v0_1;
type Event = Parameters<typeof RandomRequestEvent.decode>[0];
type Asked = Parameters<typeof checkRandom>[0];
type Answered = Parameters<typeof checkRandom>[1];

/** What the random contract knows a request by, beside its app and its seed. */
export interface Slot {
  tag: bigint;
  count: bigint;
}

/** After this long without an answer the next try may ask. */
const AHEAD_MS = 5000;
/** A read that failed is tried once more after this long. */
const AGAIN_MS = 2000;
/** And after that a refresh of the page leaves it alone for this long. */
const REST_MS = 30_000;
/** For a call that is only tried: the real one must not be known yet. */
export const NO_SEED = new Uint8Array(32) as Asked["fields"]["seed"];

/** What the request of a call would be known by. `tried` has the session run the call without keeping it, with `NO_SEED`. Nothing
 * if there is no answer. */
export async function nextRequest(tried: (signal: AbortSignal) => Promise<{ events: readonly Event[] }>): Promise<Slot | undefined> {
  try {
    const { events } = await tried(AbortSignal.timeout(AHEAD_MS));
    const [ask] = events.flatMap((e) => RandomRequestEvent.decode(e)?.fields ?? []);
    return ask && { tag: ask.tag, count: ask.count };
  } catch (e) {
    console.warn(e);
  }
}

/** What the player's next request will be known by, read before they press: a press takes what is there and waits for nothing. */
export class Ahead {
  #tried;
  #slot?: Slot;
  #isReading = false;
  #failed = -Infinity;
  /** Counts what makes an earlier read out of date. */
  #turn = 0;
  constructor(tried: Parameters<typeof nextRequest>[0]) {
    this.#tried = tried;
  }

  /** Whether it is there, or on its way. */
  get isRead() { return !!this.#slot || this.#isReading; }

  /** To call as soon as another request can be made. */
  async read(isAgain = false) {
    const mine = this.know(undefined);
    this.#isReading = true;
    const slot = await nextRequest(this.#tried);
    if (mine !== this.#turn) return;
    [this.#slot, this.#isReading] = [slot, false];
    if (slot) return;
    this.#failed = performance.now();
    if (!isAgain) setTimeout(() => mine === this.#turn && void this.read(true), AGAIN_MS);
  }

  /** To call at each refresh of the page. `isNew` if a read can work since this one that could not before. */
  refresh(isNew: boolean) {
    if (!this.isRead && (isNew || performance.now() - this.#failed > REST_MS)) void this.read();
  }

  /** For one that is known without a read. */
  know(slot: Slot | undefined) {
    [this.#slot, this.#isReading] = [slot, false];
    return ++this.#turn;
  }

  /** It is good for one request. */
  take() {
    const slot = this.#slot;
    this.know(undefined);
    return slot;
  }
}

/** Only `same` leaves no other value. In the next four it fits the key and the seed, but somebody else had a part in the seed, the
 * request has another tag or another count than this browser knew of, or it knew of none. */
export type Draw = "same" | "shared" | "tag" | "count" | "unread" | "wrong";

/** Checks a value of this `app` with the `key` and the `slot` as they were read before the seed was sent. */
export async function checkDraw(asked: Asked, answered: Answered, { app, key, slot, isShared }: { app: Uint8Array; key: Uint8Array; slot?: Slot; isShared?: boolean }): Promise<Draw> {
  if (asked.topics.app.some((byte, i) => byte !== app[i]) || !(await checkRandom(asked, answered, key))) return "wrong";
  if (isShared) return "shared";
  if (!slot) return "unread";
  if (slot.tag !== asked.fields.tag) return "tag";
  return slot.count === asked.fields.count ? "same" : "count";
}

/** What to say of it, and how the panel looks. `it` is what was drawn, and `times` what the player did for it. */
export function sayDraw(draw: Draw, it: string, times: "flips" | "rolls") {
  const fits = "The number fits the seed and the operator's key";
  const text = {
    same: `${it} checks out. The seed, the operator's key and your count of ${times} could give no other number. Your browser worked it out just now.`,
    shared: "The number fits the operator's key, both players' seeds and the count that the session gave. But the operator could have been the other player and picked that seed, so your browser can't rule out another number.",
    tag: `${fits}. But the session asked for it under another tag than your browser expected. So your browser can't rule out another number.`,
    count: `${fits}. But your count of ${times} was another one than your browser got beforehand, as when you also play in another tab. So your browser can't rule out another number.`,
    unread: `${fits}. It also depends on your count of ${times}, and your browser didn't get that beforehand. So it can't rule out another number.`,
    wrong: `${it} does not check out. It isn't what your browser sent, or the seed and the operator's key do not give this number.`,
  }[draw];
  return [text, draw === "same" ? "right" : draw === "wrong" ? "wrong" : "part"] as const;
}
