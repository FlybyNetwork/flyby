import type { StellarNetwork } from "@flyby/sdk";
import { StrKey } from "@stellar/stellar-sdk";
import { able, whyNot } from "../../buttons.ts";
import { onlyCloses } from "../../keypad.ts";
import { exact, Told, typed } from "../../money.ts";
import { pageOf, type SignedIn, type SignIn } from "../../signin.ts";
import { heldThere, payable } from "../../trust.ts";
import { brief } from "../../who.ts";
import { budgetsOf, close, look, open, type Terms } from "../web/budgets.ts";

const DAY_S = 86_400;
/** A browser asks for a passkey only so soon after a press. */
const PRESS_MS = 2000;
const FIELDS = "budget-web";

type Standing = Awaited<ReturnType<typeof look>> & { at: string };

/** What a form asks for, or why it can't be. */
export function termsOf({ agent, to, amount, limit, days }: Record<"agent" | "to" | "amount" | "limit" | "days", string>, token: string): Terms {
  const isAccount = (address: string) => StrKey.isValidEd25519PublicKey(address);
  if (!isAccount(agent)) throw new Told("Paste your program's address. It starts with G and has 56 letters and digits.");
  const shops = to.split(/[\s,]+/).filter(Boolean);
  if (!shops.length || !shops.every(isAccount)) throw new Told("Paste the address that the shop is paid at. It starts with G and has 56 letters and digits.");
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
  let mine: { by: string; all: Standing[]; next: number } | undefined;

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
        void read().catch(console.warn);
      } finally {
        isBusy = false;
        draw();
      }
    };
  }

  /** Asks Stellar for all budgets of whoever is signed in: their address is enough, whatever browser opened them. */
  async function read() {
    const by = signIn.who?.address;
    if (!by) return void (mine = undefined);
    const { all, next } = await budgetsOf(net, by);
    const standing = await Promise.all(all.map(async (at) => ({ ...(await look(net, at)), at })));
    if (by !== signIn.who?.address) return;
    mine = { by, all: standing, next };
    draw();
  }

  function rowOf({ at, left, total, spent, ends, agent }: Standing) {
    const [row, name, state, end] = [document.createElement("li"), document.createElement("a"), document.createElement("span"), document.createElement("button")];
    const seconds = Number(ends) - now() / 1000;
    Object.assign(name, { href: pageOf(at), target: "_blank", rel: "noopener", textContent: brief(at) });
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
    row.append(name, state, end, ...(seconds > 0 ? [command] : []));
    row.title = `For the program ${agent}`;
    return row;
  }

  function draw() {
    const open = mine?.all.filter(({ left }) => left > 0n) ?? [];
    list.replaceChildren(...open.map(rowOf));
    list.hidden = !open.length;
    for (const button of [opens, ...list.querySelectorAll("button")]) able(button, !isBusy);
  }

  press(opens, "Getting it ready", async (isLate) => {
    const terms = termsOf(Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, field.value.trim()])) as Record<keyof typeof fields, string>, token);
    const who = await signIn.need();
    await payable(net, who, token, say);
    if (mine?.by !== who.address) await read();
    const has = await heldThere(net, who.address, token);
    if (terms.total > has) throw new Told(`Your account on Stellar has ${exact(has)} XLM. Enter less, or withdraw some to it under "Your money".`);
    const signer = await who.signer();
    if (who.how === "passkey" && isLate()) return `Ready. Press "${opens.textContent}" once more, and your device asks for your passkey.`;
    say(`Opening it on Stellar. ${confirm(who)}`);
    const at = await open(net, who.address, signer, mine!.next, terms);
    await read();
    return `It's open: ${brief(at)}. Give its address to your program, as below.`;
  });

  onlyCloses(...Object.values(fields));
  form.addEventListener("submit", (e) => e.preventDefault());
  // The page starts over for some who sign in.
  const kept = JSON.parse(sessionStorage.getItem(FIELDS) ?? "{}") as Record<string, string>;
  for (const [name, field] of Object.entries(fields)) {
    if (kept[name]) field.value = kept[name];
    field.addEventListener("change", () => sessionStorage.setItem(FIELDS, JSON.stringify(Object.fromEntries(Object.entries(fields).map(([name, { value }]) => [name, value])))));
  }
  signIn.onChange(() => void read().catch(console.warn));
  void read().catch(console.warn);
  draw();
}
