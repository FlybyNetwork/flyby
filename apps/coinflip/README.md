# Coin flip

Double or nothing in test XLM, against somebody who waits with the same stake on the other side, or else against our
bot.

## Why it needs a session

The random number may only come after the stake, so a flip takes two steps. On Stellar those are two ledgers, about ten
seconds. On a session they are a few blocks: the page shows how long the answer took, and how many flips fit in the time of
one Stellar ledger.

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

## What you have to trust

- The operator learns each number first, and also runs the bot you flip against. If it doesn't answer, both stakes go
  back after a minute. The bank does not lose then: the gateway drops requests once 1,000 of an app are waiting, so a player
  could send more flips than get an answer, and would win those.
- Against a person, the operator could tell whoever joins how the coin will land. A seed that is hidden until somebody has
  joined would prevent it, but whoever waits would have to keep the page open.

## Run it

```sh
npm start -- --apps site,coinflip      # http://127.0.0.1:5183
npm test -w @flyby/coinflip            # the page and the bot
cd engine && cargo test -p coinflip    # the session contract
cd stellar && cargo test -p flyby-coinflip
node --test gateway/test/coinflip.test.ts   # all of it, on a local Stellar
```
