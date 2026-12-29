// The keys of the visitor's test counter, kept in the browser from before it's locked until it's seen home. So a reload
// goes on with the same one, and so does another tab: a browser has one counter away at a time.
// And the last trip that the page saw finish.
import { Keypair } from "@stellar/stellar-sdk";
import type { Trip } from "../../apps/starter/src/trip.ts";

const NAME = "counter-away";
const LAST = "counter-last";
/** Stellar may take a lock for five minutes after it was signed, also when the page that sent it is gone. */
const VALID_MS = 330_000;
/** Nearly every lock lands within this. */
const LANDS_MS = 20_000;
/** So many answers in a row have to say that it's home. A server of Stellar's may be a ledger behind another. */
export const SURE = 3;
export const EVERY_MS = 2000;

type Contracts = { hub: string; operator: number; home: string; app: string };
type Mine = Pick<Trip, "owner" | "key"> & Partial<Pick<Trip, "delegation">>;
export interface Kept {
  owner: Keypair;
  key: Uint8Array<ArrayBuffer>;
  /** When its lock was about to be sent. */
  sent: number;
  /** Whether it was seen on the session. */
  wasUp: boolean;
  /** Its number on the hub, by which Stellar's events tell of it. Known once it was up. */
  delegation?: bigint;
}

const placeOf = ({ hub, operator, home, app }: Contracts) => [hub, operator, home, app].join();

const isNumber = (value: unknown): value is string => typeof value === "string" && /^\d{1,20}$/.test(value);

function read(): (Kept & { place: string }) | undefined {
  try {
    const { place, owner, key, sent, wasUp, delegation } = JSON.parse(localStorage.getItem(NAME)!);
    return { place, owner: Keypair.fromSecret(owner), key: Uint8Array.from(key), sent, wasUp, ...(isNumber(delegation) && { delegation: BigInt(delegation) }) };
  } catch {
    // There is none, or the browser keeps nothing for this page.
  }
}

/** The counter that was locked from this browser and not seen home since. */
export function kept(contracts: Contracts): Kept | undefined {
  const found = read();
  return found?.place === placeOf(contracts) ? found : undefined;
}

const isOf = (one: Kept | undefined, { owner }: Mine) => one !== undefined && owner instanceof Keypair && one.owner.publicKey() === owner.publicKey();

/** The same, if it is this one. */
export function keptOf(contracts: Contracts, mine: Mine) {
  const found = kept(contracts);
  return isOf(found, mine) ? found : undefined;
}

/** To call before it's locked, and again once it's up. False if another tab has locked one meanwhile, whose keys must
 * not be lost. One of a wallet has none to keep: whoever has the wallet can release it. */
export function keep(contracts: Contracts, mine: Mine, wasUp = false) {
  const { owner, key, delegation } = mine;
  if (!(owner instanceof Keypair)) return true;
  const found = kept(contracts);
  if (found && !isOf(found, mine)) return false;
  try {
    localStorage.setItem(NAME, JSON.stringify({ place: placeOf(contracts), owner: owner.secret(), key: [...key], sent: wasUp && found ? found.sent : Date.now(), wasUp, delegation: delegation?.toString() }));
  } catch (e) {
    console.warn("A reload will lose the counter:", e);
  }
  return true;
}

export function forget(mine: Mine) {
  if (isOf(read(), mine)) localStorage.removeItem(NAME);
}

/** Whether one was left on a session that this page isn't for any more, and forgets it. */
export function leftBehind(contracts: Contracts) {
  const found = read();
  if (!found || found.place === placeOf(contracts)) return false;
  forget(found);
  return true;
}

/** A line of a trip's list of steps, and its transaction if it has one. */
export interface Line { what: string; value: string; tx?: string }
/** A trip that finished, and what its list of steps said then, the newest first. */
interface Last {
  session: string;
  count: string;
  /** When it was released, by Stellar's clock. While it `waits`, when a page saw it land, by this device's. Not there if none did. */
  at?: number;
  /** When it landed, by this device's clock. */
  keptAt?: number;
  lines: Line[];
  /** Until Stellar has told of its release: its number on the hub, and the ledger it was locked in. */
  waits?: { delegation: string; lockedIn?: number };
}

export function keepLast(last: Last) {
  try {
    localStorage.setItem(LAST, JSON.stringify(last));
  } catch (e) {
    console.warn("A reload will lose the last trip:", e);
  }
}

export function lastTrip(session: string): Last | undefined {
  try {
    const last: Last = JSON.parse(localStorage.getItem(LAST)!);
    const isText = (value: unknown, form = /^.{0,99}$/) => typeof value === "string" && form.test(value);
    const isLine = ({ what, value, tx }: Line) => isText(what) && isText(value) && (tx === undefined || isText(tx, /^[0-9a-f]{64}$/));
    if (last.session === session && isText(last.count, /^\d+$/) && (last.at === undefined || (Number.isFinite(last.at) && Math.abs(last.at) < 8e15)) && (last.keptAt === undefined || Number.isFinite(last.keptAt)) && last.lines.every(isLine)
      && (!last.waits || (isNumber(last.waits.delegation) && (last.waits.lockedIn === undefined || Number.isInteger(last.waits.lockedIn))))) return last;
  } catch {
    // There is none, or it isn't one of ours.
  }
}

/** Where a kept counter is: `up` on the session, `home` again, or never locked: `not yet`, as long as Stellar may still
 * take the lock, and then `never`. */
export async function whereIs(trip: Pick<Trip, "resume">, { sent, wasUp }: Pick<Kept, "sent" | "wasUp">, every = EVERY_MS) {
  for (let gone = 1; ; gone++) {
    if (await trip.resume()) return "up";
    const age = Date.now() - sent;
    if (wasUp) {
      if (gone >= SURE) return "home";
    } else if (age > VALID_MS) return "never";
    // A clock that was set back must not keep anybody waiting.
    else if (age < 0 || age > LANDS_MS) return "not yet";
    await new Promise((done) => setTimeout(done, every));
  }
}
