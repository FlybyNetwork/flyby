import { vouches } from "./index-price.ts";
import type { PriceSource } from "./prices.ts";

const CHECK_MS = 60_000;
/** After so many checks, a day, what still goes wrong is told of again. */
const AGAIN = 1440;
/** A quiet market leaves gaps of up to a second. Those are nothing to tell. */
const AWAY_MS = 10_000;

/** Says when prices stop on their way to an app, and when they are back. */
export function startAlarm(log: (event: { kind: string; why: string }) => void, onError: (error: unknown) => void) {
  const timers: NodeJS.Timeout[] = [];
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
    /** A price that the contract refuses is no error to who posts it. `newest` reads when its last one is from. */
    taken(name: string, source: PriceSource, newest: () => Promise<number | undefined>) {
      let taken = true;
      const read = async () => {
        if (!source.latest()) return;
        const at = await newest();
        const now = at !== undefined && Date.now() - at < CHECK_MS;
        if (now !== taken) log({ kind: now ? "note" : "warning", why: `The contract for ${name} ${now ? "takes prices again" : "has taken no price for a minute"}` });
        taken = now;
      };
      timers.push(setInterval(() => void read().catch(onError), CHECK_MS));
    },
    /** Says when something is `wrong`, once a day, and when it no longer is. With a count of how much is, also when that gets to 10, 100 and so on. */
    going(wrong: () => string | undefined, back: string, count = () => 1) {
      let [told, since] = [0, 0];
      const look = async () => {
        const why = wrong();
        const size = why ? String(count()).length : 0;
        if (!why) {
          if (told) log({ kind: "note", why: back });
          told = 0;
        } else if (size > told || ++since >= AGAIN) {
          log({ kind: "warning", why });
          [told, since] = [size, 0];
        }
      };
      timers.push(setInterval(() => void look().catch(onError), CHECK_MS));
    },
    stop: () => timers.forEach((timer) => clearInterval(timer)),
  };
}
