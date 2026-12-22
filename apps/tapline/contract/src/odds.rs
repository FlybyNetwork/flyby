//! What a box pays, from how much the price has been moving.
//!
//! A random-walk formula gives the chance that the price is inside the box at
//! some moment of its column. Real prices rest and then jump, so the formula
//! overstates most chances; `CURVE` corrects it with what a week of real
//! prices did. See `backtest/backtest.py`, which prints the curve.

/// Fractions here have 20 binary places.
const ONE: u64 = 1 << 20;
/// Multipliers have two decimal places. The house keeps 5%.
const FAIR: u64 = 95;
const LEAST: u64 = 105;
const MOST: u64 = 2500;

/// Chance of a move of at least `i / 8` standard deviations at some moment.
const TOUCH: [u64; 41] = [
    1048576, 944267, 841574, 742036, 647050, 557812, 475272, 400109, 332724, 273247, 221564,
    177347, 140105, 109222, 84010, 63746, 47710, 35218, 25637, 18401, 13023, 9086, 6249, 4237,
    2831, 1864, 1210, 774, 488, 303, 185, 112, 66, 39, 22, 13, 7, 4, 2, 1, 1,
];

/// Chance of the price starting the column `(i - 16) / 4` standard deviations away.
const WEIGHTS: [u64; 33] = [
    35, 92, 229, 532, 1162, 2384, 4595, 8321, 14154, 22618, 33953, 47882, 63433, 78944, 92295,
    101366, 104586, 101366, 92295, 78944, 63433, 47882, 33953, 22618, 14154, 8321, 4595, 2384,
    1162, 532, 229, 92, 35,
];

/// Formula's chance in percent, and the real one.
const CURVE: [(u64, u64); 16] = [
    (0, 8111),
    (1, 26329),
    (2, 29230),
    (4, 41815),
    (7, 55706),
    (10, 69432),
    (15, 93128),
    (20, 122430),
    (30, 193806),
    (40, 252186),
    (50, 324825),
    (60, 404387),
    (70, 490695),
    (80, 614641),
    (90, 913872),
    (100, 984335),
];

/// The market at the moment of a tap. `level` is the average size of a
/// five-second move.
pub struct Market {
    pub price: u64,
    pub level: u64,
}

/// Hundredths paid per unit staked on `low..low + row`, for a column that
/// starts in `wait` milliseconds. None when the box is not on sale.
pub fn multiplier(market: &Market, wait: u64, low: u64, row: u64) -> Option<u32> {
    let level = market.level.max(row.saturating_mul(446) / 1000).max(1);
    let start = deviation(level, wait);
    let spread = deviation(level, crate::COLUMN * 1000).max(1);
    let price = market.price as i128;
    let (bottom, top) = (low as i128, low as i128 + row as i128);

    let mut chance = 0;
    for (i, weight) in WEIGHTS.iter().enumerate() {
        let at = price + (i as i128 - 16) * start / 4;
        let gap = (bottom - at).max(at - top).max(0);
        chance += weight * touch(gap, spread);
    }
    let pays = FAIR * ONE / real(chance / ONE);
    (LEAST..=MOST).contains(&pays).then_some(pays as u32)
}

/// Standard deviation of the price after `ms` milliseconds: the average size
/// of a move is `sqrt(2 / pi)` deviations.
fn deviation(level: u64, ms: u64) -> i128 {
    let root = (ms as u128 * 314_159_265).isqrt();
    (level as u128 * root / 1_000_000) as i128
}

fn touch(gap: i128, spread: i128) -> u64 {
    let z = gap * 8 * ONE as i128 / spread;
    let i = (z >> 20) as usize;
    if i >= TOUCH.len() - 1 {
        return 0;
    }
    let part = z as u64 % ONE;
    TOUCH[i] - (TOUCH[i] - TOUCH[i + 1]) * part / ONE
}

fn real(chance: u64) -> u64 {
    let chance = chance.min(ONE) * 100;
    for pair in CURVE.windows(2) {
        let ((from, low), (to, high)) = (pair[0], pair[1]);
        if chance <= to * ONE {
            return low + (high - low) * (chance - from * ONE) / ((to - from) * ONE);
        }
    }
    CURVE[CURVE.len() - 1].1
}
