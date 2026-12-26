// The line of live figures on the explorer.

import { isResting, onBlock, onLedger, onSession, outOfReach, paceText } from "./pulse.ts";

const set = (name: string, value: string, note?: string) => {
  const box = document.querySelector(`[data-reading="${name}"]`);
  if (!box) return;
  box.querySelector("b")!.textContent = value;
  if (note !== undefined) box.querySelector("small")!.textContent = note;
};

export function showReadings(everyMs?: number) {
  let answers = false;
  onBlock((block) => answers && set("block", block));
  onSession((s, crowded) => {
    answers = Boolean(s);
    if (!s) {
      set("block", "–", outOfReach(crowded));
      set("pace", "–", "");
      return;
    }
    const { blockMs, onDemand } = s.status;
    set("block", s.block.toLocaleString("en"), "Block height now");
    set(
      "pace",
      paceText(s),
      onDemand ? "Measured here. More while many calls come" : isResting(s) ? "Resting. Any call wakes it" : `Measured here. The target is ${Math.round(1000 / blockMs)}`,
    );
  }, everyMs);
  onLedger((l) => {
    if (!l) return set("ledger", "–", "Stellar is not answering");
    set("ledger", l.sequence.toLocaleString("en"), "Latest ledger closed");
    if (l.everyMs) set("gap", `${(l.everyMs / 1000).toFixed(1)} s`, "Measured over the last few");
  });
}
