# Flyby

![Flyby: Build for the real-time economy. A record is locked for a session, committed and released](site/public/og.png)

Flyby is for any app where many people or programs act on the same thing at once and can't wait for the next ledger: trading, agents that
pay, pay by use, live auctions, games and live events. The app answers in a fraction of a second, and a contract on Stellar holds the money.
Flyby lets a Stellar contract change many times a second. On Stellar itself a change takes effect with a ledger, about every five seconds.

1. **Lock.** Your contract on Stellar locks one of its records, such as a market's totals or a budget.
2. **Change.** A second contract of yours changes it in a *session*, a fast chain beside Stellar.
3. **Commit.** The session's operator signs the record's new state and saves it on Stellar when you ask, at most once a ledger.
   Your contract on Stellar [can refuse a state that breaks its rules](https://flyby.network/docs/stellar/#check), even with the operator's signature,
   but not a payout. That's for the council below.
4. **Release.** Your contract on Stellar gets the record back, as the session left it.

It's an unaudited prototype on testnet, and [one operator has to be trusted](#trust). Mainnet is planned for Q2 2027. To try it, [open one of the apps](https://flyby.network/apps/) on our public session.

**A council checks the operator.** Its members run every block again on their own servers, and refuse to sign if theirs comes out differently. On our
public session in Europe a commit or a payout needs our signature and those of three of its four members. Two of them are ours, and
[two are run by friends of ours, outside our team](https://flyby.network/status/#councils). In our test, with four members of our own, the operator signed a
theft of every deposit. They refused, and [so did Stellar](evidence/council.txt). In case both friends' servers are lost, one friend has signed a
switch back to our own in advance. It would take about a day, and only our word keeps us from using it earlier. We plan to
give the outside seats to people whom the Stellar community knows and trusts. [Run a member](https://flyby.network/docs/council/#run) with one command.

## Who it's for

- **Instead of a call to Stellar for each step:** 50 price changes, one after the other, took [5.3 seconds](evidence/single-offer.txt) on a session, and
  would take about 4 minutes at one a ledger. What a session saves is time, as fees are low on Stellar already.
- **Instead of your own server:** the rules are a public contract, [anyone can run a session's blocks again](https://flyby.network/docs/council/#witness)
  in its first seven days, and a contract on Stellar holds the money. You still have to trust the operator. [The three ways compared](https://flyby.network/use/#compare)
- **With a contract you already have:** one of Stellar's examples sends its prices to a session with 149 lines added and 1 removed in the contract,
  and its own test still passes ([the diff](evidence/single-offer.diff), which also has the new tests and two dependencies). The contract for the session has 120 lines, and 42 of them are new. [Do the same with yours](https://flyby.network/docs/from-soroban/)

**Exchange**, [our order book for XLM](https://exchange.flyby.network), is the app to look at first. Nearly all its offers are from market makers we or friends run,
and [anybody can run one](apps/exchange/README.md#join-the-book).

- **Quicker offers:** from a home an offer took [65 to 69 ms](evidence/offers.txt), and 3.2 seconds in Stellar's own order book, at the median.
- **One call a block:** each block takes one call that changes the book, and in our runs on a PC's disk
  [44 to 72 of them ran a second](apps/exchange/README.md#many-at-once) in all.
- **On Stellar:** the contract there gets a summary of the market, about once a minute. The single offers and trades stay on the session.
- **An ordinary exchange** has more traders and coins, and is ready for real money. [What each does better](https://flyby.network/use/exchange/#ordinary)

In [Budget](https://budget.flyby.network) programs buy data, one payment after another, and a contract refuses each one that goes over the limits
that the owner signed.

The rest of our [eleven apps](https://flyby.network/apps/) are reference apps. Their money is test money, and
[some of their players are our bots](https://flyby.network/docs/project/#real). [Stellar by itself is better](https://flyby.network/use/#choose)
for single payments, votes and most trading of real assets.

Others have built on Flyby too:

- [TUG](https://flyby-tug.vercel.app) by emarc99: a tug-of-war where everyone who opens the page pulls on the same rope ([code](https://github.com/emarc99/flyby-tug))
- [Tug of War](https://flyby-tug-of-war.vercel.app) by NotAditya01: a tug-of-war against other players or the computer ([code](https://github.com/NotAditya01/flyby-tug-of-war))
- [Pulse](https://pulse-flyby.pages.dev) by henrysammarfo: a reaction board that everyone shares ([code](https://github.com/henrysammarfo/pulse)). Its own contract on
  Stellar [refuses a state](https://github.com/henrysammarfo/pulse/blob/bef88f3c4fbf6c1d955d6be124bf159133b86753/apps/flybypulse/stellar/src/lib.rs#L84-L89) in which [any of the four counts](https://github.com/henrysammarfo/pulse/blob/bef88f3c4fbf6c1d955d6be124bf159133b86753/apps/flybypulse/stellar/src/record.rs#L36-L38) went down
- [Plinko](https://flyby-plinko.vercel.app) by craddy89: Plinko for one player, with test points ([code](https://github.com/craddy89/flyby-plinko))
- [The Last Egg](https://the-last-egg-flyby.vercel.app/) by idareyousmile: everyone taps one shared egg, and Flyby's random numbers decide which tap breaks it ([code](https://github.com/idareyousmile/The-Last-Egg))
- [Agent Arena](https://zip-vs-bastion.vercel.app) by mxn-11: a fighting game between two computer fighters, where the contract on the session works out every move and every hit ([code](https://github.com/mxn-11/agent-arena))
- [Endless Defense](https://endless-defense.vercel.app), also by mxn-11: a tower defense whose waves never end. The field runs in the browser, and the contract on the session
  holds gold, lives and score, takes the price of each tower and settles each wave. The score goes to Stellar when the player saves it ([code](https://github.com/mxn-11/endless-defense))
- [Pull the Cord](https://pullthecord-flyby.vercel.app) by orjinameh: a game where a thief takes coins from a safe and the owner pulls a cord to catch them ([code](https://github.com/orjinameh/pull-the-cord))
- [Downtick](https://playdowntick.vercel.app) by fxjrin: an auction where the price falls, and whoever buys first wins what it fell by, in points. Both contracts and the
  page are written in the language [Blood](https://github.com/anomalyco/blood), with [a library of their own](https://github.com/bloodstellar/flyby) in place of our Rust SDK ([code](https://github.com/fxjrin/downtick))

These are their own projects, on our public session. We don't check them or run their pages.

## How to run

```sh
git clone https://github.com/FlybyNetwork/flyby
cd flyby
npm start -- --apps site,tapline,exchange
```

Then open http://localhost:5172/fly/ and send the counter up.

This starts a session on Stellar testnet, the site, Tapline and Exchange. Tapline is at http://localhost:5173, and Exchange at
http://localhost:5175. `npm start` alone starts all eleven apps. The terminal prints the address of every page, and `Ctrl-C` stops them.

- You need Node 22.18 or newer. `npm start` fetches the engine for Linux on x86-64 and for Macs with an Apple chip. On an
  [older or other system](https://flyby.network/docs/operator/#our-engine) it needs [Rust](https://rustup.rs).
- Or use only Docker and `docker compose up`. On a Mac with an Intel chip that's the only way.
- With all apps it takes 8 GB of memory, well over 10 GB of free disk, and right after the start about 6 processor threads. The site, Tapline
  and Exchange alone used [about 2.1 GB of memory](evidence/small-start.txt) on our PC, and up to 4.1 GB with the disk's cache.
- With those three and one page in use, our PC made [86 blocks a second](evidence/pace-own.txt), one every 12 ms.
  Limited to 5 processor threads and 6 GB, it made about 49.
  `node evidence/pace.mjs http://127.0.0.1:8787 3` counts yours.
- Don't leave it on for days like that. It keeps its whole history, [about 2 GB a day](evidence/at-rest.txt) idle and far more in use, and on an ext4 disk the
  engine stops for good after [a day at full speed](https://flyby.network/docs/operator/#disk).
  To run it for longer, add `--keep-hours=12` to the command you start it with, after `--`, the first time and every later one. Then
  [old blocks go](https://flyby.network/docs/operator/#old-blocks), and only a small packed copy of each stays. It takes
  [our engine](https://flyby.network/docs/operator/#our-engine), which the Docker image doesn't have. For more hours, as Budget's shop needs, read about the
  [disk](https://flyby.network/docs/operator/#disk) first.
- It needs no environment variables and no keys. Testnet's faucet pays.
- Holdfast shows plain shapes here, as we may not pass on the models we bought. The live game has them.
- Ports 5172, 8787 and 8788 have to be free. The apps are at 5171, 5173, 5175 to 5179 and 5181 to 5184.

[More on running it](https://flyby.network/docs/local/)

To check our public session without starting your own, run `npm ci`, then `npm run example -- https://session.flyby.network`. It sends a counter
and test XLM there and back, and links each transaction ([what it printed](evidence/example.txt)).

### Your own app

```sh
rustup target add wasm32v1-none
curl -fsSL https://github.com/stellar/stellar-cli/raw/main/install.sh | sh -s -- --dir="$PWD/.tools/bin"
npm run new -- garden
npm run contracts -- garden
npm run dev -w @flyby/garden
```

Run the first two lines only once. They get the part of [Rust](https://rustup.rs) that builds for Stellar, and the `stellar` tool, which goes into this folder.
They are the same on a Mac, on Linux and on Windows inside Ubuntu. On Ubuntu, first run `sudo apt install -y build-essential curl libdbus-1-3`.
With `npm start` running in another terminal, the others make `apps/garden`, build its two contracts, deploy them and open the page on port 5180.
To start from one of our [templates](https://flyby.network/docs/templates/) instead, add `--from` with `budget`, `stream`, `auction`, `predict`, `dice` or `board`.

The [quickstart](https://flyby.network/docs/quickstart/) has the tools you need, and how to do it without this repository on our public session, in a few minutes.
[Your first app](https://flyby.network/docs/first-app/) goes on from there. If you have a Soroban contract, [lend one of its records](https://flyby.network/docs/from-soroban/).

## On testnet

A counter's trip on 30 December 2026, and a commit that another counter refused, on a hub made for that. The same hashes open in any explorer of Stellar's testnet.
[Every app has such a transaction](evidence/README.md#transactions).

| Transaction | What it shows |
|---|---|
| [129ec7b7…](https://testnet.stellarindex.io/transactions/129ec7b717804498b18a4312a935441a16563f6d30be7322b85616c296a001fc) | A record is locked for the session |
| [d60a498f…](https://testnet.stellarindex.io/transactions/d60a498f061f738e61b26e66216a9ab5074f46f291a4fd6c52bc5c9bab24e735) | It's committed, and a Stellar contract is called in that transaction |
| [d7ca08f6…](https://testnet.stellarindex.io/transactions/d7ca08f658c4a7a5067a229e7fd9b8ec1481aa4760b8d25ca346cb312afb7085) | Its contract asks for its release |
| [d348dc2e…](https://testnet.stellarindex.io/transactions/d348dc2ee7b2daab2cbe5d8066754be7d460fb65037c464e3b5f94f69504c6e2) | It's released, one ledger later |
| [58ddcb2e…](https://testnet.stellarindex.io/transactions/58ddcb2ef99d30a6bbb1aa1a561a45e306662c68a9f88a96c7a89371f4ff76cb) | The other counter: a commit of 5 is accepted |
| [c5528147…](https://testnet.stellarindex.io/transactions/c55281470ef2ae79495824594b088f1b42da730715587b4ea9ce8bb7da709f60) | Expected refusal: the operator signed a commit of 3 after it. The transaction failed, as the counter's contract [refuses a count that goes down](evidence/rules.txt) |
| [6ec6a924…](https://testnet.stellarindex.io/transactions/6ec6a924aface05822a7dbfbfd1b3520c87910adfb86e9d43ed74ca70df43094) | A state of 8 is accepted, and the record is released |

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
| A tap on Tapline, from a home, until it is in a block | [70 ms](evidence/taps.txt) at the median, for 39 of 40 taps. One didn't count |
| The same tap, until its odds are fixed by the first price seen after it | [483 ms](evidence/taps.txt) at the median |
| Locking our counter's record on testnet | [0.079 XLM](evidence/fees.txt), 0.115 as the first on a hub, and [2.75](https://flyby.network/docs/project/#costs) the first time with its code |
| `docker compose up` in a fresh clone on a 2016 laptop with 4 cores, until every page was up | [10 minutes and 27 seconds](evidence/first-start.txt) |
| The same with `npm start`, which downloads the engine, on 6 threads of a Ryzen 7 9850X3D | [2 minutes and 9 seconds](evidence/first-start.txt) |

[How we measured, and the rest](evidence/README.md)

## Trust

- One operator runs a session. On our public ones that's us. In Europe a commit or a payout also needs three of the four members of the
  [council](https://flyby.network/docs/council/), and two of the four are ours. In the US there is no council. The
  [status page](https://flyby.network/status/#councils) says who sits on it now, and which members are our own.
- Stellar checks signatures, not the work. A bad operator could commit a wrong state or pay deposits out wrongly, but never more of a
  token than was deposited with it. An app's contract on Stellar can [refuse what breaks its rules](https://flyby.network/docs/stellar/#check).
  A false result that breaks none, such as another winner, passes. Without a council, who won is the operator's word.
- If the operator signs alone, whoever steals its key can take every deposit, unless there's [a limit for each day](https://flyby.network/docs/operator/#owner).
  Our public sessions have none, [as a stranger could use it up](https://flyby.network/security/limits/#pause).
- If it goes silent, players who saved the key file from the app can take out their tokens [about a day after asking](https://flyby.network/leave/),
  as of the results that it posts every five minutes. Our apps' contracts can take their records back about an hour after asking, as of the last commit. [Sealed
  bids](https://flyby.network/docs/templates/auction/#limits) can only once the operator is closed. [We tried it](evidence/README.md#the-way-out).

[The main points on one page](https://flyby.network/security/), [all known limits](https://flyby.network/security/limits/), and
[how to check a session yourself](https://flyby.network/docs/council/#witness) in its first seven days.

### Unfinished

- We plan to go to Stellar's mainnet in Q2 2027. [What has to come first](https://flyby.network/docs/project/#real-money), such as an outside audit,
  isn't done yet.
- Two of the four members on the council of our public session in Europe are our own.
  [What that leaves to trust](https://flyby.network/docs/council/#who). Our session in the US has no council.
- If any two of the four are off, commits, payouts and results wait. If they stay off, [anyone can close the session for good](https://flyby.network/security/#money)
  about a day after somebody asked for a sign of life.
- The operator learns the quick random values first, and could [use that](https://flyby.network/security/limits/#operator). Nobody knows a
  [sealed one](https://flyby.network/docs/random/sealed/) early.
- Bets are settled by the session's prices. On Stellar, Up or down and Tapline only refuse a record whose prices are far from the [price guard's](https://flyby.network/docs/prices/#guard).
- [Tapline's odds](https://tapline.trade/odds/) are for test money. They're about even on purpose, and
  [a program that we trained](https://tapline.trade/odds/#beaten) got back [107.3](evidence/odds-bitcoin-program-testnet.txt) of every 100 staked in our tests, on the squares it picked.
- In Holdfast [a changed page can aim by machine](https://holdfast.flyby.network/about/#cannot).
- Private sessions, one session across regions and disputes aren't built.

## Project Thruput

A session runs the engine of [Project Thruput](https://www.thruput.network/), which the Stellar Development Foundation
[introduced](https://stellar.org/blog/foundation-news/introducing-stellar-project-thruput) as a preview on 28 October 2026. It has only a development
network so far, and how it will relate to Stellar's network [isn't decided](https://www.thruput.network/docs/architecture/). A session is one
node of the engine, which its own help calls "a local development node".
[If Thruput changes](https://flyby.network/docs/if-thruput-changes/) says what of an app stays on Stellar, and what would be written again.

The engine, the Rust SDK for session contracts, the TypeScript client under our SDK and the command-line tool are the work of Thruput's developers.
We thank them for it. Ours are the hub, the port, the gateway, the council, our SDKs and [34 patches](engine-patches) for how a session uses the engine.
The public session runs [with them](https://flyby.network/docs/operator/#our-engine). [What a new version of the engine takes](engine-patches/README.md#new-engine-versions)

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

In what we read of these five, no contract of the app's own checks each new state on the chain, as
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

One package in the pages is under the AGPL 3.0: [xBull's connector](https://github.com/Creit-Tech/xbull-wallet-connect/tree/0.4.0), version 0.4.0,
which we use unchanged for people with that wallet. Only that part is under [its own licence](apps/licences/xbull-wallet-connect.txt), and the rest of
Flyby is under Apache 2.0. Each page's `licenses.txt` names all packages in it, with their licences.
