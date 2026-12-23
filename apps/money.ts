import { TOKEN } from "@flyby/sdk";

/** An amount of XLM as a person reads it. */
export const xlm = (amount: bigint) =>
  (Number(amount) / Number(TOKEN)).toLocaleString("en", { maximumFractionDigits: 2 });

/** What a person typed, in the smallest unit. */
export function typed(text: string) {
  const amount = Number(text);
  if (!(amount > 0) || amount > 1e9) throw new Error("Enter an amount above zero");
  return BigInt(Math.round(amount * Number(TOKEN)));
}
