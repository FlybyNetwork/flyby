import { TOKEN } from "@flyby/sdk";

/** Said by a page itself for whoever reads it, in whole sentences. */
export class Told extends Error {}
/** An amount of XLM as a person reads it, rounded down: nobody is shown more than they have. */
export const xlm = (amount: bigint) =>
  (Number(amount / (TOKEN / 100n)) / 100).toLocaleString("en", { maximumFractionDigits: 2 });

/** All of an amount of XLM, for a rate or a remainder that can be less than 0.01. */
export const exact = (amount: bigint) => (Number(amount) / Number(TOKEN)).toLocaleString("en", { maximumFractionDigits: 7 });

/** What a person typed, in the smallest unit. */
export function typed(text: string) {
  const [, whole = "", part = ""] = /^\s*(\d*)\.?(\d*)\s*$/.exec(text) ?? [];
  if (part.length > 7) throw new Told("Use at most seven decimal places.");
  const amount = BigInt(whole || "0") * TOKEN + BigInt(part.padEnd(7, "0"));
  if (amount <= 0n || amount > 1_000_000_000n * TOKEN) throw new Told("Enter an amount above zero.");
  return amount;
}
