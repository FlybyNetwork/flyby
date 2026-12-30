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
  A stake that waits for somebody then goes back to whoever put it there: anyone may ask for that, and the house does. It also
  sees to the coins and stakes at a contract that was replaced, until none is left. An older contract can refuse that. The house then says so
  after almost three hours of trying, names who is left, and only the players themselves can take their stakes back. A coin for which
  it gets no answer it tries again without end.
- What the session no longer keeps the house can't know: coins from a time when it was away, and stakes of another size than on the
  page at a contract that is older than the oldest events. It says so and keeps that contract in its file, also if nothing is missing.
  What is left there waits for the players or for anybody's call. A house that lost its file can't say so.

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
starts an hour. After that hour whoever opened theirs gets both, or the bank if it's the other side. If neither did, each gets their
own. If the session was away for more than 41 seconds, the hour starts again, so nobody loses a stake while they couldn't open
anything. But once the session was there for three hours in all, it's over in any case. Each time that it was away counts as 41
seconds of those.

One timer in the contract sees to all these coins, up to 16 a second, so nobody can take the timers that others need. If it was
dropped, the next call starts it again. A coin that can't end because of what others do in the same blocks is set aside for a minute,
and the next one comes first. So each such coin costs those behind it about 15 seconds. The timer can't tell that apart from a busy
session that only lets it through every 11 to 40 seconds. It then sets every coin aside, and the house ends them with `give_back` a
minute after their hour.

It goes on for as long as the session does, also after the game went home. That is one small call a second for each contract that was
ever put there, and the operator keeps those with the session's blocks.

If the timer doesn't run at all, anybody's calls show that the session is there, if one comes every 30 seconds. The house makes them,
and `give_back` ends the coin once its hour is over.

## What you have to trust

- The operator sees a player's secret as it is opened, and also runs the bot. If the player has won, it could keep the call out, and
  the bank would get the stake after an hour. The page puts such a secret on Stellar, as the memo of a tiny payment to the operator.
  An honest session takes it from there. If a dishonest one doesn't, everybody can prove it with
  [a witness](https://flyby.network/docs/council/#witness), and a council then signs nothing more of this game. The contract can't force it.
- Against a person, one honest browser is enough: the operator gains nothing if it is the other player.
- Whoever has the operator's key can choose a secret that wins against the bank. The bank is the operator's own.
- Only the player's browser has the secret. Whoever closes the page for more than an hour with a coin in the air loses the stake.
- What is put in the bank stays there. Nobody can take it out, not even whoever put it in, and not when the session ends.

## Run it

The first command starts it, on http://127.0.0.1:5183. The others test the page and the bot, the session contract, the Stellar contract, and all
of it on a local Stellar.

```sh
npm start -- --apps site,coinflip
npm test -w @flyby/coinflip
(cd engine && cargo test -p coinflip)
(cd stellar && cargo test -p flyby-coinflip)
node --test gateway/test/coinflip.test.ts
```
