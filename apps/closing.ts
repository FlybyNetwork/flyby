import { type Flyby, isCrowded, NotTaken } from "@flyby/sdk";

/** Whether a call failed only because this network asks for too much at once. */
export const crowdedOut = (e: unknown) => isCrowded(e) || (e instanceof NotTaken && e.message.startsWith("Too many calls"));

/** What to say while a session cannot be opened, and is tried again: `down`, unless it answers and only turned this network away. */
export const silent = (e: unknown, down: string) => (e instanceof NotTaken ? `${e.message}.` : crowdedOut(e) ? "Too many calls from your network. Trying again." : `${down}. Trying again.`);

const CLOSING = "This session is about to end and takes no more deposits. Finish what you are doing, then cash out: what is left in it cannot be paid out later.";
const FULL = "This session has nearly run out of room, so for now it takes only what brings money out: cash-outs, and in some apps a call like a refund.";

/** Says so on top of the page while the session has no more room, and once it is about to end, as what is left in it then stays there. */
export function whenClosing({ url }: Pick<Flyby, "url">) {
  let bar: HTMLElement | undefined;
  const check = async () => {
    const now = await fetch(`${url}/status`)
      .then((r) => r.json() as Promise<{ closing?: boolean; full?: boolean }>)
      .catch(() => undefined);
    if (!now) return;
    const text = [now.closing && CLOSING, now.full && FULL].filter(Boolean).join(" ");
    if (text === (bar?.textContent ?? "")) return;
    bar?.remove();
    bar = undefined;
    if (!text) return;
    bar = document.createElement("p");
    bar.setAttribute("role", "alert");
    bar.textContent = text;
    // Every app looks different, so this brings its own look.
    Object.assign(bar.style, { margin: "0", padding: "0.75rem 1rem", background: "#14231f", color: "#fff", font: "600 1rem/1.4 system-ui, sans-serif", textAlign: "center", position: "relative", zIndex: "10" });
    document.body.prepend(bar);
  };
  setInterval(check, 60_000);
  void check();
}
