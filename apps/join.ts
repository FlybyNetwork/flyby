import { type Flyby, openFlyby } from "@flyby/sdk";
import { $ } from "./buttons.ts";
import { silent, whenClosing } from "./closing.ts";
import { whenMoved } from "./moved.ts";

type Contracts = Pick<Flyby["status"], "network" | "hub" | "operator"> & { home: string; app: string };

/** The session, and what `deploy.ts` put there for this page: waits for them if they
 * are down, and starts the page over when there are new ones. While they are, `without` is told what the page is made for, and
 * says what to add to the notice. */
export async function join(without?: (contracts: Contracts) => string) {
  const looking = $("notice").textContent;
  // From the start: a page from before a new session must not go on with it.
  whenMoved("/app.json", () => location.reload());
  for (let contracts: Contracts | undefined;;) {
    try {
      contracts = await (await fetch("/app.json", { cache: "no-store" })).json() as Contracts;
      // Deposits go to the hub this page was made for, whatever answers at the gateway's address.
      const flyby = await openFlyby(import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787", { expect: contracts });
      whenClosing(flyby);
      $("notice").textContent = looking;
      return { flyby, contracts };
    } catch (e) {
      console.warn(e);
      $("notice").textContent = [silent(e, "Can't reach the session"), contracts && without?.(contracts)].filter(Boolean).join(" ");
      await new Promise((done) => setTimeout(done, 3000));
    }
  }
}
