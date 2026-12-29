// How much each caller may do, and have going on here.

/** The operator's own programs, which run beside the gateway and do not come through its proxy. */
export const OWN = "own";
/** Before the number of a member of the council. No address begins like this. */
export const KNOWN = "member ";
/** Any program on this machine, when no proxy is said to stand before the gateway. */
export const HERE = "here";
export const isKnown = (who: string) => who === OWN || who.startsWith(KNOWN);

/** So many places a range of IPv6 addresses counts as, however many it has: anyone can rent one, and a mobile network has one for many phones. */
export const PLACES = 4;
/** Who holds the address, as anyone can rent a range that shares three parts. */
export const rangeOf = (who: string) => (who.includes(".") ? who : who.split(":").slice(0, 3).join(":"));

/** What an event of one of the session's own contracts counts as beside its bytes. An entry may come with it, which nobody pays for, and all
 * entries share one memory: at this price one address, or one app, needs days to fill it. */
export const ENTRY = 1000;
/** What a call counts as for what it logged. An event `isOurs` if one of the session's own contracts logged it. */
export const logged = <E extends { topics: { length: number }[]; data: { length: number } }>(events: E[], isOurs: (event: E) => boolean) => ({
  bytes: events.reduce((sum, { topics, data }) => topics.reduce((sum, topic) => sum + topic.length, sum + data.length), 0),
  entries: ENTRY * events.filter(isOurs).length,
});

/** Lets each caller but the operator and its council do `perSecond` things on average and `most` at once,
 * and all who are `HERE` together some `times` as much. What is `done` already leaves nobody more than `mostDebt` behind, and a range of
 * addresses not more than `rangeDebt`. */
export function allowance(perSecond: number, most: number, times = 1, mostDebt = Infinity, rangeDebt = 0) {
  const left = new Map<string, { count: number; at: number; rate: number }>();
  let clearAt = 10_000;
  // By a clock that nobody sets.
  const now = () => performance.now() / 1000;
  /** What is left for the caller, and for its range. */
  const has = (who: string) => [...new Map([[rangeOf(who), PLACES], [who, who === HERE ? times : 1]])].map(([key, rate]) => {
    const { count, at } = left.get(key) ?? { count: most * rate, at: now() };
    return { key, rate, have: Math.min(most * rate, count + (now() - at) * perSecond * rate) };
  });
  /** Takes what it costs, if that much is left, or whatever is left for what is `done` already. The debt is the caller's rather than its range's,
   * as the others there did nothing. With a `share` it may use only that part of its allowance. Gives what sets the
   * cost right, once, when it is known: in one step, or a range whose debt ends would get back more than was taken from it. */
  const hold = (who: string, cost: number, done = false, share = 1): ((real: number) => void) | undefined => {
    if (isKnown(who)) return () => {};
    if (left.size > clearAt) {
      for (const [key, { count, at, rate }] of left) if (count + (now() - at) * perSecond * rate >= most * rate) left.delete(key);
      // Or a crowd that is all here lately would be gone through at each call.
      clearAt = Math.max(10_000, 2 * left.size);
    }
    const all = has(who);
    // With a margin, as a full allowance less the whole share can round to just under what has to stay.
    const yes = done || all.every(({ have, rate }) => have - cost >= most * rate * (1 - share - 1e-9));
    const debt = (key: string) => (key === who ? mostDebt : rangeDebt);
    const taken = new Map<string, number>();
    for (const { key, rate, have } of all) {
      const count = yes ? Math.max(Math.min(have, -debt(key)), have - cost) : have;
      taken.set(key, have - count);
      left.set(key, { count, at: now(), rate });
    }
    if (!yes) return;
    return (real) => {
      for (const { key, rate, have } of has(who)) left.set(key, { count: Math.max(Math.min(have, -debt(key)), have + taken.get(key)! - real), at: now(), rate });
    };
  };
  /** Whether it may, for what it costs. */
  const may = (who: string, cost = 1, done = false, share = 1) => !!hold(who, cost, done, share);
  return Object.assign(may, {
    hold,
    /** How long until it may again. */
    secondsTo: (who: string, cost: number, share = 1) => Math.max(...has(who).map(({ have, rate }) => (cost - have + most * rate * (1 - share)) / (perSecond * rate))),
  });
}

/** Adds up something that each caller has going on. */
export function tally() {
  const counts = new Map<string, number>();
  let total = 0;
  const of = (who: string) => counts.get(who) ?? 0;
  return {
    of,
    /** Whether `most` for one place leaves room for this many `more` of it. */
    fits: (who: string, most: number, more = 1) => of(who) + more <= most && of(rangeOf(who)) + more <= most * PLACES,
    all: () => total,
    add(who: string, count: number) {
      total += count;
      for (const key of new Set([who, rangeOf(who)])) {
        const now = of(key) + count;
        if (now) counts.set(key, now);
        else counts.delete(key);
      }
    },
    /** The place that holds the most, or the largest in a range that holds more than its places together, and how much one place has there. */
    top() {
      const sorted = [...counts].filter(([key]) => !isKnown(key)).map(([key, count]) => ({ key, isRange: key.includes(":") && rangeOf(key) === key, count }));
      const most = (among: typeof sorted) => among.reduce((a, b) => (b.count > a.count ? b : a), { key: "", isRange: false, count: 0 });
      const [one, wide] = [most(sorted.filter((it) => !it.isRange)), most(sorted.filter((it) => it.isRange))];
      const isWide = wide.count / PLACES > one.count;
      return { who: isWide ? most(sorted.filter((it) => !it.isRange && rangeOf(it.key) === wide.key)).key : one.key, share: isWide ? wide.count / PLACES : one.count };
    },
    share: (who: string, more: number) => Math.max(of(who) + more, (of(rangeOf(who)) + more) / PLACES),
  };
}

/** Bytes that wait here, so many at most from each place and from all. When those of all are used up, whoever holds the most loses some of
 * theirs, so that a few places cannot keep everyone else out. The operator and its council always get their share, and keep it. */
export function shelf(each: number, all: number) {
  const bytes = tally();
  const held = new Map<string, Set<{ size: number; lose: () => void }>>();
  return (who: string, drop: () => void) => {
    const end = () => {
      bytes.add(who, -mine.size);
      mine.size = 0;
      const others = held.get(who);
      others?.delete(mine);
      if (!others?.size) held.delete(who);
    };
    const mine = { size: 0, lose: () => (end(), drop()) };
    return {
      end,
      /** Whether there is room for so many more. */
      add(more: number) {
        if (!bytes.fits(who, each, more)) return false;
        // Counted first, as nobody should lose theirs for one who gets no room all the same.
        const gone: { from: string; size: number; lose: () => void }[] = [];
        let isFair = true;
        while (isFair && !isKnown(who) && bytes.all() + more > all) {
          const top = bytes.top();
          const next = [...(held.get(top.who) ?? [])][gone.filter(({ from }) => from === top.who).length];
          isFair = !!next && top.share > bytes.share(who, more);
          if (!isFair) break;
          gone.push({ from: top.who, size: next!.size, lose: next!.lose });
          bytes.add(top.who, -next!.size);
        }
        for (const { from, size } of gone) bytes.add(from, size);
        if (!isFair) return false;
        for (const { lose } of gone) lose();
        bytes.add(who, more);
        mine.size += more;
        held.set(who, (held.get(who) ?? new Set()).add(mine));
        return true;
      },
    };
  };
}
