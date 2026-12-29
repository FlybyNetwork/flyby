// "Your money": what a player has in the app and on Stellar, and both ways between them. Its look is in panel.css, and its colours are the app's.

import type { Flyby } from "@flyby/sdk";
import type { Account } from "./account.ts";
import { able, choices, whyNot } from "./buttons.ts";
import { onlyCloses } from "./keypad.ts";
import { plain, Told, typed, xlm } from "./money.ts";
import { type Coin, isOld, NoWord, type Out, Purse, sumOf } from "./purse.ts";
import { addressIn, canReceive } from "./recipient.ts";
import { el, NotSignedIn, pageOf, type SignIn, txPage } from "./signin.ts";
import { payable } from "./trust.ts";
import { brief } from "./who.ts";

/** How often both sides are read while the panel is open. */
const [HERE_MS, THERE_MS] = [1000, 5000];
const NAMES: Record<string, string> = { XLM: "Test XLM", TESTUSD: "Test dollars" };

export interface MoneyOptions {
  flyby: Flyby;
  me: Pick<Account, "address" | "account" | "held" | "payOut" | "changed">;
  signIn: Pick<SignIn, "who" | "need" | "onChange">;
  /** The app's, as in the keys it keeps. */
  name: string;
  /** What it plays with. XLM shows also while they have some of it here. */
  coins: string[];
  /** What else is theirs and can't leave yet, such as "$20.00 is in open bets." */
  inPlay?: () => string;
  /** How much of the first coin the app has on its way here by itself. */
  comes?: () => bigint;
  /** Collects what the app owes them, as the panel opens: only what they have here can leave. */
  collect?: () => Promise<unknown>;
  /** Money came or left. */
  changed?: () => void;
  /** The session took some, to be paid out on Stellar. */
  sent?: () => void;
  /** Says that something has arrived, once the panel is closed. */
  say?: (text: string) => void;
}

type Way = "Withdraw" | "Add money";
/** What the player was shown in full, and nothing else is sent. */
interface Confirmed { coin: Coin; amount: bigint; to: string }

/** An address in fours, as a person compares it. */
export const inFours = (address: string) => address.match(/.{1,4}/g)!.join(" ");

/** Returns what opens it. */
export function startMoney({ flyby, me, signIn, name, coins, inPlay = () => "", comes = () => 0n, collect, changed = () => {}, sent = () => {}, say = () => {} }: MoneyOptions) {
  const { network, hub, tokens } = flyby.status;
  const isTestnet = network.passphrase.startsWith("Test");
  const purse = new Purse(flyby, name, me, () => { drawMoves(); changed(); }, arrived);
  const here = new Map<Coin, bigint>(), there = new Map<Coin, { all: bigint; free: bigint }>();
  let [way, coin]: [Way, Coin] = ["Withdraw", purse.coins.find(({ symbol }) => symbol === coins[0])!];
  let [isBusy, isElsewhere] = [false, false];
  let confirmed: Confirmed | undefined;
  /** What was said last of one that has no end yet. */
  let going = "";
  /** What arrived while something else was at work, to be said after it. */
  let late = "";
  /** The newest read of Stellar counts, whichever answer comes last. */
  let latest = 0;

  const title = el("h2", { id: "your-money-title", tabIndex: -1 }, "Your money");
  const sides = el("div", { className: "money-sides" });
  const ways = el("div", { className: "money-row", role: "radiogroup", ariaLabel: "What to do" });
  const which = el("div", { className: "money-row", role: "radiogroup", ariaLabel: "Which coin" });
  const amount = el("input", { id: "money-amount", inputMode: "decimal", autocomplete: "off", enterKeyHint: "done", maxLength: 24, placeholder: "0" });
  const unit = el("span");
  const all = el("button", { type: "button", className: "money-small" }, "All");
  const where = el("p"), elsewhere = el("button", { type: "button", className: "money-link" });
  const address = el("input", { id: "money-address", autocomplete: "off", autocapitalize: "characters", spellcheck: false, enterKeyHint: "done", maxLength: 80, placeholder: "G…" });
  const typedTo = el("div", { className: "money-field" }, el("label", { htmlFor: "money-address" }, "Address on Stellar"), address);
  const terms = el("p", { className: "money-quiet" });
  const go = el("button", { type: "button", className: "money-go" });
  const form = el("div", { className: "money-form" }, ways, which,
    el("div", { className: "money-field" }, el("label", { htmlFor: "money-amount" }, "Amount"), el("div", { className: "money-amount" }, amount, unit, all)),
    where, typedTo, elsewhere, terms, go);
  const check = el("h3", { tabIndex: -1 }, "Is this the right address?");
  const full = el("p", { className: "money-full" }), opens = el("p");
  const last = el("button", { type: "button", className: "money-go" }), back = el("button", { type: "button", className: "money-second" }, "Go back");
  const confirm = el("div", { className: "money-form", hidden: true }, check, full, opens,
    el("p", {}, "It can't be undone. An address at an exchange usually needs a memo, which we can't send, and without it the money may be lost."), last, back);
  const status = el("p", { className: "money-status", role: "status" });
  const moves = el("ul", { className: "money-moves", ariaLabel: "What you sent" });
  const close = el("button", { type: "button", className: "money-close", ariaLabel: "Close" }, "×");
  const dialog = el("dialog", { id: "your-money" }, el("div", { className: "money-box" }, title,
    el("p", { className: "money-quiet" }, "In the app, your money is held by Flyby's contract on Stellar. Withdraw sends it to an account on Stellar."),
    el("details", {}, el("summary", {}, "How it works"),
      el("p", { className: "money-quiet" }, "The session keeps count of what's yours, so playing needs no transaction on Stellar. When you withdraw, Flyby's operator signs the payout and the contract pays it. Add money is a payment from your account to that contract.")),
    sides, form, confirm, status, moves, close));
  dialog.setAttribute("aria-labelledby", title.id);
  document.body.append(dialog);

  const tell = (text: string) => { status.textContent = text; };
  /** What was said while the panel was closed, for the next time it opens. */
  let missed = "";
  /** For what they have to hear also if they closed the panel. */
  function report(text: string) {
    tell(text);
    if (dialog.open) return;
    missed = text;
    say(text);
  }
  const link = (href: string, text: string, label = text) => el("a", { href, target: "_blank", rel: "noopener", ariaLabel: label }, text);
  const accountText = () => {
    const to = signIn.who!.address;
    return isTestnet ? link(pageOf(to), brief(to), `${brief(to)}, see it on Stellar`) : brief(to);
  };
  /** The coins shown since the panel opened. They stay until it closes, or what was typed for one would go out in another. */
  const stay = new Set<Coin>();
  /** The app's own coins, and XLM that they have here. The faucet gives test dollars to everybody, so those say nothing. */
  const shown = () => purse.coins.filter((one) => coins.includes(one.symbol) || stay.has(one) || (one.symbol === "XLM" && here.get(one)));
  const nameOf = ({ symbol }: Coin) => NAMES[symbol] ?? symbol;

  function side(label: string, foot: (string | Node)[], sum: (coin: Coin) => bigint | undefined) {
    const rows = shown().map((one) => {
      const now = sum(one);
      return el("p", { className: "money-sum" }, el("b", {}, now === undefined ? "–" : xlm(now)), ` ${one.symbol}`);
    });
    return el("section", { ariaLabel: label }, el("h3", {}, label), ...rows, el("p", { className: "money-quiet" }, ...foot));
  }

  let drawnSides = "", drawnCoins = "";
  function draw() {
    const { who } = signIn;
    if (!who) return void (dialog.open && dialog.close());
    const now = [who.address, inPlay(), ...shown().map((one) => `${one.symbol} ${here.get(one)} ${there.get(one)?.all}`)].join();
    // What did not change stays, or the keyboard would lose its place on the link.
    if (now !== drawnSides) {
      drawnSides = now;
      sides.replaceChildren(
        side("In this app", [["Ready to use.", inPlay()].filter(Boolean).join(" ")], (one) => here.get(one)),
        side("On Stellar", ["Account ", accountText()], (one) => there.get(one)?.all),
      );
    }
    if (dialog.open) for (const one of shown()) stay.add(one);
    if (!shown().includes(coin)) {
      coin = shown()[0]!;
      amount.value = "";
    }
    const names = shown().map(({ symbol }) => symbol).join();
    if (names !== drawnCoins) {
      drawnCoins = names;
      which.replaceChildren();
      choices(which, shown(), coin, nameOf, (one) => { coin = one; edited(); });
    }
    which.hidden = shown().length < 2;
    form.hidden = !!confirmed;
    confirm.hidden = !confirmed;
    const isOut = way === "Withdraw";
    unit.textContent = coin.symbol;
    where.replaceChildren(isOut ? "To your account " : "From your account ", accountText());
    where.hidden = isOut && isElsewhere;
    typedTo.hidden = !isOut || !isElsewhere;
    elsewhere.hidden = !isOut;
    elsewhere.textContent = isElsewhere ? "Send to my own account" : "Send to another address";
    terms.textContent = isOut ? "No fee. It usually takes about 5 seconds, and longer the first time or while many withdraw."
      : `${who.how === "passkey" ? "No fee." : "Stellar's fee is about 0.001 XLM."} It usually takes about 5 seconds once you approve it.${coin.symbol === "XLM" && who.how === "wallet" ? " About 2 XLM stays there, for the account itself and the fee." : ""}`;
    go.textContent = `${isOut ? isElsewhere ? "Check the address" : "Withdraw" : "Add"}${isOut && isElsewhere ? "" : wanted()}`;
    for (const one of [go, last, back, all, elsewhere]) able(one, !isBusy);
    amount.readOnly = address.readOnly = isBusy;
  }
  /** What is in the field, if it is an amount. */
  function wanted() {
    try {
      return ` ${plain(typed(amount.value))} ${coin.symbol}`;
    } catch {
      return "";
    }
  }
  /** Something else is asked for now, so what was confirmed no longer is. */
  function edited() {
    confirmed = undefined;
    if (!isBusy) tell("");
    draw();
  }

  function drawMoves() {
    const first = purse.coins.find(({ symbol }) => symbol === coins[0])!;
    const coming = [...purse.coins.map((one) => [one, purse.coming(one)] as const), [first, comes()] as const].filter(([, sum]) => sum);
    const text = [...coming.map(([{ symbol }, sum]) => `${sum} ${symbol}`), JSON.stringify(purse.outs.map((out) => [out, isOld(out)]))].join();
    if (moves.dataset.now === text) return;
    moves.dataset.now = text;
    moves.replaceChildren(...coming.map(([{ symbol }, sum]) => el("li", {}, `You approved ${plain(sum)} ${symbol} from Stellar. It isn't here yet.`)), ...purse.outs.map((out) => {
      const to = out.to === me.account ? "your account" : brief(out.to);
      const says = out.isPaid ? `${sumOf(out)} arrived at ${to}. ` : out.isBack ? `${sumOf(out)} to ${to} wasn't sent. ` : out.total ? `${sumOf(out)} is on its way to ${to}. `
        : isOld(out) ? `${sumOf(out)} to ${to}: we can't tell whether it went out. Look at the account, and remove this once you know. ` : `${sumOf(out)} to ${to}: looking up whether it went out. `;
      const look: Node[] = !isTestnet || !(out.isPaid || isOld(out)) ? [] : [out.tx ? link(txPage(out.tx), "See the transaction") : link(pageOf(out.to), "See the account")];
      if (isOld(out)) look.push(el("button", { type: "button", className: "money-link", ariaLabel: `Remove ${sumOf(out)} to ${to} from this list`, onclick: () => { purse.dismiss(out.id); title.focus(); } }, "Remove"));
      const when = new Date(out.at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
      return el("li", {}, `${when} `, says, ...look.flatMap((one) => [one, " "]));
    }));
  }

  /** Reads what they have here. */
  async function readHere() {
    drawMoves();
    await Promise.all(purse.coins.map(async (one) => here.set(one, await me.held(one.engine)))).catch((e) => console.warn("Could not read the balance:", e));
    draw();
  }
  async function readThere() {
    const mine = ++latest;
    if (!signIn.who) return;
    const read = await Promise.all(purse.coins.map(async (one) => [one, await purse.there(one)] as const)).catch((e) => void console.warn("Could not read the account on Stellar:", e));
    if (mine !== latest || !read) return;
    for (const [one, now] of read) there.set(one, now);
    draw();
  }
  async function keep(read: () => Promise<void>, ms: number, opening: number) {
    while (dialog.open && opening === openings) {
      if (!document.hidden) await read();
      await new Promise((done) => setTimeout(done, ms));
    }
  }

  function ended(text: string, how: (text: string) => void) {
    how(`${text}${late}`.trim());
    if (text === going) going = status.textContent;
    late = "";
  }
  /** One at a time, and what went wrong is said. */
  async function at(work: () => Promise<string | void>) {
    if (isBusy) return;
    isBusy = true;
    draw();
    try {
      ended((await work()) ?? "", tell);
    } catch (e) {
      // What may have left is never an unknown error: the purse keeps it, and says so.
      ended(whyNot(e, {}, "That didn't go through, and nothing was sent. Try again."), report);
    } finally {
      isBusy = false;
      draw();
      void readHere();
      void readThere();
      // Another tab may have come first, and the page behind this one still shows what it had.
      changed();
    }
  }
  const stillOpen = () => {
    if (!dialog.open) throw new Told("Nothing was sent, as you closed this before it was ready.");
  };

  /** The amount in the field, or it says what is wrong with it. More than `most` is refused, if that is known. */
  function asked(most: bigint | undefined, lacks: string) {
    const sum = typed(amount.value);
    if (most !== undefined && sum > most) throw new Told(`${lacks} ${plain(most)} ${coin.symbol}.`);
    return sum;
  }

  async function withdraw({ coin, amount: sum, to }: Confirmed) {
    const isOwn = to === me.account;
    if (isOwn) await payable(network, await signIn.need(), coin.stellar, tell);
    stillOpen();
    // Asked again, as the account may have changed since it was shown.
    if (!isOwn) await canReceive(to, { net: network, ours: { hub, tokens }, token: coin.stellar, symbol: coin.symbol, amount: sum });
    stillOpen();
    const out = await purse.withdraw(coin, to, sum, tell, stillOpen).catch((e) => {
      if (e instanceof NoWord) going = whyNot(e);
      throw e;
    });
    amount.value = "";
    // It has left, and nothing from here on may say otherwise.
    try {
      sent();
    } catch (e) {
      console.warn(e);
    }
    return going = out.isPaid ? arrival(out) : `${sumOf(out)} is on its way to ${isOwn ? "your account" : brief(to)}.`;
  }
  const arrival = (out: Out) => `${sumOf(out)} has arrived at ${out.to === me.account ? "your account" : brief(out.to)}.`;
  function arrived(out: Out) {
    const text = arrival(out);
    void readThere();
    if (!dialog.open) return say(text);
    // What was said since stays before it, such as why a later one was refused.
    if (isBusy) late += ` ${text}`;
    else if (["", going].includes(status.textContent)) tell(going = text);
    else tell(`${status.textContent} ${text}`);
  }

  async function add() {
    const bringing = coin, sum = asked(there.get(coin)?.free, "Your account on Stellar can send");
    const what = `${plain(sum)} ${bringing.symbol}`;
    const who = await signIn.need();
    tell("Getting your account on Stellar ready");
    try {
      const isHere = await purse.bring(who, bringing, sum, {
        asks: () => {
          stillOpen();
          tell(`Approve ${what} ${who.how === "wallet" ? "in your wallet" : "with your passkey"}`);
        },
        waits: () => tell("Your other tab is at it. If it asks you to approve, do that there"),
        sent: () => tell(`Stellar has it. ${what} is on its way here`),
      });
      if (!isHere) return "Your other tab is done, so nothing was sent from this one. Your balance shows what came.";
      if (isHere !== sum) return `${plain(isHere)} ${bringing.symbol} from before is here. Your ${what} wasn't sent, so press again to add that too.`;
      amount.value = "";
      if (!dialog.open) say(`${what} from Stellar is here.`);
      return `${what} is here.`;
    } catch (e) {
      // One that is still kept may come.
      if (!purse.coming(bringing) || e instanceof Told) throw e;
      console.warn("No answer to the deposit:", e);
      void purse.resume(who, came);
      throw new Told(`No answer yet for your ${what}. This page goes on asking, also if you open it again later.`);
    }
  }
  const came = (text: string) => {
    changed();
    report(text);
  };

  go.onclick = () => void at(async () => {
    if (way === "Add money") return add();
    const sum = asked(here.get(coin), "To withdraw, you have");
    if (!isElsewhere) return withdraw({ coin, amount: sum, to: (await signIn.need()).address });
    const ours = { hub, tokens }, to = addressIn(address.value, ours);
    if (to === me.account) return withdraw({ coin, amount: sum, to });
    tell("Looking up that address");
    const it = { coin, amount: sum, to }, shows = await canReceive(to, { net: network, ours, token: coin.stellar, symbol: coin.symbol, amount: sum });
    stillOpen();
    confirmed = it;
    full.textContent = inFours(to);
    opens.textContent = shows.opens ? "There's no account at this address yet. Sending this opens it. If it should be there already, the address is wrong." : "";
    opens.hidden = !shows.opens;
    last.textContent = `Send ${plain(sum)} ${coin.symbol} to this address`;
    draw();
    check.focus();
  });
  last.onclick = () => {
    const it = confirmed;
    if (it) void at(() => withdraw(it).finally(() => {
      confirmed = undefined;
      draw();
      if (dialog.open) title.focus();
    }));
  };
  back.onclick = () => {
    if (isBusy) return;
    edited();
    address.focus();
  };
  elsewhere.onclick = () => {
    if (isBusy) return;
    isElsewhere = !isElsewhere;
    edited();
    if (isElsewhere) address.focus();
  };
  all.onclick = () => {
    const most = way === "Withdraw" ? here.get(coin) : there.get(coin)?.free;
    if (isBusy || most === undefined) return;
    amount.value = most ? plain(most) : "";
    edited();
    if (!most) tell(way === "Withdraw" ? `You have no ${coin.symbol} here.` : `Your account on Stellar has no ${coin.symbol} to send.`);
  };
  amount.oninput = address.oninput = edited;
  onlyCloses(amount, address);
  const mark = choices(ways, ["Withdraw", "Add money"] as const, way, (one) => one, turn);
  function turn(to: Way) {
    way = to;
    amount.value = "";
    edited();
    // Made ready before the press, as a browser asks for a passkey only right after one.
    if (to === "Add money" && signIn.who?.how === "passkey") signIn.who.signer().catch((e) => console.warn("The account is not ready yet:", e));
  }
  close.onclick = () => dialog.close();
  // The box fills the dialog, so only a press beside it is on the dialog itself.
  dialog.onclick = (e) => { if (e.target === dialog && !isBusy) dialog.close(); };

  let openings = 0;
  signIn.onChange((who) => {
    [there, here].forEach((all) => all.clear());
    latest++;
    if (who) void purse.resume(who, came);
    draw();
  });
  /** One tab may have left it to the others. */
  const follow = () => {
    drawMoves();
    if (signIn.who) void purse.resume(signIn.who, came);
  };
  addEventListener("storage", follow);
  follow();

  return {
    purse,
    /** How much of the app's first coin was approved to come here and hasn't been seen yet. */
    coming: () => purse.coming(purse.coins.find(({ symbol }) => symbol === coins[0])!),
    /** Whether they have it open, or something is being approved or sent. */
    isInUse: () => isBusy || dialog.open,
    async open(to: Way = "Withdraw") {
      try {
        await signIn.need();
      } catch (e) {
        if (e instanceof NotSignedIn) return;
        throw e;
      }
      if (dialog.open) return;
      if (!isBusy) {
        stay.clear();
        mark(to);
        turn(to);
        tell(missed);
      }
      missed = "";
      follow();
      dialog.showModal();
      draw();
      title.focus();
      const opening = ++openings;
      void collect?.().catch((e) => console.warn("Could not collect:", e));
      void keep(readHere, HERE_MS, opening);
      void keep(readThere, THERE_MS, opening);
    },
  };
}
