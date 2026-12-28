import { engineAddress, openFlyby } from "@flyby/sdk";
import { able, whyNot } from "../../buttons.ts";
import { Trip } from "./trip.ts";

const $ = (id: string) => document.getElementById(id)!;
const say = (text: string) => { $("notice").textContent = text; };

const contracts = await (await fetch("/app.json")).json();
// Only the session that `deploy.ts` made this page for, whatever answers at the gateway's address.
const flyby = await openFlyby(import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787", { expect: contracts })
  .catch((e) => {
    say("Can't reach the session. Start it, then reload the page.");
    throw e;
  });
const trip = new Trip(flyby, contracts);
// Its events reach the page this way. It also says which block is the newest, so a call after a pause needs no trip to ask.
flyby.follow({ contracts: [engineAddress(contracts.app)], take() {} });

/** One button at a time. `next` are the ones that make sense once this one is done. */
function on(id: string, doing: string, work: () => Promise<unknown>, next: string[]) {
  $(id).addEventListener("click", async () => {
    if ($(id).ariaDisabled === "true") return;
    const before = [...document.querySelectorAll('[aria-disabled="false"]')].map((b) => b.id);
    enable([]);
    say(doing);
    try {
      await work();
      say("");
      enable(next);
    } catch (e) {
      say(whyNot(e));
      enable(before);
    }
  });
}
function enable(ids: string[]) {
  for (const b of document.querySelectorAll("button")) able(b, ids.includes(b.id));
}

const show = async () => { $("here").textContent = String(await trip.here()); };
const away = ["add", "commit", "home"];
on("over", "Handing it over. Stellar takes about 10 seconds.", async () => {
  await trip.prepare();
  await trip.handOver();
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
}, ["over"]);

say("A counter kept on Stellar. Hand it over to change it fast.");
enable(["over"]);
