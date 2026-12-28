# Flyby

![Flyby: Stellar contracts at the speed of a tap](site/public/og.png)

Stellar closes a ledger about every five seconds, which is too slow for a game or a live market. Your contract locks
a piece of its state for a *session*, a fast chain that aims for a block every 10 ms, and gets it back when it's released.

It's a testnet prototype that nobody has audited, and [you trust whoever runs the session](#what-youre-trusting).
We run a public one at <https://flyby.network>, and you can [run your own](https://flyby.network/docs/operator/) without
asking us. For payments, votes and most trading of real assets, [Stellar alone is enough](https://flyby.network/use/#choose).

## Run it

You need Node 22.18 or newer and Rust. With only Docker, use `docker compose up`.

```sh
npm start        # then open http://localhost:5172 and send the counter up
```

This starts a session on Stellar testnet with the site and ten apps. A faucet pays for everything, and the apps ask you to sign in with a Stellar wallet or a passkey. The
first run takes a few minutes longer, to install the engine.

- Have 8 GB of memory and well over 10 GB of free disk. Under 10 a session slows down.
- `npm start -- --apps site,tapline` starts only those two, for a smaller machine.
- `npm start -- --network local` uses a private Stellar network in Docker.
- Ports 5171 to 5179, 5181, 5182, 8787 and 8788 [have to be free](https://flyby.network/docs/local/).
- What `npm audit` reports all comes with the wallet kit some apps use.

With it running, `npm run example` takes a record and a token all the way through and prints each transaction.

### Make your own app

```sh
npm run new -- garden              # makes apps/garden: both contracts, their deployment and a page
npm run contracts -- garden        # builds the contracts, and again after you change them
npm run dev -w @flyby/garden       # with `npm start` running: deploys them and opens the page on port 5180
```

It starts as a working counter. [Your first app](https://flyby.network/docs/first-app/) goes through it, and there are
[five other templates](https://flyby.network/docs/templates/).

Building contracts also needs `rustup target add wasm32v1-none` and the
[`stellar` tool](https://developers.stellar.org/docs/tools/cli), version 30 or newer. Use `brew install stellar-cli`, or
`cargo install stellar-cli --locked --root .tools`, which on Linux first needs
`sudo apt install pkg-config libdbus-1-dev libudev-dev`.

## Proof

These succeeded on Stellar testnet, on 27 December 2026 unless it says otherwise. The hub is
[`CB23WATT…O7YG3`](https://testnet.steexp.com/contract/CB23WATTEXCX6XKS6HREYE3DSBAT5LWVZIYLJUG4QZC2MREFUFEO7YG3), which runs
`contracts/stellar/flyby_hub.wasm` byte for byte.

<!-- Replace these and the hub above when the public session moves to a new hub. -->

| App | Transaction | What it shows |
|---|---|---|
| Counter | [9de006a0…](https://testnet.steexp.com/tx/9de006a09b070c5a4eca9974cd93c8c87ae16e9e7edf9d21cabb227ef8fbc95e) | A record is locked for the session |
|  | [e9969b00…](https://testnet.steexp.com/tx/e9969b00da2bdabafa54403972595ee0dcc4bfc2a933f2c6c905d0257bc9fd4f) | The same record is committed, and a call of a Stellar contract runs in that transaction |
|  | [06e29cdb…](https://testnet.steexp.com/tx/06e29cdb60dcfed714facbdf4c14c401581c4528b69f4c867a7c415eeb1004d0) | Its contract asks for its release |
|  | [2f3fe275…](https://testnet.steexp.com/tx/2f3fe2754f6f95b8025b9f8fa872e53e65e8c4223ae04383229e306aaa5210af) | It's released, two ledgers later |
| Dice | [dbfaf420…](https://testnet.steexp.com/tx/dbfaf420fb71e1ce9bd95f1d8ccf03b5612dd440f52ddcc069d94510fa5676e4) | A score is committed, and offered to the table of best pots in that transaction |
| Auction | [002f8d5d…](https://testnet.steexp.com/tx/002f8d5d12a68eea64adf0db6e58160cce84506724c392d34cc5e968c2a750c2) | The lot is released with the result when the sale ends. Nobody asked for it on Stellar |
| Budget | [9ce82f04…](https://testnet.steexp.com/tx/9ce82f04572fb5d87d30f65664298d2c3318c1557bb1d1ba0452fb9425b8dfd3) | A budget is released, one ledger after it was asked for |
| Pay by the second | [ca9cfb5d…](https://testnet.steexp.com/tx/ca9cfb5d8286a8f2a2f93669caaa4b57489100c026fd8d737615d3138accd561) | A stream is released, one ledger after it was asked for |
| Up or down | [782fe9fb…](https://testnet.steexp.com/tx/782fe9fb409f06978192fac715051fc98442ba0b1bf4aacb8f16968fca184a8f) | The last round is committed, and the record stays on the session |
| Roulette | [88274da9…](https://testnet.steexp.com/tx/88274da9458926692699b008ad8f3a112bcb45986ba2faa4d529bf44f2d16b7e) | The latest numbers are committed after a ball. This one is on a later session's hub, [`CALE2O77…4LDP`](https://testnet.steexp.com/contract/CALE2O77VIVTGSJGPTQMF6DK4JNYRZY5A4OBRFRYSIAYCE2D5ZB24LDP), of the same code |
| Overgrow | [191a7f43…](https://testnet.steexp.com/tx/191a7f439dfeeb9ad00371026668cb7f60573aa2f30d1fb0949c82675e19bd5d) | The table of winners is committed after a round |
| Holdfast | [a95a39c6…](https://testnet.steexp.com/tx/a95a39c65031d1076c26eeb126457447e201170609674a5d5afe0e7e01af771d) | The same for the shooter |
| Oracle | [375d679e…](https://testnet.steexp.com/tx/375d679e5418159cece84252b3a0dc41a7e92ecd66565f1fdc80a10b8947702b) | Both prices are committed, for any contract to read |
| Tapline | [1a0d3a60…](https://testnet.steexp.com/tx/1a0d3a6061507a579ba8e4413d2a4409310efc9ed9c0035222c5b0cba6a02f4b) | 997 test dollars are cashed out to an account that is a contract (26 December) |
| Tokens, for any app | [20daf08a…](https://testnet.steexp.com/tx/20daf08a7dce6593e0cd1dc3b8160f5d4848176eaa3dc2dbc630a328d83c1d8a) | 1,000 XLM is deposited: the hub holds it |
|  | [16278e05…](https://testnet.steexp.com/tx/16278e05aeebcb6158ad59dfdeeb0df41b18589ea43013850a2531206e46ebb4) | The same player cashes it out, 15 seconds later |

### How fast it is

- With all our apps running, a call was signed, run and confirmed in 15 ms at the median, from the same server.
- From a home 47 ms away, there and back, a tap on Tapline took 76 ms at the median and 158 ms at worst. The page
  showed a time for 33 of 40 taps.

A fresh session is a little faster. Medians, with the 95th percentile in brackets, for players on the same server:

| Players | [Our engine](#our-engine) | Thruput's release |
| --- | --- | --- |
| 1 | 12 ms (16) | 20 ms (25) |
| 50 | 40 ms (67), 1,070 calls a second | 62 ms (89), 750 calls a second |
| 200 | 134 ms (185), 1,300 calls a second | 157 ms (225), 930 calls a second |

The 15 ms and 76 ms are with our engine too. The release left six calls unanswered with 200 players.
[The raw output, and how to run it again](evidence/).

## How it works

```
 Stellar                    gateway                   session (fast blocks)  
┌──────────────┐  arrivals  ┌─────────┐  receive      ┌──────────────┐
│ your contract│──► hub ───►│ bridge  │──────────────►│ port ──► your│
│              │◄── hub ◄───│         │◄──────────────│ port ◄── app │
└──────────────┘  signed    └─────────┘  commits      └──────────────┘
                  commits
```

- **You write two Rust contracts.** A normal Soroban contract owns the record. The other, written with
  [Thruput](https://github.com/thruputchain)'s SDK, holds the fast rules.
- **The hub** on Stellar holds the locked records and deposited tokens. It takes only commits signed by the record's operator,
  in order, once each.
- **The port** is its other half on the session. Your contract there gets records from it and commits through it.
- **The gateway** runs the engine, carries both directions and serves apps. It can restart without losing or repeating a
  record, a deposit or an action.

A commit can call another Stellar contract in the same transaction. Tokens, timers, random values and price feeds
are [in the docs](https://flyby.network/docs/).

### Our engine

A session is one node, run by one operator. It isn't a network of validators. The node is `thruput node`, which its own
help calls "a local development node". `npm start` installs Thruput's release, and everything works on that.

The public session runs it with [our patches](fast-engine), for Linux on x86-64. Each says at its top what it does, and
what it means for a power cut where that matters. The build takes about 6 GB of memory a job, 30 GB of disk, and hours on a
small machine:

```sh
docker build --platform linux/amd64 --output type=local,dest=.engine fast-engine
FLYBY_ENGINE=.engine npm start      # for live/compose.yaml, FLYBY_ENGINE=/flyby/.engine
```

## What you're trusting

These are the main limits. [What could go wrong](https://flyby.network/security/) has all that we know of.

- **The operator** orders the calls, signs the commits, sets the clock and posts [the prices](https://flyby.network/docs/prices/).
  Stellar doesn't check its work, and there are no fraud proofs. A bad one could commit a wrong state or pay deposits out
  wrongly. It can't touch another operator's records or tokens, or pay out more of a token than was deposited with it.
- **[A council](https://flyby.network/docs/council/)** runs every block again, and the hub then takes nothing the operator signs alone
  (`npm start -- --council 2`). If members fall behind, the session waits. It only helps if different people run them. We run
  all of ours, and there are no stakes.
- **Keys** can't be replaced or revoked. Without a council, whoever steals the operator's can take everything that was deposited.
  If keys or the session's disk are lost, deposits stay in the hub.
- **If the operator goes silent**, an app can take its record back about an hour after asking, as of the last commit. Tokens
  can't leave, and nor can the auction's records.
- **[Random values](https://flyby.network/docs/random/)** have a proof, but the operator learns them first. It could refuse to answer,
  or steer a value that players share with a last bet of its own. In Roulette no bet can move the number, but the operator knows it before
  bets close and could refuse a bet that would win. Our code for this has had no outside audit.
- **Passkey accounts** live on Stellar, and any device that has the passkey finds them again. What was still on the session
  under a browser's own key stays in that browser. The library behind them hasn't been audited.

### What's unfinished

- Private sessions, one session across several regions, and disputes aren't built.
- An operator sends one transaction of commits a ledger, for one app at a time, and one cash-out. Past
  [the limits](https://flyby.network/docs/reference/limits/), new actions, timers and random requests are dropped.
- [An action](https://flyby.network/docs/commits/) runs once or not at all. One that fails is dropped and undoes nothing.
- Anyone can use an operator, and it pays their Stellar fees, up to 1 XLM a transaction.
- History is never trimmed: some 2 GB a day idle, 4 GB an hour in use, more with many calls. At full speed, [start a new
  session](https://flyby.network/docs/operator/) every two days. With disk or memory nearly full, only cash-outs and the ways out
  its operator lists still pass.
- Tapline and Exchange are for test money. Tapline's bets stay on the session, and only their totals reach Stellar. Its odds
  [can be beaten](https://tapline.trade/odds/): the pool lost 7.1 of every 100 staked in the week of a crash. Someone who sees
  Binance's prices before the board got back about 121 on Bitcoin's nearest squares, though they close five seconds ahead. A program that
  learnt from months of prices got about 105, on squares half as tall as today's.
- Holdfast trusts a player's aim, so [a changed page can aim by machine](https://holdfast.flyby.network/about/#cannot). With more than
  two players behind one internet address, they're held back now and then.

## What's in the repository

- `stellar/`: the hub, the SDK and the counter on Stellar. Start with `stellar/hub/src/lib.rs`.
- `engine/`: the session's side, with tokens, timers and random values.
- `gateway/`: commits go through `src/sent.ts`, `src/bridge.ts` and `src/stellar.ts`. A council member is `src/member.ts`.
- `sdk/`: the TypeScript client. `examples/counter.ts` uses it without a page.
- `apps/`: [our apps](https://flyby.network/apps/), the templates and the price oracle.
- `site/`: flyby.network and its docs.
- `contracts/`: the built contracts, so running Flyby needs no contract build.
- `fast-engine/`: our engine patches. `live/`: how we serve the public session.

Some of Holdfast's models, moves and sounds are bought and may not be passed on as files, so they aren't here. Without them, plain
shapes stand in for its soldiers and guns.

### Tests

```sh
npm test                       # needs `npm start -- --network local` once, with port 8400 free
(cd stellar && cargo test)     # the hub and the apps' Stellar contracts
(cd engine && cargo test)      # session contracts, the apps' rules
npm run check:templates        # makes, builds and tests an app from every template
```

`gateway/test/crash.test.ts` kills the gateway five times and counts every token after. In `gateway/test/council.test.ts` the
operator lies. CI doesn't prove that a built contract came from its source, but [you can check](evidence/).

## Versions

There are no numbered releases yet, and any part can still change. The [changelog](https://flyby.network/docs/changelog/)
lists changes by day, with those that affect your code first. A hub on Stellar can't be upgraded, so a new version is a
new hub. [What's missing for real money](https://flyby.network/docs/project/#real-money) has no date.

## Contributing

Open an issue for a bug, with the commit you're on and what the gateway printed. Send changes as pull requests, after
running the tests above. If you change a contract, run `npm run contracts` and commit what it builds.

## Docs

[Quickstart](https://flyby.network/docs/quickstart/), [sessions](https://flyby.network/docs/concepts/),
[running an operator](https://flyby.network/docs/operator/), and [skill.md](https://flyby.network/skill.md) for a coding agent.

## Licence

Apache 2.0. Thruput is also Apache 2.0 and installed separately. The patches in `fast-engine` are to its code.
