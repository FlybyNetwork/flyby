"""How many bets in Up or down end at the price they started from, on Binance's Bitcoin prices of 91 days.

python3 evidence/rounds.py FOLDER    needs numpy, and fetches the days that FOLDER doesn't have yet

A bet starts and ends at the price of a moment, here the last one of a second. The session's feed takes the middle of the best bid and
ask instead of trades, so its bets can differ a little.
"""

import datetime
import pathlib
import sys

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).parents[1] / "apps/tapline/backtest"))
import prices

LAST, DAYS, LENGTHS = datetime.date(2026, 12, 24), 91, (10, 30)


def main(folder):
    dates = [LAST - datetime.timedelta(i) for i in reversed(range(DAYS))]
    same = np.zeros((DAYS, len(LENGTHS)))
    for i, date in enumerate(dates):
        close = prices.day(folder, date)[:, 2]
        same[i] = [100 * np.mean(close[n:] == close[:-n]) for n in LENGTHS]
    print(f"{dates[0]} to {dates[-1]}: of 100 bets, how many ended where they started")
    for n, days in zip(LENGTHS, same.T):
        worst = int(days.argmax())
        print(f"{n} seconds: {days.mean():.1f} over all days, {np.median(days):.1f} on the median day, {days[worst]:.1f} on {dates[worst]}, the most")


if __name__ == "__main__":
    main(sys.argv[1])
