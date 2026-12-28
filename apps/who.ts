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
  /** Until they have opened their menu once or picked a name: the button asks them for one. */
  asks?: boolean;
}

/** An address as people compare it. */
export const brief = (address: string) => `${address.slice(0, 4)}…${address.slice(-4)}`;

const PLACE = "flyby-signed-in";
const SHARED = "flyby.network";
const YEAR = 365 * 86_400;

/** The name that a passkey is made for. All apps below flyby.network share one, and with it who is signed in. */
export const site = (host = location.hostname) => (host === SHARED || host.endsWith(`.${SHARED}`) ? SHARED : host);
const isShared = () => site() === SHARED;

function read(text: string | null | undefined): Who | undefined {
  try {
    const { address, how, id, key, name, asks } = JSON.parse(text!);
    const isRight = how === "wallet" ? StrKey.isValidEd25519PublicKey(address) : how === "passkey" && StrKey.isValidContract(address);
    if (!isRight || typeof id !== "string" || !/^[\w-]{1,1400}$/.test(id)) return;
    const more = { ...(typeof name === "string" && name.length <= 32 && { name }), ...(asks === true && { asks }) };
    if (how === "wallet") return { address, how, id, ...more };
    // 65 bytes, the first of them a 4.
    if (typeof key === "string" && /^B[\w-]{86}$/.test(key)) return { address, how, id, key, ...more };
  } catch {
    // Broken, or not ours: nobody is signed in.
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
  try {
    if (isShared()) {
      const value = who ? encodeURIComponent(JSON.stringify(who)) : "";
      document.cookie = `${PLACE}=${value}; Domain=${SHARED}; Path=/; Max-Age=${who ? YEAR : 0}; Secure; SameSite=Lax`;
    } else if (who) localStorage.setItem(PLACE, JSON.stringify(who));
    else localStorage.removeItem(PLACE);
  } catch (e) {
    console.warn("Nothing is kept here:", e);
  }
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
