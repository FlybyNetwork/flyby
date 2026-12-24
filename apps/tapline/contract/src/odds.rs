//! What a box pays, from how much the price has been moving.
//!
//! A random-walk formula gives the chance that the price is inside the box at
//! some moment of its column. Real prices rest and then jump, so the formula
//! is wrong for most boxes; `CHANCES` corrects it with what a month of real
//! prices did, on the careful side. See `backtest/backtest.py`, which prints the table.

/// Fractions here have 20 binary places.
const ONE: u64 = 1 << 20;
/// Multipliers have two decimal places. The house aims to keep 8%.
const FAIR: u64 = 92;
const LEAST: u64 = 105;
const MOST: u64 = 2500;
/// Rows sold above and below the price: the table was fitted on these.
const REACH: u64 = 12;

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

/// Nothing is sold while the average five-second move is above this many rows:
/// the month had too few such moments to price them.
pub const FASTEST: u64 = 8;

/// The table's sides: the formula's chance in percent, milliseconds to wait, and
/// the average five-second move in thousandths of a fifth of a row.
const PERCENTS: [u64; 7] = [0, 3, 10, 25, 50, 75, 100];
const WAITS: [u64; 3] = [1000, 6000, 36_000];
const LEVELS: [u64; 3] = [3000, 8000, 24_000];

/// The real chance: first for rows the price is not in, then for the one it is in.
/// By percent down, by wait and then level across.
const CHANCES: [[[u64; 9]; 7]; 2] = [
    [
        [7141, 5185, 13821, 6472, 7405, 18762, 16618, 12399, 34793],
        [
            80039, 33826, 28957, 88553, 32362, 20339, 77270, 27197, 34793,
        ],
        [
            80039, 65825, 64839, 112703, 71050, 59602, 108448, 69540, 34793,
        ],
        [
            147297, 134156, 161767, 199288, 145910, 158721, 171738, 171315, 222661,
        ],
        [
            218361, 280821, 327086, 290485, 349588, 434078, 240577, 402547, 562755,
        ],
        [
            266590, 498736, 679665, 354079, 637912, 803753, 450001, 625489, 713305,
        ],
        [
            599347, 792728, 897611, 743425, 801830, 839488, 770879, 797389, 818758,
        ],
    ],
    [
        [1049, 1049, 1049, 1049, 1049, 1049, 1049, 1049, 1049],
        [
            26739, 26739, 26739, 26739, 26739, 26739, 26739, 26739, 26739,
        ],
        [
            207290, 248834, 279620, 171346, 272945, 339314, 137286, 209394, 218673,
        ],
        [
            207290, 248834, 279620, 171346, 272945, 339314, 137286, 209394, 218673,
        ],
        [
            386587, 395782, 475142, 378562, 413741, 471120, 398984, 336530, 374216,
        ],
        [
            981804, 766222, 737125, 743328, 620794, 672809, 823545, 652322, 656715,
        ],
        [
            994467, 1007954, 944589, 948400, 871774, 900198, 920915, 896309, 897400,
        ],
    ],
];

/// The market at the moment of a tap.
pub struct Market {
    pub price: u64,
    /// The average size of a five-second move.
    pub level: u64,
    /// The range of the last five seconds, the one under way included.
    pub low: u64,
    pub high: u64,
}

/// Hundredths paid per unit staked on `low..low + row`, for a column that
/// starts in `wait` milliseconds. None when the box is not on sale.
pub fn multiplier(market: &Market, wait: u64, low: u64, row: u64) -> Option<u32> {
    if (low / row).abs_diff(market.price / row) > REACH {
        return None;
    }
    let level = market.level.max(row.saturating_mul(446) / 1000).max(1);
    let inside = low / row == market.price / row;
    // A price that just moved a lot moves more in the next seconds, and a little
    // further the same way. That would make the row it is in look less likely.
    let (price, moves) = if inside {
        (market.price as i128, level)
    } else {
        let range = market.high - market.low;
        let more = range.saturating_sub(2 * level) as u128 * 2000 / (5000 + wait as u128);
        let most = level as i128 / 10;
        let middle = (market.low as i128 + market.high as i128) / 2;
        let lean = (market.price as i128 - middle) / 5;
        (
            market.price as i128 + lean.clamp(-most, most),
            level + more as u64,
        )
    };
    let start = deviation(moves, wait);
    let spread = deviation(moves, crate::COLUMN * 1000).max(1);
    let (bottom, top) = (low as i128, low as i128 + row as i128);

    let mut chance = 0;
    for (i, weight) in WEIGHTS.iter().enumerate() {
        let at = price + (i as i128 - 16) * start / 4;
        let gap = (bottom - at).max(at - top).max(0);
        chance += weight * touch(gap, spread);
    }
    let speed = (level as u128 * 5000 / row as u128) as u64;
    let pays = FAIR * ONE / real(inside, chance / ONE, wait, speed);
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

fn real(inside: bool, chance: u64, wait: u64, speed: u64) -> u64 {
    let table = &CHANCES[inside as usize];
    let (i, along) = between(PERCENTS.map(|percent| percent * ONE), chance * 100);
    let (j, later) = between(WAITS.map(steps), steps(wait));
    let (k, faster) = between(LEVELS.map(steps), steps(speed));
    let at = |i: usize, j: usize| mix(table[i][j * 3 + k], table[i][j * 3 + k + 1], faster);
    mix(
        mix(at(i, j), at(i, j + 1), later),
        mix(at(i + 1, j), at(i + 1, j + 1), later),
        along,
    )
}

/// Nearly the base two logarithm: straight between powers of two.
fn steps(x: u64) -> u64 {
    let whole = x.max(1).ilog2();
    whole as u64 * ONE + (x * ONE >> whole)
}

/// The knot below `x`, and how far `x` is towards the next.
fn between<const N: usize>(knots: [u64; N], x: u64) -> (usize, u64) {
    let x = x.clamp(knots[0], knots[N - 1]);
    let i = knots.partition_point(|knot| *knot < x).max(1) - 1;
    (i, (x - knots[i]) * ONE / (knots[i + 1] - knots[i]))
}

fn mix(from: u64, to: u64, part: u64) -> u64 {
    (from * (ONE - part) + to * part) / ONE
}
