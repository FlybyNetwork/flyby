# Evidence

The raw output behind the numbers in the [README](../README.md), and how to get it again.

| Claim | File | Run it again | Machine and date |
|---|---|---|---|
| One call takes 15 ms at the median beside all our apps | [one-player.txt](one-player.txt) | `node gateway/scripts/crowd.ts http://127.0.0.1:8787 1 1000 1` beside a running session | Our server, 8 cores of an AMD EPYC (Genoa), 27 December 2026 |
| 12 ms in a fresh session, 20 with the release, and the table for 1, 50 and 200 players | [engines.txt](engines.txt), made by [engines.sh](engines.sh) | The two commands under the table in the README. `engines.sh` is what we ran, and it fits only our server | The same, 27 December 2026 |
| A tap from a home took 76 ms at the median, 158 at worst | [taps.txt](taps.txt) | `node evidence/taps.mjs <page> 40` | Chrome on a Mac, 26 December 2026 |
| Tapline's odds kept 4.3% of blind taps, from 2.1% to 6.6% by quarter | [odds-bitcoin.txt](odds-bitcoin.txt) | `python3 apps/tapline/backtest/backtest.py FOLDER`. It needs numpy and fetches about 3 GB of prices from Binance | Apple M1 Max, 26 December 2026 |
| On XLM's board players got back 88 of every 100 | [odds-xlm.txt](odds-xlm.txt), from the prices in [xlm-prices.csv.gz](xlm-prices.csv.gz) | The commands are in the file. Run them in `apps/tapline` | Prices recorded on 27 December 2026, 00:31 to 10:33 UTC |
| Tests hold the hub's rules | [break-rules-hub.txt](break-rules-hub.txt) | `python3 contracts/break-rules.py stellar/hub`, in a copy of the repository | Apple M1 Max, 27 December 2026 |
| A build on a Mac gives the same bytes | [build.txt](build.txt) | `npm run contracts -- dice`, then `git status` | Apple M1 Max, 27 December 2026 |

What to know when you read them:

- **The table.** `pub3` is our engine. The README has the middle one of three rounds, or the mean of two where the release left six calls
  unanswered. 1,000, 5,000 and 12,000 calls, three rounds, two engines: 108,000. Our live session ran on the same server
  meanwhile. With 200 players the slowest call took up to 2.6 seconds with our engine and up to 5.1 with the release.
- **The taps.** 40 squares were clicked, and the page showed a time for 33. Only the median and the worst were kept, not each time.
  The 47 ms of the way there and back were not kept either. `taps.mjs` is a tidied copy of the script of that day, and prints each time.
  It has not been run for a new result yet: the Mac was too busy for a fair one.
- **Tapline on XLM.** Those are the first eight hours of the recording: 87.9%. All ten hours give 88.6%. It is one night of prices.
- **The hub.** Of 104 changes, tests caught 94, and 8 did not build. Two were not caught. Both are at the exact limit:
  no test sets a session address of exactly 200 bytes, and none commits a state of exactly 4,096. Tests do refuse longer ones.
- **The build.** Only Dice and Predict were built for this, not every contract.
