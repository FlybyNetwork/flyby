// Has computer players play in an arena, whoever else is there.

import { engineAddress, type Flyby, NotTaken, refusal } from "@flyby/sdk";
import { Match, SEATS, type Watcher } from "../../src/game.ts";
import { type Caller, Company, type Options } from "./bots.ts";
import { Mind } from "./mind.ts";

/** Made before anything is connected: it takes a slow computer long enough for a connection to be lost meanwhile. */
const mind = new Mind(SEATS);

export async function play(
  flyby: Flyby,
  app: string,
  players: Caller[],
  report: Options["report"],
  how: Pick<Options, "isAlone" | "difficulty"> = {},
  on: Watcher = {},
) {
  const match = new Match({ ...on, shot: (shot) => company.shot(shot) });
  const company = new Company(match, mind, players, {
    placed: match.placed,
    report,
    shut: (e) => e instanceof NotTaken,
    refused: refusal,
    ...how,
  });
  match.follow(flyby, engineAddress(app));
  for (let i = 0; !match.isRead; i++) {
    if (i > 600) throw new Error("The session does not show the arena");
    await new Promise((done) => setTimeout(done, 100));
  }
  return { match, company, stop: company.start() };
}
