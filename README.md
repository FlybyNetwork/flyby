# Flyby

![Flyby: Build for the real-time economy. A record is locked for a session, committed and released](site/public/og.png)

Changes on Stellar take effect with a ledger, about every five seconds. Flyby lets a Stellar contract change many times a second, for a live
market, a program that pays all day, or a game. Stellar holds the money and settles it.

1. **Lock.** Your contract on Stellar locks one of its records, such as an order book or a budget.
2. **Change.** A second contract of yours changes it in a *session*, a fast chain beside Stellar. While people use it, it makes a
   new block about every 10 ms on our server ([measured](#speed)).
3. **Commit.** The session's operator signs the record's new state and saves it on Stellar when you ask, at most once a ledger.
4. **Release.** Your contract on Stellar gets the record back, as the session left it.

- **Try it:** [send a counter](https://flyby.network/fly/) to our public session and back, or open [an app](#who-its-for).
- **Whom you trust:** the operator of the session. You can [be one yourself](https://flyby.network/docs/operator/). Stellar checks its signature, not its work. If it goes silent, your contract can take
  its record back about an hour after asking, but deposited tokens can't get out that way. [More on trust](#trust)
- **State:** an unaudited prototype on testnet. It runs the engine of [Project Thruput](#project-thruput), a technology preview.

## How to run

```sh
git clone https://github.com/FlybyNetwork/flyby
cd flyby
npm start        # then open http://localhost:5172/fly/ and send the counter up
```

This starts a session on Stellar testnet, the site and eleven apps. `Ctrl-C` stops them.

- **Set-up:** Node 22.18 or newer and [Rust](https://rustup.rs). With only Docker, use `docker compose up` instead.
  Its first start compiles the session engine too: every page was up after 3 minutes and 21 seconds on a PC with 16 threads. A smaller machine takes longer.
- **Environment variables and keys:** none needed. Testnet's faucet pays for the test accounts it makes.
- **Machine:** 8 GB of memory and well over 10 GB of free disk.
- **Time:** 3 minutes and 38 seconds from a fresh clone until every page was up, on a clean Linux PC ([each step](evidence/first-start.txt)).
- Ports 5172, 8787 and 8788 have to be free. The apps are at 5171, 5173, 5175 to 5179 and 5181 to 5184.
- `npm start -- --apps site,tapline` starts only those two. Holdfast needs WebGPU.

The terminal prints the address of every page. [More on running it](https://flyby.network/docs/local/)

### Check our session

```sh
npm ci
npm run example -- https://session.flyby.network
```

This takes a counter and test XLM through our public session and back, and links each transaction on Stellar
([what it printed](evidence/example.txt)).

### Your own app

```sh
npm run new -- garden              # makes apps/garden: both contracts, their deployment and a page
npm run contracts -- garden        # builds the contracts, and again after you change them
npm run dev -w @flyby/garden       # with `npm start` running: deploys them and opens the page on port 5180
```

Without this repository, `npx --allow-remote=root https://flyby.network/flyby-sdk.tgz garden` makes the same as a project of its own, which uses
our public session. With Rust installed, it took about 4 minutes until the app was on our session ([each step](evidence/own-project.txt)). [How to add the SDK and the crates to a project you have](https://flyby.network/docs/quickstart/#your-own-project).

It starts as a counter, which [Your first app](https://flyby.network/docs/first-app/) changes step by step. `--from stream` copies one of
[five other templates](https://flyby.network/docs/templates/). To build contracts you also need:

- `rustup target add wasm32v1-none`
- the [`stellar` tool](https://developers.stellar.org/docs/tools/cli/install-cli), version 30 or newer. On a Mac, `brew install stellar-cli`. On Linux:

  ```sh
  curl -fsSL https://github.com/stellar/stellar-cli/raw/main/install.sh | sh -s -- --dir="$PWD/.tools/bin"
  ```

  `npm run contracts` looks there first, so ignore its hint about your `PATH`.

## Who it's for

Teams whose app changes many times a second. In a session people act without a fee or a wallet prompt. Somebody who quotes on an exchange and moves their offers four times a
second makes 4 × 86,400 = 345,600 moves a day. A ledger about every five seconds makes 86,400 / 5 = 17,280 a day, so at most 1 move in 20 could
take effect before the next. In a session each has 250 ms, about 25 blocks. Deposits, cash-outs and the market's record stay on Stellar.
[The whole count](https://flyby.network/use/#worked)

| App | What it is | What the session adds |
|---|---|---|
| [Exchange](https://exchange.flyby.network) | An order book for XLM | An offer took [65 ms](evidence/offers.txt) to place, without a fee |
| [Stream](https://stream.flyby.network) | Pay by the second | A pause stops the pay in the next block |
| [Budget](https://budget.flyby.network) | A program spends within your limits | Many payments a second, each checked against the limits |
| [Tapline](https://tapline.trade) | Pays if Bitcoin's price touches the square you tapped | A square stays open until one second before its time starts |
| Sealed bids | An auction with hidden bids | Bidders get no wallet prompt, and a program opens the bids |
| Up or down | Where is Bitcoin in 10 seconds? | A bet starts at the price of the press |
| [Holdfast](https://holdfast.flyby.network) | A shooter for eight | Up to forty calls a second from each player, and a contract checks them all |
| Outgrow | Sixteen cells eat each other | The contract moves everyone twenty times a second |
| Roulette | One table for everyone | A chip or an Undo counts at once, in a round that takes bets for 11 seconds |
| Coin flip | Double or nothing | The random value comes a few blocks after the stake |
| Dice | Bank your pot before you roll a one | A roll takes a few blocks and no wallet prompt |

[Stellar by itself is better](https://flyby.network/use/#choose) for payments, votes, steady pay, longer bets and most trading of real assets.
For a few payments a minute a smart account there is better than Budget: it can have a limit, and you keep the money.

[Which template fits](https://flyby.network/docs/templates/#fit), and [what it costs](https://flyby.network/docs/project/#costs): on testnet
[0.018 to about 0.10 XLM](evidence/fees.txt) to lock a record, and 0.0006 to 0.042 for a commit, which the operator pays.
The first lock with new contract code also pays to keep that code: 2.75 XLM for our counter's.

## How it works

<picture>
  <source media="(max-width: 500px)" srcset="site/public/how-it-works-tall.svg" />
  <img src="site/public/how-it-works.svg" width="1000" alt="Your contract on Stellar locks a record in the hub, the gateway carries it to a session contract, and signed commits come back." />
</picture>

- **You write two Rust contracts.** A Soroban contract owns the record on Stellar. The other, written with [Thruput](https://github.com/thruputchain)'s SDK, changes it on the session.
- **The hub** on Stellar holds the locked records and deposited tokens. It takes only commits signed by the
  record's operator, in order, once each.
- **The port** on the session gives your contract there its records, and takes its commits.
- **The gateway** runs the engine on one node, connects the two chains and serves apps. It can restart without losing or repeating a
  record, a deposit or an action.
- **Regions.** A session runs in one place, and distance adds to every call. We run two, each with a hub of its own: every app is in Europe, and
  Holdfast is in the US too. Players in different regions don't meet.

## Project Thruput

A session runs the engine of [Project Thruput](https://www.thruput.network/). The Stellar Development Foundation, which supports Stellar,
[introduced it](https://stellar.org/blog/foundation-news/introducing-stellar-project-thruput) as a preview on 28 October 2026. Transactions
in one block can run side by side, even when they change the same data, and have no fee. Thruput has only a development network so far, and how
it will relate to Stellar's network [isn't decided](https://www.thruput.network/docs/architecture/).

- **The work of Thruput's developers:** the engine, the Rust SDK for session contracts, the TypeScript client under our SDK for pages, and the command-line tool. We thank them for it.
- **Ours:** the hub, the port, the gateway, the council, our SDKs, and [28 patches](engine-patches) for how a session uses the engine: short
  blocks, many small calls, one machine. The public session runs with them, `npm start` with Thruput's release ([both measured](evidence/README.md#speed)).
  [Run or build it with the patches](https://flyby.network/docs/operator/#our-engine)

## What's real, what's a stand-in

The hub, every app's contract and every transaction are on Stellar's testnet. Prices are real: Bitcoin's from Binance, XLM's from five
exchanges, checked against two other sources. These are stand-ins:

- **Money:** XLM from testnet's faucet, and test dollars that we issue. We fill the banks of Tapline, Roulette and Up or down.
- **The operator:** us, with one node for each session and no council.
- **Players:** we run bots in Outgrow, Holdfast, Roulette, Coin flip and Sealed bids. All offers on Exchange are our own market maker's until others come.
- **Shops:** Budget's shop is a program of ours that sells free prices, and nothing makes it answer. The program that buys runs in the page, unless
  you run [your own](apps/budget/agent.ts). Nothing is delivered in Sealed bids, and a seller can bid too, also from another account.
- **Holdfast's looks:** a clone shows plain shapes for the soldiers, hands and guns, as we may not pass on the models, moves and sounds we bought.
  The [live game](https://holdfast.flyby.network) shows the full look.

## What it uses of Stellar

- **Protocol 30:** all 17 contracts in `contracts/stellar`, with [`soroban-sdk` 30.0.0](stellar/Cargo.toml#L15) and
  [`@stellar/stellar-sdk` 17.4.0](sdk/package.json#L13).
- **Passkey accounts** without a seed phrase: Smart Account Kit with [OpenZeppelin's account code, 0.8](apps/passkey.ts#L8).
  [The page pays the fees](apps/passkey.ts#L183). [Stellar Wallets Kit](apps/wallet.ts#L9) connects the other wallets.
- **Calls across contracts:** a commit [calls another contract](stellar/hub/src/lib.rs#L556) in the same transaction. If that
  fails, the commit [stands](stellar/hub/src/test.rs#L312).
- **Oracles:** [ours](apps/oracle/stellar/src/lib.rs#L152) answers through SEP-40. [A price guard](stellar/guard/src/lib.rs#L186) gives the median of
  those of Reflector, RedStone and Chainlink that agree within 2%. It needs three that agree, and ours may be the
  third. A price of the last two can be up to 25 hours old, as they write when it has moved 0.5% or once a day. None of our apps settles by the guard yet, only [an example](stellar/worth/src/lib.rs#L61) asks it.
- **Storage rent:** the hub [extends a record's life](stellar/hub/src/lib.rs#L778) at every save.

## On testnet

A counter's trip on 28 December 2026. [Every app has such a transaction](evidence/README.md#transactions), and
[our session's hub](https://testnet.steexp.com/contract/CDMH7G2TVU3CT5EP3PHPKI2SADHLYGXZI5A3AC6NN4JODRYHSZI2HJ3X) runs `contracts/stellar/flyby_hub.wasm`
byte for byte.

| Transaction | What it shows |
|---|---|
| [08817ffa…](https://testnet.steexp.com/tx/08817ffa6808a344c6a478c0c5dd1f5d1342f42ac6be407020eb22ba7d7a85a4) | A record is locked for the session |
| [22e208d6…](https://testnet.steexp.com/tx/22e208d62ea3e1103cf56fb3e80ffbfdf244f9a045de29f78017c1c6d2935559) | It's committed, and a call of a Stellar contract runs in that transaction |
| [d9e6b982…](https://testnet.steexp.com/tx/d9e6b98225c2bbe26bbb9b2b9c8d171e30c4a543b10b9087ca0e3416327bf38d) | Its contract asks for its release |
| [8b53d411…](https://testnet.steexp.com/tx/8b53d4116b1514e88759643531909d66991b87514e565f532a17f533ef4f0ce1) | It's released, two ledgers later |

### When the operator cheats or disappears

On 28 December 2026 we killed an operator of our own for good, then used its keys to cheat. An hour after asking,
[the owner took the counter back](https://testnet.steexp.com/tx/409a361510ab2a438ae41888503812e403f78e719a3c30a687eb3c00d1d869b0) without the operator,
as of the last commit. What came after that is lost. The owner's 30 XLM [are still in the hub](https://testnet.steexp.com/tx/befd569d7d7c0652717756f4acc07c1b550fab7516a4d360f961ddd05decf441).
The hub refused [eight wrong calls](evidence/README.md#the-way-out), such as a forged signature. It can't tell a wrong state from a right one
if the operator signed it.

### Speed

- With a page open, our public session made a new block every [9.6 ms](evidence/pace.txt) over ten minutes on 28 December. In a Holdfast match with seven
  players, all ours and four of them bots, it made one every [12 ms](evidence/pace-match.txt) on the 29th.
- With 50 users on the same server, so without a network, a fresh session took 8 ms for a block on the 27th. With 200 it took 12 to 14 ms, and 134 for a
  call. It had 27 of our [28 engine patches](engine-patches). [All measurements, also with `npm start`'s engine](evidence/README.md#speed)
- A tap on Tapline from a home took 67 ms at the median and 124 ms at worst ([28 December](evidence/taps.txt)).

## Related work

Moving a contract's state to a faster chain and back isn't our idea:

- [MagicBlock's Ephemeral Rollups](https://docs.magicblock.gg/pages/ephemeral-rollups-ers/introduction/ephemeral-rollup), Solana: a fast validator borrows an account, commits it and gives it back.
- [NorthStar](https://docs.northstar.sonicsvm.org/), Solana, on a devnet: accounts are locked for a session, and the owner can take them back after a time limit.
- [Hydra](https://hydra.family/head-protocol/docs/protocol-overview), Cardano: a small group locks funds and transacts off the chain. All sign each new state.
- [Caravel](https://github.com/wmendes/caravel), Stellar testnet: app chains that run Soroban code. Validators run every block again and sign checkpoints for Stellar.
- [SoroDOOM](https://github.com/kalepail/sorodoom), Stellar testnet: a game whose Soroban contract runs off the ledger. The replay and a hash of the final state are stored on Stellar.

We found no other project that borrows a record from a contract on Stellar and gives it back. Two things had to be different from MagicBlock:

- **Two contracts.** On Solana the fast chain runs the same program. Thruput's engine
  [takes another format](https://www.thruput.network/docs/architecture/coming-from/stellar/) than Soroban. So an app has a contract for each, and
  [the hub](stellar/hub/src/lib.rs#L436) and [the port](engine/port/src/lib.rs#L137) carry the record between them. Stellar can't run the session's rules again. Some
  contracts there check the result: Budget's and Stream's note a sum that the signed terms don't allow, and Tapline's refuses totals that can't be right.
- **The lock.** On Solana the account gets another owner for that time. A Soroban contract's storage
  [can't change owner](https://developers.stellar.org/docs/learn/fundamentals/contract-development/storage/persisting-data), so the hub
  keeps the locked copy, and [your contract refuses changes](stellar/counter/src/lib.rs#L55) until the hub [gives the record back](stellar/hub/src/lib.rs#L532).

## Trust

The most serious limits are here. The [security page](https://flyby.network/security/) has the rest, and each app's pages have its own.

- **One operator** runs a session, on one node. It orders the calls, signs the commits, sets the clock and posts the prices.
  Stellar doesn't check its work, and there are no fraud proofs. A bad one could commit a wrong state or pay its deposits out
  wrongly, but never more of a token than was deposited with it. It can't touch another operator's records or tokens.
- **Deposits have no way out without it.** If it goes silent, records can be taken back about an hour after asking, as of the last commit.
  Tokens and the auction's records can't. So don't use it for real money.
- **Keys.** An operator can [replace its signing keys](https://flyby.network/docs/operator/#new-keys), about a day after it says so on
  Stellar. That takes the owner's account and as many of the present keys as a payment does, so it helps a council whose other keys
  are safe. Without a council, whoever steals the operator's key can still take every deposit. If the operator's key or the session's
  disk is lost, deposits stay in the hub. Nobody can pause cash-outs there. Hubs from before this change keep their keys for good.
- **[A council](https://flyby.network/docs/council/)** runs every block again and has to sign too. The public session has none yet. One of four on
  testnet [refused a wrong count and a theft](evidence/council.txt). On our patched engine it kept up with a block every 10 ms, with engines
  that didn't wait for the disk. We ran all four. It only helps if different people do.
- **Or check it yourself.** `npm run witness -- --session https://session.flyby.network --to 10000` runs the session's first
  10,000 blocks again on your own machine, and compares every commit and cash-out that reached Stellar by then. That took 15 minutes on a PC,
  or 5 with `--dir /dev/shm/witness` on Linux. If you never ran `npm start` in this folder, run `npm ci` first. A larger number checks more. It doesn't stop a wrong one, it
  [shows it afterwards](https://flyby.network/docs/council/#witness).
- **Random values** have a proof, but the operator learns them first and could [use that](https://flyby.network/security/#operator), in Roulette and
  Coin flip too.
- **The engine** is a technology preview, and Thruput has only a development network so far. A session is one node of it, `thruput node`, which its
  own help calls "a local development node". Which engine and code it runs [can't be proven](https://flyby.network/docs/operator/#our-engine).
- **Passkey accounts:** the library behind them hasn't been audited, and our apps may not notice if somebody else can spend from one. Keep only
  test money there.

### Unfinished

- **History is never trimmed:** about 2 GB a day idle ([measured](evidence/at-rest.txt)), far more in use. At full speed,
  [start a new session](https://flyby.network/docs/operator/) every two days.
- **Not built:** [a way out for deposits](https://flyby.network/security/#way-out), private sessions, one session across regions, disputes.
- **One transaction of commits a ledger** for each operator, for one app at a time, and one cash-out. [All limits](https://flyby.network/docs/reference/limits/)
- **Tapline's odds** [can be beaten](https://tapline.trade/odds/) by someone who sees Binance's prices first. In Holdfast
  [a changed page can aim by machine](https://holdfast.flyby.network/about/#cannot).
- **After declining to end a stream,** look whether the pay is paused or running: [Stream's page](https://stream.flyby.network) shows it.

## Repository

**The core is 2,935 lines in four files** (`wc -l`). Read them first:

| File | Lines | What it does |
|---|---|---|
| [hub/lib.rs](stellar/hub/src/lib.rs) | 832 | The hub: locks records, checks commits, holds deposits |
| [port/lib.rs](engine/port/src/lib.rs) | 201 | The port, the hub's other half on the session |
| [bridge.ts](gateway/src/bridge.ts) | 901 | The bridge: carries records, commits and tokens between the two |
| [member.ts](gateway/src/member.ts) | 1001 | A council member: runs every block again before it signs |

- `stellar/`, `engine/`, `gateway/` and `sdk/` are Flyby. `contracts/` has the built contracts, `engine-patches/` our patches to Thruput's engine.
- `apps/` has a folder for each app and the price oracle. The files beside those are shared, such as `signin.ts` and `account.ts`.
  `site/` is flyby.network, `live/` how we serve it.
- `apps/holdfast/` is one big game, about half of the code here.

![Holdfast as it is played: a shot over a rifle hits an opponent in the gate of a hall](site/src/clips/holdfast.jpg)

### Tests

`npm test` needs Docker for a private Stellar network. Stop your session first, as it uses the same ports.

```sh
npm start -- --network local   # once, until every page is up, then Ctrl-C. Port 8400 has to be free
npm test                       # most of the TypeScript: what the apps share, each app, the gateway
(cd stellar && cargo test)     # the hub and the apps' Stellar contracts
(cd engine && cargo test)      # session contracts, the apps' rules
npm run check:templates        # an app from every template. Needs what building contracts does
```

[One test](gateway/test/crash.test.ts) kills the gateway five times while it's in use, then counts every token.
[In another](gateway/test/council.test.ts) the operator lies.

## Contributing

Send pull requests after the tests above. If you change a contract, commit what `npm run contracts` builds: CI checks that you did, but doesn't
build it again. For a bug, open an issue with your commit and what the gateway printed. A hole that could cost somebody something goes to
[SECURITY.md](SECURITY.md). [Anything can still change](https://flyby.network/docs/project/). More is in the
[docs](https://flyby.network/docs/), and in [skill.md](https://flyby.network/skill.md) for a coding agent.

## Licence

Apache 2.0, like Thruput, which is installed separately. The patches in `engine-patches` are to its code. In Holdfast, sounds, models and
fonts from others keep their own licences: [credits.json](apps/holdfast/page/src/play/credits.json) names those that ask for credit.
