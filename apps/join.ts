import { openFlyby } from "@flyby/sdk";
import { $ } from "./buttons.ts";
import { whenClosing } from "./closing.ts";
import { whenMoved } from "./moved.ts";

/** The session, and what `deploy.ts` put there for this page: waits for them if they
 * are down, and starts the page over when there are new ones. */
export async function join() {
  const looking = $("notice").textContent;
  for (;;) {
    try {
      const flyby = await openFlyby(import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787");
      const contracts: { home: string; app: string } = await (await fetch("/app.json", { cache: "no-store" })).json();
      whenMoved("/app.json", () => location.reload(), contracts.app);
      whenClosing(flyby);
      $("notice").textContent = looking;
      return { flyby, contracts };
    } catch (e) {
      console.warn(e);
      $("notice").textContent = "The session is not running right now. Trying again.";
      await new Promise((done) => setTimeout(done, 3000));
    }
  }
}
