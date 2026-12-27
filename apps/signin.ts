// One way in for every app: the button in the header, the dialog that asks who plays, and the menu of whoever is signed in.
// Its look is in signin.css, and its colours are the app's.

import type { ContractSigner, StellarNetwork, StellarSigner } from "@flyby/sdk";
import { StrKey } from "@stellar/stellar-sdk";
import { claim } from "./account.ts";
import { createPasskey, findPasskey, loadPasskeys, NoAccount, ready, readyBehind } from "./passkey.ts";
import { listWallets, loadWallets, pickWallet, reopen, type Wallet, WalletError } from "./wallet.ts";
import { brief, signedIn, site, type Who, whoIs } from "./who.ts";

export interface SignedIn {
  address: string;
  how: "wallet" | "passkey";
  /** Ready to sign: opens the wallet again, or waits for the passkey's account to be made. */
  signer(): Promise<StellarSigner | ContractSigner>;
}

export interface SignIn {
  readonly who: SignedIn | undefined;
  /** Who plays. Opens the dialog if nobody is signed in, and rejects with `NotSignedIn` if it is closed. */
  need(): Promise<SignedIn>;
  onChange(told: (who: SignedIn | undefined) => void): void;
  /** Signs out, here and on every app that shares the sign-in, and starts the page over. */
  out(): void;
}

export interface SignInOptions {
  /** What the app's keys in the browser start with: `<app>-test-keys`. */
  app: string;
  name: string;
  /** Of the app, for one who signs in for the first time. */
  line: string;
  network: () => Promise<StellarNetwork>;
  /** In the header. What it says is up to this. */
  button: HTMLElement;
  /** What would stay behind if they logged out now, such as "$12.00 and a bet on red". */
  stays?: () => string | undefined;
}

/** The dialog was closed, and nobody signed in. */
export class NotSignedIn extends Error {}

/** Its page at an explorer. */
export const pageOf = (address: string) => `https://testnet.steexp.com/${address.startsWith("C") ? "contract" : "account"}/${address}`;

const FINE = "Everything runs on Stellar's test network. The money is worth nothing.";
const WAYS = [
  { how: "wallet", label: "Connect Wallet", what: "Freighter, LOBSTR, xBull and others", now: "" },
  { how: "new", label: "Create New Passkey Wallet", what: "Your fingerprint, face or device PIN. No app, no seed phrase", now: "Your device asks you to confirm" },
  { how: "old", label: "Log In With Existing Passkey Wallet", what: "Made one before? Use it again", now: "Pick your passkey on your device" },
] as const;
type Way = (typeof WAYS)[number]["how"];

const svg = (path: string) => `<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
const KEY = '<circle cx="7" cy="13" r="3.25"/><path d="m9.4 10.6 6.1-6.1M13 7l2.25 2.25"/>';
const ICONS: Record<Way, string> = {
  wallet: svg('<rect x="2.75" y="5" width="14.5" height="11" rx="2"/><path d="M2.75 8.5h14.5M13 12.25h1.25"/>'),
  new: svg('<path d="M4.4 13.5c.4-1.1.6-2.3.6-3.5a5 5 0 0 1 8.6-3.5M15 10c0 1.9-.3 3.7-.9 5.400M7.5 16.200c.7-1.9 1-4 1-6.200a1.5 1.5 0 0 1 3 0c0 2.5-.4 4.9-1.2 7.100M3.3 6.700A7.750 7.750 0 0 1 14.5 3.700M16.9 6.500c.5 1.1.8 2.3.8 3.5 0 .8 0 1.5-.1 2.2"/>'),
  old: svg(KEY),
};
const CROSS = svg('<path d="m5.5 5.5 9 9m0-9-9 9"/>');
const BACK = svg('<path d="M12 5 7 10l5 5"/>');

type Attributes = Record<string, string | boolean | (() => void)>;
function el<T extends keyof HTMLElementTagNameMap>(tag: T, more: Attributes = {}, ...inside: (Node | string)[]) {
  const element = document.createElement(tag);
  Object.assign(element, more);
  element.append(...inside);
  return element;
}

/** Why this browser cannot use a passkey here, if so. */
function whyNoPasskey(net?: StellarNetwork) {
  if (net && !net.passphrase.startsWith("Test")) return "Works on Stellar's test network only";
  if (/^[\d.]+$|:/.test(site())) return "Open this page by its name instead of its number: a passkey belongs to a name";
  if (!("PublicKeyCredential" in window)) return "This browser cannot use passkeys. Try a newer one";
}

function whyNot(e: unknown, way: Way) {
  if (e instanceof NoAccount) return "That passkey has no account on Stellar's test network. Create a new one.";
  if (e instanceof WalletError) {
    if (way === "wallet") return "Your wallet gave no account. Unlock it and try again.";
    return way === "new" ? "Your device did not confirm it, so nothing was made. Try again." : "No passkey was used. Try again, or create a new one.";
  }
  return way === "wallet" ? "The wallets did not load. Check your connection and try again." : "That did not work. Check your connection and try again.";
}

/** Asks who plays. `done` is told once, and never after `closed`. Gives what closes it. */
function ask({ name, line, network }: SignInOptions, done: (who: Who) => void, closed: () => void) {
  /** What was asked for last. An answer to anything earlier comes too late. */
  let asked = 0;
  let isOver = false;
  let net: StellarNetwork | undefined;
  // One passkey serves all apps there, so it is not named after one of them.
  const maker = site() === "flyby.network" ? "Flyby" : name;

  const fine = el("p", { className: "sign-fine", role: "status" }, FINE);
  const say = (text: string) => {
    fine.textContent = text || FINE;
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
  const back = el("button", { type: "button", className: "sign-round", ariaLabel: "Back", innerHTML: BACK, onclick: () => show(first, ways[0]!.button) });
  const first = el("div", { className: "sign-view" },
    el("h2", { id: "sign-title" }, "Sign up or log in to get started"), el("p", { className: "sign-line" }, line),
    el("div", { className: "sign-ways" }, ...ways.map(({ button }) => button)));
  const second = el("div", { className: "sign-view" },
    el("h2", {}, back, "Connect Wallet"), el("p", { className: "sign-line" }, "Pick yours. It only tells us your address."), list);
  const dialog: HTMLDialogElement = el("dialog", { id: "sign" },
    el("div", { className: "sign-box" }, el("div", { className: "sign-views" }, first, second), fine,
      el("button", { type: "button", className: "sign-round sign-close", ariaLabel: "Close", innerHTML: CROSS, onclick: () => dialog.close() })));
  dialog.setAttribute("aria-labelledby", "sign-title");

  function show(view: HTMLElement, focus?: HTMLElement) {
    asked++;
    busy();
    say("");
    for (const one of [first, second]) one.inert = one !== view;
    focus?.focus();
  }

  /** While something is asked of the person, `way` says so and nothing else can be pressed. */
  function busy(way?: Way) {
    const why = whyNoPasskey(net);
    for (const { how, button, about, what } of ways) {
      const cannot = how === "wallet" ? undefined : why;
      about.textContent = cannot ?? what;
      button.disabled = !!cannot || (!!way && way !== how);
      button.ariaBusy = String(way === how);
    }
    for (const row of list.querySelectorAll("button")) row.disabled = !!way;
  }

  async function press(way: Way) {
    if (way === "wallet") return openList();
    await attempt(way, async () => {
      net = await network();
      return way === "new" ? createPasskey(net, maker) : findPasskey(net, maker);
    });
  }

  async function attempt(way: Way, sign: () => Promise<Who>) {
    const mine = ++asked;
    const from = document.activeElement;
    say("");
    busy(way);
    try {
      const who = await sign();
      if (mine === asked && !isOver) end(who);
    } catch (e) {
      console.warn(e);
      if (mine !== asked || isOver) return;
      busy();
      say(whyNot(e, way));
      if (from instanceof HTMLElement) from.focus();
    }
  }

  async function openList() {
    show(second, back);
    const mine = asked;
    list.replaceChildren(el("p", {}, "Looking for your wallets"));
    try {
      const wallets = await listWallets();
      if (mine !== asked || isOver) return;
      list.replaceChildren(...wallets.map(rowOf));
      const around = wallets.find(({ isAround }) => isAround);
      if (around) pick(around);
      else if (document.activeElement === back) list.querySelector("button")?.focus();
    } catch (e) {
      console.warn(e);
      if (mine !== asked || isOver) return;
      show(first, ways[0]!.button);
      say(whyNot(e, "wallet"));
    }
  }

  function rowOf(wallet: Wallet) {
    const inside = [el("img", { src: wallet.icon, alt: "", width: "24", height: "24" } as Attributes), el("b", {}, wallet.name)];
    const row = wallet.isHere
      ? el("button", { type: "button", className: "sign-wallet", onclick: () => pick(wallet) }, ...inside)
      : el("a", { className: "sign-wallet", href: wallet.url, target: "_blank", rel: "noopener" }, ...inside, el("small", {}, "Get it"));
    return el("div", { role: "listitem" }, row);
  }

  const pick = ({ id, name }: Wallet) => void attempt("wallet", async () => {
    fine.textContent = `Confirm it in ${name}.`;
    const address = await pickWallet(id);
    if (!StrKey.isValidEd25519PublicKey(address)) throw new WalletError(`${id} gave no account`);
    return { address, how: "wallet", id };
  });

  function end(who?: Who) {
    if (isOver) return;
    isOver = true;
    dialog.close();
    // What had the focus gets it back from the browser, and by then what comes next may want it.
    dialog.remove();
    if (who) done(who);
    else closed();
  }

  dialog.onclose = () => end();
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
    if (ways.every(({ button }) => button.ariaBusy !== "true")) busy();
  }, () => {});
  loadWallets().catch(() => {});
  if (!whyNoPasskey()) loadPasskeys().catch(() => {});
  return () => end();
}

/** The address, and the way out. */
function menuOf(button: HTMLElement, { address }: SignedIn, out: () => void, stays: () => string | undefined) {
  const copy = el("button", { type: "button", onclick: () => {
    navigator.clipboard.writeText(address).then(() => {
      copy.textContent = "Copied";
      setTimeout(() => { copy.textContent = "Copy address"; }, 1500);
    }, () => { copy.textContent = "Select it above to copy"; });
  } }, "Copy address");
  const leave = el("button", { type: "button", onclick: () => {
    const left = stays();
    if (!left) return out();
    actions.hidden = true;
    sure.hidden = false;
    sure.querySelector("p")!.textContent = `${left} will stay with this account in this browser. Log in with it again to get back to it.`;
    sure.querySelector("button")!.focus();
  } }, "Log out");
  const actions = el("div", {}, copy, el("a", { href: pageOf(address), target: "_blank", rel: "noopener" }, "See it on Stellar"), leave);
  const sure: HTMLElement = el("div", { hidden: true }, el("p"), el("button", { type: "button", onclick: out }, "Log out"),
    el("button", { type: "button", onclick: () => menu.hidePopover() }, "Stay logged in"));
  const menu: HTMLElement = el("div", { id: "sign-menu", role: "dialog", ariaLabel: "Your account" }, el("p", { className: "sign-address" }, address), actions, sure);
  menu.popover = "auto";
  document.body.append(menu);
  menu.ontoggle = (e) => {
    const isOpen = (e as ToggleEvent).newState === "open";
    button.ariaExpanded = String(isOpen);
    if (isOpen) copy.focus();
  };
  /** Below the button, and on the page also where that is narrow. */
  const place = () => {
    const { bottom, right } = button.getBoundingClientRect();
    const wide = document.documentElement.clientWidth;
    Object.assign(menu.style, { top: `${bottom + 8}px`, right: `${Math.max(16, Math.min(wide - right, wide - menu.offsetWidth - 16))}px` });
  };
  addEventListener("resize", () => menu.hidePopover());
  return () => {
    actions.hidden = false;
    sure.hidden = true;
    menu.showPopover({ source: button } as never);
    place();
  };
}

/** Starts the sign-in of an app. It has to come before anything reads the player's keys. */
export function startSignIn(options: SignInOptions): SignIn {
  const { app, name, network, button } = options;
  const told: ((who: SignedIn | undefined) => void)[] = [];
  let who: SignedIn | undefined;
  /** While the dialog is open. */
  let asking: { answer: Promise<SignedIn>; done: (who: SignedIn) => void; close: () => void } | undefined;
  let openMenu = () => {};
  /** False in a browser that keeps nothing for us: then only this page knows who signed in. */
  let isKept = true;

  function enter(kept: Who, isNews: boolean) {
    if (isNews) {
      signedIn(kept);
      isKept = whoIs()?.address === kept.address;
    }
    if (!claim(app, kept.address)) return false;
    const { address, how } = kept;
    who = { address, how, signer: async () => (how === "wallet" ? reopen(kept.id, address) : ready(await network(), name, kept)) };
    openMenu = menuOf(button, who, out, options.stays ?? (() => undefined));
    draw();
    // After a turn, as `network` may use what the app's page sets up below this call.
    if (how === "passkey") setTimeout(() => network().then((net) => readyBehind(net, name, kept)).catch(console.warn));
    return true;
  }

  function draw() {
    button.dataset.sign = who ? "in" : "out";
    button.textContent = who ? brief(who.address) : "Sign up / Log in";
    button.ariaLabel = who ? `Your account ${brief(who.address)}` : null;
    button.ariaHasPopup = "dialog";
  }

  /** Goes on as `kept`, or starts the page over if that account has keys of its own here. */
  function goOn(kept: Who, isNews: boolean) {
    const now = asking;
    if (!enter(kept, isNews)) return location.reload();
    asking = undefined;
    now?.close();
    for (const tell of told) tell(who);
    now?.done(who!);
  }

  function need(): Promise<SignedIn> {
    if (who) return Promise.resolve(who);
    if (asking) return asking.answer;
    let done!: (who: SignedIn) => void;
    let fail!: (why: Error) => void;
    const answer = new Promise<SignedIn>((then, or) => ([done, fail] = [then, or]));
    const close = ask(options, (kept) => goOn(kept, true), () => {
      // Closed because they signed in elsewhere: then there is an answer.
      if (!asking) return;
      asking = undefined;
      fail(new NotSignedIn("Nobody signed in"));
    });
    asking = { answer, done, close };
    return answer;
  }

  function out() {
    signedIn();
    location.reload();
  }

  /** Another tab, or another app that shares the sign-in, may have changed who is signed in. */
  function look() {
    const now = whoIs();
    if (!isKept || now?.address === who?.address) return;
    if (who || !now) location.reload();
    else goOn(now, false);
  }

  const before = whoIs();
  if (before && !enter(before, false)) throw new Error("startSignIn has to come before the player's keys are read");
  draw();
  button.onclick = () => (who ? openMenu() : void need().catch(() => {}));
  document.addEventListener("visibilitychange", () => document.hidden || look());
  for (const event of ["focus", "pageshow", "storage"]) addEventListener(event, look);
  return { get who() { return who; }, need, onChange: (tell) => void told.push(tell), out };
}
