# Evidence

The raw output behind the numbers in the [README](../README.md), and how to get it again: [transactions](#transactions),
[the way out](#the-way-out), [the rules of an app](#the-rules-of-an-app), [speed](#speed), [the council](#the-council).

Our public session runs Thruput's engine [with our patches](https://flyby.network/docs/operator/#our-engine), so every time that was measured on it is with them.

The outputs were recorded in our working repository, where commits have other ids. In this copy each of our commits in them is named by its id here. Three aren't in it.
[bidders.txt](bidders.txt) and [engine-build.txt](engine-build.txt) name them, and for each a commit that is here and what is the same in it.

| Claim | File | Run it again | Machine and date |
|---|---|---|---|
| Anyone can take a record and tokens through our public session in about two minutes | [example.txt](example.txt) | `npm install`, then `npm run example -- https://session.flyby.network` | A new clone on an Apple M1 Max, 28 December 2026: 22 s to install, 65 s to run. Two earlier runs took 92 and 100 s |
| On a clean Ubuntu every page was up 2 minutes and 9 seconds after `git clone` began, with the engine downloaded. With Thruput's release built instead it took 3 minutes and 32 seconds, 78 of them for the build | [first-start.txt](first-start.txt), printed by [first-start.sh](first-start.sh), with each step | `evidence/first-start.sh downloaded` or `built`, with Docker on Linux with an x86-64 processor | A PC with 6 threads of an AMD Ryzen 7 9850X3D, Linux under WSL2, 30 December 2026 |
| With only the site, Tapline and Exchange, about 2.1 GB of memory were in use two minutes after every page was up. The most was 4.1 GB, with the disk's cache | [small-start.txt](small-start.txt), with each step, and the same without Exchange | `npm start -- --apps site,tapline,exchange` in a new clone, and the memory of all that it starts | The same PC, 31 December 2026 |
| With Docker on an ordinary laptop it took 10 minutes and 27 seconds | [first-start.txt](first-start.txt), at its end | `docker compose up` | A MacBook with 4 cores of an Intel i7-6920HQ from 2016, 29 December 2026 |
| A new project outside the repository has its own contracts on our public session after about four minutes, and its counter goes there and back | [own-project.txt](own-project.txt), with each step. The page's times are made by [own-project.mjs](own-project.mjs) | The [quickstart](https://flyby.network/docs/quickstart/#your-own-project)'s lines, then `node evidence/own-project.mjs` while `npm run dev` runs | A busy Apple M1 Max, 28 December 2026. The SDK and the crates came from the same Mac, as they weren't public yet |
| The same on a new computer that has only Node, with the tools installed, took 3 minutes and 51 seconds with 4 threads, and 5 minutes and 29 seconds with 2 threads and 2 GB of memory. `npm run setup` built the compiler then, in 105 seconds with 4 threads. Later that day it fetched ours instead, in 10 | [new-computer.txt](new-computer.txt), with each step, its memory and the disk used | The lines of [your first app](https://flyby.network/docs/first-app/#tools) and the [quickstart](https://flyby.network/docs/quickstart/#your-own-project) in a new Ubuntu 24.04 | A PC with an AMD Ryzen 7 9850X3D, Linux under WSL2, and a busy Apple M1 Max, 30 December 2026 |
| A record of one of Stellar's example contracts goes to a session and back, with 149 lines added to that contract and 1 taken out. A price under its lowest doesn't count: Stellar had none then, and our program sent no trade. The contract's tests show that it refuses one | [single-offer.txt](single-offer.txt), with each step and the hub's transactions, and [the diff](single-offer.diff) of the contract's folder, with those tests | `node evidence/single-offer.ts`, with `npm start` running | A Mac with an M1 Max and much else to do, on Stellar testnet, 29 and 30 December 2026 |
| An owner gets a record back from a dead operator, deposits stay, and the hub refuses eight wrong calls | [way-out.txt](way-out.txt), made by [way-out.ts](way-out.ts) | `node evidence/way-out.ts`, after `npm start` has installed the engine | A PC with Linux under WSL2, on Stellar testnet, 28 December 2026 |
| Two players get their deposits out of a hub whose operator never answered, through the page in Chrome, one with a wallet's account and one with a passkey's. What contracts kept for an address goes there without the passkey, even before its account is made | [leave.txt](leave.txt), with each transaction | [flyby.network/leave](https://flyby.network/leave/) with the file from an app, once its operator has gone silent | An Apple M1 Max, on Stellar testnet. After a full day's wait: 30 December 2026, commit 6afa8419, on a hub built from 2f35ee3e6. With days of 5 ledgers, on the hub that is in this repository: 30 December 2026, commit cbee336c9 |
| Three people bring XLM to a session and two of them play for it. Its operator is killed for good. A full day after one of them asked it for a sign of life, each gets out what they brought in with what the last results say they won or lost. Three flips after those results don't count | [silent-day.txt](silent-day.txt), made by [silent.ts](silent.ts), with each transaction. The same with a wait of half a minute is in [silent-short.txt](silent-short.txt). The players' files were called `ann.json` and so on in the short run and the first part of the long one, and `ann/key.json` since | `node evidence/silent.ts <new folder>`, and the same a day later. With `--short` in the first of the two, half a minute later | An Apple M1 Max, on Stellar testnet, 29 and 30 December 2026. The long run was on the hub that is in this repository. In the short one its days had 5 ledgers |
| Stellar refuses 20 commits that break the rules of seven contracts, and results in which players win more than others lost, though the operator's own key signed them all. It takes the honest ones | [rules.txt](rules.txt), made by [rules.ts](rules.ts) | `node evidence/rules.ts` | A Mac, on Stellar testnet, 30 December 2026 |
| A program pays a shop on the web by x402, three times, from a budget on Stellar that its owner signed. A payment whose answer was lost isn't paid twice, and nothing is paid that the owner didn't allow | [x402.txt](x402.txt), made by [demo.ts](../apps/budget/web/demo.ts) | `node apps/budget/web/demo.ts`, beside a session that `npm start --workspace gateway -- --network testnet` runs | An Apple M1 Max, on Stellar testnet, 30 December 2026. Shop and program were both ours |
| A council of four keeps up with a block every 10 ms, on our patched engine and if the engines don't wait for the disk. It signs what is right, refuses a wrong count and a theft, and does without one of its members | [council.txt](council.txt), made by [council.ts](council.ts) | `node evidence/council.ts`, after `npm start` has installed the engine. For 10 ms see [below](#the-council) | A PC with an AMD Ryzen 7 9850X3D, Linux under WSL2, on Stellar testnet, 30 December 2026 |
| A session goes on for ten minutes while none of its council of four is there. Its payouts wait, and are paid once three members have run every block. With one member off they go on, with two off they wait | [council-server.txt](council-server.txt), with the transactions | `node evidence/council.ts` stops one member and then two as well, on one machine and with a new hub | Our server, 8 cores of an AMD EPYC (Genoa), beside our public session, on Stellar testnet, 30 December 2026 |
| Members of a council of four are lost for good, one after the other. With one gone payouts go on, and the operator puts a new one in its place, with a second try as the first new one is lost too. With two gone nothing is paid, and to change the council one signature is missing. A player gets the rest of her deposit from the hub by herself | [lost-member.txt](lost-member.txt), made by [lost-member.ts](lost-member.ts). Since then the player's file is called `key.json` and no longer `ann.json` | `node evidence/lost-member.ts`, after `npm start` has installed the engine, with a [local Stellar network](https://flyby.network/docs/local/) | A Mac with an M1 Max and much else to do, one machine for all of them, with our engine `flyby.3`, on a local Stellar network with a hub whose day has 420 ledgers, 30 December 2026 |
| A witness finds a session right, and names a commit that its operator made up | [witness.txt](witness.txt), made by [witness.ts](witness.ts) | `node evidence/witness.ts`, after `npm start` has installed the engine | A PC with 4 of an AMD Ryzen 7 9850X3D's 16 threads, Linux under WSL2, on Stellar testnet, 28 December 2026 |
| The first 10,000 blocks of our public session came out the same on another machine, and the 22 commits, 2 actions and 3 cash-outs that reached Stellar by then match them | [witness.txt](witness.txt), second part | `npm run witness -- --session https://session.flyby.network --to 10000 --dir /dev/shm/witness`, in the first seven days after its start | The same PC, with Thruput's release |
| Its first 100,000 blocks came out the same from a fresh clone, in 30 minutes, with 124 commits, 5 actions and 21 cash-outs | [witness.txt](witness.txt), third part | The same command with `--to 100000`, in those seven days | The same PC, with Thruput's release |
| All of it up to 02:05 UTC on 29 December came out the same, 1,409,427 blocks, through two restarts of it. The 2,201 commits, 34 actions and 395 cash-outs by then match, in 3 hours and 16 minutes. The server let in only our own address, so we take all of that to be our own use and our tests | [witness.txt](witness.txt), fourth part | The same command without `--to`, in those seven days | The same PC, with our patches to the engine and `eatmydata` |
| All of our US session came out the same too, 854,421 blocks, and its 127 commits, 99 actions and 38 cash-outs match. All of that is our own play, with six accounts of ours for three hours: 28 rounds of Holdfast won, 35 deposits and 38 cash-outs. | [witness.txt](witness.txt), fifth part, and [every commit, deposit and cash-out](us-accounts.txt) | The same with `--session https://session-us.flyby.network` | The same PC, engine and `eatmydata` |
| A witness runs 57 blocks a second again if it waits for the PC's disk, and 429 if it doesn't, with our patches to the engine. While that PC was busy with other work, it was 15 to 17 with waiting, and a member that didn't wait ran 176 | [witness-speed.txt](witness-speed.txt) | The witness prints its speed each minute | The same PC with all 16 threads, and with 4 while it was busy |
| A session with a page open makes a block about every 10 ms on our server | [pace.txt](pace.txt), made by [pace.mjs](pace.mjs) | `node evidence/pace.mjs https://session.flyby.network 10` counts the session of now. The one of then is over | Our server, counted from a Mac, 28 December 2026: 104 blocks a second |
| On a PC of one's own, with the site, Tapline and Exchange and one page in use, it made one every 12 ms | [pace-own.txt](pace-own.txt), made by [pace.mjs](pace.mjs) | `npm start -- --apps site,tapline,exchange`, then `node evidence/pace.mjs http://127.0.0.1:8787 3` with a page open | A PC with an AMD Ryzen 7 9850X3D, Linux under WSL2, 31 December 2026: 86 blocks a second over three minutes |
| Eight bots play a whole match of Holdfast from a fresh clone: the contract checked 18,228 steps and 1,583 shots, refused 54 and 37 of them, and the winner, with 18 kills when the six minutes were up, [is on Stellar](https://testnet.steexp.com/tx/83c3f86d9821c6fdc5869171420a1185c9f259ecb43c7894879cebe0bb0c9097) | [match.txt](match.txt), with why each was refused | `npm ci`, `npm start -- --apps holdfast`, then `npm run match` in a second terminal | A PC with 6 threads of an AMD Ryzen 7 9850X3D, an Ubuntu container, on Stellar testnet, 30 December 2026 |
| In a Holdfast match with seven players it made one every 12 ms | [pace-match.txt](pace-match.txt), made by [pace-then.ts](pace-then.ts) | `node evidence/pace-then.ts https://session.flyby.network 2026-12-29T00:10:00Z 2026-12-29T01:40:00Z`, until that session is started anew | The same server, an hour and a half on 29 December 2026: 82.5 blocks a second. All seven were ours, four of them bots |
| One call takes 15 ms at the median beside the nine apps we had then | [one-player.txt](one-player.txt) | `node gateway/scripts/crowd.ts http://127.0.0.1:8787 1 1000 1` beside a running session | Our server, 8 cores of an AMD EPYC (Genoa), 27 December 2026 |
| The [table](#speed) for 1, 50 and 200 users in a fresh session on our server | [engines.txt](engines.txt), made by [engines.sh](engines.sh) | The two commands below. `engines.sh` is what we ran, and it fits only our server | The same, 27 December 2026 |
| Eight players of Holdfast behind one address, who all run and fire without a pause, have no call refused. An address that sends all it can adds 14 to 49 ms to the others' median | [one-address.txt](one-address.txt), made by [one-address.ts](one-address.ts) | The commands below, with `node evidence/one-address.ts http://127.0.0.1:8787` as the last | A PC with Linux under WSL2, on Stellar testnet, 28 December 2026 |
| Before the hub kept a note of each, a lock cost 0.018 to about 0.10 XLM on testnet, a commit 0.0006 to 0.042 and a release 0.0010 to 0.0035. One lock cost 2.75, as the first with new contract code | [fees.txt](fees.txt), partly made by [fees.mjs](fees.mjs) | `node evidence/fees.mjs` | All 3,829 transactions of the first seven hours on our public hubs, 28 and 29 December 2026, and 18 single ones from the days before |
| On the hub as it is now a deposit cost 0.033 XLM, a player's first 0.059, and locking our counter's record 0.079. The first deposit on the hub cost 0.091 and the first lock 0.115 | [fees.txt](fees.txt), last part, made by [fees.mjs](fees.mjs) | `node evidence/fees.mjs 15 <hub> --each`, within a week of the transactions | Eight transactions on Stellar testnet, 29 December 2026, 20:16 to 20:18 UTC |
| With eight busy apps, eight accounts got 8 transactions of commits into each ledger, and one account got 1. An app's next commit came after 5 seconds on average instead of 40 | [commits.txt](commits.txt), made by [commits.ts](../gateway/scripts/commits.ts) | `node gateway/scripts/commits.ts 8 8 100 testnet`, and with `0` for the first `8` | A Mac at a home, on Stellar testnet, with a pretend engine, 29 December 2026 |
| With nobody there a session keeps about 2 GB a day | [at-rest.txt](at-rest.txt), with the commands | They are in the file, for a session whose data has a disk of its own | Our US server, on Stellar testnet, 28 December 2026 |
| A tap from a home was in a block after 70 ms at the median, 86 at worst. Its odds were fixed after 483 ms at the median, 635 at worst. 39 of 40 clicks were confirmed | [taps.txt](taps.txt) | `node evidence/taps.mjs <page> 40` | Chrome on a Mac, 30 December 2026 |
| From a home a turn in Outgrow came back in a step of the contract after 97 ms at the median, 226 at worst. A step comes every 50 ms | [steer.txt](steer.txt), made by [steer.ts](steer.ts) | `node evidence/steer.ts https://outgrow.flyby.network https://session.flyby.network` | Node on a busy Mac, over a home's line to our public session, 28 December 2026. 300 turns, nine of ten within 119 ms |
| Locking a counter took 5.9 s at the median and 9.4 at worst, bringing it home 9.4 s and 17.2 | [trips.txt](trips.txt), made by [trips.ts](trips.ts) | `node evidence/trips.ts 30` | Node on a busy Mac, over a home's line to our public session, 28 December 2026 |
| When 150 people bid at once on a lot of Sealed bids all get in. The last answer came after 6.3 seconds on a quiet PC, 2.6 with our patches to the engine, up to 10 with them when that PC was busy, and 5.5 to 18 on a busy Mac, where 3 or 4 had none in the slowest run. With our program down, all 150 heard from their own page that their bid was open in 17 of 23 runs, 146 or 147 in five, and 82 in the other | [bidders.txt](bidders.txt), 23 runs | `npm start -- --network local` once, then the command in the file | A quiet PC with an AMD Ryzen 7 9850X3D, Linux under WSL2, and a busy Apple M1 Max, 28 and 29 December 2026 |
| Placing an offer took 65 and 69 ms on Exchange, the medians of two runs, and 3.2 s in Stellar's own order book in both. Cancelling it took 68 ms in both, and 3.2 and 4.2 s | [offers.txt](offers.txt), made by [offers.ts](offers.ts) | `node evidence/offers.ts 20` | Node on a busy Mac at a home, on Stellar testnet, 28 and 30 December 2026 |
| One trade on Exchange, step by step. Both accounts are ours, made by the script. An offer to sell 10 XLM was taken two blocks later. The seller got the buyer's 1.0819 TESTUSD and the buyer the 10 XLM, and the market's record on Stellar then showed the trade and its price | [trade.txt](trade.txt), made by [trade.ts](trade.ts) | `npm start`, and once Exchange is up `node evidence/trade.ts` | A PC with an AMD Ryzen 7 9850X3D, Linux under WSL2, on Stellar testnet, 31 December 2026 |
| An older set of Tapline's Bitcoin odds kept 4.0% of what blind taps staked, from 1.5% to 6.7% by quarter. It's a [simplified simulation](#what-to-know-when-you-read-them), whose stakes and timing aren't the contract's | [odds-bitcoin.txt](odds-bitcoin.txt) | `python3 apps/tapline/backtest/backtest.py FOLDER`. It needs numpy and fetches about 3 GB of prices from Binance | Apple M1 Max, 28 December 2026 |
| On testnet Tapline's Bitcoin odds are about even, on purpose. On 26 days of recorded prices blind taps on every square got back 102.3 of every 100 staked, give or take 0.8. Someone who saw the price first got back 101.7, and 122.3 on squares at 2x to 6x that the price had just jumped away from | [odds-bitcoin-testnet.txt](odds-bitcoin-testnet.txt), made by [replay.ts](../apps/tapline/backtest/replay.ts) | The command is in the file, but the recording isn't in the project | A busy Apple M1 Max, 30 December 2026 |
| On 369 days that it hadn't seen, blind taps at those odds got back 96.8 of every 100. A program trained on past prices got back 107.3, give or take 0.8, on the 36% of the squares that it picked, counted with squares above 100x, which the board doesn't sell. Playing for as much as the contract lets it, it would leave a tenth of the pool after about 17 days, and with twenty accounts after about 4 | [odds-bitcoin-program-testnet.txt](odds-bitcoin-program-testnet.txt) | Neither the program nor the recording is in the project | The same Mac, 30 December 2026 |
| On 12 hours of the board's own price, which the odds were also chosen on, Tapline's XLM odds on testnet gave blind taps back 103.5 of every 100, give or take 4. Someone who saw the exchanges first got back 108.9, give or take 7 | [odds-xlm-testnet.txt](odds-xlm-testnet.txt), made by [replay.ts](../apps/tapline/backtest/replay.ts) | The command is in the file, but the recording isn't in the project | The same Mac, 30 December 2026 |
| Tapline's tighter odds, which the public boards don't use: on 26 days of recorded prices Bitcoin's kept 19.6 of every 100 staked on every square. Someone who saw the price first got back 78, and 86 at the size of odds that paid them best. Squares at 2x to 6x that the price had just jumped away from gave them 98 | [odds-bitcoin-replay.txt](odds-bitcoin-replay.txt), made by [replay.ts](../apps/tapline/backtest/replay.ts) | The command is in the file, but the recording isn't in the project | A busy Apple M1 Max, 30 December 2026 |
| The same program beat Tapline's tighter Bitcoin odds too, on the same 369 days. On 5.1% of the squares it got back 107.3 of every 100 staked, give or take 2.4. Every square gave back 78.0 | [odds-bitcoin-program.txt](odds-bitcoin-program.txt) | Neither the program nor the recording is in the project | A busy Apple M1 Max, 30 December 2026 |
| On 12 hours of the board's own price Tapline's tighter XLM odds kept 20 of every 100 staked on every square, give or take 3. Someone who saw the exchanges first got back 82, give or take 6 | [odds-xlm-replay.txt](odds-xlm-replay.txt), made by [replay.ts](../apps/tapline/backtest/replay.ts) | The command is in the file, but the recording isn't in the project | The same Mac, 30 December 2026 |
| XLM's average price on five exchanges, as our price was made then, changed 1.1 million times in 47 hours, 6.5 times a second | [xlm-prices-47h.csv.gz](xlm-prices-47h.csv.gz), about a line for each change | `gunzip -c evidence/xlm-prices-47h.csv.gz \| wc -l` | From 27 December 2026, 00:32 to 28 December, 23:44 UTC |
| How often a maker moves its offers matters most a little way from the price. With $1,000 on each side at 0.05% from XLM's, takers on a newer price who have no costs take $11 to $17 a day from it if it moves every 250 ms, and $49 to $97 if it moves once a ledger. If they have costs of 0.1%, that's under $1, from a single trade, and $12 to $25. At 0.005% moving more often doesn't have to help: $849 to $1,242, and $601 to $1,203. At 0.2% it's $0, and $3 to $5, from 12 trades at most | [quote-case.txt](quote-case.txt), with what is assumed, made by [quote-case.ts](quote-case.ts) from the same prices | `node evidence/quote-case.ts` | The same 47 hours, played again on an Apple M1 Max, 29 December 2026 |
| Of 100 bets of 10 seconds in Up or down 13 end at the price they started from, 10 on the median day and 42 on the quietest, and 6 if bets took 30 seconds | [rounds.txt](rounds.txt), made by [rounds.py](rounds.py) | `python3 evidence/rounds.py FOLDER`. It needs numpy and fetches 91 days of prices from Binance | Apple M1 Max, 28 December 2026, on prices from 25 September to 24 December |
| A price guard's Bitcoin price would have been over 5% from the market's for 1 to 4 of the 1,051,200 minutes of two years, for bets up to 5 minutes old. XLM's would have been over 10% off for 5 to 10 | [guard-bound.txt](guard-bound.txt), made by [guard-bound.py](guard-bound.py) and [guard-bound.ts](guard-bound.ts) | `python3 evidence/guard-bound.py BTCUSDT 2024-12 2026-11 FOLDER`. It fetches 24 months of prices from Binance | Apple M1 Max, 29 December 2026. It's a model of how the oracles write, on real prices |
| Stellar doesn't take over a record of Up or down with a bet 6% off the price guard's price. The player is paid all the same, and the next good record is taken over. That commit cost 0.0028 XLM, with the guard's answer in it | [guarded.txt](guarded.txt), made by [guarded.ts](guarded.ts) | `node evidence/guarded.ts`, after `npm start` has installed the engine. It takes ten minutes | A busy Apple M1 Max with a session of its own, on Stellar testnet, 29 December 2026 |
| Moving XLM's price by $0.00003 (0.027%) for a moment usually costs about $14, and Bitcoin's by $15 (0.03%) about $8,100. Five minutes at two exchanges that trade Bitcoin in dollars cost about $5,300 and move every coin by 0.03% | [push.txt](push.txt), made by [push.ts](push.ts) | `node evidence/push.ts record FILE`, and after some hours `node evidence/push.ts FILE` | Order books read from a Mac, 29 December 2026 |
| Half of a move at the exchanges is in our prices 0 to 50 ms later at the median, and within 150 ms in 90 of 100, over 26 moves of Bitcoin and 27 of XLM. In the prices we had before it took 1.9 seconds for Bitcoin and 0.35 for XLM | [late.txt](late.txt), made by [late.ts](late.ts) | The command is in the file, but the recording isn't in the project | A Mac, 29 December 2026, for 15 minutes |
| In Up or down, a program that sees Binance first is right in up to 62 of 100 bets that don't end level, and in up to 76 if a bet started at the press and not 0.2 seconds later. Someone who holds off the end of a bet for a tenth of a second gains about 1.7% of a stake, and the bank keeps 2.5% | [updown-edge.txt](updown-edge.txt), made by [updown-edge.mjs](updown-edge.mjs) | The command is in the file, but the recording isn't in the project | Prices recorded on 24 to 26 December 2026, played again on 29 December |
| Our public session runs a timer about 22 ms after it's due at the median, and 99 of 100 within 37 ms, in a sample of 1,389 of 13,887. We restarted it twice in those 105 minutes, and five timers ran 4 to 12 seconds late | [updown-late.txt](updown-late.txt), made by [updown-late.mjs](updown-late.mjs) | `node evidence/updown-late.mjs https://session.flyby.network 105` | Our public session, read from a Mac, 28 December 2026 |
| The public session's own contracts are the ones in `contracts/engine`, byte for byte, by its own answer | Made by [code.mjs](code.mjs) | `node evidence/code.mjs https://session.flyby.network`, and an app's address after it to compare that too | Our public session, 30 December 2026 |
| We broke the hub's rules in 232 ways, one at a time, and its tests missed six. With the tests we wrote then, they catch those six too. Up to 20 of the 232 didn't build | [break-rules-hub.txt](break-rules-hub.txt) | `python3 contracts/break-rules.py stellar/hub`, in a copy of the repository | A PC with 8 of an AMD Ryzen 7 9850X3D's 16 threads, Linux under WSL2, 30 December 2026 |
| With our patches, 120,000 calls that wait at once each run once. When the disk takes no more, the engine stops, and after a restart every receipt and block that it told is there | [engine-limits.txt](engine-limits.txt) | `FLYBY_ENGINE=<folder of the engine> node --test gateway/test/limits.test.ts` | A PC with 4 of an AMD Ryzen 7 9850X3D's 16 threads, Linux under WSL2, 30 December 2026 |
| A market maker alone changes Exchange's book 66 times a second on a PC, replacing all 16 of its offers each time. Ten people who each move an offer get 72 calls a second through. With the maker beside them it is 72 in all, and 1 to 3 of them are the maker's. That was while the disk was quick. With the engine's folder in memory, which loses everything when the computer stops, it is 115 for the maker, 372 for the ten, and 374 to 377 with 12 to 14 of the maker's. The runs of the maker and the ten in the next two outputs are counted too. 50 people get 60 to 67, and 340 to 342 in memory. There the script that sends the calls was busy nearly all the time, so it may be what sets the limit. Each looks for its answer every 5 ms, as the SDK does. Every call got one | [book-rate.txt](book-rate.txt), made by [book-rate.ts](book-rate.ts) | `FLYBY_ENGINE=<folder of the engine> node evidence/book-rate.ts`, with `TMPDIR` for the engine's folder | A PC with 4 of an AMD Ryzen 7 9850X3D's 16 threads, Linux under WSL2, 30 December 2026 |
| Over six minutes the maker and the ten get 72 calls a second in all while that PC's disk takes 1.9 ms for a flush, and 44 while it takes 3.3. 1 to 2 of them are the maker's. The engine asks for 6 flushes a block at both speeds, and the disk goes from one to the other by itself, also with no engine running. We don't know why | [book-long.txt](book-long.txt), made by the same script | The same with `360 9940 long`, with `trimmed`, and with `disk` for the disk without an engine | The same |
| Beside those ten people, 23 to 31 of 100 calls are a maker's if it places the same 16 offers again, which moves no tokens. With changed offers it's 4 to 7 if they move one, and 1 to 4 if they move both, with the same case in the two outputs above counted. An equal share is 9. With 2 offers in a call instead of 16 it gets 3 to 4 | [book-share.txt](book-share.txt), made by the same script | The same with `20 9940 share` | The same |
| Our market maker now chooses the amounts of its new offers so that they hold just what the last ones did, and a call that doesn't trade then usually moves no tokens. With a new price in each call it gets 16 to 18 calls a second beside those ten people, and 2 to 3 without that rule. In memory it's 87 to 88, and 13 to 14 without. That is 23 to 35 of 100 calls, and 4 without. In memory all calls together stay as many. The disk got slower during its run | [book-rule.txt](book-rule.txt), made by the same script | The same with `75 9940 rule` | The same PC, 31 December 2026 |
| Ten market makers who each move all their offers four times a second in one book: 99.8 to 100% of the moves took effect, and none was refused. The answer came 12 ms after a move was due at the median, and within 14 to 15 ms for 95 of 100. Each had 2 or 6 offers, and their moves were spread evenly, 25 ms apart. All ten at the same moment wasn't measured. A block may wait less for the disk on a Mac than on Linux, as the file says | [book-makers.txt](book-makers.txt), made by the same script | The same with `60 9940 makers` | An Apple M1 Max, 31 December 2026. Another machine than in the rows above |
| Thruput's engine with the 28 patches of that day, built from an empty cache, gives the same three files again, in 50 minutes | [engine-build.txt](engine-build.txt), with the hashes | `docker build --platform linux/amd64 --build-arg JOBS=1 --output type=local,dest=.engine engine-patches`. The file has the folder's older name | 4 threads of an AMD Ryzen 7 9850X3D, Ubuntu under WSL2, 28 December 2026 |
| A session that lets old blocks go was updated in place, killed three times and had none of its players' money missing in the end. A cash-out from a block that was gone was paid once. In 8 hours with an hour of blocks kept, 427,661 of 514,119 blocks went, and the players' total was right at all 13 counts. In another run all money was right after each of 20 trims with a kill | [old-blocks.txt](old-blocks.txt), made by [old-blocks.ts](old-blocks.ts) | `FLYBY_ENGINE=$PWD/.engine node evidence/old-blocks.ts`, with a local Stellar network | 6 threads of an AMD Ryzen 7 9850X3D, Ubuntu under WSL2, 29 and 30 December 2026 |
| Of the 1,967 tests of Thruput's engine that we ran on our build, all but one pass, and that one is about something our patches change on purpose | [engine-tests.txt](engine-tests.txt), with the reason | The programs are named in the file | The same PC, 29 December 2026 |
| Every built contract file came out with the same bytes in a fresh clone on a Mac. The session contracts did so on Linux too, with Thruput's own compiler and with ours | [build.txt](build.txt) | `npm run contracts`, then `git status`. For the two compilers, `cmp` on each file | Apple M1 Max, and Ubuntu 24.04 under WSL2, 30 December 2026 |

To time a session of your own, stop `npm start` and run these in two terminals. They use the build with our patches, if
it's there. For Thruput's release, start `npm start -- --release` once: it says the release's folder. Then put `FLYBY_ENGINE=<that folder>` before both.
The three numbers at the end are the players, the calls of each, and the programs that make them.

```sh
npm start --workspace gateway -- --network testnet --behind-proxy
node gateway/scripts/crowd.ts http://127.0.0.1:8787 200 60 6
```

For the players behind one address, Holdfast's bots have to run too: `node host/main.ts --gateway http://127.0.0.1:8787` in
`apps/holdfast`.

## Transactions

These succeeded on Stellar testnet on 30 December 2026, on [our public session's hub in Europe](https://testnet.steexp.com/contract/CAMH6WV4EAWIS3O3Y2EBAE6TQQX2VIJYSIU6L54PXSZ4TF5AXZZMELBM)
unless a row says otherwise. A new session can have a new hub, which the [explorer](https://flyby.network/explorer/) names. This one runs
`contracts/stellar/flyby_hub.wasm` byte for byte, SHA-256 starting with e21fb33f, so the last two lines print the same hash:

```sh
hub=$(curl -s https://session.flyby.network/status | grep -o '"hub":"[^"]*' | cut -d'"' -f4)
curl -s https://api.stellar.expert/explorer/testnet/contract/$hub | grep -o '"wasm":"[0-9a-f]*'
shasum -a 256 contracts/stellar/flyby_hub.wasm
```

`stellar contract info env-meta --wasm contracts/stellar/flyby_hub.wasm` prints the protocol it's built for.

| App | Transaction | What it shows |
|---|---|---|
| Counter | [129ec7b7…](https://testnet.steexp.com/tx/129ec7b717804498b18a4312a935441a16563f6d30be7322b85616c296a001fc) | A record is locked for the session. This is the counter of `npm run example` |
|  | [d60a498f…](https://testnet.steexp.com/tx/d60a498f061f738e61b26e66216a9ab5074f46f291a4fd6c52bc5c9bab24e735) | The same record is committed, and a call of a Stellar contract runs in that transaction |
|  | [d7ca08f6…](https://testnet.steexp.com/tx/d7ca08f658c4a7a5067a229e7fd9b8ec1481aa4760b8d25ca346cb312afb7085) | Its contract asks for its release |
|  | [d348dc2e…](https://testnet.steexp.com/tx/d348dc2ee7b2daab2cbe5d8066754be7d460fb65037c464e3b5f94f69504c6e2) | It's released, one ledger later |
| Tokens, for any app | [62604986…](https://testnet.steexp.com/tx/62604986e8719586c5537b04e9559d572240302282a9f0b31b02d47207b1a579) | 50 XLM is deposited: the hub holds it |
|  | [ec8201be…](https://testnet.steexp.com/tx/ec8201be5a2823fe0b85b60e1c89b7ab21bd976a20dc6a4efb6376c167d29839) | The same user cashes 20 of them out to another account, 5 seconds later |
| Tapline | [ef19b3ed…](https://testnet.steexp.com/tx/ef19b3ed0f1fbd4f1dc6daf337e775786aa2a451b7252dfbf0878ff9af7d9f21) | The Bitcoin board's totals are committed, and its contract keeps a hash of two minutes of prices in that transaction |
| Holdfast | [d67e8f3f…](https://testnet.steexp.com/tx/d67e8f3fda2f145e2ce708357c5ea506d79fe6efa4b6fe6d1ca645cb5e0ebbd8) | The table of winners is committed after a round, in Europe. It's on [an earlier session's hub](https://testnet.steexp.com/contract/CALE2O77VIVTGSJGPTQMF6DK4JNYRZY5A4OBRFRYSIAYCE2D5ZB24LDP), which ran an earlier version of the file |
| Exchange | [cf0ae45a…](https://testnet.steexp.com/tx/cf0ae45a448168b93f56ab20f79c879455af8b67eadc53c15d755ab99b039f83) | The last price, the best offers and the totals are committed |
| Budget | [da6198a6…](https://testnet.steexp.com/tx/da6198a6dced2f6debb58fc395a5879c5d5453a55f8feb1ae5899ad88b8f5d63) | A budget is released, one ledger after it was asked for |
| Stream | [04161d5c…](https://testnet.steexp.com/tx/04161d5cc46d578f57c4947f55bdd89b3c75d6c7f37d5fb4204ad608f61b452c) | A stream is released, one ledger after it was asked for |
| Sealed bids | [06ba1b17…](https://testnet.steexp.com/tx/06ba1b176f5dc9615566e3417c3a9f0d79bd58cf0bf41130f8b5f5149f345c6e) | The lot is released with the result when the sale ends. Nobody asked for it on Stellar |
| Up or down | [c6490299…](https://testnet.steexp.com/tx/c649029902ec9520dc1eebae76547d17b9f0b2e90c8602750ef48c0a2272dcee) | The last ten bets are committed with the counts of all, and the record stays on the session |
| Outgrow | [b8494afa…](https://testnet.steexp.com/tx/b8494afa46453f5ff719b9a27158e5291b6097dd03a2658a2e21a238e55b9444) | The table of its best players is committed after a cash-out |
|  | [71763551…](https://testnet.steexp.com/tx/71763551ce50de262741cf5da436ac06b40516454fa13efcaa819d3a52837f05) | A round's numbers are committed to [the arena's contract](https://testnet.steexp.com/contract/CCSNFXVQCNOMAMLDMXMC6RKS53ZPWIZ4JEQWANRMFSMVOETEVBFLT27S), which keeps the last ten and refuses one whose money doesn't add up |
| Oracle | [bf3eaac0…](https://testnet.steexp.com/tx/bf3eaac0512508a19eccebee72a6c5f711cb3ca06e420391854ac8e0aa85244b) | Both prices are committed, for any contract to read |
| Price check | [57bfb2aa…](https://testnet.steexp.com/tx/57bfb2aa44549ec280e38d2b0f8152c03a8121f86c8cd063facbefa748339567) | `stellar/worth` asks the price guard, and says what 1,000 XLM are worth: 110.03 dollars |
| Roulette | [873dcfeb…](https://testnet.steexp.com/tx/873dcfeb570bcb8fbc33ae17d673bf1dcaf7af6fbda3c62009118e217cb8d216) | The latest numbers are committed after a ball |
| Coin flip | [270692d9…](https://testnet.steexp.com/tx/270692d95ecb37d69f2eb8414ecc366f92d33af1240a6c978ea922c3904b0599) | The counts of landed coins and of heads are committed, with one hash of those flips |
| [Dice](https://dice.flyby.network), also [the example to copy](https://flyby.network/docs/templates/dice/) for random values | [e407a0da…](https://testnet.steexp.com/tx/e407a0dac123dc6f4ac2e3c467fe3bfdb2725d78d8a498c004676b05ba516364) | A player's best round is committed. A program sees that and offers it to the table of best rounds, in a transaction of its own |

## The way out

On 28 December 2026 we killed an operator of our own for good, then used its keys to cheat. This was on
[a new hub](https://testnet.steexp.com/contract/CCKKE6RGMIE7KNSKZ2JF7GPE5L6ALM3WAGETQRAFQQFR2W7Q4FMJTEMJ). It runs
the file that our public session's hub had then, SHA-256 `93782749f9a783c5e18f640939566c23b546b0ab325fd3b5204e79ea5743da31`.

| Transaction | What it shows |
|---|---|
| [bcb611b5…](https://testnet.steexp.com/tx/bcb611b595a2e5dc94c027646ddf7124b09d139f20f0cca2549172fb1f909042) | A counter is locked for the session |
| [8afaeed1…](https://testnet.steexp.com/tx/8afaeed14fd5a7ecfb90bff1da0ef4be79e0620ae29419ff6399b81427aeb563) | The operator commits 5. The session goes on to 8, and the operator is killed |
| [e7cdc5b8…](https://testnet.steexp.com/tx/e7cdc5b8ae3b0e418f8edb92b4a9c6b1421f9e25c7daf9c48babd55f2e286f8c) | The owner asks for its release |
| [409a3615…](https://testnet.steexp.com/tx/409a361510ab2a438ae41888503812e403f78e719a3c30a687eb3c00d1d869b0) | An hour later the owner takes it back without the operator, at 5. What came after the last commit is lost |

Its owner also had 30 XLM on the session. They're still in that hub, which is from before players could leave without the operator. The hub can't tell a wrong
state from a right one if the operator signed it. Nor does it know who owns what on the session, so an operator could pay everyone's
deposits to one player.

`way-out.ts` starts an operator of its own on testnet, with new keys and a new hub, and kills it. It takes about 65 minutes, as the hub
gives an operator 720 ledgers to answer. It uses ports 9871 and 9872, or the one you name and the next.

Wrong calls are sent without a dry run, so they stand on Stellar as failed transactions. The hub's reason is in each one's
diagnostic events:

| Call | The hub says |
|---|---|
| [3188666e…](https://testnet.steexp.com/tx/3188666eb9edc3c8904454e134fe4c9270a6a5ab9abf4d05232eac39ea05d15d), a commit with a forged signature | The signature check fails |
| [f4ad0ba7…](https://testnet.steexp.com/tx/f4ad0ba7f25418621ad1f5d0a8e535ea4875125fc5ce75c97a25da2104f54642), the operator's commit a second time, unchanged | `WrongCommit` |
| [cd09e1e5…](https://testnet.steexp.com/tx/cd09e1e5b96b5dba531a686121731ff40276832624269925b1682af330dcfe21), a commit by operator 2 for a record lent to operator 1 | `WrongOperator` |
| [8a93fdf4…](https://testnet.steexp.com/tx/8a93fdf498f664f92a7ead32244db7e794fd9b8f32de1319fdedef95a2c665a5), a commit after the owner took the record back | `NotDelegated` |
| [befd569d…](https://testnet.steexp.com/tx/befd569d7d7c0652717756f4acc07c1b550fab7516a4d360f961ddd05decf441), a cash-out signed by the owner instead of the operator | The signature check fails |
| [4acdcd94…](https://testnet.steexp.com/tx/4acdcd94ccb97e9feabb3f1596cd699d43858a064d6093a0e7094f1b1b9006ca), a cash-out a second time, unchanged | `NothingDue` |
| [f701fe72…](https://testnet.steexp.com/tx/f701fe72d8ceb896a2a34b7dd9438a7dd574f2dc25b39e0dc3c1fbb7bc1182d5), a cash-out of more than was deposited | `Underfunded` |
| [814eca91…](https://testnet.steexp.com/tx/814eca91c20074309c2c61c827871e179af82a9a681ebe7759a5b934a9235951), the owner takes the record before the hour is up | `TooEarly` |

A player who asks for 31 XLM with 30 left is refused on the session, by its token contract. The hub only knows
the total of an operator's deposits. In a dry run it accepted a wrong count and a cash-out of everybody's deposits, both signed by the operator.

## The rules of an app

`rules.ts` makes a hub, an operator and seven contracts of our apps on testnet, all new, and signs right and wrong commits with the operator's
key. No session runs, as only the signature reaches Stellar. The false ones are sent without a dry run, so they stand there as failed
transactions: a count that goes down, alone, with an action and as the last state, a score, a count of coins, a roulette table and
standings that go back, a budget of two programs that spent too
much, alone or together, too fast or on somebody else, and an Exchange market that lost a trade, or owes its open offers more than it holds.
For Exchange that was tried with XLM, not with dollars, and its rules about time weren't tried. The hub also refused results in which one
player won 6 XLM and the other lost 5. The contracts are the built files in `contracts/stellar`, as of 30 December.
[rules.txt](rules.txt) has the links.

Stellar checks only the rules that the app and the hub wrote down, and the amounts are the operator's word. In dry runs it took a count of
1,000,000 that nobody tapped, a market with 1,000,000 XLM that nobody brought, and results that give the win to the one who lost, as those
break none.

## What it uses of Stellar

- **Protocol 30:** every contract in `contracts/stellar`, with [`soroban-sdk` 30.0.0](../stellar/Cargo.toml#L15) and
  [`@stellar/stellar-sdk` 17.4.0](../sdk/package.json#L13).
- **Passkey accounts** without a seed phrase: Smart Account Kit with [OpenZeppelin's account code, 0.8](../sdk/src/passkey.ts#L8).
  [The page pays the fees](../apps/passkey.ts#L366). [Stellar Wallets Kit](../apps/wallet.ts#L9) connects the other wallets.
- **Calls across contracts:** a commit [calls another contract](../stellar/hub/src/lib.rs#L959) in the same transaction. If that
  fails, the commit [stands](../stellar/hub/src/test.rs#L319).
- **Oracles:** [ours](../apps/oracle/stellar/src/lib.rs#L152) answers through SEP-40. [A price guard](../stellar/guard/src/lib.rs#L189) gives the
  median of those of Reflector, RedStone and Chainlink that [agree](https://flyby.network/docs/prices/#guard).
  The contracts of [Up or down](../apps/predict/stellar/src/lib.rs) and [Tapline](../apps/tapline/stellar/src/lib.rs) refuse a record whose
  prices are far from it.
- **Storage rent:** the hub [extends a record's life](../stellar/hub/src/lib.rs#L1576) at every save.

## Speed

With a page open, our public session made 104 blocks a second over ten minutes on 28 December, one every 9.6 ms ([the count](pace.txt)). With seven players in a Holdfast match, all ours and four of them bots, it made 83, one every 12 ms ([the count](pace-match.txt)).
With nobody there a session makes one or two.

On the server that runs our apps, with our patches to the engine:

- A tap on Tapline from a home was in a block after 70 ms at the median and 86 ms at worst. Its odds were fixed after 483 ms at
  the median and 635 ms at worst, by the first price seen after it ([30 December](taps.txt)). 39 of 40 clicks were confirmed.
  The page shows both times of your own last tap.
- An offer on Exchange took 65 and 69 ms to place, and 68 ms to cancel. In Stellar's own order book it took 3.2 seconds to place, and 3.2
  and 4.2 to cancel, sent at random moments between two ledgers (medians of 20, [28 and 30 December](offers.txt)).
- A call from the server itself was signed, run and confirmed in 15 ms at the median, beside the nine apps we had then
  ([27 December](one-player.txt)).

The engine is the work of Thruput's developers, and we thank them for it. Our patches fit it to how a session uses it.

On a fresh session on 27 December 2026, for users on the same server (medians, with the 95th percentile in brackets). `npm start` fetches a build with our patches, if there is one
for the system. Both engines ran as one node on our server, on a private Stellar network, so this is how a session uses the engine and says nothing about Thruput's own network:

| Users | Thruput's release | [With our patches](https://flyby.network/docs/operator/#our-engine) |
| --- | --- | --- |
| 1 | 20 ms (25), 97 to 99 blocks a second | 12 ms (16), 105 to 110 blocks a second |
| 50 | 62 ms (89), 750 calls and 57 to 66 blocks a second | 40 ms (67), 1,070 calls and 118 to 122 blocks a second |
| 200 | 157 ms (225), 930 calls and 52 to 56 blocks a second | 134 ms (185), 1,300 calls and 73 to 81 blocks a second |

The timings with the patches are from before patch 21 in `engine-patches/hogd`. [How the rows were picked](#what-to-know-when-you-read-them).

The blocks are the range over the rounds. To count your own session's, run `node evidence/pace.mjs http://127.0.0.1:8787 1`.

With Thruput's release, more than three busy players of Holdfast behind one internet address are held back now and then, as our gateway counts a
call three times there. With the patches [eight aren't](one-address.txt), even if all of them fire without a pause.

## The council

`council.ts` runs a session and its four members on one machine, so it proves nothing about independence. It takes the operator's keys
from the session's folder to cheat with them, and needs about 7 GB of memory.

- **Pace.** With a block every 10 ms the members ran 108 blocks a second, about as many as the session made. They were 16 blocks behind at the end of ten
  commits, and an answer took 78 ms at the median and 864 at most. The PC had other work, and the session and its members had six threads. Most of an answer's
  time is the wait for that PC's busy disk: with 16 threads it was 79 ms, and 5 when nothing waited for the disk. A commit was on Stellar 5.1 s after the call, most of it Stellar's own ledger.
- **The disk.** An engine waits after each block until the disk has it. In that run none did. When all five waited for this PC's one disk, on
  29 December, the members ran 21 blocks a second, an answer took 1.9 s, and the session slowed down for them. A member's engine can make its blocks again, and
  begins from the first one if its data is damaged. What a member has signed was written to the disk in every run but
  the one with the 5 ms, which was only to measure that. For a real member it [has to be](https://flyby.network/docs/council/#disk).
- **Another run.** `node evidence/council.ts` makes a block every 100 ms, with
  [our engine](https://flyby.network/docs/operator/#our-engine), `flyby.2` or newer, which `npm start` fetches. The run in the file has `9881 10` at its end, and the file says how to keep the engines from waiting.
- **Memory.** About 1.4 GB a member, 1 GB of it the engine, which takes that much before anything is stored in it.
- **The theft.** The members say "Not seen" of the cash-out, as no such thing ever happened on the session.
- **The changed block.** Member 4 stops signing and says why. Started again, it checks every block from the first.
- **On a server.** [council-server.txt](council-server.txt) is another session, with the programs of all our apps. Its members came ten minutes late, and three
  of them had caught up with 14,854 blocks 94 s after the third had started. All four were ours, and on the session's own server. So it doesn't show that anybody independent
  checks, how a member far away does, or the day until a new member's key counts.

## The witness

`witness.ts` runs a session without a council, and then the command that [anybody can run](https://flyby.network/docs/council/#witness), twice.
Between the two it takes the operator's keys from the session's folder and commits a count that nobody tapped. The hub takes it, as the
operator's signature is all it asks for there. The witness ends with 20 and names the transaction. We ran both sides there, and every check of our
public sessions in the table above, so it shows that the check works, and not that somebody independent did it. It uses ports 9861 to 9864, or the one you name and the next three.

- **What its answers prove.** 0, "all right": every commit, action and cash-out that the operator brought to Stellar up to that block follows from the
  blocks that the session gives. 20, "differs": a transaction or a block that it names does not, or a block takes in something
  that isn't what Stellar shows. 21, "couldn't check": nothing, for or against the operator.
- **What it can't tell.** [The page about it](https://flyby.network/docs/council/#witness) lists that: what the operator left out, wrong clocks,
  wrong prices and quick random values held back, for example.
- **Trouble of its own.** If its engine stops, a server doesn't answer or a transaction stays open, it says so and ends with 21.
  While it catches up with a running session, it can name a transaction as open whose block it hasn't run yet. A later line settles it.
- **The speed.** In witness-speed.txt the blocks were fetched before, so the network doesn't count. Over a home's line the witness checked 250 to 500 blocks
  a second of our public sessions while it caught up, with our engine, `eatmydata` and two of the PC's threads. With Thruput's release and
  its folder in memory it was 57 to 68 (the second and third part). Its folders took 10 and 13 GB of disk for a million
  blocks (the file's fourth and fifth part).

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
  Both times start as the page signs the tap. 39 of 40 taps counted, and only those have a time. The odds of the other one fell
  further than its limit while it was on its way, so it wasn't taken and nothing was staked. The page
  says the stake is back, but it had never left the player. The Mac was busy with other work.
- **Tapline on Bitcoin.** The board's price was made from the trades of one exchange's spot market and its futures, as we have no recording of
  all 16 markets that long. So it can't show what happens when they are far apart. A plus or minus in the file is one standard error, counted by
  minutes. The runs of the odds before are below in `odds-bitcoin-replay.txt`. The last of them took the prices to be newer than they are.
- **Tapline on XLM.** Its 12 hours are the board's own price. They're few, and testnet's odds were chosen on all of them. What the
  pool takes at the tighter odds was chosen on the first 7. In the 5 after that every square gave back 78.3, give or take 5, and 81.1 before. Bitcoin's odds gave back 78.2 and 84.0 in the same hours.
- **The trained program.** It learnt on one exchange's prices, not on the board's average. What it got back is of 369 days, and
  the dollars are of 13 of them. No odds that we tried ended its gain.
- **What a push can win.** The contract sets aside so much for each side of the price, by where it stood at each tap. If the price also goes
  there and back, someone can win both sides of a column: at most $5,000 on Bitcoin and $4,000 on XLM.
- **The older test on Bitcoin.** Those odds, older than both sets of now, kept 4.0%, and the pool could run nearly dry. With 24 taps each half minute, a pool of
  40,000 was down to 1% in the worst spell of 13 weeks, and had lost a fifth at some point in 9% of them. A program that had learnt
  from months of prices gained 4.7%, give or take 0.5, on 13.8% of the squares, and 9.7% on 2.9%. The worst week cost the pool 7.1%
  of the stakes. All of this is from a simplified simulation. It has one price a second, and a tap counts at once at the odds it was
  made at. It taps every 31 seconds, with one unit on each square, or for the pool with stakes of 1, 2 or 5. A column there has one
  limit, where the contract has one for each side of the price and another in dollars.
  `backtest.py` ends with an error, "Slices that paid go on paying". It fails on the odds fitted on the later days and judged on
  the year and a half before: a player who kept to the kinds of square that had paid gained 0.9%, give or take 0.3. On the six
  quarters themselves that player lost 1.5%, give or take 0.4.
- **The build.** CI builds every contract and its bindings again and compares each byte (`.github/workflows/contracts.yml`). To do the same, run
  `npm run contracts` on a Mac with Apple silicon, Rust 1.99.1 for the Stellar half and `stellar` 30.0.1. Another `stellar` version
  gives other bytes. On Linux (x86-64, 29 December) all contracts but three came out the same. Budget, `flyby_counter` and
  `flyby_oracle` had the same functions in another order, as Cargo numbers the crates differently there. On Linux (arm64), earlier,
  it was the port, the token and Dice that differed.
