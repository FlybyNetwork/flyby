# Exchange

An order book for test XLM and TESTUSD, a dollar we made up. One contract on a session holds the book and matches the orders.

| The same offer, 20 times | Exchange | Stellar's own order book |
| --- | --- | --- |
| Placed | 66 ms | 4.1 s |
| Cancelled | 65 ms | 3.5 s |

Medians from a home on 28 December 2026, from before the call was signed until its result was known. On our public session and on Stellar's
test network, in turn. Those to Stellar were sent at random moments between two ledgers. [Every transaction](../../evidence/offers.txt), and [the script](../../evidence/offers.ts).

## Why it needs a session

- Whoever keeps offers in a book has to take them back when the price moves, or somebody trades on the old ones. On Stellar that waits for the
  next ledger.
- An offer costs nothing to place or cancel, and the page signs it without asking.

Stellar's own order book is the better one for real money: validators check each trade, and nobody holds yours for you.

## Where things are

| Folder | What it is |
| --- | --- |
| `contract/` | The book, on a session: orders, matching, and the numbers that go to Stellar |
| `stellar/` | Its record on Stellar, which other contracts read with `market()` |
| `maker/` | Our market maker, and the program that saves the record |
| `src/` | The page |

## Join the book

Our market maker calls the contract like anybody else, and it can quote on a book that isn't its own. This starts yours beside ours, after
`npm install`:

```sh
curl -s https://exchange.flyby.network/market.json      # "app" is the book's address, a new one with each session
npm run maker -w @flyby/exchange -- --dir data/mine --gateway https://session.flyby.network --app <address>
```

- It gets test money from the faucets by itself. Its keys and progress are in `apps/exchange/data/mine`. Two makers can't
  share a folder.
- Put your own numbers in `settings.json` there. `DEFAULTS` in `maker/quotes.ts` lists them, and how it sets its prices is in the same file.
- Ctrl-C takes its offers out of the book, which can go on for up to 20 seconds after npm has ended.

A program that's all your own needs `place`, `cancel` and `depth` from `src/exchange.ts`. `maker/play.ts` is a short example. It makes random trades,
so use it on your own session.

## Build a market

`npm start -- --apps exchange` starts a session on Stellar's test network with a book of your own, its page on <http://localhost:5175> and the
market maker. The contract takes any two tokens of a session that have 7 decimals. For another pair, change:

1. `src/market.ts`: the size of a lot, the smallest order and the price feed. A lot has to divide 10,000,000.
2. The token symbols in `src/trader.ts` and `maker/maker.ts`. Both [tokens](../../site/docs/tokens/index.html) and
   the [feed](../../site/docs/prices/index.html) have to be on the session.
3. `STOCK` in `maker/quotes.ts` and `restock` in `maker/maker.ts`, which fetch test XLM and TESTUSD from our faucets.
4. The names of the coins in `index.html`, `about/index.html`, `src/main.ts` and `src/amount.ts`.

After a change to `contract/`, run `npm run contracts -- exchange`.

## Limits

- **The operator** orders the calls, holds the money and signs every cash-out. It could act before you or hold your order back. The market maker is
  ours too, and nearly every offer is from it.
- **If the operator goes silent**, balances and offers on the session are stuck. The record on Stellar has only totals, so it can't pay anybody.
- **The record** is the operator's word. Small trades between two accounts can set its prices and volume. Nothing on Stellar uses it yet, and each
  session starts a new one at a new address.
- **The book** keeps 32 offers a side and 16 for each account. When a side is full, the offer that is smallest for its distance from the best price
  goes, and its owner gets the money back.
- **TESTUSD** is our own test token. It can be cashed out to Stellar, but not deposited again.
- **The key** to somebody's money is only in their browser. Logging in with the same account elsewhere doesn't bring it back.
- The contract can also end an offer at a set time, or replace all offers of an account in one call. The page doesn't use either.

It's an unaudited prototype for test money.

## Run it

```sh
npm start -- --apps site,exchange       # a session on Stellar testnet, the site, the page and the market maker
npm test -w @flyby/exchange             # the page and the market maker
cd engine && cargo test -p exchange     # the session contract
cd stellar && cargo test -p flyby-exchange
node --test gateway/test/exchange.test.ts   # all of it, on a local Stellar
```
