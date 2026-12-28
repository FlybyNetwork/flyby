// The regions to choose from, on the front door and in the menu of a match: who plays there, and how far away it is.
import {
  type Arena,
  inviteTo,
  mostPeople,
  type Look,
  type Looks,
  nearest,
  offer,
  titleOf,
  wanted,
  willed,
} from "../../../src/arenas.ts";

const CSS = `
.hf-regions{font:400 14px/1.3 var(--sans);color:var(--ink)}
.hf-regions label{display:flex;align-items:center;gap:12px;min-height:44px;border-top:1px solid var(--line);cursor:pointer}
.hf-regions label:last-of-type{border-bottom:1px solid var(--line)}
.hf-regions label:hover b,.hf-regions label.hf-hover b{color:var(--ink)}
.hf-regions label:has(input:focus-visible){outline:2px solid var(--live);outline-offset:2px}
.hf-regions label:has(input:disabled){cursor:default;color:var(--soft)}
.hf-regions input{appearance:none;flex:none;box-sizing:border-box;width:9px;height:9px;margin:0;border:1px solid var(--soft);border-radius:0;outline:none;cursor:inherit}
.hf-regions input:checked{border-color:var(--live);background:var(--live)}
.hf-regions input:disabled{border-color:var(--edge);background:none}
.hf-regions b{flex:1;font-weight:400;color:var(--text);white-space:nowrap}
.hf-regions label:has(input:checked) b{font-weight:500;color:var(--ink)}
.hf-regions label:has(input:disabled) b{color:var(--soft)}
.hf-regions span{color:var(--text)}
.hf-regions label span{font:400 13px/1.3 var(--mono)}
.hf-regions label span:last-child:not(:only-of-type){min-width:64px;text-align:right;color:var(--soft)}
.hf-regions .hf-offer{display:flex;align-items:center;justify-content:space-between;gap:12px;box-sizing:border-box;width:100%;min-height:44px;margin:12px 0 0;padding:0 14px;border:1px solid var(--live);border-radius:3px;background:none;color:var(--ink);font:400 14px/1.35 var(--sans);text-align:left;cursor:pointer}
.hf-regions .hf-offer:hover,.hf-regions .hf-offer.hf-hover{background:rgb(220 171 85 / .1)}
.hf-regions .hf-offer:focus-visible{outline:2px solid var(--live);outline-offset:2px}
.hf-regions .hf-offer span{color:inherit}
.hf-regions .hf-offer u{flex:none;color:var(--live);text-decoration:none}
.hf-regions .hf-offer[hidden]{display:none}
`;

/** How long the first answers are waited for before the nearest region is chosen among those that came. */
const PICK_MS = 1500;

/** What a region's row says beside its name. */
export function standing(look: Look | null | undefined): string[] {
  if (look === undefined) return ["Looking…"];
  if (!look) return ["Not answering"];
  const { people, bots, ms } = look;
  return [people.length || !bots ? `${people.length} playing` : `${bots} ${bots === 1 ? "bot" : "bots"}`, `${ms} ms`];
}

/** The line that offers a region where people are. */
export const offered = (people: number, title: string) =>
  `${people === 1 ? "1 person is" : `${people} people are`} playing in ${title}.`;

/** The region chosen: the player's own (`own`), whatever becomes of it, else the nearest one until that stops answering. */
export function chosen(
  arenas: Arena[],
  looks: Looks,
  { own, held, waited }: { own?: string; held?: string; waited: boolean },
): string | undefined {
  if (own) return own;
  if (held && looks.get(held)) return held;
  return waited || looks.size === arenas.length ? nearest(looks) : undefined;
}

export interface RegionList {
  el: HTMLElement;
  region(): Arena | undefined;
  /** Whether the region chosen answers: null until that is known. */
  answers(): boolean | null;
  /** How many people play in the region chosen. */
  people(): number;
  stop(): void;
}

/** `picked` hears of the player's own choice, `join` that they take up the offer, and `changed` of anything new. */
export function regionList(
  arenas: Arena[],
  on: { picked?(region: string): void; join(region: string): void; changed?(): void; at?: string; me?: string },
): RegionList {
  if (!document.getElementById("hf-regions-css")) {
    const style = document.createElement("style");
    style.id = "hf-regions-css";
    style.textContent = CSS;
    document.head.append(style);
  }
  let looks: Looks = new Map(),
    pick: string | undefined,
    held = wanted().find((name) => arenas.some((a) => a.name === name)) ?? undefined,
    waited = false,
    stopped = false,
    stop = () => {};
  const el = document.createElement("div");
  el.className = "hf-regions";
  el.setAttribute("role", "radiogroup");
  el.setAttribute("aria-label", "Region");
  const choose = (region: string) => {
    pick = region;
    on.picked?.(region);
    draw();
  };
  const rows = arenas.map((arena) => {
    const row = document.createElement("label"),
      radio = document.createElement("input"),
      name = document.createElement("b");
    radio.type = "radio";
    radio.name = "hf-region";
    // Also pressed when the page had chosen it: then it is the player's own choice.
    radio.onclick = () => choose(arena.name);
    name.textContent = titleOf(arena);
    row.append(radio, name);
    el.append(row);
    return { arena, row, radio, name, said: "" };
  });
  const line = document.createElement("button"),
    where = document.createElement("span"),
    join = document.createElement("u");
  line.type = "button";
  line.className = "hf-offer";
  join.textContent = "Join them?";
  line.append(where, " ", join);
  line.hidden = true;
  let there: string | undefined;
  line.onclick = () => {
    if (!there) return;
    choose(there);
    on.join(there);
  };
  el.append(line);
  const draw = () => {
    held = chosen(arenas, looks, { own: pick ?? on.at ?? willed(arenas)?.name, held, waited });
    for (const r of rows) {
      const look = looks.get(r.arena.name),
        says = standing(look);
      r.radio.checked = r.arena.name === held;
      r.radio.disabled = look === null;
      if (says.join() === r.said) continue;
      r.said = says.join();
      const cells = says.map((text) => {
        const cell = document.createElement("span");
        cell.textContent = text;
        return cell;
      });
      r.row.replaceChildren(r.radio, r.name, ...cells);
    }
    const best = offer(looks, held, on.me),
      arena = arenas.find((a) => a.name === best?.region);
    there = arena?.name;
    line.hidden = !best;
    if (best && arena) where.textContent = offered(best.people, titleOf(arena));
    on.changed?.();
  };
  draw();
  const timer = setTimeout(() => {
    waited = true;
    draw();
  }, PICK_MS);
  // Read by code of its own, as the front door is drawn before the rest has come.
  import("../../../src/regions.ts").then(
    ({ watch }) => {
      if (stopped) return;
      stop = watch(arenas, (now) => {
        looks = now;
        draw();
      });
    },
    (e: unknown) => console.warn(e),
  );
  return {
    el,
    region: () => arenas.find((a) => a.name === held),
    answers: () => {
      const all = arenas.map((a) => looks.get(a.name));
      if (!held) return all.every((look) => look === null) ? false : null;
      const look = looks.get(held);
      return look === undefined ? null : look !== null;
    },
    people: () => (held && looks.get(held)?.people.length) || 0,
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      stop();
    },
  };
}

/** The region to go to from one that lets nobody in: a button with its people and delay, hidden until one answers. */
export function otherRegion(arenas: Arena[], move: (region: string) => void) {
  const button = document.createElement("button"),
    beside = document.createElement("span");
  button.type = "button";
  button.className = "hf-btn quiet";
  beside.style.cssText = "margin-left:10px;font-weight:500;letter-spacing:0;text-transform:none;opacity:.75";
  button.hidden = true;
  let from: string | undefined,
    to: string | undefined,
    stop = () => {};
  button.onclick = () => {
    if (to) move(to);
  };
  return {
    button,
    /** Reads the others for as long as there is a region that shut the player out. */
    show(shut: string | undefined) {
      if (shut === from) return;
      from = shut;
      stop();
      stop = () => {};
      to = undefined;
      button.hidden = true;
      if (!shut) return;
      let gone = false;
      stop = () => void (gone = true);
      void import("../../../src/regions.ts").then(({ watch }) => {
        if (gone) return;
        stop = watch(
          arenas.filter((a) => a.name !== shut),
          (looks) => {
            to = mostPeople(looks) ?? nearest(looks);
            const arena = arenas.find((a) => a.name === to);
            button.hidden = !arena;
            if (!arena) return;
            beside.textContent = standing(looks.get(arena.name)).join(" · ");
            button.replaceChildren(`Play in ${titleOf(arena)}`, beside);
          },
        );
      });
    },
  };
}

const COPIED_MS = 2000;
/** Copies the address that brings somebody else to the same match. */
export function inviteButton(region: () => string | undefined): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Copy invite link";
  let back: ReturnType<typeof setTimeout> | undefined;
  button.onclick = () => {
    const link = inviteTo(region());
    const copied = navigator.clipboard?.writeText(link) ?? Promise.reject(new Error("No clipboard"));
    copied.then(
      () => {
        button.textContent = "Link copied";
        clearTimeout(back);
        back = setTimeout(() => (button.textContent = "Copy invite link"), COPIED_MS);
      },
      // A browser that refuses still lets them copy it by hand.
      () => void prompt("Copy this link:", link),
    );
  };
  return button;
}
