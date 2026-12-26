// The line of live figures on the home page and the explorer.

import { isResting, onLedger, onSession, outOfReach, paceText } from "./pulse.ts";

const set = (name: string, value: string, note?: string) => {
  const box = document.querySelector(`[data-reading="${name}"]`);
  if (!box) return;
  box.querySelector("b")!.textContent = value;
  if (note !== undefined) box.querySelector("small")!.textContent = note;
};

export function showReadings(everyMs?: number) {
  onSession((s, crowded) => {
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
      onDemand ? "They come with calls, so a quiet session makes fewer" : isResting(s) ? "Resting. Any call wakes it" : `Measured here. The target is ${Math.round(1000 / blockMs)}`,
    );
  }, everyMs);
  onLedger((l) => {
    if (!l) return set("ledger", "–", "Stellar is not answering");
    set("ledger", l.sequence.toLocaleString("en"), "Latest ledger closed");
    if (l.everyMs) set("gap", `${(l.everyMs / 1000).toFixed(1)} s`, "Measured over the last few");
  });
}
