// The page before its session has answered, with the sign-in as it is.

import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { body, dialog, document, Element, leave, page, press, says, turns } from "../../pretend.page.ts";

const address = Keypair.random().publicKey();
const who = { address, how: "wallet", id: "xbull" };
const parts = new Map<string, Element>();
const part = (name: string) => parts.get(name) ?? parts.set(name, new Element()).get(name)!;
Object.assign(document, { getElementById: (id: string) => part(`#${id}`), querySelector: part });
/** Not the usual one, which ends with each test. */
const modules = new (mock.constructor as new () => typeof mock)();
modules.module("../../join.ts", { namedExports: { join: () => new Promise(() => {}) } });
modules.module("../../passkey.ts", { namedExports: {
  createPasskey: async () => who, findPasskey: async () => who, loadPasskeys: async () => {}, takesPayment: async () => {}, ready: async () => {}, notRefused: () => {}, onlyTheirs: () => {}, seenLately: async () => {}, readyBehind: async () => {}, NoAccount: class extends Error {},
} });
modules.module("../../wallet.ts", { namedExports: {
  loadWallets: async () => {}, listWallets: async () => [], pickWallet: async () => address, reopen: () => ({}), WalletError: class extends Error {}, TEST: "test-account", testAccount: () => ({}),
} });
modules.module("./sounds.ts", { namedExports: { startSounds: () => () => {} } });

/** Opens the page, which waits for its session for good. */
const open = async (name: string) => {
  leave();
  parts.clear();
  const at = `./main.ts?${name}`;
  void import(at);
  for (let i = 0; i < 50 && !part("#account").onclick && !part("#account").popoverTargetElement; i++) await new Promise((done) => setTimeout(done, 20));
};

test("the button opens the dialog, as often as it is pressed", async () => {
  // Under the name that `new.ts` gives an app made from this one, too.
  localStorage.setItem(`${"dice-test-keys".replace("test-", "")}-GOTHER`, "{}");
  await open("guest");
  for (let i = 0; i < 2; i++) {
    (part("#account").onclick as () => void)();
    await turns();
    assert(says(/^One signature puts your best round on Stellar.* stays in this browser for whoever logs in next\./));
    await press("Close");
    assert.equal(dialog(), undefined);
  }
});

test("log out logs out, after it said that not all is known", async () => {
  localStorage.setItem("flyby-signed-in", JSON.stringify(who));
  await open("account");
  const pressOut = () => body.all.filter(({ tag, textContent }) => tag === "button" && textContent === "Log out");
  const [ask, sure] = pressOut();
  ask!.press();
  await turns();
  assert(body.all.some(({ textContent }) => /^Anything you haven't kept will stay with this account/.test(textContent)));
  assert.equal(page.reloads, 0);
  sure!.press();
  assert.deepEqual([page.reloads, localStorage.getItem("flyby-signed-in")], [1, null]);
});
