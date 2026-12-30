// What opens on a number, or on "on Stellar": where it is from, and a check that runs here.

import type { Flyby } from "@flyby/sdk";
import { $ } from "../../buttons.ts";
import { ledgerPage, pageOf, txPage } from "../../explorer.ts";
import { brief } from "../../who.ts";
import { type Kept, readKept, readOlder } from "./kept.ts";
import { besideKept, openProofs, type Proven, sayHeld } from "./proof.ts";
import { called, closes, dollars, toneOf } from "./table.ts";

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
  return text;
}
const code = (text: string) => Object.assign(document.createElement("code"), { textContent: text });
const link = (text: string, href?: string) =>
  href ? Object.assign(document.createElement("a"), { textContent: text, href, target: "_blank", rel: "noopener" }) : text;

export function chipsOf(numbers: readonly number[]) {
  return numbers.map((number) => Object.assign(document.createElement("li"), { textContent: String(number), className: toneOf(number) }));
}

/** Returns what opens it: over the wheel, or below the table where that stands. The table is never covered. */
export function startLook(flyby: Flyby, { app, home }: { app: string; home: string }, isOut: (round: number) => boolean) {
  const panel = $("look");
  const proofs = openProofs(flyby, app);
  const isPublic = flyby.status.network.passphrase.startsWith("Test");
  /** What was opened last, as an answer can come after the next thing was opened. */
  let turn = 0;
  let from: HTMLElement | undefined;
  const isStill = matchMedia("(prefers-reduced-motion: reduce)");

  function open(heading: string, line: string) {
    title.textContent = heading;
    about.textContent = line;
    for (const part of [verdict, limits, facts, list]) part.replaceChildren();
    verdict.className = "";
    if (panel.hidden) {
      from = document.activeElement as HTMLElement;
      panel.hidden = false;
    }
    // Below the table it opens out of sight.
    if (panel.getBoundingClientRect().top > innerHeight / 2) panel.scrollIntoView({ behavior: isStill.matches ? "auto" : "smooth" });
    const mine = ++turn;
    return () => mine === turn && !panel.hidden;
  }

  function close() {
    const isHere = panel.contains(document.activeElement) || document.activeElement === document.body;
    panel.hidden = true;
    // Whoever is at the table with the keyboard stays there.
    if (!isHere) return;
    // The row of numbers may have moved on, and the one it was opened on with it.
    (from?.isConnected && from !== document.body ? from : $("numbers").querySelector<HTMLElement>("[tabindex='0']"))?.focus();
  }

  /** Says whether Stellar holds the hash that this browser makes of a round. */
  function compare(proven: Proven, kept: Pick<Kept, "round" | "digest">) {
    const is = besideKept(proven, kept);
    if (is === "other" || is === "unproven") {
      verdict.className = "wrong";
      verdict.textContent = is === "other"
        ? `Stellar and the session don't agree on round ${count(proven.round)}: what the session says of it doesn't give the hash that Stellar holds.`
        : `The proof of round ${count(proven.round)} doesn't hold: it doesn't show that the ball had to land on ${proven.number}.`;
      limits.textContent = "";
    }
    return is === "same" ? ["The same SHA-256 of the key and the value as made in this browser: ", code(proven.digest), sayHeld(proven.is, proven.number).beside]
      : is === "unproven" ? ["The same SHA-256 as made in this browser, but the proof doesn't hold: ", code(proven.digest)]
      : ["Another SHA-256: ", code(kept.digest ?? "none"), ", and this browser makes ", code(proven.digest)];
  }

  /** A round gets to Stellar some seconds after its ball rests. */
  async function onStellar(proven: Proven, isOurs: () => boolean) {
    const text = fact("On Stellar", "Reading");
    try {
      for (let tries = 0; tries < 6 && isOurs(); tries++) {
        const kept = await readKept(flyby, home);
        if (!isOurs()) return;
        if (kept.round === proven.round) return text.replaceChildren(...compare(proven, kept));
        // The ball after it is there already.
        if ((kept.round ?? 0) > proven.round) return onStellarBefore(proven, isOurs, text);
        text.textContent = "Not there yet. Looking again in a moment";
        await new Promise((done) => setTimeout(done, 3000));
      }
      if (isOurs()) text.textContent = "Not there yet. Open it again in a moment.";
    } catch (e) {
      console.warn("Could not read Stellar:", e);
      if (isOurs()) text.textContent = "Stellar didn't answer. Open it again in a moment.";
    }
  }

  /** The same for an older round, whose hash is still in the commit that brought it. Only once somebody asks, as it takes several reads. */
  function onStellarBefore(proven: Proven, isOurs: () => boolean, text = fact("On Stellar")) {
    const look = Object.assign(document.createElement("button"), { type: "button", textContent: "Look up its commit" });
    text.replaceChildren(look);
    look.onclick = async () => {
      if (look.ariaDisabled === "true") return;
      look.ariaDisabled = "true";
      look.textContent = "Reading";
      try {
        const found = await readOlder(flyby, home, proven.round);
        if (!isOurs()) return;
        const isHeld = document.activeElement === look;
        if (typeof found === "object") {
          const tx = link(brief(found.commit.tx), isPublic ? txPage(found.commit.tx) : undefined);
          text.replaceChildren(...compare(proven, found), "It is in commit ", tx, ` of ledger ${count(found.commit.ledger)}.`);
        } else {
          text.textContent = found === "none" ? "A newer round got there with the same commit, so Stellar has no hash of this one."
            : found === "old" ? "Too long ago to look up here." : "Not there yet. Open it again in a moment.";
        }
        if (isHeld) {
          text.tabIndex = -1;
          text.focus({ preventScroll: true });
        }
      } catch (e) {
        console.warn("Could not read Stellar:", e);
        look.ariaDisabled = "false";
        look.textContent = "Stellar didn't answer. Look again";
      }
    };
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
        verdict.textContent = "This round is older than this session keeps, so there's nothing left to check here.";
        fact("On Stellar", "The table's commits stay there for good. See ", link(brief(home), isPublic ? pageOf(home) : undefined));
        return;
      }
      const { asked, answered, ledger, landed, value, is, all } = proven;
      const end = closes(proven.round);
      about.textContent = `Round ${count(proven.round)}. Bets closed at ${clock(end)}.`;
      verdict.className = is === "only" ? "right" : is === "wrong" ? "wrong" : "";
      const said = sayHeld(is, it);
      [verdict.textContent, limits.textContent] = [said.verdict, said.limits];
      fact("Asked", `${clock(end + asked.after, "ms")}, ${count(asked.after)} ms after bets closed, in block ${count(asked.block)}`);
      fact("Operator's part", `${clock(end + answered.after, "ms")}, ${count(answered.after - asked.after)} ms later, in block ${count(answered.block)}`);
      const name = ledger.sequence === undefined ? "A ledger" : link(`Ledger ${count(ledger.sequence)}`, isPublic ? ledgerPage(ledger.sequence) : undefined);
      fact("Stellar", name, ` closed at ${clock(end + ledger.after, "ms")}, ${(ledger.after / 1000).toFixed(1)} s after bets`);
      fact("Number out", `${clock(end + landed.after, "ms")}, in block ${count(landed.block)}`);
      fact("Follows from", said.from);
      fact("Value", code(value), `Its first 8 bytes as a number, divided by 37, leave ${it}`);
      const copy = Object.assign(document.createElement("button"), { type: "button", textContent: "Copy all that a check needs" });
      copy.onclick = () => navigator.clipboard.writeText(all).then(() => (copy.textContent = "Copied"), () => (copy.textContent = "Your browser didn't allow it"));
      fact("Proof", copy);
      // The newest one that is out. Stellar holds it until the ball that runs now gets there.
      if (i === (isOut(latest.round) ? 0 : 1)) await onStellar(proven, isOurs);
      else onStellarBefore(proven, isOurs);
    } catch (e) {
      console.warn("Could not read the round:", e);
      if (isOurs()) verdict.textContent = "The session isn't answering. Open it again in a moment.";
    }
  }

  async function stellar() {
    const isOurs = open("On Stellar", "Reading from Stellar");
    newer.hidden = older.hidden = true;
    try {
      const kept = await readKept(flyby, home);
      if (!isOurs()) return;
      const { ledger, numbers, round, commit, spins, staked, paid, bank, owed } = kept;
      // A ball that is still running keeps its secret.
      const shown = round !== undefined && !isOut(round) ? numbers.slice(1) : numbers;
      about.textContent = `Read from Stellar itself, as of ledger ${count(ledger)}`;
      verdict.textContent = shown.length ? `The latest ${shown.length} numbers there, newest first:` : "No ball has landed on this table yet.";
      list.replaceChildren(...chipsOf(shown));
      if (commit) fact("Newest commit", link(brief(commit.tx), isPublic ? txPage(commit.tx) : undefined), ` in ledger ${count(commit.ledger)}, ${clock(commit.at)}`);
      else fact("Newest commit", "None in the last quarter of an hour");
      fact("Contract", link(brief(home), isPublic ? pageOf(home) : undefined), ". While the session runs, the hub holds its record, and its function last() reads it there.");
      limits.textContent = "A number gets there some seconds after its ball rests.";
      if (round === undefined || !isOut(round)) return;
      fact("Balls so far", count(spins));
      fact("The last one", `${dollars(staked)} was bet on it, and it paid ${dollars(paid)}`);
      if (bank !== undefined) fact("The bank", `${dollars(bank)} when the session last wrote here`);
      if (owed !== undefined) fact("Owed to players", `${dollars(owed)} that they had won or got back and not collected by then. Bets on balls still in play are in neither sum.`);
      fact("Who says so", "The operator. Stellar keeps these amounts and checks only its signature.");
      const text = fact(`Round ${count(round)}`, "Checking");
      const proven = await proofs.prove(round, numbers[0]!).catch((e) => {
        console.warn("Could not read the round:", e);
        return "failed" as const;
      });
      if (isOurs()) text.replaceChildren(...(proven === "failed" ? ["The session isn't answering. Open it again in a moment."]
        : proven ? compare(proven, kept) : ["It is older than this session keeps, so there's nothing left to compare."]));
    } catch (e) {
      console.warn("Could not read Stellar:", e);
      if (isOurs()) verdict.textContent = "Stellar didn't answer. Open it again in a moment.";
    }
  }
  $("look-close").onclick = close;
  addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !panel.hidden && !document.querySelector("dialog[open]")) close();
  });
  return {
    number, stellar, close,
    get isOpen() {
      return !panel.hidden;
    },
    covers(it: DOMRect) {
      const mine = panel.getBoundingClientRect();
      return !panel.hidden && mine.top < it.bottom && mine.bottom > it.top && mine.left < it.right && mine.right > it.left;
    },
  };
}
