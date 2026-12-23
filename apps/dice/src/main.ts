import { openFlyby } from "@flyby/sdk";
import { $, buttons } from "../../buttons.ts";
import { keys } from "../../account.ts";
import { Game } from "./game.ts";

const flyby = await openFlyby(import.meta.env.VITE_GATEWAY ?? "http://127.0.0.1:8787");
const game = new Game(flyby, await (await fetch("/app.json")).json(), keys("dice-test-keys"));

const FACES = "⚀⚁⚂⚃⚄⚅";
let now: Awaited<ReturnType<Game["now"]>>;

const { on, say, draw } = buttons(
  () => {
    if (!now) return ["start"];
    if (now.rolling) return [];
    return now.pot > 0n ? ["roll", "bank", "home"] : ["roll", "home"];
  },
  () => {
    $("die").classList.toggle("rolling", !!now?.rolling);
    $("pot").textContent = String(now?.pot ?? 0);
    $("score").textContent = String(now?.score ?? "–");
  },
);

async function look() {
  now = await game.now();
  draw();
}

async function stellar() {
  const { score, table } = await game.onStellar();
  $("there").textContent = String(score.total);
  $("table").replaceChildren(
    ...table.map(({ user, best }) => {
      const row = document.createElement("li");
      row.textContent = `${user.slice(0, 4)}…${user.slice(-4)}${user === game.user ? " (you)" : ""}: ${best}`;
      return row;
    }),
  );
  $("nobody").hidden = table.length > 0;
}

on("start", "Opening a game. Stellar takes about 5 seconds.", async () => {
  await game.start();
  await look();
  return "Roll as often as you dare. A one loses the pot.";
});
on("roll", "", async () => {
  await game.roll();
  await look();
});
on("bank", "", async () => {
  await game.bank();
  await look();
  return "Banked. Stellar has it in a few seconds.";
});
on("home", "Taking your score home", async () => {
  await game.bringHome();
  now = undefined;
  await stellar();
  return "Your score is home on Stellar.";
});

game.follow((face, pot) => {
  $("die").textContent = FACES[face - 1]!;
  say(face === 1 ? "A one. The pot is gone." : `${face}. The pot is ${pot}.`);
  look().catch(console.warn);
}, look);

const often = () => stellar().catch(console.warn).finally(() => setTimeout(often, 5000));
often();
say("Your score is kept on Stellar. Open a game to roll for it.");
draw();
