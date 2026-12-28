"""How many bets in Up or down end at the price they started from, on Binance's Bitcoin prices of 91 days.

python3 evidence/rounds.py FOLDER    needs numpy, and fetches the days that FOLDER doesn't have yet

A second's price is halfway between its lowest and highest, with the last price of the second before among them. The contract takes the
price of a moment, and the session's feed the middle of the best bid and ask instead of trades, so its bets can differ a little.
"""

import datetime
import pathlib
import sys

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).parents[1] / "apps/tapline/backtest"))
import prices

LAST, DAYS, LENGTHS = datetime.date(2026, 12, 24), 91, (10, 12, 30)


def main(folder):
    dates = [LAST - datetime.timedelta(i) for i in reversed(range(DAYS))]
    same = np.zeros((DAYS, len(LENGTHS)))
    for i, date in enumerate(dates):
        high, low, close = prices.day(folder, date).T.astype(np.int64)
        before = np.concatenate([close[:1], close[:-1]])
        # Twice the price, to stay whole.
        middle = np.maximum(high, before) + np.minimum(low, before)
        same[i] = [100 * np.mean(middle[n::n] == middle[:-n:n]) for n in LENGTHS]
    print(f"{dates[0]} to {dates[-1]}: of 100 rounds, how many ended where they started")
    for n, days in zip(LENGTHS, same.T):
        worst = int(days.argmax())
        print(f"{n} seconds: {days.mean():.1f} over all days, {np.median(days):.1f} on the median day, {days[worst]:.1f} on {dates[worst]}, the most")


if __name__ == "__main__":
    main(sys.argv[1])
