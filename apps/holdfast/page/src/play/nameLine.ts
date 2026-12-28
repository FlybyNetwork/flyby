import { nameCard, ownName } from "../../../../names.ts";
import type { SignIn } from "../../../../signin.ts";

/** Says in `line` what others call the player, with the way to change it. It stays empty until the session has told names. */
export function nameLine(line: HTMLElement, signIn: Pick<SignIn, "who" | "openName">) {
  const name = document.createElement("b"),
    change = document.createElement("button");
  change.setAttribute("type", "button");
  change.addEventListener("click", () => (signIn.who ? signIn.openName() : nameCard(change)));
  ownName((own) => {
    const asks = !!signIn.who && !own.isPicked;
    name.textContent = own.name;
    change.textContent = asks ? "Pick a name" : "Change";
    change.className = asks ? "hf-pick" : "";
    line.replaceChildren("You play as ", name, change);
  });
}
