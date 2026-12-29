# Coin flip

Double or nothing in test XLM, against somebody who waits with the same stake on the other side, or else against our
bot. Play it at https://coinflip.flyby.network. The proof of a flip links to its contract on Stellar.

## What the session adds

The random number may only come after the stake, so a fair flip takes two steps. On a session those are a few
blocks apart, so a player who leaves the winnings on can flip several times in a few seconds. The page shows how many, and how long
each answer took.

We don't draw with Soroban's `env.prng()`, in the same step as the stake: whoever calls it through their own contract could make the
transaction fail when they lose, and the player would get no proof to check.

## The two contracts

- `contract/` runs on the session. It holds the bank, the stakes of those who wait and the coins in the air. What it holds
  is always what it owes: the test `the_money_always_adds_up` checks that after every step.
- `stellar/` keeps the count: flips, heads, what was staked, and one hash of those flips. A coin that
  lands after the game went back to Stellar is still paid, but it is in neither the count nor the hash.

## One flip

1. The page draws a seed and sends it with the stake (`flip`). The contract takes the stake, and the same from whoever waits
   or from the bank, and asks for a random value.
2. The operator answers with the value and a proof. The contract that checks it passes the value on (`flyby_random`).
   Below 128 in the first byte is heads. Whoever is right gets both stakes.
3. `CountEvent` tells the flip, its number, the value and the hash before it. The next hash is `link` of these. About once a
   minute the contract commits the count and the newest hash to Stellar.
4. "Proof of your last flip" checks the random value, works the hash out again from that flip to the last one Stellar has,
   and compares the two.

The value follows from the operator's key, the seed, and the tag and count that `flyby_random` knows the request by. When the
page is ready, and again after each flip, it has the session try one without a seed, and keeps the key, the tag and the count
of that for the next. A press waits for nothing. The proof compares all three, and the side and stake. If another tag or count
came up, as when the player also flips in another tab, or if the session hadn't answered by the press, the proof says that the
page can't rule out another value.

## What you have to trust

- The operator learns each number first, and also runs the bot you flip against. If it doesn't answer, both stakes go
  back after a minute. The bank does not lose then: the gateway drops requests once 1,000 of an app are waiting, so a player
  could send more flips than get an answer, and would win those. The operator can also drop a
  flip before the coin goes up.
- Against a person, both seeds are in the value. The operator could be the other player and try seeds until you lose, or tell
  whoever joins how the coin will land. So the proof never calls such a flip the only one possible. A seed that is hidden
  until somebody has joined would prevent it, but whoever waits would have to keep the page open.
- What is put in the bank stays there. Nobody can take it out, not even whoever put it in, and not when the session ends.

## Run it

```sh
npm start -- --apps site,coinflip      # http://127.0.0.1:5183
npm test -w @flyby/coinflip            # the page and the bot
(cd engine && cargo test -p coinflip)  # the session contract
(cd stellar && cargo test -p flyby-coinflip)
node --test gateway/test/coinflip.test.ts   # all of it, on a local Stellar
```
