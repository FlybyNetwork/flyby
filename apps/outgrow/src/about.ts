import { type Flyby } from "@flyby/sdk";
import { pageOf } from "../../explorer.ts";
import { startOver } from "../../moved.ts";
import { readRounds, rowOf, sumOf } from "./rounds.ts";

const $ = (id: string) => document.getElementById(id)!;

// Not from the session, as the rounds can be read when that is gone.
const game: { app?: string; rounds?: string; network: Flyby["status"]["network"] } = await (await fetch("/game.json", { cache: "no-store" })).json();
const { rounds: keeper, network } = game;
startOver("/game.json", game.app);
if (keeper) {
  $("rounds").hidden = false;
  if (location.hash === "#rounds") $("rounds").scrollIntoView();
  $("keeper").title = keeper;
  if (network.passphrase.startsWith("Test")) ($("keeper") as HTMLAnchorElement).href = pageOf(keeper);
  try {
    const rounds = await readRounds(network, keeper);
    $("table").hidden = !rounds.length;
    $("table").querySelector("tbody")!.replaceChildren(...rounds.map((round) => {
      const row = document.createElement("tr");
      row.append(...rowOf(round).map((text) => Object.assign(document.createElement("td"), { textContent: text })));
      return row;
    }));
    $("sum").textContent = sumOf(rounds);
  } catch (e) {
    console.warn(e);
    $("sum").textContent = "Stellar isn't answering. Reload the page to try again.";
  }
}
