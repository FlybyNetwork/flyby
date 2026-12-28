# Up or down

Will Bitcoin be higher or lower in 12 seconds? Bets in test XLM, and the side that is right wins from the other as much as it put up
itself.

## Why it needs a session

- A bet is in within a moment, and our bot's answer on the other side mostly within a second. On Stellar each would wait about 5 seconds
  for a ledger, 10 in all, and bets are only open for 8.
- The contract reads the price of any second from the session's feed, and a timer ends each round. On Stellar, somebody would have to send
  a price every 12 seconds.

Stellar alone would do for longer rounds, from about half a minute on. A contract there could hold the stakes itself,
and nobody would have to trust an operator with them. Whoever sends the price would still have to be trusted.

## Why 12 seconds

| Seconds of a round | What happens |
| --- | --- |
| 0 to 8 | Bets on the next round are open. The last round's result shows after about 1.2 |
| 7 to 8 | A bet still counts, but our bot may be too late to cover it, and the button says so |
| 8 to 12 | Bets are closed, so nobody bets on a price they have seen: one can be up to 2.5 seconds old |

With 10 seconds, somebody who has just seen a result would have under 4 seconds left for a bet that our bot surely covers.

Shorter rounds also end where they started more often, and then every bet comes back. On Binance's prices from 25 September to 24
December 2026 that was 11 rounds in 100 at 10 seconds, 10 at 12 and 5 at 30. On the quietest day it was 45 in 100 at 12 seconds.

## Where things are

| Folder | What it is |
| --- | --- |
| `contract/` | The market, on a session: bets, rounds, results, payouts |
| `stellar/` | Its record on Stellar: counts, what the market holds and owes, and the last ten rounds with bets |
| `house/` | Our bot, which bets on the smaller side until both are equal, up to 200 XLM a round, rarely twice that if an answer comes late |
| `src/` | The page |

The [guide](../../site/docs/templates/predict/index.html) explains the contract, and `npm run new -- mygame --from predict` copies the app.

## Limits

- **The operator** brings the price, orders the calls, holds the money and runs the bot that bets against players. With real money that
  would be a conflict of interest. Some rounds are decided by a few cents, so a small change to the price can change who wins.
- **Stellar** keeps what the operator signs, and doesn't check it. No player or bet is in that record, and no other contract uses it yet.
- **If the session is gone**, so are the bets and balances on it. The record on Stellar can't pay anybody.
- **The key** to a player's money is only in their browser. Logging in with the same account elsewhere doesn't bring it back.
- **Storage.** The result of a round with bets stays on the session for good and takes 0.00125 storage tokens, about 1.25 KB of the
  engine's memory. With bets in every round that's 9 MB a day. `npm start` adds tokens every 20 minutes while there are fewer than 400. If
  nothing does, the 210 of a new market last for about 23 days. Then new bets fail, but rounds still end and pay.
- **Commits.** A round with bets is one commit, so up to five a minute. The operator pays for them, 0.00065 XLM for one on testnet on 27
  December 2026, with a smaller record.
- **Bets can't be changed.** Nobody can sell one or take it back, and betting on the other side only evens it out.
- **When bets go back:** a round with only one side, without a price for 30 seconds or with an unchanged price gives them back. So does one
  that nobody ends for almost a week, and one that isn't over when the market leaves the session.

It's an unaudited prototype for test money.

## Run it

```sh
npm start -- --apps site,predict       # a session on Stellar testnet, the site, the page and the bot
npm test -w @flyby/predict             # the page and the bot
cd engine && cargo test -p predict     # the session contract
cd stellar && cargo test -p flyby-predict
node --test gateway/test/predict.test.ts   # all of it, on a local Stellar
```
