# Coin flip

Double or nothing in test XLM, against somebody who waits with the same stake on the other side, or else against our
bot. Play it at https://coinflip.flyby.network. The proof of a flip links to its contract on Stellar.

## What the session adds

The number may only be known after the stake is down, so a fair flip takes two steps. On a session both are over in well under a
second, so a player who leaves the winnings on can flip several times in a few seconds. The page shows how many, and how long
each answer took.

We don't draw with Soroban's `env.prng()`, in the same step as the stake: whoever calls it through their own contract could make the
transaction fail when they lose, and the player would get no proof to check.

## The two contracts

- `contract/` runs on the session. It holds the bank, the stakes of those who wait and the coins in the air. What it holds
  is always what it owes: the test `the_money_always_adds_up` checks that after every step.
- `stellar/` keeps the count: flips, heads, what was staked, and one hash of those flips. A coin that
  lands after the game went back to Stellar is still paid, but it is in neither the count nor the hash.
  A stake that waits for somebody then goes back to whoever put it there: anyone may ask for that, and the house does.

## One flip

1. The page makes a secret and sends its hash with the stake (`flip`). The contract takes the stake, and the same from whoever
   waits or from the bank, and asks for a [sealed number](https://flyby.network/docs/random/sealed/).
2. The operator answers with its part and a proof. It has only the hashes then, one for each player.
3. Each browser opens its secret. The last one gives the contract the number (`flyby_random`). Below 128 in the first byte is
   heads. Whoever is right gets both stakes.
4. `CountEvent` tells the flip, its number, the value and the hash before it. The next hash is `link` of these. About once a
   minute the contract commits the count and the newest hash to Stellar.
5. "Proof of your last flip" checks the number, works the hash out again from that flip to the last one Stellar has,
   and compares the two.

The browser keeps the secret until the coin has landed, and opens it by itself, also after a reload. It reads the operator's key
from Stellar before the flip, and notes the operator's part before it opens its secret. The proof compares both. If it had no key
from Stellar by then, it says that it can't rule out another number.

If the operator doesn't answer within a minute, `give_back` returns both stakes. If it did and a secret is missing, `give_back`
starts an hour, and a timer of the contract looks every ten seconds. After that hour whoever opened theirs gets both, or the bank if
it's the other side. If neither did, each gets their own. If the session was away for more than 30 seconds, the hour starts again,
so nobody loses a stake while they couldn't open anything.

## What you have to trust

- The operator sees a player's secret as it is opened, and also runs the bot. If the player has won, it could keep the call out, and
  the bank would get the stake after an hour. The page puts such a secret on Stellar, as the memo of a tiny payment to the operator.
  An honest session takes it from there. If a dishonest one doesn't, everybody can prove it with
  [a witness](https://flyby.network/docs/council/#witness), and a council then signs nothing more of this game. The contract can't force it.
- Against a person, one honest browser is enough: the operator gains nothing if it is the other player.
- Whoever has the operator's key can choose a secret that wins against the bank. The bank is the operator's own.
- The session keeps up to 1,000 timers and open random numbers for an app. Somebody with that many coins of their own in the air can
  hold up other people's for as long as they keep that up. A new flip gets no number then, and its stakes go back after a minute. If
  a secret is missing, its hour keeps starting again. The house asks until there's room, and the coin ends an hour later. Nobody
  loses a stake by this.
- Only the player's browser has the secret. Whoever closes the page for more than an hour with a coin in the air loses the stake.
- What is put in the bank stays there. Nobody can take it out, not even whoever put it in, and not when the session ends.

## Run it

```sh
npm start -- --apps site,coinflip      # http://127.0.0.1:5183
npm test -w @flyby/coinflip            # the page and the bot
(cd engine && cargo test -p coinflip)  # the session contract
(cd stellar && cargo test -p flyby-coinflip)
node --test gateway/test/coinflip.test.ts   # all of it, on a local Stellar
```
