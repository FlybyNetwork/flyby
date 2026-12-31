# Tapline

Tap a square on a live price chart. If the line touches it, you win. Test money only.

The contract works out the odds itself. It sets the full payout aside as a tap arrives. The first price seen at least 50 ms later
fixes the odds, and what is set aside is adjusted to them. A hash of the prices that decide it goes to Stellar.

## Where things are

| Folder | What it is |
| --- | --- |
| `contract/` | The market, on a Flyby session: stakes, odds, payouts, the pool |
| `stellar/` | Its contract on Stellar: takes over the totals and a hash of the prices, or refuses them |
| `keeper/` | Opens and closes columns, settles taps, has the market report to Stellar, and notes each hour what the pool took in and paid out |
| `src/` | The board (`main.ts`, `chart.ts`), the pages about odds and fair play, the practice round |
| `backtest/` | How the odds were fitted and tested on past prices |

Each board, Bitcoin and XLM, has a market and a contract of its own. Their addresses are new with each new market: the
running ones are on the [fair play page](https://tapline.trade/fair-play/#live).

## On Stellar and on the session

- **Session:** every tap, its odds, its result and its payout.
- **Stellar:** the test dollars themselves, held by Flyby's hub; each withdrawal; and about once a minute while people play, the
  totals of all settled taps with a hash of the prices.
- The contract also leaves totals aside that hold more than the hub has for all sessions. That can happen to true ones, if somebody took
  theirs out and was paid first. The next report puts it right.
- The hub takes no totals that owe more than the market holds, or fall. Such a report never
  lands, so the keeper and the page ask the contract there whether it would take the present ones.
- The contract takes reports with a gap in their prices, and doesn't say so.
- The contract leaves a report aside whose lowest or highest price is more than 10% from a
  [price guard's](../../site/docs/prices/index.html), which goes by Reflector, RedStone and Chainlink. That finds a broken feed, but not a
  price that is a little off. By two years of Binance's prices, XLM's true price would have been that far off for 5 to 10 minutes
  ([how we counted](../../evidence/guard-bound.txt)). Then the board takes a break. If the guard has no price, or the prices are over
  5 minutes old, the totals are taken over without this. `compared` says when it last had both.
- After a refusal the keeper opens no columns on that board until Stellar accepts some totals. Open taps are settled and paid. If Stellar
  is only silent, the board goes on. Totals that Stellar takes over as the record comes home don't end the pause. The next accepted report does.
  A report that reaches Stellar together with that record is refused as older and starts a pause, though Stellar has the newest totals.
  A page looks back about eleven hours for a refusal, so it doesn't tell of an older one if the keeper couldn't send new totals since.

## Run it

The first command starts a session on Stellar testnet, the site and Tapline. The next three test the page and the keeper, the market's contract, and
the one on Stellar. The last builds both contracts, after a change to either.

```sh
npm start -- --apps site,tapline
npm test -w @flyby/tapline
(cd engine && cargo test -p tapline)
(cd stellar && cargo test -p flyby-tapline)
npm run contracts -- tapline
```

These check one bet: its prices, their hash, and the transaction on Stellar that has it. The column, the row and its height are in the address of
the page that a result in the board's History opens. The first is for your own session, while it runs. The second is for the public one, with `app`
from https://tapline.trade/market.json.

```sh
node apps/tapline/keeper/check.ts <column> <row> <height>
node apps/tapline/keeper/check.ts <column> <row> <height> btc https://session.flyby.network <app>
```

This tries the board in Chrome on a built page, with a running session: practice points through Back and Forward, a refusal beside a
late price, and XLM's board opening after Bitcoin's. It needs `playwright-core`, which `PLAYWRIGHT=<a package.json beside it>` finds if it is installed elsewhere.

```sh
(cd apps/tapline && VITE_GATEWAY=http://localhost:5468/live npx vite build --outDir /tmp/board)
DIST=/tmp/board node apps/tapline/boards.check.mjs
```

## Limits

One operator runs the session and posts the prices. Read
[fair play](https://tapline.trade/fair-play/) and [odds](https://tapline.trade/odds/).

- **The odds are about even, on purpose, as this is testnet.** Blind taps got back 102.3 of every 100 staked on
  [26 days of Bitcoin's prices](../../evidence/odds-bitcoin-testnet.txt), and 96.8 on 369 days of one exchange's.
- **Bitcoin's odds can be beaten.** A program that we trained on past prices got back 107.3 for every 100 staked on the 36 of 100 squares it
  picked, over [369 days](../../evidence/odds-bitcoin-program-testnet.txt), counted with squares above 100x, which the board doesn't
  sell. With the tighter odds, `TIGHTER` in `src/market.ts`, it was as
  much on [5 of 100](../../evidence/odds-bitcoin-program.txt). Those kept about 20 of every 100 from blind taps on
  [the 26 days](../../evidence/odds-bitcoin-replay.txt). Real money needs tighter limits for each player too, and a brake that lasts a day.
- **XLM's odds are for test money.** Blind taps got back 103.5 of every 100, give or take 4, on the [12 hours of its
  price](../../evidence/odds-xlm-testnet.txt) that we also chose them on. That price is also cheaper to push, by [our count](../../evidence/push.txt).
- **What waits is decided late only if the feed still knows its price.** The feed keeps its last 4,096, which is 40 seconds at the least. At the
  most that ours posts, that's about seven minutes. A tap that nobody had decided by then counts at 1x: a hit pays its stake back, and a miss
  loses it. Before that it matters only if the odds rose: how much more the tap
  pays then depends on the room its column has left. It's nothing if the tap is decided two seconds after it came or later, or once its column
  has started. Otherwise a player could wait for the touch and choose which of their taps gets it. The keeper asks as soon as the price is there, the player's page after 0.8 seconds, and anyone else may ask too.
- **A tap can't hold out for its odds.** The contract refuses one that asks for more than 80% of the odds it comes at, so its player's
  limit always holds, except for a tap whose price the feed has forgotten: that one counts at 1x. In our
  test a player who could ask for all of them got back more than they staked, by counting mainly when the odds rose. So the board offers
  no slippage of 20% or less. With 20% any fall on the way was enough, and 3 of 10 taps came back
  [in our test](../../evidence/odds-bitcoin-testnet.txt).
- **A column stays open while a tap on it isn't decided,** for up to an hour. Until then the pool can't use what is set aside for it.
- **Right after a lost connection the page can show a square as touched that wasn't,** if the price moved unheard just before a column's
  edge. The contract goes by its own prices, so no real bet is paid wrongly, but a practice square can win that way.
- **The contract needs a price feed that has `seen_since`.** A session opened before that was added needs to be opened anew. If an
  earlier version made the market, only that one can settle its bets, so end the session with it first. Otherwise `npm start` and the keeper
  refuse, and change nothing.
- **A market keeps the numbers it was made with.** After an update with other settings the keeper names the ones that differ. They come with a
  new market.
- **If the computer's clock is set back, taps wait.** The time of the blocks stands still until the clock has caught up, and so does a tap
  that waits for its price. After that it counts at a new price, or its stake goes back.
- **If the computer's clock was wrong,** the income page can be wrong too, also for a time after the clock is right again.
- **Both prices** are made from eleven exchanges, five of them with spot and futures, without the two highest and two lowest. Someone who
  pushes many at once can still move them. For XLM that's cheap: in our count it costs about $14 to move it by 0.027% for a moment, three
  of its smallest rows, with about $12,400 at hand ([output](../../evidence/push.txt)). That's enough to touch a square.
  A push can win what a column sets aside for one side of the price, and for both sides if the price also goes there and back:
  $5,000 a column at the most on Bitcoin, and $4,000 on XLM.
- **A long gap in the prices costs the pool, on average.** If more than two of a column's five seconds have no price, untouched stakes come back, and
  squares touched before are still paid.
- **The total held** that goes to Stellar is all the test dollars the market has. Those sent straight to its address count too, though they
  aren't in the pool and nobody can take them out.
