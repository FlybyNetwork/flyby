import { nameCard, type OwnName, ownName } from "../../../../names.ts";
import type { SignIn } from "../../../../signin.ts";

/** Says in `line` what others call the player, with the way to change it. It is empty while nobody knows. */
export function nameLine(line: HTMLElement, signIn: Pick<SignIn, "who" | "openName">) {
  const name = document.createElement("b"),
    change = document.createElement("button"),
    why = document.createElement("small");
  change.setAttribute("type", "button");
  change.addEventListener("click", () => (signIn.who ? signIn.openName(change) : nameCard(change)));
  let shown = "";
  ownName((own?: OwnName) => {
    const asks = !!signIn.who && !own?.isPicked,
      now = own ? JSON.stringify([own, asks]) : "";
    // It is told at every look, and drawing it takes the focus off the button.
    if (now === shown) return;
    shown = now;
    if (!own) return line.replaceChildren();
    name.textContent = own.name;
    change.textContent = asks ? "Pick a name" : "Change";
    change.className = asks ? "hf-pick" : "";
    why.textContent = own.refused ? `“${own.refused.name}”: ${own.refused.why}` : "";
    line.replaceChildren("You play as ", name, change, ...(own.refused ? [why] : []));
  });
}
