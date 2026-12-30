// Whether money can be sent to an address that somebody typed. What is sent there can't be had back.

import { isLocked, needsMemo, NotOnePasskeys, passkeyOf, type StellarNetwork, TOKEN } from "@flyby/sdk";
import { StrKey } from "@stellar/stellar-sdk";
import { Told } from "./money.ts";
import { LONGEST_MS } from "./passkey.ts";
import { entryOf, inTime, isXlm, NEEDED_MS, roomFor } from "./trust.ts";
import { TOO_SMALL } from "./why.ts";

/** A payment of this much opens an account that is not there yet. */
export const OPENS = TOKEN;
export const OPENS_IT = "There's no account at this address yet. Sending this opens it. If it should be there already, the address is wrong.";

export interface Asked {
  net: StellarNetwork;
  /** The hub and the tokens, on Stellar. */
  ours: { hub: string; tokens: { stellar: string; symbol: string }[] };
  /** What is to be sent, by its address on Stellar. */
  token: string;
  symbol: string;
  amount: bigint;
  /** What is on its way there already, and takes room too. */
  before?: bigint;
}

export const LOCKED = "That account is locked: no key can move money out of it any more.";

/** Why money sent to one of a session's own contracts on Stellar is lost, if that is what this address is. */
export function whyLost(to: string, hub: string, tokens: string[]) {
  if (to === hub) return "That's Flyby's own contract. It couldn't give the money back.";
  if (tokens.includes(to)) return "That's the coin's own contract. Money sent there is lost.";
}

/** The address in what was typed, or it throws what is wrong with it. Asks nobody. A contract's is only given with `passkeys`, for a page that has
 * `passkeyAt` look at it. */
export function addressIn(text: string, { hub, tokens }: Asked["ours"], passkeys = false) {
  const to = text.trim();
  if (!to) throw new Told("Enter the address it should go to.");
  if (StrKey.isValidEd25519SecretSeed(to)) throw new Told("That's a secret key, not an address. Whoever has it can take what's in that account, so don't paste it anywhere.");
  const lost = whyLost(to, hub, tokens.map(({ stellar }) => stellar));
  if (lost) throw new Told(lost);
  if (StrKey.isValidMed25519PublicKey(to)) throw new Told("An address that starts with M carries a number that we can't send along. Use the account's address that starts with G.");
  if (passkeys && StrKey.isValidContract(to)) return to;
  if (StrKey.isValidContract(to)) throw new Told("That's a contract's address. Not every contract can send money on, so we only send to an address that starts with G.");
  if (StrKey.isValidEd25519PublicKey(to)) return to;
  throw new Told(/^G[A-Z2-7]{55}$/i.test(to) ? "A letter or number in that address is wrong. Copy it again." : `That isn't a Stellar address. It starts with G${passkeys ? " or C" : ""} and has 56 letters and numbers.`);
}

/** The passkey that alone can spend from an account that somebody typed and that starts with C. Any other contract may not be able to send money
 * on, so it throws what to tell them. */
export async function passkeyAt(net: StellarNetwork, address: string) {
  const passkey = await inTime(passkeyOf(net, address), LONGEST_MS).catch((e) => {
    if (e instanceof NotOnePasskeys) throw new Told("That address starts with C, but it isn't an account that one passkey alone can spend from. Nothing was sent. Use another address.", { cause: e });
    throw new Told("Stellar didn't answer, so we couldn't check that address. Nothing was sent. Try again in a moment.", { cause: e });
  });
  if (!passkey) throw new Told("There's no account at that address yet, so nothing was sent. Use another address.");
  return passkey;
}

/** Sees to it that Stellar would pay this to an account now. Gives whether that opens the account. */
export async function canReceive(to: string, { net, token, symbol, amount, before = 0n }: Asked) {
  const [entry, isStuck, memo, room] = await inTime(Promise.all([entryOf(net, to), isLocked(net, to), needsMemo(net, to), isXlm(net, token) ? undefined : roomFor(net, to, token)]), NEEDED_MS).catch((e) => {
    throw new Told("Stellar didn't answer, so we couldn't check that address. Nothing was sent. Try again in a moment.", { cause: e });
  });
  if (memo) throw new Told("This account needs a note with each payment, and we can't add one. Use another address.");
  if (!entry) {
    if (!isXlm(net, token)) throw new Told(`There's no account at that address yet, so it can't take ${symbol}. Check the address.`);
    if (amount < OPENS) throw new Told(TOO_SMALL);
    return { opens: true };
  }
  if (isStuck) throw new Told(`${LOCKED} Use another address.`);
  if (!isXlm(net, token)) {
    if (room === "frozen") throw new Told(`The issuer of ${symbol} doesn't let that account take it. Nothing was sent. Use another address.`);
    if (room === undefined) throw new Told(`That account can't hold ${symbol} yet. Its owner has to add ${symbol} in their wallet first.`);
    if (room < amount + before) throw new Told(`That account can't take that much ${symbol}${before ? " with what's on its way there already" : ""}.`);
  }
  return { opens: false };
}
