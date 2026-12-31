import { hours } from "./text.ts";

/** Refuses an option that is given twice, as the last would count without a word, and one with nothing behind it, as from a variable that
 * isn't set. Of those in `many` each has another name, and those in `blank` may be left empty. */
export function checkOptions(tokens: { kind: string; name?: string; value?: string }[], many: string[] = [], blank: string[] = []) {
  const seen = new Set<string>();
  for (const { kind, name, value } of tokens) {
    if (kind !== "option") continue;
    const what = `--${name}${many.includes(name!) ? ` ${value!.split(/[=@]/)[0]}` : ""}`;
    if (seen.has(what)) throw new Error(`${what} is given twice`);
    seen.add(what);
    if (value === "" && !blank.includes(name!)) throw new Error(`--${name} is given, but empty`);
  }
}

/** Refuses what a command would leave out without a word. */
export function atMost(count: number, given: string[]) {
  if (given.length > count) throw new Error(`This command would ignore ${given[count]}, so it did nothing`);
}

/** The number that an option was given. */
export function whole(name: string, given: string, most?: number): number;
export function whole(name: string, given: string | undefined, most?: number): number | undefined;
export function whole(name: string, given: string | undefined, most = 999_999_999) {
  if (given === undefined) return;
  if (!/^[1-9]\d*$/.test(given) || Number(given) > most) throw new Error(`Give --${name} a whole number from 1 to ${most}`);
  return Number(given);
}

/** What needs the port after its own too can't take the last. */
export const LAST_PORT = 65_534;

/** A test asset of the operator's own, worth nothing. */
export const DOLLAR = "TESTUSD";

/** Refuses a limit on a token that no session of ours has. */
export function checkCaps(caps: ReadonlyMap<string, bigint>) {
  const strange = [...caps.keys()].find((symbol) => !["XLM", DOLLAR].includes(symbol));
  if (strange) throw new Error(`This session has no ${strange}, only XLM and ${DOLLAR}`);
}

/** The options that start.ts hands on to the gateway. It reads them first, as the gateway starts long after it. */
export function handedOn(values: { cap: string[]; "take-over"?: string; "keep-hours"?: string; "app-fees"?: string; "cash-outs"?: string }) {
  const caps = new Map(values.cap.map((given) => {
    const [, symbol, most] = /^([A-Z]+)=(\d{1,15})$/.exec(given) ?? [];
    if (!symbol || !most) throw new Error(`Write a limit as XLM=5000000, not ${given}`);
    return [symbol, BigInt(most)] as const;
  }));
  const takeOver = values["take-over"];
  if (takeOver !== undefined && !/^\d+$/.test(takeOver)) throw new Error("Give --take-over the number from the message");
  const read = { caps, takeOver, keepHours: hours(values["keep-hours"]), appFees: whole("app-fees", values["app-fees"]), cashOuts: whole("cash-outs", values["cash-outs"]) };
  checkCaps(caps);
  return read;
}
