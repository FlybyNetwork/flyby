// Bitcoin's price for the site's own boards: from the session's feed when one is
// running, else from a recording. It never sends a transaction.

import { clockGap } from "../../clock.ts";
import { COLUMN, outcome, PAIRS, remember } from "./market.ts";
import { LOOKS, type Market } from "./odds.ts";

/** Prices are kept as the feed posts them, with 8 decimals. */
export const UNIT = 100_000_000;
const PATIENCE = 3;
const WARM_UP = 60;
/** Seconds to either side in which a price will do for one that is missing. */
const NEAR = 5;
/** What a page asks the contract for when it needs the hour before it was opened: the range of each
 * piece, so many seconds long. The last minutes in finer ones. */
const PIECES: number[] = [...Array(11).fill(30), ...Array(28).fill(120)];
/** A live price older than this is not live any more. */
const SILENT_MS = 3000;
const GATEWAY = import.meta.env?.VITE_GATEWAY ?? "http://127.0.0.1:8787";

/** The averages and one-second bars the feed contract keeps; see `engine/feed`. */
export class Book {
  price = 0;
  at = 0;
  since = 0;
  fast = 0;
  slow = 0;
  private bars = new Map<number, { low: number; high: number; close?: number }>();

  push(price: number, at: number) {
    const second = Math.floor(at / 1000);
    const before = Math.floor(this.at / 1000);
    if (!this.at || second - before > PATIENCE) {
      Object.assign(this, { since: second, fast: 0, slow: 0 });
    } else if (second > before) this.close(before);
    const carried = second - before <= 1 ? this.price : price;
    const bar = this.bars.get(second);
    this.bars.set(second, {
      low: Math.min(price, carried, bar?.low ?? price),
      high: Math.max(price, carried, bar?.high ?? price),
      close: price,
    });
    this.bars.delete(second - 3700);
    this.price = price;
    this.at = at;
  }

  private close(second: number) {
    const past = this.bars.get(second - 5);
    const seen = second - this.since - 4;
    if (past?.close === undefined || seen <= 0) return;
    const size = Math.abs(this.price - past.close);
    this.fast += (size - this.fast) / Math.min(seen, 32);
    this.slow += (size - this.slow) / Math.min(seen, 256);
  }

  /** The range of a piece from before this page listened, which stands for each of its seconds. */
  fill(from: number, seconds: number, low: number, high: number) {
    for (let second = from; second < from + seconds; second++) if (!this.bars.has(second)) this.bars.set(second, { low, high });
  }

  /** What the contract has of a second, of which this page may have heard a part. */
  widen(second: number, low: number, high: number) {
    const bar = this.bars.get(second);
    this.bars.set(second, { ...bar, low: Math.min(low, bar?.low ?? low), high: Math.max(high, bar?.high ?? high) });
  }

  /** The price in the middle of that second, or of those `near` seconds before and after it. */
  middle(second: number, near: number) {
    const bar = this.bars.get(second);
    const bars = bar ? [bar] : [this.bars.get(second - near), this.bars.get(second + near)].filter((b) => !!b);
    if (bars.length) return Math.floor((Math.min(...bars.map((b) => b.low)) + Math.max(...bars.map((b) => b.high))) / 2);
  }

  range(from: number, seconds: number) {
    const bars = Array.from({ length: seconds }, (_, i) => this.bars.get(from + i)).filter((b) => !!b);
    return {
      low: Math.min(...bars.map((b) => b.low)),
      high: Math.max(...bars.map((b) => b.high)),
      complete: bars.length === seconds,
    };
  }
}

export interface Tape {
  /** When the recording began, and its prices: hundredths of a second, cents. */
  from: number;
  points: [number, number][];
}

let tape: Promise<Tape> | undefined;
export const loadTape = () => 
  (tape ??= fetch("/tape.json")
    .then((r) => r.json() as Promise<Tape>)
    .catch((e) => {
      tape = undefined;
      throw e;
    }));

export type Source = "finding" | "live" | "recorded";

export class Prices {
  source: Source = "finding";
  /** The day the recording was made, once it plays. */
  recordedAt = 0;
  readings: { at: number; price: number }[] = [];
  protected live = new Book();
  private replay = new Book();
  private ahead = Number.NEGATIVE_INFINITY;
  private recording?: { tape: Tape; next: number; start: number; from: number };
  private switched: () => void;

  /** `switched` is called when the price starts coming from somewhere else. */
  constructor(switched: () => void) {
    this.switched = switched;
    const connect = () =>
      this.follow().catch(() => {
        void this.play();
        setTimeout(connect, 5000);
      });
    void connect();
    // Long enough for a session that is there, short enough not to leave the board empty.
    setTimeout(() => this.play(), 2500);
  }

  private get book() {
    return this.source === "live" ? this.live : this.replay;
  }

  now() {
    return Date.now() + (this.source === "live" ? this.ahead : 0);
  }

  market(): Market | undefined {
    const { price, at, fast, slow } = this.book;
    if (!price) return;
    // A page that just connected has not heard five seconds yet.
    const second = Math.floor(at / 1000);
    const { low, high } = this.book.range(second - 4, 5);
    const then = LOOKS.map((back) => this.book.middle(second - back, Math.min(NEAR, Math.floor(back / 2))));
    return { price, fast: Math.round(fast), slow: Math.round(slow), low: Math.min(price, low), high: Math.max(price, high), then };
  }

  /** How a tap ended. A miss is certain only once a price from after the column is here. */
  outcome(column: number, low: number, row: number) {
    const { book } = this;
    const end = outcome((from, seconds) => book.range(from, seconds), column, low, row);
    return end === "won" || book.at >= (column + 1) * COLUMN * 1000 ? end : undefined;
  }

  /** Call once a frame. */
  step() {
    const { live } = this;
    const heard = Number.isFinite(this.ahead) && Date.now() + this.ahead - live.at < SILENT_MS;
    const steady = heard && live.at / 1000 >= live.since + WARM_UP;
    if (steady && this.source !== "live") this.use("live");
    if (!heard && this.source === "live") {
      this.recording = undefined;
      this.use("finding");
      void this.play();
    }
    this.playOn();
    const oldest = this.now() - 30_000;
    while (this.readings.length && this.readings[0]!.at < oldest) this.readings.shift();
  }

  private use(source: Source) {
    this.source = source;
    this.readings = [];
    this.switched();
  }

  protected async follow() {
    const [{ openFlyby, engineAddress }, { flyby_engine, FlybyFeed }] = await Promise.all([
      import("@flyby/sdk"),
      import("@flyby/sdk/bindings/flyby_feed.ts"),
    ]);
    const flyby = await openFlyby(GATEWAY);
    const feed = engineAddress(flyby.status.feeds.find(({ name }) => name === PAIRS.btc.feed)!.engine);
    flyby.follow({
      contracts: [feed],
      connected: async () => {
        const { value } = await FlybyFeed.v0_1.quote.view({ client: flyby.client, address: feed, args: undefined });
        if (!value) return;
        const { since, fast, slow, price, at } = value;
        this.restore({ since: Number(since), fast: Number(fast), slow: Number(slow) }, Number(price), Number(at / 1_000_000n));
        // The last seconds are for the page to hear, one by one, but for the newest: nothing is sold without it.
        const now = Number(at / 1_000_000_000n);
        let from = now - 2 * NEAR;
        const pieces = PIECES.values();
        const ask = async (start: number, seconds: number) => {
          const { value } = await FlybyFeed.v0_1.range.view({ client: flyby.client, address: feed, args: { from: BigInt(start), seconds: BigInt(seconds) } });
          if (value) this.live.fill(start, seconds, Number(value.low), Number(value.high));
        };
        // A few at a time, as a session allows one address only so many questions at once.
        await Promise.all([ask(now - 1, 1), ask(now, 1), ...Array.from({ length: 6 }, async () => {
          for (const seconds of pieces) await ask((from -= seconds), seconds);
        })]);
      },
      take: (events) => {
        for (const event of events) {
          const quote = flyby_engine.v0_1.PriceEvent.decode(event);
          if (!quote) continue;
          this.hear(Number(quote.fields.price), Number(quote.fields.at / 1_000_000n));
        }
      },
    });
  }

  /** Takes over what the contract kept while this page was not listening. */
  protected restore(kept: { since: number; fast: number; slow: number }, price: number, at: number) {
    Object.assign(this.live, kept);
    // The next price would otherwise look like the first after a silence.
    if (at > this.live.at) Object.assign(this.live, { price, at });
  }

  protected hear(price: number, at: number) {
    this.ahead = clockGap(this.ahead, at - Date.now());
    this.live.push(price, at);
    if (this.source === "live") remember(this.readings, at, price / UNIT);
  }

  private async play() {
    if (this.source !== "finding" || this.recording) return;
    const tape = await loadTape().catch(() => undefined);
    if (!tape || this.source !== "finding" || this.recording) return;
    this.recordedAt = tape.from;
    this.rewind(tape);
    this.use("recorded");
  }

  /** Starts five minutes in, so the averages have settled as they would live. */
  private rewind(tape: Tape) {
    const from = Date.now() - 300_000;
    this.replay = new Book();
    this.recording = { tape, next: 0, start: from, from };
    // As if it had rested in the hour before.
    const first = tape.points[0]![1] * (UNIT / 100);
    this.replay.fill(Math.floor(from / 1000) - 3600, 3600, first, first);
  }

  private playOn() {
    if (this.source !== "recorded" || !this.recording) return;
    const { tape, start } = this.recording;
    const now = Date.now();
    if (now - start >= tape.points.at(-1)![0] * 10) {
      this.rewind(tape);
      this.use("recorded");
      return;
    }
    // An unchanged price counts again every 100 ms, as the operator posts it.
    for (; this.recording.from <= now; this.recording.from += 50) {
      const { from } = this.recording;
      let moved = false;
      while (this.recording.next < tape.points.length && start + tape.points[this.recording.next]![0] * 10 <= from) {
        this.recording.next++;
        moved = true;
      }
      const point = tape.points[this.recording.next - 1];
      if (!point || (!moved && from - this.replay.at < 100)) continue;
      this.replay.push(point[1] * (UNIT / 100), from);
      if (from > now - 30_000) this.readings.push({ at: from, price: point[1] / 100 });
    }
  }
}
