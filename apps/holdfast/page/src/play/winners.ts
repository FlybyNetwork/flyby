// The best players of a region on the front door, as its contract on Stellar has them.
import { openFlyby, openRpc } from "@flyby/sdk";
import { Client as Standings } from "@flyby/sdk/bindings/stellar/overgrow/index.js";
import { toBase58 } from "@thruputchain/client";
import { nameTag } from "../../../../names.ts";
import { pageOf } from "../../../../signin.ts";
import { type Arena, titleOf } from "../../../src/arenas.ts";
import type { Game } from "../../../src/session.ts";
import { namedIn } from "../link/signIn.ts";

const MOST = 5;
/** A win is on Stellar some seconds after its round. */
export const EVERY_MS = 20_000;

export interface Winners {
  watch(arena: Arena | undefined): void;
  stop(): void;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, more: object = {}, ...inside: (Node | string)[]) => {
  const node = Object.assign(document.createElement(tag), more);
  node.append(...inside);
  return node;
};

async function open(arena: Arena) {
  const game: Game = await fetch(`${arena.site}/game.json`, { cache: "no-store" }).then((r) => r.json());
  const { network } = (await openFlyby(arena.gateway, { background: true, expect: game })).status;
  const table = new Standings({
    contractId: game.home,
    networkPassphrase: network.passphrase,
    rpcUrl: network.rpcUrl,
    server: openRpc(network),
    allowHttp: network.rpcUrl.startsWith("http:"),
  });
  const link = network.passphrase.startsWith("Test") ? pageOf(game.home) : undefined;
  return { table, link, bots: new Set(game.bots) };
}

/** Shows them in `box`, which stays empty while Stellar has not answered. */
export function winnersOf(box: HTMLElement): Winners {
  let at: Arena | undefined, turn = 0, timer: ReturnType<typeof setTimeout> | undefined;
  async function look(arena: Arena, mine: number, opened?: ReturnType<typeof open>) {
    try {
      const { table, link, bots } = await (opened ??= open(arena));
      const best = document.hidden && box.firstChild ? undefined : (await table.standings()).result.unwrap().slice(0, MOST);
      if (mine !== turn) return;
      if (best) {
        const rows = best.map(({ player, wins }, i) => {
          const name = toBase58(player);
          return el("li", {}, el("i", {}, `${i + 1}`), el("span", {}, nameTag(name), bots.has(name) ? " (bot)" : ""), el("b", {}, `${wins}`));
        });
        const see = link ? [el("a", { href: link, target: "_blank", rel: "noopener" }, "See it on Stellar")] : [];
        box.replaceChildren(
          el("p", {}, el("span", {}, `Rounds won${arena.name && ` in ${titleOf(arena)}`}`), ...see),
          rows.length ? el("ol", {}, ...rows) : el("small", {}, "Nobody has won a round yet."),
          el("small", {}, "A row is a key in a browser, not a Stellar account. Play for fun, not for stakes."),
        );
      }
    } catch (e) {
      console.warn("Could not read the winners:", e);
      // It may be another session by now.
      opened = undefined;
    }
    if (mine === turn) timer = setTimeout(() => void look(arena, mine, opened), EVERY_MS);
  }
  const watch = (arena: Arena | undefined) => {
    if (arena === at) return;
    at = arena;
    turn++;
    clearTimeout(timer);
    box.replaceChildren();
    if (!arena) return;
    namedIn(arena.gateway);
    void look(arena, turn);
  };
  return { watch, stop: () => watch(undefined) };
}
