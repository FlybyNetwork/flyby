import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { FaucetEmpty, NoAnswer, NoTokens, NotTaken, TooFewTokens } from "@flyby/sdk";
import { TooLittle } from "./account.ts";
import { typed } from "./money.ts";
import { WalletError } from "./wallet.ts";
import { isSure, unanswered, whyNot } from "./why.ts";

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

test("whatever Stellar or its faucet did, it is said in words with something to do next", () => {
  const said = [
    [new Error("Friendbot did not answer, though asked four times"), /test faucet didn't answer.*Try again/],
    [new Error("Stellar's server asks for a fee of over 20 XLM, so nothing was signed"), /very busy.*Try again later/],
    [new Error("The transaction 1f2e did not land in time"), /didn't take it in time, so nothing was sent. Try again/],
    [new Error("Stellar cannot say whether the transaction 1f2e landed"), /Look at what you have/],
    [new Error("Transaction failed! Cannot parse result."), /failed, so nothing changed\. Try again/],
    [new Error("The token refused: the balance is too low"), /too little for that. Try a smaller amount/],
    [new Error("The token refused: the account has no trustline for it"), /approve it in your wallet/],
    [new Error("The token refused: the hub may not use it"), /^The hub on Stellar can't move this coin now: .* Try again later\.$/],
    [new Error("The token refused: the account may not use it"), /frozen it .* Only the issuer can change that\. Nothing was sent\.$/],
    [new NotTaken("GABC has a frozen trustline for TESTUSD, so nothing was sent"), /frozen it .* Only the issuer can change that\. Nothing was sent\.$/],
    [new NotTaken("Stellar doesn't say whether this address can be paid, so nothing was sent. Try again in a moment"), /Stellar didn't answer.*Nothing was sent. Try again/],
    // Of dollars as well as of XLM.
    [new Error("The hub refused: OverCap"), /^The session holds as much of this token as it may, so it can't take more/],
    [new Error("StillRolling"), /look at what you have/],
    [new TooLittle(), /too little XLM.*try again/],
    [new FaucetEmpty("Too many faucet requests from your network, which has had its share for now. Try again in 2 minutes"), /^Your network has had its share.* Try again in 2 minutes\.$/],
    [new FaucetEmpty("The faucet has no test dollars right now"), /^The test faucet is empty/],
    [new FaucetEmpty("Too many calls"), /^Too many calls from your network, so nothing was sent/],
  ] as const;
  for (const [e, means] of said) assert.match(whyNot(e), means);
});

test("while the session waits for its computer's clock, it is said for how long", async () => {
  const { setBack } = await import("../gateway/src/server.ts");
  assert.equal(whyNot(new NotTaken(setBack(39_100))), "The clock of the session's computer was set back, so nothing was sent. You can still withdraw. Try the rest again in 40 seconds.");
  assert.match(whyNot(new NotTaken(setBack(3_500_000))), /again in 59 minutes\.$/);
});

test("one who is offline hears that, and whether anything was sent", (t) => {
  const own = Object.getOwnPropertyDescriptor(globalThis, "navigator")!;
  t.after(() => Object.defineProperty(globalThis, "navigator", own));
  Object.defineProperty(globalThis, "navigator", { value: { onLine: false }, configurable: true });
  assert.equal(whyNot(new NotTaken("Nothing was sent: the session did not answer")), "You're offline, so nothing was sent. Connect and try again.");
  assert.match(whyNot(new TypeError("Failed to fetch")), /offline. It may still have gone through/);
  // Stellar had said what became of these before the connection went.
  assert.equal(whyNot(new Error("The transaction ab did not land in time")), "Stellar is busy and didn't take it in time, so nothing was sent. Try again.");
  assert.equal(whyNot(new Error("Stellar refused the transaction ab")), "Stellar took it, but it failed, so nothing changed. Try again.");
  assert.match(whyNot(new Error("Stellar cannot say whether the transaction ab landed")), /may still have gone through/);
  assert.equal(whyNot(new Error("Closed"), { Closed: "Bets have closed." }), "Bets have closed.");
});

test("only what may have gone through is said to have, and nothing that was not sent is", () => {
  assert.match(whyNot(new NoAnswer("Stellar may have taken the call")), /may still have gone through/);
  const other = "Another session runs here now, and it takes no call that was signed for the one before";
  assert.equal(whyNot(new NotTaken(other)), "A new session has started. Reload the page to join it.");
  assert.match(whyNot(new NoAnswer(`No answer to the call: ${other}`)), /^A new session has started\. Your last press may still have counted in the one before\. Reload/);
  assert.equal(unanswered(new NoAnswer(`No answer to the call: ${other}`), "It will show here"), whyNot(new NoAnswer(other)));
  assert.equal(unanswered(new NoAnswer("No answer"), "It will show here"), "It will show here");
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

test("only a refusal says for sure that nothing happened", () => {
  const refused = Object.assign(new Error("no"), { name: "ThruputError", code: "transactionFailed", transaction: { outcome: "failed" } });
  assert.deepEqual([new NotTaken("full"), new Error("SeatTaken", { cause: refused }), new NoAnswer("?"), new Error("?")].map(isSure), [true, true, false, false]);
});
