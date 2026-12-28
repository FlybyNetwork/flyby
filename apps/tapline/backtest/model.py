"""How likely Bitcoin's price is to touch a square, and how that is fitted.

The chance that the line touches a square above it is the chance that the
column's highest price reaches the near side, less the chance that all of the
column lies beyond the far side. Both are measured, as tables: `REACH` by the
distance to the near side and `HOLD` by the distance to the far side. Distances
count in the spread the price is expected to have by then. Squares below
are the same thing upside down, and the row the price is in is what is left
when neither side holds.

The spread comes from the feed's two averages, the range of the last seconds,
how far the price went in minutes and the clock, with weights that are fitted
by likelihood (Gauss and Newton) in turns with the tables (least squares).
Everything here is what the contract can know, and `odds.rs` does the same in
whole numbers.
"""
import numpy as np

COLUMN, LEAD, COLUMNS, ROWS = 5, 1, 8, 12
# Dollars. The odds are fitted on rows of the first height and judged on the second, which is the one on sale.
FITTED, ROW = 5.0, 10.0
DAY = 86_400
# No square is sold while either average five-second move is above this many rows.
FASTEST = 8
# Seconds of each half hour in which no column that starts is sold.
CLOSED = 60
# On weekdays, by minute of the day (UTC): the first minutes after US shares open and the last before they close, in
# summer and in winter. Nothing is sold then.
WILD = (13 * 60 + 31, 2), (14 * 60 + 31, 2), (19 * 60 + 59, 1), (20 * 60 + 59, 1)
# Those in which more is asked: a little later, when closing orders are shown, and when futures start again.
WARY = (13 * 60 + 33, 5), (14 * 60 + 33, 5), (19 * 60 + 50, 1), (20 * 60 + 50, 1), (22 * 60 + 2, 2), (22 * 60 + 59, 1), (23 * 60 + 2, 2)
# The chance is raised by a part of it, and by a little that counts most for the longest odds.
EDGE, THIN, LEAST, MOST = 0.015, 0.0015, 1.05, 25.0
# By more in calm, when the pace just rose, at a whole minute, in those minutes, and behind a sudden move.
CALM, RISE, MARK, WARIER, BEHIND = 0.4, 0.03, 0.03, 0.1, 0.1
# And by this much when the price moves so fast that few taps were seen.
WILDER = 0.01
ACROSS = np.arange(-ROWS, ROWS + 1)
UP, DOWN = slice(ROWS + 1, None), slice(0, ROWS)

# The tables' sides: which way the last moves lean, thousandths of a basis point
# in an average five-second move, seconds to wait, and thousandths of a spread.
LEANS = np.array([-500, -250, 0, 250, 500])
MOVES = np.array([100, 200, 400, 800, 1600, 3000, 6000])
WAITS = np.array([1, 3, 10, 40])
GAPS = np.array([0, 30, 100, 250, 450, 700, 1000, 1400, 1900, 2500, 3300, 4400, 6000, 10_000])
SHAPE = len(LEANS), len(MOVES), len(WAITS), len(GAPS)
# Seconds to look back to for a price: the spread by how far it went since, and the lean by which way.
LOOKS = 120, 300, 600, 3600
LAST = 1, 10
# The part of a column's own time that adds to its spread.
INSIDE = 0.6
# Of a least average move: how far the price went when its way counts for half, and the most that counts.
HALFWAY, FURTHEST = 0.04, 6

# What is fitted besides the tables, and where to start.
START = {
    "fast": 0.24, "fade": 0.005, "range": 0.075,  # weight of the fast average, less for each second to wait
    "burst": 0.1,  # and of the part of it that is over one and a half times the slow one
    "120": 0.044, "300": 0.021, "600": 0.021, "3600": 0.032,  # weight of the moves over these seconds
    "floor": 1.05e-5,  # the least average move, as a part of the price
    "lean1": 0.19, "lean5": 0.145, "lean10": 0.068, "far5": -0.045,  # weight of the last seconds' ways
    "lone": 0.15, "snap": 0.1,  # and more of the last second's when little else moved, and less after a jump
}
NAMES = list(START)


def begin_with():
    clock = {k: np.ones((3, 12)) for k in ("path", "reach", "hold")}
    return {**START, **clock, "minutes": np.ones(60), "hours": np.ones(48)}


def flat(p):
    return np.concatenate([[p[k] for k in NAMES]] + [np.ravel(p[k]) for k in ("path", "reach", "hold", "minutes", "hours")])


def unflat(x):
    n = len(NAMES)
    path, reach, hold = x[n : n + 108].reshape(3, 3, 12)
    return {**dict(zip(NAMES, x[:n])), "path": path, "reach": reach, "hold": hold, "minutes": x[n + 108 : n + 168], "hours": x[n + 168 :]}


def whole(p):
    """The same in the whole numbers that the contract has."""
    away = {str(back): np.sqrt(back / 5) / round(np.sqrt(back / 5) / p[str(back)]) for back in LOOKS}
    leans = {k: round(1000 * p[k]) / 1000 for k in ("fast", "fade", "range", "burst", "lean1", "lean5", "lean10", "far5", "lone", "snap")}
    parts = {k: np.round(100 * p[k]) / 100 for k in ("path", "reach", "hold", "minutes", "hours")}
    return {**p, **away, **leans, **parts, "floor": 1 / round(1 / p["floor"])}


def kind(begin):
    """Where a column is in its minute, in one of three kinds of minute: any, a fifth or a fifteenth."""
    minute = begin % 3600 // 60
    return np.where(minute % 15 == 0, 2, np.where(minute % 5 == 0, 1, 0)) * 12 + begin % 60 // COLUMN


def busy(p, begin):
    """How much more than its averages the price moves in these five seconds."""
    return p["path"].ravel()[kind(begin)] * p["minutes"][begin % 3600 // 60]


def way(x):
    return x / (np.abs(x) + HALFWAY)


def spreads(taps, p):
    """For each tap and column, the logarithms of the spread for `REACH` and for `HOLD`, and the average
    move. For each tap, the lean."""
    price, wait, begin, at = taps["price"], taps["wait"], taps["begin"], taps["at"]
    least = taps["slow"] + price * p["floor"]
    level = least + sum(p[str(back)] * abs(price - taps[f"was{back}"]) / np.sqrt(back / 5) for back in LOOKS)
    level = level[:, None] + (taps["fast"] - taps["slow"])[:, None] * (p["fast"] - p["fade"] * wait)
    level = level + p["burst"] * np.maximum(taps["fast"] - 1.5 * taps["slow"], 0)[:, None]
    level = level + (taps["high5"] - taps["low5"])[:, None] * p["range"] / (1 + wait / 10)
    weekend = (at // DAY + 3) % 7 >= 5
    level = np.maximum(level * p["hours"][weekend * 24 + at % DAY // 3600][:, None], 0.01)

    def since(then):
        return np.clip((price - then) / least, -FURTHEST, FURTHEST)

    five = since((taps["high5"] + taps["low5"]) / 2)
    size = (taps["high5"] - taps["low5"]) / least
    last = p["lean1"] + p["lone"] / (1 + 4 * size) - p["snap"] * np.clip(size / 8 - 0.25, 0, 1)
    lean = p["far5"] * five + p["lean5"] * way(five) + last * way(since(taps["was1"]))
    lean = lean + p["lean10"] * way(since(taps["was10"]))

    own = COLUMN * busy(p, begin) ** 2
    path = np.empty(wait.shape)
    path[:, 0] = np.minimum(wait[:, 0], COLUMN) * busy(p, begin[:, 0] - COLUMN) ** 2
    path[:, 1:] = path[:, :1] + np.cumsum(own[:, :-1], 1)
    spread = np.log(level * np.sqrt((path + INSIDE * own) * np.pi / 10))
    k = kind(begin)
    return (spread + np.log(p["reach"].ravel()[k]), spread + np.log(p["hold"].ravel()[k])), level, lean


def between(knots, x):
    """The knot below each x, and how far x is towards the next."""
    x = np.clip(x, knots[0], knots[-1])
    i = np.clip(np.searchsorted(knots, x, side="right") - 1, 0, len(knots) - 2)
    return i, (x - knots[i]) / (knots[i + 1] - knots[i])


def steps(x):
    """Nearly the base two logarithm: exact at powers of two, straight between."""
    whole = np.floor(np.log2(x))
    return whole + x / 2**whole


def sides(taps, level):
    """Where each tap and column is on the tables' sides for the average move and the wait."""
    moves = np.maximum(level / taps["price"][:, None] * 1e7, 1)
    return between(steps(MOVES), steps(moves)), between(steps(1000 * WAITS), steps(1000 * taps["wait"]))


def distances(taps, up):
    """How far the near and the far side of each row are, for the rows above the price or those below."""
    near, row = taps["low"] - taps["price"][:, None], taps["row"]
    near, far = (near, near + row) if up else (-near - row, -near)
    return near[:, None, :], far[:, None, :]


def chances(taps, spread, level, lean, tables):
    """The chance that each row of each column is touched."""
    (j, u), (k, v) = sides(taps, level)
    found = np.zeros((len(lean), COLUMNS, len(ACROSS)))
    found[:, :, ROWS] = 1
    for up in (True, False):
        i, t = between(LEANS, 1000 * (lean if up else -lean))
        rows = UP if up else DOWN
        beyond = slice(ROWS, None) if up else slice(0, ROWS + 1)
        for table, sign, gap, size, on in zip(tables, (1, -1), distances(taps, up), spread, (rows, beyond)):
            line = 0
            for a, x in (0, 1 - t), (1, t):
                for b, y in (0, 1 - u), (1, u):
                    for c, z in (0, 1 - v), (1, v):
                        line = line + table[(i + a)[:, None], j + b, k + c] * (x[:, None] * y * z)[:, :, None]
            g, w = between(GAPS, 1000 * gap[:, :, on] / np.exp(size)[:, :, None])
            found[:, :, on] += sign * (np.take_along_axis(line, g, 2) * (1 - w) + np.take_along_axis(line, g + 1, 2) * w)
    return np.clip(found, 0, 1)


def among(begin, spans):
    """Whether a column starts in one of these minutes of a weekday."""
    minute = begin % DAY // 60
    return (begin // DAY + 3) % 7 < 5, sum((minute >= first) & (minute < first + n) for first, n in spans) > 0


def is_open(taps):
    calm = np.maximum(taps["fast"], taps["slow"]) <= FASTEST * taps["row"]
    weekday, wild = among(taps["begin"], WILD)
    return ((taps["begin"] % 1800 >= CLOSED) & ~(weekday & wild) & calm[:, None])[:, :, None]


def asked(taps, level, found):
    """What a square is priced at: its chance, and a little on top of it. More where few taps were seen like it,
    or where they differed most from one time to another."""
    moves = level / taps["price"][:, None] * 1e4
    rise = (taps["fast"] / np.maximum(taps["slow"], 1e-9))[:, None]
    weekday, wary = among(taps["begin"], WARY)
    more = EDGE + CALM * np.clip(1 - moves / 0.35, 0, 1) + RISE * np.clip(rise - 1.25, 0, 2)
    more = more + MARK * (taps["begin"] % 60 == 0) + WARIER * (weekday & wary)
    jump = (taps["price"] - taps["was1"])[:, None] / level
    behind = jump[:, :, None] * np.sign(ACROSS) < 0
    more = more[:, :, None] + BEHIND * behind * np.clip(abs(jump) - 0.3, 0, 2)[:, :, None]
    return found * (1 + more) + (THIN + WILDER * np.clip((moves - 3) / 1.5, 0, 1))[:, :, None]


def pays(taps, level, found):
    """The payouts, 0 where nothing is sold."""
    out = np.floor(100 / np.maximum(asked(taps, level, found), 1e-9)) / 100
    return np.where((out >= LEAST) & (out <= MOST) & is_open(taps), out, 0)


CELLS = int(np.prod(SHAPE))


def sums(taps, p, tables):
    """This part's share of the least squares for both tables. A miss matters more on a small chance."""
    spread, level, lean = spreads(taps, p)
    (j, u), (k, v) = sides(taps, level)
    opened = is_open(taps)
    high, low = taps["top"][:, :, None], taps["bottom"][:, :, None]
    out = []
    for n, table in enumerate(tables):
        a, b = np.zeros((CELLS, CELLS)), np.zeros(CELLS)
        for up in (True, False):
            on = (UP if up else DOWN) if n == 0 else slice(ROWS, None) if up else slice(0, ROWS + 1)
            side = taps["low"][:, None, on]
            if n == 0:
                hit = high >= side if up else low < side + taps["row"]
            else:
                hit = low >= side + taps["row"] if up else high < side
            i, t = between(LEANS, 1000 * (lean if up else -lean))
            gap = 1000 * distances(taps, up)[n][:, :, on] / np.exp(spread[n])[:, :, None]
            keep = opened & (gap < GAPS[-1])
            g, w = between(GAPS, gap)
            at, column, _ = np.nonzero(keep)
            hit, g, w = hit[keep], g[keep], w[keep]
            weights, corners = [], []
            for x, i1 in (1 - t, i), (t, i + 1):
                for y, j1 in (1 - u, j), (u, j + 1):
                    for z, k1 in (1 - v, k), (v, k + 1):
                        weights.append((x[:, None] * y * z)[at, column])
                        corners.append(((i1[:, None] * SHAPE[1] + j1) * SHAPE[2] + k1)[at, column] * SHAPE[3])
            weights, corners = np.stack(weights, 1), corners[0]
            expect = table.ravel()
            step = np.array([(d * SHAPE[1] + e) * SHAPE[2] + f for d in (0, 1) for e in (0, 1) for f in (0, 1)]) * SHAPE[3]
            guess = sum(weights[:, q] * (expect[corners + s + g] * (1 - w) + expect[corners + s + g + 1] * w) for q, s in enumerate(step))
            guess = np.clip(guess, 0.01, 0.99)
            root = 1 / np.sqrt(guess * (1 - guess))
            # Rows that share the same sixteen corners go together.
            place = corners + g
            order = np.argsort(place, kind="stable")
            ends = np.flatnonzero(np.diff(place[order], append=-1)) + 1
            start = 0
            for end in ends:
                part = order[start:end]
                x = np.concatenate([weights[part] * (1 - w[part])[:, None], weights[part] * w[part][:, None]], 1) * root[part][:, None]
                cell = np.concatenate([place[part[0]] + step, place[part[0]] + step + 1])
                a[np.ix_(cell, cell)] += x.T @ x
                b[cell] += x.T @ (hit[part] * root[part])
                start = end
        out += [a, b]
    return out


def first_tables():
    gaps = GAPS / 1000
    ends = gaps < gaps[-1]
    return [np.broadcast_to(ends * a * np.exp(-gaps * b), SHAPE) for a, b in ((1, 1.15), (0.45, 1.6))]


def solve(parts):
    """The tables. Entries with few taps follow their neighbours."""
    total = next(parts)
    for part in parts:
        for mine, more in zip(total, part):
            mine += more
    at = np.arange(CELLS).reshape(SHAPE)
    tables = []
    for n, first in enumerate(first_tables()):
        a, b = 3 * np.eye(CELLS), 3 * first.ravel()
        for x, y, pull in (at[:, 1:], at[:, :-1], 60), (at[:, :, 1:], at[:, :, :-1], 60), (at[1:], at[:-1], 20):
            x, y = x.ravel(), y.ravel()
            for to, other, sign in (x, x, 1), (y, y, 1), (x, y, -1), (y, x, -1):
                np.add.at(a, (to, other), sign * pull)
        table = np.clip(np.linalg.solve(a + total[2 * n], b + total[2 * n + 1]), 0, 1).reshape(SHAPE)
        # Further is never likelier. Where noise says so, the middle of both ways to mend it.
        down = np.minimum.accumulate(table, axis=-1)
        up = np.maximum.accumulate(table[..., ::-1], axis=-1)[..., ::-1]
        tables.append(np.round((down + up) / 2, 4))
    return tables


def slopes(taps, p, tables):
    """This part's share of a Gauss-Newton step on the likelihood of what was touched."""
    (reach, hold), level, lean = spreads(taps, p)
    found = np.clip(chances(taps, (reach, hold), level, lean, tables), 0.001, 0.999)
    weight = np.where(is_open(taps) & (found > 0.01) & (found < 0.98), 1 / (found * (1 - found)), 0)
    miss = taps["won"] - found

    def by(change):
        ways = [chances(taps, (reach + s * change[0], hold + s * change[1]), level, lean + s * change[2], tables) for s in (1, -1)]
        return (ways[0] - ways[1]) / 0.1

    change = [by(c) for c in ((0.05, 0, 0), (0, 0.05, 0), (0, 0, 0.05))]
    pull = np.stack([(weight * miss * x).sum(2) for x in change]).reshape(3, -1)
    curve = np.array([[(weight * x * y).sum(2) for y in change] for x in change]).reshape(3, 3, -1)
    x, moved = flat(p), []
    for i in range(len(x)):
        size = 1e-7 if NAMES[i : i + 1] == ["floor"] else max(abs(x[i]) * 0.02, 1e-3)
        nudged = x.copy()
        nudged[i] += size
        (r, h), _, q = spreads(taps, unflat(nudged))
        moved.append(np.stack([r - reach, h - hold, np.broadcast_to((q - lean)[:, None], reach.shape)]) / size)
    moved = np.array(moved, dtype=np.float32).reshape(len(x), 3, -1)
    bent = np.einsum("jlk,ilk->ijk", curve, moved)
    return np.einsum("ijk,jk->i", moved, pull), np.einsum("ijk,mjk->im", moved, bent)


def better(p, parts):
    """One step. The clock's numbers are held a little to one, so that few taps move them little."""
    x, n = flat(p), len(NAMES)
    hold = np.concatenate([1e-6 / np.maximum(x[:n] ** 2, 1e-12), np.full(108, 400.0), np.full(108, 1500.0)])
    a = sum(part[1] for part in parts) + np.diag(hold)
    b = sum(part[0] for part in parts) + hold * np.where(np.arange(len(x)) < n, 0, 1 - x)
    return unflat(x + np.linalg.solve(a, b))
