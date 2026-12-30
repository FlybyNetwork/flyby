import { type PriceSource, SILENT_MS, SLOW_MS } from "./prices.ts";
import type { Pace } from "./pace.ts";

const LOOK_MS = 500;
/** Two prices this far apart have none missing between them, whatever came in between. */
const HOP_MS = SILENT_MS - 100;
/** The source is asked at each block, so if nobody asked for this much longer, the gateway itself stood still. */
const STILL_MS = 100;
/** From one price in a block to the next it is rarely longer than this. */
const LAND_MS = 300;
/** A clock that moves this much against the one that nobody sets was set. */
const JUMP_MS = 100;
/** The feed keeps its last 4,096 prices, seven minutes at ten a second. After this long without one it's asked whether it forgot. */
const FORGETS_MS = 60_000;
/** A session at rest has a price a second, so only a longer time without one began before it. */
const REST_MS = 2000;

/** Tells of each time that a feed got no price for more than half a second, and why. Tapline takes no taps then. `first` gives the time of the
 * first price that landed at a time or later, in milliseconds. That goes by this computer's clock, which can be set, so how long it was is
 * told by the one that nobody sets. Nothing is told of a session at rest, or with blocks far apart. */
export function tellGaps(
  name: string,
  source: PriceSource,
  first: (at: number) => Promise<number | undefined>,
  pace: Pick<Pace, "blockMs" | "resting">,
  log: (event: { kind: string; why: string }) => void,
) {
  /** Spans in which the source was asked again and again, and always had a price or never. By the clock that nobody sets. */
  let spans: { from: number; to: number; why?: string }[] = [];
  /** How far this computer's clock was ahead of that one, and since when: a new one each time it was set. */
  let clocks: { from: number; ahead: number }[] = [];
  /** The last price that was looked at, by both clocks. */
  let last: { at: number; real: number } | undefined;
  let isBusy = false;
  const isStill = (ms: number) => ms >= STILL_MS + pace.blockMs();
  const latest = () => {
    const now = source.latest(), at = performance.now(), span = spans.at(-1), ahead = Date.now() - at, clock = clocks.at(-1);
    if (clock && Math.abs(ahead - clock.ahead) < JUMP_MS) clock.ahead = ahead;
    else clocks.push({ from: span?.to ?? at, ahead });
    const why = now ? undefined : (source.why?.() ?? "it doesn't say why");
    if (span && why === span.why && !isStill(at - span.to)) span.to = at;
    else spans.push({ from: at, to: at, why });
    return now;
  };
  /** The same moment by both clocks. One from before the clock was set back would lie ahead by the clock of now. */
  const known = (at: number) => {
    const now = performance.now() + JUMP_MS;
    const clock = clocks.findLast(({ from, ahead }) => at - ahead >= from - JUMP_MS && at - ahead <= now) ?? clocks.at(-1);
    return { at, real: at - (clock?.ahead ?? Date.now() - performance.now()) };
  };
  const tell = (from: number, to: number, began: number, more = "") => {
    let none = 0, still = 0;
    const whys = new Set<string>();
    spans.forEach((span, i) => {
      const next = spans[i + 1]?.from ?? span.to, until = isStill(next - span.to) ? span.to : next;
      const within = (a: number, b: number) => Math.max(0, Math.min(b, to) - Math.max(a, from));
      still += within(until, next);
      const silent = span.why === undefined ? 0 : within(span.from, until);
      if (silent) whys.add(span.why!);
      none += silent;
    });
    const sets = clocks.flatMap(({ from: at, ahead }, i) => (i && at >= from - JUMP_MS && at <= to ? [Math.round(ahead - clocks[i - 1]!.ahead)] : []));
    const why = [
      ...sets.map((ms) => `this computer's clock was set ${ms > 0 ? "ahead" : "back"} by ${Math.abs(ms)} ms`),
      ...(none ? [`its source had none for ${Math.round(none)} ms (${[...whys].join("; ")})`] : []),
      ...(still ? [`the gateway stood still for ${Math.round(still)} ms`] : []),
      ...(!sets.length && to - from - none - still > LAND_MS ? ["what was sent landed late or was refused"] : []),
    ];
    log({ kind: "note", why: `${name} got no price for ${Math.round(to - from)} ms from ${new Date(began).toISOString()}${more}: ${why.join(", and ")}` });
  };
  const look = async () => {
    const rests = pace.resting() || pace.blockMs() >= SLOW_MS, most = rests ? REST_MS : SILENT_MS;
    if (rests && !last) return;
    last ??= { at: Date.now(), real: performance.now() };
    for (let at; (at = await first(last.at + HOP_MS)) !== undefined; ) {
      let next = known(at);
      if (next.real - last.real > most) {
        const after = await first(last.at + 1);
        // If the feed forgot that one, nobody knows how long it was, and the count starts anew.
        if (after !== undefined) {
          next = known(after);
          if (next.real - last.real > most) tell(last.real, next.real, last.at);
        }
      }
      last = next;
    }
    if (performance.now() - last.real > FORGETS_MS) {
      const newer = await first(Date.now() - LOOK_MS);
      if (newer !== undefined && newer > last.at) {
        // If the first price landed just now, the next look tells of the time before it.
        if ((await first(last.at + HOP_MS)) !== undefined) return;
        last = known(newer);
      }
    }
    if (rests) {
      // Up to the last price itself.
      for (let at; (at = await first(last.at + 1)) !== undefined; ) last = known(at);
      if (performance.now() - last.real > most) tell(last.real, performance.now(), last.at, " until the session came to rest or slowed down");
      last = undefined;
      [spans, clocks] = [spans.slice(-1), clocks.slice(-1)];
      return;
    }
    const { real } = last;
    // The last price was sent some time before it landed.
    spans = spans.filter(({ to }, i) => to >= real - SILENT_MS || i === spans.length - 1);
    clocks = clocks.filter((_, i) => (clocks[i + 1]?.from ?? Infinity) >= real - JUMP_MS);
  };
  // A look that fails loses nothing for minutes, as the next one goes on from the same price, and the alarm tells of a feed that can't be read.
  const looking = setInterval(() => {
    if (isBusy) return;
    isBusy = true;
    void look().catch(() => {}).finally(() => (isBusy = false));
  }, LOOK_MS);
  return { source: { ...source, latest }, stop: () => clearInterval(looking) };
}
