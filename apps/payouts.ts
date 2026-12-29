import type { Status } from "@flyby/sdk";

/** Payouts go one a ledger, so a minute is only a queue. */
const SLOW_S = 60;

/** Why the hub pays nobody of a token, by its contract on Stellar, for now or pays late, from what the session says of itself. Undefined if
 * all is well. `is` says where a withdrawal is meanwhile. */
export function whyLate({ cashOuts, link }: Partial<Pick<Status, "cashOuts" | "link">>, token: string): { text: string; is: string } | undefined {
  const late = (text: string, is = "is on its way") => ({ text, is }), WAITS = "is waiting to go out";
  if (link?.reset) return late("Stellar's test network was reset, and what this session held there is gone with it.", "can't go out");
  if (cashOuts?.held) return late("Payouts are on hold, as the hub's books have less than the session owes. Yours goes out by itself once that is put right.", WAITS);
  const shut = cashOuts?.closed?.[token];
  if (shut) {
    const hours = Math.round(shut.seconds / 3600), when = hours < 1 ? "within the hour" : `in about ${hours} ${hours === 1 ? "hour" : "hours"}`;
    return late(shut.why === "paused" ? `Payouts are paused right now. They go on by themselves ${when}.` : `Today's limit for payouts is reached. They go on by themselves ${when}, and yours may come in parts.`, WAITS);
  }
  if (link && link.heard >= SLOW_S) return late("Our server can't reach Stellar right now. Yours goes out by itself once it can.");
  if (cashOuts && cashOuts.seconds >= SLOW_S) return late(`Payouts take longer than usual: the first in line has waited ${minutes(cashOuts.seconds)}. Yours goes out by itself.`);
  if (cashOuts?.spaced) return late("It usually takes about 5 seconds, but after many withdrawals in one day the next can wait up to a day.");
}

function minutes(seconds: number) {
  const n = Math.round(seconds / 60);
  return n === 1 ? "a minute" : `${n} minutes`;
}
