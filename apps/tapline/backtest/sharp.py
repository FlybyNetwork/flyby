"""A player who studies: learns from past taps which squares pay more than they should, and why.

Boosted trees on everything a player can see, each tree asking the same five
questions of every tap. Slower to think up than a rule of thumb, and better at
finding what a rule of thumb would miss.
"""
import numpy as np

BINS, DEPTH, TREES, PACE, HOLD = 32, 5, 120, 0.1, 2000.0


def learn(x, y, seed=0):
    """`y` is what is to be told from the columns of `x`. Returns what tells it for others."""
    cuts = [np.unique(np.quantile(column[:: max(1, len(column) // 100_000)], np.linspace(0, 1, BINS + 1)[1:-1])) for column in x.T]
    seen = binned(cuts, x)
    left, trees = y.astype(np.float64), []
    pick = np.random.default_rng(seed)
    for _ in range(TREES):
        some = pick.random(len(y)) < 0.5
        part, rest = seen[:, some], left[some]
        leaf, asked = np.zeros(some.sum(), np.int64), []
        for depth in range(DEPTH):
            best = 0, 0, 0
            for f in pick.choice(len(seen), max(1, len(seen) * 2 // 3), replace=False):
                at = leaf * BINS + part[f]
                total = np.bincount(at, rest, BINS << depth).reshape(-1, BINS).cumsum(1)
                count = np.bincount(at, None, BINS << depth).reshape(-1, BINS).cumsum(1)
                gain = total**2 / (count + HOLD) + (total[:, -1:] - total) ** 2 / (count[:, -1:] - count + HOLD)
                gain = gain.sum(0)
                cut = gain[:-1].argmax()
                best = max(best, (gain[cut], f, cut))
            asked.append(best[1:])
            leaf = leaf * 2 + (part[best[1]] > best[2])
        value = np.bincount(leaf, rest, 1 << DEPTH) / (np.bincount(leaf, None, 1 << DEPTH) + HOLD) * PACE
        trees.append((asked, value))
        left -= value[leaves(asked, seen)]
    return lambda x: sum(value[leaves(asked, now)] for now in [binned(cuts, x)] for asked, value in trees)


def binned(cuts, x):
    return np.stack([np.searchsorted(cut, column, side="right") for cut, column in zip(cuts, x.T)]).astype(np.uint8)


def leaves(asked, seen):
    leaf = np.zeros(seen.shape[1], np.int64)
    for f, cut in asked:
        leaf = leaf * 2 + (seen[f] > cut)
    return leaf
