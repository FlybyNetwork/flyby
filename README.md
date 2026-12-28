# Flyby

![Flyby: Build for the real-time economy. A record is locked for a session, committed and released](site/public/og.png)

Stellar closes a ledger about every five seconds, which is too slow for a game or a live market. With Flyby, your
contract locks a record for a *session*, a fast chain with a block about every 10 ms ([measured](evidence/pace.txt)), and gets
it back when it's released.

- Try it: [send a counter](https://flyby.network/fly/) to our public session and back, or open an app:
  [Tapline](https://tapline.trade) pays if Bitcoin's price touches the square you tapped, and
  [Holdfast](https://holdfast.flyby.network) is a shooter where a contract decides every step and every shot.
- If the operator goes silent, your contract can take its record back about an hour after asking. We
  [killed one to check](#when-the-operator-cheats-or-disappears). Deposited tokens can't get out that way.
- It's a testnet prototype that nobody has audited, and [you trust whoever runs the session](#trust). You can
  [run your own](https://flyby.network/docs/operator/) without asking us.
- For payments, votes and most trading of real assets, [Stellar alone is enough](https://flyby.network/use/#choose).
- Others do something like it: see [Related work](#related-work).

## Project Thruput

A session runs the engine of [Project Thruput](https://www.thruput.network/). The Stellar Development Foundation, the nonprofit that supports Stellar,
[introduced it](https://stellar.org/blog/foundation-news/introducing-stellar-project-thruput) as a preview on 28 October 2026, during
[Meridian](https://lumenloop.com/news/stellar-meridian-2026-recap-utility-institutionalisation), Stellar's yearly conference. Transactions in one block can run side by
side, even when they change the same data, and have no fee. It's meant for far more computing than a blockchain can do today, and the
foundation asks developers to "show us what you'd build if compute stopped being a limit".

Flyby is our answer. Thruput has only a development network so far, and how it will relate to Stellar's network
[isn't decided](https://www.thruput.network/docs/architecture/). With Flyby, contracts on Stellar's testnet can use its engine today.

- **Thruput's:** the engine that runs the calls and makes the blocks, the Rust SDK for session contracts, the TypeScript client that our SDK for
  pages is built on, and the command-line tool.
- **Ours:** [the hub](stellar/hub/src/lib.rs) on Stellar and [the port](engine/port/src/lib.rs) on the session, [the gateway](gateway) between them, the
  SDKs for [Stellar contracts](stellar/sdk), [session contracts](engine/sdk) and [pages](sdk), [the council](gateway/src/member.ts), and [28 patches](fast-engine) to
  the engine. With one player on the session's own server, a change was confirmed in about 12 ms with 27 of the patches and 20 ms without
  ([measured](evidence/engines.txt)). The 28th came later that day.

## How to run

```sh
git clone https://github.com/FlybyNetwork/flyby
cd flyby
npm start        # then open http://localhost:5172/fly/ and send the counter up
```

This starts a session on Stellar testnet, the site and eleven apps. `Ctrl-C` stops everything.

**Set-up.** Install Node 22.18 or newer and [Rust](https://rustup.rs). `npm start` gets the packages and the session's engine itself.
With only Docker, use `docker compose up` instead.

**Environment variables.** None needed. There's no key to get either: test accounts are made as it starts, and testnet's faucet pays
for them. Two are optional: `FLYBY_ENGINE` names [an engine you built](#our-engine), and `ENGINE_MEMORY=8G` gives it more memory than 2 GB.

**Time.** On a clean Linux PC it took 3 minutes and 38 seconds from a fresh clone until every page was up ([each step](evidence/first-start.txt)).
86 seconds of that went into the engine, which is built once.

| Where | What appears |
|---|---|
| The terminal | Each step, then the address of every page |
| <http://localhost:5172/fly/> | A counter to lock, change and release, with a link to each transaction on Stellar |
| <http://localhost:5172> | The site, its docs and the list of apps |
| <http://localhost:5173> | Tapline. The other apps are on the ports the terminal prints |
| <http://127.0.0.1:8787/status> | The hub, the operator and every contract of your session |

The apps ask you to sign in with a Stellar wallet or a passkey. A faucet pays for what you do there.

- It needs 8 GB of memory and well over 10 GB of free disk. Under 10 a session slows down.
- It runs Thruput's released engine, and the public session runs [ours](#our-engine). On the same server and with one player, the release
  made 97 to 99 blocks a second and ours 105 to 110. With 50 players it was 57 to 66 and 118 to 122 ([measured](evidence/engines.txt)).
  To count your own, run `node evidence/pace.mjs http://127.0.0.1:8787 1`.
- Holdfast needs a graphics card and a browser with WebGPU. Without them its page says what to turn on.
- On a smaller machine, `npm start -- --apps site,tapline` starts only those two.
- `npm start -- --network local` uses a private Stellar network in Docker.
- Ports 5172, 8787 and 8788 [have to be free](https://flyby.network/docs/local/). The apps are at 5171, 5173, 5175 to 5179 and 5181 to 5184, and one whose port is taken is left out.
- Everything `npm audit` reports comes from the wallet kit that some apps use.

### Check our session

```sh
npm ci
npm run example -- https://session.flyby.network
```

This locks a counter for our public session, adds to it 120 times and releases it. It also moves test XLM in and out, and
links each transaction on Stellar. On 28 December 2026 it took 22 seconds to install and 65 to run.
[What it printed](evidence/example.txt).

While `npm start` runs, `npm run example` makes the same trip on your own session.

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
- the [`stellar` tool](https://developers.stellar.org/docs/tools/cli/install-cli), version 30 or newer. On a Mac, `brew install stellar-cli`.
  On Linux, this puts Stellar's ready-made one where `npm run contracts` looks first, in seconds and without `sudo`:

  ```sh
  curl -fsSL https://github.com/stellar/stellar-cli/raw/main/install.sh | sh -s -- --dir="$PWD/.tools/bin"
  ```

  It says that the folder isn't in your `PATH`. You can ignore that, as the build adds it.

  The files in `contracts/stellar` were built with version 30.0.1 and Rust 1.99.1. Others give other bytes.

## Who it's for

Teams with a contract on Stellar, or a plan for one, whose users can't wait for a ledger between two actions.

| You make | Start from | What it gives you | Don't use it if |
|---|---|---|---|
| A game with scores or prizes on Stellar | `dice` | Each move is a contract call, with random values. The score is committed | Players take turns and can wait five seconds |
| A market on short price moves | `predict` | Bets that land while the price still holds, settled by a contract that reads the price itself | You trade real assets, or need Stellar's pools in the same call |
| A shop or gallery that sells single items | `auction` | Sealed bids up to the last second. The buyer and the price end on Stellar | Bids come minutes apart, or our program mustn't see them early |
| A program that buys data or services | `budget` | One address it can pay, a total, a most at once and an end time, checked at every payment | It pays a few times a minute. A Stellar smart account can have a limit too, and keeps the money yours |
| Paid work or a service by the minute | `stream` | Pay by the second that can be paused, paid out to a Stellar account | You pay once a month. A normal payment is cheaper and trusts nobody |

`npm run new -- <name> --from dice` copies one: its two Rust contracts, their tests and its page.

**What it costs**

- **Stellar's fees** ([single transactions on testnet](evidence/fees.txt)): 0.018 to 0.043 XLM to lock a record, 0.0006 to 0.0075 for a commit,
  0.0011 to 0.0025 for a release. Commits go out once a ledger at most, so one of 0.00064 XLM in every ledger makes about 11 XLM a day.
- **Who pays them:** whoever locks pays for the lock, and the operator pays for commits and releases. On our public session that's us.
- **A server of your own**, if you don't want to use ours. Ours has 8 cores. A session keeps about 2 GB a day when idle
  ([measured](evidence/at-rest.txt)), and far more in use.
- **Trust.** Your users [trust whoever runs the session](#trust), and money there has no way out without them. So it isn't for real money.

## What's real, what's a stand-in

| Part | Real | Stand-in |
|---|---|---|
| Stellar | The hub, every app's contract and every transaction, on testnet | Nothing is on mainnet |
| Money | Test XLM moves through Stellar's own token contract | XLM from testnet's faucet, and test dollars that we issue |
| The session | Thruput's engine runs every contract call | One node and one operator, us. No other validators, and no council on the public session |
| Prices | Bitcoin's from Binance, XLM's from five exchanges, checked against two other sources | |
| Other players | Anyone can join | We run bots in Outgrow, Holdfast, Roulette, Coin flip, Up or down and Sealed bids. Most offers on Exchange come from our market maker |
| The bank | Tapline and Roulette pay from it by their contracts' rules | It's ours, and filled with test money |
| Budget | You sign the total and the limits on Stellar. The session's contract holds the program to them, and the one on Stellar compares the sum with them at the end. Your own program can spend one with `apps/budget/agent.ts` | Stellar has only the operator's word for the sum. The shop is a program of ours that sells free prices, and nothing makes it answer. The program runs in the page unless you run yours |
| Sealed bids | Bids, payment and the seller's money | What's for sale. Nothing is delivered, and a seller can bid too, also from another account |
| Holdfast | The rules, the shots and the scores | Plain shapes for its soldiers and guns. We bought some models, moves and sounds, and may not pass them on |

## What it uses of Stellar

New in 2026:

- **Protocol 30.** All 17 contracts in `contracts/stellar` are built for it, with [`soroban-sdk` 30.0.0](stellar/Cargo.toml#L13).
  `stellar contract info env-meta --wasm contracts/stellar/flyby_hub.wasm` prints the protocol. The clients use
  [`@stellar/stellar-sdk` 17.4.0](sdk/package.json#L15).
- **Passkey accounts.** Signing up makes a contract account with Smart Account Kit, which runs [OpenZeppelin's account code, 0.8](apps/passkey.ts#L8)
  ([its hash](https://github.com/stellar/smart-account-kit/blob/main/docs/deployments-stellar-accounts-0.8-2026-10-25.md)).
  [One such account](https://testnet.steexp.com/contract/CCJCR64JGUM2SBB4YLLIA5CCDHU47TGJ7MNPYHX32PKJKRPSSOAYLW6R) got Tapline's cash-out below.
  There's no seed phrase, and [the page pays the fees](apps/passkey.ts#L183) from a test key of its own.

From before:

- **Calls across contracts.** A commit saves the record and [calls another contract](stellar/hub/src/lib.rs#L556) in the same transaction. If that call fails, the
  commit stands ([test](stellar/hub/src/test.rs#L312)).
- **Oracles.** [Ours](apps/oracle/stellar/src/lib.rs#L152) answers through SEP-40. [A price guard](stellar/guard/src/lib.rs#L186)
  gives the median of the independent oracles that agree: Reflector, RedStone and Chainlink. It takes three within 2% of it,
  and ours can be the third. [An example](stellar/worth/src/lib.rs#L61) asks it. The session's feeds [check themselves against Reflector](gateway/src/main.ts#L180) too.
- **Wallets.** [Stellar Wallets Kit](apps/wallet.ts#L9) connects the others. Accounts that are contracts can deposit and cash out like any other.
- **Storage rent.** The hub [extends a record's life](stellar/hub/src/lib.rs#L778) at every save.

## On testnet

These succeeded on Stellar testnet, on 27 December 2026 unless it says otherwise. A new session can have a new hub, so they can be on
others than the public session's, which the [explorer](https://flyby.network/explorer/) names. The hubs in these tables run
`contracts/stellar/flyby_hub.wasm` byte for byte as of commit 4f2a6e8c, from before an operator could replace its keys. Its SHA-256 is
`c68a441865a1de0e140f4d6a28dd38005201ef1814fdedb786e9df4bd6ecd84d`. Hubs made since run the file as it is now.
For the public session's, the last two lines print the same hash, or the first of them prints the older one:

```sh
hub=$(curl -s https://session.flyby.network/status | grep -o '"hub":"[^"]*' | cut -d'"' -f4)
curl -s https://api.stellar.expert/explorer/testnet/contract/$hub | grep -o '"wasm":"[0-9a-f]*'
shasum -a 256 contracts/stellar/flyby_hub.wasm
```

| App | Transaction | What it shows |
|---|---|---|
| Counter | [9de006a0…](https://testnet.steexp.com/tx/9de006a09b070c5a4eca9974cd93c8c87ae16e9e7edf9d21cabb227ef8fbc95e) | A record is locked for the session |
|  | [e9969b00…](https://testnet.steexp.com/tx/e9969b00da2bdabafa54403972595ee0dcc4bfc2a933f2c6c905d0257bc9fd4f) | The same record is committed, and a call of a Stellar contract runs in that transaction |
|  | [06e29cdb…](https://testnet.steexp.com/tx/06e29cdb60dcfed714facbdf4c14c401581c4528b69f4c867a7c415eeb1004d0) | Its contract asks for its release |
|  | [2f3fe275…](https://testnet.steexp.com/tx/2f3fe2754f6f95b8025b9f8fa872e53e65e8c4223ae04383229e306aaa5210af) | It's released, two ledgers later |
| [Dice](https://dice.flyby.network), also [the example to copy](https://flyby.network/docs/templates/dice/) for random values | [dbfaf420…](https://testnet.steexp.com/tx/dbfaf420fb71e1ce9bd95f1d8ccf03b5612dd440f52ddcc069d94510fa5676e4) | A score is committed, and offered to the table of best pots in that transaction |
| Sealed bids | [002f8d5d…](https://testnet.steexp.com/tx/002f8d5d12a68eea64adf0db6e58160cce84506724c392d34cc5e968c2a750c2) | The lot is released with the result when the sale ends. Nobody asked for it on Stellar |
| Budget | [9ce82f04…](https://testnet.steexp.com/tx/9ce82f04572fb5d87d30f65664298d2c3318c1557bb1d1ba0452fb9425b8dfd3) | A budget is released, one ledger after it was asked for |
| Stream | [ca9cfb5d…](https://testnet.steexp.com/tx/ca9cfb5d8286a8f2a2f93669caaa4b57489100c026fd8d737615d3138accd561) | A stream is released, one ledger after it was asked for |
| Up or down | [782fe9fb…](https://testnet.steexp.com/tx/782fe9fb409f06978192fac715051fc98442ba0b1bf4aacb8f16968fca184a8f) | The last round is committed, and the record stays on the session |
| Roulette | [88274da9…](https://testnet.steexp.com/tx/88274da9458926692699b008ad8f3a112bcb45986ba2faa4d529bf44f2d16b7e) | The latest numbers are committed after a ball |
| Coin flip | [5dd81ad7…](https://testnet.steexp.com/tx/5dd81ad7d2d493b9202fb2f0b8eacf79b431afac002e0255a4cc25ee8578a26f) | The count of landed coins and of heads is committed after a flip. It's on the same hub as Roulette's (28 December) |
| Outgrow | [4a8317f4…](https://testnet.steexp.com/tx/4a8317f43f6f9057d166cec5098384a85e52472279809c5c3b74b018ce4f68ba) | The table of its best players is committed after a cash-out (28 December). The game's code is in `apps/engulf`, after its first name |
| Holdfast | [d67e8f3f…](https://testnet.steexp.com/tx/d67e8f3fda2f145e2ce708357c5ea506d79fe6efa4b6fe6d1ca645cb5e0ebbd8) | The table of winners is committed after a round, here in Europe (28 December), also on Roulette's hub |
| Exchange | [1bb45451…](https://testnet.steexp.com/tx/1bb454511e8554182739908533229a83a8793efac50e76893296273c77364c25) | The last price, the best offers and the totals are committed after trades (28 December). This one is on another session's hub, [`CAPT2EQS…WJLFU`](https://testnet.steexp.com/contract/CAPT2EQSL7NQV6LHP6LNVQRH26D6PWKYSCFFXDCIM63LEEFH7N3WJLFU), of the same commit |
| Oracle | [375d679e…](https://testnet.steexp.com/tx/375d679e5418159cece84252b3a0dc41a7e92ecd66565f1fdc80a10b8947702b) | Both prices are committed, for any contract to read |
| Price check | [66c90cee…](https://testnet.steexp.com/tx/66c90ceeb1dc5f6af67099d321de09a35dd5632f91c6d17ca2f5a39e24f45bb6) | An earlier `stellar/worth`, from before the price guard, reads our oracle and Reflector, and says what 1,000 XLM are worth: 111.66 dollars (28 December) |
| Tapline | [1a0d3a60…](https://testnet.steexp.com/tx/1a0d3a6061507a579ba8e4413d2a4409310efc9ed9c0035222c5b0cba6a02f4b) | 997 test dollars are cashed out to an account that is a contract (26 December) |
| Tokens, for any app | [20daf08a…](https://testnet.steexp.com/tx/20daf08a7dce6593e0cd1dc3b8160f5d4848176eaa3dc2dbc630a328d83c1d8a) | 1,000 XLM is deposited: the hub holds it |
|  | [16278e05…](https://testnet.steexp.com/tx/16278e05aeebcb6158ad59dfdeeb0df41b18589ea43013850a2531206e46ebb4) | The same player cashes it out, 15 seconds later |

### When the operator cheats or disappears

On 28 December 2026 we killed an operator of our own for good, then used its keys to cheat. This was on
[a new hub](https://testnet.steexp.com/contract/CDCESBC7UME2UTXBTYXHTHQFETNZZZ7UM2VTBTEL2VHVTHD6VC2KSKAP) of the same commit. You can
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
Count them yourself in about a minute: `node evidence/pace.mjs https://session.flyby.network 1`.
With 200 players at once a fresh session made 73 to 81, and with nobody there it makes one or two.

With our engine, on the server that runs our apps:

- A tap on Tapline from a home took 67 ms at the median and 124 ms at worst ([28 December](evidence/taps.txt)). Of 40 clicks 38 were
  confirmed, and the page said why of the other two. The page shows how long your own last tap took.
- An offer on Exchange took 66 ms to place and 65 ms to cancel. In Stellar's own order book the same offer took 4.1 and 3.5 seconds, sent
  at random moments between two ledgers (medians of 20, [28 December](evidence/offers.txt)).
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
- **The session** runs [Thruput's engine](#project-thruput) on one node.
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
With our build a session's `/status` says `"onDemand":true`, otherwise it leaves that out. It also hands out its contracts' code,
and `node evidence/code.mjs https://session.flyby.network` compares that with `contracts/engine`. Both are the session's own word.
From outside you can't prove which engine or code it runs.

The public session runs it with [our patches](fast-engine), for Linux on x86-64. Each patch says at its top what it does, and
what it means for a power cut where that matters. [Our build](https://github.com/FlybyNetwork/flyby/releases/tag/engine-flyby.1)
needs glibc 2.39 or newer, so Ubuntu 24.04 or Debian 13:

```sh
curl -fsSLO https://github.com/FlybyNetwork/flyby/releases/download/engine-flyby.1/flyby-engine-linux-x86-64.tgz
echo "1ba0e1c7761c6920f581ffb04fea56fd578e25cf260a7fac3396c12d3b09506b  flyby-engine-linux-x86-64.tgz" | sha256sum -c
mkdir .engine && tar -xzf flyby-engine-linux-x86-64.tgz -C .engine
FLYBY_ENGINE=.engine npm start      # for live/compose.yaml, FLYBY_ENGINE=/flyby/.engine
```

To build the same files yourself: `docker build --platform linux/amd64 --build-arg JOBS=1 --output type=local,dest=.engine fast-engine`.
From an empty cache that took 50 minutes on 4 threads of a PC, 3.7 GB of memory and 7.1 GB of disk. Have 8 GB of memory and 10 GB
of disk free. On 28 December it gave the same three files as the download, byte for byte ([their hashes](evidence/engine-build.txt)).

## Related work

Moving a contract's state to a faster chain and back isn't our idea. These do that, or something close:

- [MagicBlock's Ephemeral Rollups](https://docs.magicblock.gg/pages/ephemeral-rollups-ers/introduction/ephemeral-rollup), Solana: an account is delegated to a fast validator, committed and given back.
- [NorthStar](https://docs.northstar.sonicsvm.org/), Solana, on a devnet: accounts are locked for a session, and the owner can take them back after a time limit.
- [Hydra](https://hydra.family/head-protocol/docs/protocol-overview), Cardano: a small group locks funds and transacts off the chain. Every member signs each new state.
- [Caravel](https://github.com/wmendes/caravel), Stellar testnet: app chains that run Soroban code. Validators run every block again and sign checkpoints for Stellar.
- [SoroDOOM](https://github.com/kalepail/sorodoom), Stellar testnet: a game whose Soroban contract runs off the ledger. The replay and a hash of the final state are stored on Stellar.

We found no other project that borrows a record from a contract on Stellar and gives it back. Two things had to be different from MagicBlock:

- **Two contracts.** On Solana the fast chain runs the same program. Thruput's engine can't run a Soroban contract, as it
  [takes another format](https://www.thruput.network/docs/architecture/coming-from/stellar/): [contracts on a session](contracts/engine) are RISC-V programs, and
  [those on Stellar](contracts/stellar) are Wasm. So an app has one of each, and [the hub](stellar/hub/src/lib.rs#L436) and
  [the port](engine/port/src/lib.rs#L137) carry the record between them. Stellar can't run the session's rules again. Some contracts there
  check the result: Budget's and Stream's note a sum that the signed terms don't allow, and Tapline's refuses totals that can't be right.
- **The lock.** On Solana the account gets another owner for that time. A Soroban contract's storage
  [can't change owner](https://developers.stellar.org/docs/learn/fundamentals/contract-development/storage/persisting-data), so the hub
  keeps the locked copy, and [your contract refuses changes](stellar/counter/src/lib.rs#L55) until the hub [gives the record back](stellar/hub/src/lib.rs#L532).

## Trust

The main limits are here, and more are on the [security page](https://flyby.network/security/). Each app's own are on its pages.

- **The operator** orders the calls, signs the commits, sets the clock and posts [the prices](https://flyby.network/docs/prices/).
  Stellar doesn't check its work, and there are no fraud proofs. A bad one could commit a wrong state or pay its deposits out
  wrongly, but never more of a token than was deposited with it. It can't touch another operator's records or tokens.
- **[A council](https://flyby.network/docs/council/)** runs every block again, and the hub then takes nothing the operator signs alone
  (`npm start -- --council 2`). [One with four members](evidence/council.txt) on testnet signed a counter's commits and refused a wrong
  count, with links to the transactions, and `node evidence/council.ts` does it again. We ran all four ourselves, so that shows the
  check works, not that anybody independent does it. A council only helps if different people run it. Members have no stakes. The public session has none yet.
- **Keys.** An operator can [replace its signing keys](https://flyby.network/docs/operator/#new-keys), about a day after it says so on
  Stellar. That takes the owner's account and as many of the present keys as a payment does, so it helps a council whose other keys
  are safe. Without a council, whoever steals the operator's key can still take every deposit. If the operator's key or the session's
  disk is lost, deposits stay in the hub. Hubs from before this change keep their keys for good.
- **If the operator goes silent**, an app can take its record back about an hour after asking, as of the last commit. Tokens
  and the auction's records can't leave.
- **[Random values](https://flyby.network/docs/random/)** have a proof, but the operator learns them first. It could refuse to answer,
  or steer a value that players share with a last bet of its own. In Roulette no bet can move the number, but the operator knows it before
  bets close and could refuse a winning one. In Coin flip it could be the person you flip against and pick
  a seed that wins, let whoever joins a waiting player win, or not answer when its own bot would lose. The player then gets their
  stake back.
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
- History is never trimmed: about 2 GB a day idle ([measured](evidence/at-rest.txt)), far more in use, and more again with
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

**Flyby is these four folders.** Read `stellar/hub/src/lib.rs`, `engine/port/src/lib.rs` and `gateway/src/bridge.ts` first.
They're the core, about 1,700 lines.

- `stellar/`: the hub, `hub/src/lib.rs`, with the SDK for contracts on Stellar, the price guard and an example that asks it.
- `engine/`: the session's side. The port, `port/src/lib.rs`, with tokens, timers, random values and the SDK for contracts there.
- `gateway/`: the program between the two. Commits go through `src/bridge.ts`, and a council member is `src/member.ts`.
- `sdk/`: the TypeScript client. `examples/counter.ts` uses it without a page.

**Built on it:**

- `apps/`: a folder for each of [our apps](https://flyby.network/apps/), the templates and the price oracle. The files beside those folders
  are what the apps share. Start with `signin.ts` (signing in), `account.ts` (deposits and cash-outs), `wallet.ts` (wallets) and
  `launch.ts` (puts an app on both chains).
- `apps/holdfast/`: a big game, and more than half of the code here. The parts to read are its contract, `contract/src/`, and its link to the
  session, `page/src/link/link.ts`. Run it with `npm start -- --apps holdfast`. A few tables in its code are numbers that we measured on the
  soldier we bought: how it stands, aims, swims, turns and strides.
- `site/`: flyby.network and its docs. `live/`: how we serve the public session.
- `contracts/`: the built contracts, so running Flyby needs no contract build. `fast-engine/`: our engine patches.

![Holdfast as it is played: a shot over a rifle hits an opponent in the gate of a hall](site/src/clips/holdfast.jpg)

### Tests

`npm test` needs Docker for a private Stellar network. Stop your session first, as the private one uses the same ports. Only the
templates' test needs what [building contracts](#your-own-app) does.

```sh
npm start -- --network local   # once, until every page is up, then Ctrl-C. Port 8400 has to be free
npm test                       # most of the TypeScript: what the apps share, each app, the gateway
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
- For a hole that could cost somebody something, see [SECURITY.md](SECURITY.md).

## Docs

[Quickstart](https://flyby.network/docs/quickstart/), [sessions](https://flyby.network/docs/concepts/),
[running an operator](https://flyby.network/docs/operator/), and [skill.md](https://flyby.network/skill.md) for a coding agent.

## Licence

Apache 2.0. Thruput is also Apache 2.0 and installed separately. The patches in `fast-engine` are to its code.
