"""Test Tapline's odds on real one-second BTC/USDT bars.

Data: https://data.binance.vision/?prefix=data/spot/daily/klines/BTCUSDT/1s/
Run:  python3 backtest.py path/to/BTCUSDT-1s-*.csv

Every 31 seconds, taps every box on the board and settles it the way the
contract does. The random-walk formula overstates most chances because the
price rests and then jumps, and by more on a calm day than on a wild one, so a
curve for each of five speeds corrects it. The curves printed for the contract
are fitted on every day.

The results are for days the curves had not seen, for a player who taps blindly
and for one who chooses: the taps are cut into slices by what the page shows,
and the player keeps to the slices that paid on the days the curves were fitted
on. The worst slice is the one that paid most on the days held back.
"""
import sys
from concurrent.futures import ThreadPoolExecutor
from math import erf, sqrt

import numpy as np

COLUMN, LEAD, COLUMNS, ROWS = 5, 1, 8, 12
EDGE, LEAST, MOST = 0.05, 1.05, 25.0
ROW = 5.0
DAY = 86_400
EVERY = 31
ACROSS = np.arange(-ROWS, ROWS + 1)

STEP = 1 / 8
TOUCH = np.array([1 - erf(i * STEP / sqrt(2)) for i in range(41)])
NODES = (np.arange(33) - 16) / 4
WEIGHTS = np.exp(-(NODES**2) / 2)
WEIGHTS /= WEIGHTS.sum()

KNOTS = np.array([0, 1, 2, 4, 7, 10, 15, 20, 30, 40, 50, 60, 70, 80, 90, 100]) / 100
LEVELS = np.array([3, 6, 12, 24, 48])
SHAPE = len(KNOTS), len(LEVELS)


def average(x, n):
    out, value = np.empty(len(x)), 0.0
    for i, v in enumerate(x):
        value += (v - value) / min(i + 1, n)
        out[i] = value
    return out


class Bars:
    """What the feed contract knows at the end of each second."""

    def __init__(self, paths):
        rows = [np.loadtxt(p, delimiter=",", usecols=(2, 3, 4)) for p in paths]
        self.high, self.low, self.close = np.concatenate(rows).T
        assert len(self.close) == DAY * len(paths)
        # The price in force when a second starts belongs to it too.
        before = np.concatenate([self.close[:1], self.close[:-1]])
        self.top, self.bottom = np.maximum(self.high, before), np.minimum(self.low, before)
        moves = np.zeros(len(self.close))
        moves[5:] = np.abs(self.close[5:] - self.close[:-5])
        self.level = np.maximum(average(moves, 32), average(moves, 256))


def chance(price, level, wait, low):
    """Chance the price is in [low, low + ROW) at some moment of the column, by the formula."""
    var = np.maximum(level**2 * np.pi / 10, (ROW / 4) ** 2)
    start, spread = np.sqrt(var * wait), np.sqrt(var * COLUMN)
    p = 0
    for node, weight in zip(NODES, WEIGHTS):
        x = price + node * start
        gap = np.maximum(np.maximum(low - x, x - (low + ROW)), 0)
        p = p + weight * np.interp(gap / spread / STEP, np.arange(41), TOUCH)
    return p


class Boards:
    """Every box on the board at each tap time of a day: time, column, row."""

    def __init__(self, bars, day):
        at = np.arange(day * DAY, (day + 1) * DAY, EVERY)
        at = at[(at >= 900) & (at < len(bars.close) - COLUMN * (COLUMNS + 2))]
        price, self.level = bars.close[at], bars.level[at]
        first = (at + 1 + LEAD + COLUMN - 1) // COLUMN * COLUMN
        begin = first[:, None] + np.arange(COLUMNS) * COLUMN
        self.wait = begin - at[:, None] - 1
        low = ((np.floor(price / ROW)[:, None] + ACROSS) * ROW)[:, None, :]
        self.p = chance(price[:, None, None], self.level[:, None, None], self.wait[:, :, None], low)
        seconds = begin[:, :, None] + np.arange(COLUMN)
        self.won = touched(bars.top[seconds].max(2), bars.bottom[seconds].min(2), low)

        speed = np.digitize(self.level / ROW, [0.7, 1.3, 2.6])
        last = price - bars.close[at - 1]
        jump = np.digitize(np.abs(last) / np.maximum(self.level, 2.23), [0.05, 0.5, 1.5, 2.5])
        wait = np.digitize(self.wait, [2, 3, 5, 8, 16, 26])[:, :, None]
        row = np.broadcast_to(ACROSS + ROWS, self.p.shape)
        ahead = np.where(last[:, None, None] < 0, 2 * ROWS - row, row)
        self.slices = [
            (row * 7 + wait) * 4 + speed[:, None, None],
            (ahead * 7 + wait) * 5 + jump[:, None, None],
        ]


NAMES = [
    ("row, wait and speed", (25, 7, 4)),
    ("row the way the price just moved, wait and size of that move", (25, 7, 5)),
]
WAITS = "1 s", "2 s", "3-4 s", "5-7 s", "8-15 s", "16-25 s", "26-40 s"
SPEEDS = "under $3.50", "$3.50-6.50", "$6.50-13", "over $13"
JUMPS = "none", "under 0.5x", "0.5-1.5x", "1.5-2.5x", "over 2.5x"


def touched(top, bottom, low):
    return (bottom[:, :, None] < low + ROW) & (top[:, :, None] >= low)


def between(knots, x):
    """The knot below each x, and how far x is towards the next."""
    x = np.clip(x, knots[0], knots[-1])
    i = np.clip(np.searchsorted(knots, x, side="right") - 1, 0, len(knots) - 2)
    return i, (x - knots[i]) / (knots[i + 1] - knots[i])


def corners(boards):
    """The table entries around each box, with their weights."""
    i, t = between(KNOTS, boards.p)
    j, u = between(LEVELS, np.broadcast_to(boards.level[:, None, None], boards.p.shape))
    for a, along in (0, 1 - t), (1, t):
        for b, across in (0, 1 - u), (1, u):
            yield (i + a) * len(LEVELS) + j + b, along * across


def sums(boards):
    """One day's part of the least squares below."""
    n = SHAPE[0] * SHAPE[1]
    near = [(at.ravel(), weight.ravel()) for at, weight in corners(boards)]
    a, b = np.zeros((n, n)), np.zeros(n)
    for at, weight in near:
        b += np.bincount(at, weight * boards.won.ravel(), n)
        for to, other in near:
            a += np.bincount(at * n + to, weight * other, n * n).reshape(n, n)
    return a, b


def fit(days):
    """Real chance at each knot and level, by least squares."""
    a, b = sum(a for a, _ in days), sum(b for _, b in days)
    # Where a speed has few boxes, lean on the average over all speeds.
    seen, hit = a.sum(1).reshape(SHAPE).sum(1), b.reshape(SHAPE).sum(1)
    b = b + 300 * np.repeat(hit / np.maximum(seen, 1), SHAPE[1])
    table = np.linalg.solve(a + np.eye(len(b)) * 300, b).reshape(SHAPE)
    return np.maximum.accumulate(np.clip(table, 0.001, 1), axis=0)


def tally(tables, boards):
    """For each table, what a player gains and the taps, in each slice of one day."""
    near = list(corners(boards))
    found = []
    for table in tables:
        pays = np.floor(100 * (1 - EDGE) / sum(table.ravel()[at] * weight for at, weight in near)) / 100
        sold = (pays >= LEAST) & (pays <= MOST)
        gain = np.where(sold, pays * boards.won - 1, 0)
        found.append([[np.bincount(s.ravel(), x.ravel(), np.prod(shape)) for x in (gain, sold)]
                      for s, (_, shape) in zip(boards.slices, NAMES)])
    return found


def share(gains, taps):
    """Gain for each unit staked, and how unsure it is, judged by how days differ."""
    n = np.maximum(taps.sum(0), 1)
    mean = gains.sum(0) / n
    return mean, np.sqrt(((gains - mean * taps) ** 2).sum(0)) / n


def judge(name, tallies, fitted):
    """Results on the days the table was not fitted on. Returns the pool's by day."""
    gains, taps = (np.stack([t[0][k] for t in tallies]) for k in (0, 1))
    daily = -gains.sum(1) / taps.sum(1)
    rest = ~fitted
    total = taps[rest].sum()
    print(f"\n{name}: pool keeps {-gains[rest].sum() / total:+.3f} of blind taps, worst day {daily[rest].min():+.3f}")
    for k, (what, shape) in enumerate(NAMES):
        gains, taps = (np.stack([t[k][i] for t in tallies]) for i in (0, 1))
        chosen = (gains[fitted].sum(0) > 0) & (taps[fitted].sum(0) >= 100)
        kept = taps[rest][:, chosen].sum()
        won = gains[rest][:, chosen].sum() / max(kept, 1)
        print(f"  by {what}:\n    slices that paid before: player {won:+.3f}, {kept / total:.1%} of taps")
        mean, unsure = share(gains[rest], taps[rest])
        many = taps[rest].sum(0) >= total / 2000
        clear = many & (mean > 2 * unsure)
        i = np.where(many, mean, -1).argmax()
        r, w, z = np.unravel_index(i, shape)
        last = (SPEEDS, JUMPS)[k][z]
        print(f"    of {many.sum()} slices with 0.05% of taps or more, {clear.sum()} clearly paid the player")
        print(f"    worst: row {r - ROWS:+d}, {WAITS[w]}, {last}: player {mean[i]:+.3f} ± {unsure[i]:.3f}")
        cut = [g.reshape(-1, *shape) for g in (gains[rest], taps[rest])]
        if k == 0:
            mean, _ = share(*(g[:, ROWS].sum(2) for g in cut))
            print("    the price's own row, by wait: player", " ".join(f"{m:+.3f}" for m in mean))
        else:
            far = abs(ACROSS) >= 2
            mean, _ = share(*(g[:, far][:, :, :5].sum((1, 2)) for g in cut))
            print("    rows 2-12 away, up to 15 s, by size of the last move: player", " ".join(f"{m:+.3f}" for m in mean))
    return daily


def main():
    paths = sorted(sys.argv[1:])
    bars = Bars(paths)
    d = np.arange(len(paths))
    splits = {
        "fitted on the first half, second half": d < len(d) // 2,
        "fitted on the second half, first half": d >= len(d) // 2,
        "fitted on even days, odd days": d % 2 == 0,
        "fitted on odd days, even days": d % 2 == 1,
    }
    with ThreadPoolExecutor() as pool:
        days = list(pool.map(lambda day: Boards(bars, day), d))
        parts = list(pool.map(sums, days))
        tables = [fit([parts[day] for day in d[fitted]]) for fitted in splits.values()]
        tallies = list(pool.map(lambda boards: tally(tables, boards), days))

    for knot, row in zip(KNOTS, fit(parts)):
        print(f"    ({knot * 100:.0f}, [{', '.join(str(round(v * 2**20)) for v in row)}]),")

    daily = [judge(name, [t[k] for t in tallies], fitted) for k, (name, fitted) in enumerate(splits.items())]
    print()
    for i, path in enumerate(paths):
        print(path[-14:-4], f"{daily[2 if i % 2 else 3][i]:+.3f}")


if __name__ == "__main__":
    main()
