// What every page of the site shares: the footer, and the line that parts its sections.

import { loadTape } from "./feed.ts";
import type { Status } from "@flyby/sdk";

const GATEWAY = import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787";
const FLYBY = import.meta.env.VITE_FLYBY ?? "http://localhost:5172";

export function loadStatus() {
  return fetch(`${GATEWAY}/status`).then((r) => {
    if (!r.ok) throw new Error(`The session answered ${r.status}`);
    return r.json() as Promise<Status>;
  });
}

export function hubLink({ network, hub }: Status) {
  const short = `${hub.slice(0, 8)}…${hub.slice(-4)}`;
  if (!network.passphrase.startsWith("Test")) {
    return Object.assign(document.createElement("span"), { textContent: `${short}, on a private Stellar network` });
  }
  return Object.assign(document.createElement("a"), {
    href: `https://stellar.expert/explorer/testnet/contract/${hub}`,
    target: "_blank",
    rel: "noreferrer",
    textContent: short,
  });
}

export function startChrome() {
  for (const a of document.querySelectorAll<HTMLAnchorElement>("a[data-flyby]")) a.href = FLYBY;
  const edges = [...document.querySelectorAll<SVGElement>("svg.edge")];
  if (edges.length) void loadTape().then(({ points }) => edges.forEach((edge, i) => drawEdge(edge, points, i)), () => {});
  const hub = document.getElementById("hub");
  if (hub) {
    loadStatus().then(
      (status) => hub.replaceChildren(hubLink(status)),
      () => (hub.textContent = "shown here while a session runs"),
    );
  }
}

/** Cuts the border between two sections along a minute and a half of the recorded price. */
function drawEdge(edge: SVGElement, points: [number, number][], index: number) {
  const from = 3000 + index * 9000;
  const part = points.filter(([at]) => at >= from && at < from + 9000);
  const prices = part.map(([, price]) => price);
  const [low, high] = [Math.min(...prices), Math.max(...prices)];
  if (part.length < 2 || low === high) return;
  let line = "";
  for (const [at, price] of part) {
    const x = (((at - from) / 9000) * 1000).toFixed(1);
    line += `H${x}V${(94 - ((price - low) / (high - low)) * 86).toFixed(1)}`;
  }
  const start = (94 - ((prices[0]! - low) / (high - low)) * 86).toFixed(1);
  edge.innerHTML = `<path class="fill" d="M0 ${start}${line}H1000V101H0Z"/><path class="line" d="M0 ${start}${line}H1000"/>`;
}
