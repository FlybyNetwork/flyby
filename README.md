# Flyby

**Run a Stellar contract's state at the speed of a tap, then settle it back on Stellar.**

![Flyby: Stellar contracts at the speed of a tap](site/public/og.png)

Stellar closes a ledger about every five seconds. That is fine for payments and too slow for a game, a live
market or anything you touch. With Flyby, a contract hands a piece of its state to a *session*: a fast chain
beside Stellar. The state changes there with every tap, is committed to Stellar when the app asks, and goes home
when the app is done. Your app is two Rust contracts: a normal Soroban contract that owns the record, and one
written with [Thruput](https://github.com/thruputchain)'s SDK that holds the fast rules.

On Stellar, Flyby lands a commit and a call of a Stellar contract in one transaction, under one public contract, the hub, that
bounds what the operator can take.

**Run it**, with Node 22.18 or newer and Rust, or see it at <https://flyby.network>:

```sh
npm start        # then open http://localhost:5172 and send the counter up
```

**Proof**, on Stellar testnet:

- A counter [goes to a session](https://testnet.steexp.com/tx/9de006a09b070c5a4eca9974cd93c8c87ae16e9e7edf9d21cabb227ef8fbc95e),
  [is committed, with a call in the same transaction](https://testnet.steexp.com/tx/e9969b00da2bdabafa54403972595ee0dcc4bfc2a933f2c6c905d0257bc9fd4f),
  and [comes home](https://testnet.steexp.com/tx/2f3fe2754f6f95b8025b9f8fa872e53e65e8c4223ae04383229e306aaa5210af). [More, by app](#on-stellar-testnet).
- A call was signed, run and confirmed in 15 ms at the median on our server while it ran all our apps, with
  [our patches to the engine](#the-engine). A tap from a home 47 ms away, there and back, took 76 ms ([how we measured](#how-fast-it-is), and the [raw output](evidence/)).

It is a testnet prototype that nobody has audited, and [you trust the session's operator](#what-to-trust-and-what-is-unfinished).

## The apps

Flyby knows nothing about the apps on it: a record is just bytes, and any Thruput contract runs on a session unchanged.

- **Tapline** (`apps/tapline`), a tap-trading game, is the reference app.
- **Exchange** (`apps/exchange`) is an order book for XLM against a test dollar. Our market maker quotes both sides, and
  the page says how much of the trading is its own.
- **Overgrow** (`apps/overgrow`) is a garden game for eight, without money. The top 20 are written to Stellar after
  every round won. Computer players can get in too.
- **Holdfast** (`apps/holdfast`) is a first-person shooter for eight. The contract checks every step and decides every
  shot. Its page's code is not in this repository, because the page uses bought models that may not be passed on. Its contract,
  the program that runs its arena and the code that joins a page to it are ([more](#earlier-work)).
- **Roulette** (`apps/roulette`) is one table for everyone, in test dollars. Its number comes from a verifiable random
  value that is asked for once bets are closed. The operator could still hold it back, and then every bet can be taken back after
  two minutes, or steer it with a last bet of its own. The page checks the proof behind each of the latest numbers in the
  browser, and shows what Stellar has of them. Before a round's first bet, the contract sets aside what the bank could lose on any
  one number: enough for 20 players with the most on the same spot, 50 dollars on a number and 100 elsewhere. Labelled computer
  players play too.
- **Oracle** (`apps/oracle`) commits the session's prices to Stellar when one moves 0.1%, or about every 45 seconds. Any
  Stellar contract can read them through SEP-40.
- **Dice, a sealed-bid auction, up or down, a budget for a program** and **pay by the second** are templates for your own.

## How to run

`npm start` starts a session on Stellar testnet with its page and ten apps, eleven pages in all.

- **Machine:** 8 GB of memory for everything, and well over 10 GB of free disk: with less than 10 left a session slows down. In a
  container with 3 GB ten of them came up, in 5 min 5 s, and then its memory ran full. The first run also installs the engine, which takes a few minutes.
- **A small part:** `npm start -- --apps site,tapline` starts only those two pages. With less memory, use this.
- **Ports:** 5171 to 5179, 5181, 5182, 8787 and 8788 have to be free.
- **Money:** a built-in faucet pays for everything. The apps ask for a Stellar wallet or a passkey before you play. What `npm audit` reports all comes with the wallet kit they use.

| Page | |
|---|---|
| <http://localhost:5172> | Flies a counter to the session and back, with a link to each transaction. The docs are here too |
| <http://localhost:5173> | Tapline. Test dollars come with the first tap. Squares go on sale after a minute of prices |
| <http://localhost:5174> | Overgrow. Log in with a wallet or a passkey to take a seat. Labelled computer players join until enough people do |
| <http://localhost:5175> | Exchange. Tap a price, log in and approve the deposit |
| <http://localhost:5182> | Roulette. Tap the table to bet, and log in with a wallet or a passkey. Test dollars come with the first chip |
| <http://localhost:5181> | Holdfast's arena. It says that the page is missing |
| <http://localhost:5176> to 5179, and 5171 | Dice, auction, up or down, budget, and pay by the second |

With the session running, `npm run example` takes one record and one token all the way through and prints each
transaction on Stellar.

- No Rust? `docker compose up` does the same in a container.
- `npm start -- --network local` uses a private Stellar network in Docker, where you log in with "Use a Test Account", and `-- --hub C…` joins a hub that exists.
- `live/compose.yaml` serves it all to the public over HTTPS, under names of your own.

## How it works

```
 Stellar                    gateway                   session (fast blocks)  
┌──────────────┐  arrivals  ┌─────────┐  receive      ┌──────────────┐
│ your contract│──► hub ───►│ bridge  │──────────────►│ port ──► your│
│              │◄── hub ◄───│         │◄──────────────│ port ◄── app │
└──────────────┘  signed    └─────────┘  commits      └──────────────┘
                  commits
```

- **The hub** (`stellar/hub`) holds delegated records and deposited tokens. It accepts only commits signed by the
  record's operator, in order, once each.
- **The port** (`engine/port`) is its other half on the session.
- **The gateway** (`gateway`) runs the engine, carries both directions and serves apps. It can stop and restart at any
  point without losing or repeating a record, a deposit or an action.
- **The SDK** is three small libraries: `stellar/sdk` and `engine/sdk` for contracts, `sdk` for TypeScript.
- **The page** (`site`) reads the hub's events from a Stellar node, not from the gateway.

A session aims for a block every 10 ms while people use it. With our engine a call gets a block at once, at least
2 ms after the last. Five seconds after the last call it makes about ten a second, and after five minutes two, as every block stays on disk.

Why not a server of your own that signs its results? Here the rules are public contracts, players sign their calls,
and anyone can fetch the blocks, [run them again](https://flyby.network/docs/reference/http/) and compare.

### The engine

**A session is one node, run by one operator.** The engine is Thruput's development node: `thruput node`, which its own
help calls "a local development node". The public session runs it with our patches; `npm start` installs Thruput's release
as it is, and everything works on that. It is not a network of validators.

Whatever that node does, the hub on Stellar guarantees this. It takes a commit only with the signature of the record's
operator, in order and once. No operator can touch another's records or tokens, or pay out more of a token than was
deposited with it. And an app's contract can take its record back, at the last commit, about an hour after asking.

Our patches are in [`fast-engine`](fast-engine), for Linux on x86-64. They make a block for a few calls cheaper. What each
one does, and where it matters what it means for a power cut, stands at its top. To build and use them:

```sh
docker build --platform linux/amd64 --output type=local,dest=.engine fast-engine
FLYBY_ENGINE=.engine npm start
```

The build takes about 6 GB of memory a job, 30 GB of disk, and hours on a small machine. For `live/compose.yaml`, build it first too
and set `FLYBY_ENGINE=/flyby/.engine`.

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

A Stellar contract hands a record over with one call and takes it back in one function. The contract on the session
receives it, changes it, and calls `commit` or `release`.

```rust
hub.delegate(&app, &key, &state, &operator, &engine_app, &data);

pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) { /* it is yours again */ }
```

### Start your own

```sh
npm run new -- garden              # makes apps/garden: both contracts, their deployment and a page
npm run contracts -- garden        # builds the contracts, and again after you change them
npm run dev -w @flyby/garden       # with `npm start` running: deploys them and opens the page on port 5180
```

It starts out as a working counter; [your first app](https://flyby.network/docs/first-app/) goes through it step by step. Add `--from dice`, `auction`, `predict`,
`budget` or `stream` to begin closer to [your idea](https://flyby.network/docs/templates/). Each comes with tests.
Building contracts needs the [`stellar` command-line tool](https://developers.stellar.org/docs/tools/cli), version 30 or newer
(`brew install stellar-cli`, or `cargo install stellar-cli --locked --root .tools`, which takes 5 to 15 minutes and on Linux
first needs `sudo apt install pkg-config libdbus-1-dev libudev-dev`), and `rustup target add wasm32v1-none`. For a client without a page, see `examples/counter.ts`.

## On Stellar testnet

Hub: [`CB23WATT…O7YG3`](https://testnet.steexp.com/contract/CB23WATTEXCX6XKS6HREYE3DSBAT5LWVZIYLJUG4QZC2MREFUFEO7YG3), which runs
`contracts/stellar/flyby_hub.wasm` byte for byte. All of these succeeded, on 27 December 2026 unless it says otherwise.

<!-- Replace these, the hub above and the three links under "Proof" with transactions of the final session. -->

| App | Transaction | What it shows |
|---|---|---|
| Counter | [9de006a0…](https://testnet.steexp.com/tx/9de006a09b070c5a4eca9974cd93c8c87ae16e9e7edf9d21cabb227ef8fbc95e) | A record is handed over to the session |
|  | [e9969b00…](https://testnet.steexp.com/tx/e9969b00da2bdabafa54403972595ee0dcc4bfc2a933f2c6c905d0257bc9fd4f) | The same record is committed, and a call of a Stellar contract runs in that transaction |
|  | [06e29cdb…](https://testnet.steexp.com/tx/06e29cdb60dcfed714facbdf4c14c401581c4528b69f4c867a7c415eeb1004d0) | Its contract asks for it back |
|  | [2f3fe275…](https://testnet.steexp.com/tx/2f3fe2754f6f95b8025b9f8fa872e53e65e8c4223ae04383229e306aaa5210af) | It comes home, two ledgers later |
| Dice | [dbfaf420…](https://testnet.steexp.com/tx/dbfaf420fb71e1ce9bd95f1d8ccf03b5612dd440f52ddcc069d94510fa5676e4) | A score is committed, and offered to the table of best pots in that transaction |
| Auction | [002f8d5d…](https://testnet.steexp.com/tx/002f8d5d12a68eea64adf0db6e58160cce84506724c392d34cc5e968c2a750c2) | The result goes home by itself when the sale ends: nobody asked for it on Stellar |
| Budget | [9ce82f04…](https://testnet.steexp.com/tx/9ce82f04572fb5d87d30f65664298d2c3318c1557bb1d1ba0452fb9425b8dfd3) | A budget comes home, one ledger after it was asked for |
| Pay by the second | [ca9cfb5d…](https://testnet.steexp.com/tx/ca9cfb5d8286a8f2a2f93669caaa4b57489100c026fd8d737615d3138accd561) | A stream comes home, one ledger after it was asked for |
| Up or down | [782fe9fb…](https://testnet.steexp.com/tx/782fe9fb409f06978192fac715051fc98442ba0b1bf4aacb8f16968fca184a8f) | The last round is committed, and the record stays on the session |
| Overgrow | [191a7f43…](https://testnet.steexp.com/tx/191a7f439dfeeb9ad00371026668cb7f60573aa2f30d1fb0949c82675e19bd5d) | The table of winners is committed after a round |
| Holdfast | [a95a39c6…](https://testnet.steexp.com/tx/a95a39c65031d1076c26eeb126457447e201170609674a5d5afe0e7e01af771d) | The same for the shooter |
| Oracle | [375d679e…](https://testnet.steexp.com/tx/375d679e5418159cece84252b3a0dc41a7e92ecd66565f1fdc80a10b8947702b) | Both prices are committed, for any contract to read |
| Tapline | [1a0d3a60…](https://testnet.steexp.com/tx/1a0d3a6061507a579ba8e4413d2a4409310efc9ed9c0035222c5b0cba6a02f4b) | 997 test dollars are cashed out to an account that is a contract (26 December) |
| Tokens, for any app | [20daf08a…](https://testnet.steexp.com/tx/20daf08a7dce6593e0cd1dc3b8160f5d4848176eaa3dc2dbc630a328d83c1d8a) | 1,000 XLM is deposited: the hub holds it |
|  | [16278e05…](https://testnet.steexp.com/tx/16278e05aeebcb6158ad59dfdeeb0df41b18589ea43013850a2531206e46ebb4) | The same player cashes it out, 15 seconds later |

Every fresh session deploys a hub of its own; `--hub` joins an existing one.

### How fast it is

Signing a call that adds one to a counter, to seeing it confirmed, took 15 ms at the median in the session
that runs all our apps, on our engine, with the player on the same server. Far away it takes at least one trip there and
back longer: of 40 taps on Tapline from a home 47 ms away, there and back, the page showed a time for 33: 76 ms at the median and
158 ms at worst. The raw output of all this is in [`evidence/`](evidence/).

A fresh session is a little faster. These are medians, with the 95th percentile in brackets, for players who
call again as soon as they can. Measured on 27 December 2026 on 8 cores of an AMD EPYC (Genoa), three rounds of
each engine by turns, with 1,000, 100 and 60 calls from each player: 108,000 in all. Ours answered all of them. The
release left six unanswered in one round with 200 players, so its last row is from the other two.

| Players | [Our engine](#the-engine) | Thruput's release |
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

This is a prototype on testnet. It has not been audited. Not built: private sessions, one session across several
regions, disputes. [What to trust](https://flyby.network/security/) has every limit we know of, in more detail; `npm start` serves the same
pages at <http://localhost:5172/security/> and `/docs/`.

- **You trust the operator, unless the session has a council.** It orders the calls and signs the commits, and Stellar
  does not check its work: there are no fraud proofs. A bad one could commit a wrong state, or pay out wrongly what
  was deposited with it. It sets the session's clock and posts the prices.
- **A council** runs every block again and signs only what comes out the same, and the hub then takes nothing the operator
  signs alone (`npm start -- --council 2`). On our server, a session with all our apps and bots made 104 blocks a second on our
  engine, and two members stayed 4 to 15 blocks behind, about 0.05 to 0.1 s. While they keep up the pace is the same; when they do not, the
  session waits. Members are only worth something if different people run them. The ones we run are all ours. There
  are no stakes. [More](https://flyby.network/docs/council/).
- **Keys are for good.** An operator's keys, and its council's, cannot be replaced or revoked. Without a council, whoever
  steals them can take all that was deposited. If they or the session's disk are lost, deposits stay in the hub.
- **The way out covers records, not tokens.** A silent operator costs an app what happened since the last commit.
  Deposits need the operator's signature to leave. Every app here can take its records back but the auction, which could pay a seller twice.
- **Random values** have one possible value for each request, which the contract takes only with a proof. The operator
  learns it first. It could refuse to answer, and where players share a value, steer it with a last bet of its own.
  Our code for this has had no outside audit. [More](https://flyby.network/docs/random/).
- **Prices** are the operator's word: BTC/USD from Binance, XLM/USD the average of five exchanges, both checked against
  [Stellar Index](https://stellarindex.io), a price service of ours, and [Reflector](https://reflector.network). [More](https://flyby.network/docs/prices/).
- **An action runs once, or not at all.** If Stellar refuses a commit and its actions as one, the state goes first and the
  actions follow. One that fails is dropped and undoes nothing. [More](https://flyby.network/docs/commits/).
- **One transaction a ledger** carries an operator's commits, for one app at a time, and another one cash-out. Busy apps take turns.
  Past [these limits](https://flyby.network/docs/reference/limits/) new actions, timers and random requests are dropped.
- **Anyone can use an operator.** It pays the Stellar fees of every app that hands it a record, up to 1 XLM a
  transaction. With real money it needs a list of apps, or a price.
- **History is never trimmed.** It takes some 2 GB a day while idle, 4 GB an hour in use, and more with many calls. A restart
  reads it all back, so start a new session every two days at full speed. When disk or memory is nearly full, only cash-outs
  and the ways out that the operator lists still pass; the public session lists those of our own apps. [Running one](https://flyby.network/docs/operator/).
- **Tapline and Exchange are for test money.** On past prices Tapline's pool kept about 4 of every 100 staked on Bitcoin's
  board, from 2 to 7 by quarter, and about 12 on XLM's, in a test of eight hours. In the week of a crash it lost 4.9. A player
  who sees prices before the board does, or a program that learnt from months of them, can beat it:
  [how the odds were tested](https://tapline.trade/odds/).
- **Holdfast** trusts a player's aim, so a changed page can aim by machine ([what else it cannot stop](https://holdfast.flyby.network/about/#cannot)).
  Two can play at full speed behind one internet address; with more, players are held back now and then.
- **A passkey account stays in one browser**, and the library behind it has not been audited. Clear the site's data, or
  change device, and the apps cannot find that account again.

## If you have an hour

1. `stellar/hub/src/lib.rs`: what Stellar enforces. Its top lists what an operator can never do.
2. `stellar/counter` and `engine/counter`: the smallest app, both halves.
3. `engine/port`, then `gateway/src/sent.ts`, `bridge.ts` and `stellar.ts`: the way of a commit.
4. `gateway/src/member.ts`: what a council member checks before it signs.
5. `gateway/test/crash.test.ts` kills the gateway five times, twice with its engine, while a scripted player uses them,
   and counts every token after. `gateway/test/council.test.ts` has an operator that lies.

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

`contracts/` holds the built contracts, so running Flyby needs no contract build. `npm run contracts` rebuilds them.
CI does not: it compares a hash of each contract's source, and of the built files, with `contracts/sources.txt`, which only a build
writes. So it notices a source changed without a build, and does not prove that a built file came from its source. To check that, rebuild
on a Mac with Apple silicon, Rust 1.99.1 for the Stellar half and `stellar` 30.0.1, which gives the same bytes. Another `stellar` version gives
other bytes. On Linux (arm64) all contracts of a session and its apps came out the same but three: the port, the token and Dice.

## Credits

Holdfast's models are bought or freely licensed: they may be played with but not passed on as files. So the built page and
its computer players go into `apps/holdfast/game`, which is not in this repository. The game names the makers in its credits.

## Licence

Apache 2.0. Sessions run on Thruput, also Apache 2.0, installed separately. The patches in `fast-engine` are to its code.
