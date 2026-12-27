import "@fontsource-variable/bricolage-grotesque/wdth.css";
import "@fontsource-variable/martian-mono";
import "./site.css";
import "./reading.css";
import type { Status } from "@flyby/sdk";
import { GATEWAY, hubLink, loadStatus, startChrome, stellarLink } from "./chrome.ts";
import { PAIRS } from "./market.ts";

startChrome();

const $ = (id: string) => document.getElementById(id)!;
const short = (address: string) => `${address.slice(0, 8)}…${address.slice(-4)}`;

async function totals(status: Status, markets: Record<string, string | undefined>) {
  const [{ engineAddress, openFlyby }, { homeOf }] = await Promise.all([import("@flyby/sdk"), import("./totals.ts")]);
  const flyby = await openFlyby(GATEWAY).catch(() => undefined);
  for (const [id, app] of Object.entries(markets)) {
    const home = flyby && app && (await homeOf(flyby, engineAddress(app)));
    $(id).replaceChildren(home ? stellarLink(status, home) : "none yet. A market made before there were totals goes on without");
  }
}

async function session() {
  const status = await loadStatus();
  const from = performance.now();
  const [btc, xlm] = await Promise.all([PAIRS.btc, PAIRS.xlm].map(({ file }) => fetch(`/${file}`).then((r) => r.json() as Promise<{ app: string }>).catch(() => undefined)));
  const test = status.network.passphrase.startsWith("Test");
  $("s-network").textContent = test ? "Stellar testnet" : "A private Stellar network";
  $("s-hub").replaceChildren(hubLink(status));
  $("s-app").textContent = btc ? short(btc.app) : "not known";
  $("s-app-xlm").textContent = xlm ? short(xlm.app) : "not known";
  void totals(status, { "s-home": btc?.app, "s-home-xlm": xlm?.app });
  $("s-feed").textContent = [PAIRS.btc, PAIRS.xlm].map((pair) => `${pair.name} ${short(status.feeds.find(({ name }) => name === pair.feed)!.engine)}`).join(", ");
  $("s-target").textContent = status.onDemand ? `one every 10 ms while someone plays, and one as soon as a call comes` : `one every ${status.blockMs} ms`;
  $("s-state").textContent = "Read from the running session when you opened this page.";
  $("session").hidden = false;
  setTimeout(async () => {
    const now = await loadStatus().catch(() => undefined);
    if (!now) return void ($("s-speed").textContent = "not known, as the session stopped answering");
    const { block } = now;
    const each = (performance.now() - from) / (block - status.block);
    $("s-speed").textContent = Number.isFinite(each) ? `one every ${Math.round(each)} ms, measured over 4 s` : "no new block in 4 s";
  }, 4000);
}
session().catch(() => {
  $("s-state").textContent = "No session is running where this page looks for one, so there are no addresses to show.";
});
