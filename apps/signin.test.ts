import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import * as sdk from "@flyby/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { localStorage } from "./pretend.ts";
import { body, buttonOf, dialog, document, Element, leave, page, press, says, tell, turns } from "./pretend.page.ts";
import type { Who } from "./who.ts";

const [address, another] = [Keypair.random().publicKey(), Keypair.random().publicKey()];
const PASSKEY = { address: "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F", how: "passkey", id: "abcd", key: `B${"A".repeat(86)}` } as const;
const wallet = (of: string): Who => ({ address: of, how: "wallet", id: "xbull" });
let makes: (until?: AbortSignal) => Promise<Who>;
let picks: () => Promise<string>;
let asksMemo: boolean;
let prompts: number;
let behind: string[];
class WalletError extends Error {}
class NoAccount extends Error {}
/** Apart from the others, which end with each test. */
const modules = new (mock.constructor as new () => typeof mock)();
const prompt = (_net: unknown, _name: unknown, until?: AbortSignal) => (prompts++, makes(until));
modules.module("@flyby/sdk", { namedExports: { ...sdk, needsMemo: async () => asksMemo } });
/** The offer of a name, if one is made here. */
let offers: ((done: () => void) => Element) | undefined;
const names = await import("./names.ts");
modules.module("./names.ts", { namedExports: { ...names, offerName: (done: () => void) => offers?.(done) } });
modules.module("./passkey.ts", { namedExports: {
  createPasskey: prompt, findPasskey: prompt, loadPasskeys: async () => {}, ready: async () => {}, readyBehind: async (_: unknown, _name: unknown, who: Who) => void behind.push(who.address), NoAccount,
} });
modules.module("./wallet.ts", { namedExports: {
  loadWallets: async () => {}, listWallets: async () => [{ id: "xbull", name: "xBull", isHere: true }], pickWallet: () => picks(),
  reopen: (id: string, address: string) => ({ id, address }), WalletError, TEST: "test-account", testAccount: () => ({ publicKey: () => another }),
} });

const stored = () => Object.fromEntries(Object.entries(localStorage));
const TESTNET = { rpcUrl: "", passphrase: "Test", friendbot: "" };

let pages = 0;
/** A page that was just opened, and plays with the keys it finds. */
async function open(network: () => Promise<typeof TESTNET> = async () => TESTNET, fresh = `keys of page ${pages + 1}`) {
  const at = `?page=${++pages}`;
  // Its own copy, as the keys in use are the page's.
  const account = (await import(`./account.ts${at}`)) as typeof import("./account.ts");
  const module = mock.module("./account.ts", { namedExports: { ...account } });
  const { startSignIn, NotSignedIn } = (await import(`./signin.ts${at}`)) as typeof import("./signin.ts");
  module.restore();
  const button = new Element();
  const signIn = startSignIn({ app: "app", name: "App", line: "", network, button: button as never });
  const keys = account.playerKeys("app-test-keys", () => fresh);
  return { signIn, button, NotSignedIn, keys };
}
/** Another tab wrote something. */
const look = async (event = "storage") => {
  tell(event);
  await turns();
};

beforeEach(() => {
  page.reloads = prompts = 0;
  behind = [];
  offers = undefined;
  asksMemo = false;
  makes = async () => PASSKEY;
  picks = async () => address;
});
afterEach(() => {
  leave();
  sessionStorage.removeItem("app-wanted");
});

test("a name is offered once they are signed in, and what they wanted goes on however that ends", async () => {
  let isDone = () => {};
  offers = (done) => {
    isDone = done;
    return Object.assign(new Element(), { tag: "div", className: "sign-view" });
  };
  for (const [account, ends] of [[address, () => isDone()], [another, () => dialog()!.close()]] as const) {
    makes = async () => wallet(account);
    const { signIn } = await open();
    let answer: unknown;
    void signIn.need().then((who) => { answer = who.address; });
    await press("Create New Passkey Wallet");
    assert.deepEqual([signIn.who!.address, answer], [account, undefined]);
    ends();
    await turns();
    assert.deepEqual([answer, dialog()], [account, undefined]);
    signIn.out();
    leave();
  }
});

test("closing the dialog rejects, and changes nothing, also if an answer comes later", async () => {
  const { signIn, button, NotSignedIn } = await open();
  const before = stored();
  let give = (_: Who) => {};
  let until: AbortSignal | undefined;
  makes = (signal) => new Promise((done) => ([give, until] = [done, signal]));
  const needs = [signIn.need(), signIn.need()];
  assert.equal(body.children.length, 1, "one dialog for all who ask");
  await press("Create New Passkey Wallet");
  assert.equal(until!.aborted, false);
  await press("Close");
  for (const one of needs) await assert.rejects(one, NotSignedIn);
  assert(until!.aborted);
  give(PASSKEY);
  await turns();
  assert.deepEqual(stored(), before);
  assert.equal(signIn.who, undefined);
  assert.equal(button.textContent, "Sign up / Log in");
  assert.equal(dialog(), undefined);
  assert.equal(page.reloads, 0);
});

test("while the session is slow a press asks the device once, and not at all if the dialog is closed by then", async () => {
  for (const isClosed of [true, false]) {
    prompts = 0;
    let answer = (_: typeof TESTNET) => {};
    const { signIn } = await open(() => new Promise((done) => (answer = done)));
    const need = signIn.need();
    need.catch(() => {});
    const create = buttonOf("Create New Passkey Wallet");
    create.press();
    create.press();
    await turns();
    assert(says(/^Waiting for the session/));
    assert.equal(prompts, 0);
    if (isClosed) await press("Close");
    answer(TESTNET);
    await turns();
    assert.equal(prompts, isClosed ? 0 : 1);
    assert.equal(signIn.who?.address, isClosed ? undefined : PASSKEY.address);
  }
});

test("a press while the device asks does not ask again", async () => {
  const { signIn } = await open();
  signIn.need().catch(() => {});
  makes = () => new Promise(() => {});
  await press("Create New Passkey Wallet");
  await press("Create New Passkey Wallet");
  assert.equal(prompts, 1);
  await press("Close");
});

test("no passkey is asked for on a network that turns out to have none", async () => {
  let answer = (_: typeof TESTNET) => {};
  const { signIn } = await open(() => new Promise((done) => (answer = done)));
  signIn.need().catch(() => {});
  await press("Create New Passkey Wallet");
  answer({ ...TESTNET, passphrase: "Standalone Network ; February 2017" });
  await turns();
  assert.equal(prompts, 0);
  assert(says(/test network only\.$/));
  assert(buttonOf("Create New Passkey Wallet").disabled);
  assert.equal(buttonOf("Use a Test Account").hidden, false);
  await press("Close");
});

test("a session that does not answer is said in the dialog", async () => {
  const { signIn } = await open(() => new Promise(() => {}));
  signIn.need().catch(() => {});
  mock.timers.enable({ apis: ["setTimeout"] });
  window.setTimeout = setTimeout as never;
  buttonOf("Create New Passkey Wallet").press();
  await turns();
  mock.timers.tick(10_000);
  await turns();
  mock.timers.reset();
  window.setTimeout = setTimeout as never;
  assert(says(/session does not answer/));
  assert.equal(buttonOf("Create New Passkey Wallet").disabled, false);
  await press("Close");
});

test("what went wrong is said in the dialog, and another try goes on from there", async () => {
  const { signIn, keys } = await open();
  const need = signIn.need();
  makes = async () => { throw new WalletError("no"); };
  await press("Create New Passkey Wallet");
  assert(says(/did not confirm/));
  makes = async () => { throw new NoAccount(); };
  await press("Log In With Existing Passkey Wallet");
  assert(says(/once more/));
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
  assert.equal(localStorage.getItem(`app-keys-${address}`), keys);
  assert.equal(page.reloads, 0);
  assert.equal(await signIn.need(), who, "without a dialog");
  assert.equal(dialog(), undefined);
});

test("an address that needs a memo cannot sign in, as nothing could be paid out to it", async () => {
  const { signIn } = await open();
  signIn.need().catch(() => {});
  asksMemo = true;
  await press("Connect Wallet");
  await press("xBull");
  assert.equal(signIn.who, undefined);
  assert(says(/need a memo/));
  assert.equal(localStorage.getItem("flyby-signed-in"), null);
  await press("Close");
});

test("a private network has a test account in place of passkeys, and is not called Stellar's test network", async () => {
  const { signIn } = await open();
  signIn.need().catch(() => {});
  await turns();
  assert(buttonOf("Use a Test Account").hidden);
  assert(says(/Stellar's test network\. /));
  await press("Close");
  const local = await open(async () => ({ ...TESTNET, passphrase: "Standalone Network ; February 2017" }));
  const need = local.signIn.need();
  await turns();
  assert(!says(/Stellar's test network\. /));
  assert(buttonOf("Create New Passkey Wallet").disabled);
  assert.equal(buttonOf("Use a Test Account").hidden, false);
  await press("Use a Test Account");
  assert.deepEqual(await (await need).signer(), { id: "test-account", address: another });
});

test("an account with keys of its own has the page start over, and what was wanted is there once", async () => {
  localStorage.setItem(`app-keys-${address}`, "theirs");
  const first = await open();
  let isAnswered = false;
  first.signIn.need("a chip on 17").then(() => (isAnswered = true), () => (isAnswered = true));
  await press("Connect Wallet");
  await press("xBull");
  assert.equal(page.reloads, 1);
  assert.equal(isAnswered, false, "the page is on its way out");
  leave();
  const { signIn, keys } = await open();
  assert.equal(signIn.who?.address, address);
  assert.equal(keys, "theirs");
  assert.equal(signIn.wanted(), "a chip on 17");
  assert.equal(signIn.wanted(), undefined);
  sessionStorage.setItem("app-wanted", JSON.stringify({ wanted: "long ago", at: Date.now() - 31_000 }));
  assert.equal(signIn.wanted(), undefined);
});

test("a browser that keeps nothing signs in for this page only, and never starts over in vain", async () => {
  const { signIn } = await open();
  const set = localStorage.setItem;
  localStorage.setItem = function (key, value) {
    if (key === "flyby-signed-in") throw new Error("QuotaExceededError");
    set.call(localStorage, key, value);
  };
  try {
    localStorage[`app-keys-${address}`] = "theirs";
    const need = signIn.need();
    await press("Connect Wallet");
    await press("xBull");
    assert.equal(page.reloads, 0);
    assert(says(/does not let the page remember you/));
    picks = async () => another;
    await press("xBull");
    assert.equal((await need).address, another);
    await look("focus");
    assert.equal(page.reloads, 0);
    assert.equal(signIn.who?.address, another);
  } finally {
    delete (localStorage as Partial<typeof localStorage>).setItem;
  }
});

test("signing in in another tab signs in here, but does not go on with what was pressed here", async () => {
  const { signIn, button, NotSignedIn, keys } = await open();
  const need = signIn.need("a chip on 17");
  const told: unknown[] = [];
  signIn.onChange((who) => told.push(who?.address));
  document.hidden = true;
  localStorage.setItem("flyby-signed-in", JSON.stringify(wallet(address)));
  await look();
  await assert.rejects(need, NotSignedIn);
  assert.equal(signIn.who?.address, address);
  assert.deepEqual(told, [address]);
  assert.equal(button.dataset.sign, "in");
  assert.equal(localStorage.getItem(`app-keys-${address}`), keys);
  assert.equal(dialog(), undefined);
  assert.equal(page.reloads, 0);
});

test("signing out, or in as someone else, in another tab starts this one over", async () => {
  localStorage.setItem("flyby-signed-in", JSON.stringify(wallet(address)));
  await open();
  await look();
  assert.equal(page.reloads, 0, "nothing has changed");
  localStorage.setItem("flyby-signed-in", JSON.stringify(wallet(another)));
  await look("focus");
  assert.equal(page.reloads, 1);
  localStorage.removeItem("flyby-signed-in");
  await look("pageshow");
  assert.equal(page.reloads, 2);
});

test("signing out leaves the keys with the account, and the next page has new ones", async () => {
  localStorage.setItem("flyby-signed-in", JSON.stringify(wallet(address)));
  const { signIn, keys } = await open();
  assert.equal(localStorage.getItem(`app-keys-${address}`), keys);
  signIn.out();
  assert.equal(page.reloads, 1);
  assert.equal(localStorage.getItem("flyby-signed-in"), null);
  const next = await open();
  assert.equal(next.signIn.who, undefined);
  assert.notEqual(next.keys, keys);
  assert.equal(localStorage.getItem(`app-keys-${address}`), keys);
});

test("each visit writes anew who is signed in, and has a passkey's account made behind", async () => {
  const shared = { ...globalThis.location, hostname: "app.flyby.network" };
  const own = globalThis.location;
  const written: string[] = [];
  const value = `flyby-signed-in=${encodeURIComponent(JSON.stringify(PASSKEY))}`;
  Object.defineProperty(document, "cookie", { configurable: true, get: () => value, set: (text: string) => void written.push(text) });
  Object.assign(globalThis, { location: shared });
  try {
    const { signIn, button } = await open();
    assert.equal(signIn.who?.address, PASSKEY.address);
    assert.equal(written.length, 1);
    assert(written[0]!.startsWith(`${value}; `) && written[0]!.includes("Max-Age=31536000"));
    assert.equal(button.popoverTargetElement, body.children.find(({ id }) => id === "sign-menu"));
    await new Promise((done) => setTimeout(done, 5));
    assert.deepEqual(behind, [PASSKEY.address]);
  } finally {
    Object.assign(globalThis, { location: own });
    delete (document as { cookie?: string }).cookie;
  }
});
