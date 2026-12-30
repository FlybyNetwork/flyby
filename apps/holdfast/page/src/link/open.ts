import { noKey } from "../../../../closing.ts";
import { pageOf, txPage } from "../../../../signin.ts";
import { ARENAS, titleOf, willed } from "../../../src/arenas.ts";
import { enter, ready, Unfunded } from "../../../src/session.ts";
import { KeptOut } from "../play/rejoin.ts";
import type { SimExports } from "../../rules/js/sim-wasm.ts";
import { net } from "./chip.ts";
import { wonRound } from "./firstWin.ts";
import type { Win } from "./kept.ts";
import { ContractLink, type Told } from "./link.ts";
import { machines } from "./names.ts";
import { playing, signing } from "./signIn.ts";
import { dock } from "./solid.ts";

const { blocks } = dock();

const session = () => (ARENAS.length > 1 ? ARENAS : (import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787"));
/** Opens the session while the page gets ready, so that `contractLink` only has to take a seat. */
export const early = () => {
  signing();
  playing();
  ready(session());
};

const ELSEWHERE = "You are playing in another window.";
/** The session's reasons for keeping a player out, as this page says them. */
const KEPT_OUT: Record<string, string> = {
  [ELSEWHERE]: "You are playing in another window. A private window plays as somebody else",
  "All the places are taken.": "The match is full",
  "The arena is closed. Its winners went home to Stellar.": "This arena is closed",
};

export async function contractLink(sim: SimExports): Promise<ContractLink> {
  let told: Told | undefined;
  /** For a win in a round that ended while the line was down, of which no news comes. One that a full table leaves out stays unknown,
   *  as the contract tells of no others. */
  const look = () => void player.winsOf().then((wins) => wins && wonRound(player.name), () => {});
  signing();
  playing();
  net.keep?.();
  // A shot ruled on while the line was down is not told of, so the last one known may not be the last.
  net.block = undefined;
  const { flyby, match, player, seat, bots, home, region, unhear } = await enter(session(), {
    shot: (s) => told?.shot(s),
    spawned: (n) => told?.spawned(n),
    round: (winner) => told?.round(winner),
    seats: () => told?.seats(),
    connected: () => {
      net.block = undefined;
      told?.connected();
      look();
    },
  }).catch((e: unknown) => {
    // Wherever they play.
    const kept = noKey(e, "play");
    if (kept) throw new KeptOut(kept);
    const message = e instanceof Error ? e.message : "",
      why = e instanceof Unfunded ? message : KEPT_OUT[message];
    // Whoever picked the region stays until they press for another, and is told which one it is.
    const region = ARENAS.length > 1 && message !== ELSEWHERE ? willed(ARENAS) : undefined;
    if (!region) throw why ? new KeptOut(why) : e;
    const title = titleOf(region);
    throw new KeptOut(why ? `${title} doesn't let you in. ${why}` : `Can't get into ${title} right now`, region.name);
  });
  look();
  net.region = region;
  net.me = player.name;
  bots.forEach((b) => machines.add(b));
  const field = {
    region,
    winners: home && pageOf(home),
    winsOf: (name: string) => player.winsOf(name),
    landed: home
      ? async (win: Win, isOver: () => boolean) => {
          const tx = await (await import("./kept.ts")).landed(flyby, home, win, isOver);
          return tx && txPage(tx);
        }
      : undefined,
    now: () => match.now(),
    quiet: () => match.quiet(),
    get round() {
      return match.round;
    },
    fighters: match.fighters,
    here: () => match.here(),
    placed: match.placed,
    tell: (t: Told) => {
      told = t;
    },
    left: unhear,
  };
  return new ContractLink(sim, field, player, seat, blocks);
}
