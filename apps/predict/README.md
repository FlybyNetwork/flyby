# Up or down

Will Bitcoin be higher or lower in 30 seconds? Bets in test XLM, and the side that is right wins from the other as much as it put up
itself.

## Why it needs a session

- A bet is in within a moment, and our bot's answer on the other side mostly within a second. On Stellar each would wait about 5 seconds
  for a ledger, so bets would have to close about 15 seconds before a round, half its length. Here it's 4 seconds.
- The contract reads the price of any second from the session's feed, and a timer ends each round. On Stellar, somebody would have to send
  a price every 30 seconds.

Stellar alone would do for rounds of a few minutes, or if players could live with betting earlier. A contract there could hold the stakes
itself, and nobody would have to trust an operator with them. Whoever sends the price would still have to be trusted.

## Where things are

| Folder | What it is |
| --- | --- |
| `contract/` | The market, on a session: bets, rounds, results, payouts |
| `stellar/` | Its record on Stellar: counts, what the market holds and owes, and the last ten rounds with bets |
| `house/` | Our bot, which bets on the smaller side until both are equal, up to 200 XLM a round |
| `src/` | The page |

The [guide](../../site/docs/templates/predict/index.html) explains the contract, and `npm run new -- mygame --from predict` copies the app.

## Limits

- **The operator** brings the price, orders the calls, holds the money and runs the bot that bets against players. With real money that
  would be a conflict of interest. Some rounds are decided by a few cents, so a small change to the price can change who wins.
- **Stellar** keeps what the operator signs, and doesn't check it. No player or bet is in that record, and no other contract uses it yet.
- **If the session is gone**, so are the bets and balances on it. The record on Stellar can't pay anybody.
- **The key** to a player's money is only in their browser. Logging in with the same account elsewhere doesn't bring it back.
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
