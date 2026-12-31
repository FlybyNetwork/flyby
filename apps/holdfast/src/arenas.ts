// The regions Holdfast runs in, and which of them this player goes to.

import type { Region } from "@flyby/sdk";
import { keptAt } from "../../kept.ts";

/** An arena of its own. `site` has that region's copy of this page, which says what runs there, and `title` is what players read. */
export interface Arena extends Region { site: string; title?: string }
/** Those this page was built with. */
export const ARENAS: Arena[] = JSON.parse(import.meta.env?.VITE_HOLDFAST_REGIONS || "[]");
export const titleOf = ({ title, name }: Arena) => title ?? name.toUpperCase();

const KEY = "holdfast-region";
/** The regions wanted, first the one that counts: by the page's address, by this visit, and by what the player once chose. */
export const wanted = () => [new URLSearchParams(location.search).get("region"), keptAt(KEY, "sessionStorage"), keptAt(KEY)];

const NEAR = "holdfast-region-near";
/** The region that the player picked, or was invited to: not one that the page found to be the nearest. */
export function willed(arenas: Arena[]) {
  const arena = wanted().map((name) => arenas.find((a) => a.name === name)).find(Boolean);
  return arena?.name === keptAt(NEAR, "sessionStorage") ? undefined : arena;
}

/** Keeps the region for this visit, and in the page's address, so that whoever is sent it comes to the same arena. */
export function keep(region: string, isNearest = false) {
  try {
    sessionStorage.setItem(KEY, region);
    sessionStorage.setItem(NEAR, isNearest ? region : "");
  } catch (e) {
    console.warn("The region is only in the address:", e);
  }
  const here = new URL(location.href);
  here.searchParams.set("region", region);
  history.replaceState(history.state, "", here);
}

/** The player's own choice, which counts on later visits too. */
export function choose(region: string) {
  try {
    localStorage.setItem(KEY, region);
  } catch (e) {
    console.warn("The region counts for this visit only:", e);
  }
  keep(region);
}

/** What to send to somebody who is to come to the same match. */
export const inviteTo = (region?: string) => `${location.origin}/${region ? `?region=${encodeURIComponent(region)}` : ""}`;

/** Bots fill the dock up to this many players: one seat stays free for whoever comes. */
export const COMPANY = 7;

/** What a region last said: the people in its match, how many bots play with the first to come, and how many milliseconds its quickest answer took. `isShut` if it lets nobody else in. */
export interface Look { people: string[]; bots: number; ms: number; isShut: boolean }
/** By the region's name. One that has yet to answer is not in it, and one that does not answer is null. */
export type Looks = ReadonlyMap<string, Look | null>;

/** The region that answers fastest and has room. */
export function nearest(looks: Looks) {
  const [best] = [...looks].filter(([, look]) => look).sort(([, a], [, b]) => Number(a!.isShut) - Number(b!.isShut) || a!.ms - b!.ms);
  return best?.[0];
}

const others = (look: Look, me?: string) => look.people.filter((name) => name !== me).length;
/** Where the most people are besides `me`, and the nearer of two with as many. */
export function mostPeople(looks: Looks, me?: string) {
  const [best] = [...looks]
    .flatMap(([region, look]) => (look && !look.isShut && others(look, me) ? [{ region, people: others(look, me), ms: look.ms }] : []))
    .sort((a, b) => b.people - a.people || a.ms - b.ms);
  return best?.region;
}

/** The region with people to offer to whoever chose one that has none besides `me`. */
export function offer(looks: Looks, chosen: string | undefined, me?: string) {
  const here = chosen && looks.get(chosen);
  if (!here || others(here, me)) return undefined;
  const region = mostPeople(looks, me);
  return region ? { region, people: others(looks.get(region)!, me) } : undefined;
}
