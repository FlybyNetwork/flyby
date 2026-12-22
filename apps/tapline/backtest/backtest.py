"""Test Tapline's odds on real one-second BTC/USDT bars.

Data: https://data.binance.vision/?prefix=data/spot/daily/klines/BTCUSDT/1s/
Run:  python3 backtest.py path/to/BTCUSDT-1s-*.csv

Every seventh second, taps every box on the board and settles it the way the
contract does. The random-walk formula overstates most chances because the
price rests and then jumps, so a curve corrects it: fitted on the first four
days, judged on the last three.
"""
import sys
from math import erf, sqrt

import numpy as np

COLUMN, LEAD, COLUMNS, ROWS = 5, 1, 6, 12
EDGE, LEAST, MOST = 0.05, 1.05, 25.0
ROW = 5.0

STEP = 1 / 8
TOUCH = np.array([1 - erf(i * STEP / sqrt(2)) for i in range(41)])
NODES = (np.arange(33) - 16) / 4
WEIGHTS = np.exp(-(NODES**2) / 2)
WEIGHTS /= WEIGHTS.sum()


def load(paths):
    rows = [np.loadtxt(p, delimiter=",", usecols=(2, 3, 4)) for p in sorted(paths)]
    high, low, close = np.concatenate(rows).T
    before = np.concatenate([[close[0]], close[:-1]])
    return np.maximum(high, before), np.minimum(low, before), close


def average(x, n):
    out, value = np.empty(len(x)), 0.0
    for i, v in enumerate(x):
        value += (v - value) / min(i + 1, n)
        out[i] = value
    return out


def chance(price, var, wait, low):
    """Chance the price is in [low, low + ROW) at some moment of the column."""
    start = np.sqrt(var * wait)
    spread = np.sqrt(var * COLUMN)
    p = np.zeros(len(price))
    for node, weight in zip(NODES, WEIGHTS):
        x = price + node * start
        gap = np.maximum(np.maximum(low - x, x - (low + ROW)), 0)
        z = np.minimum(gap / spread / STEP, 39.999)
        i = z.astype(int)
        p += weight * (TOUCH[i] + (TOUCH[i + 1] - TOUCH[i]) * (z - i))
    return p


KNOTS = np.array([0, 1, 2, 4, 7, 10, 15, 20, 30, 40, 50, 60, 70, 80, 90, 100]) / 100


def boxes(at, price, var, high, low):
    """The formula's chance and the outcome, for every box on the board at every tap time."""
    first = (at + 1 + LEAD + COLUMN - 1) // COLUMN * COLUMN
    for c in range(COLUMNS):
        begin = first + c * COLUMN
        top = np.max([high[begin + k] for k in range(COLUMN)], axis=0)
        bottom = np.min([low[begin + k] for k in range(COLUMN)], axis=0)
        for r in range(-ROWS, ROWS + 1):
            edge = (np.floor(price / ROW) + r) * ROW
            yield chance(price, var, begin - at - 1, edge), (bottom < edge + ROW) & (top >= edge)


def fit(p, won):
    """Real chance at each knot, by least squares over straight lines between knots."""
    i = np.clip(np.searchsorted(KNOTS, p, side="right") - 1, 0, len(KNOTS) - 2)
    t = (p - KNOTS[i]) / (KNOTS[i + 1] - KNOTS[i])
    n = len(KNOTS)
    a, b = np.zeros((n, n)), np.zeros(n)
    for j, u in ((i, 1 - t), (i + 1, t)):
        b += np.bincount(j, u * won, n)
        for k, v in ((i, 1 - t), (i + 1, t)):
            a += np.bincount(j * n + k, u * v, n * n).reshape(n, n)
    return np.maximum.accumulate(np.clip(np.linalg.solve(a, b), 0.001, 1))


def main():
    high, low, close = load(sys.argv[1:])
    at = np.arange(900, len(close) - COLUMN * (COLUMNS + 2), 21)
    late = at >= len(close) * 4 // 7
    moves = np.zeros(len(close))
    moves[5:] = np.abs(close[5:] - close[:-5])
    level = np.maximum(average(moves, 32), average(moves, 256))
    var = np.maximum(level**2 * np.pi / 10, (ROW / 4) ** 2)[at]
    p, won = map(np.array, zip(*boxes(at, close[at], var, high, low)))
    curve = fit(p[:, ~late].ravel(), won[:, ~late].ravel())
    print("curve", *[round(v * 2**20) for v in curve])

    pay = (1 - EDGE) / np.interp(p, KNOTS, curve)
    sold = (pay >= LEAST) & (pay <= MOST)
    keep = np.where(sold, 1 - pay * won, 0)
    for name, days in [("fitted on", ~late), ("held back", late)]:
        print(f"{name} days: pool keeps {keep[:, days].sum() / sold[:, days].sum():+.3f} per unit staked")
    kept, count = keep[:, late].sum(axis=1), sold[:, late].sum(axis=1)
    box = kept[count > 1000] / count[count > 1000]
    print(f"held back days, best and worst box for players: {box.min():+.2f}, {box.max():+.2f}")
    hours = at // 3600
    hourly = np.bincount(hours, keep.sum(axis=0)) / np.maximum(np.bincount(hours, sold.sum(axis=0)), 1)
    print(f"worst hour {hourly.min():+.2f}, losing hours {(hourly < 0).mean():.0%}")


main()
