# Evidence

The raw output behind the numbers in the [README](../README.md), and how to get it again.

| Claim | File | Run it again | Machine and date |
|---|---|---|---|
| Anyone can take a record and tokens through our public session in about two minutes | [example.txt](example.txt) | `npm install`, then `npm run example -- https://session.flyby.network` | A new clone on an Apple M1 Max, 28 December 2026: 22 s to install, 65 s to run. Two earlier runs took 92 and 100 s |
| On a clean Linux every page was up 3 minutes and 38 seconds after the first command in a fresh clone | [first-start.txt](first-start.txt), with each step | The commands are in the file | A PC with 6 threads of an AMD Ryzen 7 9850X3D, Ubuntu under WSL2, 28 December 2026 |
| An owner gets a record back from a dead operator, deposits stay, and the hub refuses eight wrong calls | [way-out.txt](way-out.txt), made by [way-out.ts](way-out.ts) | `node evidence/way-out.ts`, after `npm start` has installed the engine | A PC with Linux under WSL2, on Stellar testnet, 28 December 2026 |
| A council of four signs what is right, refuses a wrong count and a theft, and does without one of its members | [council.txt](council.txt), made by [council.ts](council.ts) | `node evidence/council.ts`, after `npm start` has installed the engine | A PC with 4 of an AMD Ryzen 7 9850X3D's 16 threads, Linux under WSL2, on Stellar testnet, 28 December 2026 |
| A witness finds a session right, and names a commit that its operator made up | [witness.txt](witness.txt), made by [witness.ts](witness.ts) | `node evidence/witness.ts`, after `npm start` has installed the engine | A PC with 4 of an AMD Ryzen 7 9850X3D's 16 threads, Linux under WSL2, on Stellar testnet, 28 December 2026 |
| The first 553,841 blocks of our public session came out the same on another machine, and the 640 commits, 4 actions and 5 cash-outs that reached Stellar by then match them. We ran it ourselves | [witness.txt](witness.txt), second part | `npm run witness -- --session https://session.flyby.network --to 550000`, while that session is up | The same PC, with our engine and `eatmydata` |
| With our engine a witness runs 57 blocks a second again if it waits for the PC's disk, and 429 if it doesn't. The release runs 26 and 55 | [witness-speed.txt](witness-speed.txt) | The witness prints its speed each minute | The same PC with all 16 threads |
| A session in use makes a block about every 10 ms | [pace.txt](pace.txt), made by [pace.mjs](pace.mjs) | `node evidence/pace.mjs https://session.flyby.network 10` | Our server, counted from a Mac, 28 December 2026: 104 blocks a second |
| One call takes 15 ms at the median beside the nine apps we had then | [one-player.txt](one-player.txt) | `node gateway/scripts/crowd.ts http://127.0.0.1:8787 1 1000 1` beside a running session | Our server, 8 cores of an AMD EPYC (Genoa), 27 December 2026 |
| 12 ms in a fresh session, 20 with the release, and the table for 1, 50 and 200 players | [engines.txt](engines.txt), made by [engines.sh](engines.sh) | The two commands below. `engines.sh` is what we ran, and it fits only our server | The same, 27 December 2026 |
| Eight players of Holdfast behind one address, who all run and fire without a pause, have no call refused. An address that sends all it can adds 14 to 49 ms to the others' median | [one-address.txt](one-address.txt), made by [one-address.ts](one-address.ts) | The commands below, with `node evidence/one-address.ts http://127.0.0.1:8787` as the last | A PC with Linux under WSL2, on Stellar testnet, 28 December 2026 |
| A lock cost 0.018 to 0.043 XLM on testnet, a commit 0.0006 to 0.0075 and a release 0.0011 to 0.0025 | [fees.txt](fees.txt), with the command | It's in the file | Single transactions of 26 to 28 December 2026, read on the 28th |
| With nobody there a session keeps about 2 GB a day | [at-rest.txt](at-rest.txt), with the commands | They are in the file, for a session whose data has a disk of its own | Our US server, on Stellar testnet, 28 December 2026 |
| A tap from a home took 67 ms at the median, 124 at worst, and 38 of 40 clicks were confirmed | [taps.txt](taps.txt) | `node evidence/taps.mjs <page> 40` | Chrome on a Mac, 28 December 2026 |
| From a home a turn in Outgrow came back in a step of the contract after 95 ms at the median, 198 at worst. A step comes every 50 ms | [steer.txt](steer.txt), made by [steer.ts](steer.ts) | `node evidence/steer.ts https://engulf.flyby.network https://session.flyby.network` | Node on a busy Mac, over a home's line to our public session, 28 December 2026. 300 turns, nine of ten within 118 ms |
| Placing an offer took 66 ms at the median on Exchange and 4.1 s in Stellar's own order book, cancelling it 65 ms and 3.5 s | [offers.txt](offers.txt), made by [offers.ts](offers.ts) | `node evidence/offers.ts 20` | Node on a Mac at a home, on Stellar testnet, 28 December 2026 |
| Tapline's Bitcoin odds kept 4.0% of blind taps, from 1.5% to 6.7% by quarter | [odds-bitcoin.txt](odds-bitcoin.txt) | `python3 apps/tapline/backtest/backtest.py FOLDER`. It needs numpy and fetches about 3 GB of prices from Binance | Apple M1 Max, 28 December 2026 |
| On Bitcoin's nearest squares, someone who saw Binance's price first got back 130 of every 100 | [odds-bitcoin-ahead.txt](odds-bitcoin-ahead.txt) | The command is in the file, but the recording isn't in the project | Prices recorded on 24 to 26 December 2026, played again on 28 December |
| On XLM's board players got back 85 of every 100 | [odds-xlm.txt](odds-xlm.txt), from the prices in [xlm-prices.csv.gz](xlm-prices.csv.gz) | The commands are in the file. Run them in `apps/tapline` | Prices recorded on 27 December 2026, 00:31 to 10:33 UTC, played again on 28 December |
| One round of Up or down in ten ends where it started, 45 in 100 on the quietest day, and 5 in 100 if rounds took 30 seconds | [rounds.txt](rounds.txt), made by [rounds.py](rounds.py) | `python3 evidence/rounds.py FOLDER`. It needs numpy and fetches 91 days of prices from Binance | Apple M1 Max, 28 December 2026, on prices from 25 September to 24 December |
| The public session's own contracts are the ones in `contracts/engine`, byte for byte, by its own answer | Made by [code.mjs](code.mjs) | `node evidence/code.mjs https://session.flyby.network`, and an app's address after it to compare that too | Our public session, 28 December 2026 |
| Tests hold the hub's rules | [break-rules-hub.txt](break-rules-hub.txt) | `python3 contracts/break-rules.py stellar/hub`, in a copy of the repository | Apple M1 Max, 27 December 2026 |
| Our engine built from an empty cache gives the same three files again, in 50 minutes | [engine-build.txt](engine-build.txt), with the hashes | The command is in the file | 4 threads of an AMD Ryzen 7 9850X3D, Ubuntu under WSL2, 28 December 2026 |
| A build on a Mac gives the same bytes | [build.txt](build.txt) | `npm run contracts -- dice`, then `git status` | Apple M1 Max, 27 December 2026 |

To time a session of your own, stop `npm start`, which has installed the engine, and run these in two terminals. For our
engine, put `FLYBY_ENGINE=$PWD/.engine` before the first.

```sh
npm start --workspace gateway -- --network testnet --behind-proxy
node gateway/scripts/crowd.ts http://127.0.0.1:8787 200 60 6   # players, calls each, programs that make them
```

For the players behind one address, Holdfast's bots have to run too: `node host/main.ts --gateway http://127.0.0.1:8787` in
`apps/holdfast`.

## The way out

`way-out.ts` starts an operator of its own on testnet, with new keys and a new hub, and kills it. It takes about 65 minutes, as the hub
gives an operator 720 ledgers to answer. It uses ports 9871 and 9872, or the one you name and the next.

Wrong calls are sent without a dry run, so they stand on Stellar as failed transactions. The hub's reason is in each one's
diagnostic events:

| Call | The hub says |
|---|---|
| [908c4b44…](https://testnet.steexp.com/tx/908c4b444e4d58d2a4c6e6dae83bddd01132ba030102ddd2fc76fa29e4e9042e), a commit with a forged signature | The signature check fails |
| [85e15444…](https://testnet.steexp.com/tx/85e15444d29fef62cd867cf9f0993470e9d5406a8c1c4b0cdf3ac574c15f68d1), the operator's commit a second time, unchanged | `WrongCommit` |
| [aa8502d7…](https://testnet.steexp.com/tx/aa8502d7d199fe5ddca370191cc3576fdfe5a3855fce8bd2375c982e8578e32b), a commit by operator 2 for a record lent to operator 1 | `WrongOperator` |
| [26f123f5…](https://testnet.steexp.com/tx/26f123f5f9a797f6debb2a88090edc7bb3ec6c3e1c5ca79745661711c87febf6), a commit after the owner took the record back | `NotDelegated` |
| [e1e42a42…](https://testnet.steexp.com/tx/e1e42a42c19193130b59ee241589368c262863a32cc5a94526b9d9b2100bf326), a cash-out signed by the owner instead of the operator | The signature check fails |
| [1ee8e4b3…](https://testnet.steexp.com/tx/1ee8e4b3b4dd5a228e2d90bc12c293532b1e33b6d31b3618f0fe8f27a41558ef), a cash-out a second time, unchanged | `NothingDue` |
| [9a8ba65c…](https://testnet.steexp.com/tx/9a8ba65cf5e9e409883ba965d36a7552d6a607011157ccf63882bcbff963731a), a cash-out of more than was deposited | `Underfunded` |
| [86b62a56…](https://testnet.steexp.com/tx/86b62a565bf282fe9993d730a65396c55a2bcd56640e656f99d6a42788d9bb77), the owner takes the record before the hour is up | `TooEarly` |

A player who asks for 31 XLM with 30 left is refused on the session, by its token contract. The hub only knows
the total of an operator's deposits. In a dry run it accepted a wrong count and a cash-out of everybody's deposits, both signed by the operator.

## The council

`council.ts` runs a session and its four members on one machine, so it proves nothing about independence. It takes the operator's keys
from the session's folder to cheat with them, and needs about 7 GB of memory. We had 6, and 1 GB of it went to swap, so the engines
can use a little more than the file says.

- **Time.** A member's answer took 0.53 s at the median, as each has to run the commit's block first. A commit was on Stellar 5.2 s after the
  call, most of it Stellar's own ledger. That is once the members have caught up. If they start late, the first commit can take several
  minutes on one machine: here about three and a half passed between the time in the first line and 14:17:46, when Stellar saw the owner's account.
  The script prints it now.
- **Pace.** That was with a block every 100 ms. With one every 10 ms the members didn't keep up on this PC, even with
  [our engine](../README.md#our-engine), which the public session runs: they made 21 blocks a second, the session slowed down for them, and an
  answer took 1.8 s. The command was `FLYBY_ENGINE=$PWD/.engine node evidence/council.ts 9881 10`. We ended that run by hand once it had these numbers,
  so [council-10ms.txt](council-10ms.txt) stops there, and we haven't seen the rest of the script finish at that speed.
- **Memory.** About 1.2 GB a member, 1 GB of it the engine, which takes that much before anything is stored in it.
- **The theft.** The members say "Not seen" of the cash-out, as no such thing ever happened on the session.
- **The changed block.** The file says that member 4 "stops for good". It stops signing and says why. Started again, it checks every
  block from the first. The script now says it that way, and the output is as it came.

## The witness

`witness.ts` runs a session without a council, and then the command that [anybody can run](https://flyby.network/docs/council/#witness), twice.
Between the two it takes the operator's keys from the session's folder and commits a count that nobody tapped. Stellar takes it, as the
operator's signature is all it asks for there. The witness ends with 20 and names the transaction. We run both sides, so it shows that the
check works, and not that somebody independent did it. It uses ports 9861 to 9864, or the one you name and the next three.

- **What its answers prove.** 0, "all right": every commit, action and cash-out that the operator brought to Stellar up to that block follows from the
  blocks that the session gives. 20, "differs": a transaction or a block that it names does not. 21, "couldn't check": nothing, for or against the operator.
- **What it can't tell.** [The page about it](https://flyby.network/docs/council/#witness) lists that: calls that the operator left out, wrong clocks,
  wrong prices and random values held back, for example.
- **Trouble of its own.** If its engine stops, a server doesn't answer or a transaction stays open, it says so and ends with 21.
- **The speed.** The blocks were fetched before, so the network doesn't count there. Over a home's line our public session's were checked at 270 to 390 a second, on two of the PC's threads. Started again at block 506,482, it first read its own blocks back, which took 25 s at most. Its folder had 4.7 GB then.

## What to know when you read them

- **The table.** `pub3` is our engine before patch 21 in `fast-engine/hogd`, which came later that day. The two engines took turns, three rounds each, with 1,000, 5,000 and 12,000 calls:
  108,000 in all. The README has the middle round. With 200 players the release left six calls unanswered in one round, so
  that row is the mean of its other two. Our live session ran on the same server meanwhile. With 200 players the slowest
  call took up to 2.6 seconds with our engine and up to 5.1 with the release.
- **The offers.** Both times run from before the call is signed until its result is known, so on Stellar they hold the wait for the next
  ledger. Each transaction there was sent at random, 0 to 5 seconds after the step before it, so it took from 0.9 to 5.9 seconds, and
  which of the two medians is higher is chance. The file's links to the session show these calls only while that session runs.
  On Exchange the script waits half a second before it cancels: right behind another call
  Node opens a new connection, which takes longer than the call. A browser sends both over one. The script asks Stellar every 100 ms,
  and it listens to the session as Exchange's page does. Every transaction is in the file. On the session `/blocks` shows the call as it
  was signed.
- **The taps.** `taps.mjs` signs in with a passkey, clicks five places in turn, and prints what the page said of every click.
  Of 40, one came as the odds moved and one was on a square that isn't sold. A second run a minute later had 38 of 40 too,
  with a median of 69 ms.
- **Tapline on Bitcoin.** These odds can be beaten, and the pool can run nearly dry. With 24 taps each half minute, a pool of
  40,000 was down to 1% in the worst spell of 13 weeks, and had lost a fifth at some point in 9% of them. A program that had learnt
  from months of prices gained 4.7%, give or take 0.5, on 13.8% of the squares, and 9.7% on 2.9%. The worst week cost the pool 7.1%
  of the stakes.
  `backtest.py` ends with an error, "Slices that paid go on paying". It fails on the odds fitted on the later days and judged on
  the year and a half before: a player who kept to the kinds of square that had paid gained 0.9%, give or take 0.3. On the six
  quarters themselves that player lost 1.5%, give or take 0.4.
- **Tapline on XLM.** Every square on sale was tapped each three seconds, with the board's rows of $0.00005 and sales that end
  one second ahead. All ten hours gave back 85.0%, give or take 1.7, and the first eight 83.8%. It's one night of prices. The file
  also has the runs with the smaller squares of before, which gave back 87.9%, and 88.6% over all ten hours.
- **The hub.** Of 104 changes, tests caught 94, and 8 did not build. The two they missed are at the exact limit: no test
  sets a session address of exactly 200 bytes, or commits a state of exactly 4,096. Tests do refuse longer ones.
- **The build.** Only Dice and Predict were built for this, not every contract. CI compares hashes of each contract's source and
  of the built files with `contracts/sources.txt`, which only a build writes. So it notices a source changed without a
  build, but doesn't prove that a built file came from its source. To check that, rebuild with `npm run contracts` on a Mac with Apple
  silicon, Rust 1.99.1 for the Stellar half and `stellar` 30.0.1. Another `stellar` version gives other bytes. On Linux (arm64)
  all contracts of a session and its apps came out the same but three: the port, the token and Dice.
