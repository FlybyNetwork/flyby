"""Writes what was fitted for the contract (`fitted.rs`) and for the page (`fitted.ts`), and squares to test both with."""
import json
import os
import subprocess

import numpy as np

from model import ACROSS, GAPS, LEANS, LOOKS, MOVES, WAITS, FITTED, asked, chances, is_open, spreads
from prices import boards, pick

HERE = os.path.dirname(os.path.abspath(__file__))
SRC, CONTRACT = os.path.join(HERE, "../src"), os.path.join(HERE, "../contract")
UNIT = 10**8
NOTE = "Written by `backtest/backtest.py --write`."


def numbers(p, tables):
    def hundredths(k):
        return np.round(100 * np.ravel(p[k])).astype(int)

    thousandths = {k: round(1000 * p[k]) for k in ("fast", "fade", "range", "burst", "lean1", "lean5", "lean10", "far5", "lone", "snap")}
    return {
        **{k.upper(): ("i128", n) for k, n in thousandths.items()},
        "AWAY": ("i128", np.array([round(np.sqrt(back / 5) / p[str(back)]) for back in LOOKS])),
        "FLOOR": ("u64", round(1 / p["floor"])),
        "PATH": ("u64", hundredths("path")),
        "REACHED": ("u64", hundredths("reach")),
        "HELD": ("u64", hundredths("hold")),
        "MINUTES": ("u64", hundredths("minutes")),
        "HOURS": ("i128", hundredths("hours")),
        "LEANS": ("u64", LEANS + 1000),
        "MOVES": ("u64", MOVES),
        "WAITS": ("u64", 1000 * WAITS),
        "GAPS": ("u64", 100 * GAPS),
        "REACH": ("u16", np.round(1e4 * tables[0]).astype(int)),
        "HOLD": ("u16", np.round(1e4 * tables[1]).astype(int)),
    }


def kind_of(kind, shape):
    for n in reversed(shape):
        kind = f"[{kind}; {n}]"
    return kind


def write(p, tables, days):
    rust, page = [f"//! What was fitted on real prices. {NOTE}\n\npub type Table = {kind_of('u16', tables[0].shape)};\n\n"], [f"// {NOTE}\n\n"]
    for name, (kind, value) in numbers(p, tables).items():
        value = np.asarray(value)
        text = json.dumps(value.tolist())
        rust.append(f"pub const {name}: {'Table' if value.ndim > 1 else kind_of(kind, value.shape)} = {text};\n")
        if value.ndim > 1:
            page.append(f"export const {name}: readonly number[][][][] = {text};\n")
        else:
            page.append(f"export const {name} = {f'{value}n' if value.ndim == 0 else '[' + ', '.join(f'{n}n' for n in value) + ']'};\n")
    for path, lines in (os.path.join(CONTRACT, "src/fitted.rs"), rust), (os.path.join(SRC, "fitted.ts"), page):
        with open(path, "w") as file:
            file.write("".join(lines))
    subprocess.run(["rustfmt", os.path.join(CONTRACT, "src/fitted.rs")], check=True)
    squares(p, tables, days)


def squares(p, tables, days, many=150):
    """Squares of real moments with what they pay, which the contract and the page both have to give."""
    draw, rows, wants = np.random.default_rng(7), [], []
    while len(rows) < many:
        moment = int(draw.integers(2700))
        taps = boards(pick(days[draw.integers(len(days))], slice(moment, moment + 1)), FITTED)
        spread, level, lean = spreads(taps, p)
        found = chances(taps, spread, level, lean, tables)
        want = 100 / asked(taps, level, found)[0]
        column, row = draw.integers(8), draw.integers(len(ACROSS))
        # The hour is that of the tap's second in one and of the next in the other.
        if not is_open(taps)[0, column, 0] or not 110 <= want[column, row] <= 2400 or taps["at"][0] % 3600 == 3599:
            continue
        then = [taps[f"was{back}"][0] for back in (1, 10, *LOOKS)]
        known = [taps[k][0] for k in ("price", "fast", "slow", "low5", "high5")] + then
        square = taps["begin"][0, column], taps["wait"][0, column] * 1000, taps["low"][0, row] / FITTED
        rows.append([round(x * UNIT) for x in known] + [int(n) for n in square])
        wants.append(want[column, row])
    ask = """
const fitted = { row: BigInt(process.argv[1]), more: 0n };
import { price } from "./odds.ts";
const rows = JSON.parse(await new Response(process.stdin).text());
console.log(JSON.stringify(rows.map(([p, fast, slow, low, high, a, b, c, d, e, f, starts, wait, row]) =>
  price({ price: p, fast, slow, low, high, then: [a, b, c, d, e, f] }, starts / 5, wait, row, fitted).pays)));"""
    node = subprocess.run(["node", "--input-type=module", "-e", ask, str(round(FITTED * UNIT))], input=json.dumps(rows), cwd=SRC, stdout=subprocess.PIPE, text=True, check=True)
    got = json.loads(node.stdout)
    off = max(abs(a - b) / b for a, b in zip(got, wants))
    assert off < 0.04, f"whole numbers are up to {off:.1%} off"
    with open(os.path.join(CONTRACT, "tests/squares.txt"), "w") as file:
        for row, pays in zip(rows, got):
            file.write(" ".join(str(n) for n in [*row, pays]) + "\n")
    print(f"{many} squares, whole numbers at most {off:.2%} off")
