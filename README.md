# Flyby

![Flyby: Build for the real-time economy. A record is locked for a session, committed and released](site/public/og.png)

Flyby lets a Stellar contract change many times a second, for a live market, a program that pays all day, or a game. Changes on
Stellar take effect with a ledger, about every five seconds. Stellar still holds the money and settles it.

1. **Lock.** Your contract on Stellar locks one of its records, such as an order book or a budget.
2. **Change.** A second contract of yours changes it in a *session*, a fast chain beside Stellar. On our server it
   makes a new block [about every 10 ms](#speed) while people use it.
3. **Commit.** The session's operator signs the record's new state and saves it on Stellar when you ask, at most once a ledger.
4. **Release.** Your contract on Stellar gets the record back, as the session left it.

To try it, [send a counter](https://flyby.network/fly/) to our public session and back, or open [an app](#who-its-for).

It's an unaudited prototype on testnet, on the engine of [Project Thruput](#project-thruput), a technology preview. Its two main limits:

- **One operator signs alone.** On the public session that's us. Stellar checks its signature, not its work.
- **If the operator goes silent, what came last is lost.** Players take out their tokens about a day after asking, as of results it posts
  every five minutes. Our apps' contracts can take their
  records back about an hour after asking, as of the last commit. [Sealed bids](https://flyby.network/docs/templates/auction/#limits) can
  only once the operator is closed, a day after asking. So don't use it for real money.

[More on trust](#trust), and [what isn't built](#unfinished).

## How to run

```sh
git clone https://github.com/FlybyNetwork/flyby
cd flyby
npm start
```

Then open http://localhost:5172/fly/ and send the counter up.

This starts a session on Stellar testnet, the site and eleven apps. The terminal prints the address of every page, and `Ctrl-C` stops them.

- **Set-up:** Node 22.18 or newer. `npm start` fetches the engine for Linux on x86-64 and for Macs with an Apple chip. On an
  [older or other system](https://flyby.network/docs/operator/#our-engine) it builds Thruput's release, and needs [Rust](https://rustup.rs).
  With only Docker, use `docker compose up`. Its first start [takes longer](https://flyby.network/docs/local/) on a small machine.
- **Environment variables and keys:** none needed. Testnet's faucet pays for the test accounts.
- **Machine:** 8 GB of memory and well over 10 GB of free disk.
- **Time:** 3 minutes and 38 seconds on a clean Linux PC, until every page was up ([each step](evidence/first-start.txt)). 86 seconds of
  that went into building Thruput's release, which isn't needed where there's an engine to fetch.
- Ports 5172, 8787 and 8788 have to be free. The apps are at 5171, 5173, 5175 to 5179 and 5181 to 5184.
- `npm start -- --apps site,tapline` starts only those two. [More on running it](https://flyby.network/docs/local/)
- **Holdfast:** open http://localhost:5181 in a browser with WebGPU. Without one, its start page still plays a recorded match, and
  `npm run match` in a second terminal has eight bots play a round on your session. It prints their scores, what the contract refused and
  a link to the win on Stellar, and ends within minutes.

### Check our session

```sh
npm ci
npm run example -- https://session.flyby.network
```

It sends a counter and test XLM through our public session and back, and links each transaction ([what it printed](evidence/example.txt)).

### Your own app

```sh
npm run new -- garden
npm run contracts -- garden
npm run dev -w @flyby/garden
```

The first makes `apps/garden`: both contracts, their deployment and a page. The second builds the contracts, also after you change them.
The third, with `npm start` running in another terminal, deploys them and opens the page on port 5180.

Without this repository, `npx --allow-remote=root https://flyby.network/flyby-sdk.tgz garden` makes the same as a project of its own.
It uses our public session. With Rust installed, this and the three commands after it took about 4 minutes
([each step](evidence/own-project.txt)). You can also
[add the SDK to a project you have](https://flyby.network/docs/quickstart/#your-own-project).

It starts as a counter, which [Your first app](https://flyby.network/docs/first-app/) changes step by step. `--from stream` copies
[another template](https://flyby.network/docs/templates/). If you have a Soroban contract,
[lend one of its records](https://flyby.network/docs/from-soroban/), as `apps/offer` does with one of Stellar's examples.

To build contracts you also need:

- `rustup target add wasm32v1-none`
- the [`stellar` tool](https://developers.stellar.org/docs/tools/cli/install-cli), version 30 or newer. On a Mac, `brew install stellar-cli`. On Linux:

  ```sh
  curl -fsSL https://github.com/stellar/stellar-cli/raw/main/install.sh | sh -s -- --dir="$PWD/.tools/bin"
  ```

  `npm run contracts` looks there first, so ignore its hint about your `PATH`.

## Who it's for

Teams whose app changes many times a second. In a session people act without a fee or a wallet prompt.

Take somebody who quotes on an exchange and moves their offers four times a second. With a ledger about every five seconds, at most
1 move in 20 could take effect before the next. In a session all of them can. [The whole count](https://flyby.network/use/#worked)

| App | What it is | What the session adds |
|---|---|---|
| [Exchange](https://exchange.flyby.network) | An order book for XLM | An offer took [65 ms](evidence/offers.txt) to place |
| [Stream](https://stream.flyby.network) | Pay by the second | A pause stops the pay in the next block |
| [Budget](https://budget.flyby.network) | A program spends within your limits | Many payments a second, each checked |
| [Tapline](https://tapline.trade) | Pays if Bitcoin's price touches the square you tapped | A square stays open until one second before its time starts |
| Sealed bids | An auction with hidden bids | A program opens the bids |
| Up or down | Where is Bitcoin in 10 seconds? | A bet starts 0.2 seconds after the press |
| [Holdfast](https://holdfast.flyby.network) | A shooter for eight | Up to forty calls a second from each player, and a contract checks them all |
| Outgrow | Sixteen cells eat each other | The contract moves everyone 20 times a second |
| Roulette | One table for everyone | A chip or an Undo counts at once |
| Coin flip | Double or nothing | The coin lands two short calls after the stake |
| Dice | Bank your pot before you roll a one | A roll takes a few blocks |

[Stellar by itself is better](https://flyby.network/use/#choose) for payments, votes, steady pay, longer bets and most trading of real assets.
For a few payments a minute, so is [a smart account with a limit](https://flyby.network/docs/templates/budget/).

[Which template fits](https://flyby.network/docs/templates/#fit), and [what it costs](https://flyby.network/docs/project/#costs).

## How it works

<picture>
  <source media="(max-width: 500px)" srcset="site/public/how-it-works-tall.svg" />
  <img src="site/public/how-it-works.svg" width="1000" alt="Your contract on Stellar locks a record in the hub, the gateway carries it to a session contract, and signed commits come back." />
</picture>

- **You write two Rust contracts.** A Soroban contract owns the record on Stellar. The other, written with [Thruput](https://github.com/thruputchain)'s SDK, changes it on the session.
- **The hub** on Stellar holds the locked records and deposited tokens. It takes only commits signed by the operator, in order, once each.
- **The port** on the session gives your contract there its records, and takes its commits.
- **The gateway** runs the engine, connects the two chains and serves apps. It can restart without losing or repeating a record, a deposit or an action.
- **A session** runs in [one place](https://flyby.network/docs/client/#regions), and distance adds to every call.

## Project Thruput

A session runs the engine of [Project Thruput](https://www.thruput.network/), which the Stellar Development Foundation
[introduced](https://stellar.org/blog/foundation-news/introducing-stellar-project-thruput) as a preview on 28 October 2026. Transactions in one
block can run side by side, even when they change the same data, and have no fee. Thruput has only a development network so far, and how
it will relate to Stellar's network [isn't decided](https://www.thruput.network/docs/architecture/).

- **The work of Thruput's developers:** the engine, the Rust SDK for session contracts, the TypeScript client under our SDK for pages, and the command-line tool. We thank them for it.
- **Ours:** the hub, the port, the gateway, the council, our SDKs, and [28 patches](engine-patches) for how a session uses the engine.
  The public session runs [with them](https://flyby.network/docs/operator/#our-engine). `npm start` fetches the same build and checks its
  hash, on Linux x86-64 and on a Mac with an Apple chip. Elsewhere, or if it can't be had, it uses Thruput's release.

## What's real, what's a stand-in

The hub, the apps' contracts and every transaction are on Stellar's testnet. Prices are real: Bitcoin's from Binance, XLM's from five
exchanges, checked against two other sources. These are stand-ins:

- **Money:** XLM from testnet's faucet, and test dollars that we issue. We fill the banks of Tapline, Roulette and Up or down.
- **Players:** we run bots in Outgrow, Holdfast, Roulette, Coin flip and Sealed bids. All offers on Exchange are our own market maker's until others come.
- **Shops:** Budget's shop is a program of ours that sells free prices. The buyer runs in the page, unless you run
  [your own](apps/budget/agent.ts). Nothing is delivered in Sealed bids.
- **Holdfast's looks:** a clone shows plain shapes for the soldiers, hands and guns, as we may not pass on the models, moves and sounds we bought.
  The [live game](https://holdfast.flyby.network) shows them.

## What it uses of Stellar

- **Protocol 30:** all 18 contracts in `contracts/stellar`, with [`soroban-sdk` 30.0.0](stellar/Cargo.toml#L15) and
  [`@stellar/stellar-sdk` 17.4.0](sdk/package.json#L13).
- **Passkey accounts** without a seed phrase: Smart Account Kit with [OpenZeppelin's account code, 0.8](apps/passkey.ts#L8).
  [The page pays the fees](apps/passkey.ts#L183). [Stellar Wallets Kit](apps/wallet.ts#L9) connects the other wallets.
- **Calls across contracts:** a commit [calls another contract](stellar/hub/src/lib.rs#L556) in the same transaction. If that
  fails, the commit [stands](stellar/hub/src/test.rs#L312).
- **Oracles:** [ours](apps/oracle/stellar/src/lib.rs#L152) answers through SEP-40. [A price guard](stellar/guard/src/lib.rs#L186) gives the median of
  those of Reflector, RedStone and Chainlink that [agree](https://flyby.network/docs/prices/#guard). The contracts of [Up or down](apps/predict/stellar/src/lib.rs) and
  [Tapline](apps/tapline/stellar/src/lib.rs) refuse a record whose prices are far from it.
- **Storage rent:** the hub [extends a record's life](stellar/hub/src/lib.rs#L778) at every save.

## On testnet

A counter's trip on 28 December 2026. [Every app has such a transaction](evidence/README.md#transactions), and
[our session's hub](https://testnet.steexp.com/contract/CDMH7G2TVU3CT5EP3PHPKI2SADHLYGXZI5A3AC6NN4JODRYHSZI2HJ3X) runs `contracts/stellar/flyby_hub.wasm`
byte for byte.

| Transaction | What it shows |
|---|---|
| [08817ffa…](https://testnet.steexp.com/tx/08817ffa6808a344c6a478c0c5dd1f5d1342f42ac6be407020eb22ba7d7a85a4) | A record is locked for the session |
| [22e208d6…](https://testnet.steexp.com/tx/22e208d62ea3e1103cf56fb3e80ffbfdf244f9a045de29f78017c1c6d2935559) | It's committed, and a Stellar contract is called in that transaction |
| [d9e6b982…](https://testnet.steexp.com/tx/d9e6b98225c2bbe26bbb9b2b9c8d171e30c4a543b10b9087ca0e3416327bf38d) | Its contract asks for its release |
| [8b53d411…](https://testnet.steexp.com/tx/8b53d4116b1514e88759643531909d66991b87514e565f532a17f533ef4f0ce1) | It's released, two ledgers later |

### When the operator cheats or disappears

On 28 December 2026 we killed an operator of our own for good, then used its keys to cheat.

- An hour after asking, [the owner took the counter back](https://testnet.steexp.com/tx/409a361510ab2a438ae41888503812e403f78e719a3c30a687eb3c00d1d869b0)
  without the operator, as of the last commit. What came after that is lost.
- The hub [refused to pay out](https://testnet.steexp.com/tx/befd569d7d7c0652717756f4acc07c1b550fab7516a4d360f961ddd05decf441) the owner's 30 XLM
  without the operator's signature.
- The hub refused [eight wrong calls](evidence/README.md#the-way-out), such as a forged signature.

### Speed

- While people use it, a session makes a new block about every 10 ms on our server ([measured](https://flyby.network/docs/concepts/#pace)).
- A tap on Tapline from a home took 67 ms at the median, with our patches to the engine ([28 December](evidence/taps.txt)).
- [All measurements](evidence/README.md#speed), also with 200 users and with Thruput's release.

## Related work

Moving a contract's state to a faster chain and back isn't our idea:

- [MagicBlock's Ephemeral Rollups](https://docs.magicblock.gg/pages/ephemeral-rollups-ers/introduction/ephemeral-rollup), Solana: a fast validator borrows an account, commits it and gives it back.
- [NorthStar](https://docs.northstar.sonicsvm.org/), Solana, on a devnet: accounts are locked for a session, and the owner can take them back after a time limit.
- [Hydra](https://hydra.family/head-protocol/docs/protocol-overview), Cardano: a small group locks funds and transacts off the chain. All sign each new state.
- [Caravel](https://github.com/wmendes/caravel), Stellar testnet: app chains that run Soroban code. Validators run every block again and sign checkpoints.
- [SoroDOOM](https://github.com/kalepail/sorodoom), Stellar testnet: a game whose Soroban contract runs off the ledger. The replay and a hash of the final state are on Stellar.

We found no other project that borrows a record from a contract on Stellar and gives it back. Two things had to be different from MagicBlock:

- **Two contracts.** On Solana the fast chain runs the same program. Thruput's engine
  [takes another format](https://www.thruput.network/docs/architecture/coming-from/stellar/) than Soroban, so
  [the hub](stellar/hub/src/lib.rs#L436) and [the port](engine/port/src/lib.rs#L137) carry the record between two contracts.
- **The lock.** On Solana the account gets another owner. A Soroban contract's storage
  [can't](https://developers.stellar.org/docs/learn/fundamentals/contract-development/storage/persisting-data), so the hub keeps the locked copy.
  [Your contract refuses changes](stellar/counter/src/lib.rs#L58) until the hub [gives it back](stellar/hub/src/lib.rs#L532).

## Trust

The [security page](https://flyby.network/security/) has the rest, and each app's pages have its own limits.

- **What the operator can do.** It orders the calls, sets the clock and posts the prices, and there are no fraud proofs. A bad one could commit
  a wrong state or pay deposits out wrongly, but never more of a token than was deposited with it. An app's contract on Stellar can
  [refuse what breaks its rules](https://flyby.network/docs/stellar/#check), such as a budget over its limit. You can
  [be one yourself](https://flyby.network/docs/operator/).
- **Keys.** An operator can [replace its signing keys](https://flyby.network/docs/operator/#new-keys). Its owner can [pause payouts and
  limit them by the day](https://flyby.network/docs/operator/#owner). If it signs alone and sets no limit, whoever steals its key can take
  every deposit. If the key is lost, or the session's disk while it runs, players can [leave](https://flyby.network/leave/)
  a day later with what the operator last said that they have.
- **[A council](https://flyby.network/docs/council/)** runs every block again and has to sign too. The public session has none yet. One of four on
  testnet [refused a wrong count and a theft](evidence/council.txt), but we ran all four. It only helps if different people do.
- **Check it yourself.** [One command](https://flyby.network/docs/council/#witness) runs the session's blocks again on your machine, and
  compares every commit and withdrawal on Stellar. It shows a wrong one afterwards. Start it in the session's first seven days, as Stellar's
  servers keep events for about that long.
- **Random values** have a proof, but the operator learns the quick ones first. Nobody knows a
  [sealed one](https://flyby.network/docs/random/sealed/) early, as in Roulette, Coin flip and Dice. What an operator could still do
  is [on the security page](https://flyby.network/security/#operator).
- **The engine:** a session is one node of it, which its own help calls "a local development node". Which engine and code it runs
  [can't be proven](https://flyby.network/docs/operator/#our-engine).
- **Passkey accounts:** the library behind them hasn't been audited, and our apps may not notice if somebody else can spend from one.

### Unfinished

- **History is never trimmed:** about 2 GB a day idle ([measured](evidence/at-rest.txt)), far more in use. At full speed,
  [start a new session](https://flyby.network/docs/operator/) every two days.
- **Not built:** private sessions, one session across regions, disputes.
- **One transaction of commits a ledger** for each operator, for one app at a time. [All limits](https://flyby.network/docs/reference/limits/)
- **Tapline's odds** [can be beaten](https://tapline.trade/odds/) by someone who sees Binance's prices first. In Holdfast
  [a changed page can aim by machine](https://holdfast.flyby.network/about/#cannot).

## Repository

**The core is 4,121 lines in four files** (`wc -l`). Read them first:

| File | Lines | What it does |
|---|---|---|
| [hub/lib.rs](stellar/hub/src/lib.rs) | 1630 | The hub: locks records, checks commits, holds deposits |
| [port/lib.rs](engine/port/src/lib.rs) | 201 | The port, the hub's other half on the session |
| [bridge.ts](gateway/src/bridge.ts) | 1117 | The bridge: carries records, commits and tokens between the two |
| [member.ts](gateway/src/member.ts) | 1173 | A council member: runs every block again before it signs |

- `stellar/`, `engine/`, `gateway/` and `sdk/` are Flyby. `contracts/` has the built contracts, `engine-patches/` our patches to Thruput's engine.
- `apps/` has the apps, the price oracle and what they share, `site/` is flyby.network, and `live/` is how we serve it.
- Holdfast is about half of the code here.

![Holdfast as it is played: a shot over a rifle hits an opponent in the gate of a hall](site/src/clips/holdfast.jpg)

### Tests

`npm test` needs Docker for a private Stellar network. Stop your session first, as it uses the same ports.

```sh
npm test
(cd stellar && cargo test)
(cd engine && cargo test)
npm run check:templates
```

- Before the first `npm test`, run `npm start -- --network local` until every page is up, then stop it with `Ctrl-C`. Port 8400 has to be free.
- `npm test` covers most of the TypeScript: what the apps share, each app, the gateway.
- `stellar` has the hub and the apps' Stellar contracts, and `engine` the session contracts and the apps' rules.
- `check:templates` makes an app from every template. It needs what building contracts does.

[One test](gateway/test/crash.test.ts) kills the gateway five times, then counts every token. [In another](gateway/test/council.test.ts) the operator lies.

## Contributing

Send pull requests after the tests above. If you change a contract, commit what `npm run contracts` builds. CI builds it again and compares, and
[wants files from a Mac with an Apple chip](https://flyby.network/docs/templates/#built-files). For a bug, open an issue with your commit and what the gateway printed. A
hole that could cost somebody something goes to
[SECURITY.md](SECURITY.md). [Anything can still change](https://flyby.network/docs/project/). There's more in the [docs](https://flyby.network/docs/), and in
[skill.md](https://flyby.network/skill.md) for a coding agent.

## Licence

Apache 2.0, like Thruput, which is installed separately. The patches in `engine-patches` are to its code. In Holdfast, sounds, models and
fonts from others keep their own licences: [credits.json](apps/holdfast/page/src/play/credits.json) names those that ask for credit.
The contract in `apps/offer/stellar` is from [Stellar's examples](https://github.com/stellar/soroban-examples), copyright 2022 Stellar Development
Foundation, under [the same licence](apps/offer/stellar/LICENSE).
