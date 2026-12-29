// Whether money can be sent to an address that somebody typed. What is sent there can't be had back.

import { needsMemo, type StellarNetwork, TOKEN } from "@flyby/sdk";
import { StrKey } from "@stellar/stellar-sdk";
import { Told } from "./money.ts";
import { entryOf, inTime, isXlm, roomFor } from "./trust.ts";

/** A payment of this much opens an account that is not there yet. */
const OPENS = TOKEN;
/** Without an answer nothing is sent there, so a slow connection gets longer than for their own account. */
const WAIT_MS = 10_000;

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

/** Why money sent to one of a session's own contracts on Stellar is lost, if that is what this address is. */
export function whyLost(to: string, hub: string, tokens: string[]) {
  if (to === hub) return "That's Flyby's own contract. It couldn't give the money back.";
  if (tokens.includes(to)) return "That's the coin's own contract. Money sent there is lost.";
}

/** The address in what was typed, or it throws what is wrong with it. Asks nobody. */
export function addressIn(text: string, { hub, tokens }: Asked["ours"]) {
  const to = text.trim();
  if (!to) throw new Told("Enter the address it should go to.");
  if (StrKey.isValidEd25519SecretSeed(to)) throw new Told("That's a secret key, not an address. Whoever has it can take what's in that account, so don't paste it anywhere.");
  const lost = whyLost(to, hub, tokens.map(({ stellar }) => stellar));
  if (lost) throw new Told(lost);
  if (StrKey.isValidMed25519PublicKey(to)) throw new Told("An address that starts with M carries a number that we can't send along. Use the account's address that starts with G.");
  if (StrKey.isValidContract(to)) throw new Told("That's a contract's address. Not every contract can send money on, so we only send to an address that starts with G.");
  if (StrKey.isValidEd25519PublicKey(to)) return to;
  throw new Told(/^G[A-Z2-7]{55}$/i.test(to) ? "A letter or number in that address is wrong. Copy it again." : "That isn't a Stellar address. It starts with G and has 56 letters and numbers.");
}

/** Sees to it that Stellar would pay this to an account now. Gives whether that opens the account. */
export async function canReceive(to: string, { net, token, symbol, amount, before = 0n }: Asked) {
  const [entry, memo, room] = await inTime(Promise.all([entryOf(net, to), needsMemo(net, to), isXlm(net, token) ? undefined : roomFor(net, to, token)]), WAIT_MS).catch((e) => {
    throw new Told("Stellar didn't answer, so we couldn't check that address. Nothing was sent. Try again in a moment.", { cause: e });
  });
  if (memo) throw new Told("This account needs a note with each payment, and we can't add one. Use another address.");
  if (!entry) {
    if (!isXlm(net, token)) throw new Told(`There's no account at that address yet, so it can't take ${symbol}. Check the address.`);
    if (amount < OPENS) throw new Told("There's no account at that address yet. Check it, or send at least 1 XLM, which opens it.");
    return { opens: true };
  }
  // A payment needs keys of this much weight together, and one key at least.
  const [own = 0, , needed = 0] = entry.thresholds.toBytes();
  if (entry.signers.reduce((sum, { weight }) => sum + weight, own) < Math.max(needed, 1)) throw new Told("That account is locked: no key can move money out of it any more. Use another address.");
  if (!isXlm(net, token)) {
    if (room === undefined) throw new Told(`That account can't hold ${symbol} yet. Its owner has to add ${symbol} in their wallet first.`);
    if (room < amount + before) throw new Told(`That account can't take that much ${symbol}${before ? " with what's on its way there already" : ""}.`);
  }
  return { opens: false };
}
