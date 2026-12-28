# Flyby

![Flyby: Build for the real-time economy. A record is locked for a session, committed and released](site/public/og.png)

Stellar closes a ledger about every five seconds, which is too slow for a game or a live market. With Flyby, your
contract locks a record for a *session*, a fast chain with a block about every 10 ms ([measured](evidence/pace.txt)), and gets
it back when it's released.

- Try it: [send a counter](https://flyby.network/fly/) to our public session and back, or open an app:
  [Tapline](https://tapline.trade) pays if Bitcoin's price touches the square you tapped.
- If the operator goes silent, your contract can take its record back about an hour after asking. We
  [killed one to check](#when-the-operator-cheats-or-disappears). Deposited tokens can't get out that way.
- It's a testnet prototype that nobody has audited, and [you trust whoever runs the session](#trust). You can
  [run your own](https://flyby.network/docs/operator/) without asking us.
- For payments, votes and most trading of real assets, [Stellar alone is enough](https://flyby.network/use/#choose).

## Check it yourself

With Node 22.18 or newer:

```sh
npm ci
npm run example -- https://session.flyby.network
```

This locks a counter for our public session, adds to it 120 times and releases it. It also moves test XLM in and out, and
links each transaction on Stellar. On 28 December 2026 it took 22 seconds to install and 65 to run.
[What it printed](evidence/example.txt).

## Run it

You need Node 22.18 or newer and Rust. With only Docker, use `docker compose up`.

```sh
npm start        # then open http://localhost:5172/fly/ and send the counter up
```

This starts a session on Stellar testnet, the site and eleven apps. A faucet pays for everything, and the apps ask you
to sign in with a Stellar wallet or a passkey. The first run takes a few minutes longer, to install the engine.

- It needs 8 GB of memory and well over 10 GB of free disk. Under 10 a session slows down.
- On a smaller machine, `npm start -- --apps site,tapline` starts only those two.
- `npm start -- --network local` uses a private Stellar network in Docker.
- Ports 5171 to 5173, 5175 to 5179, 5181 to 5184, 8787 and 8788 [have to be free](https://flyby.network/docs/local/).
- Everything `npm audit` reports comes from the wallet kit that some apps use.

While it runs, `npm run example` makes the same trip on your own session.

### Your own app

```sh
npm run new -- garden              # makes apps/garden: both contracts, their deployment and a page
npm run contracts -- garden        # builds the contracts, and again after you change them
npm run dev -w @flyby/garden       # with `npm start` running: deploys them and opens the page on port 5180
```

It starts as a working counter, which [Your first app](https://flyby.network/docs/first-app/) changes step by step. There are
[five other templates](https://flyby.network/docs/templates/).

To build contracts you also need:

- `rustup target add wasm32v1-none`
- the [`stellar` tool](https://developers.stellar.org/docs/tools/cli), version 30 or newer: `brew install stellar-cli`, or
  `cargo install stellar-cli --locked --root .tools`. On Linux, cargo first needs
  `sudo apt install pkg-config libdbus-1-dev libudev-dev`.

## On testnet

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
| Sealed bids | [002f8d5d…](https://testnet.steexp.com/tx/002f8d5d12a68eea64adf0db6e58160cce84506724c392d34cc5e968c2a750c2) | The lot is released with the result when the sale ends. Nobody asked for it on Stellar |
| Budget | [9ce82f04…](https://testnet.steexp.com/tx/9ce82f04572fb5d87d30f65664298d2c3318c1557bb1d1ba0452fb9425b8dfd3) | A budget is released, one ledger after it was asked for |
| Stream | [ca9cfb5d…](https://testnet.steexp.com/tx/ca9cfb5d8286a8f2a2f93669caaa4b57489100c026fd8d737615d3138accd561) | A stream is released, one ledger after it was asked for |
| Up or down | [782fe9fb…](https://testnet.steexp.com/tx/782fe9fb409f06978192fac715051fc98442ba0b1bf4aacb8f16968fca184a8f) | The last round is committed, and the record stays on the session |
| Roulette | [88274da9…](https://testnet.steexp.com/tx/88274da9458926692699b008ad8f3a112bcb45986ba2faa4d529bf44f2d16b7e) | The latest numbers are committed after a ball. This one is on a later session's hub, [`CALE2O77…4LDP`](https://testnet.steexp.com/contract/CALE2O77VIVTGSJGPTQMF6DK4JNYRZY5A4OBRFRYSIAYCE2D5ZB24LDP), of the same code |
| Coin flip | [5dd81ad7…](https://testnet.steexp.com/tx/5dd81ad7d2d493b9202fb2f0b8eacf79b431afac002e0255a4cc25ee8578a26f) | The count of landed coins and of heads is committed after a flip. This one is on the same hub as Roulette's |
| Outgrow | [4a8317f4…](https://testnet.steexp.com/tx/4a8317f43f6f9057d166cec5098384a85e52472279809c5c3b74b018ce4f68ba) | The table of its best players is committed after a cash-out (28 December). This one is on another session's hub, [`CB45WEAR…GA5LX`](https://testnet.steexp.com/contract/CB45WEAR5ITQW2SS5U7K7DDKI6BCD47T5AV6QPQNWTG4J6MQJAEGA5LX), of the same code. The game's code is in `apps/engulf`, after its first name |
| Holdfast | [d67e8f3f…](https://testnet.steexp.com/tx/d67e8f3fda2f145e2ce708357c5ea506d79fe6efa4b6fe6d1ca645cb5e0ebbd8) | The table of winners is committed after a round, here in Europe (28 December), also on Roulette's hub |
| Oracle | [375d679e…](https://testnet.steexp.com/tx/375d679e5418159cece84252b3a0dc41a7e92ecd66565f1fdc80a10b8947702b) | Both prices are committed, for any contract to read |
| Tapline | [1a0d3a60…](https://testnet.steexp.com/tx/1a0d3a6061507a579ba8e4413d2a4409310efc9ed9c0035222c5b0cba6a02f4b) | 997 test dollars are cashed out to an account that is a contract (26 December) |
| Tokens, for any app | [20daf08a…](https://testnet.steexp.com/tx/20daf08a7dce6593e0cd1dc3b8160f5d4848176eaa3dc2dbc630a328d83c1d8a) | 1,000 XLM is deposited: the hub holds it |
|  | [16278e05…](https://testnet.steexp.com/tx/16278e05aeebcb6158ad59dfdeeb0df41b18589ea43013850a2531206e46ebb4) | The same player cashes it out, 15 seconds later |

### When the operator cheats or disappears

On 28 December 2026 we killed an operator of our own for good, then used its keys to cheat. This was on
[a new hub](https://testnet.steexp.com/contract/CDCESBC7UME2UTXBTYXHTHQFETNZZZ7UM2VTBTEL2VHVTHD6VC2KSKAP) of the same code. You can
[run it yourself](evidence/#the-way-out).

| Transaction | What it shows |
|---|---|
| [9ba9ccf3…](https://testnet.steexp.com/tx/9ba9ccf39ca51cf7e3a02e4559f8c04829b45eca822704da5451b2bc8ad0160d) | A counter is locked for the session |
| [e7da08a1…](https://testnet.steexp.com/tx/e7da08a19da46a871b918eb2158c2db021bb304de2633d2fe4b0708e3320c052) | The operator commits 5. The session goes on to 8, and the operator is killed |
| [1f700de4…](https://testnet.steexp.com/tx/1f700de40885cf6c4ab45409033582ce2295d48f0b2c08a2b0df2409ea10a4d0) | The owner asks for its release |
| [8a1a9751…](https://testnet.steexp.com/tx/8a1a9751dfd3c37581cafa00edaeafcd1e5c0f58852fee935c7cc0bf1a0a131f) | An hour later the owner takes it back without the operator, at 5. What came after the last commit is lost |
| [908c4b44…](https://testnet.steexp.com/tx/908c4b444e4d58d2a4c6e6dae83bddd01132ba030102ddd2fc76fa29e4e9042e) | Refused: a commit with a forged signature |
| [85e15444…](https://testnet.steexp.com/tx/85e15444d29fef62cd867cf9f0993470e9d5406a8c1c4b0cdf3ac574c15f68d1) | Refused: the operator's own commit, sent a second time |
| [aa8502d7…](https://testnet.steexp.com/tx/aa8502d7d199fe5ddca370191cc3576fdfe5a3855fce8bd2375c982e8578e32b) | Refused: a commit for a record locked for another operator |
| [26f123f5…](https://testnet.steexp.com/tx/26f123f5f9a797f6debb2a88090edc7bb3ec6c3e1c5ca79745661711c87febf6) | Refused: a late commit, after the owner took the counter back |
| [1ee8e4b3…](https://testnet.steexp.com/tx/1ee8e4b3b4dd5a228e2d90bc12c293532b1e33b6d31b3618f0fe8f27a41558ef) | Refused: a cash-out, sent a second time |
| [9a8ba65c…](https://testnet.steexp.com/tx/9a8ba65cf5e9e409883ba965d36a7552d6a607011157ccf63882bcbff963731a) | Refused: a cash-out of more than was deposited with the operator |
| [e1e42a42…](https://testnet.steexp.com/tx/e1e42a42c19193130b59ee241589368c262863a32cc5a94526b9d9b2100bf326) | Refused: the owner's own 30 XLM, without the operator's signature |
| [86b62a56…](https://testnet.steexp.com/tx/86b62a565bf282fe9993d730a65396c55a2bcd56640e656f99d6a42788d9bb77) | Refused: the owner takes the counter before the hour is up |

- Those 30 XLM are still in the hub. Deposits have no way out without the operator.
- The hub can't tell a wrong state from a right one if the operator signed it. Nor does it know who owns what on the session,
  so an operator could pay everyone's deposits to one player.

### Speed

Our public session made 104 blocks a second over ten minutes on 28 December, one every 9.6 ms ([the count](evidence/pace.txt)).
With 200 players at once a fresh session made 73 to 81, and with nobody there it makes one or two.

With our engine, on the server that runs our apps:

- A tap on Tapline from a home took 67 ms at the median and 124 ms at worst ([28 December](evidence/taps.txt)). Of 40 clicks 38 were
  confirmed, and the page said why of the other two.
- A call from the server itself was signed, run and confirmed in 15 ms at the median, beside the nine apps we had then
  ([27 December](evidence/one-player.txt)).

On a fresh session, for players on the same server (medians, with the 95th percentile in brackets):

| Players | [Our engine](#our-engine) | Thruput's release |
| --- | --- | --- |
| 1 | 12 ms (16) | 20 ms (25) |
| 50 | 40 ms (67), 1,070 calls a second | 62 ms (89), 750 calls a second |
| 200 | 134 ms (185), 1,300 calls a second | 157 ms (225), 930 calls a second |

The timings with our engine are from before its patch 21 in `fast-engine/hogd`. With 200 players, the release left six calls unanswered.
[The raw output, and how to run it again](evidence/).

## How it works

<picture>
  <source media="(max-width: 500px)" srcset="site/public/how-it-works-tall.svg" />
  <img src="site/public/how-it-works.svg" width="1000" alt="Your contract on Stellar locks a record in the hub, the gateway carries it to a session contract with a block about every 10 ms, and signed commits come back to the hub. Deposits and cash-outs cross the hub, services answer the session contract, and a council can sign too." />
</picture>

- **You write two Rust contracts.** A Soroban contract owns the record on Stellar. The other, written with
  [Thruput](https://github.com/thruputchain)'s SDK, changes it on the session.
- **The session** runs Thruput's open-source engine on one node. The hub, the port, the gateway and the SDKs are Flyby's own.
- **The hub** on Stellar holds the locked records and deposited tokens. It takes only commits signed by the record's operator,
  in order, once each.
- **The port** is the hub's other half, on the session. Your contract there gets records and commits them through it.
- **The gateway** runs the engine, connects the two chains and serves apps. It can restart without losing or repeating a
  record, a deposit or an action.

A commit can call another Stellar contract in the same transaction. The [docs](https://flyby.network/docs/) cover tokens,
timers, random values and prices.

### Our engine

A session is one node, run by one operator, with no other validators. It runs `thruput node`, which its own help calls
"a local development node". `npm start` installs Thruput's release, and everything works on that.

The public session runs it with [our patches](fast-engine), for Linux on x86-64. Each patch says at its top what it does, and
what it means for a power cut where that matters. A build needs about 6 GB of memory a job and 30 GB of disk, and takes hours
on a small machine:

```sh
docker build --platform linux/amd64 --output type=local,dest=.engine fast-engine
FLYBY_ENGINE=.engine npm start      # for live/compose.yaml, FLYBY_ENGINE=/flyby/.engine
```

## Trust

The main limits are here, and more are on the [security page](https://flyby.network/security/). Each app's own are on its pages.

- **The operator** orders the calls, signs the commits, sets the clock and posts [the prices](https://flyby.network/docs/prices/).
  Stellar doesn't check its work, and there are no fraud proofs. A bad one could commit a wrong state or pay its deposits out
  wrongly, but never more of a token than was deposited with it. It can't touch another operator's records or tokens.
- **[A council](https://flyby.network/docs/council/)** runs every block again, and the hub then takes nothing the operator signs alone
  (`npm start -- --council 2`). It only helps if different people run it. Members have no stakes. The public session has none yet.
- **Keys** can't be replaced or revoked. Without a council, whoever steals the operator's can take every deposit.
  If keys or the session's disk are lost, deposits stay in the hub.
- **If the operator goes silent**, an app can take its record back about an hour after asking, as of the last commit. Tokens
  and the auction's records can't leave.
- **[Random values](https://flyby.network/docs/random/)** have a proof, but the operator learns them first. It could refuse to answer,
  or steer a value that players share with a last bet of its own. In Roulette no bet can move the number, but the operator knows it before
  bets close and could refuse a winning one. In Coin flip it could let whoever joins a waiting player win, or not
  answer when its own bot would lose. The player then gets their stake back.
- **Passkey accounts** live on Stellar, and any device with the passkey finds them again. What was still on the session
  under a browser's own key stays in that browser. The library behind them hasn't been audited.

### Unfinished

- We plan a way out for deposits: every five minutes the operator says on Stellar what each player holds, and if it then stays silent
  for about a day, players take out what they held, with a proof from the last such record. It won't cover tokens that a session
  contract holds, such as a game's pool or an open bet.
- Private sessions, one session across several regions, and disputes aren't built.
- An operator sends one transaction of commits a ledger, for one app at a time, and one cash-out. Past
  [the limits](https://flyby.network/docs/reference/limits/), new actions, timers and random requests are dropped.
- [An action](https://flyby.network/docs/commits/) runs once or not at all. One that fails is dropped and undoes nothing.
- Anyone can use an operator, and it pays their Stellar fees, up to 1 XLM a transaction.
- History is never trimmed: about 2 GB a day idle ([measured](evidence/at-rest.txt)), 4 GB an hour in use, more with
  many calls. At full speed, [start a new session](https://flyby.network/docs/operator/) every two days. With disk or memory nearly full, a session takes
  only cash-outs and the ways out its operator lists.
- Tapline and Exchange are for test money. Single bets and offers stay on the session. Totals reach Stellar,
  Tapline's with a hash of the prices that decided its bets, Exchange's with the last price and the best offers. Tapline's odds
  [can be beaten](https://tapline.trade/odds/): someone who sees Binance's prices before the board got back about 130 of
  every 100 staked on Bitcoin's nearest squares, as they close only one second ahead.
- Holdfast trusts a player's aim, so [a changed page can aim by machine](https://holdfast.flyby.network/about/#cannot).
  On Thruput's release, which `npm start` runs, more than three busy players behind one internet address are held back now and then. On our
  engine [eight aren't](evidence/one-address.txt), even if all of them fire without a pause.

## Repository

- **Read first:** `stellar/hub/src/lib.rs`, `engine/port/src/lib.rs` and `gateway/src/bridge.ts`. They're the core, about 1,700 lines.
- **Holdfast is a big game**, and more than half of all lines here. The parts to read are its contract, `apps/holdfast/contract/src/`,
  and its link to the session, `apps/holdfast/page/src/link/link.ts`.

What each folder has:

- `stellar/`: the hub, the SDK, the counter and an example that reads prices.
- `engine/`: the session's side, with tokens, timers and random values.
- `gateway/`: commits go through `src/sent.ts`, `src/bridge.ts` and `src/stellar.ts`. A council member is `src/member.ts`.
- `sdk/`: the TypeScript client. `examples/counter.ts` uses it without a page.
- `apps/`: [our apps](https://flyby.network/apps/), the templates and the price oracle.
- `apps/holdfast/`: `contract/` decides every step, shot and round, and `host/` starts the arena and its bots.
  `page/` is the game in the browser, and `page/rules/` how it moves and shoots before the contract has answered. Run it with
  `npm start -- --apps holdfast`.
- `site/`: flyby.network and its docs.
- `contracts/`: the built contracts, so running Flyby needs no contract build.
- `fast-engine/`: our engine patches. `live/`: how we serve the public session.

Some of Holdfast's models, moves and sounds are bought and may not be passed on, so they aren't here. Plain shapes stand in
for its soldiers and guns.

### Tests

```sh
npm test                       # needs `npm start -- --network local` once, with port 8400 free
(cd stellar && cargo test)     # the hub and the apps' Stellar contracts
(cd engine && cargo test)      # session contracts, the apps' rules
npm run check:templates        # makes, builds and tests an app from every template
```

`gateway/test/crash.test.ts` kills the gateway five times during play, then counts every token. In `gateway/test/council.test.ts` the
operator lies. CI doesn't prove that a built contract came from its source, but [you can check](evidence/).

## Versions

There are no numbered releases, and anything can still change. The [changelog](https://flyby.network/docs/changelog/)
lists what affects your code first. A hub on Stellar can't be upgraded, so a new version is a new hub.
[What's missing for real money](https://flyby.network/docs/project/#real-money) has no date.

## Contributing

- For a bug, open an issue with the commit you're on and what the gateway printed.
- Send changes as pull requests, after running the tests above.
- If you change a contract, run `npm run contracts` and commit what it builds.

## Docs

[Quickstart](https://flyby.network/docs/quickstart/), [sessions](https://flyby.network/docs/concepts/),
[running an operator](https://flyby.network/docs/operator/), and [skill.md](https://flyby.network/skill.md) for a coding agent.

## Licence

Apache 2.0. Thruput is also Apache 2.0 and installed separately. The patches in `fast-engine` are to its code.
