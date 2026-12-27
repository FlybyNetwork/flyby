import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { localStorage } from "./pretend.ts";
import type { Who } from "./who.ts";

/** As much of a page's elements as the sign-in uses. */
class Element extends EventTarget {
  [key: string]: unknown;
  children: Element[] = [];
  parent?: Element;
  dataset: Record<string, string> = {};
  style = {};
  textContent = "";
  tag = "";
  append(...inside: (Element | string)[]) {
    for (const one of inside) {
      if (typeof one === "string") this.textContent += one;
      else this.children.push(Object.assign(one, { parent: this }));
    }
  }
  replaceChildren(...inside: Element[]) {
    this.children = [];
    this.append(...inside);
  }
  remove() { this.parent?.children.splice(this.parent.children.indexOf(this), 1); }
  setAttribute() {}
  get all(): Element[] { return this.children.flatMap((one) => [one, ...one.all]); }
  querySelectorAll(tag: string) { return this.all.filter((one) => one.tag === tag); }
  querySelector(tag: string) { return this.querySelectorAll(tag)[0]; }
  focus() {}
  showModal() { this.open = true; }
  close() {
    if (!this.open) return;
    this.open = false;
    (this.onclose as () => void)();
  }
  press() { (this.onclick as () => void)(); }
}
const body = new Element();
const events = new EventTarget();
let reloads = 0;
Object.assign(globalThis, {
  document: Object.assign(new EventTarget(), { body, activeElement: null, createElement: (tag: string) => Object.assign(new Element(), { tag }) }),
  window: { PublicKeyCredential: {} },
  HTMLElement: Element,
  location: { hostname: "localhost", reload: () => void reloads++ },
  addEventListener: events.addEventListener.bind(events),
});

const address = Keypair.random().publicKey();
let makes: () => Promise<Who>;
let picks: () => Promise<string>;
class WalletError extends Error {}
class NoAccount extends Error {}
/** Apart from the others, which end with each test. */
const modules = new (mock.constructor as new () => typeof mock)();
modules.module("./passkey.ts", { namedExports: {
  createPasskey: () => makes(), findPasskey: () => makes(), loadPasskeys: async () => {}, ready: async () => {}, readyBehind: async () => {}, NoAccount,
} });
modules.module("./wallet.ts", { namedExports: {
  loadWallets: async () => {}, listWallets: async () => [{ id: "xbull", name: "xBull", isHere: true }], pickWallet: () => picks(),
  reopen: (id: string, address: string) => ({ id, address }), WalletError,
} });

const PASSKEY = { address: "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F", how: "passkey", id: "abcd" } as const;
const turns = async () => { for (let i = 0; i < 20; i++) await null; };
const dialog = () => body.children.find(({ tag }) => tag === "dialog");
const press = async (label: string) => {
  const button = dialog()!.all.find((one) => one.tag === "button" && [one, ...one.all].some(({ textContent, ariaLabel }) => textContent === label || ariaLabel === label));
  button!.press();
  await turns();
};
const stored = () => Object.fromEntries(Object.entries(localStorage));

let pages = 0;
/** A page that was just opened. */
async function page() {
  const { startSignIn, NotSignedIn } = (await import(`./signin.ts?page=${++pages}`)) as typeof import("./signin.ts");
  const button = new Element();
  const signIn = startSignIn({ app: "app", name: "App", line: "", network: async () => ({ rpcUrl: "", passphrase: "Test", friendbot: "" }), button: button as never });
  return { signIn, button, NotSignedIn };
}

beforeEach(() => {
  reloads = 0;
  makes = async () => PASSKEY;
  picks = async () => address;
});
afterEach(() => body.replaceChildren());

test("closing the dialog rejects, and changes nothing, also if an answer comes later", async () => {
  const { signIn, button, NotSignedIn } = await page();
  localStorage.setItem("app-test-keys", "one");
  const before = stored();
  let give = (_: Who) => {};
  makes = () => new Promise((done) => (give = done));
  const needs = [signIn.need(), signIn.need()];
  assert.equal(body.children.length, 1, "one dialog for all who ask");
  await press("Create New Passkey Wallet");
  await press("Close");
  for (const one of needs) await assert.rejects(one, NotSignedIn);
  give(PASSKEY);
  await turns();
  assert.deepEqual(stored(), before);
  assert.equal(signIn.who, undefined);
  assert.equal(button.textContent, "Sign up / Log in");
  assert.equal(dialog(), undefined);
  assert.equal(reloads, 0);
});

test("what went wrong is said in the dialog, and another try goes on from there", async () => {
  const { signIn } = await page();
  const need = signIn.need();
  makes = async () => { throw new WalletError("no"); };
  await press("Create New Passkey Wallet");
  assert(dialog()!.all.some(({ textContent }) => /did not confirm/.test(textContent)));
  makes = async () => { throw new NoAccount(); };
  await press("Log In With Existing Passkey Wallet");
  assert(dialog()!.all.some(({ textContent }) => /has no account/.test(textContent)));
  localStorage.setItem("app-test-keys", "one");
  const told: unknown[] = [];
  signIn.onChange((who) => told.push(who));
  await press("Connect Wallet");
  picks = async () => "not an address";
  await press("xBull");
  assert.equal(signIn.who, undefined);
  picks = async () => address;
  await press("xBull");
  const who = await need;
  assert.deepEqual([who.address, who.how], [address, "wallet"]);
  assert.deepEqual(await who.signer(), { id: "xbull", address });
  assert.deepEqual(told, [who]);
  assert.equal(localStorage.getItem(`app-keys-${address}`), "one");
  assert.equal(reloads, 0);
  assert.equal(await signIn.need(), who, "without a dialog");
  assert.equal(dialog(), undefined);
});
