import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { localStorage } from "./pretend.ts";
import { isRefused, offered, refuse, refusedHere, signedIn, site, type Who, wasOffered, whoIs } from "./who.ts";

/** A browser's cookies, as far as we use them: written one at a time, read all at once. */
const cookies = new Map<string, string>();
let written = "";
const at = (hostname: string) => Object.assign(globalThis, {
  location: { hostname },
  document: {
    get cookie() { return [...cookies].map(([name, value]) => `${name}=${value}`).join("; "); },
    set cookie(text: string) {
      written = text;
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(text)!;
      if (text.includes("Max-Age=0;")) cookies.delete(name!);
      else cookies.set(name!, value!);
    },
  },
});
afterEach(() => cookies.clear());

const wallet: Who = { address: Keypair.random().publicKey(), how: "wallet", id: "xbull" };
const passkey: Who = { address: "CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F", how: "passkey", id: "aB-_9", key: `B${"x".repeat(86)}` };

test("all apps below flyby.network share who is signed in and the passkey's site, and others keep both to themselves", () => {
  at("roulette.flyby.network");
  signedIn(wallet);
  assert.match(written, /; Domain=flyby\.network; Path=\/; Max-Age=31536000; Secure; SameSite=Lax$/);
  at("dice.flyby.network");
  assert.deepEqual(whoIs(), wallet);
  assert.equal(site(), "flyby.network");
  signedIn();
  at("roulette.flyby.network");
  assert.equal(whoIs(), undefined);
  assert.deepEqual(Object.keys(localStorage), [], "nothing in this app's own storage");
  for (const host of ["tapline.trade", "localhost", "notflyby.network"]) {
    at(host);
    assert.equal(site(), host);
    assert.equal(whoIs(), undefined);
    signedIn(passkey);
    assert.deepEqual(whoIs(), passkey);
    assert.equal(cookies.size, 0);
    signedIn();
    assert.equal(whoIs(), undefined);
  }
});

test("that a name was offered is known to all apps that share the sign-in, and stays when they log out", () => {
  for (const [host, next, isCookie] of [["roulette.flyby.network", "dice.flyby.network", true], ["localhost", "localhost", false]] as const) {
    at(host);
    assert.equal(wasOffered(), false);
    signedIn(wallet);
    offered();
    if (isCookie) assert.match(written, /^flyby-name-offered=1; Domain=flyby\.network; Path=\/; Max-Age=31536000; Secure; SameSite=Lax$/);
    at(next);
    signedIn();
    assert.deepEqual([wasOffered(), whoIs(), localStorage.getItem("flyby-name-offered")], [true, undefined, isCookie ? null : "1"]);
    localStorage.removeItem("flyby-name-offered");
  }
});

test("the last eight accounts that were refused are known to all apps that share the sign-in, and stay when they log out", () => {
  const all = Array.from({ length: 9 }, (_, i) => `C${String(i).repeat(55)}`);
  for (const [host, next] of [["roulette.flyby.network", "dice.flyby.network"], ["localhost", "localhost"]] as const) {
    at(host);
    assert.deepEqual([refusedHere(), isRefused("")], [[], false]);
    refuse();
    assert.deepEqual([cookies.size, localStorage.getItem("flyby-refused")], [0, null]);
    signedIn(passkey);
    for (const one of [...all, all[3]!]) refuse(one);
    at(next);
    signedIn();
    assert.deepEqual(refusedHere(), [all[3], ...[8, 7, 6, 5, 4, 2, 1].map((i) => all[i])]);
    written = "";
    refuse();
    assert.equal(written.startsWith("flyby-refused="), next !== "localhost", "each visit writes it anew");
    assert.deepEqual([isRefused(all[1]!), isRefused(all[0]!)], [true, false]);
    localStorage.removeItem("flyby-refused");
    cookies.clear();
  }
});

test("what is broken or not ours means that nobody is signed in", () => {
  const odd = [
    "", "{", "null", "7", "[]", '"G"', "%E0%A4%A", JSON.stringify({ ...wallet, address: wallet.address.slice(1) }), JSON.stringify({ ...wallet, how: "passkey" }),
    JSON.stringify({ ...passkey, how: "wallet" }), JSON.stringify({ ...wallet, how: "test" }), JSON.stringify({ ...wallet, id: "<b>" }), JSON.stringify({ address: wallet.address, how: "wallet" }),
    JSON.stringify({ ...wallet, address: [wallet.address] }), JSON.stringify({ ...passkey, key: undefined }), JSON.stringify({ ...passkey, key: "Bx" }),
  ];
  for (const text of odd) {
    at("localhost");
    localStorage.setItem("flyby-signed-in", text);
    assert.equal(whoIs(), undefined, text);
    at("dice.flyby.network");
    for (const value of [text, encodeURIComponent(text)]) {
      cookies.set("flyby-signed-in", value);
      assert.equal(whoIs(), undefined, value);
    }
  }
});

test("the name they chose is kept with them, and one that was not written by us is left out", () => {
  at("roulette.flyby.network");
  for (const name of ["", "Zoë 7"]) {
    signedIn({ ...passkey, name });
    assert.equal(whoIs()!.name, name);
  }
  for (const name of [7, "x".repeat(33), { length: 1 }]) {
    signedIn({ ...wallet, name } as never);
    assert.deepEqual(whoIs(), wallet);
  }
});
