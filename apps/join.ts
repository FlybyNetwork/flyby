import { type Flyby, openFlyby } from "@flyby/sdk";
import { roomForKeys, saveKeys } from "./account.ts";
import { $ } from "./buttons.ts";
import { crowdedOut, noKey, silent, whenClosing } from "./closing.ts";
import { GATEWAY } from "./gateway.ts";
import { startOver } from "./moved.ts";

export type Contracts = Pick<Flyby["status"], "network" | "hub" | "operator" | "tokens"> & { home: string; app: string };

/** After so many tries in a row without an answer from a session it counts as away. */
const TRIES = 3;
/** So many answers of another session while the page waits, about a minute in all, and its own won't come back there. A new one takes less to
 * be set up. A try in between that fails doesn't start the count again, as the page's own hasn't answered either. */
const OTHERS = 20;
const isOther = (e: unknown) => /not the session that was expected|Another session/.test(String(e));

/** The session, and what `deploy.ts` put there for this page: waits for them if they
 * are down, and starts the page over when there are new ones. While they are, `without` is told what the page is made for, and
 * says what to add to the notice. It hears too whether the session is away. With `name`, the app's own,
 * the keys that this page plays with outlast that start. */
export async function join(without?: (contracts: Contracts, isAway: boolean) => string, name?: string) {
  const looking = $("notice").textContent;
  let [missed, others] = [0, 0];
  for (let contracts: Contracts | undefined;;) {
    try {
      contracts = await (await fetch("/app.json", { cache: "no-store" })).json() as Contracts;
      startOver("/app.json", contracts.app, name === undefined ? undefined : () => {
        try {
          saveKeys(name);
        } catch (e) {
          console.warn("This browser has no room to keep the keys:", e);
        }
        location.reload();
      });
      // The page makes the player's keys right after this, and wouldn't get past that.
      roomForKeys();
      // Deposits go to the hub this page was made for, whatever answers at the gateway's address.
      const flyby = await openFlyby(GATEWAY, { expect: contracts });
      whenClosing(flyby);
      $("notice").textContent = looking;
      return { flyby, contracts };
    } catch (e) {
      console.warn(e);
      // A browser that keeps no key says nothing of the session. An app whose own server is gone too must not hide the way out.
      if (contracts && !noKey(e, "start")) {
        if (isOther(e)) others++;
        missed = isOther(e) || crowdedOut(e) ? 0 : missed + 1;
      }
      let more: string | undefined;
      try {
        more = contracts && without?.(contracts, missed >= TRIES || others >= OTHERS);
      } catch (e) {
        // It may need the key too, and must not end this.
        console.warn(e);
      }
      $("notice").textContent = [noKey(e, "start") ?? silent(e, "Can't reach the session"), more].filter(Boolean).join(" ");
      await new Promise((done) => setTimeout(done, 3000));
    }
  }
}
