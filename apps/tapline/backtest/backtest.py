"""Test Tapline's odds on real one-second BTC/USDT bars.

Data: https://data.binance.vision/?prefix=data/spot/daily/klines/BTCUSDT/1s/
Run:  python3 backtest.py path/to/BTCUSDT-1s-*.csv

Every 31 seconds, taps every box on the board and settles it the way the
contract does. The random-walk formula overstates most chances because the
price rests and then jumps, so a table of real chances corrects it: by the
formula's chance, the wait, the market's speed, and whether the price is in the
row now. Chances differ between one week and the next, so each entry is the
month's figure plus the spread between five parts of it. The table printed for
the contract is fitted on every day.

The results are for days the table had not seen, for a player who taps blindly
and for one who chooses: the taps are cut into slices by what the page shows,
and the player keeps to the slices that paid on the days the table was fitted
on. The worst slice is the one that paid most on the days held back.
"""
import sys
from concurrent.futures import ThreadPoolExecutor
from math import erf, sqrt

import numpy as np

COLUMN, LEAD, COLUMNS, ROWS = 5, 1, 8, 12
EDGE, LEAST, MOST = 0.08, 1.05, 25.0
ROW = 5.0
# No box is sold while the average five-second move is above this.
FASTEST = 8 * ROW
DAY = 86_400
EVERY = 31
ACROSS = np.arange(-ROWS, ROWS + 1)

STEP = 1 / 8
TOUCH = np.array([1 - erf(i * STEP / sqrt(2)) for i in range(41)])
NODES = (np.arange(33) - 16) / 4
WEIGHTS = np.exp(-(NODES**2) / 2)
WEIGHTS /= WEIGHTS.sum()

# The table's four sides: whether the price is in the row, the formula's chance,
# seconds to wait, and the average five-second move in dollars.
KNOTS = np.array([0, 3, 10, 25, 50, 75, 100]) / 100
WAITS = np.array([1, 6, 36])
LEVELS = np.array([3, 8, 24])
SHAPE = 2, len(KNOTS), len(WAITS), len(LEVELS)
PARTS = 5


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
        self.level = np.maximum(np.maximum(average(moves, 32), average(moves, 256)), 0.446 * ROW)
        # The range of the last five seconds, the one now included.
        self.high5, self.low5 = self.top.copy(), self.bottom.copy()
        for back in range(1, 5):
            self.high5[back:] = np.maximum(self.high5[back:], self.top[:-back])
            self.low5[back:] = np.minimum(self.low5[back:], self.bottom[:-back])


def chance(price, level, wait, low):
    """Chance the price is in [low, low + ROW) at some moment of the column, by the formula."""
    var = level**2 * np.pi / 10
    start, spread = np.sqrt(var * wait), np.sqrt(var * COLUMN)
    p = 0
    for node, weight in zip(NODES, WEIGHTS):
        x = price + node * start
        gap = np.maximum(np.maximum(low - x, x - (low + ROW)), 0)
        p = p + weight * np.interp(gap / spread / STEP, np.arange(41), TOUCH)
    return p


def expected(price, level, high5, low5, wait, low):
    """The formula's chance after a look at the last five seconds.

    A price that just moved a lot moves more in the next seconds, and a little
    further the same way. The row it is in is priced without that, as resting is
    what makes that row win."""
    inside = (low <= price) & (price < low + ROW)
    lean = np.clip((price - (high5 + low5) / 2) / 5, -level / 10, level / 10)
    more = 0.4 * np.maximum(high5 - low5 - 2 * level, 0) / (1 + wait / 5)
    p = chance(np.where(inside, price, price + lean), np.where(inside, level, level + more), wait, low)
    return inside, p


class Boards:
    """Every box on the board at each tap time of a day: time, column, row."""

    def __init__(self, bars, day):
        at = np.arange(day * DAY, (day + 1) * DAY, EVERY)
        at = at[(at >= 900) & (at < len(bars.close) - COLUMN * (COLUMNS + 2)) & (bars.level[at] <= FASTEST)]
        price, self.level = bars.close[at], bars.level[at]
        first = (at + 1 + LEAD + COLUMN - 1) // COLUMN * COLUMN
        begin = first[:, None] + np.arange(COLUMNS) * COLUMN
        self.wait = begin - at[:, None] - 1
        low = ((np.floor(price / ROW)[:, None] + ACROSS) * ROW)[:, None, :]
        now = [x[:, None, None] for x in (price, self.level, bars.high5[at], bars.low5[at])]
        self.inside, self.p = expected(*now, self.wait[:, :, None], low)
        seconds = begin[:, :, None] + np.arange(COLUMN)
        top, bottom = bars.top[seconds], bars.bottom[seconds]
        self.won = touched(top.max(2), bottom.min(2), low)
        # The same with no price in the wildest second, and none carried over it.
        gap = (top - bottom).argmax(2)[:, :, None]
        k = np.arange(COLUMN)
        top = np.where(k == gap + 1, bars.high[seconds], np.where(k == gap, -np.inf, top))
        bottom = np.where(k == gap + 1, bars.low[seconds], np.where(k == gap, np.inf, bottom))
        self.won_with_gap = touched(top.max(2), bottom.min(2), low)

        speed = np.digitize(self.level / ROW, [0.7, 1.3, 2.6, 5])
        last = price - bars.close[at - 1]
        jump = np.digitize(np.abs(last) / self.level, [0.05, 0.5, 1.5, 2.5])
        wait = np.digitize(self.wait, [2, 3, 5, 8, 16, 26])[:, :, None]
        row = np.broadcast_to(ACROSS + ROWS, self.p.shape)
        ahead = np.where(last[:, None, None] < 0, 2 * ROWS - row, row)
        self.slices = [
            (row * 7 + wait) * 5 + speed[:, None, None],
            (ahead * 7 + wait) * 5 + jump[:, None, None],
        ]


NAMES = [
    ("row, wait and speed", (25, 7, 5)),
    ("row the way the price just moved, wait and size of that move", (25, 7, 5)),
]
WAITED = "1 s", "2 s", "3-4 s", "5-7 s", "8-15 s", "16-25 s", "26-40 s"
SPEEDS = "under $3.50", "$3.50-6.50", "$6.50-13", "$13-25", "over $25"
JUMPS = "none", "under 0.5x", "0.5-1.5x", "1.5-2.5x", "over 2.5x"


def touched(top, bottom, low):
    return (bottom[:, :, None] < low + ROW) & (top[:, :, None] >= low)


def between(knots, x):
    """The knot below each x, and how far x is towards the next."""
    x = np.clip(x, knots[0], knots[-1])
    i = np.clip(np.searchsorted(knots, x, side="right") - 1, 0, len(knots) - 2)
    return i, (x - knots[i]) / (knots[i + 1] - knots[i])


def steps(x):
    """Nearly the base two logarithm of thousandths: exact at powers of two, straight between."""
    x = 1000 * x
    whole = np.floor(np.log2(x))
    return whole + x / 2**whole


def corners(boards):
    """The table entries around each box, with their weights."""
    i, t = between(KNOTS, boards.p)
    j, u = (x[:, :, None] for x in between(steps(WAITS), steps(boards.wait)))
    k, v = (x[:, None, None] for x in between(steps(LEVELS), steps(boards.level)))
    for a, x in (0, 1 - t), (1, t):
        for b, y in (0, 1 - u), (1, u):
            for c, z in (0, 1 - v), (1, v):
                yield np.ravel_multi_index((boards.inside * 1, i + a, j + b, k + c), SHAPE), x * y * z


def sums(boards):
    """One day's part of the least squares below. A miss of a hundredth matters
    more on a small chance."""
    n = np.prod(SHAPE)
    rough = np.clip(0.85 * boards.p, 0.02, 0.9)
    matters = (1 / (rough * (1 - rough))).ravel()
    near = [(at.ravel(), weight.ravel()) for at, weight in corners(boards)]
    a, b = np.zeros((n, n)), np.zeros(n)
    for at, weight in near:
        b += np.bincount(at, matters * weight * boards.won.ravel(), n)
        for to, other in near:
            a += np.bincount(at * n + to, matters * weight * other, n * n).reshape(n, n)
    return a, b


def pull():
    """Entries with few boxes follow their neighbours in wait and speed, and
    where all have few, the formula."""
    n = np.prod(SHAPE)
    at = np.arange(n).reshape(SHAPE)
    a = np.eye(n)
    for x, y in (at[:, :, 1:], at[:, :, :-1]), (at[..., 1:], at[..., :-1]):
        x, y = x.ravel(), y.ravel()
        a[x, x] += 100
        a[y, y] += 100
        a[x, y] -= 100
        a[y, x] -= 100
    return a, np.broadcast_to(0.85 * KNOTS[:, None, None], SHAPE).ravel()


def solve(days):
    a, b = (sum(x) for x in zip(pull(), *days))
    return np.linalg.solve(a, b).reshape(SHAPE)


def fit(days):
    """The real chance at each entry, on the careful side."""
    parts = np.array_split(np.arange(len(days)), PARTS)
    spread = np.std([solve([days[d] for d in part]) for part in parts], axis=0, ddof=1)
    table = np.clip(solve(days) + spread, 0.001, 1)
    # A likelier box never pays more. An entry above the next one is one with few boxes.
    return np.minimum.accumulate(table[:, ::-1], axis=1)[:, ::-1]


def tally(tables, boards):
    """For each table, what a player gains and the taps, in each slice of one day.
    Then the same for all taps with a second missing from each column, by the
    contract's rule and if misses got their stake back."""
    near = list(corners(boards))
    found = []
    for table in tables:
        pays = np.floor(100 * (1 - EDGE) / sum(table.ravel()[at] * weight for at, weight in near)) / 100
        sold = (pays >= LEAST) & (pays <= MOST)
        gain = np.where(sold, pays * boards.won - 1, 0)
        hit = sold & boards.won_with_gap
        gap = (pays * hit).sum() - sold.sum(), ((pays - 1) * hit).sum()
        found.append([[np.bincount(s.ravel(), x.ravel(), np.prod(shape)) for x in (gain, sold)]
                      for s, (_, shape) in zip(boards.slices, NAMES)] + [gap])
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
    ours, refund = -np.sum([t[-1] for t, held in zip(tallies, rest) if held], axis=0) / total
    print(f"  with the wildest second of every column missing: {ours:+.3f}, or {refund:+.3f} if misses got their stake back")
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
        print(f"    worst: row {r - ROWS:+d}, {WAITED[w]}, {last}: player {mean[i]:+.3f} ± {unsure[i]:.3f}")
        cut = [g.reshape(-1, *shape) for g in (gains[rest], taps[rest])]
        if k == 0:
            mean, _ = share(*(g[:, ROWS].sum(2) for g in cut))
            print("    the price's own row, by wait: player", " ".join(f"{m:+.3f}" for m in mean))
            mean, _ = share(*(g.sum((1, 2)) for g in cut))
            print("    all rows, by speed: player", " ".join(f"{m:+.3f}" for m in mean))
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

    print(f"paused {np.mean(bars.level > FASTEST):.1%} of the time")
    for inside in np.round(fit(parts) * 2**20).astype(int).tolist():
        print("    [")
        for row in inside:
            print(f"        {row},")
        print("    ],")

    daily = [judge(name, [t[k] for t in tallies], fitted) for k, (name, fitted) in enumerate(splits.items())]
    print()
    for i, path in enumerate(paths):
        print(path[-14:-4], f"{daily[2 if i % 2 else 3][i]:+.3f}")


if __name__ == "__main__":
    main()
