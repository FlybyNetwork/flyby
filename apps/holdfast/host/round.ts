// Computer players play one whole round, and what the contract said to their calls is counted.

import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { engineAddress, type Flyby, refusal } from "@flyby/sdk";
import { defaultName } from "../../default-name.ts";
import { play } from "../page/bots/play.ts";
import { landed } from "../page/src/link/kept.ts";
import { best, KILLS, Shooter } from "../src/game.ts";

const SCORES_MS = 15_000;
/** With so much of it left a round counts as a whole one: a new arena's first begins before anybody can be there. */
const WHOLE_MS = 300_000;
/** It is said that nothing was taken for so long, and later it is the end. A bot that was turned away asks again after a minute. */
const QUIET_MS = 15_000;
const SILENT_MS = 75_000;
/** The bots end a round whose time is up, as soon as they are there. */
const LATE_MS = 60_000;

export interface Tally { taken: number; refused: Map<string, number> }
const none = () => ({ steps: { taken: 0, refused: new Map() } as Tally, shots: { taken: 0, refused: new Map() } as Tally, unanswered: 0 });

export const clock = (ms: number) => {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

type Scores = { name: string; kills: number }[];
const listed = (scores: Scores) => scores.map((f) => `${defaultName(f.name)}: ${f.kills}`).join(", ");

/** Why the contract refuses a call, by the name of its error. */
const WHY = {
  steps: { BadStep: "went further than a player can, or through something solid", Down: "came from a player who had just been killed", RoundOver: "came after the round was over" },
  shots: { BadStep: "came from a place the player couldn't have reached", Down: "came from a player who had just been killed", NotReady: "came faster than the gun fires, or while it was empty or reloading", RoundOver: "came after the round was over" },
} as Record<"steps" | "shots", Record<string, string>>;
const number = (n: number) => n.toLocaleString("en-GB");
function checked(what: "steps" | "shots", { taken, refused }: Tally) {
  const all = [...refused].sort(([, a], [, b]) => b - a), sum = all.reduce((n, [, one]) => n + one, 0);
  return [`The contract checked ${number(taken + sum)} ${what} and refused ${number(sum)}${sum ? ":" : "."}`, ...all.map(([why, n]) => `  ${number(n)} ${WHY[what][why] ?? why}`)];
}

/** Who won, and what the contract said to everyone's calls. */
export const summary = ({ winner, said, scores }: Awaited<ReturnType<typeof playRound>>) => [
  listed(scores), "", `${defaultName(winner)} won.`, ...checked("steps", said.steps), ...checked("shots", said.shots),
  ...(said.steps.refused.size || said.shots.refused.size ? ["A refused step or shot changes nothing in the match."] : []),
  ...(said.unanswered ? [`${number(said.unanswered)} more got no answer in time.`] : []),
].join("\n");

/** The transaction that brought the winner's newest win to Stellar. */
export async function winOnStellar(flyby: Flyby, app: string, home: string, name: string) {
  for (let tries = 0; tries < 3; tries++) {
    const wins = await best(flyby, engineAddress(app)).then(({ winners }) => winners.find((one) => one.name === name)?.wins, () => undefined);
    const tx = wins && (await landed(flyby, home, { name, wins }, () => false));
    if (tx) return tx;
    await sleep(1000);
  }
}

/** Whether this process is the only one that has the bots, whose id the file keeps. One that was killed has them no more. */
export function hold(file: string) {
  try {
    writeFileSync(file, String(process.pid), { flag: "wx" });
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  try {
    process.kill(parseInt(readFileSync(file, "utf8")), 0);
    return false;
  } catch {
    writeFileSync(file, String(process.pid));
    return true;
  }
}

/** Until somebody wins a round that began with them there. `say` is told how it goes. */
export async function playRound(flyby: Flyby, app: string, keys: string[], say: (line: string) => void) {
  let said = none(),
    /** The round that is on, once the bots are there, and whether it is the one to play. */
    on = 0,
    counts = false,
    due = 0,
    taken = performance.now(),
    why: string | undefined,
    isTold = false;
  class Counted extends Shooter {
    override step(...args: Parameters<Shooter["step"]>) {
      return this.#count("steps", super.step(...args));
    }
    override fire(...args: Parameters<Shooter["fire"]>) {
      return this.#count("shots", super.fire(...args));
    }
    async #count<T>(kind: "steps" | "shots", call: Promise<T>) {
      const mine = said;
      try {
        const value = await call;
        mine[kind].taken++;
        [taken, why, isTold] = [performance.now(), undefined, false];
        return value;
      } catch (e) {
        const { message } = e as Error;
        if (refusal(e)) mine[kind].refused.set(message, (mine[kind].refused.get(message) ?? 0) + 1);
        else mine.unanswered++;
        throw e;
      }
    }
  }
  const ended = Promise.withResolvers<{ winner: string; said: typeof said; scores: Scores }>();
  const begin = () => {
    const { number, ends } = match.round, now = match.now(), left = ends - now;
    due = Math.max(ends, now) + LATE_MS;
    [on, said] = [number, none()];
    counts = !match.contested() && left >= WHOLE_MS;
    say(counts ? `They play until one has ${KILLS} kills, for six minutes at most.` : `An earlier round is still open${left > 0 ? `, for ${clock(left)} more at most` : ""}. The one after it counts.`);
  };
  const { match, stop } = await play(flyby, app, keys.map((key) => new Counted(flyby, app, Buffer.from(key, "hex"))), (event) => void (why = event.why === "WrongRoom" ? "the session is closing" : String(event.why)), { isAlone: true, difficulty: 1 }, {
    round: (winner, _block, played) => {
      if (!on) return;
      if (counts && winner) {
        on = 0;
        return ended.resolve({ winner, said, scores: match.scores() });
      }
      if (counts) say(`Nobody won: ${played ? "two were level at the top" : "nobody had a kill"}. They play another round.`);
      begin();
    },
    // Of a round that ended while the line was down there is no news.
    connected: () => {
      if (!on || match.round.number === on) return;
      if (counts) say("The connection was lost while the round ended, so this can't tell who won. They play another round.");
      begin();
    },
  });
  begin();
  const telling = setInterval(() => say(`${clock(match.now() - match.round.starts)}  ${listed(match.scores())}`), SCORES_MS);
  const watching = setInterval(() => {
    const quiet = performance.now() - taken;
    if (why && quiet > SILENT_MS) ended.reject(new Error(`The match can't go on: ${why}`));
    else if (match.now() > due) ended.reject(new Error("The session did not end the round when its time was up."));
    else if (why && quiet > QUIET_MS && !isTold) {
      isTold = true;
      say(`The bots can't get on: ${why}. They try again for a minute.`);
    }
  }, 1000);
  try {
    return await ended.promise;
  } finally {
    clearInterval(telling);
    clearInterval(watching);
    stop();
    on = 0;
    // Calls on their way still get their answers.
    await sleep(1000);
  }
}
