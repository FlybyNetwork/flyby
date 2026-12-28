// What players are called, the same on every app. The gateway keeps the names and decides which it takes. A page draws default
// ones until it has them, and does without if the gateway is from before there were any.

import { type Flyby, nameMessage, playerOf } from "@flyby/sdk";
import { StrKey } from "@stellar/stellar-sdk";
import { toBase58 } from "@thruputchain/client";
import { defaultName } from "./default-name.ts";
import { signedIn, whoPlays } from "./who.ts";

type Wallet = Pick<ReturnType<Flyby["wallet"]>, "account">;

/** A name that somebody changes is on every page after this long. */
const LOOK_MS = 10_000;
const SOON_MS = 30;
const ANSWER_MS = 10_000;
/** As many as the gateway tells at once. */
const MOST = 100;
/** A name in a text is asked for again if it was read this lately. */
const READ_MS = 60_000;
/** After too many new names, as long as this passes before the next try. */
const AGAIN_MS = 60_000;
/** What a guest's key chose to be called, which goes along to every region it plays in, and then to their account. */
const CHOSEN = "flyby-chosen-name";
const SILENT = "The session doesn't answer right now. Try again in a moment.";

let mine: { url: string; wallet: Wallet; account: string } | undefined;
/** The names that the gateway has, by account on the session. */
const known = new Map<string, string>();
/** Accounts that it was asked about, and when each was read as text. */
const asked = new Set<string>();
const read = new Map<string, number>();
/** Once it has told names, and once it turned out to have none. */
let isOn = false;
let isOff = false;
/** Its clock less this one's. */
let ahead = 0;
let signedAt = 0;
/** What it did not take from this page, and until when it is not asked again. */
let refused: { name: string; why?: string; until: number } | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let isSoon = false;
/** Those who say what the player is called. */
const changed = new Set<() => void>();
const tell = () => changed.forEach((draw) => draw());

/** Some apps list players by their key on Stellar. */
const accountOf = (address: string) => (StrKey.isValidEd25519PublicKey(address) ? playerOf(StrKey.decodeEd25519PublicKey(address)) : address);
const defaultOf = (account: string) => defaultName((account === mine?.account && whoPlays()?.address) || account);
function chosen(): string | undefined {
  try {
    const { account, name } = JSON.parse(localStorage.getItem(CHOSEN)!);
    if (account === mine?.account && typeof name === "string" && name.length <= 32) return name;
  } catch {
    // None, or not ours.
  }
}
function choose(what?: string) {
  try {
    if (what) localStorage.setItem(CHOSEN, what);
    else localStorage.removeItem(CHOSEN);
  } catch (e) {
    console.warn("Nothing is kept here:", e);
  }
}
function called(account: string) {
  const here = known.get(account);
  if (here || account !== mine?.account) return here ?? defaultOf(account);
  const name = wish();
  return (name === refused?.name ? undefined : name) || defaultOf(account);
}
/** What they want to be called, if they ever said. */
const wish = () => whoPlays()?.name ?? chosen();
/** One who took their name back is known by the usual one of their key, also after they sign up. */
const isUsual = (name: string) => name === defaultOf(mine!.account) || name === defaultName(mine!.account);
const tags = () => document.querySelectorAll<HTMLElement>("[data-player]");

/** Tells where the names are, and which key plays: it signs the player's own. */
export function playAs({ url }: Pick<Flyby, "url">, wallet: Wallet) {
  if (typeof document === "undefined") return;
  if (mine && mine.url !== url) {
    // Another region has names of its own.
    for (const one of [known, asked]) one.clear();
    [isOn, isOff, refused] = [false, false, undefined];
    tell();
  }
  const account = toBase58(wallet.account.address);
  if (mine?.account !== account) refused = undefined;
  mine = { url, wallet, account };
  soon();
}

/** What somebody is called, for a text. Where there is room for a button, `nameTag` is better. */
export function nameOf(address: string) {
  const account = accountOf(address);
  read.set(account, Date.now());
  if (!asked.has(account)) soon();
  return called(account);
}

/** Somebody's name, and their address one press away, as anybody may take any name. It changes by itself when they do. */
export function nameTag(address: string) {
  const tag = document.createElement("button");
  const account = accountOf(address);
  // The browser opens the card after this, and closes it at the next press.
  const onclick = () => { tag.popoverTargetElement ??= cardOf(tag, address); };
  Object.assign(tag, { type: "button", className: "player", textContent: called(account), onclick });
  tag.dataset.player = account;
  if (!asked.has(account)) soon();
  return tag;
}

function cardOf(tag: HTMLButtonElement, address: string) {
  const name = make("b", { textContent: tag.textContent });
  return cardBy(tag, "Player", () => { name.textContent = tag.textContent; }, name, make("p", { className: "sign-address", textContent: address }), copyButton(address));
}

/** Lets a guest set their name, as they have no account's menu. */
export function nameCard(by: HTMLButtonElement) {
  // It is open, and the button closes it.
  if (by.popoverTargetElement) return;
  const { form, fill } = nameForm(() => card.hidePopover());
  const card = cardBy(by, "Your name", fill, form);
  form.querySelector("input")!.autofocus = true;
  by.popoverTargetElement = card;
}

/** A small card under `tag`, which is gone once it is closed. */
function cardBy(tag: HTMLButtonElement, ariaLabel: string, opens: () => void, ...inside: Node[]) {
  const card = make("div", { className: "sign-card", popover: "auto", role: "dialog", ariaLabel });
  card.append(...inside);
  card.onbeforetoggle = (e) => {
    if ((e as ToggleEvent).newState !== "open") return;
    opens();
    const { left, bottom } = tag.getBoundingClientRect();
    const page = document.documentElement;
    Object.assign(card.style, { left: `${Math.max(16, Math.min(left, page.clientWidth - 304))}px`, top: `${Math.max(16, Math.min(bottom + 8, page.clientHeight - 170))}px` });
  };
  card.ontoggle = (e) => {
    if ((e as ToggleEvent).newState === "open") return;
    card.remove();
    tag.popoverTargetElement = null;
  };
  document.body.append(card);
  return card;
}

export function copyButton(address: string) {
  const copy = make("button", { type: "button", textContent: "Copy address", onclick: () => {
    navigator.clipboard.writeText(address).then(() => {
      copy.textContent = "Copied";
      setTimeout(() => { copy.textContent = "Copy address"; }, 1500);
    }, () => { copy.textContent = "Select it above to copy"; });
  } });
  return copy;
}

const make = <T extends keyof HTMLElementTagNameMap>(tag: T, more: object) => Object.assign(document.createElement(tag), more);

function soon() {
  if (!mine || isOff || isSoon) return;
  isSoon = true;
  clearTimeout(timer);
  timer = setTimeout(look, SOON_MS);
}

async function look() {
  isSoon = false;
  // Whatever is wrong with the line, the app tells of it.
  if (!document.hidden) await ask().then(agree).catch(() => {});
  if (isOff || isSoon) return;
  clearTimeout(timer);
  timer = setTimeout(look, LOOK_MS);
}

async function ask() {
  const { url, account } = mine!;
  for (const [one, at] of read) if (at < Date.now() - READ_MS) read.delete(one);
  const all = [...new Set([account, ...[...tags()].map(({ dataset }) => dataset.player!), ...read.keys()])];
  for (let i = 0; i < all.length; i += MOST) {
    const some = all.slice(i, i + MOST);
    for (const one of some) asked.add(one);
    const before = signedAt;
    const answer = await fetch(`${url}/names?of=${some}`, { signal: AbortSignal.timeout(ANSWER_MS) });
    // Another region is shown by now.
    if (mine!.url !== url) return;
    if (answer.status === 404) return void ([isOn, isOff] = [false, true]);
    if (!answer.ok) throw new Error(`${answer.status}`);
    const { names, at } = await answer.json() as { names: Record<string, string>; at: number };
    if (mine!.url !== url) return;
    isOn = true;
    ahead = at - Date.now();
    for (const one of some) {
      // The player's own may be older than what they chose meanwhile.
      if (one === account && signedAt !== before) continue;
      if (names[one]) known.set(one, names[one]);
      else known.delete(one);
    }
  }
  draw();
}

function draw() {
  for (const tag of tags()) {
    const name = called(tag.dataset.player!);
    if (tag.textContent !== name) tag.textContent = name;
  }
  tell();
}

/** Each app has a key of its own. Here the name of whoever signed in and that of the key become one, and a guest's comes along. */
async function agree() {
  if (!isOn) return;
  const who = whoPlays();
  const here = known.get(mine!.account);
  // They had one before they signed up, or last logged out.
  const had = chosen() ?? (here && !isUsual(here) ? here : undefined);
  if (who && who.name === undefined && had) {
    signedIn({ ...who, name: had });
    // The account may not have it either, and hears so itself.
    if (refused) refused.until = 0;
    tell();
  }
  // From now on the name is the account's, which can be renamed in any app.
  if (who && chosen() !== undefined) choose();
  const wanted = who ? who.name ?? had : chosen();
  if (!who && wanted === undefined) return;
  const name = wanted || defaultOf(mine!.account);
  if (name === here || (name === refused?.name && Date.now() < refused.until)) return;
  const { url } = mine!;
  const { code, why } = await send(name);
  // Another region is shown by now, and has yet to hear the name.
  if (mine!.url !== url) return;
  // A 409 is about the time that it was signed at.
  if (code >= 400 && code < 500 && code !== 409) {
    refused = { name, why, until: code === 429 ? Date.now() + AGAIN_MS : Infinity };
    draw();
  } else if (code === 200 && wanted) refused = undefined;
  const now = whoPlays();
  // It was taken away.
  if (code === 422 && now?.name === name) signedIn({ ...now, name: "" });
}

/** Has the gateway call the player this. Gives its answer. */
async function send(name: string): Promise<{ code: number; why?: string }> {
  const { url, wallet, account } = mine!;
  signedAt = Math.max(Date.now() + ahead, signedAt + 1);
  const at = signedAt;
  const { ed25519 } = await wallet.account.signers[0]!.signer.sign(nameMessage(name, at)) as { ed25519: Uint8Array };
  const { publicKey } = wallet.account as unknown as { publicKey: { ed25519: Uint8Array } };
  const answer = await fetch(`${url}/names`, {
    method: "POST",
    body: JSON.stringify({ key: toBase58(publicKey.ed25519), name, at, signature: toBase58(ed25519) }),
    signal: AbortSignal.timeout(ANSWER_MS),
  });
  const said = await answer.text();
  if (!answer.ok) return { code: answer.status, why: whyRefused(answer.status, said) };
  if (mine!.url === url) known.set(account, JSON.parse(said).name);
  draw();
  return { code: 200 };
}

/** The gateway has a whole sentence for a name that is not possible, and for one who changes it too often. */
function whyRefused(code: number, said: string) {
  if ((code === 422 || code === 429) && said.endsWith(".")) return said;
  if (code === 429) return "Too many calls from your network. Wait a few seconds and try again.";
  return code < 500 ? "Your name couldn't be saved. Reload the page and try again." : SILENT;
}

/** Why the player cannot be called that, if so. Without a name they get their default one back. */
async function rename(text: string): Promise<string | undefined> {
  const rules = await import("@flyby/sdk/names");
  const { url, account } = mine!;
  const name = rules.tidy(text);
  const why = (name && rules.whyNotName(name)) || (await send(name || defaultOf(mine!.account))).why;
  if (why) return why;
  refused = undefined;
  const who = whoPlays();
  if (who) signedIn({ ...who, name });
  else choose(JSON.stringify({ account, name }));
  // Another region is shown by now, and has yet to hear it.
  if (mine!.url !== url) soon();
  tell();
}

function nameForm(done: () => void) {
  const label = make("label", { textContent: "Name" });
  const input = make("input", { type: "text", maxLength: 32, autocomplete: "off", spellcheck: false });
  const save = make("button", { type: "submit", textContent: "Save" });
  const line = make("p", { hidden: true });
  line.role = "alert";
  const say = (why = "") => {
    line.textContent = why;
    line.hidden = !why;
    input.ariaInvalid = String(!!why);
  };
  const form = make("form", { className: "sign-name", onsubmit: async (e: Event) => {
    e.preventDefault();
    if (save.ariaBusy === "true") return;
    save.ariaBusy = "true";
    const why = await rename(input.value).catch(() => SILENT);
    save.ariaBusy = "false";
    say(why);
    if (why) input.focus();
    else done();
  } });
  input.oninput = () => say();
  // Typed here, a letter is not one of the app's keys.
  form.onkeydown = (e) => e.stopPropagation();
  label.append(input);
  form.append(label, save, line);
  const fill = () => {
    const [name, usual] = [called(mine!.account), defaultOf(mine!.account)];
    input.placeholder = usual;
    input.value = name === usual ? "" : name;
    say();
  };
  return { form, save, fill };
}

/** For the menu of whoever is signed in. `show` is for each time that it opens, and `draw` for when `isUnnamed` may say otherwise. */
export function nameField(draw = () => {}) {
  changed.add(draw);
  const { form, save, fill } = nameForm(() => {
    save.textContent = "Saved";
    setTimeout(() => { save.textContent = "Save"; }, 1500);
  });
  form.hidden = true;
  // Somebody has just signed in, and the key may have a name already, or not theirs yet.
  soon();
  return { form, show: () => {
    form.hidden = !isOn;
    if (isOn) fill();
  } };
}

/** Whether whoever is signed in goes by the usual name and has chosen none. False while the gateway tells no names. */
export function isUnnamed() {
  const who = whoPlays();
  if (!isOn || !who || who.name !== undefined || chosen()) return false;
  const here = known.get(mine!.account);
  return !here || isUsual(here);
}

export interface OwnName {
  name: string;
  isPicked: boolean;
  /** The one they chose, if it was not taken here, and why. */
  refused?: { name: string; why?: string };
}

/** Tells what others call the player, at every look at the names: nothing until the session has told any, unless they chose theirs before. */
export function ownName(told: (own?: OwnName) => void) {
  const draw = () => {
    if (!mine || isOff || (!isOn && !wish())) return told();
    const name = called(mine.account);
    const isRefused = !!refused && name !== refused.name;
    told({ name, isPicked: whoPlays()?.name !== undefined || !isUsual(name), ...(isRefused && { refused: { name: refused!.name, why: refused!.why } }) });
  };
  changed.add(draw);
  draw();
}
