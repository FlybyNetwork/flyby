"""Bitcoin's price by the second, and what the feed contract would know of it."""
import datetime
import io
import os
import urllib.request
import zipfile

import numpy as np

from model import ACROSS, COLUMN, COLUMNS, DAY, LAST, LEAD, LOOKS

SOURCE = "https://data.binance.vision/data/spot/daily/klines/BTCUSDT/1s/BTCUSDT-1s-{}.zip"
BEFORE = 7200
# A tap moment comes this many seconds after the one before, so that all seconds of a minute get their turn.
EVERY = 31


def day(folder, date):
    """High, low and last price of each second, in cents. Fetched once, then kept in the folder."""
    path = os.path.join(folder, f"{date}.npy")
    if not os.path.exists(path):
        with urllib.request.urlopen(SOURCE.format(date), timeout=60) as answer:
            pack = zipfile.ZipFile(io.BytesIO(answer.read()))
        rows = np.loadtxt(io.BytesIO(pack.read(pack.namelist()[0])), delimiter=",", usecols=(2, 3, 4))
        assert len(rows) == DAY, f"{date} has {len(rows)} seconds"
        np.save(path + ".part.npy", np.round(rows * 100).astype(np.int32))
        os.replace(path + ".part.npy", path)
    return np.load(path)


def average(moves, n):
    out, value = np.empty(len(moves)), moves[:n].mean()
    for i, move in enumerate(moves.tolist()):
        value += (move - value) / n
        out[i] = value
    return out


def moments(folder, date):
    """The tap moments of a day, and the price range of each column on sale then."""
    near = [day(folder, date + datetime.timedelta(days)) for days in (-1, 0, 1)]
    high, low, close = np.concatenate([near[0][-BEFORE:], near[1], near[2][:60]]).T / 100
    # The price in force when a second starts belongs to it too.
    before = np.concatenate([close[:1], close[:-1]])
    high, low = np.maximum(high, before), np.minimum(low, before)
    moves = np.zeros(len(close))
    moves[5:] = abs(close[5:] - close[:-5])
    start = (date - datetime.date(1970, 1, 1)).days * DAY
    at = np.arange(-(-start // EVERY) * EVERY, start + DAY, EVERY) - start + BEFORE
    settled = BEFORE // 2
    taps = {"at": at - BEFORE + start, "price": close[at]}
    for name, n in ("fast", 32), ("slow", 256):
        taps[name] = average(moves[settled:], n)[at - settled]
    taps["high5"] = np.max([high[at - back] for back in range(5)], 0)
    taps["low5"] = np.min([low[at - back] for back in range(5)], 0)
    for back in (*LAST, *LOOKS):
        taps[f"was{back}"] = (high[at - back] + low[at - back]) / 2
    first = (at + 1 + LEAD + COLUMN - 1) // COLUMN * COLUMN
    begin = first[:, None] + np.arange(COLUMNS) * COLUMN
    taps["top"] = np.max([high[begin + second] for second in range(COLUMN)], 0)
    taps["bottom"] = np.min([low[begin + second] for second in range(COLUMN)], 0)
    return taps


def boards(taps, row):
    """The same with every square on sale: when its column starts, its lowest price, and whether it was touched."""
    first = (taps["at"] + 1 + LEAD + COLUMN - 1) // COLUMN * COLUMN
    begin = first[:, None] + np.arange(COLUMNS) * COLUMN
    low = (np.floor(taps["price"] / row)[:, None] + ACROSS) * row
    won = (taps["bottom"][:, :, None] < low[:, None] + row) & (taps["top"][:, :, None] >= low[:, None])
    return {**taps, "row": row, "begin": begin, "wait": begin - taps["at"][:, None] - 1, "low": low, "won": won}


def pick(taps, which):
    return {name: value[which] for name, value in taps.items()}


def join(parts):
    return {name: np.concatenate([part[name] for part in parts]) for name in parts[0]}
