"""Fit Tapline's odds on real one-second BTC/USDT prices, and test them on days they have not seen.

Run:   python3 backtest.py FOLDER            tests the odds, an hour on four cores
       python3 backtest.py FOLDER --write    fits them on the last two years and writes them for the contract and the page
Needs: numpy, and 6 GB of memory. Prices come from Binance, 2.5 MB a day, and are kept in FOLDER.

The odds are fitted on up to two years of prices and judged on the quarter after it, for
one quarter after another. So each result is for days the odds had not seen,
as it is for whoever plays: `model.py` says how a square is priced.

Every 31 seconds it taps each square on sale, one unit on each, and settles it
the way the contract does. It reports what is left to someone who taps
blindly, and then to those who choose:
- by one or two things that the page shows. Of every two there are, taps are
  sorted into cells, over 20,000 in all. A cell is worth nothing to a player who
  cannot tell it beforehand, so the player keeps to those that paid in the
  first half, and is judged on the second.
- by all of them at once, in ways learnt from the quarters before (`sharp.py`).

Then it plays the pool's money through those days. Last it does the first two
things the other way round, with odds fitted on those days and judged on the
year and a half before: the margins in `model.py` were chosen with an eye on the
former and little on the latter.
"""
import datetime
import itertools
import os
import sys
from multiprocessing import Pool

import numpy as np

import prices
import sharp
from model import ACROSS, COLUMN, COLUMNS, DAY, FITTED, ROW, better, begin_with, chances, first_tables, pays, slopes, solve, spreads, sums, whole
from prices import boards, join, moments, pick

CORES = 4
LAST_DAY = datetime.date(2026, 12, 23)
QUARTERS = 6
QUARTER, YEAR = 91, 365
STAKES = 1, 2, 5


def fit(pool, days, rounds=2, start=None):
    """The numbers and the tables for these days, in turns until they agree."""
    weeks = [join(days[i : i + 7]) for i in range(0, len(days), 7)]
    # A fourth of the taps holds nearly all there is to learn, as those near each other share their fate.
    some = [pick(week, slice(i % 4, None, 4)) for i, week in enumerate(weeks)]
    few = [pick(week, slice(None, None, 2)) for week in some]
    p, tables = start or (whole(begin_with()), first_tables())

    def measure(tables):
        return solve(pool.imap(part, [(sums, week, p, tables) for week in some]))

    tables = measure(tables)
    for _ in range(rounds):
        p = whole(better(p, pool.map(part, [(slopes, week, p, tables) for week in few], 1)))
        tables = measure(tables)
    return p, measure(tables)


def part(job):
    of, taps, p, tables = job
    return of(boards(taps, FITTED), p, tables)


NAMES = (
    "row, ahead or behind", "wait", "payout", "speed", "speed changing", "size of the last move", "last second",
    "move over two minutes", "move over five minutes", "move over an hour", "place in the row", "seconds of the minute",
    "minute of the hour", "hour of the week",
)


def shown(taps, level, found, lean):
    """What a player can go by: for each, its bin for every square, and how many bins there are."""
    price, at, begin = taps["price"], taps["at"], taps["begin"]
    move = level[:, 0]
    sign = np.sign(ACROSS)

    def each(x):
        return np.broadcast_to(x[:, None, None] if x.ndim == 1 else x[:, :, None] if x.shape[1] == COLUMNS else x[:, None], found.shape)

    def along(then, cuts):
        """How far the price went since then, and whether the square lies ahead or behind."""
        size = np.digitize(abs(price - then) / move, cuts)
        return each((np.sign(price - then)[:, None] * sign * size[:, None] + len(cuts)).astype(int)), 2 * len(cuts) + 1

    def far(back):
        return along(taps[f"was{back}"], np.array([0.3, 1, 2, 3, 4.5]) * np.sqrt(back / 5))

    ahead = np.where(lean >= 0, 1, -1)[:, None] * ACROSS + ACROSS[-1]
    weekend = (at // DAY + 3) % 7 >= 5
    return {
        "row, ahead or behind": (each(ahead), len(ACROSS)),
        "wait": (each(np.digitize(taps["wait"], [2, 3, 4, 5, 6, 8, 11, 16, 21, 26, 31, 36])), 13),
        "payout": (np.digitize(found, [0.045, 0.055, 0.07, 0.09, 0.12, 0.16, 0.22, 0.3, 0.42, 0.6, 0.8]), 12),
        "speed": (each(np.digitize(level / price[:, None] * 1e4, [0.15, 0.25, 0.4, 0.6, 0.9, 1.3, 2, 3.5])), 9),
        "speed changing": (each(np.digitize(taps["fast"] / np.maximum(taps["slow"], 1e-9), [0.25, 0.45, 0.65, 0.85, 1.1, 1.4, 2, 3])), 9),
        "size of the last move": (each(np.digitize((taps["high5"] - taps["low5"]) / move, [0.05, 0.3, 1, 2, 3.5, 5])), 7),
        "last second": along(taps["was1"], [0.02, 0.3, 1.2]),
        "move over two minutes": far(120),
        "move over five minutes": far(300),
        "move over an hour": far(3600),
        "place in the row": (each((price % ROW / ROW * 10).astype(int)), 10),
        "seconds of the minute": (each(begin % 60 // COLUMN), 12),
        "minute of the hour": (each(begin % 3600 // 60), 60),
        "hour of the week": (each(at % DAY // 3600 + 24 * weekend), 48),
    }


def test(taps, p, tables):
    """One day's results: by every two things shown, and some squares of it for the sharp player."""
    taps = boards(taps, ROW)
    spread, level, lean = spreads(taps, p)
    found = chances(taps, spread, level, lean, tables)
    offer = pays(taps, level, found)
    sold = offer > 0
    gain = (offer * taps["won"] - 1)[sold]
    bins = {name: (np.asarray(at)[sold], n) for name, (at, n) in shown(taps, level, found, lean).items()}
    cells = []
    for (a, n), (b, m) in itertools.combinations(bins.values(), 2):
        cells.append(np.stack([np.bincount(a * m + b, gain, n * m), np.bincount(a * m + b, None, n * m)]).astype(np.float32))
    return gain.sum(), len(gain), len(taps["at"]), cells, squares(taps, level, lean, found, offer), drawn(taps, offer)


def squares(taps, level, lean, found, offer, part=0.06):
    """Some of the squares on sale, with all that a player could look at."""
    pick = np.random.default_rng(int(taps["at"][0]))
    i, j, k = np.nonzero((offer > 0) & (pick.random(offer.shape) < part))
    price, move, begin, at = taps["price"][i], level[i, j], taps["begin"][i, j], taps["at"][i]
    row = ACROSS[k]
    way = np.where(row == 0, np.where(lean[i] < 0, -1, 1), np.sign(row))
    five = (taps["high5"] + taps["low5"])[i] / 2
    seen = [abs(row), taps["wait"][i, j], found[i, j, k], move, move / price * 1e4, taps["fast"][i] / move, taps["slow"][i] / move]
    seen += [price % ROW, (taps["low"][i, k] + ROW / 2 - price) * way / move, (taps["high5"] - taps["low5"])[i] / move, lean[i] * way]
    seen += [(price - then) * way / move for then in [five] + [taps[f"was{back}"][i] for back in (1, 10, 120, 300, 600, 3600)]]
    seen += [begin % 60, begin % 300, begin % 900, begin % 3600 // 60, begin % DAY // 60, at % DAY // 3600, (at // DAY + 3) % 7, price]
    chance, won, offer = found[i, j, k], taps["won"][i, j, k], offer[i, j, k]
    return np.stack(seen, 1).astype(np.float32), chance.astype(np.float32), won, offer.astype(np.float32), at // DAY


def share(gains, taps):
    """Gain for each unit staked, and how unsure it is, judged by how days differ."""
    n = np.maximum(taps.sum(0), 1)
    mean = gains.sum(0) / n
    return mean, np.sqrt(((gains - mean * taps) ** 2).sum(0)) / n


def by_day(gain, day):
    _, day = np.unique(day, return_inverse=True)
    return share(np.bincount(day, gain)[:, None], np.bincount(day)[:, None])


CROWD = 24


def drawn(taps, offer):
    """Taps of a crowd at each moment: anywhere on the board, and all on the side the last minutes went to.
    For each its column, and what it pays: below zero if it lost, zero if nothing was on sale."""
    pick = np.random.default_rng(int(taps["at"][0]))
    side = np.sign(taps["price"] - taps["was300"])[:, None, None] * ACROSS >= 0
    out = []
    for among in offer > 0, (offer > 0) & side:
        # The highest random numbers are as good as a draw.
        order = pick.random(offer.shape, dtype=np.float32) * among
        at = np.argpartition(-order.reshape(len(offer), -1), CROWD, axis=1)[:, :CROWD]
        pay = np.take_along_axis((offer * np.where(taps["won"], 1, -1)).reshape(len(offer), -1), at, 1)
        out.append(((at // len(ACROSS)).astype(np.uint8), pay.astype(np.float32)))
    return out


# The contract's limits: a column may lose this part of what is free, one tap this part of what is left of that,
# and no column opens while the pool is down this part of what is free in this hour and the last.
ROOM, SHARE, BRAKE = 20, 8, 10
POOL = 40_000.0


def play(columns, pays, crowd, scale, days=91):
    """The pool's money when these taps are played from each day on: the least it ever had, and the last,
    as parts of what it began with. Stakes are 1, 2 or 5 times `scale`, or less where the contract takes less."""
    per_day = DAY // 31
    first = np.arange(0, len(pays) - days * per_day, 3 * per_day)
    money, least = np.full(len(first), POOL), np.full(len(first), POOL)
    pick = np.random.default_rng(1)
    hours = np.zeros((2, len(first)))
    everyone = np.arange(len(first))
    for step in range(days * per_day):
        if step % (3600 // 31) == 0:
            hours = np.stack([hours[1], np.zeros(len(first))])
        # Eight columns are set aside already when the next one opens.
        free = money * ROOM / (ROOM + COLUMNS)
        going = hours.sum(0) <= free / BRAKE
        room = np.repeat((free / ROOM * going)[:, None], COLUMNS, 1)
        before = money.copy()
        for tap in range(crowd):
            column, pay = columns[first + step, tap], pays[first + step, tap]
            win = np.maximum(abs(pay) - 1, 0.05)
            stake = np.minimum(pick.choice(STAKES, len(first)) * scale, room[everyone, column] / SHARE / win) * (pay != 0)
            room[everyone, column] -= stake * win
            money += np.where(pay > 0, -stake * win, stake)
        hours[1] += before - money
        least = np.minimum(least, money)
    return least / POOL, money / POOL


def blindly(results):
    gain, unsure = share(np.array([[r[0]] for r in results]), np.array([[r[1]] for r in results]))
    return f"{gain[0]:+.1%} ± {unsure[0]:.1%}"


def choosers(results):
    """Whether keeping to what paid before goes on paying."""
    half, total = len(results) // 2, sum(r[1] for r in results)
    clear = cells = 0
    kept = []
    for c, name in enumerate(itertools.combinations(NAMES, 2)):
        gains, taps = (np.stack([r[3][c][n] for r in results]).astype(float) for n in (0, 1))
        mean, unsure = share(gains, taps)
        many = taps.sum(0) > total * 2e-4
        cells += many.sum()
        clear += (many & (mean > 2 * unsure)).sum()
        mean, unsure = share(gains[:half], taps[:half])
        chosen = many & (mean > unsure)
        kept.append((name, gains[half:][:, chosen].sum(1), taps[half:][:, chosen].sum(1)))
    print(f"{cells} cells, {clear / cells:.1%} of them paid by more than two errors; chance alone gives 2.3%")
    all_kept, error = share(sum(k[1] for k in kept)[:, None], sum(k[2] for k in kept)[:, None])
    print(f"kept to what paid in the first half: {all_kept[0]:+.1%} ± {error[0]:.1%} in the second")
    found = []
    for name, gains, taps in kept:
        if taps.sum() > total * 5e-4:
            gain, unsure = share(gains[:, None], taps[:, None])
            found.append((gain[0] - unsure[0], gain[0], unsure[0], taps.sum() / total * 2, name))
    print("the best of the pairs, chosen after the fact from", len(found))
    for _, gain, unsure, part, name in sorted(found, reverse=True)[:6]:
        print(f"  {gain:+.1%} ± {unsure:.1%} on {part:.1%} of squares: {name[0]} and {name[1]}")
    return all_kept[0] - 2 * error[0]


def study(job):
    x, chance, won, wanted = job
    root = np.sqrt(np.clip(chance * (1 - chance), 0.001, 1))
    return sharp.learn(x, (won - chance) / root)(wanted)


def sharps(pool, quarters):
    """Learnt from the quarters before, for each quarter with two or more before it."""
    pick, jobs = np.random.default_rng(0), []
    for i in range(2, len(quarters)):
        x, chance, won = (np.concatenate([q[n] for q in quarters[:i]]) for n in range(3))
        some = pick.choice(len(won), min(len(won), 2_500_000), replace=False)
        jobs.append((x[some], chance[some], won[some], quarters[i][0]))
    told = np.concatenate(pool.map(study, jobs, 1))
    chance, won, offer, day = (np.concatenate([q[n] for q in quarters[2:]]) for n in (1, 2, 3, 4))
    hopes = offer * np.clip(chance + told * np.sqrt(np.clip(chance * (1 - chance), 0.001, 1)), 0, 1) - 1
    gain = offer * won - 1
    for least in (0, 0.03, 0.06, 0.1):
        on = hopes > least
        mean, unsure = by_day(gain[on], day[on])
        print(f"  taps where it hopes for over {least:.0%}: {mean[0]:+.1%} ± {unsure[0]:.1%} on {on.mean():.1%} of squares")


def main(folder, write):
    # The first day has none before it to look back to, the last none after it.
    first = LAST_DAY - datetime.timedelta(QUARTERS * QUARTER + 2 * YEAR - 200)
    dates = [first + datetime.timedelta(i) for i in range((LAST_DAY - first).days + 1)]
    os.makedirs(folder, exist_ok=True)
    with Pool(CORES) as pool:
        pool.starmap(day_of, [(folder, first + datetime.timedelta(i - 1)) for i in range(len(dates) + 2)], 8)
        days = pool.starmap(moments, [(folder, date) for date in dates], 4)
        if write:
            import tables
            return tables.write(*fit(pool, days[-2 * YEAR :]), days[-120:])
        results, quarters, start = [], [], None
        for left in range(QUARTERS, 0, -1):
            end = len(days) - left * QUARTER
            start = fit(pool, days[max(0, end - 2 * YEAR) : end], 1 if start else 2, start)
            now = pool.starmap(test, [(d, *start) for d in days[end : end + QUARTER]], 2)
            print(f"quarter from {dates[end]}: {blindly(now)} blindly", flush=True)
            results += [r[:4] + r[5:] for r in now]
            quarters.append([np.concatenate(part) for part in zip(*(r[4] for r in now))])
        on = sum(r[1] for r in results) / sum(r[2] for r in results)
        print(f"\nblindly, all over the board: {blindly(results)} of each stake, {on:.0f} squares on sale")
        weeks = [results[i : i + 7] for i in range(0, len(results), 7)]
        weeks = [sum(r[0] for r in week) / sum(r[1] for r in week) for week in weeks]
        print("kept by the pool each week, in hundredths:", *(f"{-100 * w:+.1f}" for w in weeks))
        gain = choosers(results)
        print("the player who studies all of it at once, in the last four quarters:")
        sharps(pool, quarters)
        jobs, said = [], []
        for n, who in enumerate(("anywhere", "all on one side")):
            columns, pays = (np.concatenate([r[4][n][part] for r in results]) for part in (0, 1))
            for crowd, scale, words in (6, 1, "6 taps each half minute"), (CROWD, 1, "24 taps"), (CROWD, 1000, "24 taps, as much as the contract takes"):
                jobs.append((columns, pays, crowd, scale))
                said.append(f"{words}, {who}")
        print(f"\na pool of {POOL:,.0f} over 91 days, begun on each third day:")
        for words, (least, last) in zip(said, pool.starmap(play, jobs, 1)):
            print(f"  {words}: down a fifth {np.mean(least < 0.8):.0%} of times, least {least.min():.0%}, ends at {np.median(last):.0%}")
        middle = len(days) - QUARTERS * QUARTER
        # From nothing: `start` was fitted on the days that these are judged on.
        after = fit(pool, days[middle:])
        results = [r[:4] for r in pool.starmap(test, [(d, *after) for d in days[:middle]], 2)]
        print(f"\nthe other way round, fitted on the days from {dates[middle]} and judged on those before: {blindly(results)} blindly")
        gain = max(gain, choosers(results))
    if gain > 0:
        sys.exit("Slices that paid go on paying.")


def day_of(folder, date):
    prices.day(folder, date)


if __name__ == "__main__":
    main(sys.argv[1], "--write" in sys.argv)
