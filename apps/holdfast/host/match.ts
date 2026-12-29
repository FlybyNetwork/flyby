// Eight bots play one round in an arena of their own on your session, and the winner goes to Stellar.
// Usage, with `npm start` running: npm run match [-- --gateway http://127.0.0.1:8787]

import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { engineAddress, openFlyby, openRpc, refusal } from "@flyby/sdk";
import { lateCommits } from "../../commits.ts";
import { defaultName } from "../../default-name.ts";
import { topUp } from "../../saved.ts";
import { play } from "../page/bots/play.ts";
import { KILLS, Shooter } from "../src/game.ts";
import { openArena } from "./arena.ts";
import { startHost } from "./host.ts";

const { values } = parseArgs({
  options: { gateway: { type: "string", default: "http://127.0.0.1:8787" } },
});
const SCORES_MS = 15_000;
/** A round lasts six minutes at most, and ends sooner with enough kills. */
const LONGEST_MS = 480_000;
const COMMIT_MS = 180_000;
const clock = (ms: number) => {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

const flyby = await openFlyby(values.gateway).catch((e) => {
  console.error(`No session answers at ${values.gateway}. Start yours in another terminal, and run this again once it's ready:\n  npm start -- --apps holdfast`);
  console.error(`(${e instanceof Error ? e.message : e})`);
  process.exit(1);
});
const { network } = flyby.status;
const rpc = openRpc(network);
const { sequence: before } = await rpc.getLatestLedger();

console.log("Opening an arena for eight bots. The first time, that deploys two contracts and takes about half a minute.");
const room = fileURLToPath(new URL(`../data/match-${flyby.status.port}.json`, import.meta.url));
const { app, home } = await openArena(room, (report) => startHost(flyby, room, report, true), ({ note }) => note && console.log(note));
await topUp(flyby, engineAddress(app));

/** What the contract said to each kind of call. */
const said = { step: { taken: 0, refused: new Map<string, number>() }, shot: { taken: 0, refused: new Map<string, number>() } };
let unanswered = 0;
class Counted extends Shooter {
  override step(...args: Parameters<Shooter["step"]>) {
    return this.#count(said.step, super.step(...args));
  }
  override fire(...args: Parameters<Shooter["fire"]>) {
    return this.#count(said.shot, super.fire(...args));
  }
  async #count<T>(kind: (typeof said)["step"], call: Promise<T>) {
    try {
      const value = await call;
      kind.taken++;
      return value;
    } catch (e) {
      const why = (e as Error).message;
      if (refusal(e)) kind.refused.set(why, (kind.refused.get(why) ?? 0) + 1);
      else unanswered++;
      throw e;
    }
  }
}
const { bots }: { bots: string[] } = JSON.parse(readFileSync(room, "utf8"));
const players = bots.map((key) => new Counted(flyby, app, Buffer.from(key, "hex")));

let ended = Promise.withResolvers<string | undefined>();
const { match, stop } = await play(flyby, app, players, () => {}, { isAlone: true, difficulty: 1 }, {
  // One that nobody scored in was over before they came.
  round: (winner, _block, played) => played && ended.resolve(winner),
});
const scores = () => match.scores().map((f) => `${defaultName(f.name)}: ${f.kills}`).join(", ");
console.log(`They play until one has ${KILLS} kills, for six minutes at most.\n`);
const start = performance.now();
const telling = setInterval(() => console.log(`${clock(performance.now() - start)}  ${scores()}`), SCORES_MS);
let winner: string | undefined;
while (!(winner = await Promise.race([ended.promise, sleep(LONGEST_MS).then(() => { throw new Error("The round did not end"); })]))) {
  ended = Promise.withResolvers();
  console.log(`${clock(performance.now() - start)}  Time is up with two level at the top, so nobody won. They play another round.`);
}
clearInterval(telling);
stop();
// Calls on their way still get their answers.
await sleep(1000);

const number = (n: number) => n.toLocaleString("en-GB");
/** Why the contract refuses a call, by the name of its error. */
const WHY: Record<string, string> = {
  BadStep: "too far, or through something", Down: "already out", NotReady: "the gun was not ready", RoundOver: "the round was over",
};
const checked = (what: string, { taken, refused }: (typeof said)["step"]) => {
  const all = [...refused].sort(([, a], [, b]) => b - a), sum = all.reduce((n, [, one]) => n + one, 0);
  return `The contract checked ${number(taken + sum)} ${what} and refused ${number(sum)}${sum ? ` (${all.map(([why, n]) => `${number(n)} ${WHY[why] ?? why}`).join(", ")})` : ""}.`;
};
console.log(`${clock(performance.now() - start)}  ${scores()}

${defaultName(winner)} won.
${checked("steps", said.step)}
${checked("shots", said.shot)}${unanswered ? `\n${unanswered} calls got no answer.` : ""}`);
for (const end = Date.now() + COMMIT_MS; ; await sleep(1000)) {
  const commit = (await lateCommits(flyby.status, home, before, rpc)).find(({ ledger }) => ledger > before);
  if (commit) {
    console.log(`The win on Stellar: ${network.passphrase.startsWith("Test") ? `https://testnet.steexp.com/tx/${commit.tx}` : commit.tx}`);
    process.exit();
  }
  if (Date.now() > end) throw new Error("The win did not reach Stellar in three minutes");
}
