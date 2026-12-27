# Flyby

**Run a Stellar contract's state at the speed of a tap, then settle it back on Stellar.**

Stellar closes a ledger about every five seconds. That is fine for payments and
too slow for a game, a live market or anything you touch. With Flyby, a contract
hands a piece of its state to a *session*: a fast chain running
[Thruput](https://github.com/thruputchain) contracts. The state changes there with
every tap, is committed to Stellar when the app asks, and goes
home when the app is done. Stellar stays the record's owner throughout. A call was signed, run and
confirmed in 15 ms at the median on our server while it ran all our apps, with [our patches to the engine](#the-quicker-engine).
In a fresh session it takes 12 ms, and 20 with the release that `npm start` installs. A tap from a home 47 ms away, there and back, took 76 ms
([how we measured](#on-stellar-testnet)).

Your app is two Rust contracts. The one on Stellar is a normal Soroban contract that owns the
record. The one on the session is written with Thruput's SDK and holds the fast rules. Soroban
code does not run on a session.

A commit can call a Stellar contract in the same transaction, a council can check each block before
Stellar takes it, and an app can take its record home without the operator.

- **For developers** whose Stellar app needs to react at the speed of a tap.
- **Open ended.** A record is just bytes. Flyby knows nothing about the apps on
  it; ordinary Thruput contracts run on a session unchanged.
- **Tapline**, a tap-trading game in `apps/tapline`, is the reference app. Its contract
  and page use only what every other app can use. When a session is nearly full, only cash-outs and the ways out
  that its operator lists still pass, and the public session lists those of our own apps.
- **Overgrow**, a garden game for eight in `apps/overgrow`, holds no money at all.
  Its garden grows on a timer and random values, and the top 20 players are
  written to Stellar after every round won. Computer players can get into it too.
- **Exchange**, an order book in `apps/exchange`, trades XLM against a test dollar.
  Its contract always holds what the open offers promise. A market maker quotes
  both sides around the XLM/USD feed, and the page says how much of the trading is its own.
- **Holdfast**, a first-person shooter for eight in `apps/holdfast`. The contract checks every
  step and decides every shot. Its page is not in this repository; see
  [Credits](#credits).
- **Roulette**, one table for everyone in `apps/roulette`, is played in test dollars. Its number comes from a
  verifiable random value that is asked for once bets are closed. The operator sees it first. It could hold it back:
  then, after two minutes, every bet can be taken back. It could also steer it, with a last bet of its own. Labelled computer players keep you company. No outsider
  has audited it.
- **Oracle**, in `apps/oracle`, commits the session's prices to Stellar when one moves 0.1%,
  or about every 45 seconds. Any Stellar contract can read them through the SEP-40 interface.
  `/prices/` on the session's page draws both prices side by side.

## How to run

You need Node 22.18 or newer and Rust. One command starts a session on Stellar
testnet, with its page and ten apps:

```sh
npm start
```

The first run installs the session engine, which takes a few minutes. A built-in
faucet pays for everything; no wallet is needed, though the page, Tapline and the
exchange take one, and the last two a passkey. It needs ports 5171 to 5179, 5181, 5182, 8787
and 8788 free. `npm start -- --apps site,dice` starts only those two pages. What `npm audit`
reports all comes with the wallet kit that these pages use.

Start at <http://localhost:5172>. It flies a counter from Stellar to the session
and back, with a link to each transaction. Tapline is at <http://localhost:5173>:
tap a square, and the faucet's test dollars come with it. Squares go on sale after the
first minute of prices. Overgrow is at <http://localhost:5174>; labelled computer
players keep you company until enough people join. Holdfast's arena opens too, but its page and
its computer players are [not in this repository](#credits). Exchange is at
<http://localhost:5175>: press "Trade with test money", then tap a price. Roulette is at <http://localhost:5182>.
Five smaller apps are templates for your own: dice at <http://localhost:5176>, a sealed-bid
auction at <http://localhost:5177>, up or down at <http://localhost:5178>, a budget for a
program at <http://localhost:5179>, and pay by the second at <http://localhost:5171>.

With the session running, this takes one record and one token all the way through
and prints each transaction on Stellar:

```sh
npm run example
```

No Rust? `docker compose up` does the same in a container.

`npm start -- --network local` uses a private Stellar network in Docker instead.
`npm start -- --hub C…` joins a hub that is already on the network.
`live/compose.yaml` serves it all to the public over HTTPS, under names of your own.

### The quicker engine

`npm start` installs Thruput's own release, and everything works on it. Much of its
work for a block is the same for one call as for thousands, though, and a session makes a block
for a few calls. [`fast-engine`](fast-engine) has patches that make those cheaper, for Linux on x86-64.
What each one does, and where it matters what it means for a power cut, stands at its top. Docker builds it on
any machine, but only Linux runs it:

```sh
docker build --platform linux/amd64 --output type=local,dest=.engine fast-engine
FLYBY_ENGINE=.engine npm start
```

For `live/compose.yaml` build it first too, and set `FLYBY_ENGINE=/flyby/.engine`.

## What you can build with

| | |
|---|---|
| Hand over, commit, hand back | Any record of up to 4 KB, from any Stellar contract |
| Actions | Call a Stellar contract in the same transaction as a commit |
| Tokens | Deposit on Stellar, move at session speed, cash out to any address |
| Timers | Have your contract called every 50 ms or slower |
| Random values | A verifiable random function: one possible value for each request, with a proof |
| Price feeds | BTC/USD, posted as often as every block, XLM/USD, at least once a second, and any other pair with `--feed` |
| A council | Others run every block again, and Stellar wants their signatures too |
| Several regions | An app can run in a session in each, and `pickRegion` finds a player the one that answers fastest |
| Faucet, calls and live events | Over HTTP, from a browser or a server |
| Way out | If the operator goes quiet, the app's contract can take its record back, about an hour after asking |

A Stellar contract hands a record over with one call and takes it back in one
function:

```rust
hub.delegate(&app, &key, &state, &operator, &engine_app, &data);

pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) { /* it is yours again */ }
```

The contract on the session receives it, changes it, and calls `commit` or
`release`.

### Start your own

```sh
npm run new -- garden              # makes apps/garden: both contracts, their deployment and a page
npm run contracts -- garden        # builds the contracts, and again after you change them
npm run dev -w @flyby/garden       # with `npm start` running: deploys them and opens the page on port 5180
```

It starts out as a working counter, which is yours to change, or as something closer to
your idea: add `--from dice`, `--from auction`, `--from predict`, `--from budget`
or `--from stream` to the first line. Each comes with tests;
`/docs/templates/` explains them. For the counter, `/docs/first-app/` on the
session's page goes through it step by step. Building contracts needs
the [`stellar` command-line tool](https://developers.stellar.org/docs/tools/cli), version 30 or newer (`brew install stellar-cli`),
and `rustup target add wasm32v1-none`. If an older `stellar` is in the way, `cargo install stellar-cli --locked --root .tools`
takes 10 to 15 minutes and is used first; `npm start` has installed the rest. For a client without a page, see `examples/counter.ts`.

## If you have an hour

1. `stellar/hub/src/lib.rs`: what Stellar enforces. Its top lists what an operator can never do.
2. `stellar/counter` and `engine/counter`: the smallest app, both halves.
3. `engine/port`, then `gateway/src/sent.ts`, `bridge.ts` and `stellar.ts`: the way of a commit.
4. `gateway/src/member.ts`: what a council member checks before it signs.
5. `gateway/test/crash.test.ts` kills the gateway five times, twice with its engine, while a scripted player uses them, and counts every
   token after. `gateway/test/council.test.ts` has an operator that lies.

## How it works

```
 Stellar                    gateway                   session (fast blocks)  
┌──────────────┐  arrivals  ┌─────────┐  receive      ┌──────────────┐
│ your contract│──► hub ───►│ bridge  │──────────────►│ port ──► your│
│              │◄── hub ◄───│         │◄──────────────│ port ◄── app │
└──────────────┘  signed    └─────────┘  commits      └──────────────┘
                  commits
```

A session is one engine, run by one operator. It aims for a block every
10 ms while people use it. With our engine a call does not wait for the next one: it gets a
block at once, at least 2 ms after the last. A council has to run every block. While its members keep up the
pace is the same, and the session waits for them when they do not.

Why not a server of your own that signs its results? Here the rules are public contracts, and players
sign their calls. Anyone can fetch the blocks, [run them again](site/docs/reference/http/index.html) on an
engine of their own and compare. An operator cannot touch another's records or tokens, and if it goes
silent, your contract can take its record back, about an hour after asking.

- **The hub** (`stellar/hub`) holds delegated records and deposited tokens. It
  accepts only commits signed by the record's operator, in order, once each.
- **The port** (`engine/port`) is its other half on the session.
- **The gateway** (`gateway`) runs the engine, carries both directions, and serves
  apps. It can stop and restart at any point without losing or repeating a record, a
  deposit or an action.
  Every block is kept on disk, so five seconds after the last call our engine makes only
  about ten a second and those that new prices need, and five minutes after it 2. A look at a page that shows the height counts
  for those five seconds only.
- **The SDK** is three small libraries: `stellar/sdk` and `engine/sdk` for
  contracts, `sdk` for TypeScript.
- **The page** (`site`) reads the hub's events from a Stellar node, not from the gateway.

## On Stellar testnet

These are from sessions on 22 and 23 December 2026, with an earlier version of the hub.

| What | Transaction |
|---|---|
| A record is handed over | [7f4fed56…](https://testnet.steexp.com/tx/7f4fed56ecc9507e77fa9440b87bbff1365f4ef17802cb765b66222b6052f693) |
| Its new state is committed, and an action runs | [8cf94b90…](https://testnet.steexp.com/tx/8cf94b901328a33628053332931025514c737a10249d17c93581f34bc96e3590) |
| It goes home | [8d047848…](https://testnet.steexp.com/tx/8d0478482fa7a7df8268d3540eea854ff2de11e134b450509ccb2475c9333e75) |
| 50 XLM is deposited | [15bc8653…](https://testnet.steexp.com/tx/15bc86539caa4c2469c36530eb72cf4cddf56a29abf9eb35c9404e6f4cf73076) |
| 20 XLM is cashed out to someone else | [beea81ef…](https://testnet.steexp.com/tx/beea81ef23ae24f5a0c1553db58bc9f5260b194a21ef013ddc7d5478ba719469) |
| A round of Overgrow is won (another session) | [942948b0…](https://testnet.steexp.com/tx/942948b0d4d98bd446d12c3e2107d2b88a16c2e948a4198ed95155b07c702447) |

Hub: [`CDD427BK…HGXI`](https://testnet.steexp.com/contract/CDD427BKSTWLHQEQ3UNRNBP2JNIP7UAWEYOEOKPB2A3F642LHZHRHGXI).
Every fresh session deploys a hub of its own; `--hub` joins an existing one.

Signing a call that adds one to a counter, to seeing it confirmed, took 15 ms at the median in the session
that runs all our apps, on our engine, with the player on the same server. Far away it takes at least one trip there and
back longer: 33 taps on Tapline from a home 47 ms away, there and back, took 76 ms at the median and 158 ms at worst.

A fresh session is a little faster. These are medians, with the 95th percentile in brackets, for players who
call again as soon as they can. Measured on 27 December 2026 on 8 cores of an AMD EPYC (Genoa), three rounds of
each engine by turns, with 1,000, 100 and 60 calls
from each player: 108,000 in all. Ours answered all of them. The release left six
unanswered in one round with 200 players, so its last row is from the other two.

| Players | [Our engine](#the-quicker-engine) | Thruput's release |
| --- | --- | --- |
| 1 | 12 ms (16) | 20 ms (25) |
| 50 | 40 ms (67), 1,070 calls a second | 62 ms (89), 750 calls a second |
| 200 | 134 ms (185), 1,300 calls a second | 157 ms (225), 930 calls a second |

To time a session of your own, stop `npm start`, which has installed the engine, and run these in two terminals. For our engine, name its whole path: `FLYBY_ENGINE=$PWD/.engine` before the first.

```sh
npm start --workspace gateway -- --network testnet --behind-proxy
node gateway/scripts/crowd.ts http://127.0.0.1:8787 200 60 6   # players, calls each, programs that make them
```

## What to trust, and what is unfinished

This is a prototype on testnet. It has not been audited.
Not built: private sessions, one session across several regions, disputes.
The site has the same in fewer words, at `/security/` and `/docs/council/`.

### Trust

- **You trust the operator, unless the session has a council.** Each session has one
  operator. It orders the calls and signs the commits, and Stellar does not check its
  work: there are no fraud proofs. A bad operator could commit a wrong state or pay
  out wrongly what was deposited with it. It cannot touch another operator's records
  or tokens.
- **Keys are for good.** An operator's keys, and its council's, cannot be replaced or revoked. Without a
  council, whoever steals them can take all that was deposited. If they or the session's disk are lost,
  deposits stay in the hub.
- **The operator sets the session's clock**, which can be late, and can send a record home unasked.
- **A council** runs every block again and signs only what comes out the same, and the
  hub then takes nothing the operator signs alone (`npm start -- --council 2` runs one
  beside it). Its members are only worth something if different people run them. The
  ones we run are all ours. There are no stakes and no disputes. It does not judge prices, so a false one
  that moves money would be signed, and it cannot make an operator answer. A member that was off for more
  than about seven days can sign nothing new, and cannot be replaced.
- **The way out covers records, not tokens.** A silent operator costs an app what
  happened since the last commit. Deposits need the operator's signature to leave.
- **Random values** come from a verifiable random function, on Ristretto255 in the manner of
  RFC 9381. The operator's key is fixed when the session begins, so each request has one
  possible value, which the contract takes only with a proof. Nobody can pick it, and with a
  seed from the player nobody knows it before it is asked for. The operator does learn it
  first, and could drop a call whose value it does not like, or not answer. An app has to
  give each player a tag of their own, or it could also move the count first. It can also tell
  which seeds of its own would win, so it must not play for money itself. Others can read a
  value shortly before it is delivered, so take no more bets once you have asked for one.
  Our code for this has had no outside audit.
- **Prices** are posted by the operator. BTC/USD is Binance's public
  BTC/USDT mid price, and XLM/USD the average of five exchanges that agree, with a USDT
  counted as a dollar. The gateway stops
  posting one while [Stellar Index](https://stellarindex.io), a price service of ours that
  averages many exchanges, is over 1% away. If Stellar Index is silent, only the looser check that
  follows is left, and with neither nothing is posted. Either stops while it
  is over 10% from [Reflector](https://reflector.network), an oracle on Stellar that is up to a few minutes
  behind; the check is skipped while that has no price from the last 15 minutes.

The rest is for who builds on it or runs one.

<details>
<summary><b>What your app has to allow for</b>: sizes, refusals, actions, timers</summary>

- **Your app is two contracts**, one for each chain.
- **Sizes:** a record is up to 4 KB, the data sent along with it up to 768 bytes.
- **A refusal parts what was sent together.** If Stellar refuses a commit and its
  actions as one, the state goes first and the actions follow. If it refuses one of
  several records changed together, the others land without it, with their actions. A
  record whose contract refuses to take it back is tried again, never more than ten
  minutes apart, and holds up no other. Its actions wait for it.
- **An action runs once, or not at all.** An app's actions carry rising numbers and
  the hub runs each number once, in order. One is dropped if Stellar cannot run it by
  itself, if your contract refuses it, if too many wait (see below), if a later one ran
  while it waited for its record, if its record was taken back while a commit of it
  waited, or if the app's last one has left before it is sent. Keep nothing only in an
  action.
- **When an app outruns Stellar**, records it changed together may reach Stellar
  apart once 200 of its transactions wait, and new actions are dropped once 1,000
  transactions with actions do. A megabyte waiting has the same
  effect, or an equal share of 16 MB when more than 16 apps have over 16 KB waiting.
- **Anyone can use an operator.** It pays the Stellar fees of every app that hands it a
  record, up to 1 XLM a transaction, and cannot turn one away. Its deposit cap is for all
  players together, so one of them can fill it. With real money it needs a list of apps, or a price.
- **One transaction a ledger.** An operator's commits, for all apps together, share
  one Stellar account. A busy app's commits are joined, so newer state replaces
  older before it is sent; numbers may be skipped, never repeated. Apps take turns, and
  every other turn is for those with a record on its way home. With more than about 350
  of those at once, one asked for may still be waiting when the hour is up and its app
  can take it back, at its last committed state.
- **Cash-outs go one a ledger**, by turns the longest waiting and the largest of each
  token. One that Stellar refuses is tried again, never more than ten minutes apart, but
  gets one turn in ten while others wait. The operator pays the fee, and there is no
  smallest amount, so with real money a session needs a fee on them.
- **An app that gives no answer** for a record within nine seconds gets that one and
  those behind it sent home. Other apps' records do not wait for it.
- **A timer or random value your app keeps refusing** is given up: a timer after ten
  refusals in a row, about a minute, and a random value after a thousand, about a
  week. The timer still reads as set, so set it again rather than checking for it.
  One app can have 1,000 of the two waiting. More are dropped and not picked up later, so
  the templates let anyone do by hand what a timer should have done. All apps together can
  have 20,000. Past that, contracts that no record ever came to from Stellar lose theirs
  first, then the app with the most loses its newest. Moving a record costs one Stellar
  transaction, so someone who pays for hundreds can still crowd others out. A dropped
  random request cannot be answered by anyone else, and its tag stays taken.

</details>

<details>
<summary><b>Running a session</b>: disk, restarts, fees, ending one</summary>

- **It stops for good when it is full.** So with less than 2 GB of disk left, or on Linux
  with 55% of the engine's memory in use, it takes only cash-outs and the calls that bring
  money out of the apps its operator lists: `/status` tells both. It takes ten of those a
  second from everyone together, so someone with twenty addresses can use them all up.
- **History is never trimmed.** Every engine block stays on disk, about 12 KB each:
  some 2 GB a day while idle and 4 GB an hour in use. Each call adds about 6 KB, so 100
  calls a second take 2 GB an hour more. A restart reads it all back, 5
  to 7 seconds per 40,000 blocks, however many calls are in them. Within three days of full speed that passes the hour in
  which users can take their records home, so start a new session before then. The first
  restart after busy play also indexes the last of it again: after an hour of a full arena that took
  43 seconds more, 89 in all. Each block is two small files, so keep them on a filesystem that packs
  those: XFS made with `mkfs.xfs -b size=1024` took 3 KB a block for them where its usual 4 KB
  units took 8, at the same speed.
  `/status` says how many GB are left, and the gateway warns in its log below 10.
- **The stock engine clears its memory too late.** What was written over stays there until
  nine tenths are in use, by when the session takes only cash-outs. Restart that one before
  35%. Ours (`fast-engine`) clears it each time another tenth has filled up.
- **A new session starts empty.** When an operator stops one for good, its records can
  be taken home after an hour, if their app's contract asks for it. All here do
  but the auction, which could pay a seller twice. Tokens can only be cashed out while it
  runs. Start it with `--closing` first, which ends deposits, and tell your
  users to cash out. What they leave stays in the hub.
- **The operator pays Stellar's fees**, for storage too, from accounts that
  refill themselves on testnet. A call that would cost over 1 XLM is refused. Apps
  are not charged, so one that means harm can still spend up to that each ledger.
- **Stellar keeps events for about seven days.** A session that was off for
  longer does not start again, as it cannot know what it missed. Its records can be taken
  home, but what was deposited stays in the hub.

</details>

<details>
<summary><b>The apps</b>: how Tapline's odds and Exchange can lose, and other limits</summary>

- **Tapline is for test money.** Its odds leave the pool little: fitted on up to two years of
  real prices and judged on the quarter after, six times over, they kept 4.3% of blind taps, from
  2.1% to 6.6% by quarter. In the week Bitcoin fell from $59,000 to $43,000 the pool lost 4.9%
  of what was staked. That can empty a pool: 40,000 with 24 taps each half minute was down a
  fifth in one of ten spells of 13 weeks, and to a tenth of its money in the worst.
  A player who kept to pairs of clues that had paid before lost 2.4% in the nine months after,
  and came out even over the year and a half before, when those with the second of the minute paid about 2%. A program that learnt from months
  of prices gained 4.6% on an eighth of the squares, and 10% on its best 3%. The odds in the
  contract are fitted on the last two years, those quarters included. Bitcoin's habits within a
  minute change over the years, so fit the odds again every few months. Nothing is sold in the
  first minute of an hour or half hour, nor as US shares start or stop trading, when Bitcoin
  jumps by the clock. See `apps/tapline/backtest`.
- **Tapline's XLM board uses odds fitted on Bitcoin.** No record of XLM's price is long and fine enough to
  fit any on. So each square there is asked three tenths more, and none is sold in the six seconds before it starts:
  a market sets both for itself when it is made. `apps/tapline/backtest/replay.ts` plays the odds against a recorded
  price. On the eight hours there are, players got back 88 of every 100 staked.
- **A player who sees prices before Tapline's board does can beat it.** Its odds come from the
  feed, which is always a little behind Binance. A brake bounds the loss: no new column
  opens while the pool is down more than a tenth of what it has free, over this clock hour
  and the one before. The up to eight columns already open can still lose what they have
  set aside, about a third of the pool at most.
- **A second without a price holds no touch on Tapline**, for any tap. A column with
  fewer than three seconds of prices is void: all its stakes go back, winners' too.
- **Exchange is for test money.** Its dollar, TESTUSD, comes from the faucet and is
  worth nothing. Offers trade by best price, then age, up to 32 a side. Past
  that, the one that promises the least goes, and its tokens go back. A promise counts for
  less the further it is from the best price: 0.1% away for half, 0.2% for a third. An offer can carry
  a time from which it no longer trades. The market maker's last ten seconds, so if it
  stops at a bad moment they can still be taken for that long.
  It trusts its price: one that is wrong for more than a minute costs it money that
  its daily loss limit does not see. Anyone can run another on
  the same book. It makes its own keys and gets its own test money:
  `npm run maker -w @flyby/exchange -- --app <book> --dir data/mine`, where `<book>` is `app` in
  the page's `/market.json`. Put settings in `apps/exchange/data/mine/settings.json`; `maker/quotes.ts` lists them.
- **Two can play Holdfast at full speed behind one internet address.** Someone who runs
  and shoots makes up to 41 calls a second, each counts as three with its answer, and the
  gateway lets each address make 300.
  With more, players are held back now and then. Someone among six computer players filled
  the disk with 0.8 GB an hour on top of what the blocks took.
- **A passkey account stays in one browser.** Tapline and the exchange can make a
  Stellar account that only your passkey spends from, with OpenZeppelin's account
  contract and Stellar's `smart-account-kit`, which has not been audited. Clear the
  site's data, or change device, and the apps cannot find that account again.

</details>

## Tests

```sh
npm run check:tutorial                        # follows the first-app page in a copy, word for word; not beside an `apps/garden` of yours
npm run check:templates                       # makes, builds and tests an app from every template
(cd stellar && cargo test)                    # the hub, the price oracle, Overgrow's standings
(cd engine && cargo test)                     # session contracts, the apps' rules
python3 contracts/break-rules.py tapline      # breaks each rule of a contract in turn, and says which no test caught; takes hours
npm test                                      # gateway; needs `npm start -- --network local` once, with port 8400 free
npm run latency --workspace gateway           # tap and timer speeds on your machine; `-- 10 50 100` for 100 players at once
```

`contracts/` holds the built contracts, so running Flyby needs no contract build.
`npm run contracts` rebuilds them, with the `stellar` command-line tool. On a Mac with
Apple silicon it gives the same bytes as in `contracts/`. On Linux the hub and all
contracts of a session come out the same too, but some of the apps' do not.

## Licence

Apache 2.0. Sessions run on Thruput, also Apache 2.0, installed separately. The patches in
`fast-engine` are to its code.

## Credits

The models in that page are bought or freely licensed ones that may be played with but not passed on as files.
So the built page goes into `apps/holdfast/game`, which is not in this repository. Without it the contract and the
arena run, and <http://localhost:5181> says that the page is missing. The game names the makers in its credits.
