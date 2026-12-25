"""Test Tapline's odds on real one-second BTC/USDT bars.

Data: https://data.binance.vision/?prefix=data/spot/daily/klines/BTCUSDT/1s/
Run:  python3 backtest.py path/to/BTCUSDT-1s-*.csv

Every 31 seconds, taps every box on the board and settles it the way the
contract does. The random-walk formula overstates most chances because the
price rests and then jumps, so a table of real chances corrects it: by the
formula's chance, the wait, the market's speed, and whether the price is in the
row now. Chances differ between one week and the next, so each entry is the
whole time's figure plus one and a half times the spread between five parts of
it. The table printed for the contract is fitted on every day.

Bitcoin also jumps by the clock, on the hour, the half hour and, less, on every
minute, before any average can know. So nothing is sold in the first minute of
each half hour, and other columns that start with a minute pay less. The table
is fitted on the columns in between.

The results are for days the table had not seen, for a player who taps blindly
and for one who chooses: the taps are cut into slices by what the page shows,
and the player keeps to the slices that paid on the days the table was fitted
on. The worst slice is the one that paid most on the days held back.

Use months with calm weekends and wild weeks both: a table knows only what it
was fitted on. Fails if, with a fifth of the days held back at a time, any
slice clearly paid the player.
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
# The least movement assumed for a row the price is not in. For the one it is in,
# assuming more would pay more.
CALMEST = 0.446 * ROW
# A price that went far in minutes moves more, either way, than its averages say.
# For the seconds to look back: the part of that move that counts as an average
# five-second one, for rows the price is not in. The table is fitted without
# this, so that it only ever lowers what a box pays.
LOOKS = (120, 12), (300, 19)
# Spreads added to each chance, to be on the careful side.
CARE = 1.5
# Seconds of each half hour in which no column that starts is sold.
CLOSED = 60
# How much likelier a touch is taken to be in a column that starts with a minute,
# and in one that starts with a fifth minute.
MARKED = 1.25, 1.5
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
LEVELS = np.array([1, 3, 8, 24])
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
        self.level = np.maximum(np.maximum(average(moves, 32), average(moves, 256)), 0.01)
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


def expected(price, level, high5, low5, wait, low, far=0):
    """The formula's chance after a look at the last five seconds.

    A price that just moved a lot moves more in the next seconds, and a little
    further the same way. The row it is in is priced without that, as resting is
    what makes that row win."""
    inside = (low <= price) & (price < low + ROW)
    level = np.where(inside, level, np.maximum(level, CALMEST))
    lean = np.clip((price - (high5 + low5) / 2) / 5, -level / 10, level / 10)
    more = 0.4 * np.maximum(high5 - low5 - 2 * level, 0) / (1 + wait / 5)
    start, moves = np.where(inside, price, price + lean), np.where(inside, level, level + more)
    p = chance(start, moves, wait, low)
    return inside, level, p, np.where(inside, p, np.maximum(p, chance(start, np.maximum(moves, far), wait, low)))


class Boards:
    """Every box on the board at each tap time of a day: time, column, row."""

    def __init__(self, bars, day):
        at = np.arange(day * DAY, (day + 1) * DAY, EVERY)
        at = at[(at >= 900) & (at < len(bars.close) - COLUMN * (COLUMNS + 2)) & (bars.level[at] <= FASTEST)]
        price, self.level = bars.close[at], bars.level[at]
        first = (at + 1 + LEAD + COLUMN - 1) // COLUMN * COLUMN
        begin = first[:, None] + np.arange(COLUMNS) * COLUMN
        self.wait = begin - at[:, None] - 1
        self.open = (begin % 1800 >= CLOSED)[:, :, None]
        self.likelier = np.where(begin % 300 == 0, MARKED[1], np.where(begin % 60 == 0, MARKED[0], 1))[:, :, None]
        low = ((np.floor(price / ROW)[:, None] + ACROSS) * ROW)[:, None, :]
        gone = [price - (bars.top[at - back] + bars.bottom[at - back]) / 2 for back, _ in LOOKS]
        far = np.maximum(*(abs(move) / part for move, (_, part) in zip(gone, LOOKS)))
        here, level, high5, low5, far = (x[:, None, None] for x in (price, self.level, bars.high5[at], bars.low5[at], far))
        # The formula's chance that the table is fitted on, and the one that boxes are priced by.
        self.inside, self.moves, self.plain, self.p = expected(here, level, high5, low5, self.wait[:, :, None], low, far)
        seconds = begin[:, :, None] + np.arange(COLUMN)
        top, bottom = bars.top[seconds], bars.bottom[seconds]
        self.won = touched(top.max(2), bottom.min(2), low)
        # The same with no price in the wildest second, and none carried over it.
        gap = (top - bottom).argmax(2)[:, :, None]
        k = np.arange(COLUMN)
        top = np.where(k == gap + 1, bars.high[seconds], np.where(k == gap, -np.inf, top))
        bottom = np.where(k == gap + 1, bars.low[seconds], np.where(k == gap, np.inf, bottom))
        self.won_with_gap = touched(top.max(2), bottom.min(2), low)

        speed = np.digitize(self.level / ROW, [0.1, 0.2, 0.3, 0.446, 0.7, 1.3, 2.6, 5])
        last = price - bars.close[at - 1]
        jump = np.digitize(np.abs(last) / self.level, [0.05, 0.5, 1.5, 2.5])
        wait = np.digitize(self.wait, [2, 3, 5, 8, 16, 26])[:, :, None]
        row = np.broadcast_to(ACROSS + ROWS, self.p.shape)
        ahead = np.where(last[:, None, None] < 0, 2 * ROWS - row, row)
        long = np.digitize(self.wait, [4, 13])[:, :, None]

        def along(move, back):
            """By where a row is on the way the price went, and how far that was for so long a time."""
            ahead = np.where(move[:, None, None] < 0, -1, 1) * ACROSS
            size = np.digitize(abs(move) / self.level / sqrt(back / 120), [4, 7, 10, 13, 16, 20])
            return (np.digitize(ahead, WAY) * 3 + long) * 7 + size[:, None, None]

        self.slices = [
            (row * 7 + wait) * 9 + speed[:, None, None],
            (ahead * 7 + wait) * 5 + jump[:, None, None],
            np.broadcast_to((begin % 3600 // COLUMN)[:, :, None], self.p.shape),
            np.broadcast_to((begin % DAY // 60)[:, :, None], self.p.shape),
            np.broadcast_to((mark(begin)[:, :, None] * 7 + wait) * 9 + speed[:, None, None], self.p.shape),
            *(along(move, back) for move, (back, _) in zip(gone, LOOKS)),
        ]


WAY = -6, -1, 0, 1, 2, 4, 7, 10
# What the slices go by, how many there are, and the least share of all taps for one to count.
NAMES = [
    ("row, wait and speed", (25, 7, 9), 5e-4),
    ("row the way the price just moved, wait and size of that move", (25, 7, 5), 5e-4),
    ("time in the hour", (1, 60, 60 // COLUMN), 5e-4),
    ("time of the day", (1, 24, 60), 5e-4),
    ("whole minutes, wait and speed", (5, 7, 9), 5e-4),
    ("row the way the price went in two minutes, wait and size of that move", (len(WAY) + 1, 3, 7), 5e-5),
    ("row the way the price went in five minutes, wait and size of that move", (len(WAY) + 1, 3, 7), 5e-5),
]
WAYS = "under -6", "-6 to -2", "-1", "0", "+1", "+2 to +3", "+4 to +6", "+7 to +9", "+10 to +12"
MARKS = "other", "a minute", "5 minutes", "15 minutes", "a half hour"
WAITED = "1 s", "2 s", "3-4 s", "5-7 s", "8-15 s", "16-25 s", "26-40 s"
SPEEDS = "under $0.50", "$0.50-1", "$1-1.50", "$1.50-2.23", "$2.23-3.50", "$3.50-6.50", "$6.50-13", "$13-25", "over $25"
JUMPS = "none", "under 0.5x", "0.5-1.5x", "1.5-2.5x", "over 2.5x"


def mark(begin):
    """The roundest time a column starts with, by its place in MARKS."""
    return sum((begin % seconds == 0) * 1 for seconds in (60, 300, 900, 1800))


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


def corners(boards, p):
    """The table entries around each box, by the formula's chance, with their weights."""
    i, t = between(KNOTS, p)
    j, u = (x[:, :, None] for x in between(steps(WAITS), steps(boards.wait)))
    k, v = between(steps(LEVELS), steps(boards.moves))
    for a, x in (0, 1 - t), (1, t):
        for b, y in (0, 1 - u), (1, u):
            for c, z in (0, 1 - v), (1, v):
                yield np.ravel_multi_index((boards.inside * 1, i + a, j + b, k + c), SHAPE), x * y * z


def sums(boards):
    """One day's part of the least squares below. A miss of a hundredth matters
    more on a small chance."""
    n = np.prod(SHAPE)
    rough = np.clip(0.85 * boards.plain, 0.02, 0.9)
    matters = (boards.open & (boards.likelier == 1)) / (rough * (1 - rough))
    matters = matters.ravel()
    near = [(at.ravel(), weight.ravel()) for at, weight in corners(boards, boards.plain)]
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
    table = np.clip(solve(days) + CARE * spread, 0.001, 1)
    # A likelier box never pays more. An entry above the next one is one with few boxes.
    return np.minimum.accumulate(table[:, ::-1], axis=1)[:, ::-1]


def tally(tables, boards):
    """For each table, what a player gains and the taps, in each slice of one day.
    Then the same for all taps with a second missing from each column, by the
    contract's rule and if misses got their stake back."""
    near = list(corners(boards, boards.p))
    found = []
    for table in tables:
        real = sum(table.ravel()[at] * weight for at, weight in near) * boards.likelier
        pays = np.floor(100 * (1 - EDGE) / real) / 100
        sold = (pays >= LEAST) & (pays <= MOST) & boards.open
        gain = np.where(sold, pays * boards.won - 1, 0)
        hit = sold & boards.won_with_gap
        gap = (pays * hit).sum() - sold.sum(), ((pays - 1) * hit).sum()
        found.append([[np.bincount(s.ravel(), x.ravel(), np.prod(shape)) for x in (gain, sold)]
                      for s, (_, shape, _) in zip(boards.slices, NAMES)] + [gap])
    return found


def share(gains, taps):
    """Gain for each unit staked, and how unsure it is, judged by how days differ."""
    n = np.maximum(taps.sum(0), 1)
    mean = gains.sum(0) / n
    return mean, np.sqrt(((gains - mean * taps) ** 2).sum(0)) / n


def judge(name, tables, tallies):
    """Results on the days each table was not fitted on: `tables` has a table's number and the days held
    back from it. Returns the pool's by day, and how many slices clearly paid the player."""
    rest = [tallies[day][n] for n, held in tables for day in held]
    gains, taps = (np.stack([t[0][k] for t in rest]) for k in (0, 1))
    daily = -gains.sum(1) / taps.sum(1)
    total = taps.sum()
    print(f"\n{name}: pool keeps {-gains.sum() / total:+.3f} of blind taps, worst day {daily.min():+.3f}")
    ours, refund = -np.sum([t[-1] for t in rest], axis=0) / total
    print(f"  with the wildest second of every column missing: {ours:+.3f}, or {refund:+.3f} if misses got their stake back")
    paid = 0
    for k, (what, shape, least) in enumerate(NAMES):
        kept = won = 0
        for n, held in tables:
            before, after = ([t[n][k] for day, t in enumerate(tallies) if (day in held) == later] for later in (False, True))
            chosen = (sum(g for g, _ in before) > 0) & (sum(s for _, s in before) >= 100)
            won += sum(g[chosen].sum() for g, _ in after)
            kept += sum(s[chosen].sum() for _, s in after)
        print(f"  by {what}:\n    slices that paid before: player {won / max(kept, 1):+.3f}, {kept / total:.1%} of taps")
        gains, taps = (np.stack([t[k][i] for t in rest]) for i in (0, 1))
        mean, unsure = share(gains, taps)
        many = taps.sum(0) >= total * least
        clear = many & (mean > 2 * unsure)
        paid += clear.sum()
        i = np.where(many, mean, -1).argmax()
        r, w, z = np.unravel_index(i, shape)
        print(f"    of {many.sum()} slices with {least:.3%} of taps or more, {clear.sum()} clearly paid the player")
        worst = [
            lambda: f"row {r - ROWS:+d}, {WAITED[w]}, {SPEEDS[z]}",
            lambda: f"row {r - ROWS:+d}, {WAITED[w]}, {JUMPS[z]}",
            lambda: f"{w:02d}:{z * COLUMN:02d} of the hour",
            lambda: f"{w:02d}:{z:02d} UTC",
            lambda: f"{MARKS[r]}, {WAITED[w]}, {SPEEDS[z]}",
        ][k]() if k < 5 else f"row {WAYS[r]}, {('under 4', '4-12', 'over 12')[w]} s, size {z} of 6"
        print(f"    worst: {worst}: player {mean[i]:+.3f} ± {unsure[i]:.3f}")
        cut = [g.reshape(-1, *shape) for g in (gains, taps)]
        if k == 0:
            for title, part in ("all rows", slice(None)), ("the price's own row", [ROWS]):
                mean, _ = share(*(g[:, part].sum((1, 2)) for g in cut))
                print(f"    {title}, by speed: player", " ".join(f"{m:+.3f}" for m in mean))
        elif k == 1:
            far = abs(ACROSS) >= 2
            mean, _ = share(*(g[:, far][:, :, :5].sum((1, 2)) for g in cut))
            print("    rows 2-12 away, up to 15 s, by size of the last move: player", " ".join(f"{m:+.3f}" for m in mean))
        elif k == 4:
            mean, _ = share(*(g.sum(3) for g in cut))
            for name, by in zip(MARKS, mean):
                print(f"    starts with {name}, by wait: player", " ".join(f"{m:+.3f}" for m in by))
    return daily, paid


def main():
    paths = sorted(sys.argv[1:])
    bars = Bars(paths)
    every = range(len(paths))
    half = len(paths) // 2
    fifths = [set(part.tolist()) for part in np.array_split(np.arange(len(paths)), 5)]
    held = [*fifths, set(every[half:]), set(every[:half])]
    with ThreadPoolExecutor() as pool:
        days = list(pool.map(lambda day: Boards(bars, day), every))
        parts = list(pool.map(sums, days))
        tables = list(pool.map(lambda out: fit([parts[day] for day in every if day not in out]), held))
        tallies = list(pool.map(lambda boards: tally(tables, boards), days))

    print(f"paused {np.mean(bars.level > FASTEST):.1%} of the time")
    for inside in np.round(fit(parts) * 2**20).astype(int).reshape(2, len(KNOTS), -1).tolist():
        print("    [")
        for row in inside:
            print(f"        {row},")
        print("    ],")

    daily, paid = judge("a fifth of the days held back at a time", list(enumerate(fifths)), tallies)
    judge("fitted on the first half, second half", [(5, held[5])], tallies)
    judge("fitted on the second half, first half", [(6, held[6])], tallies)
    print()
    for path, kept in zip(paths, daily):
        print(path[-14:-4], f"{kept:+.3f}")
    if paid:
        sys.exit(f"{paid} slices clearly paid the player")


if __name__ == "__main__":
    main()
