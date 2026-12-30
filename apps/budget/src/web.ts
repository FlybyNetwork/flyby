import type { StellarNetwork } from "@flyby/sdk";
import { StrKey } from "@stellar/stellar-sdk";
import { able, whyNot } from "../../buttons.ts";
import { onlyCloses } from "../../keypad.ts";
import { exact, Told, typed } from "../../money.ts";
import { pageOf, type SignedIn, type SignIn } from "../../signin.ts";
import { fundedPayer } from "../../passkey.ts";
import { heldThere, payable } from "../../trust.ts";
import { brief } from "../../who.ts";
import { budgetsOf, close, keepReady, look, MOST_SHOPS, open, type Terms } from "../web/budgets.ts";

const DAY_S = 86_400;
/** A browser asks for a passkey only so soon after a press. */
const PRESS_MS = 2000;
const FIELDS = "budget-web";

type Standing = Awaited<ReturnType<typeof look>> & { at: string };
/** So often it asks Stellar again how they stand. */
const AGAIN_MS = 15_000;
/** So long it looks for a new budget, also if none is there yet: an opening whose answer was lost can still land. */
const COMES_MS = 300_000;

/** What a form asks for, or why it can't be. */
export function termsOf({ agent, to, amount, limit, days }: Record<"agent" | "to" | "amount" | "limit" | "days", string>, token: string): Terms {
  const isAccount = (address: string) => StrKey.isValidEd25519PublicKey(address);
  if (!isAccount(agent)) throw new Told("Paste your program's address. It starts with G and has 56 letters and digits.");
  const shops = to.split(/[\s,]+/).filter(Boolean);
  if (!shops.length || !shops.every(isAccount)) throw new Told("Paste the address that the shop is paid at. It starts with G and has 56 letters and digits.");
  if (shops.length > MOST_SHOPS) throw new Told(`A budget can pay ${MOST_SHOPS} shops at most, and these are ${shops.length}.`);
  if (shops.includes(agent)) throw new Told("The shop's address and your program's are the same. The program could then pay itself.");
  const [total, perMinute] = [typed(amount), typed(limit)];
  if (total <= 0n || perMinute <= 0n) throw new Told("Set an amount, and the most at once, above 0.");
  return { agent, token, to: shops, total, perMinute: perMinute < total ? perMinute : total, time: Number(days) * DAY_S };
}

/** What is left of a budget's time, in words. */
export function timeLeft(seconds: number) {
  if (seconds <= 0) return "its time is up";
  for (const [size, name] of [[DAY_S, "day"], [3600, "hour"], [60, "minute"]] as const) {
    const count = Math.floor(seconds / size);
    if (count) return `ends in ${count} ${name}${count > 1 ? "s" : ""}`;
  }
  return "ends in a minute";
}

/** The part of the page for budgets on Stellar, which pay shops on the web. It has buttons and a notice of its own. */
export function startWeb(form: HTMLFormElement, { signIn, net, token, now }: { signIn: SignIn; net: StellarNetwork; token: string; now: () => number }) {
  const part = <T extends HTMLElement>(name: string) => form.querySelector<T>(`[data-web="${name}"]`)!;
  const [notice, list, opens] = [part("notice"), part("list"), part<HTMLButtonElement>("open")];
  const fields = Object.fromEntries((["agent", "to", "amount", "limit", "days"] as const).map((name) => [name, part<HTMLInputElement>(name)])) as Record<"agent" | "to" | "amount" | "limit" | "days", HTMLInputElement>;
  const say = (text: string) => { notice.textContent = text; };
  const confirm = ({ how }: SignedIn) => (how === "wallet" ? "Approve it in your wallet." : "Confirm it with your passkey.");
  let isBusy = false;
  /** The budgets of whoever is signed in, and the number for their next one. Undefined until Stellar has said. */
  let mine: { by: string; all: (Standing | { at: string })[]; next: number } | undefined;
  /** Those that are over and empty, so nothing more comes of them. */
  const gone = new Set<string>();
  /** Whether Stellar didn't say which they have. */
  let isUnknown = false;
  let comesUntil = 0;
  /** Which look was the last to begin, and which the last to be shown: an older one can end after a newer one. */
  let [begun, shown] = [0, 0];

  function press(button: HTMLButtonElement, doing: string, work: (isLate: () => boolean) => Promise<string>) {
    button.onclick = async () => {
      if (isBusy || button.ariaDisabled === "true") return;
      const start = performance.now();
      isBusy = true;
      draw();
      say(doing);
      try {
        say(await work(() => performance.now() - start > PRESS_MS));
      } catch (e) {
        say(whyNot(e, {}, "That didn't work. Look at your budgets below before you try again."));
        // It may have gone through.
        void read();
      } finally {
        isBusy = false;
        draw();
      }
    };
  }

  /** Asks Stellar for all budgets of whoever is signed in: their address is enough, whatever browser opened them. */
  async function read() {
    const by = signIn.who?.address, nth = ++begun;
    if (!by) return void (mine = undefined);
    try {
      const { all, next } = await budgetsOf(net, by);
      const standing = await Promise.all(all.filter((at) => !gone.has(at)).map(async (at) => {
        try {
          return { ...(await look(net, at)), at };
        } catch (e) {
          console.warn("Could not see a budget:", e);
          // One that can't be seen now hides none of the others, nor how it stood before.
          return (mine?.by === by && mine.all.find((one) => one.at === at)) || { at };
        }
      }));
      if (by !== signIn.who?.address || nth < shown) return;
      shown = nth;
      for (const one of standing) if ("left" in one && !one.left && Number((one as Standing).ends) * 1000 < now()) gone.add(one.at);
      [mine, isUnknown] = [{ by, all: standing, next }, false];
    } catch (e) {
      console.warn("Could not look for budgets:", e);
      if (by !== signIn.who?.address || nth < shown) return;
      shown = nth;
      isUnknown = true;
    }
    draw();
  }
  /** Has the money of one stay at hand for shops, as `keepReady` says. It works without, for now, so nobody waits for it. An account of its
   * own sends that, one after the other: Stellar takes an account's transactions in turn, and the owner's shouldn't have to wait. */
  const keeping = new Set<string>();
  let turn = Promise.resolve();
  function keep(one: Standing) {
    if (keeping.has(one.at) || !one.left || Number(one.ends) * 1000 < now()) return;
    keeping.add(one.at);
    turn = turn.then(async () => keepReady(net, await fundedPayer(net, "budget-keeper"), one.at, one)).catch((e) => {
      keeping.delete(one.at);
      console.warn("Could not have a budget's money kept at hand yet:", e);
    });
  }

  function rowOf(one: Standing | { at: string }) {
    const { at } = one;
    const [row, name, state, end] = [document.createElement("li"), document.createElement("a"), document.createElement("span"), document.createElement("button")];
    Object.assign(name, { href: pageOf(at), target: "_blank", rel: "noopener", textContent: brief(at) });
    if (!("left" in one)) {
      state.textContent = "Stellar doesn't say yet what's in it. This page keeps asking.";
      row.append(name, state);
      return row;
    }
    const { left, total, spent, ends, agent } = one;
    const seconds = Number(ends) - now() / 1000;
    state.textContent = `${exact(left)} XLM left, ${exact(spent)} of ${exact(total)} spent, ${timeLeft(seconds)}`;
    Object.assign(end, { type: "button", textContent: seconds > 0 ? "End it now" : "Take back what's left" });
    press(end, "Getting it ready", async (isLate) => {
      const who = await signIn.need();
      await payable(net, who, token, say);
      const signer = await who.signer();
      if (who.how === "passkey" && isLate()) return `Ready. Press "${end.textContent}" once more, and your device asks for your passkey.`;
      say(`Asking Stellar to end it. ${confirm(who)}`);
      const back = await close(net, signer, at);
      await read();
      return `It's over, and ${exact(back)} XLM is back in your account on Stellar.`;
    });
    const command = document.createElement("code");
    command.textContent = `node apps/budget/web/buy.ts ${at} <web address>`;
    row.append(name, state, ...(left ? [end] : []), ...(left && seconds > 0 ? [command] : []));
    row.title = `For the program ${agent}`;
    return row;
  }

  let drawn = "";
  function draw() {
    // What is signed is what they pressed, so it can't be changed until that has ended.
    for (const field of Object.values(fields)) field.inert = isBusy;
    const open = mine?.all.filter((one) => !("left" in one) || one.left > 0n || Number(one.ends) * 1000 > now()) ?? [];
    const stand = [isUnknown, ...open.map((one) => ("left" in one ? [one.at, one.left, one.spent, timeLeft(Number(one.ends) - now() / 1000)] : one.at))].join();
    // The buttons stay as they are while nothing changes, or a press or the keyboard's place in the page could get lost.
    if (stand !== drawn) {
      const rows = open.map(rowOf);
      if (isUnknown) rows.unshift(Object.assign(document.createElement("li"), { textContent: "This page can't see on Stellar right now what budgets you have. It keeps asking." }));
      list.replaceChildren(...rows);
      list.hidden = !rows.length;
      drawn = stand;
    }
    for (const one of open) if ("left" in one) keep(one);
    for (const button of [opens, ...list.querySelectorAll("button")]) able(button, !isBusy);
  }

  press(opens, "Getting it ready", async (isLate) => {
    const terms = termsOf(Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, field.value.trim()])) as Record<keyof typeof fields, string>, token);
    const who = await signIn.need();
    await payable(net, who, token, say);
    if (mine?.by !== who.address || isUnknown) await read();
    if (mine?.by !== who.address || isUnknown) throw new Told("This page can't see on Stellar right now what budgets you have, so none was opened. Try again in a moment.");
    const has = await heldThere(net, who.address, token);
    if (terms.total > has) throw new Told(`Your account on Stellar has ${exact(has)} XLM. Enter less, or withdraw some to it under "Your money".`);
    const signer = await who.signer();
    if (who.how === "passkey" && isLate()) return `Ready. Press "${opens.textContent}" once more, and your device asks for your passkey.`;
    say(`Opening it on Stellar. ${confirm(who)}`);
    comesUntil = performance.now() + COMES_MS;
    const at = await open(net, who.address, signer, mine.next, terms);
    await read();
    return `It's open: ${brief(at)}. Give its address to your program, as below.`;
  });

  onlyCloses(...Object.values(fields));
  form.addEventListener("submit", (e) => e.preventDefault());
  // The page starts over for some who sign in.
  let kept: Record<string, string> = {};
  try {
    kept = JSON.parse(sessionStorage.getItem(FIELDS) ?? "{}");
  } catch (e) {
    // The rest works in a browser that keeps nothing.
    console.warn(e);
  }
  for (const [name, field] of Object.entries(fields)) {
    if (kept[name]) field.value = kept[name];
    field.addEventListener("change", () => {
      try {
        sessionStorage.setItem(FIELDS, JSON.stringify(Object.fromEntries(Object.entries(fields).map(([name, { value }]) => [name, value]))));
      } catch (e) {
        console.warn(e);
      }
    });
  }
  signIn.onChange(() => void read());
  void read();
  setInterval(() => {
    if (!document.hidden && !isBusy && (isUnknown || mine?.all.length || performance.now() < comesUntil)) void read();
  }, AGAIN_MS);
  draw();
}
