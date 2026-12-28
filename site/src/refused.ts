import type { Status } from "@flyby/sdk";

/** What the status page says of cash-outs that Stellar refused. An older gateway does not know why. */
export function refusedText({ failed, noTrustline = 0, tooLittle = 0 }: Status["cashOuts"]) {
  if (!failed) return "";
  const count = (n: number) => n.toLocaleString("en");
  const to = (n: number) => `${count(n)} to ${n === 1 ? "an account" : "accounts"}`;
  const other = failed - noTrustline - tooLittle;
  const why = [
    noTrustline && `${to(noTrustline)} that can't receive the token yet`,
    tooLittle && `${to(tooLittle)} that ${tooLittle === 1 ? "doesn't" : "don't"} exist yet, which takes 1 XLM or more`,
    other < failed && other > 0 && `${count(other)} for a reason we don't know yet`,
  ].filter(Boolean);
  return `. ${count(failed)} refused by Stellar and tried again${why.length ? `: ${why.join(", ")}` : ""}`;
}
