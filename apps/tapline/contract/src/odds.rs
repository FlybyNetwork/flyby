//! What a box pays, from how much the price has been moving.
//!
//! A random-walk formula gives the chance that the price is inside the box at
//! some moment of its column. Real prices rest and then jump, so the formula
//! is wrong for most boxes; `CHANCES` corrects it with what 116 days of real
//! prices did, calm and wild, on the careful side. See `backtest/backtest.py`, which prints the table.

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
/// those days had too few such moments to price them.
pub const FASTEST: u64 = 8;

/// Bitcoin jumps on the hour and the half hour before any average can know, so no
/// column that starts in this many seconds after one is sold.
pub const CLOSED: u64 = 60;
const HALF_HOUR: u64 = 1800;
/// It does so a little on every minute, and more on every fifth. Columns that start
/// there pay for a touch as if it were this many hundredths as likely.
const MARKED: [u64; 2] = [125, 150];
const MINUTE: u64 = 60;

/// A price that went far in minutes moves more, either way, than its averages say. For the seconds
/// to look back: the part of that move that counts as an average five-second one. The table was
/// fitted without this, so it only ever lowers what a box pays: also to less than the most, from where it is sold.
pub const LOOKS: [(u64, u64); 2] = [(120, 12), (300, 19)];

/// How far a price went that nobody knows: in halves of the average move that is assumed.
/// In four months of prices it was further than this for one second in 400.
const UNKNOWN: u64 = 5;

/// The table's sides: the formula's chance in percent, milliseconds to wait, and
/// the average five-second move in thousandths of a fifth of a row.
const PERCENTS: [u64; 7] = [0, 3, 10, 25, 50, 75, 100];
const WAITS: [u64; 3] = [1000, 6000, 36_000];
const LEVELS: [u64; 4] = [1000, 3000, 8000, 24_000];

/// The real chance: first for rows the price is not in, then for the one it is in.
/// By percent down, by wait and then level across.
const CHANCES: [[[u64; 12]; 7]; 2] = [
    [
        [
            1049, 8948, 4011, 15937, 11837, 10099, 6901, 21415, 3419, 21320, 11426, 47218,
        ],
        [
            27917, 82785, 33772, 30018, 28226, 98037, 32288, 23688, 103198, 82179, 23881, 47218,
        ],
        [
            27917, 89881, 56070, 56975, 28226, 102776, 65065, 60623, 103198, 98413, 66912, 47218,
        ],
        [
            27917, 134985, 115691, 151636, 28226, 190876, 135841, 141557, 160642, 158293, 162474,
            222302,
        ],
        [
            27917, 207115, 251271, 330152, 28226, 270597, 340730, 432179, 188230, 226386, 385222,
            562252,
        ],
        [
            27917, 226594, 477664, 687135, 178714, 310033, 623326, 815542, 375978, 540046, 607571,
            715641,
        ],
        [
            600828, 594051, 746414, 968697, 875944, 1032183, 953388, 943745, 921389, 967494,
            953663, 945635,
        ],
    ],
    [
        [
            1049, 1049, 1049, 1049, 1049, 1049, 1049, 1049, 1049, 1049, 1049, 1049,
        ],
        [
            26739, 26739, 26739, 26739, 26739, 26739, 26739, 26739, 26739, 26739, 26739, 26739,
        ],
        [
            396510, 380075, 413400, 449871, 415625, 339214, 431539, 467485, 491314, 245375, 207935,
            184132,
        ],
        [
            396510, 380075, 413400, 449871, 415625, 339214, 431539, 467485, 491314, 245375, 207935,
            184132,
        ],
        [
            1048576, 994922, 745690, 714574, 1028450, 823909, 450013, 467485, 662143, 278844,
            232563, 184132,
        ],
        [
            1048576, 1004296, 934608, 741635, 1028450, 823909, 565915, 467485, 728927, 380870,
            396467, 432316,
        ],
        [
            1048576, 1004296, 945751, 816401, 1028450, 846583, 848720, 801499, 924073, 773140,
            803774, 798103,
        ],
    ],
];

/// The market at the moment of a tap.
pub struct Market {
    pub price: u64,
    /// The average size of a five-second move.
    pub level: u64,
    /// The same as its moves over minutes have it, by `LOOKS`: for rows the price is not in.
    pub far: u64,
    /// The range of the last five seconds, the one under way included.
    pub low: u64,
    pub high: u64,
}

/// More movement makes other rows likelier, but the one the price is in less so.
fn assumed(inside: bool, level: u64, row: u64) -> u64 {
    let least = if inside {
        1
    } else {
        row.saturating_mul(446) / 1000
    };
    level.max(least).max(1)
}

/// What `Market::far` is, given the price at each of `LOOKS`, if there was one.
pub fn far(price: u64, level: u64, row: u64, then: [Option<u64>; 2]) -> u64 {
    let looks = LOOKS.iter().zip(then).map(|((_, part), then)| match then {
        Some(then) => price.abs_diff(then) / part,
        None => assumed(false, level, row) * UNKNOWN / 2,
    });
    looks.max().unwrap_or(0)
}

/// Whether a column that starts at this Unix second is ever sold.
pub fn is_sold(starts: u64) -> bool {
    starts % HALF_HOUR >= CLOSED
}

/// Hundredths paid per unit staked on `low..low + row`, for a column that starts
/// at the Unix second `starts`, in `wait` milliseconds. None when the box is not on sale.
pub fn multiplier(market: &Market, starts: u64, wait: u64, low: u64, row: u64) -> Option<u32> {
    if !is_sold(starts) || (low / row).abs_diff(market.price / row) > REACH {
        return None;
    }
    let inside = low / row == market.price / row;
    let level = assumed(inside, market.level, row);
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
    let mut chance = formula(price, moves, wait, low, row);
    if !inside && market.far > moves {
        chance = chance.max(formula(price, market.far, wait, low, row));
    }
    let speed = (level as u128 * 5000 / row as u128) as u64;
    let held = real(inside, chance, wait, speed);
    let likelier = if starts.is_multiple_of(5 * MINUTE) {
        MARKED[1]
    } else if starts.is_multiple_of(MINUTE) {
        MARKED[0]
    } else {
        100
    };
    let pays = 100 * FAIR * ONE / (held * likelier);
    (LEAST..=MOST).contains(&pays).then_some(pays as u32)
}

/// The random walk's chance that the price is in the box at some moment of its column.
fn formula(price: i128, moves: u64, wait: u64, low: u64, row: u64) -> u64 {
    let start = deviation(moves, wait);
    let spread = deviation(moves, crate::COLUMN * 1000).max(1);
    let (bottom, top) = (low as i128, low as i128 + row as i128);
    let mut chance = 0;
    for (i, weight) in WEIGHTS.iter().enumerate() {
        let at = price + (i as i128 - 16) * start / 4;
        let gap = (bottom - at).max(at - top).max(0);
        chance += weight * touch(gap, spread);
    }
    chance / ONE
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
    let at = |i: usize, j: usize| {
        let at = j * LEVELS.len() + k;
        mix(table[i][at], table[i][at + 1], faster)
    };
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
