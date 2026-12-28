// The page's entry, kept small: the front door is drawn from it before the game's code arrives, and the game then loads
// behind the door (src/game.ts).
import { updatedSinceLoad } from "./errors.ts";
import { codeIn } from "./core/download.ts";
import { sayReload, showLoadFailed } from "./loadFailed.ts";
import { doorAsked, doorSearch, frontDoor, isHandheld } from "./play/frontDoor.ts";
import { packs } from "virtual:packs";
import type { SettingsStore } from "./core/settings.ts";

// The page's one settings store, for the door's menu and for play: neither keeps a copy that overwrites the other's changes.
const settings: Promise<SettingsStore> = import("./core/settings.ts").then((m) => new m.SettingsStore());
// A phone is only told of the game, whatever address it was sent: it is spared the load.
const loads = !isHandheld();
// Greyed from the start: a press before the game holds the door would reload the page into play.
const signing = (button?: HTMLElement) => import("./link/signIn.ts").then((m) => m.signing(button));
const door =
  !loads || doorAsked(location.search)
    ? frontDoor(settings, undefined, undefined, undefined, undefined, signing)
    : null;
// A page opened straight into a match has nobody to ask: whoever is not signed in is asked at the door.
if (!door)
  void signing().then(
    ({ who }) => {
      if (!who) location.replace(doorSearch(location.search));
    },
    // The game's code asks for the same, and says that it cannot be had.
    () => {},
  );
if (door) {
  // Gone at once: a loading screen fading over the door would dim it for its first half second.
  const boot = document.getElementById("boot");
  boot?.style.setProperty("transition", "none");
  boot?.classList.add("done");
  if (loads) door.hold();
}
const game = loads ? codeIn(() => import("./game.ts")) : null;
// What the game reads whatever happens next is asked for as soon as its code has come, before that has run; not beside
// it, as the code is the first to be needed. A browser that cannot play fetches none.
if (loads && navigator.gpu) {
  const coming = [...document.querySelectorAll<HTMLLinkElement>("link[rel=modulepreload]")].map(
    (l) =>
      new Promise((done) => {
        l.onload = l.onerror = done;
      }),
  );
  void Promise.all(coming).then(() => {
    for (const file of [
      ...(packs.length ? ["/packs/index.json", ...packs] : []),
      "/textures/sky/sky.json",
      "/textures/sky/sky.jpg",
      "/textures/sky/clouds.webp",
      "/terrain/sun.bin",
      "/terrain/island.bin",
    ])
      document.head.append(
        Object.assign(document.createElement("link"), {
          rel: "preload",
          as: "fetch",
          href: file,
          crossOrigin: "anonymous",
        }),
      );
  });
}
game?.then(
  (game) => game.start(door, settings),
  async (err: unknown) => {
    // A release that replaced the game's script under an open page: say so, not the file that failed.
    if (await updatedSinceLoad()) sayReload(door);
    else showLoadFailed(door, err);
    throw err;
  },
);
