import { type Flyby } from "@flyby/sdk";
import { readRounds, rowOf, sumOf } from "./rounds.ts";

const GATEWAY = import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787";
const $ = (id: string) => document.getElementById(id)!;
const read = async <T>(url: string) => (await fetch(url, { cache: "no-store" })).json() as Promise<T>;

const { rounds: keeper } = await read<{ rounds?: string }>("/game.json");
if (keeper) {
  $("rounds").hidden = false;
  if (location.hash === "#rounds") $("rounds").scrollIntoView();
  $("keeper").title = keeper;
  try {
    const { network } = await read<Flyby["status"]>(`${GATEWAY}/status`);
    if (network.passphrase.startsWith("Test")) ($("keeper") as HTMLAnchorElement).href = `https://testnet.steexp.com/contract/${keeper}`;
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
