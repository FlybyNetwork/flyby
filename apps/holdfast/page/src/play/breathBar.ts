import { BREATH } from "../net/fight.ts";

const CSS = `
.hf-breath{position:fixed;left:50%;top:63vh;transform:translateX(-50%);z-index:5;display:none;pointer-events:none;width:240px;padding:7px 10px 9px;background:rgba(8,10,12,.62);border-radius:3px;text-align:center;font:700 12px/1 system-ui,-apple-system,'Segoe UI',sans-serif;letter-spacing:.16em;text-transform:uppercase;color:#eef1f4}
.hf-breath i{display:block;height:8px;margin-top:7px;background:rgba(255,255,255,.16);border-radius:2px;overflow:hidden}
.hf-breath b{display:block;height:100%;background:#8fd0ff;transform-origin:left}
.hf-breath.low{color:#ff8a80;box-shadow:inset 0 0 0 1px #eb483c}
.hf-breath.low b{background:#eb483c}
.hf-breath.shield{width:max-content;min-width:240px;white-space:nowrap}
`;

/** The breath bar: shown while a living player's breath is short of full, red in its last quarter,
 *  and saying so at none. `used` is the player's own count of breath used, in ticks. */
export function breathBar() {
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.append(style);
  const box = document.createElement("div"),
    label = document.createElement("span"),
    track = document.createElement("i"),
    fill = document.createElement("b");
  box.className = "hf-breath";
  track.append(fill);
  box.append(label, track);
  document.body.append(box);
  let up = -1;
  return (used: number, dead: boolean) => {
    // In whole hundredths, so a still breath writes nothing; -1 is the bar hidden.
    const air = dead || used <= 0 ? -1 : Math.round((1 - Math.min(1, used / BREATH)) * 100);
    if (air === up) return;
    if (air < 0 !== up < 0) box.style.display = air < 0 ? "none" : "block";
    if (air >= 0) {
      fill.style.transform = `scaleX(${air / 100})`;
      if (air <= 25 !== (up >= 0 && up <= 25) || up < 0) box.classList.toggle("low", air <= 25);
      if ((air === 0) !== (up === 0) || up < 0) label.textContent = air === 0 ? "Out of breath" : "Breath";
    }
    up = air;
  };
}
