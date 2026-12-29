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
npm start        # then open http://localhost:5172/fly/ and send the counter up
```

This starts a session on Stellar testnet, the site and eleven apps. The terminal prints the address of every page, and `Ctrl-C` stops them.

- You need Node 22.18 or newer and [Rust](https://rustup.rs), or only Docker and `docker compose up`. On a Mac with an Intel chip only Docker works.
- It takes 8 GB of memory, well over 10 GB of free disk, and right after the start about 6 processor threads. `npm start -- --apps site,tapline` starts less.
- On an ext4 disk, which Docker usually has, the engine stops for good at about 8.4 million blocks, [a day at full speed](https://flyby.network/docs/operator/#disk).
- It needs no environment variables ([two are optional](https://flyby.network/docs/local/#three-ways)) and no keys. Testnet's faucet pays.
- Ports 5172, 8787 and 8788 have to be free. The apps are at 5171, 5173, 5175 to 5179 and 5181 to 5184.

[More on running it](https://flyby.network/docs/local/)

To check our public session without starting your own, run `npm ci`, then `npm run example -- https://session.flyby.network`. It sends a counter
and test XLM there and back, and links each transaction ([what it printed](evidence/example.txt)).

### Your own app

```sh
npm run new -- garden              # makes apps/garden: both contracts, their deployment and a page
npm run contracts -- garden        # builds the contracts, and again after you change them
npm run dev -w @flyby/garden       # with `npm start` running: deploys them and opens the page on port 5180
```

The [quickstart](https://flyby.network/docs/quickstart/) names the tools, and does it without this repository too.
[Your first app](https://flyby.network/docs/first-app/) goes on from there.

## Who it's for

Teams whose app changes many times a second, such as [somebody who quotes on an exchange](https://flyby.network/use/#worked).
[Stellar by itself is better](https://flyby.network/use/#choose) for payments, votes and most trading of real assets.

Our [eleven apps](https://flyby.network/apps/) show what a session adds. Their money is test money, and
[some of their players are our bots](https://flyby.network/docs/project/#real).

## On testnet

A counter's trip on 28 December 2026. [Every app has such a transaction](evidence/README.md#transactions).

| Transaction | What it shows |
|---|---|
| [08817ffa…](https://testnet.steexp.com/tx/08817ffa6808a344c6a478c0c5dd1f5d1342f42ac6be407020eb22ba7d7a85a4) | A record is locked for the session |
| [22e208d6…](https://testnet.steexp.com/tx/22e208d62ea3e1103cf56fb3e80ffbfdf244f9a045de29f78017c1c6d2935559) | It's committed, and a Stellar contract is called in that transaction |
| [d9e6b982…](https://testnet.steexp.com/tx/d9e6b98225c2bbe26bbb9b2b9c8d171e30c4a543b10b9087ca0e3416327bf38d) | Its contract asks for its release |
| [8b53d411…](https://testnet.steexp.com/tx/8b53d4116b1514e88759643531909d66991b87514e565f532a17f533ef4f0ce1) | It's released, two ledgers later |

Our public session's contracts, [as it names them now](live/contracts.ts):

| Contract | On Stellar | Contract | On Stellar |
|---|---|---|---|
| The hub | [CDMH…HJ3X](https://testnet.steexp.com/contract/CDMH7G2TVU3CT5EP3PHPKI2SADHLYGXZI5A3AC6NN4JODRYHSZI2HJ3X) | The counter | [CAH3…T7K4](https://testnet.steexp.com/contract/CAH32SE7332GYTJ6CLE4VYUEEWFRH64MOJ5IITNXJWXPXQHNSC6FT7K4) |
| Tapline | [CDSU…OQDH](https://testnet.steexp.com/contract/CDSUFMWOLXXMXKF2V5KFDW56JK2SGJTRTCLAQ4QF5AHP2M2ZGJUFOQDH), [CD3L…6IWI](https://testnet.steexp.com/contract/CD3LIFXPIXACUWDNDGN6WIO3HVLBTRMZTJMGTU5ITCWYSHSKB5XA6IWI) | Holdfast | [CBWV…N2QM](https://testnet.steexp.com/contract/CBWVG5736IHK7MOZUEVNLT6S5U7H44FSWPCXZBLVHZWHQCQZYNSBN2QM) |
| Exchange | [CCJC…ZSSD](https://testnet.steexp.com/contract/CCJCWQY3JHZO7D4FYUQYNDV4RFE5IXY3UQFK2LCJUK5SO43DMYKLZSSD) | Budget | [CBA3…ZJNQ](https://testnet.steexp.com/contract/CBA37TU5CFKGJWDCCRF4QZNIK4UA6RCVDCLJ3IMKARUUF7Q7RYIGZJNQ) |
| Stream | [CC6I…VJEJ](https://testnet.steexp.com/contract/CC6I4KAUIVZVQDLI2SZUACFVLK46OPW3ENHZ7JOYENGNCD3HHM6QVJEJ) | Sealed bids | [CCZ2…MR53](https://testnet.steexp.com/contract/CCZ2LDNTMEZ7PTKRBABYDBQMWJPXGALZJYGCORE5TPFBAAOXIT2CMR53) |
| Up or down | [CAIM…RAZ5](https://testnet.steexp.com/contract/CAIMX7YZ7SCDFESFTFW5SGX6SGVFHDAPXEHKIIF5PTW33Y6MGXICRAZ5) | Outgrow | [CDFO…XGHE](https://testnet.steexp.com/contract/CDFOUT5TZCUGDMH5NIP7XELKEFCAVOKKS4OSYOTGEOP4BN2TWZXZXGHE), [CDOC…RK3K](https://testnet.steexp.com/contract/CDOCVUILFM7FHZG5AF6OWTKRA4PFQTNXLY2Y2K622KH46H7YYWTORK3K) |
| Roulette | [CCDX…KEFW](https://testnet.steexp.com/contract/CCDXW7XGHA6CYY4HKJNOOYYWSLZWTMJXOYBDAB6ACXW2NOZO3TNKKEFW) | Coin flip | [CB6Y…OHGL](https://testnet.steexp.com/contract/CB6YNW35AGMOCRDCNPTYG53GD4W2Q24GMY5GZFSXKWHLFTQJH4EVOHGL) |
| Dice | [CB2D…S4BG](https://testnet.steexp.com/contract/CB2DRI3S7LRKEA7OXVBITEUQ45JMPHKDMWPFW55VZFWNO7KX47GBS4BG) | | |

## Our figures

| What | Measured |
|---|---|
| A new block on our server, while people use the session | [about every 10 ms](https://flyby.network/docs/concepts/#pace) |
| An offer on Exchange, placed from a home | [65 ms](evidence/offers.txt) at the median |
| A tap on Tapline, from a home | [67 ms](evidence/taps.txt) at the median |
| Locking a record on testnet | [0.018 to about 0.10 XLM](https://flyby.network/docs/project/#costs), and 2.75 the first time with our counter's code |
| `docker compose up` in a fresh clone on a 2016 laptop with 4 cores, until every page was up | [10 minutes and 27 seconds](evidence/first-start.txt) |
| The same with `npm start`, on 6 threads of a Ryzen 7 9850X3D | [3 minutes and 38 seconds](evidence/first-start.txt) |

[How we measured, and the rest](evidence/README.md)

## Trust

- One operator runs a session. On the public one that's us, and we sign alone.
- Stellar checks its signature, not its work. A bad operator could commit a wrong state or pay deposits out wrongly, but never more of a
  token than was deposited with it.
- Deposited tokens can't leave without the operator.
- If it goes silent, the contracts of all our apps but [Sealed bids](https://flyby.network/docs/templates/auction/#limits) can take their records
  back about an hour after asking, as of the last commit. [We tried it](evidence/README.md#the-way-out).
- Use test money only.

[All that could go wrong](https://flyby.network/security/), and [how to check a session yourself](https://flyby.network/docs/council/#witness) in its first seven days.

### Unfinished

- The public session has no [council](https://flyby.network/docs/council/), whose members would run every block again and sign too.
- A session's history is never trimmed. It grows by [about 2 GB a day](evidence/at-rest.txt) idle, and far more in use.
- The operator learns random values first, and could [use that](https://flyby.network/security/#operator).
- None of our apps settles by the [price guard](https://flyby.network/docs/prices/#guard) yet.
- An operator sends one transaction of commits a ledger, for one app at a time.
- Tapline's odds [can be beaten](https://tapline.trade/odds/) by someone who sees Binance's prices first.
- In Holdfast [a changed page can aim by machine](https://holdfast.flyby.network/about/#cannot).
- Private sessions, one session across regions and disputes aren't built.

[All limits](https://flyby.network/docs/reference/limits/)

## Project Thruput

A session runs the engine of [Project Thruput](https://www.thruput.network/), which the Stellar Development Foundation
[introduced](https://stellar.org/blog/foundation-news/introducing-stellar-project-thruput) as a preview on 28 October 2026. It has only a development
network so far, and how it will relate to Stellar's network [isn't decided](https://www.thruput.network/docs/architecture/). A session is one
node of the engine, which its own help calls "a local development node".

The engine, the Rust SDK for session contracts, the TypeScript client under our SDK and the command-line tool are the work of Thruput's developers.
We thank them for it. Ours are the hub, the port, the gateway, the council, our SDKs and [28 patches](engine-patches) for how a session uses the engine.
The public session runs [with them](https://flyby.network/docs/operator/#our-engine), `npm start` with Thruput's release.

## What it uses of Stellar

Protocol 30 in all 17 contracts in `contracts/stellar`, passkey accounts, calls across contracts and SEP-40 oracles.
[Each with its place in the code](evidence/README.md#what-it-uses-of-stellar)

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
  [Your contract refuses changes](stellar/counter/src/lib.rs#L55) until the hub [gives it back](stellar/hub/src/lib.rs#L532).

## The code

The core is 2,935 lines in four files: [the hub](stellar/hub/src/lib.rs) (832), [the port](engine/port/src/lib.rs) (201),
[the bridge](gateway/src/bridge.ts) (901) and [a council member](gateway/src/member.ts) (1001).
[Where the rest is, and how to run the tests](https://flyby.network/docs/project/#source)

To take part, open an issue or a pull request ([how](https://flyby.network/docs/project/#take-part)). A hole that could cost somebody something
goes to [SECURITY.md](SECURITY.md). For a coding agent there's [skill.md](https://flyby.network/skill.md).

## Licence

Apache 2.0, like Thruput, which is installed separately. The patches in `engine-patches` are to its code. In Holdfast, sounds, models and
fonts from others keep their own licences: [credits.json](apps/holdfast/page/src/play/credits.json) names those that ask for credit.
