// Both layers as they are drawn: evenly after what is measured, so nothing on the page jumps when an answer comes.

import { blockNow, onLedger, onSession } from "./pulse.ts";

let measured = 0;
let latest = 0;
let wanted = 5;
let drawn = 0;
/** When this page heard that the last ledger had closed. */
let closed = 0;

export const run = {
  time: 0,
  block: 0,
  /** Blocks a second. */
  pace: 0,
  /** The last ledger, and the seconds between two. */
  ledger: 0,
  every: 5,
  since: 0,
  latest: () => latest,
  /** Which of the two does not answer. It stands still in the picture. */
  silent: { session: false, stellar: false },
};

onSession((s) => {
  measured = s?.perSecond ?? 0;
  run.silent.session = !s;
});
onLedger((l) => {
  run.silent.stellar = !l;
  if (l) [latest, wanted] = [l.sequence, Math.max(1, (l.everyMs ?? 5000) / 1000)];
});

/** Moves on to this frame, which `isRare` says is seconds after the last. False as long as there is nothing to show. */
export function move(now: number, isRare: boolean) {
  if (now === run.time) return run.ledger > 0;
  const passed = Math.min(0.1, (now - drawn) / 1000);
  drawn = run.time = now;
  const target = blockNow(now) ?? run.block;
  if (!latest || !target) return false;
  if (isRare || run.silent.session || !run.pace) run.pace = measured;
  else run.pace += (measured - run.pace) * (1 - Math.exp(-passed * 0.7));
  const behind = target - run.block;
  // Far off, as at the start or after a rest of the page, it begins anew.
  if (Math.abs(behind) > Math.max(300, 5 * run.pace)) run.block = target;
  else run.block += Math.max(0.5 * run.pace, Math.min(1.6 * run.pace, run.pace + behind * 0.6)) * passed;
  if (!run.ledger || latest - run.ledger > 6) [run.ledger, run.every, closed] = [latest, wanted, now];
  run.every += (wanted - run.every) * (isRare ? 1 : 1 - Math.exp(-passed * 0.5));
  // Ledgers that were heard of together still come one after another.
  if (latest > run.ledger && now - closed > 850) [run.ledger, closed] = [run.ledger + 1, now];
  run.since = (now - closed) / 1000;
  return true;
}
