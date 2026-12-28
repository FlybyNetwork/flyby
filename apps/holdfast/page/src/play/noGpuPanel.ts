import { noGpuScreen, type NoGpu } from "../core/gpu.ts";
import { browserHere } from "../core/setup.ts";
import { reloadButton } from "../loadFailed.ts";

/** What stands in the game's place where its graphics cannot run: why, what to do, and the game as a film. */
export function noGpuPanel(no: NoGpu): HTMLElement {
  const box = document.createElement("div"),
    title = document.createElement("h1"),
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
  link.textContent = "See how it works";
  link.style.color = "#f4c95d";
  about.append(link, " meanwhile.");
  box.append(title, step, ...(again ? [again] : []), code, about);
  // Whatever keeps the game away, they see what it is.
  void import("./film.ts").then(({ gameFilm }) => box.append(gameFilm()), (e: unknown) => console.warn(e));
  return box;
}
