// The apps' recordings: a still picture, with its film over it while it is in view.
import { still } from "./still.ts";

const films = import.meta.glob<string>("./clips/*.mp4", { eager: true, query: "?url", import: "default" });
const saves = (navigator as { connection?: { saveData?: boolean } }).connection?.saveData;

/** A film starts with the very picture it covers, so nothing is seen to change. */
function filmed(clip: HTMLElement) {
  const film = clip.querySelector("video");
  const src = films[`./clips/${clip.dataset.film ?? clip.closest<HTMLElement>("[data-app]")?.dataset.app}.mp4`];
  if (film || !src) return film;
  const made = Object.assign(document.createElement("video"), { src, muted: true, loop: true, playsInline: true, disableRemotePlayback: true });
  made.setAttribute("aria-hidden", "true");
  clip.append(made);
  return made;
}

const seen = new Set<HTMLElement>();
function run(clip: HTMLElement) {
  if (seen.has(clip) && !still.matches && !saves) filmed(clip)?.play().catch(() => {});
  else clip.querySelector("video")?.pause();
}
const watch = new IntersectionObserver((all) => {
  for (const { target, isIntersecting } of all) {
    const clip = target as HTMLElement;
    if (isIntersecting) seen.add(clip);
    else seen.delete(clip);
    run(clip);
  }
}, { threshold: 0.2 });

const clips = document.querySelectorAll<HTMLElement>(".clip");
/** Pictures further down and films wait until the page has all it needs to stand. */
const start = () => {
  if (!saves) for (const picture of document.querySelectorAll<HTMLImageElement>(".clip img")) Object.assign(picture, { fetchPriority: "low", loading: "eager" });
  setTimeout(() => clips.forEach((clip) => watch.observe(clip)), 300);
};
if (document.readyState === "complete") start();
else addEventListener("load", start, { once: true });
still.addEventListener("change", () => {
  if (still.matches) for (const film of document.querySelectorAll(".clip video")) film.remove();
  clips.forEach(run);
});
