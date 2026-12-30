// What every page of the site shares: the session, and its hub in the footer.

import type { Status } from "@flyby/sdk";
import { pageOf } from "../../explorer.ts";

export const GATEWAY = import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787";

export function loadStatus() {
  return fetch(`${GATEWAY}/status`).then((r) => {
    if (!r.ok) throw new Error(`The session answered ${r.status}`);
    return r.json() as Promise<Status>;
  });
}

export const hubLink = (status: Status) => stellarLink(status, status.hub);

/** A contract on Stellar. */
export function stellarLink({ network }: Status, contract: string) {
  const short = `${contract.slice(0, 8)}…${contract.slice(-4)}`;
  if (!network.passphrase.startsWith("Test")) {
    return Object.assign(document.createElement("span"), { textContent: `${short}, on a private Stellar network` });
  }
  return Object.assign(document.createElement("a"), {
    href: pageOf(contract),
    target: "_blank",
    rel: "noreferrer",
    textContent: short,
  });
}

export function startChrome() {
  const hub = document.getElementById("hub");
  if (hub) {
    loadStatus().then(
      (status) => hub.replaceChildren(hubLink(status)),
      () => (hub.textContent = "shown here while a session runs"),
    );
  }
}
