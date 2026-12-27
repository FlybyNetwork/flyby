// A line in the corner that says what the contract did last: the only thing on the screen that tells this from a game with a server.
let chip: HTMLElement | undefined;
let shown = "";
export function say(text: string) {
  if (text === shown) return;
  if (!chip) {
    chip = document.createElement("div");
    chip.setAttribute("role", "status");
    chip.style.cssText =
      "position:fixed;top:12px;right:12px;z-index:30;padding:6px 10px;border-radius:3px;background:rgba(11,13,15,.62);color:#eef1f4;font:600 13px/1.2 Barlow,system-ui,sans-serif;pointer-events:none";
    document.body.append(chip);
  }
  chip.textContent = shown = text;
}

/** What the way to the session takes: a question and its answer, and a shot until the contract's word on it is here; and who
 *  plays where. */
export const net: { ping: number | null; shot: number | null; region?: string; me?: string } = {
  ping: null,
  shot: null,
};
let corner: HTMLElement | undefined;
/** Quietly in the corner, as nobody reads it in a fight. */
export function ruled(ms: number) {
  net.shot = ms;
  if (!corner) {
    corner = document.createElement("div");
    corner.title = "How long the contract took to rule on your last shot, there and back";
    corner.style.cssText =
      "position:fixed;right:12px;bottom:6px;z-index:20;color:rgba(238,241,244,.5);font:500 11px/1.2 Barlow,system-ui,sans-serif;pointer-events:none";
    document.body.append(corner);
  }
  corner.textContent = `${net.region ? `${net.region.toUpperCase()} · ` : ""}shot ruled in ${ms} ms`;
}
