# Evidence

The raw output behind the numbers in the [README](../README.md), and how to get it again.

| Claim | File | Run it again | Machine and date |
|---|---|---|---|
| Anyone can take a record and tokens through our public session in about two minutes | [example.txt](example.txt) | `npm install`, then `npm run example -- https://session.flyby.network` | A new clone on an Apple M1 Max, 28 December 2026: 22 s to install, 65 s to run. Two earlier runs took 92 and 100 s |
| One call takes 15 ms at the median beside all our apps | [one-player.txt](one-player.txt) | `node gateway/scripts/crowd.ts http://127.0.0.1:8787 1 1000 1` beside a running session | Our server, 8 cores of an AMD EPYC (Genoa), 27 December 2026 |
| 12 ms in a fresh session, 20 with the release, and the table for 1, 50 and 200 players | [engines.txt](engines.txt), made by [engines.sh](engines.sh) | The two commands below. `engines.sh` is what we ran, and it fits only our server | The same, 27 December 2026 |
| A tap from a home took 76 ms at the median, 158 at worst | [taps.txt](taps.txt) | `node evidence/taps.mjs <page> 40` | Chrome on a Mac, 26 December 2026 |
| Tapline's odds kept 4.3% of blind taps, from 2.1% to 6.6% by quarter | [odds-bitcoin.txt](odds-bitcoin.txt) | `python3 apps/tapline/backtest/backtest.py FOLDER`. It needs numpy and fetches about 3 GB of prices from Binance | Apple M1 Max, 26 December 2026 |
| On XLM's board players got back 88 of every 100 | [odds-xlm.txt](odds-xlm.txt), from the prices in [xlm-prices.csv.gz](xlm-prices.csv.gz) | The commands are in the file. Run them in `apps/tapline` | Prices recorded on 27 December 2026, 00:31 to 10:33 UTC |
| Tests hold the hub's rules | [break-rules-hub.txt](break-rules-hub.txt) | `python3 contracts/break-rules.py stellar/hub`, in a copy of the repository | Apple M1 Max, 27 December 2026 |
| A build on a Mac gives the same bytes | [build.txt](build.txt) | `npm run contracts -- dice`, then `git status` | Apple M1 Max, 27 December 2026 |

To time a session of your own, stop `npm start`, which has installed the engine, and run these in two terminals. For our
engine, put `FLYBY_ENGINE=$PWD/.engine` before the first.

```sh
npm start --workspace gateway -- --network testnet --behind-proxy
node gateway/scripts/crowd.ts http://127.0.0.1:8787 200 60 6   # players, calls each, programs that make them
```

## What to know when you read them

- **The table.** `pub3` is our engine before patch 21 in `fast-engine/hogd`, which came later that day. The two engines took turns, three rounds each, with 1,000, 5,000 and 12,000 calls:
  108,000 in all. The README has the middle round. With 200 players the release left six calls unanswered in one round, so
  that row is the mean of its other two. Our live session ran on the same server meanwhile. With 200 players the slowest
  call took up to 2.6 seconds with our engine and up to 5.1 with the release.
- **The taps.** We clicked 40 squares, and the page showed a time for 33. We kept only the median and the worst, not each
  time, and not the 47 ms there and back either. `taps.mjs` is a tidied copy of that day's script, and prints each time.
  It hasn't been run for a new result yet.
- **Tapline on XLM.** Those are the first eight hours of the recording: 87.9%. All ten hours give 88.6%. It's one night of prices.
- **The hub.** Of 104 changes, tests caught 94, and 8 did not build. The two they missed are at the exact limit: no test
  sets a session address of exactly 200 bytes, or commits a state of exactly 4,096. Tests do refuse longer ones.
- **The build.** Only Dice and Predict were built for this, not every contract. CI compares hashes of each contract's source and
  of the built files with `contracts/sources.txt`, which only a build writes. So it notices a source changed without a
  build, but doesn't prove that a built file came from its source. To check that, rebuild with `npm run contracts` on a Mac with Apple
  silicon, Rust 1.99.1 for the Stellar half and `stellar` 30.0.1. Another `stellar` version gives other bytes. On Linux (arm64)
  all contracts of a session and its apps came out the same but three: the port, the token and Dice.
