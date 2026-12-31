# Exchange

An order book for test XLM and TESTUSD, a dollar we made up. One contract on a session holds the book and matches the orders.

From a home, an offer took 65 and 69 ms to place and 68 ms to cancel: medians of 20 on our public session, on 28 and 30 December 2026, from before the
call was signed until its result was known. [Every transaction](../../evidence/offers.txt), and [the script](../../evidence/offers.ts), which
sends the same offers to Stellar's own order book too.

## What the session adds

- Whoever keeps offers in a book has to take them back when the price moves, or somebody trades on the old ones. Here a cancelled offer is
  gone as soon as a block has taken the call.
- An offer costs nothing to place or cancel, and the page signs it without asking.
- Say you move your offers four times a second. On Stellar 1 in 20 of those moves can take effect before the next one, and in a session all of
  them can, while few others trade.
- What that's worth to a market maker depends on how close to the price it quotes. [In our model](https://flyby.network/use/exchange/#how-often) of
  two days of XLM's prices, those moves saved it money at 0.02% from the price and further out, against takers who are only as quick as the
  maker. At 0.005% and 0.01% they could cost more or less.

Stellar's own order book is the better one for real money: validators check each trade, and nobody holds yours for you.

## Where things are

| Folder | What it is |
| --- | --- |
| `contract/` | The book, on a session: orders, matching, and the numbers that go to Stellar |
| `stellar/` | Its record on Stellar, which other contracts read with `market()` |
| `maker/` | Our market maker, and the program that saves the record |
| `src/` | The page |

A friend's market maker that runs our program is marked as that once `friends.json` has its account on the session, as in `["4vJ9..."]`: a list
of addresses in base58. Each build of the page takes the list from `apps/exchange/data/friends.json`, or from `public/` if that can't be used.
Open pages read the served one, `dist/exchange/friends.json`, about every 15 seconds. On a new book the friend's market maker starts in a new folder with
a new key, so put its new account in the list then.

## Join the book

Our market maker calls the contract like anybody else, and it can quote on a book that isn't its own. This starts yours beside ours, after
`npm install`. In what the first command prints, `app` is the book's address, a new one with each session. Put it into the second:

```sh
curl -s https://exchange.flyby.network/market.json
npm run maker -w @flyby/exchange -- --dir data/mine --gateway https://session.flyby.network --app <address>
```

- It gets test money from the faucets by itself. Its keys and progress are in `apps/exchange/data/mine`. Two makers can't
  share a folder.
- Once a day's trades have lost 5% of its funds, it stops until the next day. That is 5% of what it had as it began that day or, if it has
  asked for test money since, after the last fetch, also one that brought nothing. So a fetch after a loss can raise that limit.
- It lets the book's contract take its tokens. So give it only the address of a book whose code you trust.
- Put your own numbers in `settings.json` there. `DEFAULTS` in `maker/quotes.ts` lists them, and how it sets its prices is in the same file. With
  one or two `levels` its bids almost never keep the sum that the last ones had when the price moves, and with only a few hundred XLM they often
  don't. With three they keep it on about four of five moves at $1. More of its calls move tokens then.
- It doesn't start with a value outside its range, and says which one. No new offer asks less than the price the maker last read. One that is
  open already may stay for a few seconds while the price moves.
- Ctrl-C takes its offers out of the book, which can go on for up to 20 seconds after npm has ended.

A program that's all your own needs `place`, `cancel` and `depth` from `src/exchange.ts`. `maker/play.ts` is a short example. It makes random trades,
so use it on your own session.

## Many at once

Each block of the session takes one call that changes the book. One such call can take back all of an account's offers and place up to 16 new ones.

- **Turns:** when several calls wait for the book, the engine's code gives the block to the one that finishes first. The others have to be sent
  again, which the SDK's `run` does.
- **Calls a second:** on a PC, sending straight to the engine and waiting for each answer, one maker alone got
  [66 calls a second](../../evidence/book-rate.txt) on a quick disk, each with all 16 offers. With 10 people who each moved an offer without a pause, 72 ran a
  second, 1 to 3 of them the maker's, whose every call moved tokens. When the PC's disk was slower,
  [44 ran in all](../../evidence/book-long.txt).
- **Waits:** with those 10 people, on the quick disk a call took 86 to 93 ms at the median, and 221 to 266 ms for the maker.
- **Our market maker's calls** usually move no tokens. While the disk got slower, it got
  [16 to 18 a second, of 44 to 61 in all](../../evidence/book-rule.txt).
- **Better odds:** a call that moves no tokens is usually done sooner. A maker who placed the same offers again got
  [23 to 31 of 100 calls](../../evidence/book-share.txt). The contract holds the dollars of your bids (price times amount) and the coins of
  your asks. A call that doesn't trade usually moves tokens only if one of these two sums changes.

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

- **The operator** orders the calls, so it could act before you or hold your order back. Stellar holds the tokens, and a withdrawal needs the
  operator's signature. On our public session three of the four members of its [council](https://flyby.network/docs/council/) have to sign too.
  Two of the four are ours. Nearly every offer is from market makers that we or friends run.
- **If the operator goes silent**, users [get their money from Stellar themselves](https://flyby.network/security/#money), about a day after
  asking, with the file that "Your money" saves. The money in their offers counts too. The last few minutes' trades don't.
- **The record** is the operator's word. Small trades between two accounts can set its prices and volume. Nothing on Stellar uses it yet, and each
  session starts a new one at a new address. A trade in the very block of a save is missing on Stellar until the next save, about a minute.
- **The book** keeps 32 offers a side and 16 for each account. When a side is full, the offer that is smallest for its distance from the feed's price
  goes, and its owner gets the money back. An account that has more than 8 offers on that side loses one of its own instead, but someone with a
  lot of test money and several accounts can still push others' offers out, and then cancel. [One call in a block](#many-at-once) can change the
  book, so someone who sends very many can hold up everyone's.
- **TESTUSD** is our own test token. It can be withdrawn to Stellar and added again.
- **The key** to somebody's money is only in their browser. Logging in with the same account elsewhere doesn't bring it back.
- The contract can also end an offer at a set time, or replace all offers of an account in one call. The page doesn't use either.

It's an unaudited prototype for test money.

## Run it

The first command starts a session on Stellar testnet, the site, the page and the market maker. The others test the page and the market maker, the
session contract, the Stellar contract, and all of it on a local Stellar.

```sh
npm start -- --apps site,exchange
npm test -w @flyby/exchange
(cd engine && cargo test -p exchange)
(cd stellar && cargo test -p flyby-exchange)
node --test gateway/test/exchange.test.ts
```
