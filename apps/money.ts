import { TOKEN } from "@flyby/sdk";

/** An amount of XLM as a person reads it, rounded down: nobody is shown more than they have. */
export const xlm = (amount: bigint) =>
  (Number(amount / (TOKEN / 100n)) / 100).toLocaleString("en", { maximumFractionDigits: 2 });

/** What a person typed, in the smallest unit. */
export function typed(text: string) {
  const [, whole = "", part = ""] = /^\s*(\d*)\.?(\d*)\s*$/.exec(text) ?? [];
  if (part.length > 7) throw new Error("Use at most seven decimal places");
  const amount = BigInt(whole || "0") * TOKEN + BigInt(part.padEnd(7, "0"));
  if (amount <= 0n || amount > 1_000_000_000n * TOKEN) throw new Error("Enter an amount above zero");
  return amount;
}
