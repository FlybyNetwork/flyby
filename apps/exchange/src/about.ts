// Fills in where the market is, which changes with each session.

import { pageOf } from "../../explorer.ts";
import { GATEWAY } from "../../gateway.ts";
import { startOver } from "../../moved.ts";

const $ = (id: string) => document.getElementById(id)!;
const read = async <T>(url: string) => (await fetch(url, { cache: "no-store" })).json() as Promise<T>;

const { app, home } = await read<{ app: string; home?: string }>("/market.json");
startOver("/market.json", app);
$("app").textContent = app;
$("where").hidden = false;
$("join").textContent = `npm run maker -w @flyby/exchange -- --dir data/mine --gateway ${GATEWAY} --app ${app}`;
if (home) {
  $("home").textContent = `${home.slice(0, 6)}…${home.slice(-4)}`;
  $("home").title = home;
  $("there").hidden = $("record").hidden = false;
  const { network } = await read<{ network: { passphrase: string } }>(`${GATEWAY}/status`);
  if (network.passphrase.startsWith("Test")) ($("home") as HTMLAnchorElement).href = pageOf(home);
}
