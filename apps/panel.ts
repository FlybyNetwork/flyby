// "Your money": what a player has in the app and on Stellar, and both ways between them. Its look is in panel.css, and its colours are the app's.

import type { Flyby } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import type { Account } from "./account.ts";
import { able, choices, whyNot } from "./buttons.ts";
import { onlyCloses } from "./keypad.ts";
import { plain, Told, typed, xlm } from "./money.ts";
import { neverPaid, SILENT, whyLate } from "./payouts.ts";
import { amountOf, Before, type Coin, Elsewhere, hasEnd, isUnknown, NoWord, type Out, Purse, stillComing, sumOf, unsent } from "./purse.ts";
import { addressIn, canReceive, OPENS_IT } from "./recipient.ts";
import { el, NotSignedIn, pageOf, type SignIn, txPage } from "./signin.ts";
import { checkFrozen, CONFIRM, inTime, isTrusting, isXlm, payable, roomFor } from "./trust.ts";
import { saveWayOut } from "./wayout.ts";
import { brief, isKnown, isRefused, know } from "./who.ts";
import { forRest } from "./why.ts";

/** How often both sides are read while the panel is open. */
const [HERE_MS, THERE_MS] = [1000, 5000];
/** So long a log-out waits for what they have elsewhere, of its three seconds in all: the balance comes last. */
const OTHERS_MS = 2000;
const NAMES: Record<string, string> = { XLM: "Test XLM", TESTUSD: "Test dollars" }, UNITS: Record<string, string> = { XLM: "test XLM", TESTUSD: "test dollars" };
/** Each stands under the side that the money leaves, and points to the other. */
const WAYS = { Withdraw: "Withdraw to Stellar →", "Add money": "← Add to this app" };

export interface MoneyOptions {
  flyby: Flyby;
  me: Pick<Account, "address" | "account" | "held" | "payOut" | "changed"> & Partial<Pick<Account, "behind" | "askBehind">>;
  signIn: Pick<SignIn, "who" | "need" | "onChange" | "alsoStays">;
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
  /** Says that something has arrived, once the panel is closed. `false` says that it couldn't now, and is told again later. */
  say?: (text: string) => unknown;
}

type Way = keyof typeof WAYS;
const WAITS = "is waiting, as your account on Stellar can't take it yet.";
/** What the player was shown in full, and nothing else is sent. */
interface Confirmed { coin: Coin; amount: bigint; to: string }
/** How a deposit from before ended. */
interface Came { symbol: string; text: string }

/** An address in fours, as a person compares it. */
export const inFours = (address: string) => address.match(/.{1,4}/g)!.join(" ");

/** Returns what opens it. */
export function startMoney({ flyby, me, signIn, name, coins, inPlay = () => "", comes = () => 0n, collect, changed: hears = () => {}, sent = () => {}, say = () => {} }: MoneyOptions) {
  const { network, hub, tokens } = flyby.status;
  const isTestnet = network.passphrase.startsWith("Test");
  /** Nothing about money ends because the page around it fails. */
  const changed = () => {
    try {
      hears();
    } catch (e) {
      console.warn("The page could not take in what changed:", e);
    }
  };
  const purse = new Purse(flyby, name, me, () => { catchUp(); draws(); changed(); }, over);
  const coinOf = (symbol: string) => purse.coins.find((one) => one.symbol === symbol)!;
  const here = new Map<Coin, bigint>(), there = new Map<Coin, { all: bigint; free: bigint }>();
  let [way, coin]: [Way, Coin] = ["Withdraw", purse.coins.find(({ symbol }) => symbol === coins[0])!];
  let [isBusy, isElsewhere] = [false, false];
  let confirmed: Confirmed | undefined;
  /** What waits to hear that the account is theirs, and sends nothing before. */
  let asking: { it: Confirmed; done: () => void; failed: (e: Error) => void } | undefined;
  /** How often it was opened, and in which of these the button was pressed. */
  let [openings, pressed] = [0, 0];
  /** What the last press came to, or is at. Of the withdrawal that it sent, `out` alone, it says what has become of that by now. What `isOpen`
   * has no answer yet, and stands until there is one to that same withdrawal, or deposit of `symbol`. `isShort` goes with any news. */
  let word: { text?: string; out?: Out; symbol?: string; isOpen?: boolean; isShort?: boolean } = {};
  /** What ended since, the newest first, which is said before that. */
  let news: (Out | Came)[] = [];
  /** Whether some of it was said while the panel was closed, so that it stands there as it opens. */
  let isMissed = false;
  /** Whether a deposit was on its way when this was drawn last. */
  let isComing = false;
  /** What is on its way to an account that can't take it yet, by coin and account. */
  /** What can't be paid yet, and whether that is because it's frozen there. */
  const waiting = new Map<string, boolean>(), keyOf = (out: Out) => `${purse.tokenOf(out)} ${out.to}`;
  /** What the session said of itself last, or nothing if it didn't answer, and which look that was. */
  let [session, told]: [Parameters<typeof whyLate>[0] | undefined, number] = [{}, 0];
  /** The newest read of Stellar counts, whichever answer comes last. */
  let latest = 0, anew = 0;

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
    where, typedTo, elsewhere);
  const check = el("h3", { tabIndex: -1 });
  const full = el("p", { className: "money-full" }), opens = el("p"), warns = el("p");
  const last = el("button", { type: "button", className: "money-go" }), back = el("button", { type: "button", className: "money-second" }, "Go back");
  const confirm = el("div", { className: "money-form", hidden: true }, check, full, opens, warns, last, back);
  const status = el("p", { className: "money-status", role: "status" });
  const moves = el("ul", { className: "money-moves", ariaLabel: "What you sent" });
  const close = el("button", { type: "button", className: "money-close", ariaLabel: "Close" }, "×");
  const about = el("p", { className: "money-quiet" }, "Money in this app is ready to use. Withdraw it to have it in your own Stellar account.");
  const link = (href: string, text: string, label = text) => el("a", { href, target: "_blank", rel: "noopener", ariaLabel: label }, text);
  const how = el("details", {}, el("summary", {}, "How it works"),
    el("p", { className: "money-quiet" }, "Until you withdraw it, your money is held by Flyby's contract on Stellar, and Flyby keeps count of what's yours. So nothing you do in the app needs a transaction on Stellar. When you withdraw, Flyby signs the payout and the contract pays it. Adding money is a payment from your account to that contract."));
  // Only for a hub that lets players leave by themselves.
  if (flyby.status.link?.results) {
    how.append(
      el("p", { className: "money-quiet" }, "If Flyby ever went silent for a day, you could get your money from the contract yourself, as it stood when Flyby last posted the results on Stellar. For that you need a file with this app's key. Keep it to yourself: whoever has it can use your money here. Save it while the session runs: once a new one has taken its place, this app can't always make it for you. ",
        link("https://flyby.network/leave/", "How to use it")),
      el("button", { type: "button", className: "money-link", onclick: () => { saveWayOut(flyby, name); purse.saved(); } }, "Save the file"));
  }
  const dialog = el("dialog", { id: "your-money" }, el("div", { className: "money-box" }, el("div", { className: "money-head" }, title, close),
    about, how, sides, form, confirm, el("div", { className: "money-foot" }, el("div", { className: "money-says" }, terms, status), go), moves));
  dialog.setAttribute("aria-labelledby", title.id);
  document.body.append(dialog);

  /** Takes back what the last press came to, once that is over. */
  function settles() {
    const { out, symbol, isOpen, isShort } = word;
    if (isShort ? news.length : isOpen && news.some((one) => "text" in one ? one.symbol === symbol : one.id === out?.id)) word = {};
    // Another tab saw it through, and says how it ended.
    else if (symbol && !purse.coming(coinOf(symbol))) word.text = `What you added from Stellar isn't on its way any more. Your balance shows what came.`;
  }
  /** Draws what is said, always from the records: one that another tab removed is not spoken of any more. */
  function draws() {
    settles();
    const of = (it: Out) => {
      const now = purse.all.find(({ id }) => id === it.id);
      return now && (word.text && it === word.out ? word.text : endOf(now));
    };
    status.textContent = [...(isBusy ? [] : news).map((one) => "text" in one ? one.text : of(one)), word.out ? of(word.out) : word.text].filter(Boolean).join(" ");
    drawMoves();
    if (isBusy) return;
    const was = isComing;
    isComing = purse.coins.some((one) => purse.coming(one));
    // It may have been pressed in another tab, and what is typed here be meant as that one.
    if (was && !isComing && way === "Add money") {
      amount.value = "";
      draw();
    }
  }
  const tell = (text: string) => {
    word = { text };
    draws();
  };
  function adds(...all: (Out | Came)[]) {
    // What was said before they closed it is old by the time they open it again.
    if (!dialog.open && !isBusy && !isMissed) [word, news] = [{}, []];
    if (!dialog.open) isMissed = true;
    news = [...all, ...news.filter((one) => "text" in one || !all.some((other) => "id" in other && other.id === one.id))];
    draws();
  }
  /** Who is logged in is in a cookie that all our apps share, so the app shows the whole address until it has paid to that account, or has had
   * something from it. */
  const isTheirs = (to: string) => isKnown(name, to) || purse.all.some((out) => out.to === to && out.total);
  const accountText = (isWhole = false) => {
    const to = signIn.who!.address;
    if (isWhole && !isTheirs(to)) return inFours(to);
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
      return el("p", { className: "money-sum" }, el("b", {}, now === undefined ? "–" : one.symbol === "TESTUSD" ? amountOf(now - now % 100_000n, one.symbol) : xlm(now)), " ", el("span", {}, UNITS[one.symbol] ?? one.symbol));
    });
    return el("section", { ariaLabel: label }, el("h3", {}, label), ...rows, el("p", { className: "money-quiet" }, ...foot));
  }

  let drawnSides = "", drawnCoins = "";
  function draw() {
    const { who } = signIn;
    if (asking && (confirmed !== asking.it || who?.address !== asking.it.to)) {
      asking.failed(new Told("Nothing was sent, as you didn't say that it's your account."));
      asking = undefined;
    }
    if (!who) return void (dialog.open && dialog.close());
    const now = [who.address, inPlay(), ...shown().map((one) => `${one.symbol} ${here.get(one)} ${there.get(one)?.all}`)].join();
    // What did not change stays, or the keyboard would lose its place on the link.
    if (now !== drawnSides) {
      drawnSides = now;
      sides.replaceChildren(
        side("In this app", [inPlay()], (one) => here.get(one)),
        side("On Stellar", ["Your account ", accountText()], (one) => there.get(one)?.all),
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
      choices(which, shown(), coin, nameOf, (one) => { if (!isBusy) { coin = one; edited(); } });
    }
    which.hidden = shown().length < 2;
    form.hidden = !!confirmed;
    confirm.hidden = !confirmed;
    const isOut = way === "Withdraw", isEmpty = isOut && here.get(coin) === 0n;
    // An app with two coins trades one for the other, and gives neither.
    const isGiven = coins.length === 1 && coin.symbol === coins[0];
    unit.textContent = UNITS[coin.symbol] ?? coin.symbol;
    where.replaceChildren(isOut ? "To your account " : "From your account ", accountText(true));
    where.hidden = isOut && isElsewhere;
    typedTo.hidden = !isOut || !isElsewhere;
    elsewhere.hidden = !isOut;
    // The last look has its buttons behind its warning, and leaves the room for that.
    for (const one of [about, how, go, terms]) one.hidden = !!confirmed;
    elsewhere.textContent = isElsewhere ? "Send to my own account" : "Send to another address";
    // What is said takes its place.
    terms.textContent = isEmpty ? `Nothing to withdraw right now.${inPlay() || !isGiven ? "" : " The app gives you new test money when you go on."}` : isOut ? `No fee. ${late(coin.symbol)?.text ?? "It usually takes about 5 seconds, and longer the first time or while many withdraw."}`
      : `${who.how === "passkey" ? "No fee." : "Stellar's fee is about 0.001 XLM."} It usually takes about 5 seconds once you approve it.${coin.symbol === "XLM" && who.how === "wallet" ? " About 2 XLM stays there, for the account itself and the fee." : ""}`;
    go.textContent = `${isOut ? isElsewhere ? "Check the address" : "Withdraw" : "Add"}${isEmpty || (isOut && isElsewhere) ? "" : wanted()}`;
    for (const one of [go, last, back, all, elsewhere, ...ways.children, ...which.children]) able(one as HTMLButtonElement, !isBusy && !(one === go && isEmpty));
    amount.readOnly = address.readOnly = isBusy;
  }
  /** What is in the field, if it is an amount. */
  function wanted() {
    try {
      return ` ${amountOf(typed(amount.value), coin.symbol)}`;
    } catch {
      return "";
    }
  }
  /** Something else is asked for now, so what was confirmed no longer is. */
  function edited() {
    confirmed = undefined;
    if (!isBusy) {
      news = [];
      tell("");
    }
    draw();
  }

  const remove = (what: string, gone: () => void) => el("button", { type: "button", className: "money-link", ariaLabel: `Remove ${what} from this list`, onclick: () => {
    try {
      gone();
    } catch (e) {
      const why = e instanceof Told ? e.message : undefined;
      if (!why) throw e;
      tell(why);
    }
    title.focus();
  } }, "Remove");
  /** What an earlier session owes can be had with its file alone, so nothing of it leaves the list before that is saved, or its hub is known to have no such way. */
  const mayGo = (old?: Purse) => !old || old.canLeave === false || old.hasFile;
  const sumsOf = (sums: Purse["due"] = []) => sums.map(({ sum, symbol }) => amountOf(sum, symbol)).join(" and ");
  const file = (old: Purse, seed?: Uint8Array<ArrayBuffer>) => [
    el("button", { type: "button", className: "money-link", onclick: () => {
      saveWayOut(old.session, name, `-${old.session.status.operator}${seed ? "-older" : ""}`, seed);
      if (!seed) old.saved();
    } }, "Save that session's file"), " ", link("https://flyby.network/leave/", "How to use it"),
    ...(old.isWhole ? [] : [" This browser doesn't know all of that session's tokens. The file doesn't name them all, and there may be more for you."]),
  ];
  const isIn = (old: Purse, { symbol }: { symbol: string }) => !!old.due?.some((one) => one.symbol === symbol);
  /** Whether it was taken out with that session's file, as the hub counts nothing of that coin any more. */
  const isTaken = (out: Out) => {
    const old = purse.from(out);
    return !!(out.isOver && old?.canLeave && old.isWhole && old.due && !isIn(old, out));
  };
  const isOwed = (out: Out) => !isTaken(out) && (isUnknown(out) || !!out.isOver || (!!purse.from(out) && !hasEnd(out)));
  const waitsFor = (out: Out) => (isUnknown(out) ? "has no answer yet" : "isn't paid yet");
  const restOf = (old: Purse, out: Out) => BigInt(out.amount) - (old.arrived.get(out.id) ?? 0n);
  /** The withdrawals that are surely a part of what the hub counts: all of one coin fit in it, less what has arrived. */
  const partsOf = (old: Purse) => {
    const sure = old.outs.filter((out) => !isUnknown(out) && !hasEnd(out));
    return sure.filter(({ symbol }) => sure.filter((out) => out.symbol === symbol).reduce((all, out) => all + restOf(old, out), 0n) <= (old.due?.find((one) => one.symbol === symbol)?.sum ?? 0n));
  };
  const inIt = (old: Purse) => {
    const parts = partsOf(old).map((out) => `${amountOf(restOf(old, out), out.symbol)} is a withdrawal that isn't paid yet`).join(" and ");
    return parts && `of that, ${parts}`;
  };
  /** At a log-out also what may be a part of it or not, never as a sum beside it. */
  const besides = (old: Purse) => {
    const text = [inIt(old), ...old.outs.filter((out) => isOwed(out) && isIn(old, out) && !partsOf(old).some(({ id }) => id === out.id)).map((out) => `a withdrawal of ${amountOf(restOf(old, out), out.symbol)} ${waitsFor(out)}`),
      ...purse.lost.filter((one) => one.old === old && isIn(old, one)).map(({ symbol, sum }) => `nobody can tell whether the ${amountOf(sum, symbol)} that you approved were taken`)].filter(Boolean).join("; ");
    return text && ` (${text})`;
  };
  /** What their keys from before still have on this session, by coin. */
  const behind = () => purse.coins.map(({ symbol, engine }) => [[...me.behind?.values() ?? []].reduce((all, { token, amount = 0n }) => (token === toBase58(engine) ? all + amount : all), 0n), symbol] as const)
    .filter(([sum]) => sum).map(([sum, symbol]) => amountOf(sum, symbol));
  /** What an earlier session still has for them, over the lines of what is open there. */
  function linesOf(old: Purse) {
    const { due, older } = old, counts = (text: string) => `The hub ${text} for you from an earlier session, as of its last results. `;
    if (!due) return [el("li", {}, "Stellar hasn't said yet what an earlier session still has for you. This page goes on asking. ", ...(old.canLeave ? file(old) : []))];
    if (!old.canLeave) return [];
    return [
      ...(due.length ? [el("li", {}, counts(`still counts ${sumsOf(due)}`), inIt(old) && `${inIt(old).replace("of", "Of")}. `, "You can take it out with that session's file. ", ...file(old))]
        // Only XLM is known of one that has more.
        : old.listed || !old.isWhole ? [el("li", {}, counts(old.isWhole ? "counts nothing more" : "counts no XLM"), ...file(old))] : []),
      ...older.map(({ seed, sums }) => el("li", {}, counts(`still counts ${sumsOf(sums)}`), "You had that under keys from before, so it has a file of its own. ", ...file(old, seed))),
    ];
  }
  function drawMoves() {
    if (dialog.open) void purse.lookBefore();
    const first = purse.coins.find(({ symbol }) => symbol === coins[0])!;
    // While one is being added, the panel tells how far it is.
    const coming = [...purse.coins.map((one) => [one, isBusy && way === "Add money" && one === coin ? 0n : purse.coming(one)] as const), [first, comes()] as const].filter(([, sum]) => sum);
    /** What the panel says of one right now isn't said again beside it. */
    const all = purse.all.filter((out) => !purse.from(out) || !hasEnd(out) || out.isOver), said = all.find((out) => status.textContent === endOf(out));
    const { lost } = purse;
    const text = [...coming.map(([{ symbol }, sum]) => `${sum} ${symbol}`), ...behind(), JSON.stringify(all.map((out) => [out, purse.isLost(out), isWaiting(out) && waits(out), onWay(out), purse.isUnkept(out)])), said?.id, ...lost.map(({ place }) => place), ...purse.before.map((old) => `${old.canLeave} ${old.hasFile} ${old.due && [old.due, ...old.older.map(({ sums }) => sums)].map(sumsOf)}`)].join();
    if (moves.dataset.now === text) return;
    moves.dataset.now = text;
    moves.replaceChildren(...coming.map(([{ symbol }, sum]) => el("li", {}, `You approved ${amountOf(sum, symbol)} from Stellar. It isn't here yet.`)), ...behind().map((text) => el("li", {}, `${text} is still under keys that you had before. This page brings it here, and tries again each time it loads.`)), ...all.filter((out) => !purse.from(out)).map(row), ...purse.before.flatMap((old) => [...linesOf(old), ...all.filter((out) => purse.from(out) === old).map(row), ...lost.filter((one) => one.old === old).map(lostRow)]));
    function row(out: Out) {
      const to = toOf(out), old = purse.from(out), isNameless = !!old && !hasEnd(out) && !purse.tokenOf(out);
      // A file that doesn't name its token can't get it out.
      const goes = mayGo(old) && (!isNameless || old!.canLeave === false);
      const says = out.id === said?.id ? `${sumOf(out)} to ${to}. ` : out.isPaid ? `${sumOf(out)} arrived at ${to}. ` : out.isBack ? `${sumOf(out)} to ${to} wasn't sent. ` : out.isOver ? `${sumOf(out)} to ${to}: ${neverPaid(!!old)} ` : out.total ? isNameless ? `${sumOf(out)} left for ${to} in an earlier session. This browser can't tell which token that was, so we can't look up whether it arrived. Look at the account${goes ? ", and remove this once you know" : ""}. ` : isWaiting(out) ? `${sumOf(out)} ${waits(out)} ` : `${sumOf(out)} ${onWay(out)} `
        : purse.isLost(out) ? `${sumOf(out)} to ${to}: ${out.isGone ? "it is older than this session keeps, so " : ""}we can't tell whether it went out. Look at the account${goes ? ", and remove this once you know" : ""}. ` : `${sumOf(out)} to ${to}: looking up whether it went out. `;
      const unkept = purse.isUnkept(out) && !hasEnd(out) ? "This browser has no room to keep this line, so it's gone once you reload or close the page. What was sent arrives all the same. " : "";
      const look: (string | Node)[] = !isTestnet || !(out.isPaid || purse.isLost(out) || isNameless) ? [] : [out.tx ? link(txPage(out.tx), "See the transaction") : link(pageOf(out.to), "See the account")];
      if (isWaiting(out) && out.to !== me.account) look.push(link(pageOf(out.to), "See the account"));
      if (isWaiting(out) && out.to === me.account && !isFrozen(out)) look.push(el("button", { type: "button", className: "money-link", onclick: () => void at(async () => {
        await payable(network, await signIn.need(), purse.tokenOf(out)!, tell);
        await readWaiting();
        if (waiting.has(keyOf(out))) return { text: "Stellar doesn't show yet that your account can take it. If that stays so, whoever issues this coin has to allow your account first." };
        return { text: `Your account can take it now. ${purse.from(out) ? "It arrives if that earlier session still pays out." : late(out.symbol)?.text ?? "What waits arrives within ten minutes."}` };
      }, true) }, "Let my account take it"));
      if (goes && (old || purse.isLost(out))) look.push(remove(`${sumOf(out)} to ${to}`, () => purse.dismiss(out.id)));
      const when = new Date(out.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
      return el("li", {}, `${when} `, says, unkept, ...look.flatMap((one) => [one, " "]));
    }
    function lostRow({ symbol, sum, place, old, isNamed }: (typeof lost)[number]) {
      const goes = mayGo(old) && (isNamed || old.canLeave === false);
      return el("li", {}, `You approved ${amountOf(sum, symbol)} from Stellar in an earlier session, and we can't tell whether it was taken. Look at your account${goes ? ", and remove this once you know" : ""}. `,
        ...(goes ? [remove(`${amountOf(sum, symbol)} from Stellar`, () => purse.forget(place))] : []));
    }
  }

  /** Reads what they have here. What was asked before a log-out asked anew doesn't count any more. */
  async function readHere(mine = anew) {
    drawMoves();
    await Promise.all(purse.coins.map(async (one) => {
      try {
        const sum = await me.held(one.engine);
        if (mine === anew) here.set(one, sum);
      } catch (e) {
        console.warn("Could not read the balance:", e);
      }
    }));
    draw();
  }
  const collects = async () => collect?.().catch((e) => console.warn("Could not collect:", e));
  /** Reads anew what `alsoStays` names, and forgets what was read before, so that what has no answer isn't named by an old sum. */
  async function askAll() {
    const mine = ++anew;
    here.clear();
    const others = inTime(Promise.all([me.askBehind?.(), purse.lookBefore("out")]), OTHERS_MS).catch((e) => console.warn("Not all has told what they have elsewhere:", e));
    // What is being collected is in no balance until then.
    await Promise.all([collects(), others]);
    // Last, as what was on its way may have come meanwhile.
    await readHere(mine);
  }
  async function readThere() {
    const mine = ++latest;
    void purse.stillHere().catch((e) => void console.warn("The session does not say whether payouts go on:", e)).then((now) => {
      if (mine < told) return;
      [session, told] = [now, mine];
      draw();
    });
    if (!signIn.who) return;
    const read = await Promise.all(purse.coins.map(async (one) => [one, await purse.there(one)] as const)).catch((e) => void console.warn("Could not read the account on Stellar:", e));
    if (mine !== latest || !read) return;
    for (const [one, now] of read) there.set(one, now);
    await readWaiting();
    draw();
  }
  const isWaiting = (out: Out) => !!out.total && !hasEnd(out) && waiting.has(keyOf(out));
  const isFrozen = (out: Out) => !!waiting.get(keyOf(out));
  const waits = (out: Out) => isFrozen(out) ? `is waiting for ${toOf(out)}, as the issuer of this coin has frozen it there or doesn't let that account hold it. Only the issuer can change that.`
    : out.to === me.account ? WAITS : `is waiting for ${toOf(out)}, as that account can't take it yet.`;
  /** What is on its way, by coin and account. The hub pays everything of a coin at once, so all of it has to have room. */
  function owing() {
    const owed = new Map<string, { to: string; token: string; sum: bigint }>();
    for (const out of purse.all) {
      const token = purse.tokenOf(out);
      if (!out.total || hasEnd(out) || !token) continue;
      // What has arrived of it takes no more room.
      const left = BigInt(out.amount) - ((purse.from(out) ?? purse).arrived.get(out.id) ?? 0n);
      owed.set(keyOf(out), { to: out.to, token, sum: (owed.get(keyOf(out))?.sum ?? 0n) + left });
    }
    return owed;
  }
  const owedTo = (to: string, { stellar }: Coin) => owing().get(`${stellar} ${to}`)?.sum ?? 0n;
  async function readWaiting() {
    const owed = owing();
    for (const key of waiting.keys()) if (!owed.has(key)) waiting.delete(key);
    await Promise.all([...owed].map(async ([key, { to, token, sum }]) => {
      const isLine = !isXlm(network, token) && !to.startsWith("C"), room = isLine ? await roomFor(network, to, token) : undefined;
      if (isLine ? typeof room === "bigint" && room >= sum : await isTrusting(network, to, token, sum)) waiting.delete(key);
      else waiting.set(key, room === "frozen");
    })).catch((e) => console.warn("Stellar does not say whether the account can take it:", e));
    draws();
  }
  async function keep(read: () => Promise<void>, ms: number, opening: number) {
    while (dialog.open && opening === openings) {
      if (!document.hidden) await read();
      await new Promise((done) => setTimeout(done, ms));
    }
  }

  /** One at a time, and what went wrong is said. After a withdrawal `hasLeft`, never that nothing was sent. */
  async function at(work: () => Promise<typeof word | void>, hasLeft = false) {
    if (isBusy) return;
    [isBusy, word, news, pressed] = [true, {}, [], openings];
    draw();
    try {
      word = (await work()) ?? {};
    } catch (e) {
      // Of what may have left the purse says so itself. Only of a deposit Stellar may not know it, which `whyNot` has words for.
      const why = whyNot(hasLeft || way === "Withdraw" ? unsent(e) : e, {}, "That didn't go through, and nothing was sent. Try again."), text = hasLeft ? forRest(why) : why;
      const isOpen = e instanceof NoWord, isAdded = isOpen && way === "Add money" && purse.coming(coin);
      word = { text, out: isOpen || e instanceof Before ? e.out : undefined, symbol: isAdded ? coin.symbol : undefined, isOpen, isShort: e instanceof Elsewhere };
    } finally {
      isBusy = false;
      draws();
      // For what they have to hear also if they closed the panel.
      if (!dialog.open && status.textContent) {
        isMissed = true;
        say(status.textContent);
      }
      catchUp();
      draw();
      void readHere();
      void readThere();
      // Another tab may have come first, and the page behind this one still shows what it had.
      changed();
    }
  }
  /** A press ends with the opening it was made in, also if they open it again meanwhile. */
  const stillOpen = () => {
    if (!dialog.open || pressed !== openings) throw new Told("Nothing was sent, as you closed this before it was ready.");
  };

  /** The amount in the field, or it says what is wrong with it. More than `most` is refused, if that is known. */
  function asked(most: bigint | undefined, lacks: string) {
    const sum = typed(amount.value);
    if (most !== undefined && sum > most) throw new Told(`${lacks} ${amountOf(most, coin.symbol)}.`);
    return sum;
  }

  async function withdraw({ coin, amount: sum, to }: Confirmed) {
    const isOwn = to === me.account;
    if (isOwn) {
      const room = await payable(network, await signIn.need(), coin.stellar, tell, true);
      const free = (room ?? 0n) - owedTo(to, coin);
      if (room !== undefined && free < sum) throw new Told(`Your account on Stellar has a limit for this coin, with room for ${amountOf(free > 0n ? free : 0n, coin.symbol)} more. Withdraw less, or raise the limit in your wallet.`);
    }
    stillOpen();
    if (!isOwn) tell("Looking up that address");
    // Asked again, as the account may have changed since it was shown.
    if (!isOwn) await canReceive(to, { net: network, ours: { hub, tokens }, token: coin.stellar, symbol: coin.symbol, amount: sum, before: owedTo(to, coin) });
    stillOpen();
    const out = await purse.withdraw(coin, to, sum, tell, stillOpen);
    amount.value = address.value = "";
    // It has left, and nothing from here on may say otherwise.
    try {
      sent();
    } catch (e) {
      console.warn(e);
    }
    return { out };
  }
  function toOf({ to }: Out) {
    return to === me.account ? "your account" : brief(to);
  }
  /** Beside what a press has just sent, an earlier one of the same sum must not be taken for it. */
  function endOf(out: Out) {
    const which = !word.text && out.id === word.out?.id ? sumOf(out) : `The ${sumOf(out)} from before`;
    if (isWaiting(out)) return `${which} ${waits(out)}`;
    return out.isBack ? `${which} never went out.` : out.isOver ? `${which}: ${neverPaid(!!purse.from(out))}` : out.isPaid ? `${which} has arrived at ${toOf(out)}.` : `${which} ${onWay(out)}`;
  }
  function onWay(out: Out) {
    const old = purse.from(out), part = (old ?? purse).arrived.get(out.id), why = old ? undefined : late(out.symbol);
    return [old ? `left for ${toOf(out)}. We haven't seen it arrive yet.` : `${why?.is ?? "is on its way"} to ${toOf(out)}.`, part && `${amountOf(part, out.symbol)} of it has arrived.`, why?.text].filter(Boolean).join(" ");
  }
  const late = (symbol: string) => (session ? whyLate(session, coinOf(symbol).stellar) : SILENT);
  /** Says what became of withdrawals that they haven't seen yet. Only here does one count as seen, as a notice on the page may pass unread.
   * What they filled in or confirmed before they knew it is gone then: it may have been meant to send that one again. */
  function catchUp() {
    if (!dialog.open || document.hidden || isBusy) return;
    const ends = purse.untold, fresh = ends.filter(({ id }) => word.isOpen || id !== word.out?.id);
    if (fresh.length) adds(...fresh);
    purse.saw(ends);
    // Whether the account is theirs, which an app asks, has nothing to do with it.
    if (!fresh.length || way !== "Withdraw" || asking) return;
    amount.value = "";
    if (confirmed) title.focus();
    confirmed = undefined;
    draw();
  }
  /** Says it on the page, together with what was said just before, as there is room for one notice. */
  let together: string[] = [];
  function says(text: string) {
    if (say([...together, text].join(" ")) === false) return false;
    if (!together.length) setTimeout(() => { together = []; });
    together.push(text);
    return true;
  }
  function over(out: Out) {
    if (document.hidden) return false;
    if (out.isPaid) void readThere();
    if (!dialog.open) {
      if (!says(endOf(out))) return false;
      // `catchUp` has the others.
      if (!purse.untold.some(({ id }) => id === out.id)) adds(out);
      return;
    }
    // Beside a press that sent nothing its end would read as if that had paid.
    if (out.id === word.out?.id && !word.isOpen) {
      if (!word.text) news = [];
      draws();
      // The others are said by `catchUp`, once they look.
    } else if (!purse.untold.some(({ id }) => id === out.id)) adds(out);
  }

  async function add() {
    const bringing = coin, sum = asked(there.get(coin)?.free, "Your account on Stellar can send");
    const what = amountOf(sum, bringing.symbol), before = bringing.symbol === coins[0] ? comes() : 0n;
    if (before) throw stillComing(before, bringing.symbol);
    const who = await signIn.need();
    // The one that comes can be another tab's, also with the same amount.
    let isSigned = false;
    tell("Getting your account on Stellar ready");
    try {
      const isHere = await purse.bring(who, bringing, sum, {
        prepare: () => checkFrozen(network, who, bringing.stellar),
        proves: () => {
          stillOpen();
          tell(CONFIRM);
        },
        asks: () => {
          stillOpen();
          tell(`Approve ${what} ${who.how === "wallet" ? "in your wallet" : "with your passkey"}`);
        },
        signed: () => {
          isSigned = true;
          know(name, who.address);
          tell(`${what} is on its way here`);
        },
        waits: () => tell("Your other tab is at it. If it asks you to approve, do that there"),
        sent: () => tell(`Stellar has it. ${what} is on its way here`),
      });
      if (isHere && !isSigned) return { text: `${amountOf(isHere, bringing.symbol)} from before is here. Your ${what} wasn't sent, so press again to add that too.` };
      amount.value = "";
      if (!isHere) return { text: "Your other tab is done, so nothing was sent from this one. Your balance shows what came." };
      return { text: dialog.open ? `${what} is here.` : `${what} from Stellar is here.` };
    } catch (e) {
      if (e instanceof NoWord) void purse.resume(who, came);
      throw e;
    }
  }
  const came = (text: string, symbol: string) => {
    if (document.hidden) return false;
    changed();
    // Another tab may just have added it, and the next press would be a second one.
    if (way === "Add money" && !isBusy) amount.value = "";
    draw();
    if (!dialog.open && !isBusy && !says(text)) return false;
    adds({ symbol, text });
  };

  // The one that has the keyboard isn't really off.
  go.onclick = () => void (go.ariaDisabled !== "true" && at(async () => {
    if (way === "Add money") return add();
    const sum = asked(here.get(coin), "To withdraw, you have");
    if (!isElsewhere) return toOwn({ coin, amount: sum, to: (await signIn.need()).address });
    // A passkey's own account is a contract, which nobody else's address may be.
    const ours = { hub, tokens }, to = address.value.trim() === me.account ? me.account : addressIn(address.value, ours);
    if (to === me.account) return toOwn({ coin, amount: sum, to });
    tell("Looking up that address");
    const it = { coin, amount: sum, to }, shows = await canReceive(to, { net: network, ours, token: coin.stellar, symbol: coin.symbol, amount: sum, before: owedTo(to, coin) });
    stillOpen();
    opens.textContent = shows.opens ? OPENS_IT : "";
    opens.hidden = !shows.opens;
    asks(it, "Is this the right address?", "It can't be undone. An address at an exchange usually needs a memo, which we can't send, and without it the money may be lost.", `Send ${amountOf(sum, coin.symbol)} to this address`);
  }));
  /** Shows the whole address. Only a press after that sends. */
  function asks(it: Confirmed, what: string, why: string, button: string) {
    confirmed = it;
    [check.textContent, full.textContent, warns.textContent] = [what, inFours(it.to), why];
    last.textContent = button;
    draw();
    check.focus();
  }
  function toOwn(it: Confirmed) {
    if (isTheirs(it.to)) return withdraw(it);
    stillOpen();
    opens.hidden = true;
    asks(it, "Is this your account?", "It's the one you're logged in with, but this app hasn't sent money there from this browser. So compare the whole address once.", `Send ${amountOf(it.amount, it.coin.symbol)} to my account`);
  }
  last.onclick = () => {
    const it = confirmed, now = asking;
    if (it?.to === me.account) know(name, it.to);
    if (now) {
      asking = confirmed = undefined;
      dialog.close();
      return now.done();
    }
    if (it) void at(() => withdraw(it).finally(() => {
      confirmed = undefined;
      draw();
      if (dialog.open) title.focus();
    }));
  };
  back.onclick = () => {
    if (isBusy) return;
    if (asking) return dialog.close();
    edited();
    (isElsewhere ? address : amount).focus();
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
    if (!most) tell(way === "Withdraw" ? `You have no ${UNITS[coin.symbol]} here.` : `Your account on Stellar has no ${UNITS[coin.symbol]} to send.`);
  };
  address.oninput = edited;
  amount.oninput = () => {
    edited();
    makeReady();
  };
  go.onpointerenter = go.onfocus = () => makeReady();
  onlyCloses(amount, address);
  const mark = choices(ways, Object.keys(WAYS) as Way[], way, (one) => WAYS[one], turn);
  function turn(to: Way) {
    if (isBusy) return;
    way = to;
    amount.value = "";
    edited();
    makeReady();
  }
  let isReadying = false;
  /** Before the press, as a browser asks for a passkey only right after one. That lasts a minute, so also while they type. */
  function makeReady() {
    if (way !== "Add money" || signIn.who?.how !== "passkey" || isReadying) return;
    isReadying = true;
    signIn.who.signer().catch((e) => console.warn("The account is not ready yet:", e)).finally(() => (isReadying = false));
  }
  close.onclick = () => dialog.close();
  dialog.onclose = () => {
    if (!asking) return;
    confirmed = undefined;
    draw();
  };
  // The box fills the dialog, so only a press beside it is on the dialog itself. One that began in the box selects text.
  let isBeside = false;
  dialog.onpointerdown = (e) => { isBeside = e.target === dialog; };
  dialog.onclick = (e) => { if (isBeside && e.target === dialog && !isBusy) dialog.close(); };

  let whose = signIn.who?.address;
  signIn.onChange((who) => {
    [there, here].forEach((all) => all.clear());
    latest++;
    // It is told of new test money too, and what they haven't read yet stays then.
    if (who?.address !== whose) isMissed = false;
    whose = who?.address;
    if (who) void purse.resume(who, came);
    draw();
  });
  /** One tab may have left it to the others. */
  const follow = () => {
    draws();
    if (signIn.who) void purse.resume(signIn.who, came);
    catchUp();
  };
  addEventListener("storage", follow);
  document.addEventListener("visibilitychange", () => {
    purse.tellEnds();
    // They may have taken it out on the page for that.
    if (dialog.open && !document.hidden) void purse.lookBefore("back");
    catchUp();
  });
  // After a turn, as what it calls may come further down in the app's page.
  setTimeout(follow);
  signIn.alsoStays(() => {
    // XLM is among them once they have some.
    const isTold = [...shown(), ...purse.coins.filter(({ symbol }) => symbol === "XLM")].every((one) => here.has(one));
    return [
      ...shown().filter((one) => here.get(one)).map((one) => amountOf(here.get(one)!, one.symbol)),
      ...behind().map((text) => `${text} under keys that you had before`),
      ...(isTold ? [] : ["whatever you have here, which the session hasn't told us yet,"]),
      ...([...me.behind?.values() ?? []].some(({ amount }) => amount === undefined) ? ["whatever is under keys that you had before, which the session hasn't told us yet,"] : []),
      ...purse.coins.map((one) => [one, purse.coming(one)] as const).filter(([, sum]) => sum).map(([{ symbol }, sum]) => `${amountOf(sum, symbol)} on its way`),
      ...purse.lost.filter((one) => !isIn(one.old, one)).map(({ symbol, sum }) => `${amountOf(sum, symbol)} that you approved in an earlier session`),
      ...purse.before.flatMap((old) => [...(old.due?.length ? [`${sumsOf(old.due)} left in an earlier session${besides(old)}`] : []), ...old.older.map(({ sums }) => `${sumsOf(sums)} left in an earlier session`)]),
      ...(purse.before.some(({ due }) => !due) ? ["anything that you still have in an earlier session, which Stellar hasn't told us yet,"] : []),
      ...(purse.before.some((old) => old.canLeave && !old.isWhole) ? ["whatever an earlier session still has for you in tokens that this browser doesn't know"] : []),
      // What only this account's key gets out. The rest Stellar pays whoever is logged in.
      ...purse.all.filter((out) => isOwed(out) && !(purse.from(out) && isIn(purse.from(out)!, out))).map((out) => `a withdrawal of ${amountOf(restOf(purse.from(out) ?? purse, out), out.symbol)} that ${waitsFor(out)}`),
    ].join(" and ") || undefined;
  }, askAll);

  async function open(to: Way = "Withdraw") {
    try {
      await signIn.need();
    } catch (e) {
      if (e instanceof NotSignedIn) return;
      throw e;
    }
    if (dialog.open) return;
    if (!isBusy) {
      stay.clear();
      // The only way out for an account that somebody else can use.
      isElsewhere ||= isRefused(signIn.who!.address);
      const was = [word, news] as const;
      mark(to);
      turn(to);
      if (isMissed) [word, news] = was;
    }
    isMissed = false;
    // What ends from here on is said in the panel, beside what was missed.
    dialog.showModal();
    void purse.lookBefore("opened");
    follow();
    draw();
    title.focus();
    const opening = ++openings;
    void collects();
    void keep(readHere, HERE_MS, opening);
    void keep(readThere, THERE_MS, opening);
  }
  return {
    purse,
    /** How much of the app's first coin was approved to come here and hasn't been seen yet. */
    coming: () => purse.coming(purse.coins.find(({ symbol }) => symbol === coins[0])!),
    /** Whether they have it open, or something is being approved or sent. */
    isInUse: () => isBusy || dialog.open,
    close: () => dialog.close(),
    open,
    /** Comes back once they have confirmed that the account they are logged in with is theirs, which this app asks once. `why` says what goes there. */
    async sure(why: string) {
      const to = (await signIn.need()).address;
      if (isTheirs(to)) return;
      if (isBusy) throw new Told("Something of yours is still being sent, so nothing was sent now. Try again in a moment.");
      await open();
      await new Promise<void>((done, failed) => {
        const it = { coin, amount: 0n, to };
        opens.hidden = true;
        // One that was asked before ends with this.
        asks(it, "Is this your account?", why, "Yes, it's my account");
        asking = { it, done, failed };
      });
    },
  };
}
