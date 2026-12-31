import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test, type TestContext } from "node:test";
import * as sdk from "@flyby/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { localStorage } from "./pretend.ts";
import { body, buttonOf, dialog, document, Element, leave, page, press, says, tell, turns } from "./pretend.page.ts";
import type { SignInOptions } from "./signin.ts";
import { Told } from "./money.ts";
import { isKnown, isRefused, refuse, signedIn, type Who } from "./who.ts";

const [address, another] = [Keypair.random().publicKey(), Keypair.random().publicKey()];
const PASSKEY = { address: "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F", how: "passkey", id: "abcd", key: `B${"A".repeat(86)}` } as const;
const wallet = (of: string): Who => ({ address: of, how: "wallet", id: "xbull" });
let makes: (until?: AbortSignal) => Promise<Who>;
let picks: () => Promise<string>;
/** Without it Stellar doesn't say. */
let asksMemo: boolean | undefined;
let prompts: number;
/** What the look at a passkey's account behind the page finds. */
let readies = async () => {};
let behind: string[];
const paid: string[] = [];
class WalletError extends Error {}
class NoAccount extends Error {}
const notRefused = (address: string) => { if (isRefused(address)) throw new Told("Somebody else may be able to spend from it."); };
/** Apart from the others, which end with each test. */
const modules = new (mock.constructor as new () => typeof mock)();
const pressBeside = mock.fn();
modules.module("./beside.ts", { namedExports: { pressBeside } });
const prompt = (_net: unknown, _name: unknown, until?: AbortSignal) => (prompts++, makes(until));
modules.module("@flyby/sdk", { namedExports: { ...sdk, needsMemo: async () => asksMemo ?? new Promise(() => {}) } });
modules.module("./passkey.ts", { namedExports: {
  createPasskey: prompt, findPasskey: prompt, loadPasskeys: async () => {}, ready: async () => {}, takesPayment: async (_: unknown, _name: string, { address }: Who) => void paid.push(address), notRefused, onlyTheirs: () => {}, seenLately: async () => {}, readyBehind: async (_: unknown, name: string, who: Who) => { behind.push(`${name}: ${who.address}`); await readies(); }, NoAccount,
} });
modules.module("./wallet.ts", { namedExports: {
  loadWallets: async () => {}, listWallets: async () => [{ id: "xbull", name: "xBull", isHere: true }], pickWallet: () => picks(),
  reopen: (id: string, address: string) => ({ id, address }), WalletError, TEST: "test-account", testAccount: () => ({ publicKey: () => another }),
} });

const stored = () => Object.fromEntries(Object.entries(localStorage));
const TESTNET = { rpcUrl: "", passphrase: "Test", friendbot: "" };

let pages = 0;
/** The parts of a page of its own. */
async function parts() {
  const at = `?page=${++pages}`;
  // Its own copy, as the keys in use are the page's.
  const account = (await import(`./account.ts${at}`)) as typeof import("./account.ts");
  const module = mock.module("./account.ts", { namedExports: { ...account } });
  const { startSignIn, NotSignedIn } = (await import(`./signin.ts${at}`)) as typeof import("./signin.ts");
  module.restore();
  return { account, startSignIn, NotSignedIn };
}
/** A page that was just opened, and plays with the keys it finds. */
async function open(network: () => Promise<typeof TESTNET> = async () => TESTNET, fresh = `keys of page ${pages + 1}`, more: Partial<SignInOptions> = {}) {
  const { account, startSignIn, NotSignedIn } = await parts();
  const button = new Element();
  const signIn = startSignIn(Object.defineProperties({ app: "app", name: "App", line: "", network, button: button as never }, Object.getOwnPropertyDescriptors(more)));
  const keys = account.playerKeys("app-test-keys", () => fresh);
  return { signIn, button, NotSignedIn, keys, again: () => account.playerKeys("app-test-keys", () => "keys of nobody") };
}
/** Another tab wrote something. */
const look = async (event = "storage") => {
  tell(event);
  await turns();
};

beforeEach(() => {
  page.reloads = prompts = 0;
  behind = [];
  asksMemo = false;
  makes = async () => PASSKEY;
  picks = async () => address;
});
afterEach(() => {
  mock.timers.reset();
  leave();
  sessionStorage.removeItem("app-wanted");
  sessionStorage.removeItem("app-arriving");
});

test("the menu stays open when a keyboard takes some of the height, and closes with another width", async () => {
  signedIn(PASSKEY);
  pressBeside.mock.resetCalls();
  await open();
  assert.equal(pressBeside.mock.callCount(), 1, "a press beside it does nothing else");
  let closed = 0;
  Object.assign(body.all.findLast(({ id }) => id === "sign-menu")!, { hidePopover: () => closed++ });
  tell("resize");
  assert.equal(closed, 0);
  Object.assign(globalThis, { innerWidth: 390 });
  tell("resize");
  Object.assign(globalThis, { innerWidth: 0 });
  assert.equal(closed, 1);
});

test("once somebody is in, the dialog does not go back to the ways to sign in, and nobody signs in twice", async () => {
  let isKnown = (_: boolean) => {};
  const arrival = { amount: 100, text: String, beside: new Element() as never, bring: async () => {}, isHere: () => new Promise<boolean>((done) => { isKnown = done; }) };
  const { signIn } = await open(undefined, undefined, { arrival: async () => arrival });
  const told: string[] = [];
  signIn.onChange((who) => told.push(who!.address));
  const need = signIn.need();
  await press("Connect Wallet");
  assert.equal(dialog()!.ariaLabel, "Connect Wallet");
  await press("xBull");
  await press("Back");
  await press("Create New Passkey Wallet");
  assert.deepEqual([prompts, told, signIn.who!.address], [0, [address], address]);
  isKnown(true);
  assert.equal((await need).address, address);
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

test("a passkey whose account is refused gets in only where this browser has what they played with, to take that out", async () => {
  refuse(PASSKEY.address);
  const { signIn } = await open();
  signIn.need().catch(() => {});
  await press("Log In With Existing Passkey Wallet");
  assert(says(/Somebody else may be able to spend/));
  assert.equal(signIn.who, undefined);
  localStorage.setItem(`app-keys-${PASSKEY.address}`, "theirs");
  await press("Log In With Existing Passkey Wallet");
  assert.equal(page.reloads, 1, "it goes on with those keys");
  leave();
  const next = await open();
  assert.equal(next.signIn.who?.address, PASSKEY.address);
  assert.equal(stored()[`app-keys-${PASSKEY.address}`], "theirs");
  localStorage.removeItem("flyby-refused");
});

test("a player whose account is refused behind the page is told in its head, and why in the menu", async () => {
  localStorage.setItem("flyby-signed-in", JSON.stringify(PASSKEY));
  readies = async () => refuse(PASSKEY.address);
  const { button } = await open(undefined, undefined, { keeps: "Your XLM is kept by this browser.", stays: () => undefined });
  await new Promise((done) => setTimeout(done, 5));
  readies = async () => {};
  assert.equal(button.textContent, "Account not safe");
  const menu = body.children.findLast(({ id }) => id === "sign-menu")! as unknown as HTMLElement;
  menu.onbeforetoggle!({ newState: "open" } as never);
  const keep = (menu as unknown as Element).all.find(({ className }) => className === "sign-keep")!;
  assert.deepEqual([keep.hidden, keep.textContent], [false, "Somebody else may be able to spend from it."]);
  localStorage.removeItem("flyby-refused");
  localStorage.removeItem("flyby-signed-in");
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
  assert(says(/session isn't answering/));
  assert.equal(buttonOf("Create New Passkey Wallet").disabled, false);
  await press("Close");
});

test("what went wrong is said in the dialog, and another try goes on from there", async () => {
  const { signIn, keys } = await open();
  const need = signIn.need();
  makes = async () => { throw new WalletError("no"); };
  await press("Create New Passkey Wallet");
  assert(says(/didn't confirm/));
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

test("a wallet that was here before gets in while Stellar says nothing, and another one hears why not", async () => {
  const { signIn } = await open();
  signIn.need().catch(() => {});
  asksMemo = undefined;
  localStorage.setItem(`app-keys-${address}`, "theirs");
  await press("Connect Wallet");
  mock.timers.enable({ apis: ["setTimeout"] });
  await press("xBull");
  mock.timers.tick(5000);
  await turns();
  mock.timers.reset();
  assert.equal(page.reloads, 1, "it goes on with those keys");
  assert(localStorage.getItem("flyby-signed-in")?.includes(address));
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

test("a player goes along with whoever signs in with the dialog, if the app wants that, and the page goes on", async () => {
  localStorage.setItem(`app-keys-${address}`, "older");
  makes = async () => wallet(address);
  const { signIn, keys } = await open(undefined, undefined, { goesAlong: () => true });
  const need = signIn.need();
  await press("Create New Passkey Wallet");
  assert.equal((await need).address, address);
  assert.deepEqual([page.reloads, stored()[`app-keys-${address}`], stored()["app-test-keys"]], [0, keys, undefined]);
});

test("the keys of a player who went along are off to nobody else before the app can sign with them, however that ends", async () => {
  localStorage.setItem(`app-keys-${address}`, "older");
  makes = async () => wallet(address);
  const goesAlong = () => true;
  const first = await open(undefined, undefined, { goesAlong });
  const need = first.signIn.need();
  await press("Create New Passkey Wallet");
  await need;
  // The app signs with them from here on, and may never hear that it worked.
  assert(!Object.entries(stored()).some(([place, text]) => text === first.keys && place !== `app-keys-${address}`));
  first.signIn.out();
  leave();
  makes = async () => wallet(another);
  const second = await open(undefined, undefined, { goesAlong });
  const wants = second.signIn.need();
  await press("Create New Passkey Wallet");
  await wants;
  second.signIn.out();
  leave();
  const guest = await open();
  assert.equal(new Set([first.keys, second.keys, guest.keys]).size, 3);
  assert.deepEqual([stored()[`app-keys-${address}`], stored()[`app-keys-${another}`], stored()["app-test-keys"]], [first.keys, second.keys, guest.keys]);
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
    assert(says(/doesn't let the page remember you/));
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

test("an app knows an account that logged in with its own dialog, and none that only the shared sign-in names", async () => {
  signedIn(wallet(another));
  await open();
  assert.equal(isKnown("app", another), false);
  signedIn();
  const { signIn } = await open();
  void signIn.need();
  await press("Connect Wallet");
  await press("xBull");
  assert.deepEqual([signIn.who!.address, isKnown("app", address), isKnown("other", address)], [address, true, false]);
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

test("nothing that another tab does changes a page that is busy, until it loads again", async () => {
  localStorage.setItem(`app-keys-${address}`, "theirs");
  const { signIn, keys, again } = await open(undefined, undefined, { isBusy: () => true });
  localStorage.setItem("flyby-signed-in", JSON.stringify(wallet(address)));
  for (const event of ["storage", "focus", "pageshow"]) await look(event);
  assert.deepEqual([page.reloads, signIn.who, localStorage.getItem("app-test-keys")], [0, undefined, keys]);
  localStorage.setItem(`app-keys-${another}`, keys);
  localStorage.removeItem("app-test-keys");
  assert.deepEqual([again(), localStorage.getItem("app-test-keys")], [keys, null]);
  const next = await open();
  assert.deepEqual([next.signIn.who?.address, next.keys], [address, "theirs"]);
});

test("a busy page has its keys outlast it, where all was cleared and another tab has made others since", async () => {
  const { keys } = await open(undefined, undefined, { isBusy: () => true });
  for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
  await look("focus");
  assert.deepEqual(stored(), {}, "none are put aside while nobody has others");
  localStorage.setItem("app-test-keys", "of another tab");
  for (let i = 0; i < 2; i++) await look();
  assert.deepEqual([page.reloads, stored()], [0, { "app-test-keys": "of another tab", "app-older-guest-0": keys }]);
});

test("a guest whose account is another's game here hears after the page started over what waits for them, and once", async () => {
  localStorage.setItem(`app-keys-${address}`, "theirs");
  const stays = () => "A pot of 30";
  const guest = await open(undefined, undefined, { stays });
  assert.equal(guest.signIn.left, undefined);
  guest.signIn.alsoStays(() => "50 XLM on its way");
  localStorage.setItem("flyby-signed-in", JSON.stringify(wallet(address)));
  await look();
  assert.equal(page.reloads, 1);
  leave();
  const [first, second] = [await open(undefined, undefined, { stays }), await open(undefined, undefined, { stays })];
  assert.deepEqual([first.keys, first.signIn.left, second.signIn.left], ["theirs", "A pot of 30, and 50 XLM on its way", undefined]);
  assert.equal(stored()["app-test-keys"], guest.keys, "and is there for whoever signs in next");
});

test("the menu says how to have the money back while there is some, and nothing in an app without money", async () => {
  localStorage.setItem("flyby-signed-in", JSON.stringify(wallet(address)));
  let left: string | undefined = "$12.00", isThere = true;
  const line = async (more: Partial<SignInOptions>) => {
    const { signIn } = await open(undefined, undefined, { stays: () => left, ...more });
    if (isThere) signIn.alsoStays(() => undefined);
    const menu = body.all.findLast(({ id }) => id === "sign-menu")!;
    (menu.onbeforetoggle as (e: object) => void)({ newState: "open" });
    const { hidden, textContent } = menu.all.find(({ className }) => className === "sign-keep")!;
    return hidden ? undefined : textContent;
  };
  const keeps = "Your dollars are kept by this browser.";
  assert.equal(await line({ keeps }), `${keeps} Safari may clear it by itself if you don't come back for a week.`);
  assert.equal(await line({}), undefined);
  left = undefined;
  assert.equal(await line({ keeps }), undefined);
  // Before the app's session has answered nobody knows, and the log-out says so.
  isThere = false;
  assert.ok(await line({ keeps }));
  const menu = body.all.findLast(({ id }) => id === "sign-menu")!;
  menu.all.find(({ textContent, tag }) => tag === "button" && textContent === "Log out")!.press();
  await turns();
  assert.ok(menu.all.some(({ tag, textContent }) => tag === "p" && textContent.startsWith("whatever you have here, which the session hasn't told us yet, will stay with this account")));
  assert.equal(await line({}), undefined);
});

test("a log-out asks anew what would stay behind, waits three seconds for it, and is off once the menu closes", async (t) => {
  t.mock.method(console, "warn", () => {});
  localStorage.setItem("flyby-signed-in", JSON.stringify(wallet(address)));
  const { signIn } = await open(undefined, undefined, { keeps: "Your XLM is kept by this browser." });
  mock.timers.enable({ apis: ["setTimeout"] });
  let known: string | undefined, answer = () => {};
  signIn.alsoStays(() => known, () => new Promise<void>((done) => (answer = done)));
  const menu = body.all.findLast(({ id }) => id === "sign-menu")!, to = (newState: string) => {
    (menu.onbeforetoggle as (e: object) => void)({ newState });
    if (newState === "closed") (menu.ontoggle as (e: object) => void)({ newState });
  };
  const leaves = () => menu.all.find(({ textContent, tag }) => tag === "button" && textContent === "Log out")!;
  const keep = menu.all.find(({ className }) => className === "sign-keep")!, sure = () => menu.all.find(({ tag, textContent }) => tag === "p" && textContent.includes("will stay with this account"))?.textContent;
  to("open");
  assert.equal(keep.hidden, true);
  known = "36 XLM";
  answer();
  await turns();
  assert.equal(keep.hidden, false, "it goes by the new answer");
  // What is won since the menu opened counts too.
  known = undefined;
  leaves().press();
  await turns();
  assert.deepEqual([page.reloads, leaves().ariaDisabled], [0, "true"]);
  known = "72 XLM";
  answer();
  await turns();
  assert.match(sure()!, /^72 XLM will stay/);
  // Without an answer it says what it has after three seconds.
  to("closed");
  to("open");
  assert.equal(leaves().ariaDisabled, "false");
  leaves().press();
  known = "whatever you have here";
  mock.timers.tick(2999);
  await turns();
  assert.match(sure()!, /^72 XLM/);
  mock.timers.tick(1);
  await turns();
  assert.match(sure()!, /^whatever you have here will stay/);
  // One that was closed meanwhile logs nobody out.
  known = undefined;
  to("closed");
  to("open");
  leaves().press();
  to("closed");
  answer();
  await turns();
  assert.equal(page.reloads, 0);
  to("open");
  leaves().press();
  answer();
  await turns();
  assert.equal(page.reloads, 1);
});

test("a guest whose keys went to another account while the tab slept is not told that they wait here", async () => {
  await open(undefined, undefined, { stays: () => "A pot of 30" });
  const keys = stored()["app-test-keys"]!;
  localStorage.removeItem("app-test-keys");
  Object.assign(localStorage, { [`app-keys-${another}`]: keys, "app-claims": "9", [`app-keys-${address}`]: "theirs" });
  localStorage.setItem("flyby-signed-in", JSON.stringify(wallet(address)));
  await look();
  assert.equal(page.reloads, 1);
  leave();
  assert.equal((await open()).signIn.left, undefined);
});

test("an app that cannot answer yet keeps nobody from signing in or out", async () => {
  const no = () => { throw new ReferenceError("Cannot access 'balance' before initialization"); };
  makes = async () => wallet(address);
  const { signIn } = await open(undefined, undefined, { get line() { return no(); }, arrival: no, stays: no, goesAlong: no });
  const need = signIn.need();
  await press("Create New Passkey Wallet");
  assert.equal((await need).address, address);
  assert.equal(dialog(), undefined);
  body.all.find(({ tag, textContent }) => tag === "button" && textContent === "Log out")!.press();
  await turns();
  assert.deepEqual([page.reloads, stored()["flyby-signed-in"]], [1, undefined]);
  leave();
  // Nor does a session that is not there keep the dialog from opening, also a second time.
  const { signIn: other, NotSignedIn } = await open(no);
  for (let i = 0; i < 2; i++) {
    const asks = other.need();
    await turns();
    await press("Close");
    await assert.rejects(asks, NotSignedIn);
  }
});

test("a tab that slept while somebody came and went does not go on with keys that are an account's now", async () => {
  const asleep = await open();
  assert.notEqual(asleep.keys, null);
  // Another tab's page, apart from what this one hears.
  const other = "./account.ts?another";
  ((await import(other)) as typeof import("./account.ts")).claim("app", address);
  await look("focus");
  assert.equal(page.reloads, 1);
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

test("a page opened by its number names the address at which passkeys work, with the port it is at", async (t) => {
  const own = globalThis.location;
  t.after(() => Object.assign(globalThis, { location: own }));
  for (const [hostname, port, says] of [
    ["127.0.0.1", "5180", "Open http://localhost:5180 instead: a passkey belongs to a name"],
    ["127.0.0.1", "5183", "Open http://localhost:5183 instead: a passkey belongs to a name"],
    ["[::1]", "", "Open http://localhost instead: a passkey belongs to a name"],
    // Another machine's, which localhost isn't.
    ["192.0.2.20", "5180", "Open this page by its name instead of its number: a passkey belongs to a name"],
  ] as const) {
    Object.assign(globalThis, { location: { ...own, protocol: "http:", hostname, port } });
    const { button } = await open();
    button.press();
    await turns();
    assert.equal(dialog()!.all.filter(({ textContent }) => textContent === says).length, 2, `${hostname} ${port}`);
    leave();
  }
});

test("each visit writes anew who is signed in, and has a passkey's account made behind", async () => {
  const shared = { ...globalThis.location, hostname: "app.flyby.network" };
  const own = globalThis.location;
  const written: string[] = [];
  const value = `flyby-signed-in=${encodeURIComponent(JSON.stringify(PASSKEY))}`;
  Object.defineProperty(document, "cookie", { configurable: true, get: () => value, set: (text: string) => void written.push(text) });
  Object.assign(globalThis, { location: shared });
  try {
    const { signIn, button } = await open(undefined, undefined, { name: "This page" });
    assert.equal(signIn.who?.address, PASSKEY.address);
    await signIn.who!.takesPayment!();
    assert.deepEqual(paid, [PASSKEY.address]);
    assert.equal(written.length, 1);
    assert(written[0]!.startsWith(`${value}; `) && written[0]!.includes("Max-Age=31536000"));
    assert.equal(button.popoverTargetElement, body.children.find(({ id }) => id === "sign-menu"));
    await new Promise((done) => setTimeout(done, 5));
    // A page of a test before may still call.
    assert.deepEqual(behind.filter((one) => one.startsWith("This page")), [`This page: ${PASSKEY.address}`]);
  } finally {
    Object.assign(globalThis, { location: own });
    delete (document as { cookie?: string }).cookie;
  }
});

const WAY = [["Faucet", ""], ["Balance", ""]] as const;
/** The starting money of an app, which comes when a test says so. */
function money(isAside = false) {
  const beside = new Element();
  const it = { isHere: false, asked: 0, beside, come: () => {}, fail: (_: Error) => {} };
  const arrival = async () => ({
    amount: 100, text: (amount: number) => `${amount} XLM`, beside: beside as never, isAside,
    isHere: async () => it.isHere,
    bring: async (at: (place: number, places: typeof WAY) => void) => {
      it.asked++;
      at(0, WAY);
      await new Promise<void>((done, fail) => Object.assign(it, { come: done, fail }));
      it.isHere = true;
      at(1, WAY);
    },
  });
  return { it: Object.assign(it, { arrival }), open: (more: Partial<SignInOptions> = {}) => open(undefined, undefined, { arrival, ...more }) };
}
/** Time goes on, a second at a time as whoever counts it down. */
async function pass(seconds: number) {
  for (let i = 0; i < seconds; i++) {
    await turns();
    mock.timers.tick(1000);
  }
  await turns();
}
const slowly = () => mock.timers.enable({ apis: ["setTimeout"] });

test("the dialog shows the money come, and closes and goes on only once it is there", async () => {
  slowly();
  const { it, open } = money();
  const { signIn } = await open();
  let isIn = false;
  void signIn.need().then(() => (isIn = true));
  await press("Create New Passkey Wallet");
  assert.ok(says(/Your test money/));
  // Whoever presses meanwhile waits for the same money.
  void signIn.money();
  void signIn.need();
  await pass(30);
  assert.deepEqual([isIn, it.asked, body.querySelectorAll("dialog").length], [false, 1, 1], "no timer ends it");
  it.come();
  await pass(3);
  assert.deepEqual([isIn, it.asked, dialog()], [true, 1, undefined]);
});

test("who got in while the session missed an answer gets the money on that page once it is back", async () => {
  slowly();
  const { it, open } = money(), { arrival } = it;
  let isBack = false;
  const { signIn } = await open({ arrival: async () => {
    if (!isBack) throw new Error("The session doesn't answer, so no money can come");
    return arrival();
  } });
  const need = signIn.need();
  await press("Create New Passkey Wallet");
  await pass(1);
  await need;
  assert.deepEqual([it.asked, dialog()], [0, undefined], "nobody waits for it");
  tell("pointermove");
  await pass(1);
  isBack = true;
  await pass(6);
  tell("pointermove");
  await pass(1);
  assert.deepEqual([it.asked, it.beside.children.length, dialog()], [1, 1, undefined]);
  it.come();
  await pass(1);
  assert.equal(it.beside.children.length, 0);
});

test("what they wanted goes on once the money is there", async () => {
  slowly();
  const { it, open } = money();
  const { signIn } = await open({ names: false });
  let isIn = false;
  void signIn.need().then(() => (isIn = true));
  await press("Create New Passkey Wallet");
  await pass(5);
  assert.equal(isIn, false);
  it.come();
  await pass(3);
  assert.deepEqual([isIn, dialog()], [true, undefined]);
});

test("where the dialog would lie over what they press, it closes at once and the money comes beside the balance", async () => {
  slowly();
  const { it, open } = money(true);
  const { signIn } = await open();
  let isIn = false;
  void signIn.need().then(() => (isIn = true));
  await press("Create New Passkey Wallet");
  assert.deepEqual([isIn, dialog(), it.asked, it.beside.children.length], [true, undefined, 1, 1], "nobody has to touch anything first");
  it.fail(new Error("No answer"));
  await pass(1);
  tell("pointerdown");
  await pass(6);
  tell("pointerdown");
  await pass(1);
  assert.deepEqual([dialog(), it.asked], [undefined, 2], "it is asked for again");
  it.come();
  await pass(1);
  assert.deepEqual([it.isHere, it.beside.children.length], [true, 0]);
});

test("an account that has money already sees the dialog close", async () => {
  const { it, open } = money();
  it.isHere = true;
  const { signIn } = await open();
  const need = signIn.need();
  await press("Create New Passkey Wallet");
  await need;
  assert.deepEqual([it.asked, dialog()], [0, undefined]);
});

test("one who had the money gets more by a press only, also while the page asks for them", async () => {
  slowly();
  const { it, open } = money();
  it.isHere = true;
  const { signIn } = await open();
  const need = signIn.need();
  await press("Create New Passkey Wallet");
  await need;
  const own = signIn.money();
  await turns();
  assert.equal(it.asked, 0);
  const pressed = signIn.moneyAgain();
  await turns();
  assert.equal(it.asked, 1);
  it.come();
  await Promise.all([own, pressed]);
  assert.equal(it.asked, 1);
});

test("closing the dialog while the money comes ends what was wanted, and not the money", async () => {
  slowly();
  const { it, open } = money();
  const { signIn, NotSignedIn } = await open();
  let told = 0;
  signIn.onChange(() => told++);
  const need = signIn.need("a bet");
  await press("Create New Passkey Wallet");
  const before = told;
  assert.equal(it.beside.children.length, 1, "small beside the balance");
  buttonOf("Close").press();
  await assert.rejects(need, NotSignedIn);
  assert.equal(dialog(), undefined);
  it.come();
  await pass(3);
  assert.deepEqual([it.asked, told, it.beside.children.length], [1, before + 1, 0]);
  assert.equal((await signIn.need()).address, PASSKEY.address);
});

test("an empty faucet is waited for in the dialog, second by second", async () => {
  slowly();
  const { it, open } = money();
  const { signIn } = await open();
  const need = signIn.need();
  await press("Create New Passkey Wallet");
  it.fail(new sdk.FaucetEmpty("Too many faucet requests; try again later"));
  await pass(5);
  assert.ok(says(/faucet is empty right now. Trying again in 1\d s/));
  await pass(16);
  assert.equal(it.asked, 2);
  it.come();
  await pass(3);
  await need;
});

test("a gift that was refused isn't told as one on its way", async () => {
  slowly();
  const { it, open } = money();
  const { signIn } = await open();
  void signIn.need().catch(() => {});
  await press("Create New Passkey Wallet");
  it.fail(new sdk.NotTaken("This session has nearly run out of room, so it gives nothing away for now"));
  await turns();
  assert.ok(says(/nearly full and gives nothing away for now\. Try again later\./));
  await press("Try again");
  it.fail(new sdk.NotTaken("The session gave nothing. Ask again"));
  await turns();
  assert.ok(says(/The test faucet gave nothing\. Try again in a minute\./));
});

test("a deposit that a closing session refuses isn't told as one to try again", async () => {
  slowly();
  const { it, open } = money();
  const { signIn } = await open();
  void signIn.need().catch(() => {});
  await press("Create New Passkey Wallet");
  it.fail(new sdk.NotTaken("This session is closing and takes no more deposits"));
  await turns();
  assert.ok(says(/about to end and takes no more deposits/));
});

test("who is offline is told, and a press goes on from there", async () => {
  slowly();
  const { it, open } = money();
  const { signIn } = await open();
  const need = signIn.need();
  await press("Create New Passkey Wallet");
  Object.assign(navigator, { onLine: false });
  it.fail(new TypeError("Failed to fetch"));
  await turns();
  assert.ok(says(/You're offline/));
  Object.assign(navigator, { onLine: true });
  await press("Try again");
  assert.deepEqual([it.asked, says(/You're offline/)], [2, false]);
  it.come();
  await pass(3);
  await need;
});

test("closing it at Try again ends the scene too, and asks no more", async (t) => {
  slowly();
  let drawn = 1;
  t.mock.method(globalThis, "requestAnimationFrame", () => drawn);
  t.mock.method(globalThis, "cancelAnimationFrame", () => { drawn = 0; });
  const { it, open } = money();
  const { signIn } = await open();
  const need = assert.rejects(signIn.need(), /The dialog was closed/);
  await press("Create New Passkey Wallet");
  it.fail(new Error("The deposit has not arrived"));
  await turns();
  assert.deepEqual([drawn, says(/hasn't arrived yet/)], [1, true]);
  await press("Close");
  await need;
  await turns();
  assert.deepEqual([drawn, it.asked], [0, 1]);
  leave();
});

test("a page that starts over meanwhile shows the money once more, and once", async () => {
  slowly();
  const { it, open } = money();
  const first = await open();
  void first.signIn.need("a bet").catch(() => {});
  await press("Create New Passkey Wallet");
  assert.ok(says(/Your test money/));
  leave();
  const second = await open();
  await pass(1);
  assert.ok(says(/Your test money/), "it is there again");
  let isIn = false;
  void second.signIn.need().then(() => (isIn = true));
  it.come();
  await pass(3);
  assert.deepEqual([isIn, dialog()], [true, undefined]);
  leave();
  await open();
  await pass(1);
  assert.equal(dialog(), undefined, "and not on the page after that");
});

test("who comes signed in gets it with their first sign of being there, without a dialog", async () => {
  slowly();
  localStorage.setItem("flyby-signed-in", JSON.stringify(PASSKEY));
  const { it, open } = money();
  await open();
  await pass(60);
  document.hidden = true;
  tell("pointermove");
  await pass(1);
  assert.equal(it.asked, 0, "nobody is at the page");
  document.hidden = false;
  tell("pointermove");
  tell("keydown");
  tell("pointerdown");
  await pass(1);
  assert.deepEqual([it.asked, it.beside.children.length, dialog()], [1, 1, undefined]);
  it.come();
  await pass(1);
  tell("keydown");
  await pass(1);
  assert.deepEqual([it.asked, it.beside.children.length], [1, 0]);
});

test("a guest who signed in elsewhere since gets the account's keys only once the browser has room for them, and none before", async (t) => {
  const guest = "keys of the guest";
  localStorage.setItem("app-test-keys", guest);
  signedIn(PASSKEY);
  let isFull = true;
  const { setItem } = localStorage;
  t.mock.method(localStorage as Pick<typeof localStorage, "setItem">, "setItem", (key: string, value: string) => {
    if (isFull) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    setItem.call(localStorage, key, value);
  });
  const { account, startSignIn } = await parts();
  const signIn = startSignIn({ app: "app", name: "App", line: "", network: async () => TESTNET, button: new Element() as never });
  const told: (string | undefined)[] = [];
  signIn.onChange((who) => told.push(who?.address));
  const keys = () => account.playerKeys("app-test-keys", () => "keys of nobody");
  for (let i = 0; i < 2; i++) assert.throws(keys, { name: "QuotaExceededError" });
  assert.throws(account.roomForKeys, { name: "QuotaExceededError" });
  // A look at the page changes nothing, and breaks nothing.
  await look();
  assert.deepEqual([signIn.who, localStorage.getItem("app-test-keys"), localStorage.getItem(`app-keys-${PASSKEY.address}`)], [undefined, guest, null]);
  isFull = false;
  account.roomForKeys();
  assert.equal(keys(), guest);
  assert.deepEqual([signIn.who!.address, localStorage.getItem("app-test-keys"), localStorage.getItem(`app-keys-${PASSKEY.address}`)], [PASSKEY.address, null, guest]);
  await new Promise((done) => setTimeout(done));
  assert.deepEqual([told, page.reloads], [[PASSKEY.address], 0]);
});

/** As a browser does: what is there may be written again, or shorter, and nothing may grow. */
const grown = (t: TestContext) => {
  const { setItem } = localStorage;
  return t.mock.method(localStorage as Pick<typeof localStorage, "setItem">, "setItem", (key: string, value: string) => {
    if (value.length > (localStorage.getItem(key)?.length ?? -1)) throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    setItem.call(localStorage, key, value);
  });
};
const FULL = /^This browser's storage is full, so the site can't keep your key and you can't log in\. Free some space on this device, then try again\.$/;

for (const has of ["nothing", "keys of a guest", "their keys", "their keys and those of a guest"]) test(`without room for more, a page that knows its network lets in whoever has keys there and nobody else, with ${has} in the browser, and no device makes a passkey`, async (t) => {
  const cookies = atOurs(t), isIn = has.startsWith("their");
  makes = async () => PASSKEY;
  for (const [way, wallet] of [["Create New Passkey Wallet"], ["Log In With Existing Passkey Wallet"], ["Connect Wallet", "xBull"]] as const) {
    for (const key of Object.keys(localStorage)) localStorage.removeItem(key);
    cookies.clear();
    [page.reloads, prompts] = [0, 0];
    const who = wallet ? address : PASSKEY.address;
    if (isIn) localStorage.setItem(`app-keys-${who}`, "theirs");
    if (has.includes("guest")) localStorage.setItem("app-test-keys", "keys of the guest");
    const { account, startSignIn } = await parts();
    const signIn = startSignIn({ app: "app", name: "App", line: "", network: async () => TESTNET, button: new Element() as never });
    if (has.includes("guest")) account.playerKeys("app-test-keys", () => "keys of nobody");
    const full = grown(t), before = stored();
    signIn.need().catch(() => {});
    await press(way);
    if (wallet) await press(wallet);
    const isNew = way.startsWith("Create");
    assert.equal(prompts, isNew || wallet ? 0 : 1);
    if (isIn && !isNew) {
      assert.ok(cookies.has("flyby-signed-in"), way);
      // Its own keys take the place of the guest's with a new start.
      if (has.includes("guest")) assert.equal(page.reloads, 1);
      else assert.deepEqual([signIn.who?.address, account.playerKeys("app-test-keys", () => "keys of nobody")], [who, "theirs"]);
    } else {
      assert.ok(says(FULL), way);
      assert.deepEqual([signIn.who, cookies.size, page.reloads], [undefined, 0, 0]);
    }
    assert.deepEqual(stored(), before);
    full.mock.restore();
    leave();
  }
});

/** On a site of ours, where who is signed in is in a cookie: that has room when the storage has none. */
function atOurs(t: TestContext) {
  const cookies = new Map<string, string>(), own = globalThis.location;
  Object.assign(globalThis, { location: { ...own, hostname: "app.flyby.network" } });
  Object.defineProperty(document, "cookie", { configurable: true, get: () => [...cookies].map((one) => one.join("=")).join("; "), set: (text: string) => {
    const [, name, value] = /^([^=]+)=([^;]*)/.exec(text)!;
    if (text.includes("Max-Age=0;")) cookies.delete(name!);
    else cookies.set(name!, value!);
  } });
  t.after(() => {
    Object.assign(globalThis, { location: own });
    delete (document as { cookie?: string }).cookie;
  });
  return cookies;
}

test("a guest whose login the storage had no room for still has their own keys after a reload, and is nobody else", async (t) => {
  const cookies = atOurs(t);
  const first = await open();
  // It fills up while they are asked.
  const full = t.mock.method(localStorage as Pick<typeof localStorage, "setItem">, "setItem", (key: string) => { if (key !== "room") throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); });
  const before = stored();
  first.signIn.need().catch(() => {});
  await press("Create New Passkey Wallet");
  assert.ok(says(/storage is full.* you can't log in\./));
  assert.deepEqual([cookies.has("flyby-signed-in"), stored(), isKnown("app", PASSKEY.address)], [false, before, false]);
  leave();
  const next = await open();
  assert.deepEqual([next.keys, next.signIn.who, next.button.textContent], [first.keys, undefined, "Sign up / Log in"]);
  // Once there is room, they can.
  full.mock.restore();
  next.signIn.need().catch(() => {});
  await press("Create New Passkey Wallet");
  assert.deepEqual([next.signIn.who!.address, next.again(), cookies.has("flyby-signed-in")], [PASSKEY.address, first.keys, true]);
});

test("a tab that refused a login for want of room still hears of a log-out in another tab later", async (t) => {
  localStorage.setItem(`app-keys-${PASSKEY.address}`, "theirs");
  const { signIn } = await open();
  const full = grown(t);
  signIn.need().catch(() => {});
  await press("Log In With Existing Passkey Wallet");
  assert.ok(says(FULL));
  full.mock.restore();
  signedIn(wallet(another));
  await look();
  assert.deepEqual([signIn.who?.address, page.reloads], [another, 0]);
  signedIn();
  await look();
  assert.equal(page.reloads, 1);
});

test("a dialog that is open when a sign-in that waited for room gets it closes", async (t) => {
  localStorage.setItem("app-test-keys", "keys of the guest");
  signedIn(PASSKEY);
  const full = t.mock.method(localStorage as Pick<typeof localStorage, "setItem">, "setItem", () => { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); });
  const { account, startSignIn, NotSignedIn } = await parts();
  const signIn = startSignIn({ app: "app", name: "App", line: "", network: async () => TESTNET, button: new Element() as never });
  const need = signIn.need();
  const ends = assert.rejects(need, NotSignedIn);
  assert.throws(account.roomForKeys, { name: "QuotaExceededError" });
  assert.ok(dialog(), "it stays while there is no room");
  full.mock.restore();
  account.roomForKeys();
  await ends;
  assert.deepEqual([signIn.who!.address, dialog()], [PASSKEY.address, undefined]);
});

test("the dialog names the storage when that keeps nothing, and asks no device for a passkey there", async (t) => {
  for (const isOurs of [false, true]) {
    if (isOurs) atOurs(t);
    const { signIn } = await open();
    const blocked = () => { throw new DOMException("The operation is insecure.", "SecurityError"); };
    const at = localStorage as Pick<typeof localStorage, "getItem" | "setItem">;
    const [reads, writes] = [t.mock.method(at, "getItem", blocked), t.mock.method(at, "setItem", blocked)];
    signIn.need().catch(() => {});
    for (const [way, more] of [["Create New Passkey Wallet"], ["Connect Wallet", "xBull"]] as const) {
      await press(way);
      if (more) await press(more);
      assert.ok(says(/^This browser doesn't let the site keep your key, so you can't log in\. Allow site data and reload\.$/), way);
    }
    assert.equal(prompts, 0);
    // Nor does a page that opens there end at its sign-in.
    leave();
    const { account, startSignIn } = await parts();
    assert.equal(startSignIn({ app: "app", name: "App", line: "", network: async () => TESTNET, button: new Element() as never }).who, undefined);
    assert.throws(() => account.playerKeys("app-test-keys", () => "keys"), { name: "SecurityError" });
    for (const one of [reads, writes]) one.mock.restore();
    localStorage.removeItem("app-test-keys");
  }
});

for (const has of ["nothing", "keys of a guest", "a sign-in that waits"]) test(`without an answer from the session, the dialog names a full storage only if the page waits for room, and has ${has}`, async (t) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const own = window.setTimeout;
  window.setTimeout = setTimeout as never;
  t.after(() => { window.setTimeout = own; });
  if (has !== "nothing") localStorage.setItem("app-test-keys", "keys of the guest");
  if (has === "a sign-in that waits") signedIn(PASSKEY);
  const full = grown(t);
  const { startSignIn } = await parts();
  const signIn = startSignIn({ app: "app", name: "App", line: "", network: () => new Promise(() => {}), button: new Element() as never });
  assert.equal(signIn.who, undefined);
  signIn.need().catch(() => {});
  const silent = /^The session isn't answering\./;
  const waits = async () => {
    await press("Log In With Existing Passkey Wallet");
    mock.timers.tick(10_000);
    await turns();
  };
  await waits();
  assert.ok(says(has === "keys of a guest" ? silent : FULL));
  full.mock.restore();
  await waits();
  // With room, the one that waited is in.
  if (has === "a sign-in that waits") assert.deepEqual([signIn.who!.address, dialog()], [PASSKEY.address, undefined]);
  else assert.ok(says(silent));
});
