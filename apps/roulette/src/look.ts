// What opens on a number, or on "on Stellar": where it is from, and a check that runs here.

import type { Flyby } from "@flyby/sdk";
import { $ } from "../../buttons.ts";
import { brief } from "../../who.ts";
import { readKept } from "./kept.ts";
import { openProofs } from "./proof.ts";
import { called, closes, toneOf } from "./table.ts";

export interface Latest {
  round: number;
  /** Newest first. */
  numbers: number[];
}

const [title, about, verdict, limits] = ["look-title", "look-about", "look-verdict", "look-limits"].map((id) => $(id)) as [HTMLElement, HTMLElement, HTMLElement, HTMLElement];
const [newer, older, facts, list] = [$<HTMLButtonElement>("newer"), $<HTMLButtonElement>("older"), $("look-facts"), $("look-numbers")];

const clock = (at: number | Date, ms?: "ms") =>
  new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", ...(ms && { fractionalSecondDigits: 3 }) }).format(at);
const count = (n: bigint | number) => n.toLocaleString("en-US");

function fact(name: string, ...what: (string | Node)[]) {
  const [row, term, text] = ["div", "dt", "dd"].map((tag) => document.createElement(tag)) as [HTMLElement, HTMLElement, HTMLElement];
  term.textContent = name;
  text.append(...what);
  row.append(term, text);
  facts.append(row);
}
const code = (text: string) => Object.assign(document.createElement("code"), { textContent: text });
const link = (text: string, href?: string) =>
  href ? Object.assign(document.createElement("a"), { textContent: text, href, target: "_blank", rel: "noopener" }) : text;

export function chipsOf(numbers: readonly number[]) {
  return numbers.map((number) => Object.assign(document.createElement("li"), { textContent: String(number), className: toneOf(number) }));
}

/** Returns what opens it. Both open it below `$("latest")`. */
export function startLook(flyby: Flyby, { app, home }: { app: string; home: string }, isOut: (round: number) => boolean) {
  const panel = $("look");
  const proofs = openProofs(flyby, app);
  const explorer = flyby.status.network.passphrase.startsWith("Test") ? "https://testnet.steexp.com" : undefined;
  /** What was opened last, as an answer can come after the next thing was opened. */
  let turn = 0;

  function open(heading: string, line: string) {
    title.textContent = heading;
    about.textContent = line;
    for (const part of [verdict, limits, facts, list]) part.replaceChildren();
    verdict.className = "";
    if (!panel.matches(":popover-open")) panel.showPopover();
    place();
    const mine = ++turn;
    return () => mine === turn && panel.matches(":popover-open");
  }
  /** Below the numbers, so that they stay in sight, or as low as there is room. */
  function place() {
    const row = $("latest").getBoundingClientRect();
    const play = $("grid").getBoundingClientRect();
    panel.style.left = `${play.left}px`;
    panel.style.width = `${Math.min(play.width, 640)}px`;
    panel.style.top = `${Math.max(8, Math.min(row.bottom + 8, innerHeight - panel.offsetHeight - 8))}px`;
  }

  async function number(i: number, latest: Latest) {
    const it = latest.numbers[i]!;
    const isOurs = open(called(it), "Finding its round");
    [newer, older].forEach((button, side) => {
      const to = i + (side ? 1 : -1);
      button.hidden = false;
      button.disabled = !latest.numbers[to] && latest.numbers[to] !== 0;
      button.onclick = () => void number(to, latest);
    });
    try {
      const round = await proofs.roundAt(i, latest);
      const proven = round === undefined ? undefined : await proofs.prove(round, it);
      if (!isOurs()) return;
      if (!proven) {
        about.textContent = round === undefined ? "Its round is no longer known" : `Round ${count(round)}`;
        verdict.textContent = "This round is too old to read. The session no longer has its request and proof, so there is nothing to check here.";
        return place();
      }
      const { asked, answered, seed, value, isRight, all } = proven;
      const end = closes(proven.round);
      about.textContent = `Round ${count(proven.round)}. Bets closed at ${clock(end)}.`;
      verdict.className = isRight ? "right" : "wrong";
      verdict.textContent = isRight
        ? `Checked in this browser: with the operator's key, this request has one possible answer, and it is ${it}.`
        : `Checked in this browser, and it does not hold: this proof does not lead from the request to ${it}.`;
      limits.textContent = isRight ? "It does not show that the request was left alone. The operator could still have steered the number with a last bet of its own." : "";
      fact("Asked", `${clock(end + asked.after, "ms")}, ${count(asked.after)} ms after bets closed, in block ${count(asked.block)}`);
      fact("Answered", `${clock(end + answered.after, "ms")}, ${count(answered.after - asked.after)} ms later, in block ${count(answered.block)}`);
      fact("Seed", code(seed), "The round, then the sum of the players' random parts");
      fact("Value", code(value), `Its first 8 bytes as a number, divided by 37, leave ${it}`);
      const copy = Object.assign(document.createElement("button"), { type: "button", textContent: "Copy request, key and proof" });
      copy.onclick = () => navigator.clipboard.writeText(all).then(() => (copy.textContent = "Copied"), () => (copy.textContent = "Your browser did not allow it"));
      fact("Proof", copy);
    } catch (e) {
      console.warn("Could not read the round:", e);
      if (isOurs()) verdict.textContent = "The session did not answer. Open it again in a moment.";
    }
    if (isOurs()) place();
  }

  async function stellar() {
    const isOurs = open("On Stellar", "Reading from Stellar");
    newer.hidden = older.hidden = true;
    try {
      const { ledger, numbers, round, commit } = await readKept(flyby, home);
      if (!isOurs()) return;
      // A ball that is still running keeps its secret.
      const shown = round !== undefined && !isOut(round) ? numbers.slice(1) : numbers;
      about.textContent = `Read from Stellar itself, as of ledger ${count(ledger)}`;
      verdict.textContent = shown.length ? `The latest ${shown.length} numbers there, newest first:` : "No ball has landed on this table yet.";
      list.replaceChildren(...chipsOf(shown));
      if (commit) fact("Newest commit", link(brief(commit.tx), explorer && `${explorer}/tx/${commit.tx}`), ` in ledger ${count(commit.ledger)}, ${clock(commit.at)}`);
      else fact("Newest commit", "None in the last quarter of an hour");
      fact("Contract", link(brief(home), explorer && `${explorer}/contract/${home}`), ". While the session runs, the hub holds its record, and its function last() reads it there.");
      limits.textContent = "A number gets there some seconds after its ball rests.";
    } catch (e) {
      console.warn("Could not read Stellar:", e);
      if (isOurs()) verdict.textContent = "Stellar did not answer. Open it again in a moment.";
    }
    if (isOurs()) place();
  }
  $("look-close").onclick = () => panel.hidePopover();
  return { number, stellar };
}
