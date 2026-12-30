import { type Flyby, openFlyby } from "@flyby/sdk";
import { roomForKeys } from "./account.ts";
import { $ } from "./buttons.ts";
import { noKey, silent, whenClosing } from "./closing.ts";
import { GATEWAY } from "./gateway.ts";
import { keptAt } from "./kept.ts";
import { startOver } from "./moved.ts";

type Contracts = Pick<Flyby["status"], "network" | "hub" | "operator"> & { home: string; app: string };

/** The session, and what `deploy.ts` put there for this page: waits for them if they
 * are down, and starts the page over when there are new ones. While they are, `without` is told what the page is made for, and
 * says what to add to the notice. */
export async function join(without?: (contracts: Contracts) => string) {
  const looking = $("notice").textContent;
  for (let contracts: Contracts | undefined;;) {
    try {
      contracts = await (await fetch("/app.json", { cache: "no-store" })).json() as Contracts;
      startOver("/app.json", contracts.app);
      // The page makes the player's keys right after this, and wouldn't get past that.
      roomForKeys();
      // Deposits go to the hub this page was made for, whatever answers at the gateway's address.
      const flyby = await openFlyby(GATEWAY, { expect: contracts });
      whenClosing(flyby);
      $("notice").textContent = looking;
      return { flyby, contracts };
    } catch (e) {
      console.warn(e);
      let more: string | undefined;
      try {
        more = contracts && without?.(contracts);
      } catch (e) {
        // It may need the key too, and must not end this.
        console.warn(e);
      }
      // Where the site's data is blocked, nothing works that the page could name.
      $("notice").textContent = [noKey(e, "start") ?? silent(e, "Can't reach the session"), keptAt("") !== undefined && more].filter(Boolean).join(" ");
      await new Promise((done) => setTimeout(done, 3000));
    }
  }
}
