// The best players of a region on the front door, as its contract on Stellar has them.
import { openFlyby } from "@flyby/sdk";
import { nameTag } from "../../../../names.ts";
import { pageOf, txPage } from "../../../../signin.ts";
import { type Arena, titleOf } from "../../../src/arenas.ts";
import type { Game } from "../../../src/session.ts";
import { readKept } from "../link/kept.ts";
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
  const flyby = await openFlyby(arena.gateway, { background: true, expect: game });
  const { best, commit } = await readKept(flyby, game.home);
  const onTest = flyby.status.network.passphrase.startsWith("Test");
  return { best: best.slice(0, MOST), since: game.since, page: onTest ? pageOf(game.home) : undefined, tx: onTest && commit ? txPage(commit.tx) : undefined };
}

const late = () => new Promise<never>((_, fail) => setTimeout(() => fail(new Error("No answer in time")), LATE_MS));

/** Shows them in `box`, which stays empty while Stellar has not answered. */
export function winnersOf(box: HTMLElement): Winners {
  let at: Arena | undefined, turn = 0, shown = "", last: { page?: string; tx?: string } = {}, timer: ReturnType<typeof setTimeout> | undefined;
  function draw(arena: Arena, { best, since, page, tx }: Awaited<ReturnType<typeof read>>) {
    // Stellar tells of commits for a quarter of an hour only.
    last = { page, tx: tx ?? (page === last.page ? last.tx : undefined) };
    const now = JSON.stringify([best, since, last]);
    // What somebody reads or has under the pointer stays while it is the same.
    if (now === shown) return;
    shown = now;
    const rows = best.map(({ name, wins }, i) => el("li", {}, el("i", {}, `${i + 1}`), el("span", {}, nameTag(name)), el("b", {}, `${wins}`)));
    const day = since && ` since ${new Date(since).toLocaleDateString("en-GB", { day: "numeric", month: "long" })}`;
    const to = (href: string, text: string) => el("a", { href, target: "_blank", rel: "noopener" }, text);
    const see = page ? [el("small", {}, "On Stellar: ", to(page, "the table"), ...(last.tx ? [" and ", to(last.tx, "its newest transaction")] : []))] : [];
    box.replaceChildren(
      el("p", {}, `Rounds won${arena.name && ` in ${titleOf(arena)}`}${day ?? ""}`),
      rows.length ? el("ol", {}, ...rows) : el("small", {}, "No player has won a round yet."),
      ...see,
      el("small", {}, "A row is a key in a browser, not a Stellar account. Bots are left out. Play for fun, not for stakes."),
    );
  }
  async function look(arena: Arena, mine: number) {
    if (!document.hidden || !shown) {
      try {
        // All of it each time, as a new session has another contract, and the old one still answers.
        const kept = await Promise.race([read(arena), late()]);
        if (mine !== turn) return;
        draw(arena, kept);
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
    last = {};
    box.replaceChildren();
    if (!arena) return;
    namedIn(arena.gateway);
    void look(arena, turn);
  };
  return { watch, stop: () => watch(undefined) };
}
