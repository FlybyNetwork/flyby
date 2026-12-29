import { StrKey } from "@stellar/stellar-sdk";

/** Who is signed in, as the browser keeps it. Nothing in it is secret. */
export interface Who {
  address: string;
  how: "wallet" | "passkey";
  /** What opens it again: the wallet's name in our list, or the passkey's credential. */
  id: string;
  /** Of a passkey: its public key. With it any app can make the account on Stellar, should it not be there. */
  key?: string;
  /** What they chose to be called. Empty if they wanted none any more. */
  name?: string;
  /** Of a passkey: one of our apps has had Stellar's word that the account is theirs alone. */
  isSeen?: boolean;
}

/** An address as people compare it. */
export const brief = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;

const PLACE = "flyby-signed-in";
/** That somebody opened the menu, which has the name. It stays when they log out. */
const OFFERED = "flyby-name-offered";
/** The passkey accounts that no money may go to, the last one first. */
const REFUSED = "flyby-refused";
/** They share a cookie, which every request carries. */
const MOST_REFUSED = 8;
const SHARED = "flyby.network";
const YEAR = 365 * 86_400;

/** The name that a passkey is made for. All apps below flyby.network share one, and with it who is signed in. */
export const site = (host = location.hostname) => (host === SHARED || host.endsWith(`.${SHARED}`) ? SHARED : host);
const isShared = () => site() === SHARED;

function read(text: string | null | undefined): Who | undefined {
  try {
    const { address, how, id, key, name, isSeen } = JSON.parse(text!);
    const isRight = how === "wallet" ? StrKey.isValidEd25519PublicKey(address) : how === "passkey" && StrKey.isValidContract(address);
    if (!isRight || typeof id !== "string" || !/^[\w-]{1,1400}$/.test(id)) return;
    const more = typeof name === "string" && name.length <= 32 ? { name } : {};
    if (how === "wallet") return { address, how, id, ...more };
    // 65 bytes, the first of them a 4.
    if (typeof key === "string" && /^B[\w-]{86}$/.test(key)) return { address, how, id, key, ...more, ...(isSeen === true && { isSeen }) };
  } catch {
    // Broken, or not ours: nobody is signed in.
  }
}

/** Keeps a text for all apps that share the sign-in, or no longer. */
function keep(place: string, text?: string) {
  try {
    if (isShared()) {
      const value = text === undefined ? "" : encodeURIComponent(text);
      document.cookie = `${place}=${value}; Domain=${SHARED}; Path=/; Max-Age=${value ? YEAR : 0}; Secure; SameSite=Lax`;
    } else if (text !== undefined) localStorage.setItem(place, text);
    else localStorage.removeItem(place);
  } catch (e) {
    console.warn("Nothing is kept here:", e);
  }
}

/** Whether this browser's people were offered a name. */
export const wasOffered = () => (isShared() ? document.cookie.split("; ").includes(`${OFFERED}=1`) : localStorage.getItem(OFFERED) === "1");
export const offered = () => keep(OFFERED, "1");

/** The accounts that an app of ours refused in this browser. Stellar forgets in a week why that was, so all of them keep to it. */
export const refusedHere = () => ((isShared() ? document.cookie.split("; ").find((one) => one.startsWith(`${REFUSED}=`))?.slice(REFUSED.length + 1) : localStorage.getItem(REFUSED)) ?? "").split(".").filter(Boolean);
export const isRefused = (address: string) => refusedHere().includes(address);
/** Notes one more, or writes the list anew. */
export function refuse(address?: string) {
  const all = [...new Set([...(address ? [address] : []), ...refusedHere()])];
  if (all.length) keep(REFUSED, all.slice(0, MOST_REFUSED).join("."));
}

const knownAt = (app: string, address: string) => `${app}-known-${address}`;
/** Whether an app has had to do with an account in this browser before. Who is signed in is in a cookie that all our apps can write, so by
 * itself it doesn't say where money may go. */
export const isKnown = (app: string, address: string) => localStorage.getItem(knownAt(app, address)) !== null;
/** Notes it, once they logged in here with it, paid in from it, or confirmed the full address. */
export function know(app: string, address: string) {
  try {
    localStorage.setItem(knownAt(app, address), "yes");
  } catch (e) {
    console.warn("Nothing is kept here:", e);
  }
}

export function whoIs(): Who | undefined {
  if (!isShared()) return read(localStorage.getItem(PLACE));
  for (const one of document.cookie.split("; ")) {
    if (!one.startsWith(`${PLACE}=`)) continue;
    try {
      const who = read(decodeURIComponent(one.slice(PLACE.length + 1)));
      if (who) return who;
    } catch {
      // Not written by us.
    }
  }
}

/** Notes who is signed in, or that nobody is. False if this browser does not keep it. */
export function signedIn(who?: Who) {
  keep(PLACE, who && JSON.stringify(who));
  return whoIs()?.address === who?.address;
}

/** The account whose keys this page plays with. */
let played: string | undefined;
export const playsFor = (address?: string) => void (played = address);
/** Who is signed in, if this page plays for them: another tab may have changed that since. */
export function whoPlays() {
  const who = whoIs();
  return who?.address === played ? who : undefined;
}
