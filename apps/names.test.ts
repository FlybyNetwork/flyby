import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, mock, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import type { Flyby } from "@flyby/sdk";
import { Keypair } from "@stellar/stellar-sdk";
import { createPubkeyAccount, Ed25519Signer, toBase58 } from "@thruputchain/client";
import { type NotNamed, startNames } from "../gateway/src/names.ts";
import { defaultName } from "./default-name.ts";
import { localStorage } from "./pretend.ts";
import { body, document, Element, leave } from "./pretend.page.ts";
import { playsFor, signedIn, whoIs } from "./who.ts";

const address = Keypair.random().publicKey();
const who = { address, how: "wallet", id: "xbull" } as const;
const usual = defaultName(address);
Object.assign(document, { querySelectorAll: () => body.all.filter(({ dataset }) => dataset.player) });

const wallet = () => {
  const signer = Ed25519Signer.fromSeed(crypto.getRandomValues(new Uint8Array(32)));
  return { account: createPubkeyAccount({ signer, nonce: 0n }) } as unknown as ReturnType<Flyby["wallet"]>;
};
const accountOf = ({ account }: ReturnType<typeof wallet>) => toBase58(account.address);

const nothing = () => new Response("Not found", { status: 404 });
let gateway: ReturnType<typeof startNames>;
let answers: (url: URL, body?: string) => Promise<Response> | Response;
let sent: string[];
/** Questions without an answer yet. */
let asking = 0;
let questions = 0;
let pages = 0;
/** Another app: its own page, and its own key. */
async function open() {
  const names = (await import(`./names.ts?page=${++pages}`)) as typeof import("./names.ts");
  const own = wallet();
  names.playAs({ url: "http://session" } as Flyby, own);
  return { ...names, account: accountOf(own) };
}
/** Until what was sent has been answered and written. */
const pass = async (ms = 30) => {
  mock.timers.tick(ms);
  for (let quiet = 0; quiet < 10; quiet = asking ? 0 : quiet + 1) await wait(5);
};
const submit = async (form: Element, text: string) => {
  form.querySelector("input")!.value = text;
  await (form.onsubmit as (e: object) => Promise<void>)({ preventDefault() {} });
};

// To the end, as a page looks again for as long as it is open.
mock.timers.enable({ apis: ["setTimeout"] });
globalThis.fetch = (async (url: string, { body }: RequestInit = {}) => {
  asking++;
  questions++;
  try {
    return await answers(new URL(url), body as string);
  } finally {
    asking--;
  }
}) as typeof fetch;
beforeEach(() => {
  localStorage.removeItem("flyby-signed-in");
  // As the page's sign-in tells once it has given it the account's keys.
  playsFor(address);
  sent = [];
  const errors: unknown[] = [];
  gateway = startNames(join(mkdtempSync(join(tmpdir(), "names-")), "names.json"), (e) => errors.push(e));
  answers = async (url, body) => {
    if (!body) return Response.json({ names: gateway.of(url.searchParams.get("of")!.split(",")), at: Date.now() });
    sent.push(JSON.parse(body).name);
    return gateway.set(JSON.parse(body), () => undefined).then((name) => Response.json({ name }), (e: NotNamed) => new Response(e.message, { status: e.code }));
  };
});
afterEach(async () => {
  // Which ends the looking of every page.
  answers = nothing;
  await pass(10_000);
  leave();
});

test("a page draws the usual name at once, and the chosen one when it has it", async () => {
  signedIn({ ...who, name: "Ash" });
  const other = await open();
  await pass();
  signedIn();
  const { nameTag, nameOf } = await open();
  const tag = nameTag(other.account) as unknown as Element;
  body.append(tag);
  assert.equal(tag.textContent, defaultName(other.account));
  await pass();
  assert.equal(tag.textContent, "Ash");
  assert.equal(nameOf(other.account), "Ash");
});

test("every app has the name that was given in one of them, and the usual one before that", async () => {
  signedIn(who);
  const one = await open();
  await pass();
  assert.deepEqual([gateway.of([one.account])[one.account], one.nameOf(one.account)], [usual, usual]);
  const field = one.nameField();
  field.show();
  await submit(field.form as never, " Ash  Bell ");
  assert.equal(whoIs()!.name, "Ash Bell");
  const two = await open();
  await pass();
  assert.deepEqual(gateway.of([one.account, two.account]), { [one.account]: "Ash Bell", [two.account]: "Ash Bell" });
  // The first hears of what the second does.
  const again = two.nameField();
  again.show();
  await submit(again.form as never, "");
  await pass(10_000);
  assert.deepEqual(gateway.of([one.account, two.account]), { [one.account]: usual, [two.account]: usual });
});

test("a name that is not possible is refused in the gateway's sentence", async () => {
  signedIn(who);
  const { nameField, account } = await open();
  await pass();
  const { form, show } = nameField();
  show();
  const [line] = (form as unknown as Element).querySelectorAll("p");
  answers = () => new Response("A name has 2 to 16 characters.", { status: 422 });
  await submit(form as never, "x");
  assert.deepEqual([line!.hidden, line!.textContent], [false, "A name has 2 to 16 characters."]);
  assert.deepEqual(sent, [usual]);
  answers = () => new Response("Not that one.", { status: 422 });
  await submit(form as never, "Ash");
  assert.equal(line!.textContent, "Not that one.");
  for (const [status, said, means] of [[429, "Too many calls", /Wait a few seconds/], [429, "Try again in an hour.", /in an hour/], [413, "Too large", /couldn't be saved/]] as const) {
    answers = () => new Response(said, { status });
    await submit(form as never, "Ash");
    assert.match(line!.textContent, means);
  }
  answers = () => { throw new TypeError("fetch failed"); };
  await submit(form as never, "Ash");
  assert.match(line!.textContent, /doesn't answer/);
  assert.equal(whoIs()!.name, undefined);
  assert.equal(gateway.of([account])[account], usual);
});

test("with a gateway from before there were names, all are called the usual, and nobody is asked for one", async () => {
  answers = nothing;
  signedIn(who);
  const { nameField, nameOf, isUnnamed, account } = await open();
  const { form, show } = nameField();
  await pass();
  show();
  assert.equal(form.hidden, true);
  assert.equal(isUnnamed(), false);
  assert.equal(nameOf(account), usual);
  const before = questions;
  await pass(60_000);
  assert.equal(questions, before);
});

test("a name that is taken away does not come back by itself", async () => {
  signedIn({ ...who, name: "Ash" });
  const { account } = await open();
  await pass();
  gateway.ban(["Ash"]);
  await pass(10_000);
  await pass(10_000);
  assert.equal(whoIs()!.name, "");
  assert.equal(gateway.of([account])[account], usual);
  assert.deepEqual(sent.filter((name) => name === "Ash").length, 2);
});

test("a late answer from the session just left names nobody in the one shown now", async () => {
  const { playAs, nameOf } = await open();
  const own = wallet(), late: (() => void)[] = [];
  answers = async (url) => {
    const [name] = url.searchParams.get("of")!.split(",");
    if (url.host !== "left") return Response.json({ names: { [name!]: "Here" }, at: Date.now() });
    await new Promise<void>((done) => late.push(done));
    return late.length > 1 ? nothing() : Response.json({ names: { [name!]: "There" }, at: Date.now() });
  };
  for (let i = 0; i < 2; i++) {
    playAs({ url: "http://left" }, own);
    mock.timers.tick(30);
    while (late.length <= i) await wait(5);
    playAs({ url: "http://shown" }, own);
    mock.timers.tick(30);
    for (let n = 0; n < 200 && nameOf(accountOf(own)) !== "Here"; n++) await wait(5);
    assert.equal(nameOf(accountOf(own)), "Here");
    late[i]!();
    await pass();
    assert.equal(nameOf(accountOf(own)), "Here");
  }
});

test("a name that the session just left refuses late still goes to the one shown now", async () => {
  signedIn({ ...who, name: "Ash" });
  const { playAs, nameOf } = await open();
  await pass();
  const own = wallet();
  let refuse: (() => void) | undefined;
  const names: Record<string, string> = {};
  answers = async (url, body) => {
    if (!body) return Response.json({ names: url.host === "shown" ? names : {}, at: Date.now() });
    if (url.host === "shown") return Response.json({ name: (names[accountOf(own)] = JSON.parse(body).name) });
    await new Promise<void>((done) => (refuse = done));
    return new Response("Too many", { status: 429 });
  };
  playAs({ url: "http://left" }, own);
  mock.timers.tick(30);
  while (!refuse) await wait(5);
  playAs({ url: "http://shown" }, own);
  refuse();
  // The refusal is in before the next look.
  await pass(0);
  for (let i = 0; i < 3; i++) await pass(10_000);
  assert.deepEqual([names, nameOf(accountOf(own))], [{ [accountOf(own)]: "Ash" }, "Ash"]);
});

test("a page that plays for a guest, or for another account, takes no name from whoever signed in elsewhere", async () => {
  const other = Keypair.random().publicKey();
  for (const played of [undefined, other]) {
    playsFor(played);
    localStorage.removeItem("flyby-signed-in");
    const { nameOf, account, nameField } = await open();
    await pass();
    signedIn({ ...who, name: "Ash" });
    for (let i = 0; i < 3; i++) await pass(10_000);
    assert.deepEqual([sent, nameOf(account)], [[], defaultName(account)]);
    // Nor does what is typed here become the name of the other one.
    await submit(nameField().form as unknown as Element, "Bell");
    assert.deepEqual([sent, whoIs()!.name, nameOf(account)], [["Bell"], "Ash", "Bell"]);
    sent = [];
  }
});

test("one goes unnamed, also once the session has the usual name for them, until they choose another", async () => {
  signedIn(who);
  const { isUnnamed, nameField, playAs } = await open();
  const seen: boolean[] = [];
  const { form } = nameField(() => seen.push(isUnnamed()));
  assert.equal(isUnnamed(), false, "the session has not answered");
  await pass();
  assert.deepEqual([isUnnamed(), seen.at(-1), sent], [true, true, [usual]]);
  await submit(form as never, "Ash");
  assert.deepEqual([isUnnamed(), seen.at(-1), whoIs()!.name], [false, false, "Ash"]);
  signedIn(who);
  playAs({ url: "http://another" } as Flyby, wallet());
  assert.equal(seen.at(-1), false, "another region has not answered");
});

test("one who had a name before they logged out does not go unnamed", async () => {
  signedIn({ ...who, name: "Ash" });
  const { isUnnamed, nameField } = await open();
  let isWithout = false;
  nameField(() => (isWithout ||= isUnnamed()));
  await pass();
  signedIn(who);
  await pass(10_000);
  assert.deepEqual([isWithout, whoIs()!.name], [false, "Ash"]);
});

test("after a silence the name is brought again", async () => {
  signedIn({ ...who, name: "Ash" });
  const { account } = await open();
  const works = answers;
  answers = (url, body) => (body ? new Response("", { status: 503 }) : works(url));
  await pass();
  answers = works;
  await pass(10_000);
  assert.equal(gateway.of([account])[account], "Ash");
});

test("the page is told what the player is called and whether they chose it, and a guest can choose too", async () => {
  playsFor(undefined);
  const { ownName, nameCard, account } = await open();
  const told: (object | undefined)[] = [];
  ownName((own) => told.push(own));
  // Nothing before the session has told names.
  assert.deepEqual(told, [undefined]);
  await pass();
  const usual = defaultName(account);
  assert.deepEqual(told.at(-1), { name: usual, isPicked: false });
  const by = Object.assign(new Element(), { tag: "button" });
  nameCard(by as never);
  await submit(body.querySelector("form")!, "Ash");
  assert.deepEqual(told.at(-1), { name: "Ash", isPicked: true });
  assert.equal(gateway.of([account])[account], "Ash");
});

/** Two regions with names of their own, and a guest's page that is in one of them. */
async function regions() {
  playsFor(undefined);
  localStorage.removeItem("flyby-chosen-name");
  const at: Record<string, Record<string, string>> = { eu: {}, us: {} };
  const refuses: Record<string, Response | undefined> = {};
  const own = wallet(), account = accountOf(own);
  const posts: string[] = [];
  answers = async (url, body) => {
    if (!body) return Response.json({ names: at[url.host], at: Date.now() });
    posts.push(`${url.host} ${JSON.parse(body).name}`);
    if (refuses[url.host]) return refuses[url.host]!.clone();
    return Response.json({ name: (at[url.host]![account] = JSON.parse(body).name) });
  };
  const visit = async (region: string) => {
    const names = (await import(`./names.ts?page=${++pages}`)) as typeof import("./names.ts");
    const to = (region: string) => names.playAs({ url: `http://${region}` } as Flyby, own);
    to(region);
    const told: (import("./names.ts").OwnName | undefined)[] = [];
    names.ownName((own) => told.push(own));
    const pick = async (name: string) => {
      names.nameCard(Object.assign(new Element(), { tag: "button" }) as never);
      await submit(body.querySelectorAll("form").at(-1)!, name);
    };
    return { to, told, pick, nameOf: () => names.nameOf(account), isUnnamed: names.isUnnamed, nameField: names.nameField };
  };
  return { at, refuses, posts, account, visit };
}

test("a guest's name goes along to the region they turn out to play in, and is there from the first moment of a later visit", async () => {
  const { at, account, posts, visit } = await regions();
  const page = await visit("eu");
  await pass();
  await page.pick("Ash");
  page.told.length = 0;
  // The page has loaded, and another region is nearer.
  page.to("us");
  await pass();
  assert.equal(at.us![account], "Ash");
  assert.deepEqual(new Set(page.told.map((own) => own?.name)), new Set(["Ash"]), "at no moment was it another one");
  // And on to another at the door, and back.
  page.to("eu");
  await pass();
  page.to("us");
  await pass(10_000);
  assert.deepEqual([page.nameOf(), posts], ["Ash", ["eu Ash", "us Ash"]]);
  const later = await visit("eu");
  assert.deepEqual(later.told, [{ name: "Ash", isPicked: true }], "before any region has answered");
});

test("a guest's name that is saved while the region changes still goes along", async () => {
  const { at, account, visit } = await regions();
  const page = await visit("eu");
  await pass();
  const works = answers;
  let save: (() => void) | undefined;
  answers = async (url, body) => {
    if (body && url.host === "eu") await new Promise<void>((done) => (save = done));
    return works(url, body);
  };
  const picking = page.pick("Ash");
  while (!save) await wait(5);
  page.to("us");
  mock.timers.tick(30);
  while (asking > 1) await wait(5);
  save();
  await picking;
  await pass();
  assert.deepEqual([at.us![account], page.nameOf()], ["Ash", "Ash"]);
});

test("a guest hears that a region did not take their name, and is called there what the others see", async () => {
  const { refuses, posts, account, visit, at } = await regions();
  const page = await visit("eu");
  await pass();
  await page.pick("Ash");
  const why = "That name isn't possible here. Pick another one.";
  refuses.us = new Response(why, { status: 422 });
  page.to("us");
  await pass();
  const usual = defaultName(account);
  assert.deepEqual([page.told.at(-1), page.nameOf()], [{ name: usual, isPicked: false, refused: { name: "Ash", why } }, usual]);
  await pass(10_000);
  assert.deepEqual(posts, ["eu Ash", "us Ash"], "it is not asked for over and over");
  refuses.us = undefined;
  await page.pick("Bell");
  assert.deepEqual([page.told.at(-1), at.us![account]], [{ name: "Bell", isPicked: true }, "Bell"]);
});

test("after too many new names a guest's is tried again a minute later", async (t) => {
  const { refuses, posts, visit } = await regions();
  const page = await visit("eu");
  await pass();
  await page.pick("Ash");
  refuses.us = new Response("Try again in an hour.", { status: 429 });
  page.to("us");
  await pass();
  await pass(10_000);
  assert.equal(posts.length, 2);
  refuses.us = undefined;
  const now = Date.now;
  t.mock.method(Date, "now", () => now() + 60_000);
  await pass(10_000);
  assert.deepEqual([posts.length, page.told.at(-1)], [3, { name: "Ash", isPicked: true }]);
});

test("a region whose names do not answer calls a guest without a name nothing, and one who signs up keeps theirs", async () => {
  const { at, account, visit } = await regions();
  const page = await visit("eu");
  await pass();
  assert.equal(page.told.at(-1)!.isPicked, false);
  const works = answers;
  answers = (url, body) => (url.host === "us" ? new Response("", { status: 503 }) : works(url, body));
  page.to("us");
  await pass();
  assert.equal(page.told.at(-1), undefined);
  answers = works;
  page.to("eu");
  await pass();
  await page.pick("Ash");
  // The account gets the guest's key, and the first region it is seen in has yet to hear of the name.
  playsFor(address);
  signedIn(who);
  page.to("us");
  await pass();
  assert.deepEqual([whoIs()!.name, at.us![account]], ["Ash", "Ash"]);
});

test("a guest who saved an empty name and signs up has none, and is offered to pick one", async () => {
  for (const before of ["Ash", undefined]) {
    const { at, account, visit } = await regions();
    localStorage.removeItem("flyby-signed-in");
    const page = await visit("eu");
    await pass();
    if (before) await page.pick(before);
    await page.pick("");
    assert.equal(at.eu![account], defaultName(account));
    playsFor(address);
    signedIn(who);
    await pass(10_000);
    assert.deepEqual([whoIs()!.name, at.eu![account], page.isUnnamed()], [undefined, usual, true]);
    assert.deepEqual(page.told.at(-1), { name: usual, isPicked: false });
  }
});

test("a name that a guest emptied doesn't come back from another region once they sign up, and one chosen elsewhere since does", async () => {
  const { at, account, visit } = await regions();
  const page = await visit("eu");
  await pass();
  await page.pick("Ash");
  page.to("us");
  await pass();
  page.to("eu");
  await pass();
  await page.pick("");
  playsFor(address);
  signedIn(who);
  page.to("us");
  await pass();
  assert.deepEqual([whoIs()!.name, at.us![account], page.nameOf()], [undefined, usual, usual]);
  // In another app, and then they log out and in again.
  signedIn({ ...who, name: "Bell" });
  await pass(10_000);
  signedIn(who);
  await pass(10_000);
  assert.deepEqual([whoIs()!.name, at.us![account]], ["Bell", "Bell"]);
});

test("a guest whose name a region refused for good and who signs up there isn't called by it", async () => {
  const { refuses, at, account, visit } = await regions();
  const page = await visit("eu");
  await pass();
  await page.pick("Ash");
  refuses.us = new Response("That name isn't possible here. Pick another one.", { status: 422 });
  page.to("us");
  await pass();
  refuses.us = undefined;
  playsFor(address);
  signedIn(who);
  await pass(10_000);
  assert.deepEqual([page.nameOf(), at.us![account]], [usual, usual], "it sees what the others see");
  page.to("eu");
  await pass();
  assert.equal(whoIs()!.name, "Ash", "the other region has it");
});

test("the menu of someone whose name a region puts off holds that name, and saving it untouched keeps it", async () => {
  const { refuses, at, account, visit } = await regions();
  playsFor(address);
  signedIn({ ...who, name: "Kit" });
  refuses.us = new Response("Try again in an hour.", { status: 429 });
  const page = await visit("us");
  await pass();
  const { form, show } = page.nameField();
  show();
  const { value } = (form as unknown as Element).querySelector("input")!;
  assert.equal(value, "Kit");
  await submit(form as unknown as Element, value);
  assert.equal(whoIs()!.name, "Kit", "still put off");
  refuses.us = undefined;
  await submit(form as unknown as Element, value);
  assert.deepEqual([whoIs()!.name, at.us![account]], ["Kit", "Kit"]);
});

test("the button of a guest's card opens one card, and is what closes it", async () => {
  const { visit } = await regions();
  await visit("eu");
  const names = await import("./names.ts?page=" + pages) as typeof import("./names.ts");
  const by = Object.assign(new Element(), { tag: "button" }) as unknown as HTMLButtonElement;
  const before = body.querySelectorAll("form").length;
  names.nameCard(by);
  const card = by.popoverTargetElement;
  assert.ok(card);
  // The browser closes it after this.
  names.nameCard(by);
  assert.deepEqual([by.popoverTargetElement === card, body.querySelectorAll("form").length], [true, before + 1]);
});
