import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, mock, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import type { Flyby } from "@flyby/sdk";
import { createPubkeyAccount, Ed25519Signer } from "@thruputchain/client";
import { startNames } from "../gateway/src/names.ts";
import { localStorage, Store } from "./pretend.ts";
import { body, document, Element, leave, page, press, tell, turns } from "./pretend.page.ts";
import type { SignInOptions } from "./signin.ts";
import { whoIs } from "./who.ts";

// The button's offer of a name, with all of the sign-in but the passkey's own prompt, and the session's own list of names.

const PASSKEY = { address: "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F", how: "passkey", id: "abcd", key: `B${"A".repeat(86)}` } as const;
const [OFFER, ADDRESS, OUT] = ["Pick a name", "CC7E…OM3F", "Sign up / Log in"];
class NoAccount extends Error {}
/** Apart from the others, which end with each page. */
const modules = new (mock.constructor as new () => typeof mock)();
modules.module("./passkey.ts", { namedExports: {
  createPasskey: async () => PASSKEY, findPasskey: async () => PASSKEY, loadPasskeys: async () => {}, takesPayment: async () => {}, ready: async () => {}, notRefused: () => {}, seenLately: async () => {}, prove: async () => {}, readyBehind: async () => {}, NoAccount,
} });
Object.assign(document, { querySelectorAll: () => [] });

let gateway: ReturnType<typeof startNames>;
let pages = 0;
let isSilent = false;
mock.timers.enable({ apis: ["setTimeout"] });
globalThis.fetch = (async (at: string, { body }: RequestInit = {}) => {
  const url = new URL(at);
  // A page that was left hears of no names, and stops asking.
  if (url.hostname !== `page${pages}`) return new Response("", { status: 404 });
  if (isSilent) return new Response("", { status: 503 });
  if (!body) return Response.json({ names: gateway.of(url.searchParams.get("of")!.split(",")), at: Date.now() });
  return Response.json({ name: await gateway.set(JSON.parse(String(body)), () => undefined) });
}) as typeof fetch;

/** A page as it opens, in place of the one before. */
async function open(more: Partial<SignInOptions> = {}, app = "app") {
  leave();
  page.reloads = 0;
  const at = `?page=${++pages}`;
  const names = (await import(`./names.ts${at}`)) as typeof import("./names.ts");
  const ours = [mock.module("./names.ts", { namedExports: { ...names } })];
  const account = (await import(`./account.ts${at}`)) as typeof import("./account.ts");
  ours.push(mock.module("./account.ts", { namedExports: { ...account } }));
  const { startSignIn } = (await import(`./signin.ts${at}`)) as typeof import("./signin.ts");
  for (const one of ours) one.restore();
  const button = new Element();
  const signIn = startSignIn({ app, name: "App", line: "", network: async () => ({ rpcUrl: "", passphrase: "Test", friendbot: "" }), button: button as never, ...more });
  const signer = Ed25519Signer.fromSeed(account.keys(`${app}-test-keys`).engine);
  names.playAs({ url: `http://page${pages}` } as Flyby, { account: createPubkeyAccount({ signer, nonce: 0n }) } as unknown as ReturnType<Flyby["wallet"]>);
  await pass();
  return { signIn, button };
}
const pass = async (ms = 30) => {
  mock.timers.tick(ms);
  for (let i = 0; i < 10; i++) await wait(2);
};
const menu = () => body.all.findLast(({ id }) => id === "sign-menu")!;
async function logIn({ signIn }: Awaited<ReturnType<typeof open>>) {
  void signIn.need().catch(() => {});
  await press("Create New Passkey Wallet");
  await pass(10_000);
}

beforeEach(() => {
  for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
  gateway = startNames(join(mkdtempSync(join(tmpdir(), "offer-")), "names.json"), (e) => assert.fail(String(e)));
});
afterEach(async () => {
  pages++;
  await pass(10_000);
  leave();
});

test("the button offers a name from the sign-in on, over every reload, until the menu was opened once", async () => {
  const first = await open();
  assert.equal(first.button.textContent, OUT);
  await logIn(first);
  assert.deepEqual([first.button.textContent, first.button.ariaLabel], [OFFER, `${OFFER}. Your account ${ADDRESS}`]);
  const { button } = await open();
  assert.equal(button.textContent, OFFER);
  let focused = 0;
  Object.assign(menu().querySelector("input")!, { focus: () => focused++ });
  for (const _ of [1, 2]) menu().showPopover();
  assert.deepEqual([button.textContent, button.ariaLabel, focused], [ADDRESS, `Your account ${ADDRESS}`, 1]);
  assert.equal((await open()).button.textContent, ADDRESS);
});

test("who logs out and in again, to keys of their own, is not offered a name twice", async () => {
  await logIn(await open());
  const { signIn } = await open();
  menu().showPopover();
  signIn.out();
  const out = await open();
  assert.equal(out.button.textContent, OUT);
  await logIn(out);
  assert.equal(page.reloads, 1, "the account has other keys than the page");
  assert.equal((await open()).button.textContent, ADDRESS);
});

test("an account with keys of its own is offered a name after the page started over, if nobody was before", async () => {
  await logIn(await open());
  // As with a version from before the offer, whose menu told nobody.
  (await open()).signIn.out();
  await logIn(await open());
  assert.equal(page.reloads, 1);
  assert.equal((await open()).button.textContent, OFFER);
});

test("a name picked, or the menu opened, in another tab ends the offer here", async () => {
  for (const [place, change] of [["flyby-signed-in", () => JSON.stringify({ ...whoIs(), name: "Ash" })], ["flyby-name-offered", () => "1"]] as const) {
    await logIn(await open());
    const { button, signIn } = await open();
    assert.equal(button.textContent, OFFER);
    localStorage.setItem(place, change());
    tell("storage");
    await turns();
    assert.equal(button.textContent, ADDRESS, place);
    signIn.out();
  }
});

test("an app without names offers none, but its menu has the name, so opening that ends the offer everywhere", async () => {
  await logIn(await open());
  const { button } = await open({ names: false });
  assert.equal(button.textContent, ADDRESS);
  menu().showPopover();
  assert.equal((await open()).button.textContent, ADDRESS);
});

test("each visit writes anew that a name was offered, also while nobody is signed in", async () => {
  localStorage.setItem("flyby-name-offered", "1");
  const { setItem } = Store.prototype;
  const written: string[] = [];
  Store.prototype.setItem = function (place, text) {
    written.push(`${place}: ${text}`);
    setItem.call(this, place, text);
  };
  try {
    await open();
  } finally {
    Store.prototype.setItem = setItem;
  }
  assert.equal(whoIs(), undefined);
  assert(written.includes("flyby-name-offered: 1"));
});

/** Presses `by`, and as the browser does it the menu that is its own opens or closes. */
function pressFor(signIn: { openName(by: HTMLButtonElement): void }, by = new Element() as unknown as HTMLButtonElement) {
  const was = by.popoverTargetElement;
  signIn.openName(by);
  const its = by.popoverTargetElement as unknown as Element | undefined;
  if (its && was) (its.ontoggle as (e: object) => void)({ newState: "closed" });
  else its?.showPopover();
  return by;
}

test("opened for the name before the session told any, the menu goes there once it has", async () => {
  await logIn(await open());
  for (const isClosed of [false, true]) {
    isSilent = true;
    const { signIn } = await open();
    const { form, input } = { form: menu().querySelector("form")!, input: menu().querySelector("input")! };
    let focused = 0;
    Object.assign(input, { focus: () => focused++ });
    pressFor(signIn);
    assert.deepEqual([form.hidden, focused], [true, 0]);
    if (isClosed) (menu().ontoggle as (e: object) => void)({ newState: "closed" });
    isSilent = false;
    await pass(10_000);
    await pass(10_000);
    assert.deepEqual([form.hidden, focused], isClosed ? [true, 0] : [false, 1]);
  }
});

test("the menu opened without its name field leaves the offer", async () => {
  await logIn(await open());
  isSilent = true;
  const { button } = await open();
  menu().showPopover();
  assert.equal(menu().querySelector("form")!.hidden, true);
  isSilent = false;
  await pass(10_000);
  await pass(10_000);
  assert.equal(button.textContent, OFFER);
});

test("a press elsewhere on the page opens the menu at the name, and the next one closes it", async () => {
  const guest = await open();
  assert.ok(!pressFor(guest.signIn).popoverTargetElement, "nobody is signed in");
  await logIn(guest);
  const { signIn } = await open();
  let focused = 0;
  Object.assign(menu().querySelector("input")!, { focus: () => focused++ });
  const by = pressFor(signIn);
  assert.deepEqual([by.popoverTargetElement as unknown, focused], [menu(), 1]);
  pressFor(signIn, by);
  assert.equal(focused, 1);
  menu().showPopover();
  assert.equal(focused, 1, "the button alone leads to the address");
});
