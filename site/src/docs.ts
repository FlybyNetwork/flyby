import "./shell.ts";
import { GATEWAY, isTestnet } from "./pulse.ts";

const links = [...document.querySelectorAll<HTMLAnchorElement>(".here a")];
const sections = links.map((a) => document.getElementById(a.hash.slice(1))!);

function mark() {
  const past = sections.findLastIndex((s) => s.getBoundingClientRect().top < innerHeight * 0.3);
  links.forEach((a, i) => (i === past ? a.setAttribute("aria-current", "true") : a.removeAttribute("aria-current")));
}
addEventListener("scroll", mark, { passive: true });
mark();

// Beside the page on a wide screen, folded above it on a narrow one.
const contents = document.querySelector<HTMLDetailsElement>(".contents details")!;
const wide = matchMedia("(min-width: 68.01rem)");
const fold = () => { contents.open = wide.matches; };
wide.addEventListener("change", fold);
fold();

const find = document.querySelector<HTMLButtonElement>(".find")!;
const openSearch = () => {
  // What is typed while it loads goes into it.
  let early = "";
  const type = (e: KeyboardEvent) => {
    if (e.key.length !== 1 || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    early += e.key;
  };
  addEventListener("keydown", type);
  return import("./search.ts").then((search) => search.open(early)).catch(console.warn).finally(() => removeEventListener("keydown", type));
};
find.addEventListener("click", openSearch);
addEventListener("keydown", (e) => {
  const typing = e.target instanceof HTMLElement && e.target.closest("input, textarea, [contenteditable]");
  const asked = (e.key === "/" && !typing) || (e.key === "k" && (e.metaKey || e.ctrlKey));
  if (!asked || e.altKey || e.defaultPrevented) return;
  e.preventDefault();
  void openSearch();
});

const line = document.getElementById("oracle");
/** What this session's oracle on Stellar says now. */
async function showOracle() {
  const { home } = (await (await fetch("/oracle.json")).json()) as { home: string };
  const [{ openFlyby }, { Client }] = await Promise.all([
    import("@flyby/sdk"),
    import("@flyby/sdk/bindings/stellar/oracle/index.js"),
  ]);
  const { status } = await openFlyby(GATEWAY, { background: true });
  const oracle = new Client({
    contractId: home,
    rpcUrl: status.network.rpcUrl,
    networkPassphrase: status.network.passphrase,
    allowHttp: true,
  });
  const { result } = await oracle.lastprice({ asset: { tag: "Other", values: ["BTC"] } });
  if (!result) return;
  const dollars = Math.round(Number(result.price) / 1e8).toLocaleString("en");
  const age = Math.max(0, Math.round(Date.now() / 1000 - Number(result.timestamp)));
  const name = document.createElement(isTestnet(status) ? "a" : "code");
  name.textContent = `${home.slice(0, 4)}…${home.slice(-4)}`;
  if (name instanceof HTMLAnchorElement) name.href = `https://stellar.expert/explorer/testnet/contract/${home}`;
  line!.replaceChildren("On Stellar now, ", name, ` says a bitcoin was worth $${dollars}, ${age} seconds ago.`);
  line!.hidden = false;
}

if (line) showOracle().catch(console.warn);
