"""Test Tapline's odds on real one-second BTC/USDT bars.

Data: https://data.binance.vision/?prefix=data/spot/daily/klines/BTCUSDT/1s/
Run:  python3 backtest.py path/to/BTCUSDT-1s-*.csv

Every 63 seconds, taps every box on the board and settles it the way the
contract does. The random-walk formula overstates most chances because the
price rests and then jumps, and by more on a calm day than on a wild one, so a
curve for each of five speeds corrects it. The curves printed for the contract
are fitted on every day. The results are for days the curves had not seen.
"""
import sys
from math import erf, sqrt

import numpy as np

COLUMN, LEAD, COLUMNS, ROWS = 5, 1, 8, 12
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
LEVELS = np.array([3, 6, 12, 24, 48])
DAY = 86_400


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


def between(knots, x):
    """The knot below each x, and how far x is towards the next."""
    x = np.clip(x, knots[0], knots[-1])
    i = np.clip(np.searchsorted(knots, x, side="right") - 1, 0, len(knots) - 2)
    return i, (x - knots[i]) / (knots[i + 1] - knots[i])


def corners(p, level):
    """The four table entries around each box, with their weights."""
    i, t = between(KNOTS, p)
    j, u = between(LEVELS, np.broadcast_to(level, p.shape))
    for a, along in (0, 1 - t), (1, t):
        for b, across in (0, 1 - u), (1, u):
            yield (i + a) * len(LEVELS) + j + b, along * across


def fit(p, won, level):
    """Real chance at each knot and level, by least squares."""
    n = len(KNOTS) * len(LEVELS)
    near = [(at.ravel(), weight.ravel()) for at, weight in corners(p, level)]
    a, b = np.zeros((n, n)), np.zeros(n)
    for at, weight in near:
        b += np.bincount(at, weight * won.ravel(), n)
        for to, other in near:
            a += np.bincount(at * n + to, weight * other, n * n).reshape(n, n)
    # Where a speed has few boxes, lean on the average over all speeds.
    i, t = between(KNOTS, p.ravel())
    hit = sum(np.bincount(i + k, w * won.ravel(), len(KNOTS)) for k, w in ((0, 1 - t), (1, t)))
    seen = sum(np.bincount(i + k, w, len(KNOTS)) for k, w in ((0, 1 - t), (1, t)))
    a += np.eye(n) * 300
    b += 300 * np.repeat(hit / np.maximum(seen, 1), len(LEVELS))
    table = np.linalg.solve(a, b).reshape(len(KNOTS), len(LEVELS))
    return np.maximum.accumulate(np.clip(table, 0.001, 1), axis=0)


def judge(name, table, p, won, level, day):
    chances = sum(table.ravel()[at] * weight for at, weight in corners(p, level))
    pay = (1 - EDGE) / chances
    sold = (pay >= LEAST) & (pay <= MOST)
    keep = np.where(sold, 1 - pay * won, 0)
    days = np.unique(day)
    daily = {d: keep[:, day == d].sum() / sold[:, day == d].sum() for d in days}
    print(f"{name}: pool keeps {keep.sum() / sold.sum():+.3f}, worst day {min(daily.values()):+.3f}")
    return daily


def main():
    paths = sorted(sys.argv[1:])
    high, low, close = load(paths)
    assert len(close) == DAY * len(paths)
    at = np.arange(900, len(close) - COLUMN * (COLUMNS + 2), 63)
    day = at // DAY
    moves = np.zeros(len(close))
    moves[5:] = np.abs(close[5:] - close[:-5])
    level = np.maximum(average(moves, 32), average(moves, 256))[at]
    var = np.maximum(level**2 * np.pi / 10, (ROW / 4) ** 2)
    p, won = map(np.array, zip(*boxes(at, close[at], var, high, low)))

    for knot, row in zip(KNOTS, fit(p, won, level)):
        print(f"    ({knot * 100:.0f}, [{', '.join(str(round(v * 2**20)) for v in row)}]),")

    def held_back(name, fitted):
        rest = ~fitted
        table = fit(p[:, fitted], won[:, fitted], level[fitted])
        return judge(name, table, p[:, rest], won[:, rest], level[rest], day[rest])

    held_back("fitted on the first half, second half", day < len(paths) // 2)
    daily = held_back("fitted on even days, odd days", day % 2 == 0)
    daily |= held_back("fitted on odd days, even days", day % 2 == 1)
    for d, path in enumerate(paths):
        print(path[-14:-4], f"{daily[d]:+.3f}")


if __name__ == "__main__":
    main()
