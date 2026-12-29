// The explorer's list of who calls the session, by the accounts that its operator lists. No account is guessed at.

import type { Status } from "@flyby/sdk";
import type { Group, Told } from "../../gateway/src/callers.ts";
import { known, row, short, showRows } from "./entries.ts";
import { ANSWER_MS, GATEWAY } from "./pulse.ts";

const EVERY_MS = 5000;
/** The session counts no more accounts than this one by one. */
const COUNTED = 20_000;

export const GROUPS: [Group, string][] = [["others", "Everybody else"], ["bots", "Our bots"], ["ours", "Our programs"]];

const s = (n: number) => (n === 1 ? "" : "s");

/** How long the figures go back, which is less than an hour if the session has just started. */
export function overTime({ since, at }: Pick<Told, "since" | "at">) {
  const minutes = Math.max(1, Math.round((at - since) / 60_000));
  return minutes >= 55 ? "in the last hour" : `in the last ${minutes === 1 ? "minute" : `${minutes} minutes`}`;
}

/** What stands under the number of calls. */
export const fromHow = ({ calls, accounts }: Pick<Told[Group], "calls" | "accounts">) =>
  `call${s(calls)} from ${accounts > COUNTED ? "over " : ""}${Math.min(accounts, COUNTED).toLocaleString("en")} account${s(accounts)}`;

/** What stands in the place of a group's newest calls if there are none. The session keeps only a few, by the operator's list as it was when they came. */
export const none = ({ calls }: Pick<Told[Group], "calls">, time: string) =>
  `${calls ? "The latest ones aren't kept any more" : `None ${time}`}. New ones appear by themselves.`;

export function showCallers() {
  const $ = (id: string) => document.getElementById(id)!;
  const parts = new Map<string, string>();
  let told: Told | undefined;
  let group: Group = "others";

  const figures = GROUPS.map(([name, title]) => {
    const [box, dt, dd, calls, accounts] = (["div", "dt", "dd", "b", "small"] as const).map((tag) => document.createElement(tag)) as HTMLElement[];
    [dt!.textContent, calls!.textContent, accounts!.textContent] = [title, "–", "Asking the session"];
    dd!.append(calls!, accounts!);
    box!.append(dt!, dd!);
    return { name, box: box!, calls: calls!, accounts: accounts! };
  });
  $("groups").replaceChildren(...figures.map(({ box }) => box));
  const buttons = GROUPS.map(([name, title]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = title;
    button.onclick = () => {
      group = name;
      draw();
    };
    return [name, button] as const;
  });
  $("callers-of").replaceChildren(...buttons.map(([, button]) => button));

  const nameOf = (contract: string) => known.get(contract) ?? parts.get(contract) ?? short(contract);
  function draw() {
    for (const [name, button] of buttons) button.setAttribute("aria-pressed", String(name === group));
    if (!told) return;
    for (const { name, calls, accounts } of figures) {
      calls.textContent = told[name].calls.toLocaleString("en");
      accounts.textContent = fromHow(told[name]);
    }
    $("callers-note").textContent =
      `Signed calls ${overTime(told)}. The session's operator lists the accounts of its own programs, tests and bots. Everybody else is every account that isn't on that list.`;
    const rows = told[group].newest.map(({ account, contracts, at, tx }) => {
      const to = contracts.map(nameOf).join(", ") || "A new contract";
      return {
        id: `${to} ${tx}`,
        make: () => {
          const line = row([short(account), to, new Date(at).toLocaleTimeString()]);
          line.title = account;
          return line;
        },
      };
    });
    if (!rows.length) {
      const text = none(told[group], overTime(told)), line = row([text]);
      line.firstElementChild!.setAttribute("colspan", "3");
      rows.push({ id: text, make: () => line });
    }
    showRows($("calls"), rows);
  }

  async function read() {
    try {
      const answer = await fetch(`${GATEWAY}/calls`, { cache: "no-store", signal: AbortSignal.timeout(ANSWER_MS) });
      if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
      told = (await answer.json()) as Told;
      draw();
    } catch (e) {
      console.warn("The calls can't be read:", e);
      // Old figures would pass for those of now.
      told = undefined;
      for (const { calls, accounts } of figures) [calls.textContent, accounts.textContent] = ["–", "No answer"];
      const line = row(["The session doesn't say who calls right now. This page goes on asking."]);
      line.firstElementChild!.setAttribute("colspan", "3");
      showRows($("calls"), [{ id: "away", make: () => line }]);
    }
    setTimeout(() => (document.hidden ? document.addEventListener("visibilitychange", () => void read(), { once: true }) : void read()), EVERY_MS);
  }
  draw();
  void read();

  return {
    draw,
    /** Learns what the session's own contracts are called. */
    of(status: Pick<Status, "tokens" | "feeds" | "tasks" | "random" | "keys" | "port">) {
      for (const { symbol, engine } of status.tokens) parts.set(engine, symbol);
      for (const { name, engine } of status.feeds) parts.set(engine, `${name} price`);
      for (const [name, at] of [["Timers", status.tasks], ["Random values", status.random], ["Session keys", status.keys], ["The way to Stellar", status.port]] as const) parts.set(at, name);
      draw();
    },
  };
}
