import { $ } from "../../buttons.ts";
import { type Loan, waysOut as ways } from "../../out.ts";

export const waysOut = (loan: Loan) => ways(loan, {
  what: "your record",
  lent: "Your record is lent to it. To get it back, end the game. What you haven't banked is lost.",
  ask: "home",
  take: "back",
  draw(free) {
    $("home").style.visibility = free.includes("home") ? "" : "hidden";
    $("back").hidden = !free.includes("back");
  },
});
