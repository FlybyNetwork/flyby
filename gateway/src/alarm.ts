import { vouches } from "./index-price.ts";
import { type PriceSource, since } from "./prices.ts";

const CHECK_MS = 60_000;
/** After so many checks, a day, what still goes wrong is told of again. */
const AGAIN = 1440;
/** Whether to say it now: when it changes, and once a day while it stays wrong. */
export function changes() {
  let was = true, told = 0;
  return (isFine: boolean) => {
    if (isFine === was && (isFine || performance.now() < told + AGAIN * CHECK_MS)) return false;
    [was, told] = [isFine, performance.now()];
    return true;
  };
}
/** A quiet market leaves gaps of up to a second. Those are nothing to tell. */
const AWAY_MS = 10_000;

/** Says when prices stop on their way to an app, and when they are back. */
export function startAlarm(log: (event: { kind: string; why: string }) => void, onError: (error: unknown) => void) {
  const timers: NodeJS.Timeout[] = [];
  return {
    /** Says when a source goes silent or doubts itself, again each day, and when it is sound again. */
    noticed(name: string, source: PriceSource, gone = "without one of its second sources, as that is silent or warns of its own price", back = "checked against a sound second source again") {
      const isNews = changes();
      let heard = performance.now();
      timers.push(setInterval(() => {
        if (vouches(source)) heard = performance.now();
        const now = performance.now() - heard < AWAY_MS;
        if (isNews(now)) log({ kind: now ? "note" : "warning", why: `${name} is ${now ? back : gone}` });
      }, 1000));
      return source;
    },
    /** A price that the contract refuses is no error to who posts it. `newest` reads when its last one is from. */
    taken(name: string, source: PriceSource, newest: () => Promise<number | undefined>) {
      const isNews = changes();
      const read = async () => {
        if (!source.latest()) return;
        const at = await newest();
        const now = at !== undefined && since(at) < CHECK_MS;
        if (isNews(now)) log({ kind: now ? "note" : "warning", why: `The contract for ${name} ${now ? "takes prices again" : "has taken no price for a minute"}` });
      };
      timers.push(setInterval(() => void read().catch(onError), CHECK_MS));
    },
    /** Says when something is `wrong`, once a day, and when it no longer is. With a count of how much is, also when that gets to 10, 100 and
     * so on, and if it's wrong with somebody, another `who` is news. */
    going(wrong: () => string | undefined, back: string, count = () => 1, who = () => "") {
      let [told, since, was] = [0, 0, ""];
      const look = async () => {
        const why = wrong();
        const size = why ? String(count()).length : 0;
        const now = why ? who() : "";
        if (!why) {
          if (told) log({ kind: "note", why: back });
          told = 0;
        } else if (size > told || now !== was || ++since >= AGAIN) {
          log({ kind: "warning", why });
          [told, since] = [size, 0];
        }
        was = now;
      };
      timers.push(setInterval(() => void look().catch(onError), CHECK_MS));
    },
    stop: () => timers.forEach((timer) => clearInterval(timer)),
  };
}
