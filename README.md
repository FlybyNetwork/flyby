# Flyby

![Flyby: Build for the real-time economy. A record is locked for a session, committed and released](site/public/og.png)

Flyby is for teams that want an exchange, or payments, with an answer in a fraction of a second and the money held by a contract on Stellar.
It lets a Stellar contract change many times a second. On Stellar itself a change takes effect with a ledger, about every five seconds.

1. **Lock.** Your contract on Stellar locks one of its records, such as an order book or a budget.
2. **Change.** A second contract of yours changes it in a *session*, a fast chain beside Stellar.
3. **Commit.** The session's operator signs the record's new state and saves it on Stellar when you ask, at most once a ledger.
   Your contract on Stellar [can refuse it](https://flyby.network/docs/stellar/#check), even with the operator's signature.
4. **Release.** Your contract on Stellar gets the record back, as the session left it.

It's an unaudited prototype on testnet, and [one operator has to be trusted](#trust). To try it, [open one of the apps](https://flyby.network/apps/) on our public session.

## Who it's for

**Exchange**, [our order book for XLM](https://exchange.flyby.network), is the app to look at first. Say you move your offers four times a second.
On Stellar 1 in 20 of those moves can take effect before the next one, and in a session all of them can. From a home an offer took
[65 to 69 ms](evidence/offers.txt), and 3.2 seconds in Stellar's own order book, at the median.

- **What that's worth** to a market maker depends on how close to the price it quotes. [In our model](https://flyby.network/use/exchange/#how-often) of two
  days of XLM's prices, those moves saved it money at 0.02% from the price and further out. At 0.005% and 0.01% they could cost more or less.
- **Many at once:** each block of a session takes one call that changes Exchange's order book, and one such call can take back all of an account's
  offers and place up to 16 new ones. The 37 calls a second in [our engine's test](evidence/engine-limits.txt) aren't from Exchange, but from
  500 calls that waited at once to write one record, on four threads of a PC.
- **An ordinary exchange** has more traders and coins, and is ready for real money. [What each does better](https://flyby.network/use/exchange/#ordinary)
- **Payments:** in [Budget](https://budget.flyby.network) programs buy data, one payment after another, and a contract refuses each one that goes over
  the limits that the owner signed.

The rest of our [eleven apps](https://flyby.network/apps/) are reference apps. Their money is test money, and
[some of their players are our bots](https://flyby.network/docs/project/#real). [Stellar by itself is better](https://flyby.network/use/#choose)
for single payments, votes and most trading of real assets.

## How to run

```sh
git clone https://github.com/FlybyNetwork/flyby
cd flyby
npm start -- --apps site,tapline
```

Then open http://localhost:5172/fly/ and send the counter up.

This starts a session on Stellar testnet, the site and Tapline. `npm start` alone starts all eleven apps. The terminal prints the address of
every page, and `Ctrl-C` stops them.

- You need Node 22.18 or newer. `npm start` fetches the engine for Linux on x86-64 and for Macs with an Apple chip. On an
  [older or other system](https://flyby.network/docs/operator/#our-engine) it needs [Rust](https://rustup.rs). Or use only Docker and `docker compose up`.
  On a Mac with an Intel chip only Docker works for this, but
  [a project of your own](https://flyby.network/docs/quickstart/#your-own-project) on our session doesn't need it.
- With all apps it takes 8 GB of memory, well over 10 GB of free disk, and right after the start about 6 processor threads.
- On an ext4 disk, which Docker usually has, the engine stops for good at about 8.4 million blocks, [a day at full speed](https://flyby.network/docs/operator/#disk).
  With our build of the engine, a new session started with `npm start -- --keep-hours=12` lets old events and receipts go, and stays under that
  at up to 100 blocks a second. The Docker image can't do this: it has Thruput's release, which keeps everything.
- It needs no environment variables ([two are optional](https://flyby.network/docs/local/#three-ways)) and no keys. Testnet's faucet pays.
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
[Your first app](https://flyby.network/docs/first-app/) goes on from there. If you have a Soroban contract, [lend one of its records](https://flyby.network/docs/from-soroban/).

## On testnet

A counter's trip on 30 December 2026. [Every app has such a transaction](evidence/README.md#transactions).

| Transaction | What it shows |
|---|---|
| [129ec7b7…](https://testnet.stellarindex.io/transactions/129ec7b717804498b18a4312a935441a16563f6d30be7322b85616c296a001fc) | A record is locked for the session |
| [d60a498f…](https://testnet.stellarindex.io/transactions/d60a498f061f738e61b26e66216a9ab5074f46f291a4fd6c52bc5c9bab24e735) | It's committed, and a Stellar contract is called in that transaction |
| [d7ca08f6…](https://testnet.stellarindex.io/transactions/d7ca08f658c4a7a5067a229e7fd9b8ec1481aa4760b8d25ca346cb312afb7085) | Its contract asks for its release |
| [d348dc2e…](https://testnet.stellarindex.io/transactions/d348dc2ee7b2daab2cbe5d8066754be7d460fb65037c464e3b5f94f69504c6e2) | It's released, one ledger later |

Our public session's contracts, [as it names them now](live/contracts.ts):

| Contract | On Stellar | Contract | On Stellar |
|---|---|---|---|
| The hub | [CAMH…ELBM](https://testnet.stellarindex.io/contracts/CAMH6WV4EAWIS3O3Y2EBAE6TQQX2VIJYSIU6L54PXSZ4TF5AXZZMELBM) | The counter | [CDWV…DW7F](https://testnet.stellarindex.io/contracts/CDWVCCVPYHWDMYU4SKL5VYZILGK4VT7YI7MM5HWYUXKJ6TKS3GQPDW7F) |
| Tapline | [CC3N…URFF](https://testnet.stellarindex.io/contracts/CC3NCSCDU2APCNPLWS7SCSXGETLFRPV7SAYKITALHSFHKIZMJAOCURFF), [CC7S…3JEK](https://testnet.stellarindex.io/contracts/CC7SGTWTCTSVYIOTQKTXHWT35IUW5TOJE4BGMIL2NXAXWBKTGFRD3JEK) | Holdfast | [CC4S…INCN](https://testnet.stellarindex.io/contracts/CC4S5TITXF7UM6UP77IB2HS55F6FK6SPI4GHV3W65CS5JQULZSYMINCN) |
| Exchange | [CBOE…PG3M](https://testnet.stellarindex.io/contracts/CBOEQLMRS5Y7I5XFZBELCWDIBUP2H77W6MHN2H4LWB4V36QZDY2RPG3M) | Budget | [CBBC…DSVS](https://testnet.stellarindex.io/contracts/CBBCYQXFD6XSBUP5HQASVVH57UZ5ELOZAIBHFU33QJZJNIFALAJDDSVS) |
| Stream | [CB3E…E5BZ](https://testnet.stellarindex.io/contracts/CB3EFA7MXCXZF645MEVS36Q5BYQQW5CQPSY4I2V3M4JEQG23EFPAE5BZ) | Sealed bids | [CADE…B6RL](https://testnet.stellarindex.io/contracts/CADEGYI3BVFGJ7TVQOWRBO6GF7EAGBRFIK5S3CNJQEC3QQJR6KSJB6RL) |
| Up or down | [CCNZ…GBBP](https://testnet.stellarindex.io/contracts/CCNZHBOPCGWTE7PCZH6YVJFLRGFWX73B4OYPPTCF7G4G5RRQMES3GBBP) | Outgrow | [CAQJ…VLOT](https://testnet.stellarindex.io/contracts/CAQJJMH3XIDTNOJFHXKBEA2WXMEVAMMP72KYP6RCLAOAWV33YJBKVLOT), [CCSN…T27S](https://testnet.stellarindex.io/contracts/CCSNFXVQCNOMAMLDMXMC6RKS53ZPWIZ4JEQWANRMFSMVOETEVBFLT27S) |
| Roulette | [CD5S…RYNZ](https://testnet.stellarindex.io/contracts/CD5SJXGACEEFBMML2FD2UG4FKY7UTQFCPA6D4NEJMHTVFSNCODRYRYNZ) | Coin flip | [CCYM…FJ34](https://testnet.stellarindex.io/contracts/CCYM6MVJVBBQULSSQS24P54CPMHTPBHFERKUUTALPJBVVTROI42VFJ34) |
| Dice | [CCXR…WTGT](https://testnet.stellarindex.io/contracts/CCXRLTBLZJ2KRMDNKDVTI7XXPNFBA3E5KVSTN5VGIBPY72CS3KQLWTGT) | | |

## Our figures

| What | Measured |
|---|---|
| A new block on our server, while people use the session | [about every 10 ms](https://flyby.network/docs/concepts/#pace) |
| An offer on Exchange, placed from a home | [65 and 69 ms](evidence/offers.txt), the medians of two runs |
| A tap on Tapline, from a home, until it is in a block | [70 ms](evidence/taps.txt) at the median |
| The same tap, until its odds are fixed by the first price seen after it | [483 ms](evidence/taps.txt) at the median |
| Locking our counter's record on testnet | [0.079 XLM](evidence/fees.txt), 0.115 as the first on a hub, and [2.75](https://flyby.network/docs/project/#costs) the first time with its code |
| `docker compose up` in a fresh clone on a 2016 laptop with 4 cores, until every page was up | [10 minutes and 27 seconds](evidence/first-start.txt) |
| The same with `npm start`, which downloads the engine, on 6 threads of a Ryzen 7 9850X3D | [2 minutes and 9 seconds](evidence/first-start.txt) |
| The same with `npm start -- --release`, with 78 seconds for building Thruput's release | [3 minutes and 32 seconds](evidence/first-start.txt) |

[How we measured, and the rest](evidence/README.md)

## Trust

- One operator runs a session. On the public one that's us. A [council](https://flyby.network/docs/council/) can sign with it: members run every
  block again, and refuse if theirs comes out differently. The [status page](https://flyby.network/status/#councils) says who sits on it now, and
  which members are our own. Without one, or with enough of our own, we can settle alone.
- [Run a member](https://flyby.network/docs/council/#run) with one command. It needs no open port.
- Stellar checks signatures, not the work. A bad operator could commit a wrong state or pay deposits out wrongly, but never more of a
  token than was deposited with it. An app's contract on Stellar can [refuse what breaks its rules](https://flyby.network/docs/stellar/#check).
- If the operator signs alone, whoever steals its key can take every deposit, unless there's [a limit for each day](https://flyby.network/docs/operator/#owner).
  Our public session has none. Anybody can get test money, so a stranger could use up a day's limit by paying in and out, and nobody else
  could withdraw until the next day. An operator with real money sets one with `npm run operator -- limit`.
- If it goes silent, players can take out their tokens [about a day after asking](https://flyby.network/leave/), as of the results that it
  posts every five minutes. Our apps' contracts can take their records back about an hour after asking, as of the last commit. [Sealed
  bids](https://flyby.network/docs/templates/auction/#limits) can only once the operator is closed. [We tried it](evidence/README.md#the-way-out).
- Use test money only.

[All that could go wrong](https://flyby.network/security/), and [how to check a session yourself](https://flyby.network/docs/council/#witness) in its first seven days.

### Unfinished

- Nobody outside our team sits on the public session's council yet.
- A session keeps its whole history unless its operator says otherwise: [about 2 GB a day](evidence/at-rest.txt) idle, and far more in use.
  [`--keep-hours`](https://flyby.network/docs/operator/#old-blocks) lets old events and receipts go. It needs our build of the engine.
- The operator learns the quick random values first, and could [use that](https://flyby.network/security/limits/#operator). Nobody knows a
  [sealed one](https://flyby.network/docs/random/sealed/) early.
- A stop in Budget is a record of its own. If the session goes silent for good before it sends that back, it stays locked on the hub.
  No money is in it, and the budget itself can still be taken back.
- Bets are settled by the session's prices. On Stellar, Up or down and Tapline only refuse a record whose prices are far from the [price guard's](https://flyby.network/docs/prices/#guard).
- An operator sends up to [eight transactions of commits a ledger](evidence/commits.txt), each for another app, and one withdrawal.
- On testnet [Tapline's odds](https://tapline.trade/odds/) are about even, on purpose. In our tests blind taps got back 102.3 of every 100 staked on
  [26 days](evidence/odds-bitcoin-testnet.txt) of Bitcoin's prices, and 96.8 on 369 days. [A program that we trained](https://tapline.trade/odds/#beaten) got back
  [107.3](evidence/odds-bitcoin-program-testnet.txt) on the 36% of squares it picked, counted with squares above 100x, which the board doesn't
  sell. So the odds are for test money. XLM's are tested on [12 hours](evidence/odds-xlm-testnet.txt) only, and its price is cheaper to push.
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
[Where the rest is](https://flyby.network/docs/project/#source)

Holdfast began on 3 December 2026 as a game without a blockchain, and we have adapted it to run on Flyby. By 13 December it had its dock, guns,
bots and matches on a server of its own, and the port starts from the game of 25 December. The contract that checks every step and shot, the
page's link to the session and the program that runs the bots were made for Flyby. Most of the page's code comes from the game.

Each version is a [release](https://github.com/FlybyNetwork/flyby/releases). Its `flyby-core` archive is the code without the apps, and installs,
builds and tests by itself.

To take part, open an issue or a pull request: [CONTRIBUTING.md](CONTRIBUTING.md) says how to set up and which tests to run. A hole that could cost
somebody something goes to [SECURITY.md](SECURITY.md). For a coding agent there's [skill.md](https://flyby.network/skill.md).

### Tests

```sh
npm ci
npm run test:quick
```

This runs the gateway's tests that need no engine, no Docker and no keys, in about six minutes. `npm test` runs all of them, and needs
[a private Stellar network](https://flyby.network/docs/project/#tests) in Docker.

## Licence

Apache 2.0, like Thruput, which is installed separately. The patches in `engine-patches` are to its code. In Holdfast, sounds, models and
fonts from others keep their own licences: [credits.json](apps/holdfast/page/src/play/credits.json) names those that ask for credit.
The contract in `apps/offer/stellar` is from [Stellar's examples](https://github.com/stellar/soroban-examples), copyright 2022 Stellar Development
Foundation, under [the same licence](apps/offer/stellar/LICENSE).
