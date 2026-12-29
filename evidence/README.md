# Evidence

The raw output behind the numbers in the [README](../README.md), and how to get it again: [transactions](#transactions),
[the way out](#the-way-out), [speed](#speed), [the council](#the-council).

| Claim | File | Run it again | Machine and date |
|---|---|---|---|
| Anyone can take a record and tokens through our public session in about two minutes | [example.txt](example.txt) | `npm install`, then `npm run example -- https://session.flyby.network` | A new clone on an Apple M1 Max, 28 December 2026: 22 s to install, 65 s to run. Two earlier runs took 92 and 100 s |
| On a clean Linux every page was up 3 minutes and 38 seconds after the first command in a fresh clone | [first-start.txt](first-start.txt), with each step | The commands are in the file | A PC with 6 threads of an AMD Ryzen 7 9850X3D, Ubuntu under WSL2, 28 December 2026 |
| A new project outside the repository has its own contracts on our public session after about four minutes, and its counter goes there and back | [own-project.txt](own-project.txt), with each step. The page's times are made by [own-project.mjs](own-project.mjs) | The [quickstart](https://flyby.network/docs/quickstart/#your-own-project)'s lines, then `node evidence/own-project.mjs` while `npm run dev` runs | A busy Apple M1 Max, 28 December 2026. The SDK and the crates came from the same Mac, as they weren't public yet |
| An owner gets a record back from a dead operator, deposits stay, and the hub refuses eight wrong calls | [way-out.txt](way-out.txt), made by [way-out.ts](way-out.ts) | `node evidence/way-out.ts`, after `npm start` has installed the engine | A PC with Linux under WSL2, on Stellar testnet, 28 December 2026 |
| A council of four signs what is right, refuses a wrong count and a theft, and does without one of its members | [council.txt](council.txt), made by [council.ts](council.ts) | `node evidence/council.ts`, after `npm start` has installed the engine | A PC with 4 of an AMD Ryzen 7 9850X3D's 16 threads, Linux under WSL2, on Stellar testnet, 28 December 2026 |
| A witness finds a session right, and names a commit that its operator made up | [witness.txt](witness.txt), made by [witness.ts](witness.ts) | `node evidence/witness.ts`, after `npm start` has installed the engine | A PC with 4 of an AMD Ryzen 7 9850X3D's 16 threads, Linux under WSL2, on Stellar testnet, 28 December 2026 |
| The first 553,841 blocks of our public session came out the same on another machine, and the 640 commits, 4 actions and 5 cash-outs that reached Stellar by then match them, as an earlier version of the check compared them, commit 28efcdf9. We ran it ourselves | [witness.txt](witness.txt), second part | That session is over | The same PC, with our patches to the engine and `eatmydata` |
| The first 10,000 blocks of the present public session came out the same too, and the 22 commits, 2 actions and 3 cash-outs that reached Stellar by then match them. We ran it ourselves | [witness.txt](witness.txt), third part | `npm run witness -- --session https://session.flyby.network --to 10000 --dir /dev/shm/witness`, in the first seven days after its start | The same PC, with Thruput's release |
| Its first 100,000 blocks came out the same from a fresh clone, in 30 minutes, with 124 commits, 5 actions and 21 cash-outs. We ran it ourselves | [witness.txt](witness.txt), fourth part | The same command with `--to 100000`, in those seven days | The same PC, with Thruput's release |
| All of the present session up to 02:05 UTC on 29 December came out the same, 1,409,427 blocks, through two restarts of it. The 2,201 commits, 34 actions and 395 cash-outs by then match. We ran it ourselves, for 3 hours and 16 minutes | [witness.txt](witness.txt), fifth part | The same command without `--to`, in those seven days | The same PC, with our patches to the engine and `eatmydata` |
| All of our US session came out the same too, 854,421 blocks, and its 127 commits, 99 actions and 38 cash-outs match. All of that is our own play, with six accounts of ours for three hours: 28 rounds of Holdfast won, 35 deposits and 38 cash-outs. We ran the witness ourselves too | [witness.txt](witness.txt), sixth part, and [every transaction](us-accounts.txt) | The same with `--session https://session-us.flyby.network` | The same PC, engine and `eatmydata` |
| A witness runs 57 blocks a second again if it waits for the PC's disk, and 429 if it doesn't, with our patches to the engine | [witness-speed.txt](witness-speed.txt) | The witness prints its speed each minute | The same PC with all 16 threads |
| A session with a page open makes a block about every 10 ms on our server | [pace.txt](pace.txt), made by [pace.mjs](pace.mjs) | `node evidence/pace.mjs https://session.flyby.network 10` counts the session of now. The one of then is over | Our server, counted from a Mac, 28 December 2026: 104 blocks a second |
| In a Holdfast match with seven players it made one every 12 ms | [pace-match.txt](pace-match.txt), made by [pace-then.ts](pace-then.ts) | `node evidence/pace-then.ts https://session.flyby.network 2026-12-29T00:10:00Z 2026-12-29T01:40:00Z`, until that session is started anew | The same server, an hour and a half on 29 December 2026: 82.5 blocks a second. All seven were ours, four of them bots |
| One call takes 15 ms at the median beside the nine apps we had then | [one-player.txt](one-player.txt) | `node gateway/scripts/crowd.ts http://127.0.0.1:8787 1 1000 1` beside a running session | Our server, 8 cores of an AMD EPYC (Genoa), 27 December 2026 |
| The [table](#speed) for 1, 50 and 200 users in a fresh session on our server | [engines.txt](engines.txt), made by [engines.sh](engines.sh) | The two commands below. `engines.sh` is what we ran, and it fits only our server | The same, 27 December 2026 |
| Eight players of Holdfast behind one address, who all run and fire without a pause, have no call refused. An address that sends all it can adds 14 to 49 ms to the others' median | [one-address.txt](one-address.txt), made by [one-address.ts](one-address.ts) | The commands below, with `node evidence/one-address.ts http://127.0.0.1:8787` as the last | A PC with Linux under WSL2, on Stellar testnet, 28 December 2026 |
| A lock cost 0.018 to 0.10 XLM on testnet, a commit 0.0006 to 0.042 and a release 0.0010 to 0.0033. One lock cost 2.75, as the first with new contract code | [fees.txt](fees.txt), partly made by [fees.mjs](fees.mjs) | `node evidence/fees.mjs` | All 1,151 transactions of the first two hours on our public hubs, 28 December 2026, and 18 single ones from the days before |
| With nobody there a session keeps about 2 GB a day | [at-rest.txt](at-rest.txt), with the commands | They are in the file, for a session whose data has a disk of its own | Our US server, on Stellar testnet, 28 December 2026 |
| A tap from a home took 67 ms at the median, 124 at worst, and 38 of 40 clicks were confirmed | [taps.txt](taps.txt) | `node evidence/taps.mjs <page> 40` | Chrome on a Mac, 28 December 2026 |
| From a home a turn in Outgrow came back in a step of the contract after 97 ms at the median, 226 at worst. A step comes every 50 ms | [steer.txt](steer.txt), made by [steer.ts](steer.ts) | `node evidence/steer.ts https://outgrow.flyby.network https://session.flyby.network` | Node on a busy Mac, over a home's line to our public session, 28 December 2026. 300 turns, nine of ten within 119 ms |
| Locking a counter took 5.9 s at the median and 9.4 at worst, bringing it home 9.4 s and 17.2 | [trips.txt](trips.txt), made by [trips.ts](trips.ts) | `node evidence/trips.ts 30` | Node on a busy Mac, over a home's line to our public session, 28 December 2026 |
| When 150 people bid at once on a lot of Sealed bids all get in. The last answer came after 6.3 seconds on a quiet PC, 2.6 with our patches to the engine, and 5.5 to 18 on a busy Mac, where 3 or 4 had none in the slowest run. With our program down, all 150 had their bid opened by their own page in six of seven runs, and 82 heard so in the other | [bidders.txt](bidders.txt), all seven runs with their load | `npm start -- --network local` once, then the command in the file | A quiet PC with an AMD Ryzen 7 9850X3D, Linux under WSL2, and a busy Apple M1 Max, 28 December 2026 |
| Placing an offer took 65 ms at the median on Exchange and 3.2 s in Stellar's own order book, cancelling it 68 ms and 3.2 s | [offers.txt](offers.txt), made by [offers.ts](offers.ts) | `node evidence/offers.ts 20` | Node on a busy Mac at a home, on Stellar testnet, 28 December 2026 |
| Tapline's Bitcoin odds kept 4.0% of blind taps, from 1.5% to 6.7% by quarter | [odds-bitcoin.txt](odds-bitcoin.txt) | `python3 apps/tapline/backtest/backtest.py FOLDER`. It needs numpy and fetches about 3 GB of prices from Binance | Apple M1 Max, 28 December 2026 |
| On Bitcoin's nearest squares, someone who saw Binance's price first got back 130 of every 100 | [odds-bitcoin-ahead.txt](odds-bitcoin-ahead.txt) | The command is in the file, but the recording isn't in the project | Prices recorded on 24 to 26 December 2026, played again on 28 December |
| On XLM's board players got back 87 of every 100 | [odds-xlm.txt](odds-xlm.txt), from the prices in [xlm-prices-47h.csv.gz](xlm-prices-47h.csv.gz) | The commands are in the file. Run them in `apps/tapline` | Prices recorded from 27 December 2026, 00:32 to 28 December, 23:44 UTC, played again on 28 December |
| The two squares beside XLM's price, tapped just before sales end, gave back 98.8 of every 100, give or take 1.8 | [odds-xlm-beside.txt](odds-xlm-beside.txt), made by [beside.ts](beside.ts) | The commands are in the file | The same 47 hours |
| XLM's average price on five exchanges changed 1.1 million times in 47 hours, 6.5 times a second | [xlm-prices-47h.csv.gz](xlm-prices-47h.csv.gz), about a line for each change | `gunzip -c evidence/xlm-prices-47h.csv.gz \| wc -l` | The same 47 hours |
| Of 100 bets of 10 seconds in Up or down 13 end at the price they started from, 10 on the median day and 42 on the quietest, and 6 if bets took 30 seconds | [rounds.txt](rounds.txt), made by [rounds.py](rounds.py) | `python3 evidence/rounds.py FOLDER`. It needs numpy and fetches 91 days of prices from Binance | Apple M1 Max, 28 December 2026, on prices from 25 September to 24 December |
| In Up or down, a program that sees Binance first is right in 56 to 67 of 100 bets that don't end level. Someone who holds off the end of a bet for a tenth of a second gains about 2% of a stake | [updown-edge.txt](updown-edge.txt), made by [updown-edge.mjs](updown-edge.mjs) | The command is in the file, but the recording isn't in the project | Prices recorded on 24 to 26 December 2026, played again on 28 December |
| Our public session runs a timer about 22 ms after it's due at the median, and 99 of 100 within 37 ms. We restarted it twice in those 105 minutes, and five timers ran 4 to 12 seconds late | [updown-late.txt](updown-late.txt), made by [updown-late.mjs](updown-late.mjs) | `node evidence/updown-late.mjs https://session.flyby.network 105` | Our public session, read from a Mac, 28 December 2026 |
| The public session's own contracts are the ones in `contracts/engine`, byte for byte, by its own answer | Made by [code.mjs](code.mjs) | `node evidence/code.mjs https://session.flyby.network`, and an app's address after it to compare that too | Our public session, 28 December 2026 |
| Tests hold the hub's rules | [break-rules-hub.txt](break-rules-hub.txt) | `python3 contracts/break-rules.py stellar/hub`, in a copy of the repository | Apple M1 Max, 27 December 2026 |
| Thruput's engine with our patches, built from an empty cache, gives the same three files again, in 50 minutes | [engine-build.txt](engine-build.txt), with the hashes | `docker build --platform linux/amd64 --build-arg JOBS=1 --output type=local,dest=.engine engine-patches`. The file has the folder's older name | 4 threads of an AMD Ryzen 7 9850X3D, Ubuntu under WSL2, 28 December 2026 |
| A build on a Mac gives the same bytes | [build.txt](build.txt) | `npm run contracts -- dice`, then `git status` | Apple M1 Max, 27 December 2026 |

To time a session of your own, stop `npm start`, which has installed the engine, and run these in two terminals. For the
engine with our patches, put `FLYBY_ENGINE=$PWD/.engine` before the first.

```sh
npm start --workspace gateway -- --network testnet --behind-proxy
node gateway/scripts/crowd.ts http://127.0.0.1:8787 200 60 6   # players, calls each, programs that make them
```

For the players behind one address, Holdfast's bots have to run too: `node host/main.ts --gateway http://127.0.0.1:8787` in
`apps/holdfast`.

## Transactions

These succeeded on Stellar testnet on 28 December 2026, on [our public session's hub in Europe](https://testnet.steexp.com/contract/CDMH7G2TVU3CT5EP3PHPKI2SADHLYGXZI5A3AC6NN4JODRYHSZI2HJ3X)
unless a row says otherwise. A new session can have a new hub, which the [explorer](https://flyby.network/explorer/) names. This one runs
`contracts/stellar/flyby_hub.wasm` byte for byte, so the last two lines print the same hash:

```sh
hub=$(curl -s https://session.flyby.network/status | grep -o '"hub":"[^"]*' | cut -d'"' -f4)
curl -s https://api.stellar.expert/explorer/testnet/contract/$hub | grep -o '"wasm":"[0-9a-f]*'
shasum -a 256 contracts/stellar/flyby_hub.wasm
```

`stellar contract info env-meta --wasm contracts/stellar/flyby_hub.wasm` prints the protocol it's built for.

| App | Transaction | What it shows |
|---|---|---|
| Counter | [08817ffa…](https://testnet.steexp.com/tx/08817ffa6808a344c6a478c0c5dd1f5d1342f42ac6be407020eb22ba7d7a85a4) | A record is locked for the session. This is the counter of [a project made outside the repository](own-project.txt) |
|  | [22e208d6…](https://testnet.steexp.com/tx/22e208d62ea3e1103cf56fb3e80ffbfdf244f9a045de29f78017c1c6d2935559) | The same record is committed, and a call of a Stellar contract runs in that transaction |
|  | [d9e6b982…](https://testnet.steexp.com/tx/d9e6b98225c2bbe26bbb9b2b9c8d171e30c4a543b10b9087ca0e3416327bf38d) | Its contract asks for its release |
|  | [8b53d411…](https://testnet.steexp.com/tx/8b53d4116b1514e88759643531909d66991b87514e565f532a17f533ef4f0ce1) | It's released, two ledgers later |
| Tokens, for any app | [a7de9832…](https://testnet.steexp.com/tx/a7de9832e3cb444121bcbd13ebfabddc8c61f5747cae9a8fc3b161bb6d3d1423) | 50 XLM is deposited: the hub holds it |
|  | [73944811…](https://testnet.steexp.com/tx/73944811601cbd9ddaf148d842cdca986f9cac3dd4c83178e012446e8187f8ea) | The same user cashes 20 of them out to another account, 5 seconds later |
| Exchange | [5e82bc02…](https://testnet.steexp.com/tx/5e82bc021db47f14727b5ed3acb4fe845b27b3f7ae58616b955f793f2752395f) | The last price, the best offers and the totals are committed |
| Tapline | [59411567…](https://testnet.steexp.com/tx/5941156782756bd97a7592ce750b17764ba19a5b8e0e18804bc737cf106b86c9) | The Bitcoin board's totals are committed, and its contract keeps a hash of two minutes of prices in that transaction |
| Stream | [c960b030…](https://testnet.steexp.com/tx/c960b0306c5fe07cda77d90690ac8a69b749268134d20cfb34a72c53773ca548) | A stream is released, one ledger after it was asked for |
| Budget | [bc82fc7d…](https://testnet.steexp.com/tx/bc82fc7daedaf9bff51762654312ec6b3d640eebdddaf33c91d6a167524e2704) | A budget is released, one ledger after it was asked for |
| Sealed bids | [07fa6336…](https://testnet.steexp.com/tx/07fa6336b148530e82c1bac18edcc19532f206ef42c5b3769751bfddc8ece754) | The lot is released with the result when the sale ends. Nobody asked for it on Stellar |
| Up or down | [46fd3f40…](https://testnet.steexp.com/tx/46fd3f40bf37adf72f5e8d1a9c959d90831c814951427e5fb845f14290c64033) | The last ten rounds are committed, and the record stays on the session. This is the earlier contract, which had rounds |
| Oracle | [dd63fd15…](https://testnet.steexp.com/tx/dd63fd15d2f662d7ae76714a9e7643e1510dfb7acbffebba1875264ad156cee3) | Both prices are committed, for any contract to read |
| Price check | [8cc30ff8…](https://testnet.steexp.com/tx/8cc30ff88e40beb58ca13e8bb4a9c89fd52e8ca8193f15c3d1690708ccac861e) | `stellar/worth` asks the price guard, and says what 1,000 XLM are worth: 110.22 dollars |
| Holdfast | [d67e8f3f…](https://testnet.steexp.com/tx/d67e8f3fda2f145e2ce708357c5ea506d79fe6efa4b6fe6d1ca645cb5e0ebbd8) | The table of winners is committed after a round, in Europe. It's on [an earlier session's hub](https://testnet.steexp.com/contract/CALE2O77VIVTGSJGPTQMF6DK4JNYRZY5A4OBRFRYSIAYCE2D5ZB24LDP), which ran the file of commit 4f2a6e8c |
| Outgrow | [e3efaeda…](https://testnet.steexp.com/tx/e3efaedae34f5c3f42e7117bb34011308a86aa6ecc957d90381aae6ffdb968eb) | The table of its best players is committed after a cash-out |
|  | [fa51164f…](https://testnet.steexp.com/tx/fa51164f223fc152cfdce69fef12be17cd3684658edc32779e500a4d002e3912) | A round's numbers are committed to [the arena's contract](https://testnet.steexp.com/contract/CDOCVUILFM7FHZG5AF6OWTKRA4PFQTNXLY2Y2K622KH46H7YYWTORK3K), which keeps the last ten and refuses one whose money doesn't add up |
| Roulette | [de6ebb0b…](https://testnet.steexp.com/tx/de6ebb0b160e1192075331a989d844b795d7b31178bc4edfe8b239f30919f0e2) | The latest numbers are committed after a ball |
| Coin flip | [55344032…](https://testnet.steexp.com/tx/55344032dab4b8c0dd598f56fe14feff6f44ba129de721ef3da495e70bfb8dd9) | The counts of landed coins and of heads are committed, with one hash of those flips |
| [Dice](https://dice.flyby.network), also [the example to copy](https://flyby.network/docs/templates/dice/) for random values | [709529c3…](https://testnet.steexp.com/tx/709529c338cc1fa812bfce58686c97bac76c363765f18c23f02a27c7454698a1) | A player's best round is committed, and offered to the table of best rounds in that transaction |

## The way out

On 28 December 2026 we killed an operator of our own for good, then used its keys to cheat. This was on
[a new hub](https://testnet.steexp.com/contract/CDCESBC7UME2UTXBTYXHTHQFETNZZZ7UM2VTBTEL2VHVTHD6VC2KSKAP). It ran
the hub's file of commit 4f2a6e8c, SHA-256 `c68a441865a1de0e140f4d6a28dd38005201ef1814fdedb786e9df4bd6ecd84d`.

| Transaction | What it shows |
|---|---|
| [9ba9ccf3…](https://testnet.steexp.com/tx/9ba9ccf39ca51cf7e3a02e4559f8c04829b45eca822704da5451b2bc8ad0160d) | A counter is locked for the session |
| [e7da08a1…](https://testnet.steexp.com/tx/e7da08a19da46a871b918eb2158c2db021bb304de2633d2fe4b0708e3320c052) | The operator commits 5. The session goes on to 8, and the operator is killed |
| [1f700de4…](https://testnet.steexp.com/tx/1f700de40885cf6c4ab45409033582ce2295d48f0b2c08a2b0df2409ea10a4d0) | The owner asks for its release |
| [8a1a9751…](https://testnet.steexp.com/tx/8a1a9751dfd3c37581cafa00edaeafcd1e5c0f58852fee935c7cc0bf1a0a131f) | An hour later the owner takes it back without the operator, at 5. What came after the last commit is lost |

Its owner also had 30 XLM on the session. They're still in the hub, as deposits have no way out without the operator. The hub can't tell a wrong
state from a right one if the operator signed it. Nor does it know who owns what on the session, so an operator could pay everyone's
deposits to one player.

For this recording and the council's, the hub was `contracts/stellar/flyby_hub.wasm` as of commit 4f2a6e8c, from before an operator
could replace its keys. Another try deploys the file as it is now.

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

## Speed

With a page open, our public session made 104 blocks a second over ten minutes on 28 December, one every 9.6 ms ([the count](pace.txt)). With seven players in a Holdfast match, all ours and four of them bots, it made 83, one every 12 ms ([the count](pace-match.txt)).
With nobody there a session makes one or two.

On the server that runs our apps, with our patches to the engine:

- A tap on Tapline from a home took 67 ms at the median and 124 ms at worst ([28 December](taps.txt)). Of 40 clicks 38 were
  confirmed, and the page said why of the other two. The page shows how long your own last tap took.
- An offer on Exchange took 65 ms to place and 68 ms to cancel. In Stellar's own order book both took 3.2 seconds, sent
  at random moments between two ledgers (medians of 20, [28 December](offers.txt)).
- A call from the server itself was signed, run and confirmed in 15 ms at the median, beside the nine apps we had then
  ([27 December](one-player.txt)).

The engine is the work of Thruput's developers, and we thank them for it. Our patches fit it to how a session uses it.

On a fresh session, for users on the same server (medians, with the 95th percentile in brackets). `npm start` runs Thruput's release. Both
ran as one node on our server, on a private Stellar network, so this is how a session uses the engine and says nothing about Thruput's own network:

| Users | Thruput's release | [With our patches](https://flyby.network/docs/operator/#our-engine) |
| --- | --- | --- |
| 1 | 20 ms (25), 97 to 99 blocks a second | 12 ms (16), 105 to 110 blocks a second |
| 50 | 62 ms (89), 750 calls and 57 to 66 blocks a second | 40 ms (67), 1,070 calls and 118 to 122 blocks a second |
| 200 | 157 ms (225), 930 calls and 52 to 56 blocks a second | 134 ms (185), 1,300 calls and 73 to 81 blocks a second |

The timings with the patches are from before patch 21 in `engine-patches/hogd`. [How the rows were picked](#what-to-know-when-you-read-them).

The blocks are the range over the rounds. To count your own session's, run `node evidence/pace.mjs http://127.0.0.1:8787 1`.

With `npm start`, more than three busy players of Holdfast behind one internet address are held back now and then, as our gateway counts a
call three times there. With the patches [eight aren't](one-address.txt), even if all of them fire without a pause.

## The council

`council.ts` runs a session and its four members on one machine, so it proves nothing about independence. It takes the operator's keys
from the session's folder to cheat with them, and needs about 7 GB of memory. We had 6, and 1 GB of it went to swap, so the engines
can use a little more than the file says.

- **Time.** A member's answer took 0.53 s at the median, as each has to run the commit's block first. A commit was on Stellar 5.2 s after the
  call, most of it Stellar's own ledger. That is once the members have caught up. If they start late, the first commit can take several
  minutes on one machine: here about three and a half passed between the time in the first line and 14:17:46, when Stellar saw the owner's account.
  The script prints it now.
- **Pace.** That was with a block every 100 ms. With one every 10 ms the members didn't keep up on this PC, even with
  [our patches](https://flyby.network/docs/operator/#our-engine), which the public session runs with: they made 21 blocks a second, the session slowed down for them, and an
  answer took 1.8 s. The command was `FLYBY_ENGINE=$PWD/.engine node evidence/council.ts 9881 10`. We ended that run by hand once it had these numbers,
  so [council-10ms.txt](council-10ms.txt) stops there, and we haven't seen the rest of the script finish at that speed.
- **Memory.** About 1.2 GB a member, 1 GB of it the engine, which takes that much before anything is stored in it.
- **The theft.** The members say "Not seen" of the cash-out, as no such thing ever happened on the session.
- **The changed block.** The file says that member 4 "stops for good". It stops signing and says why. Started again, it checks every
  block from the first. The script now says it that way, and the output is as it came.

## The witness

`witness.ts` runs a session without a council, and then the command that [anybody can run](https://flyby.network/docs/council/#witness), twice.
Between the two it takes the operator's keys from the session's folder and commits a count that nobody tapped. The hub takes it, as the
operator's signature is all it asks for there. The witness ends with 20 and names the transaction. We run both sides, so it shows that the
check works, and not that somebody independent did it. It uses ports 9861 to 9864, or the one you name and the next three.

- **Which version ran.** The first part of the file is from commit 61e19e56, the second from 28efcdf9 and the one before it, the third from fa54f19c. In the second, a cash-out matched if its
  total was at most what the engine had said, where it has to be exact now. That version didn't look yet at what landed before the first block, whether an action's commit
  was on Stellar before it, how long before its block something landed, or whether each event of the hub was in the call of its transaction. It
  reported up to a block somewhat after the one that was named.
- **What its answers prove.** 0, "all right": every commit, action and cash-out that the operator brought to Stellar up to that block follows from the
  blocks that the session gives. 20, "differs": a transaction or a block that it names does not, or a block takes in something
  that isn't what Stellar shows. 21, "couldn't check": nothing, for or against the operator.
- **What it can't tell.** [The page about it](https://flyby.network/docs/council/#witness) lists that: what the operator left out, wrong clocks,
  wrong prices and random values held back, for example.
- **Trouble of its own.** If its engine stops, a server doesn't answer or a transaction stays open, it says so and ends with 21.
  While it catches up with a running session, it can name a transaction as open whose block it hasn't run yet. A later line settles it.
- **The speed.** The blocks were fetched before, so the network doesn't count there. Over a home's line our public session's were checked at 270 to 390 a second, on two of the PC's threads. Started again at block 506,482, it first read its own blocks back, which took 25 s at most. Its folder had 4.7 GB then.

## What to know when you read them

- **The table.** `pub3` is the engine with our patches, before patch 21 in `engine-patches/hogd`, which came later that day. The two builds took turns, three rounds each, with 1,000, 5,000 and 12,000 calls:
  108,000 in all. The table above has the median of each column over the three rounds. With 200 users the release left six calls
  unanswered in one round, so its figures there are the mean of the other two. Our live session ran on the same server meanwhile. With 200 users the slowest
  call took up to 2.6 seconds with the patches and up to 5.1 with the release.
- **The offers.** Both times run from before the call is signed until its result is known, so on Stellar they hold the wait for the next
  ledger. Each transaction there was sent at random, 0 to 5 seconds after the step before it, so it took from 0.9 to 6.4 seconds. The file's links to the session show these calls only while that session runs.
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
  one second ahead. 47 hours gave back 87.0%, give or take 0.7. The two squares beside the price gave back 98.8%, give or take 1.8, to
  whoever tapped them just before sales end, and one day can go either way. What someone gets who sees Binance's price first is from
  ten of these hours, in [xlm-prices.csv.gz](xlm-prices.csv.gz). The file also has the runs with the smaller squares of before.
- **The hub**, before it had `change_signers` and `accept_signers`. Of 104 changes, tests caught 94, and 8 did not build. The two they missed are at the exact limit: a
  session address of 200 bytes and a committed state of 4,096. Each has had a test since 28 December, and both changes are caught now. The file's end has that.
- **The build.** Only Dice and Predict were built for this, not every contract. CI compares hashes of each contract's source and
  of the built files with `contracts/sources.txt`, which only a build writes. So it notices a source changed without a
  build, but doesn't prove that a built file came from its source. To check that, rebuild with `npm run contracts` on a Mac with Apple
  silicon, Rust 1.99.1 for the Stellar half and `stellar` 30.0.1. Another `stellar` version gives other bytes. On Linux (arm64)
  all contracts of a session and its apps came out the same but three: the port, the token and Dice. On Linux (x86-64, 28 December)
  all 19 did but Budget: the same size, with its functions in another order, as Cargo numbers the crates differently there.
