// The line of live figures on the explorer.

import { isLow, isResting, onBlock, onLedger, onSession, outOfReach, paceText } from "./pulse.ts";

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
    const answered = answers;
    answers = Boolean(s);
    if (!s) {
      set("block", "–", outOfReach(crowded));
      set("pace", "–", "");
      return;
    }
    const { blockMs, onDemand } = s.status;
    // From then on it is counted up from frame to frame.
    if (!answered) set("block", s.block.toLocaleString("en"), "Block height now");
    set(
      "pace",
      paceText(s),
      s.perSecond === 0 ? "No new blocks" : isResting(s) ? isLow(s.status) ? "Slowed down to save room" : "Resting. Any call wakes it" : onDemand ? "Measured here" : `Measured here. The target is ${Math.round(1000 / blockMs)}`,
    );
  }, everyMs);
  onLedger((l) => {
    if (!l) return set("ledger", "–", "Stellar isn't answering");
    set("ledger", l.sequence.toLocaleString("en"), "Latest ledger closed");
    if (l.everyMs) set("gap", `${(l.everyMs / 1000).toFixed(1)} s`, "Measured over the last few");
  });
}
