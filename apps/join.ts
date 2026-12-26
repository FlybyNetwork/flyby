import { openFlyby } from "@flyby/sdk";
import { $ } from "./buttons.ts";
import { silent, whenClosing } from "./closing.ts";
import { whenMoved } from "./moved.ts";

/** The session, and what `deploy.ts` put there for this page: waits for them if they
 * are down, and starts the page over when there are new ones. */
export async function join() {
  const looking = $("notice").textContent;
  // From the start: a page from before a new session must not go on with it.
  whenMoved("/app.json", () => location.reload());
  for (;;) {
    try {
      const contracts: { hub: string; operator: number; home: string; app: string } = await (await fetch("/app.json", { cache: "no-store" })).json();
      // Deposits go to the hub this page was made for, whatever answers at the gateway's address.
      const flyby = await openFlyby(import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787", { expect: contracts });
      whenClosing(flyby);
      $("notice").textContent = looking;
      return { flyby, contracts };
    } catch (e) {
      console.warn(e);
      $("notice").textContent = silent(e, "The session is not running right now");
      await new Promise((done) => setTimeout(done, 3000));
    }
  }
}
