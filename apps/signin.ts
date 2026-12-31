// One way in for every app: the button in the header, the dialog that asks who plays, and the menu of whoever is signed in.
// Its look is in signin.css, and its colours are the app's.

import { type ContractSigner, needsMemo, NotTaken, type StellarNetwork, type StellarSigner } from "@flyby/sdk";
import { StrKey } from "@stellar/stellar-sdk";
import { claim, claimLater, hasKeys, isOutdated, roomForKeys, saveKeys } from "./account.ts";
import { type Arrival, type Onlooker, type Places, scene, small } from "./arrival.ts";
import { pressBeside } from "./beside.ts";
import { noKey } from "./closing.ts";
import { pageOf } from "./explorer.ts";
import { tryRoom } from "./kept.ts";
import { Told } from "./money.ts";
import { copyButton, isUnnamed, nameField } from "./names.ts";
import { createPasskey, findPasskey, loadPasskeys, NoAccount, notRefused, ready, readyBehind, seenLately, takesPayment } from "./passkey.ts";
import { patient, whyNoGift } from "./patient.ts";
import { listWallets, loadWallets, pickWallet, reopen, TEST, testAccount, type Wallet, WalletError } from "./wallet.ts";
import { inTime } from "./trust.ts";
import { brief, isKnown, know, offered, refuse, signedIn, site, wasOffered, type Who, whoIs } from "./who.ts";
import { whyNot as whyNotMoney } from "./why.ts";

export { pageOf, txPage } from "./explorer.ts";

export interface SignedIn {
  address: string;
  how: "wallet" | "passkey";
  /** Ready to sign: opens the wallet again, or waits for the passkey's account to be made. For that the passkey may have to sign first, which
   * only a press may ask for: it gives `asks`, which is called just before and says why. */
  signer(asks?: () => void): Promise<StellarSigner | ContractSigner>;
  /** Of a passkey's account: sees to it that what they take out can go there. The passkey signs once in each app for
   * that, and `asks` is called just before. */
  takesPayment?(asks?: () => void): Promise<void>;
  /** The same for what goes there later on. Stellar is asked only if it wasn't lately. */
  seenLately?(asks?: () => void): Promise<void>;
}

export interface SignIn {
  readonly who: SignedIn | undefined;
  /** Who plays. Opens the dialog if nobody is signed in, and rejects with `NotSignedIn` if it is closed or somebody signs in
   * elsewhere. `wanted` says what for: if the page has to start over for whoever signs in, `wanted` below has it then. */
  need(wanted?: string): Promise<SignedIn>;
  /** Brings what `arrival` gives, or waits for it if it is on its way. Does nothing for one who had it. `say` is told how long an empty
   * faucet takes. Rejects if it is late, as nothing asks for it a second time by itself. */
  money(say?: (text: string) => void): Promise<void>;
  /** For a person's own press, and for nothing else: one who had it gets it again, and if it is late, it is asked for once more. */
  moneyAgain(say?: (text: string) => void): Promise<void>;
  /** What was wanted just before the page started over for whoever signed in. Given once. */
  wanted(): string | undefined;
  /** What `stays` said of a guest, if the page has just started over because somebody signed in elsewhere. It stays in this browser for whoever
   * signs in next. */
  readonly left: string | undefined;
  /** In a press of `by`, elsewhere on the page: has it open the account's menu with the name ready to type, and close it at the next press.
   *  Does nothing while nobody is signed in. */
  openName(by: HTMLButtonElement): void;
  /** Told when somebody has signed in, and again when their first money has come. */
  onChange(told: (who: SignedIn | undefined) => void): void;
  /** Asked for what else would stay behind, beside what `stays` says. As the account's menu opens and at "Log out", `asks` reads that anew first, for
   * three seconds at most. */
  alsoStays(more: () => string | undefined, asks?: () => Promise<unknown>): void;
  /** Signs out, here and on every app that shares the sign-in, and starts the page over. */
  out(): void;
}

export interface SignInOptions {
  /** What the app's keys in the browser start with: `<app>-test-keys`. */
  app: string;
  name: string;
  /** Of the app, for one who signs in for the first time. */
  line?: string;
  /** What a new player starts with. Whoever signs in sees it come, and `need` is done once they can play with it. */
  arrival?: () => Promise<Arrival>;
  network: () => Promise<StellarNetwork>;
  /** In the header. What it says is up to this. */
  button: HTMLElement;
  /** Whether the keys that the page plays with replace some that the account has here, for whoever signs in with the dialog now. */
  goesAlong?: () => boolean;
  /** What would stay behind if they logged out now, such as "$12.00 and a bet on red". */
  stays?: () => string | undefined;
  /** Of an app with money: where that is kept, and how to have it back before that is gone. The menu says it while `stays` says something. */
  keeps?: string;
  /** Whether nothing may change now, as in the middle of a match. What another tab did is then taken up when the page loads again. */
  isBusy?: () => boolean;
  /** False for an app that shows nobody's name, so that it asks for none. */
  names?: boolean;
}

/** The dialog was closed, or somebody signed in elsewhere: what was wanted is not to go on. */
export class NotSignedIn extends Error {}

/** An account whose payments have to say who they are for, as at an exchange. */
class NeedsMemo extends Error {}
/** The network has no passkeys, which may be known only after the press. */
class NoPasskeys extends Error {}
/** The session does not answer, so there is no telling which network it is on. */
class NoSession extends Error {}
const PATIENCE_MS = 10_000;
/** After this long nobody waits for what they pressed. */
const WANTED_MS = 30_000;
/** So long a log-out waits for what would stay behind. */
const LEAVES_MS = 3000;

const isTestnet = (net: StellarNetwork) => net.passphrase.startsWith("Test");
const fineFor = (net?: StellarNetwork) => `${net && isTestnet(net) ? "Everything runs on Stellar's test network." : "Everything here is for testing."} The money is test money.`;
const WAYS = [
  { how: "wallet", label: "Connect Wallet", what: "Freighter, LOBSTR, xBull and others", now: "" },
  { how: "new", label: "Create New Passkey Wallet", what: "Your fingerprint, face or device PIN", now: "Your device asks you to confirm" },
  { how: "old", label: "Log In With Existing Passkey Wallet", what: "Made one before? Use it again", now: "Pick your passkey on your device" },
  { how: "test", label: "Use a Test Account", what: "This browser makes and keeps its key. For this private network only", now: "" },
] as const;
type Way = (typeof WAYS)[number]["how"];

const svg = (path: string) => `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const KEY = '<circle cx="7" cy="13" r="3.25"/><path d="m9.4 10.6 6.1-6.1M13 7l2.25 2.25"/>';
const ICONS: Record<Way, string> = {
  wallet: svg('<rect x="2.75" y="5" width="14.5" height="11" rx="2"/><path d="M2.75 8.5h14.5M13 12.25h1.25"/>'),
  new: svg('<path d="M4.4 13.5c.4-1.1.6-2.3.6-3.5a5 5 0 0 1 8.6-3.5M15 10c0 1.9-.3 3.7-.9 5.400M7.5 16.200c.7-1.9 1-4 1-6.200a1.5 1.5 0 0 1 3 0c0 2.5-.4 4.9-1.2 7.100M3.3 6.700A7.750 7.750 0 0 1 14.5 3.700M16.9 6.500c.5 1.1.8 2.3.8 3.5 0 .8 0 1.5-.1 2.2"/>'),
  old: svg(KEY),
  test: svg('<path d="M7.75 3.25h4.5M8.5 3.25v5L4.25 15a1.25 1.25 0 0 0 1.1 1.75h9.3a1.25 1.25 0 0 0 1.1-1.75L11.5 8.25v-5M6.25 12.25h7.5"/>'),
};
const CROSS = svg('<path d="m5.5 5.5 9 9m0-9-9 9"/>');
const BACK = svg('<path d="M12 5 7 10l5 5"/>');

export type Attributes = Record<string, string | number | boolean | (() => void)>;
export function el<T extends keyof HTMLElementTagNameMap>(tag: T, more: Attributes = {}, ...inside: (Node | string)[]) {
  const element = document.createElement(tag);
  Object.assign(element, more);
  element.append(...inside);
  return element;
}

/** Why this browser cannot use a passkey here, if so. */
function whyNoPasskey(net?: StellarNetwork) {
  if (net && !isTestnet(net)) return "Works on Stellar's test network only";
  if (/^[\d.]+$|:/.test(site())) {
    const { protocol, port } = location;
    const named = /^(127\.|\[::1\]$)/.test(site()) ? `Open ${protocol}//localhost${port && `:${port}`} instead` : "Open this page by its name instead of its number";
    return `${named}: a passkey belongs to a name`;
  }
  if (!("PublicKeyCredential" in window)) return "This browser can't use passkeys. Try a newer one";
}

const whyNoRoom = (e: unknown) => noKey(e, "log in", "then try again");
/** That the browser keeps no more, if `tries` fails by that. */
function whyFull(tries: () => void) {
  try {
    tries();
  } catch (e) {
    return whyNoRoom(e);
  }
}

function whyNot(e: unknown, way: Way) {
  if (e instanceof NoAccount) return "That passkey has no Stellar account yet. Log in with it once more to make one.";
  if (e instanceof NeedsMemo) return "Payments to that address need a memo, which we can't add. Use an account of your own, not an exchange's.";
  if (e instanceof NoPasskeys) return `${e.message}.`;
  if (e instanceof Told) return e.message;
  if (e instanceof WalletError) {
    if (way === "wallet") return "Your wallet gave no account. Unlock it and try again.";
    return way === "new" ? "Your device didn't confirm it, so nothing was made. Try again." : "No passkey was used. Try again, or create a new one.";
  }
  // A page that waits for room hasn't asked the session yet.
  if (e instanceof NoSession) return whyFull(roomForKeys) ?? "The session isn't answering. Try again in a moment.";
  const why = whyNoRoom(e);
  if (why) return why;
  return way === "wallet" ? "The wallets didn't load. Check your connection and try again." : "That didn't work. Check your connection and try again.";
}

/** What the app answers, or nothing if that throws, as before its session is there: it keeps nobody from signing in or out. */
function answerOf<T>(hook: () => T) {
  try {
    return hook();
  } catch (e) {
    console.warn(e);
  }
}

/** Asks who plays. `done` is told who, and gives why that does not work here, if so. `closed` is told once. */
function ask(options: SignInOptions, done: (who: Who) => string | undefined, closed: () => void) {
  const { name } = options;
  const line = answerOf(() => options.line);
  const network = async () => options.network();
  /** What was asked for last. Once it is over, nothing more of it may start, and an answer comes too late. */
  let asked = new AbortController();
  let isBusy = false;
  /** Somebody is in, and what comes next takes the place of the ways to sign in. */
  let isIn = false;
  let net: StellarNetwork | undefined;
  // One passkey serves all apps there, so it is not named after one of them.
  const maker = site() === "flyby.network" ? "Flyby" : name;

  const fine = el("p", { className: "sign-fine", role: "status" }, fineFor());
  const say = (text: string) => {
    fine.textContent = text || fineFor(net);
    fine.className = text ? "sign-fine sign-wrong" : "sign-fine";
  };

  const ways = WAYS.map(({ how, label, what, now }) => {
    const icon = el("span", { className: "sign-icon", innerHTML: ICONS[how] });
    const about = el("small", {}, what);
    const button = el("button", { type: "button", className: "sign-way", onclick: () => void press(how) },
      icon, el("span", {}, el("b", {}, label), el("span", { className: "sign-what" }, about, el("small", { className: "sign-now" }, now))));
    return { how, button, about, what };
  });
  const list = el("div", { className: "sign-list", role: "list", ariaLabel: "Wallets" });
  const back = el("button", { type: "button", className: "sign-round", ariaLabel: "Back", innerHTML: BACK, onclick: () => { if (!isIn) show(first, ways[0]!.button); } });
  const first = el("div", { className: "sign-view" },
    el("h2", {}, "Sign up or log in to get started"), ...(line ? [el("p", { className: "sign-line" }, line)] : []),
    el("div", { className: "sign-ways" }, ...ways.map(({ button }) => button)));
  const second = el("div", { className: "sign-view" },
    el("h2", {}, back, "Connect Wallet"), el("p", { className: "sign-line" }, "Pick yours. It only tells us your address."), list);
  const views = el("div", { className: "sign-views" }, first, second);
  const dialog: HTMLDialogElement = el("dialog", { id: "sign" },
    el("div", { className: "sign-box" }, views, fine,
      el("button", { type: "button", className: "sign-round sign-close", ariaLabel: "Close", innerHTML: CROSS, onclick: () => dialog.close() })));

  function show(view: HTMLElement, focus?: HTMLElement) {
    begin();
    busy();
    say("");
    for (const one of views.children) (one as HTMLElement).inert = one !== view;
    dialog.ariaLabel = view.querySelector("h2")?.textContent ?? null;
    focus?.focus();
  }

  /** Ends what was asked before. */
  function begin() {
    asked.abort(new NotSignedIn("The dialog has moved on"));
    return (asked = new AbortController()).signal;
  }

  /** While something is asked of the person, `way` says so and nothing else can be pressed. */
  function busy(way?: Way) {
    isBusy = !!way;
    const why = whyNoPasskey(net);
    for (const { how, button, about, what } of ways) {
      const cannot = how === "new" || how === "old" ? why : undefined;
      about.textContent = cannot ?? what;
      button.hidden = how === "test" && (!net || isTestnet(net));
      button.disabled = !!cannot || (!!way && way !== how);
      button.ariaBusy = String(way === how);
    }
    for (const row of list.querySelectorAll("button")) row.disabled = !!way;
  }

  /** The network, or that the session does not answer. */
  async function reach(until: AbortSignal) {
    let timer = 0;
    if (!net) fine.textContent = "Waiting for the session.";
    try {
      net = await Promise.race([network(), new Promise<never>((_, fail) => {
        timer = window.setTimeout(() => fail(new NoSession()), PATIENCE_MS);
      })]);
    } finally {
      clearTimeout(timer);
    }
    until.throwIfAborted();
    say("");
    return net;
  }

  function press(way: Way) {
    if (way === "wallet") return openList();
    return attempt(way, async (until) => {
      const on = await reach(until);
      if (way === "test") return { address: testAccount().publicKey(), how: "wallet", id: TEST };
      // Known only now that the network is.
      const why = whyNoPasskey(on);
      if (why) throw new NoPasskeys(why);
      const found = await (way === "new" ? createPasskey : findPasskey)(on, maker, until);
      // What they have here can still be sent to another address.
      if (!hasKeys(options.app, found.address)) notRefused(found.address);
      return found;
    });
  }

  async function attempt(way: Way, sign: (until: AbortSignal) => Promise<Who>) {
    if (isBusy || isIn) return;
    const until = begin();
    const from = document.activeElement;
    say("");
    busy(way);
    let why: string | undefined;
    try {
      // Or the device would make a passkey that nobody can use here.
      if (way === "new") tryRoom();
      const who = await sign(until);
      if (until.aborted) return;
      why = done(who);
      if (!why) {
        isIn = true;
        return;
      }
    } catch (e) {
      if (until.aborted) return;
      console.warn(e);
      why = whyNot(e, way);
    }
    busy();
    say(why);
    if (from instanceof HTMLElement) from.focus();
  }

  async function openList() {
    if (isBusy || isIn) return;
    show(second, back);
    const until = asked.signal;
    list.replaceChildren(el("p", { role: "listitem" }, "Looking for your wallets"));
    try {
      const wallets = await listWallets();
      if (until.aborted) return;
      list.replaceChildren(...wallets.map(rowOf));
      const around = wallets.find(({ isAround }) => isAround);
      if (around) pick(around);
      else if (document.activeElement === back) list.querySelector("button")?.focus();
    } catch (e) {
      if (until.aborted) return;
      console.warn(e);
      show(first, ways[0]!.button);
      say(whyNot(e, "wallet"));
    }
  }

  function rowOf(wallet: Wallet) {
    const inside = [el("i", { ariaHidden: "true" }, wallet.name[0]!), el("b", {}, wallet.name)];
    const row = wallet.isHere
      ? el("button", { type: "button", className: "sign-wallet", onclick: () => pick(wallet) }, ...inside)
      : el("a", { className: "sign-wallet", href: wallet.url, target: "_blank", rel: "noopener" }, ...inside, el("small", {}, "Get it"));
    return el("div", { role: "listitem" }, row);
  }

  const pick = ({ id, name }: Wallet) => void attempt("wallet", async (until) => {
    fine.textContent = `Confirm it in ${name}.`;
    const address = await pickWallet(id);
    until.throwIfAborted();
    if (!StrKey.isValidEd25519PublicKey(address)) throw new WalletError(`${id} gave no account`);
    const on = await reach(until);
    fine.textContent = "Looking up your account.";
    // Without an answer whoever was here before gets in, as their money may be here. It is asked again before that goes to them.
    const isOld = hasKeys(options.app, address) || isKnown(options.app, address), asked = needsMemo(on, address);
    const hasMemo = await (isOld ? inTime(asked) : asked).catch((e) => {
      if (!isOld) throw new Told("Stellar isn't answering, so we couldn't look up your account. Try again in a moment.", { cause: e });
      console.warn("Stellar does not say whether the account needs a memo:", e);
    });
    if (hasMemo) throw new NeedsMemo(address);
    return { address, how: "wallet", id };
  });

  let isOver = false;
  function end() {
    if (isOver) return;
    isOver = true;
    begin();
    dialog.close();
    // What had the focus gets it back from the browser, and by then what comes next may want it.
    dialog.remove();
    closed();
  }

  dialog.onclose = end;
  // The box fills the dialog, so only a press beside it is on the dialog itself. One that began in the box selects text.
  let isBeside = false;
  dialog.onpointerdown = (e) => { isBeside = e.target === dialog; };
  dialog.onclick = (e) => { if (isBeside && e.target === dialog) dialog.close(); };
  document.body.append(dialog);
  show(first);
  dialog.showModal();
  // Before a button is pressed, as a browser shows a passkey or a wallet's window only right after that.
  void network().then((now) => {
    net = now;
    if (isBusy) return;
    busy();
    if (!fine.className.includes("sign-wrong")) say("");
  }, () => {});
  loadWallets().catch(() => {});
  if (!whyNoPasskey()) loadPasskeys().catch(() => {});
  return {
    end,
    say,
    /** In place of the ways to sign in. */
    put(view: HTMLElement) {
      views.append(view);
      show(view, view.querySelector("h2") ?? undefined);
    },
    /** Says what is wrong. Done once they want it tried again, the browser is online again, or this is closed: true for the first. */
    trouble: (text: string) => new Promise<boolean>((again) => {
      say(text);
      fine.append(" ", el("button", { type: "button", className: "sign-again", onclick: () => again(true) }, "Try again"));
      const { signal } = asked;
      addEventListener("online", () => again(false), { signal });
      signal.addEventListener("abort", () => again(false));
    }),
  };
}

/** As in signin.css. */
const WIDE = 288;

/** Why nothing is sent to an account any more, if one of our apps refused it. */
function whyRefused(address: string) {
  try {
    notRefused(address);
  } catch (e) {
    return e instanceof Told ? e.message : undefined;
  }
}

/** The address, and the way out. Gives what opens it at the name. */
function menuOf(button: HTMLElement, { address }: SignedIn, out: () => void, stays: () => string | undefined, asks: () => Promise<unknown>, isPublic: () => boolean, asksName: () => boolean, draw: () => void, keeps = "") {
  const name = nameField(() => {
    // It was opened for the name before the session had told any.
    if (toName && name.form.hidden) {
      name.show();
      if (!name.form.hidden) atName();
    }
    draw();
  });
  const copy = copyButton(address);
  /** The "Log out" that was pressed last, while the menu is open. */
  let pressed = {};
  const leave = el("button", { type: "button", onclick: async () => {
    if (leave.ariaDisabled === "true") return;
    const now = pressed = {};
    // One that is really disabled would lose the keyboard's focus.
    leave.ariaDisabled = "true";
    await asks();
    if (now !== pressed) return;
    const left = answerOf(stays);
    if (!left) return out();
    actions.hidden = true;
    sure.hidden = false;
    sure.querySelector("p")!.textContent = `${left} will stay with this account in this browser. Log in with it again to get back to it. Until then, someone else who uses this browser could take it.`;
    sure.querySelector("button")!.focus();
  } }, "Log out");
  const look = el("a", { href: pageOf(address), target: "_blank", rel: "noopener" }, "See it on Stellar");
  const actions = el("div", {}, copy, look, leave);
  const keep = el("p", { className: "sign-keep" });
  const sure: HTMLElement = el("div", { hidden: true }, el("p"), el("button", { type: "button", onclick: out }, "Log out"),
    el("button", { type: "button", onclick: () => menu.hidePopover() }, "Stay logged in"));
  const menu: HTMLElement = el("div", { id: "sign-menu", role: "dialog", ariaLabel: "Your account" }, name.form, el("p", { className: "sign-address" }, address), keep, actions, sure);
  menu.popover = "auto";
  let toName = false;
  const atName = () => {
    toName = false;
    offered();
    name.form.querySelector("input")!.focus();
  };
  document.body.append(menu);
  menu.onbeforetoggle = (e) => {
    if ((e as ToggleEvent).newState !== "open") return;
    pressed = {};
    leave.ariaDisabled = "false";
    actions.hidden = false;
    sure.hidden = true;
    const no = whyRefused(address);
    keep.textContent = no ?? `${keeps} Safari may clear it by itself if you don't come back for a week.`;
    const judge = () => { keep.hidden = !no && (!keeps || !answerOf(stays)); };
    judge();
    void asks().then(judge);
    look.hidden = !isPublic();
    name.show();
    // Below the button, and on the page also where that is narrow.
    const { bottom, right } = button.getBoundingClientRect();
    const wide = document.documentElement.clientWidth;
    Object.assign(menu.style, { top: `${bottom + 8}px`, right: `${Math.max(16, Math.min(wide - right, wide - WIDE - 16))}px` });
  };
  menu.ontoggle = (e) => {
    const isOpen = (e as ToggleEvent).newState === "open";
    button.ariaExpanded = String(isOpen);
    if (!isOpen) {
      pressed = {};
      return void (toName = false);
    }
    const isHere = !name.form.hidden;
    if (isHere && (toName || asksName())) atName();
    else {
      if (isHere) offered();
      copy.focus();
    }
    draw();
  };
  pressBeside();
  // A keyboard on the screen may take some of the height, for the name.
  let width = innerWidth;
  addEventListener("resize", () => {
    if (innerWidth !== width) menu.hidePopover();
    width = innerWidth;
  });
  // The browser opens and closes it then. A click that only opens it would do so again after the press beside it closed it.
  (button as HTMLButtonElement).popoverTargetElement = menu;
  return (by: HTMLButtonElement) => {
    toName = true;
    by.popoverTargetElement = menu;
  };
}

/** Starts the sign-in of an app. It has to come before anything reads the player's keys. */
export function startSignIn(options: SignInOptions): SignIn {
  const { app, name, network, button } = options;
  const told: ((who: SignedIn | undefined) => void)[] = [];
  let who: SignedIn | undefined;
  /** From the first question until they can play, or have closed the dialog. */
  let asking: { answer: Promise<SignedIn>; done: (who: SignedIn) => void; fail: (why: Error) => void; wanted?: string; dialog?: ReturnType<typeof ask>; isIn?: SignedIn } | undefined;
  /** False in a browser that keeps nothing for us: then only this page knows who signed in. */
  let isKept = true;
  let net: StellarNetwork | undefined;
  /** Whether the button asks for a name, in the place of the address: a dialog would take the presses that are for the app. */
  const asksName = () => options.names !== false && !wasOffered() && isUnnamed();
  let openName = (_: HTMLButtonElement) => {};
  const later = `${app}-wanted`;
  /** Kept while the dialog shows the money, so that it is there again if the page starts over. */
  const arriving = `${app}-arriving`;
  const waiting = `${app}-left`;

  // Until the app's session is there, nobody knows what they have in it.
  let more = (): string | undefined => (options.keeps ? "whatever you have here, which the session hasn't told us yet," : undefined);
  let asks = async (): Promise<unknown> => undefined;
  const asked = () => inTime(asks(), LEAVES_MS).catch((e) => console.warn("Not all has told what would stay behind:", e));
  /** All that would stay behind. */
  const stays = () => [options.stays?.(), more()].filter(Boolean).join(", and ") || undefined;

  function startOver() {
    answerOf(() => saveKeys(app));
    location.reload();
  }

  /** False if the account has keys of its own here, and the page has others. */
  function enter(kept: Who, goesAlong?: boolean) {
    if (!claim(app, kept.address, goesAlong)) return false;
    const { address, how } = kept;
    who = { address, how, signer: async (asks) => (how === "wallet" ? reopen(kept.id, address) : ready(await network(), name, kept, asks)) };
    if (how === "passkey") {
      who.takesPayment = async (asks) => takesPayment(await network(), name, kept, asks);
      who.seenLately = async (asks) => seenLately(await network(), name, kept, asks);
    }
    openName = menuOf(button, who, out, stays, asked, () => !!net && isTestnet(net), asksName, draw, options.keeps);
    draw();
    // After a turn, as `network` may use what the app's page sets up below this call.
    setTimeout(async () => {
      try {
        net = await network();
        if (how === "passkey") await readyBehind(net, name, kept);
        draw();
      } catch (e) {
        console.warn(e);
      }
    });
    return true;
  }

  function draw() {
    const asks = asksName(), no = who && whyRefused(who.address);
    button.dataset.sign = who ? "in" : "out";
    button.textContent = no ? "Account not safe" : asks ? "Pick a name" : who ? brief(who.address) : "Sign up / Log in";
    button.ariaLabel = who ? `${no ? "Not safe to use. " : asks ? "Pick a name. " : ""}Your account ${brief(who.address)}` : null;
    button.ariaHasPopup = "dialog";
  }

  /** Somebody signed in with the dialog. Gives why that does not work here, if so. */
  function here(kept: Who) {
    // Some pages make the account's keys only later, and would then be stuck.
    const none = hasKeys(app, kept.address) ? undefined : whyFull(tryRoom);
    if (none) return none;
    const now = asking!, earlier = whoIs();
    isKept = signedIn(kept);
    let isEntered: boolean;
    try {
      isEntered = enter(kept, answerOf(() => options.goesAlong?.()));
    } catch (e) {
      // Or a page opened later would wait for that account's keys, and not play with those that it has.
      signedIn(earlier);
      isKept = true;
      const why = whyNoRoom(e);
      if (!why) throw e;
      return why;
    }
    know(app, kept.address);
    if (!isEntered) {
      // Started over, the page would know nothing of this, and ask again.
      if (!isKept) {
        isKept = true;
        return whyFull(tryRoom) ?? "This browser doesn't let the page remember you, which this account needs. Allow cookies and site data, then try again.";
      }
      try {
        if (options.arrival) sessionStorage.setItem(arriving, String(Date.now()));
        if (now.wanted !== undefined) sessionStorage.setItem(later, JSON.stringify({ wanted: now.wanted, at: Date.now() }));
      } catch {
        // Then they press again.
      }
      startOver();
      return;
    }
    for (const tell of told) tell(who);
    void settle(now, who!);
  }

  function begin(wanted?: string) {
    let done!: (who: SignedIn) => void;
    let fail!: (why: Error) => void;
    const answer = new Promise<SignedIn>((then, or) => ([done, fail] = [then, or]));
    return (asking = { answer, done, fail, wanted } as NonNullable<typeof asking>);
  }

  function need(wanted?: string): Promise<SignedIn> {
    if (asking) return asking.answer;
    if (who) return Promise.resolve(who);
    const now = begin(wanted);
    now.dialog = ask(options, here, closed);
    return now.answer;
  }

  /** What they wanted goes on if they are in. If not, just the money does, if it is on its way. */
  function closed() {
    const now = asking;
    if (!now) return;
    asking = undefined;
    forget();
    if (now.isIn) return now.done(now.isIn);
    now.fail(new NotSignedIn("The dialog was closed"));
    if (who) greet();
  }

  const forget = () => { try { sessionStorage.removeItem(arriving); } catch { /* Nothing was kept. */ } };

  let coming: Promise<void> | undefined;
  let reached: [place: number, places: Places] | undefined;
  const onlookers = new Set<Onlooker>();
  /** Stands beside the balance while money is late. */
  let late: ReturnType<typeof small> | undefined;
  /** Brings the money, once however many ask. */
  function bring(isPressed: boolean) {
    return (coming ??= (async () => {
      const arrival = await options.arrival!();
      late?.remove();
      late = undefined;
      const sign = small(arrival);
      const say = (text: string) => { for (const one of onlookers) one.say(text); };
      onlookers.add(sign);
      reached = undefined;
      try {
        await patient(() => {
          // What it tries again by itself nobody pressed.
          const isAsked = isPressed;
          isPressed = false;
          return arrival.bring((...now) => {
            reached = now;
            for (const one of onlookers) one.reach(...now);
          }, say, isAsked);
        }, say);
      } catch (e) {
        if (e instanceof Told) (late = sign).late(e.message);
        throw e;
      } finally {
        onlookers.delete(sign);
        if (late !== sign) sign.remove();
      }
      for (const tell of told) tell(who);
    })().finally(() => { coming = undefined; }));
  }
  async function money(isPressed: boolean, say: (text: string) => void = () => {}, reach: Onlooker["reach"] = () => {}) {
    const one = { say, reach };
    onlookers.add(one);
    try {
      if (coming && reached) reach(...reached);
      await bring(isPressed);
    } finally {
      onlookers.delete(one);
    }
  }

  /** Of a page's own accord, so only to one who never had it. */
  async function firstMoney(say?: (text: string) => void) {
    if (!(await (await options.arrival!()).isHere())) await money(false, say);
  }

  /** Has the dialog show the money come, unless they have it, then goes on with what they wanted. */
  async function settle(now: NonNullable<typeof asking>, as: SignedIn) {
    const isOpen = () => asking === now;
    // Without it they are in all the same.
    const arrival = await (async () => options.arrival?.())().catch((e) => void console.warn(e));
    if (arrival && !arrival.isAside && !(await arrival.isHere().catch(() => false)) && isOpen()) {
      try {
        sessionStorage.setItem(arriving, String(Date.now()));
      } catch {
        // Then it is shown small if the page starts over.
      }
      const dialog = (now.dialog ??= ask(options, here, closed));
      const { view, reach, land, stop } = scene(arrival, "Your test money");
      dialog.put(view);
      for (let isBack = false, isPressed = false; !isBack && isOpen(); ) {
        try {
          await money(isPressed, dialog.say, (...at) => {
            dialog.say("");
            reach(...at);
          });
          await land();
          isBack = true;
        } catch (e) {
          console.warn(e);
          const [why, again] = whyNoGift(e);
          // Where the faucet gives none, it comes by a deposit, whose refusals have words of their own.
          const refused = e instanceof NotTaken && (/deposit/.test(e.message) ? whyNotMoney(e) : `${why}. Try again ${again}.`);
          if (isOpen()) isPressed = await dialog.trouble(e instanceof Told ? e.message : refused || (navigator.onLine ? "It hasn't arrived yet." : "You're offline."));
        }
      }
      stop();
    }
    if (!isOpen()) return;
    now.isIn = as;
    if (now.dialog) now.dialog.end();
    else closed();
    // The session may be back in seconds, and nobody loads the page again for that.
    if (!arrival || arrival.isAside) greet(!!arrival);
  }

  let greeting: AbortController | undefined;
  /** Brings the money to one who is signed in already with the first sign that somebody is there, or at once if they just were. */
  function greet(isAround = false) {
    if (!options.arrival) return;
    greeting?.abort();
    const mine = (greeting = new AbortController()), { signal } = mine;
    const seen = async () => {
      if (document.hidden || signal.aborted) return;
      mine.abort();
      try {
        if (await (await options.arrival!()).isHere()) {
          late?.remove();
          late = undefined;
        } else if (!late) await bring(false);
        // It may still come, so this looks again.
        if (late) setTimeout(greet, 5000);
      } catch (e) {
        console.warn(e);
        setTimeout(greet, 5000);
      }
    };
    for (const sign of ["pointermove", "pointerdown", "keydown"]) addEventListener(sign, seen, { signal });
    if (isAround) void seen();
    if (!matchMedia("(pointer: coarse)").matches) return;
    // A finger gives no sign before it taps, so there someone who stays is enough.
    const stays = () => void setTimeout(seen, 1000);
    document.addEventListener("visibilitychange", stays, { signal });
    stays();
  }

  /** The page started over while the money was on its way in the dialog, or just before. */
  function isArriving() {
    try {
      return !!options.arrival && Date.now() - Number(sessionStorage.getItem(arriving)) < WANTED_MS;
    } catch {
      return false;
    }
  }

  function wanted() {
    try {
      const text = sessionStorage.getItem(later);
      sessionStorage.removeItem(later);
      const { wanted, at } = JSON.parse(text!);
      if (who && typeof wanted === "string" && Math.abs(Date.now() - at) < WANTED_MS) return wanted;
    } catch {
      // Nothing was.
    }
  }

  function out() {
    signedIn();
    startOver();
  }

  /** Another tab, or another app that shares the sign-in, may have changed who is signed in, or whose the keys are. */
  function look() {
    const now = whoIs();
    // Where all was cleared and another tab has made keys since, those of a busy page would end with it.
    if (answerOf(() => options.isBusy?.())) return void answerOf(() => isOutdated(app) && saveKeys(app));
    if (who && !isKept) return;
    // Somebody may have come and gone while this tab slept.
    if (now?.address === who?.address) return isOutdated(app) ? startOver() : draw();
    if (who || !now) return startOver();
    // Of a round that went to another account meanwhile, nothing stays for the next one.
    const behind = isOutdated(app) ? undefined : answerOf(stays);
    let isEntered: boolean;
    try {
      isEntered = enter(now);
    } catch (e) {
      // The next look tries again.
      return void console.warn("Not logged in yet:", e);
    }
    if (!isEntered) {
      if (behind) sessionStorage.setItem(waiting, behind);
      return startOver();
    }
    // What was pressed in this tab was pressed before, and maybe nobody looks at it.
    asking?.dialog?.end();
    for (const tell of told) tell(who);
    greet();
  }

  // Also while nobody is signed in: it's for the browser.
  if (wasOffered()) offered();
  refuse();
  const before = whoIs();
  const left = (before && answerOf(() => sessionStorage.getItem(waiting))) ?? undefined;
  answerOf(() => sessionStorage.removeItem(waiting));
  function goOn(as: Who) {
    if (!enter(as)) throw new Error("startSignIn has to come before the player's keys are read");
    // It may have waited for room, and been asked for again meanwhile.
    asking?.dialog?.end();
    // Some browsers forget after a week what a page wrote, so each visit writes it anew.
    signedIn(as);
    if (isArriving()) {
      const now = begin();
      now.answer.catch(() => {});
      // After a turn, as above.
      setTimeout(() => void settle(now, who!));
    } else greet();
  }
  try {
    if (before) goOn(before);
  } catch (e) {
    if (!noKey(e, "play")) throw e;
    console.warn(e);
    // The app asks for the keys again until it gets them, and says why it can't.
    claimLater(() => {
      const now = whoIs();
      if (who || !now) return;
      goOn(now);
      // After a turn, as the app is still getting ready.
      setTimeout(() => { for (const tell of told) tell(who); });
    });
  }
  draw();
  button.onclick = () => { if (!who) need().catch(() => {}); };
  document.addEventListener("visibilitychange", () => document.hidden || look());
  for (const event of ["focus", "pageshow", "storage"]) addEventListener(event, look);
  return { get who() { return who; }, need, money: firstMoney, moneyAgain: (say) => money(true, say), wanted, left, openName: (by) => openName(by), onChange: (tell) => void told.push(tell), alsoStays: (one, how = asks) => { [more, asks] = [one, how]; }, out };
}
