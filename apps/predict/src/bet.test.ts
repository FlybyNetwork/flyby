import assert from "node:assert/strict";
import { test } from "node:test";
import { TOKEN } from "@flyby/sdk";
import { add, amountIn, COVER, cover, due, type House, NONE, ours, outcome, type Pair, promise, reply, standing, together, worth } from "./bet.ts";

const xlm = (amount: number) => BigInt(amount) * TOKEN;
const pots = (up: number, down: number): Pair => [xlm(up), xlm(down)];
const house: House = { stake: NONE, has: xlm(1000) };

test("a button says what the bet pays with what our bot covers, and no more", () => {
  const says = (amount: number, isUp = true, now: Pair = NONE, its: House | null = house) => promise(isUp, xlm(amount), now, its ?? undefined);
  assert.equal(says(5), "5 gets 10 if it rises");
  assert.equal(says(200, false), "200 gets 400 if it falls");
  assert.equal(says(1000), "1,000 gets 1,200 if it rises, or 800 back");
  assert.equal(says(999_999), "999,999 gets 1,000,199 if it rises, or 999,799 back");
  // It has less than it could stake, or has staked on this round already.
  assert.equal(says(100, true, NONE, { stake: NONE, has: xlm(30) }), "100 gets 130 if it rises, or 70 back");
  assert.equal(says(100, true, pots(150, 150), { stake: pots(0, 150), has: xlm(850) }), "100 gets 180 if it rises, or 20 back");
  // Others' bets cover it too, and those on the same side share what there is.
  assert.equal(says(10, true, pots(0, 300)), "10 gets 20 if it rises");
  assert.equal(says(500, true, pots(500, 0)), "500 gets 600 if it rises, or 400 back");
  assert.equal(says(5, false, NONE, null), "5 comes back unless somebody bets on up");
  assert.equal(says(5, true, NONE, { stake: NONE, has: 0n }), "5 comes back unless somebody bets on down");
});

test("what a button says is what the contract pays once our bot has answered", () => {
  for (const bet of [1, 5, 199, 200, 201, 1000]) for (const now of [pots(0, 0), pots(7, 7), pots(300, 100), pots(3, 400)]) for (const isUp of [true, false]) {
    const after = add(now, isUp, xlm(bet)), answer = reply(after, house.stake, house.has);
    const [up, down] = answer ? add(after, answer.up, answer.amount) : after;
    const paid = due({ outcome: isUp ? 0n : 1n, up, down }, add(NONE, isUp, xlm(bet)));
    const said = Number(/gets ([\d,.]+)/.exec(promise(isUp, xlm(bet), now, house))![1]!.replaceAll(",", ""));
    assert.ok(Math.abs(said - Number(paid) / Number(TOKEN)) < 0.01, `${bet} on ${isUp} with ${now}`);
    assert.ok(said <= Number(paid) / Number(TOKEN), "never more than is paid");
  }
});

test("a bet that is there pays as the round stands, and one that nobody covers says so", () => {
  assert.equal(standing(true, xlm(5), pots(5, 0)), "Nobody covers your 5 yet");
  assert.equal(standing(true, xlm(5), pots(5, 5)), "Your 5 gets 10 if it rises");
  assert.equal(standing(false, xlm(30), pots(10, 30)), "Your 30 gets 40 if it falls, or 20 back");
  assert.equal(worth(pots(5, 0), pots(5, 0), false), xlm(5));
});

test("with bets on both sides, each button says what they pay together, also before the second is placed", () => {
  assert.equal(together(true, pots(5, 5), pots(5, 5)), "Your 10 on both sides gets 10 if it rises");
  assert.equal(together(false, pots(20, 5), pots(25, 25)), "Your 25 on both sides gets 10 if it falls");
  // Our bot has covered the 5 on up, so 5 on down leave it 5 to add there.
  const its: House = { stake: pots(0, 5), has: xlm(995) };
  assert.equal(promise(false, xlm(5), pots(5, 5), its, pots(5, 0)), "With this, your 10 on both sides gets 10 if it falls");
  assert.equal(promise(true, xlm(5), pots(5, 5), its, pots(5, 0)), "5 gets 10 if it rises");
});

test("a comma before one or two digits is a decimal one, and what can't be read is said", () => {
  assert.deepEqual(["5", " 2.5 ", "1,5", ",50", "1000", "0.1000001"].map(amountIn), [xlm(5), 25_000_000n, 15_000_000n, 5_000_000n, xlm(1000), 1_000_001n]);
  for (const text of ["", ".", "1,000", "1,234.5", "1.2.3", "-5", "1e3", "five"]) assert.throws(() => amountIn(text), /^Error: Type an amount such as/, text);
  assert.throws(() => amountIn("5.123456789"), /at most seven decimal places/);
  assert.throws(() => amountIn("2000000000"), /too much/);
  assert.throws(() => amountIn("0"), /above zero/);
});

test("the page tells how much of a side is our bot's, and how much it can still cover", () => {
  assert.deepEqual([[20, 0], [20, 5], [20, 20], [0, 0]].map(([pot, its]) => ours(xlm(pot!), xlm(its!))), ["", ", 5 our bot's", ", all our bot's", ""]);
  assert.deepEqual([house, { stake: pots(50, 30), has: xlm(1000) }, { stake: NONE, has: xlm(3) }, { stake: pots(0, 200), has: xlm(1000) }].map(cover), [COVER, xlm(120), xlm(3), 0n]);
});

test("bets that ended are told in one sum, whether somebody watched or not", () => {
  const ended = (round: number, staked: number, amount: number) => ({ app: "", round: BigInt(round), staked: xlm(staked), amount: xlm(amount) });
  const said = (isAway: boolean, ...bets: ReturnType<typeof ended>[]) => outcome(bets, ({ round }) => `round ${round}`, isAway);
  assert.deepEqual(said(true, ended(1, 20, 0)), { gained: -xlm(20), how: "lost", text: "While you were away, you lost 20 XLM on round 1" });
  assert.deepEqual(said(false, ended(1, 20, 40)), { gained: xlm(20), how: "won", text: "You won 20 XLM on round 1" });
  assert.equal(outcome([{ app: "", round: 1n, staked: TOKEN, amount: TOKEN + 1000n }], ({ round }) => String(round), false).text, "You won less than 0.01 XLM on 1");
  assert.deepEqual(said(false, ended(1, 20, 20)), { gained: 0n, how: "", text: "Your bet on round 1 came back" });
  assert.deepEqual([40, 20].map((amount) => outcome([ended(1, 20, amount)], () => undefined, true).text), ["While you were away, you won 20 XLM", "While you were away, your bet came back"]);
  assert.equal(said(true, ended(1, 20, 40), ended(2, 5, 0)).text, "While you were away, 2 rounds with your bets ended. In all, you won 15 XLM");
  assert.equal(said(false, ended(1, 5, 10), ended(2, 5, 0)).text, "2 rounds with your bets ended. In all, you got back what you bet");
});
