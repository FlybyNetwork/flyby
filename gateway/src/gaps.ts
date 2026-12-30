import { type PriceSource, SILENT_MS, SLOW_MS } from "./prices.ts";
import type { Pace } from "./pace.ts";

const LOOK_MS = 500;
/** Two prices this far apart have none missing between them, whatever came in between. */
const HOP_MS = SILENT_MS - 100;
/** The source is asked at each block, so if nobody asked for this much longer, the gateway itself stood still. */
const STILL_MS = 100;
/** From one price in a block to the next it is rarely longer than this. */
const LAND_MS = 300;

/** Tells of each time that a feed got no price for more than half a second, and why. Tapline takes no taps then. `first` gives the time of the
 * first price that landed at a time or later, in milliseconds. Nothing is told of a session at rest, or with blocks far apart. */
export function tellGaps(
  name: string,
  source: PriceSource,
  first: (at: number) => Promise<number | undefined>,
  pace: Pick<Pace, "blockMs" | "resting">,
  log: (event: { kind: string; why: string }) => void,
) {
  /** Spans in which the source was asked again and again, and always had a price or never. */
  let spans: { from: number; to: number; why?: string }[] = [];
  let last: number | undefined;
  let isBusy = false;
  const isStill = (ms: number) => Math.abs(ms) >= STILL_MS + pace.blockMs();
  const latest = () => {
    const now = source.latest(), at = Date.now(), span = spans.at(-1);
    const why = now ? undefined : (source.why?.() ?? "it doesn't say why");
    if (span && why === span.why && !isStill(at - span.to)) span.to = at;
    else spans.push({ from: at, to: at, why });
    return now;
  };
  const tell = (from: number, to: number) => {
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
    const why = [
      ...(none ? [`its source had none for ${none} ms (${[...whys].join("; ")})`] : []),
      ...(still ? [`the gateway stood still for ${still} ms`] : []),
      ...(to - from - none - still > LAND_MS ? ["what was sent landed late or was refused"] : []),
    ];
    log({ kind: "note", why: `${name} got no price for ${to - from} ms from ${new Date(from).toISOString()}: ${why.join(", and ")}` });
  };
  const look = async () => {
    if (pace.resting() || pace.blockMs() >= SLOW_MS) {
      last = undefined;
      spans = spans.slice(-1);
      return;
    }
    last ??= Date.now();
    for (let next; (next = await first(last + HOP_MS)) !== undefined; last = next) {
      if (next - last <= SILENT_MS) continue;
      next = (await first(last + 1))!;
      if (next - last > SILENT_MS) tell(last, next);
    }
    spans = spans.filter(({ to }, i) => to >= last! || i === spans.length - 1);
  };
  // A look that fails loses nothing, as the next one goes on from the same price, and the alarm tells of a feed that can't be read.
  const looking = setInterval(() => {
    if (isBusy) return;
    isBusy = true;
    void look().catch(() => {}).finally(() => (isBusy = false));
  }, LOOK_MS);
  return { source: { ...source, latest }, stop: () => clearInterval(looking) };
}
