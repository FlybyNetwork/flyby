import { noGpuScreen, type NoGpu } from "../core/gpu.ts";
import { browserHere, RUNS_IN } from "../core/setup.ts";
import { reloadButton } from "../loadFailed.ts";
import { standIns } from "virtual:packs";
import { type Door, gameName } from "./frontDoor.ts";

/** What stands in the game's place where its graphics cannot run: why, what to do, and the game as a film. At the front
 *  door the recorded match is beside it instead. */
export function noGpuPanel(no: NoGpu, isAtDoor = false): HTMLElement {
  const box = document.createElement("div"),
    title = document.createElement(isAtDoor ? "h2" : "h1"),
    step = document.createElement("p");
  box.className = "hf-nogpu";
  const screen = noGpuScreen(no, browserHere()),
    code = document.createElement("p");
  title.textContent = screen.title;
  step.textContent = screen.step;
  code.textContent = screen.code;
  code.className = "hf-nogpu-code";
  // A page not opened securely comes back the same: its words say what to open instead.
  const again =
    no.why === "insecure"
      ? null
      : reloadButton("Reload", (why) => {
          step.textContent = why;
        });
  const about = document.createElement("p"),
    link = document.createElement("a");
  link.href = "/about/";
  link.textContent = "how it works";
  link.style.color = "#f4c95d";
  about.append(isAtDoor ? "You can still watch the recorded match here, and read " : "You can still read ", link, ".");
  // Whoever has a copy of the repository has a terminal too.
  if (standIns) {
    const command = document.createElement("code");
    command.textContent = "npm run match";
    about.append(" With your session running, ", command, " has eight bots play a round in your terminal.");
  }
  const browsers = document.createElement("p");
  browsers.textContent = RUNS_IN;
  box.append(title, step, ...(no.why === "missing" ? [browsers] : []), ...(again ? [again] : []), about, code);
  // Whatever keeps the game away, they see what it is. The door has the film already where shapes stand in.
  if (isAtDoor && standIns) return box;
  void import("./film.ts").then(({ gameFilm }) => box.append(gameFilm()), (e: unknown) => console.warn(e));
  return box;
}

/** Shows it at the door, beside the recorded match, while that still plays there. Else it takes the whole page. */
export function showNoGpu(door: Door | null, no: NoGpu): void {
  const el = document.getElementById("boot")!;
  if (door && !door.isLeft() && el.classList.contains("done")) return door.fail(noGpuPanel(no, true));
  door?.close();
  el.classList.remove("done");
  const top = document.createElement("b");
  top.className = "hf-name";
  top.append(gameName());
  el.replaceChildren(top, noGpuPanel(no));
}
