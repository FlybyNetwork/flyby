// A line in the corner that says how a round ended, and what the panel with the connection's numbers reads.
let chip: HTMLElement | undefined;
let shown = "";
let gone: ReturnType<typeof setTimeout> | undefined;
const READ_MS = 10_000;
/** `link` can be pressed once the pointer is free, and stays as long as it is. */
export function say(text: string, link?: { href: string; text: string }) {
  if (!chip) {
    chip = document.createElement("div");
    chip.setAttribute("role", "status");
    chip.style.cssText =
      "position:fixed;top:12px;right:12px;z-index:30;padding:8px 12px;background:rgb(8 9 10/.8);color:#f7f8f8;font:500 14px/1.3 var(--sans);pointer-events:none";
    document.body.append(chip);
  }
  if (text !== shown) chip.textContent = shown = text;
  chip.querySelector("a")?.remove();
  if (link) {
    const a = Object.assign(document.createElement("a"), { href: link.href, textContent: link.text, target: "_blank", rel: "noopener" });
    a.style.cssText = "margin-left:8px;color:inherit;pointer-events:auto";
    chip.append(a);
  }
  chip.hidden = false;
  clearTimeout(gone);
  const hide = () => {
    if (link && !document.pointerLockElement) gone = setTimeout(hide, 1000);
    else chip!.hidden = true;
  };
  gone = setTimeout(hide, READ_MS);
}

/** What the way to the session takes: a question and its answer, and a shot until the contract's word on it is here; and who
 *  plays where. */
export const net: { ping: number | null; shot: number | null; region?: string; me?: string } = {
  ping: null,
  shot: null,
};
export function ruled(ms: number) {
  net.shot = ms;
}
