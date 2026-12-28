const TEXT = 300;
/** An error's words as the player is asked to send them: addresses cut to their path, on one line. */
export const tidy = (text: string): string =>
  text
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^/\s)]+/gi, "")
    .replace(/\?[^\s):]*/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, TEXT);

/** The release this page was built as, '?' where it names none: in the page's own HTML, not fetched at load, so a deploy
 *  during the download still shows as a new release, and not in the bundle, whose file names would change with every release. */
export const built = (): string =>
  document.querySelector<HTMLMetaElement>('meta[name="holdfast-release"]')?.content || "?";
// Unknown after RELEASE_WAIT_MS: a press at the door waits on this, and a slow answer must not hold it.
const releaseNow = (): Promise<string> =>
  Promise.race([
    fetch("/release.json", { cache: "no-store", referrerPolicy: "no-referrer" })
      .then((r) => r.json())
      .then(
        (j: { release?: unknown }) => (typeof j.release === "string" ? j.release : "?"),
        () => "?",
      ),
    new Promise<string>((done) => setTimeout(done, RELEASE_WAIT_MS, "?")),
  ]);
export const RELEASE_WAIT_MS = 3000;

/** Whether the site now serves another release than this page was built as (the page is out of date and wants a
 *  reload), or null when either is unknown. */
export const updatedSinceLoad = (): Promise<boolean | null> =>
  releaseNow().then((now) => (built() === "?" || now === "?" ? null : built() !== now));

/** What a page out of date says, in place of the fault it ran into. */
export const RELOAD = "The game has been updated: reload the page to play.";
