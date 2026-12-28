// The game as a film, for whoever cannot play it where they are. The site shows the same one.
import film from "../../../../../site/src/clips/holdfast.mp4?url";
import still from "../../../../../site/src/clips/holdfast.jpg?url";

/** Runs by itself once the page has the rest, unless less motion or less data is asked for: then it waits for a press. */
export function gameFilm(): HTMLVideoElement {
  const video = document.createElement("video");
  Object.assign(video, { poster: still, muted: true, loop: true, playsInline: true, disableRemotePlayback: true, preload: "none", src: film });
  video.setAttribute("aria-label", "A shot over a rifle hits an opponent in the gate of a hall.");
  const { connection } = navigator as { connection?: { saveData?: boolean } };
  if (connection?.saveData || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    video.controls = true;
    return video;
  }
  const start = () =>
    void video.play().catch(() => {
      video.controls = true;
    });
  if (document.readyState === "complete") setTimeout(start);
  else addEventListener("load", start, { once: true });
  return video;
}
