import { $, buttons, whyNot } from "../../buttons.ts";
import type { Loan } from "./loan.ts";

const LOOK_MS = 5000;

/** The ways out for a page whose session hasn't answered since it was opened. `tell` says where the player's record is, and has the
 * buttons there once Stellar says that it's lent. `end` waits for a press that is at work, and says whether there were any. */
export function waysOut(loan: Pick<Loan, "loan" | "ask" | "takeBack">) {
  let now: Awaited<ReturnType<Loan["loan"]>> | undefined;
  let page: ReturnType<typeof buttons> | undefined;
  /** What the last press said, and how things stood then. */
  let [lookedAt, said, saidOf] = [-Infinity, "", ""];
  let working: Promise<unknown> | undefined;
  let isOver = false;

  const stands = () => (!now?.away ? "there" : now.late ? "late" : now.asked ? "asked" : "lent");
  const free = (): string[] => ({ there: [], asked: [], late: ["back"], lent: ["home"] })[stands()];
  async function look() {
    lookedAt = performance.now();
    now = await loan.loan();
    // One that is slow must not put these buttons on a page that has its session.
    if (now.away && !isOver) page ??= start();
    page?.draw();
  }
  function start() {
    const made = buttons(free, () => {
      $("home").style.visibility = free().includes("home") ? "" : "hidden";
      $("back").hidden = !free().includes("back");
    });
    const on = (id: string, doing: string, call: () => Promise<void>) => made.on(id, doing, () => {
      [said, saidOf] = [doing, stands()];
      const work = call().then(() => "", whyNot).then(async (text) => {
        said = text;
        await look().catch(console.warn);
        working = undefined;
        return text;
      });
      working = work;
      return work;
    });
    on("home", "Asking Stellar for your record", () => loan.ask());
    on("back", "Taking back your record", () => loan.takeBack());
    return made;
  }

  return {
    tell() {
      if (performance.now() - lookedAt > LOOK_MS) void look().catch(console.warn);
      // An answer can be lost, and then only Stellar says whether the call went through.
      if (said && (working || stands() === saidOf)) return said;
      if (!now?.away) return page ? "Your record is back on Stellar." : "";
      if (now.late) return "You can take back your record, as it last reached Stellar.";
      if (now.asked) return `Stellar has your request. In about ${Math.ceil(now.wait / 60)} min a button here takes back your record.`;
      return "Your record is lent to it. To get it back, end the game. What you haven't banked is lost.";
    },
    async end() {
      isOver = true;
      await working;
      return !!page;
    },
  };
}
