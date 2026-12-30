import { engineAddress, type Flyby, openFlyby } from "@flyby/sdk";
import { able, whyNot } from "../../buttons.ts";
import { GATEWAY } from "../../gateway.ts";
import { keysFor } from "../../lent.ts";
import { whenMoved } from "../../moved.ts";
import { Trip } from "./trip.ts";

const $ = (id: string) => document.getElementById(id)!;
const say = (text: string) => { $("notice").textContent = text; };

// Not one that the browser has kept, or the page would start over until that runs out.
const contracts = await (await fetch("/app.json", { cache: "no-store" })).json();
whenMoved("/app.json", () => location.reload(), contracts.app);
// Only the session that `deploy.ts` made this page for, whatever answers at the gateway's address.
const flyby = await openFlyby(GATEWAY, { expect: contracts }).catch((e) => void console.warn(e));
const { owner, player } = await Promise.resolve(contracts.home).then(keysFor).catch((e) => {
  say(whyNot(e));
  throw e;
});
// What the page does without a session needs only to know where Stellar is.
const trip = new Trip(flyby ?? ({ status: contracts, wallet() {} } as unknown as Flyby), contracts, owner, player);
// Its events reach the page this way. It also says which block is the newest, so a call after a pause needs no trip to ask.
flyby?.follow({ contracts: [engineAddress(contracts.app)], take() {} });

const AT_HOME = "A counter kept on Stellar. Hand it over to the session to change it fast.";
const LENT = "On the session each press counts at once. Commit writes the total to Stellar.";

/** One button at a time. `next` are the ones that make sense once this one is done. */
function on(id: string, doing: string, work: () => Promise<unknown>, next: string[]) {
  $(id).addEventListener("click", async () => {
    if ($(id).ariaDisabled === "true") return;
    const before = [...document.querySelectorAll('[aria-disabled="false"]')].map((b) => b.id);
    enable([]);
    if (doing) say(doing);
    try {
      await work();
      say(next === away ? LENT : next.length ? AT_HOME : "");
      enable(next);
    } catch (e) {
      say(whyNot(e));
      // It may have been lent all the same.
      enable(id === "over" ? ["over", "home"] : before);
    }
  });
}
function enable(ids: string[]) {
  for (const b of document.querySelectorAll("button")) able(b, ids.includes(b.id));
}

const show = async () => { $("here").textContent = String(await trip.here()); };
const away = ["add", "commit", "home"];
on("over", "Handing it over. Stellar takes about 10 seconds.", async () => {
  // Another tab may have lent it since.
  if (!(await trip.resume().catch(console.warn))) {
    await trip.prepare();
    await trip.handOver();
  }
  await show();
}, away);
on("add", "", async () => {
  await trip.add();
  await show();
}, away);
on("commit", "Committing to Stellar", async () => {
  $("there").textContent = String(await trip.commit());
}, away);
on("home", "Coming home", async () => {
  $("there").textContent = String(await trip.bringHome());
  $("here").textContent = "–";
}, flyby ? ["over"] : []);

say("Looking for your counter");
try {
  const { away: isLent, asked } = await trip.loan();
  // An account that is new has none.
  await trip.there().then((count) => { $("there").textContent = String(count); }, console.warn);
  if (flyby && isLent && !asked && await trip.resume().catch(console.warn)) {
    await show();
    say(LENT);
    enable(away);
  } else if (isLent) {
    say(`${flyby ? "The session doesn't have your counter ready" : "Can't reach the session"}. Bring your counter home, which takes about an hour if the session doesn't answer.`);
    enable(["home"]);
  } else if (flyby) {
    say(AT_HOME);
    enable(["over"]);
  } else say("Can't reach the session. Start it, then reload the page.");
} catch (e) {
  say(whyNot(e));
  enable(["home"]);
}
