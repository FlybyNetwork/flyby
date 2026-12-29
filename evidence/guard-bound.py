#!/usr/bin/env python3
"""How far the price guard's answer would have been from the price that a bet ended at, minute by minute, on Binance's prices.

The guard gives the median of three oracles. Here Reflector's is the price of the last full five minutes, 31 seconds after it. RedStone's
and Chainlink's are written LATE minutes after the price has moved 0.5% from the last one written. A bet is AGE minutes old when its commit
gets to Stellar, and it ended at the worst price of its minute. With two of three further than 2% from the median the guard has no price.

  python3 evidence/guard-bound.py BTCUSDT 2024-12 2026-11 [folder for the files]
"""
import bisect, io, os, sys, urllib.request, zipfile

coin, first, last = sys.argv[1:4]
folder = sys.argv[4] if len(sys.argv) > 4 else "."
year, month = map(int, first.split("-"))
rows = []
while f"{year}-{month:02}" <= last:
    name = f"{coin}-1m-{year}-{month:02}.zip"
    path = os.path.join(folder, name)
    if not os.path.exists(path):
        urllib.request.urlretrieve(f"https://data.binance.vision/data/spot/monthly/klines/{coin}/1m/{name}", path)
    with zipfile.ZipFile(path) as z:
        for line in io.TextIOWrapper(z.open(z.namelist()[0])):
            cells = line.split(",")
            if cells[0].isdigit():
                at = int(cells[0])
                rows.append((at // (60_000_000 if at > 10**14 else 60_000), *map(float, cells[2:5])))
    year, month = (year + 1, 1) if month == 12 else (year, month + 1)
rows.sort()
minutes, high, low, close = zip(*rows)


def writes(late):
    """The price that an oracle has at the start of each minute if it writes `late` minutes after a move of 0.5%."""
    has, told, due = [], close[0], None
    for i in range(len(rows)):
        if due is not None and i >= due:
            told, due = close[i - 1], None
        if due is None and i and abs(close[i - 1] / told - 1) >= 0.005:
            due = i + late
        has.append(told)
    return has


fives, value = [None] * len(rows), None
for i, minute in enumerate(minutes):
    if i and (minute - 1) % 5 == 0:
        value = close[max(0, i - 2)]
    fives[i] = value or close[0]

print(f"{coin}, {first} to {last}, {len(rows):,} minutes")
print("written after  bet's age   half     99 of 100  99.9     99.99    most     over 5%  over 10% over 20% no price")
for late in (1, 3):
    slow = writes(late)
    for age in (0, 1, 5, 10):
        off, none = [], 0
        for i in range(age, len(rows)):
            three = sorted((fives[i], slow[i], slow[i]))
            middle = three[1]
            if three[2] - middle > middle / 50 or middle - three[0] > middle / 50:
                none += 1
                continue
            off.append(max(abs(high[i - age] / middle - 1), abs(low[i - age] / middle - 1)))
        off.sort()
        at = lambda part: f"{100 * off[min(len(off) - 1, int(len(off) * part))]:.2f}%"
        over = [len(off) - bisect.bisect(off, x) for x in (0.05, 0.1, 0.2)]
        print(f"{late} min          {age:>2} min      {at(.5):8} {at(.99):10} {at(.999):8} {at(.9999):8} {at(1):8} {over[0]:<8} {over[1]:<8} {over[2]:<8} {none}")
