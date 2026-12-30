# Flyby

![Flyby: Build for the real-time economy. A record is locked for a session, committed and released](site/public/og.png)

Flyby lets a Stellar contract change many times a second, for a live market, a program that pays all day, or a game. Changes on
Stellar take effect with a ledger, about every five seconds. Stellar still holds the money and settles it.

1. **Lock.** Your contract on Stellar locks one of its records, such as an order book or a budget.
2. **Change.** A second contract of yours changes it in a *session*, a fast chain beside Stellar.
3. **Commit.** The session's operator signs the record's new state and saves it on Stellar when you ask, at most once a ledger.
4. **Release.** Your contract on Stellar gets the record back, as the session left it.

It's an unaudited prototype on testnet, and [one operator has to be trusted](#trust). To try it, [send a counter](https://flyby.network/fly/) to our public session and back.

## How to run

```sh
git clone https://github.com/FlybyNetwork/flyby
cd flyby
npm start
```

Then open http://localhost:5172/fly/ and send the counter up.

This starts a session on Stellar testnet, the site and eleven apps. The terminal prints the address of every page, and `Ctrl-C` stops them.

- You need Node 22.18 or newer. `npm start` fetches the engine for Linux on x86-64 and for Macs with an Apple chip. On an
  [older or other system](https://flyby.network/docs/operator/#our-engine) it needs [Rust](https://rustup.rs). Or use only Docker and `docker compose up`.
- It takes 8 GB of memory and well over 10 GB of free disk. `npm start -- --apps site,tapline` starts less.
- No environment variables or keys are needed. Testnet's faucet pays.
- Ports 5172, 8787 and 8788 have to be free. The apps are at 5171, 5173, 5175 to 5179 and 5181 to 5184.

[More on running it](https://flyby.network/docs/local/)

To check our public session without starting your own, run `npm ci`, then `npm run example -- https://session.flyby.network`. It sends a counter
and test XLM there and back, and links each transaction ([what it printed](evidence/example.txt)).

### Your own app

```sh
npm run new -- garden
npm run contracts -- garden
npm run dev -w @flyby/garden
```

The first makes `apps/garden`: both contracts, their deployment and a page. The second builds the contracts, also after you change them.
The third, with `npm start` running in another terminal, deploys them and opens the page on port 5180.

The [quickstart](https://flyby.network/docs/quickstart/) has the tools you need for that, and how to do it without this repository.
[Your first app](https://flyby.network/docs/first-app/) goes on from there.

## Who it's for

Teams whose app changes many times a second, such as [somebody who quotes on an exchange](https://flyby.network/use/#worked).
[Stellar by itself is better](https://flyby.network/use/#choose) for payments, votes and most trading of real assets.

Our [eleven apps](https://flyby.network/apps/) show what a session adds: Exchange, Stream, Budget, Tapline, Sealed bids, Up or down, Holdfast,
Outgrow, Roulette, Coin flip and Dice. Their money is test money, and [some of their players are our bots](https://flyby.network/docs/project/#real).

## On testnet

A counter's trip on 28 December 2026. [Every app has such a transaction](evidence/README.md#transactions).

| Transaction | What it shows |
|---|---|
| [08817ffa…](https://testnet.steexp.com/tx/08817ffa6808a344c6a478c0c5dd1f5d1342f42ac6be407020eb22ba7d7a85a4) | A record is locked for the session |
| [22e208d6…](https://testnet.steexp.com/tx/22e208d62ea3e1103cf56fb3e80ffbfdf244f9a045de29f78017c1c6d2935559) | It's committed, and a Stellar contract is called in that transaction |
| [d9e6b982…](https://testnet.steexp.com/tx/d9e6b98225c2bbe26bbb9b2b9c8d171e30c4a543b10b9087ca0e3416327bf38d) | Its contract asks for its release |
| [8b53d411…](https://testnet.steexp.com/tx/8b53d4116b1514e88759643531909d66991b87514e565f532a17f533ef4f0ce1) | It's released, two ledgers later |

## Our figures

| What | Measured |
|---|---|
| A new block on our server, while people use the session | [about every 10 ms](https://flyby.network/docs/concepts/#pace) |
| An offer on Exchange, placed from a home | [65 ms](evidence/offers.txt) at the median |
| A tap on Tapline, from a home, until it is in a block | [67 ms](evidence/taps.txt) at the median |
| Locking a record on testnet | [0.018 to about 0.10 XLM](https://flyby.network/docs/project/#costs) |
| `npm start` in a fresh clone on a clean Linux PC, until every page was up | [3 minutes and 38 seconds](evidence/first-start.txt) |

[How we measured, and the rest](evidence/README.md)

## Trust

- One operator runs a session. On the public one that's us. A [council](https://flyby.network/docs/council/) can sign with it: members run every
  block again, and refuse if theirs comes out differently. The [status page](https://flyby.network/status/#councils) says who sits on it now, and
  which members are our own. Without one, or with enough of our own, we can settle alone.
- [Run a member](https://flyby.network/docs/council/#run) with one command. It needs no open port.
- Stellar checks signatures, not the work. A bad operator could commit a wrong state or pay deposits out wrongly, but never more of a
  token than was deposited with it. An app's contract on Stellar can [refuse what breaks its rules](https://flyby.network/docs/stellar/#check).
- If it goes silent, players can take out their tokens [about a day after asking](https://flyby.network/leave/), as of the results that it
  posts every five minutes. Our apps' contracts can take their records back about an hour after asking, as of the last commit. [Sealed
  bids](https://flyby.network/docs/templates/auction/#limits) can only once the operator is closed. [We tried it](evidence/README.md#the-way-out).
- Use test money only.

[All that could go wrong](https://flyby.network/security/), and [how to check a session yourself](https://flyby.network/docs/council/#witness) in its first seven days.

### Unfinished

- Nobody outside our team sits on the public session's council yet.
- A session keeps its whole history unless its operator says otherwise: [about 2 GB a day](evidence/at-rest.txt) idle, and far more in use.
  [`--keep-hours`](https://flyby.network/docs/operator/#old-blocks) lets old events and receipts go. It needs our build of the engine.
- The operator learns the quick random values first, and could [use that](https://flyby.network/security/#operator). Nobody knows a
  [sealed one](https://flyby.network/docs/random/sealed/) early.
- A stop in Budget is a record of its own. If the session goes silent for good before it sends that back, it stays locked on the hub.
  No money is in it, and the budget itself can still be taken back.
- An operator sends up to [eight transactions of commits a ledger](evidence/commits.txt), each for another app, and one withdrawal.
- Tapline's odds are [tested on recorded prices](https://tapline.trade/odds/) of Bitcoin, and on 12 hours of XLM's. A program that we trained beat them on Bitcoin, so they're for test money. XLM's price is cheaper to push.
- In Holdfast [a changed page can aim by machine](https://holdfast.flyby.network/about/#cannot).
- Private sessions, one session across regions and disputes aren't built.

[All limits](https://flyby.network/docs/reference/limits/)

## Project Thruput

A session runs the engine of [Project Thruput](https://www.thruput.network/), which the Stellar Development Foundation
[introduced](https://stellar.org/blog/foundation-news/introducing-stellar-project-thruput) as a preview on 28 October 2026. It has only a development
network so far, and how it will relate to Stellar's network [isn't decided](https://www.thruput.network/docs/architecture/). A session is one
node of the engine, which its own help calls "a local development node".
[If Thruput changes](https://flyby.network/docs/if-thruput-changes/) says what of an app stays on Stellar, and what would be written again.

The engine, the Rust SDK for session contracts, the TypeScript client under our SDK and the command-line tool are the work of Thruput's developers.
We thank them for it. Ours are the hub, the port, the gateway, the council, our SDKs and [34 patches](engine-patches) for how a session uses the engine.
The public session runs [with them](https://flyby.network/docs/operator/#our-engine), and
`npm start` fetches the same build where there is one for the system. Elsewhere it uses Thruput's release.

## What it uses of Stellar

Protocol 30 in every contract in `contracts/stellar`, passkey accounts, calls across contracts and SEP-40 oracles.
[Each with its place in the code](evidence/README.md#what-it-uses-of-stellar)

## Related work

Moving a contract's state to a faster chain and back isn't our idea:

- [MagicBlock's Ephemeral Rollups](https://docs.magicblock.gg/pages/ephemeral-rollups-ers/introduction/ephemeral-rollup), Solana: a fast validator borrows an account, commits it and gives it back.
- [NorthStar](https://docs.northstar.sonicsvm.org/), Solana, on a devnet: accounts are locked for a session, and the owner can take them back after a time limit.
- [Hydra](https://hydra.family/head-protocol/docs/protocol-overview), Cardano: a small group locks funds and transacts off the chain. All sign each new state.
- [Caravel](https://github.com/wmendes/caravel), Stellar testnet: app chains that run Soroban code. Validators run every block again and sign checkpoints.
- [SoroDOOM](https://github.com/kalepail/sorodoom), Stellar testnet: a game whose Soroban contract runs off the ledger. The replay and a hash of the final state are on Stellar.

In what we read of these five, no contract of the app's own checks each commit on the chain, as
[`flyby_check`](https://flyby.network/docs/stellar/#check) can here. State channels come closest: in
[Nitro](https://github.com/statechannels/go-nitro/blob/main/docs/protocol-tutorial/0020-execution-rules.md) and
[Perun](https://github.com/hyperledger-labs/perun-eth-contracts/blob/main/contracts/App.sol), on Ethereum, an app's contract can refuse a
signed state that a member brings to the chain in a dispute.

We found no other project that borrows a record from a contract on Stellar and gives it back. Two things had to be different from MagicBlock:

- **Two contracts.** On Solana the fast chain runs the same program. Thruput's engine
  [takes another format](https://www.thruput.network/docs/architecture/coming-from/stellar/) than Soroban, so
  [the hub](stellar/hub/src/lib.rs#L842) and [the port](engine/port/src/lib.rs#L137) carry the record between two contracts.
- **The lock.** On Solana the account gets another owner. A Soroban contract's storage
  [can't](https://developers.stellar.org/docs/learn/fundamentals/contract-development/storage/persisting-data), so the hub keeps the locked copy.
  [Your contract refuses changes](stellar/counter/src/lib.rs#L59) until the hub [gives it back](stellar/hub/src/lib.rs#L935).

## The code

The core is about 5,000 lines in four files: [the hub](stellar/hub/src/lib.rs), [the port](engine/port/src/lib.rs),
[the bridge](gateway/src/bridge.ts) and [a council member](gateway/src/member.ts).
[Where the rest is, and how to run the tests](https://flyby.network/docs/project/#source)

Each version is a [release](https://github.com/FlybyNetwork/flyby/releases). Its `flyby-core` archive is the code without the apps, and installs,
builds and tests by itself.

To take part, open an issue or a pull request ([how](https://flyby.network/docs/project/#take-part)). A hole that could cost somebody something
goes to [SECURITY.md](SECURITY.md). For a coding agent there's [skill.md](https://flyby.network/skill.md).

## Licence

Apache 2.0, like Thruput, which is installed separately. The patches in `engine-patches` are to its code. In Holdfast, sounds, models and
fonts from others keep their own licences: [credits.json](apps/holdfast/page/src/play/credits.json) names those that ask for credit.
The contract in `apps/offer/stellar` is from [Stellar's examples](https://github.com/stellar/soroban-examples), copyright 2022 Stellar Development
Foundation, under [the same licence](apps/offer/stellar/LICENSE).
