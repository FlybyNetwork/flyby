import { vouches } from "./index-price.ts";
import type { PriceSource } from "./prices.ts";

const CHECK_MS = 60_000;
/** A quiet market leaves gaps of up to a second. Those are nothing to tell. */
const AWAY_MS = 10_000;

/** Says when prices stop on their way to an app, and when they are back. */
export function startAlarm(log: (event: { kind: string; why: string }) => void, onError: (error: unknown) => void) {
  const timers: NodeJS.Timeout[] = [];
  const noPrice = new Set<string>();
  return {
    /** Says when a source goes silent or doubts itself, and when it is sound again. */
    noticed(name: string, source: PriceSource, gone = "without one of its second sources, as that is silent or warns of its own price", back = "checked against a sound second source again") {
      let there = true;
      let heard = Date.now();
      timers.push(setInterval(() => {
        if (vouches(source)) heard = Date.now();
        const now = Date.now() - heard < AWAY_MS;
        if (now !== there) log({ kind: now ? "note" : "warning", why: `${name} is ${now ? back : gone}` });
        there = now;
      }, 1000));
      return source;
    },
    /** The contracts with no price from the last minute, whatever the reason. */
    noPrice: () => [...noPrice],
    /** A price that the contract refuses is no error to who posts it. `newest` reads when its last one is from. */
    taken(name: string, source: PriceSource, newest: () => Promise<number | undefined>) {
      let taken = true, answered = Date.now();
      const read = async () => {
        const at = await newest().catch((e) => {
          // Once can be a hiccup. After that there's no telling whether it has one.
          if (Date.now() - answered > 1.5 * CHECK_MS) noPrice.add(name);
          throw e;
        });
        answered = Date.now();
        const now = at !== undefined && Date.now() - at < CHECK_MS;
        noPrice[now ? "delete" : "add"](name);
        if (!source.latest()) return;
        if (now !== taken) log({ kind: now ? "note" : "warning", why: `The contract for ${name} ${now ? "takes prices again" : "has taken no price for a minute"}` });
        taken = now;
      };
      timers.push(setInterval(() => void read().catch(onError), CHECK_MS));
    },
    /** Says when something is `wrong`, once, and when it no longer is. */
    going(wrong: () => string | undefined, back: string) {
      let was = false;
      const look = async () => {
        const why = wrong();
        if (!!why !== was) log(why ? { kind: "warning", why } : { kind: "note", why: back });
        was = !!why;
      };
      timers.push(setInterval(() => void look().catch(onError), CHECK_MS));
    },
    stop: () => timers.forEach((timer) => clearInterval(timer)),
  };
}
