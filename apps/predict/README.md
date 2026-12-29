# Up or down

Will Bitcoin be higher or lower in 10 seconds? A press starts a bet in test XLM at the price of that moment. Whoever is right gets the
stake twice, from a bank that takes the other side in the same call.

## What the session adds

- A bet is in within a moment, so it starts near the price that the player saw.
- The contract reads the price from the session's feed at the start and at the end.
- A timer ends each bet and pays it, mostly within a few hundredths of a second.

On Stellar alone, a bet would start some seconds after the press. That's fine for longer bets. A contract there could hold the stakes
itself, and nobody would have to trust an operator with them. Whoever sends the price would still have to be trusted.

## The same price

A bet that ends at the price it started at gives the stake back. On Binance's prices from 25 September to 24 December 2026 that was
13 times in 100 for 10 seconds, and 42 in 100 on the quietest day ([how we counted](../../evidence/rounds.py)). Longer bets do it less:
5.5 in 100 at 30 seconds.

## Where things are

| Folder | What it is |
| --- | --- |
| `contract/` | The market, on a session: bets, the bank, results, payouts |
| `stellar/` | Its record on Stellar: counts, what the market holds and has set aside, and the last ten bets, with their prices compared |
| `house/` | A program that fills the bank when it runs low, and settles bets whose timer did not come |
| `src/` | The page |

The [guide](../../site/docs/templates/predict/index.html) explains the contract, and `npm run new -- mygame --from predict` copies the app.

## Limits

- **The operator** brings the price, orders the calls, signs every withdrawal and owns the bank that bets against players. With real money that
  would be a conflict of interest. Many bets are decided by a few cents, so a small change to the price can change who wins.
- **The end price** is the newest one when the timer comes. Anyone can end a bet once it is due, so the newest price counts for 100 ms
  only: with longer, a player could choose the moment. After that the middle of that second's lowest and highest price counts. If there
  was no price for 5 seconds, the stake goes back.
- **Late timers.** On our public session, on 28 December 2026, a timer ran about 22 ms after it was due in the middle of 1,389 cases, and
  99 of 100 came within 37 ms. In those 105 minutes we restarted the session twice, and five timers ran 4 to 12 seconds late.
- **A restart** stops the session, and for longer as it grows. At the two that day no price came for 8.5 and 12.9 seconds. A bet that
  ends in such a gap is settled once the session is back, by the first second with a price from its end on. If there was none for 5
  seconds, the stake goes back. A bet that was on its way can still start then, at a price the player hasn't seen.
- **Many ends at once.** Only one call that ends bets fits into a block, and a block takes about 10 ms. So when more than about ten bets
  from different blocks end within the same 0.1 seconds, the last of them can go by the middle of that second instead of the newest price.
- **Choosing the moment** within those 100 ms gains little. In a replay of three days, whoever ended their own bet at the first possible
  moment got 0.13% of a stake more than by waiting for the timer. Somebody with two accounts could hold off the end of a bet for up to 0.1
  seconds, with a row of small bets that end just before it, and take a better price. That is worth about 2% of a stake on average, and 2.5%
  on the best of three days for somebody who also times the press.
- **If a timer gets lost**, nothing ends that bet by itself. Anyone can call `settle` for it, and its player's page does so 10
  seconds after the end. If nobody does for a week, the stake goes back.
- **Timers can be used up.** The session runs only 1,000 of them for one app. Somebody with 50 accounts and about 1,000 XLM in open bets
  could use them all, and then other bets have no timer. The page settles its own player's bets then, and the bank's program settles all
  others about 10 seconds after their end, so a lost bet isn't left open. If that program is off, such a bet stays open and holds the
  bank's share until somebody settles it. After a week without that, the stake goes back even if the bet was lost.
- **Whoever sees the price first** has an edge. The session's price is a fraction of a second behind the exchange it comes from. For
  somebody who only looks at the board, up or down is even. A program that watches the exchange knows a little of what comes next. On
  Binance's prices of 24 to 26 December 2026, with a feed 200 ms behind and a press of 100 ms, up to 4 in
  100 of its bets would have come back. Of the others it would have been right in 56 to 59 of 100 if it bet on every move, in 63 to 67 on
  moves over 0.01%, and in 60 to 66 on moves over 0.03%, which are rare. Letting each bet start a second after the press takes most of
  that away. Do that where money is real. Here a bet starts at the newest price, because it's test money.
- **The bank** puts at most a tenth of what is free on one bet, and a quarter of all it has on the open bets of one side. A bet over
  that isn't taken. What was put into the bank stays there. After a run of losses it can be nearly empty for up to an hour.
- **Stellar** keeps what the operator signs. No player is in that record, and no other contract uses it yet.
- **What the contract on Stellar checks.** The hub takes no record that changes an old bet, lets a count fall, owes more than it holds, or
  has a bet from the future. For the others the contract asks a [price guard](../../site/docs/prices/index.html), which goes by Reflector,
  RedStone and Chainlink. If a new bet has a price more than 5% from the guard's, the contract leaves the record aside and keeps the last
  good one. That finds a broken feed, but not a price that is a few cents off, and that is enough to change who wins.
- **Why 5%.** Bitcoin moves, and the other oracles write late. By two years of Binance's prices, the guard would have been more than 5%
  off for a few minutes in all ([how we counted](../../evidence/guard-bound.txt)). Bets that ended over 5 minutes before aren't compared,
  as the guard knows only the price now. So an operator can get a false price past it by waiting, and then the number of compared bets
  stays behind the number of all.
- **If the guard has no price**, the record is taken over all the same, and its bets don't count as compared. Bets are paid on the
  session, so neither that nor a refusal holds up anybody's money, and the market can always come home. A local network has no such guard.
- **If the session is gone**, so are its open bets. Players [get their money from Stellar themselves](https://flyby.network/security/#money),
  about a day after asking, with the file that "Your money" saves. An open bet counts as its stake, and the last few minutes don't count.
- **The key** to a player's money is only in their browser. Logging in with the same account elsewhere doesn't bring it back.
- **Bets can't be changed.** Nobody can sell one or take it back.
- **Stellar hears of ended bets** about every 10 seconds, and then gets the ten that started last. If more end in between, the others never
  stand there one by one, but the counts include them. One bet's timer sends what is left after the last bets. If that timer gets lost,
  Stellar hears of them only after the next bet ends. If the market leaves the session, open bets still end and are paid there, but Stellar
  doesn't hear of those. The record that goes back to Stellar then can also miss a bet that was taken in the same block, in what the market
  holds and has set aside.

It's an unaudited prototype for test money.

## Run it

```sh
npm start -- --apps site,predict       # a session on Stellar testnet, the site, the page and the bank
npm test -w @flyby/predict             # the page and the bank
cd engine && cargo test -p predict     # the session contract
cd stellar && cargo test -p flyby-predict
node --test gateway/test/predict.test.ts   # all of it, on a local Stellar
```
