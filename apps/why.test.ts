import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { FaucetEmpty, NoAnswer, NoTokens, NotTaken, TooFewTokens } from "@flyby/sdk";
import { typed } from "./money.ts";
import { WalletError } from "./wallet.ts";
import { whyNot } from "./why.ts";

mock.method(console, "warn", () => {});

test("what the engine, Stellar or a wallet says is never shown as it is", () => {
  const raw = [
    new NotTaken('The engine cannot run this contract: {"kind":"trap"}'), new NotTaken("Nothing was sent: fetch failed"),
    new NoAnswer("No answer to the call: The engine dropped the transaction: dbConflict"), new Error("The hub refused: OverCap"),
    new Error("Stellar refused the transaction 1f2e"), new Error("HostError: Error(Contract, #4)"), new WalletError("User declined access"),
    new TooFewTokens("This account has too few session tokens for this: most calls need 5 at hand"), new NotTaken("Too many calls"),
    new FaucetEmpty("Too many faucet requests; try again later"),
    new Error("The wallet did not sign this transaction for GABC on this network"), "text", undefined,
  ];
  for (const e of raw) {
    const said = whyNot(e);
    assert.match(said, /^[A-Z][^{}#]+\.$/);
    assert.doesNotMatch(said, /engine|contract|refused:|dbConflict|1f2e|Host|declined|fetch|GABC|undefined/i, said);
  }
});

test("only what may have gone through is said to have, and nothing that was not sent is", () => {
  assert.match(whyNot(new NoAnswer("Stellar may have taken the call")), /may still have gone through/);
  assert.match(whyNot(new NoTokens("This account has no session tokens")), /Look before you try again/);
  for (const text of ["Nothing was sent: x", "Too many calls", "You did not confirm it, so nothing was signed"]) {
    assert.match(whyNot(new NotTaken(text)), /[Nn]othing was sent/);
  }
});

test("only a faucet that says so is called empty", () => {
  assert.match(whyNot(new FaucetEmpty("Friendbot refused: 429")), /test faucet is empty/);
  for (const e of [new NoAnswer("No answer from the faucet: fetch failed"), new NotTaken("The session gave no XLM from its faucet")]) {
    assert.doesNotMatch(whyNot(e), /faucet/);
  }
});

test("a page's own words stay, and a contract's refusal has the page's words for it", () => {
  assert.throws(() => typed("0"), (e) => whyNot(e) === "Enter an amount above zero.");
  assert.equal(whyNot(new Error("Closed"), { Closed: "Bets have closed." }), "Bets have closed.");
  assert.doesNotMatch(whyNot(new Error("Closed")), /Closed/);
  assert.match(whyNot(new Error("you did not approve it")), /didn't approve it, so nothing was sent/);
});
