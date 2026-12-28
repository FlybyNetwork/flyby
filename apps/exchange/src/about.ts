// Fills in where the market is, which changes with each session.

const GATEWAY = import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787";
const $ = (id: string) => document.getElementById(id)!;
const read = async <T>(url: string) => (await fetch(url)).json() as Promise<T>;

const { app, home } = await read<{ app: string; home?: string }>("/market.json");
$("app").textContent = app;
$("where").hidden = false;
$("join").textContent = `npm run maker -w @flyby/exchange -- --dir data/mine --gateway ${GATEWAY} --app ${app}`;
if (home) {
  $("home").textContent = `${home.slice(0, 6)}…${home.slice(-4)}`;
  $("home").title = home;
  $("there").hidden = $("record").hidden = false;
  const { network } = await read<{ network: { passphrase: string } }>(`${GATEWAY}/status`);
  if (network.passphrase.startsWith("Test")) ($("home") as HTMLAnchorElement).href = `https://testnet.steexp.com/contract/${home}`;
}
