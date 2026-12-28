// The best players of a region on the front door, as its contract on Stellar has them.
import { openFlyby, openRpc } from "@flyby/sdk";
import { Client as Standings } from "@flyby/sdk/bindings/stellar/standings/index.js";
import { toBase58 } from "@thruputchain/client";
import { nameTag } from "../../../../names.ts";
import { pageOf } from "../../../../signin.ts";
import { type Arena, titleOf } from "../../../src/arenas.ts";
import type { Game } from "../../../src/session.ts";
import { namedIn } from "../link/signIn.ts";

const MOST = 5;
/** A win is on Stellar some seconds after its round. */
export const EVERY_MS = 20_000;
/** How long a read may take. */
export const LATE_MS = 10_000;

export interface Winners {
  watch(arena: Arena | undefined): void;
  stop(): void;
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, more: object = {}, ...inside: (Node | string)[]) => {
  const node = Object.assign(document.createElement(tag), more);
  node.append(...inside);
  return node;
};

async function read(arena: Arena) {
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
  const best = (await table.standings()).result.unwrap().slice(0, MOST);
  return { best, link, bots: new Set(game.bots) };
}

const late = () => new Promise<never>((_, fail) => setTimeout(() => fail(new Error("No answer in time")), LATE_MS));

/** Shows them in `box`, which stays empty while Stellar has not answered. */
export function winnersOf(box: HTMLElement): Winners {
  let at: Arena | undefined, turn = 0, shown = "", timer: ReturnType<typeof setTimeout> | undefined;
  function draw(arena: Arena, best: { name: string; wins: string; isBot: boolean }[], link?: string) {
    const now = JSON.stringify([best, link]);
    // What somebody reads or has under the pointer stays while it is the same.
    if (now === shown) return;
    shown = now;
    const rows = best.map(({ name, wins, isBot }, i) =>
      el("li", {}, el("i", {}, `${i + 1}`), el("span", {}, nameTag(name), isBot ? " (bot)" : ""), el("b", {}, wins)));
    const see = link ? [el("a", { href: link, target: "_blank", rel: "noopener" }, "See it on Stellar")] : [];
    box.replaceChildren(
      el("p", {}, el("span", {}, `Rounds won${arena.name && ` in ${titleOf(arena)}`}`), ...see),
      rows.length ? el("ol", {}, ...rows) : el("small", {}, "Nobody has won a round yet."),
      el("small", {}, "A row is a key in a browser, not a Stellar account. Play for fun, not for stakes."),
    );
  }
  async function look(arena: Arena, mine: number) {
    if (!document.hidden || !shown) {
      try {
        // All of it each time, as a new session has another contract, and the old one still answers.
        const { best, link, bots } = await Promise.race([read(arena), late()]);
        if (mine !== turn) return;
        draw(arena, best.map(({ player, score }) => ({ name: toBase58(player), wins: `${score}`, isBot: bots.has(toBase58(player)) })), link);
      } catch (e) {
        console.warn("Could not read the winners:", e);
      }
    }
    if (mine === turn) timer = setTimeout(() => void look(arena, mine), EVERY_MS);
  }
  const watch = (arena: Arena | undefined) => {
    if (arena === at) return;
    at = arena;
    turn++;
    clearTimeout(timer);
    shown = "";
    box.replaceChildren();
    if (!arena) return;
    namedIn(arena.gateway);
    void look(arena, turn);
  };
  return { watch, stop: () => watch(undefined) };
}
