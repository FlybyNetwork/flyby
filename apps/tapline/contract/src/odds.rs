//! What a box pays, from how the price has been moving.
//!
//! The price touches a box above it when its highest point in the column reaches
//! the near side, unless all of the column lies beyond the far side. How often
//! each happens was measured on two years of real prices, by the distance in
//! spreads the price is expected to have by then. Boxes below are the same
//! upside down. `backtest/backtest.py` measures, tests and writes `fitted.rs`.

use crate::fitted::*;

/// Fractions here have 20 binary places.
const ONE: u64 = 1 << 20;
/// Chances are counted in ten thousandths, times this so that little is lost between entries.
const FINE: u64 = 1 << 10;
const SURE: u64 = 10_000 * FINE;
/// Multipliers have two decimal places.
const LEAST: u64 = 105;
const MOST: u64 = 2500;
/// Rows sold above and below the price: the tables were tested on these.
const ROWS: u64 = 12;

/// Nothing is sold while an average five-second move is above this many rows:
/// there were too few such moments to price them.
pub const FASTEST: u64 = 8;

/// Bitcoin jumps on the hour and the half hour before any average can know, so no
/// column that starts in this many seconds after one is sold.
pub const CLOSED: u64 = 60;
/// Weekday minutes of the day, first and how many: just after US shares start to trade, and the last
/// before they stop, in summer and in winter. Nothing is sold.
const WILD: [(u64, u64); 4] = [(811, 2), (871, 2), (1199, 1), (1259, 1)];
/// Those in which more is asked: just after, as the closing orders are shown, and as futures start again.
const WARY: [(u64, u64); 7] = [
    (813, 5),
    (873, 5),
    (1190, 1),
    (1250, 1),
    (1322, 2),
    (1379, 1),
    (1382, 2),
];
const MINUTE: u64 = 60;
const HOUR: u64 = 60 * MINUTE;
const DAY: u64 = 24 * HOUR;

/// What the pool keeps, in thousandths of a chance, and in ten thousandths on top of it.
const EDGE: u64 = 15;
const THIN: u64 = 15;
/// What `asked` adds, in thousandths: in calm, when the pace just rose, at a whole minute,
/// in the minutes above, and behind a sudden move.
const CALM: u64 = 400;
const RISE: u64 = 30;
const MARK: u64 = 30;
const WARIER: u64 = 100;
const BEHIND: u64 = 100;
/// And in ten thousandths, when the price moves wildly.
const WILDER: u64 = 100;

/// Seconds to look back to for a price. The first two tell which way it goes, the others how far.
pub const LOOKS: [u64; 6] = [1, 10, 120, 300, 600, 3600];
/// How far a price may have gone since a time that nobody knows the price at, in the least
/// average moves: twice what is usual.
const UNKNOWN: [u64; 4] = [10, 15, 22, 54];

/// The part of a least average move at which its way counts for half, and how many of them count at most.
const HALFWAY: i128 = 25;
const FURTHEST: i128 = 6;

/// The market at the moment of a tap.
#[derive(Clone, Copy)]
pub struct Market {
    pub price: u64,
    /// The average size of a five-second move, over half a minute and over four.
    pub fast: u64,
    pub slow: u64,
    /// The range of the last five seconds, the one under way included.
    pub low: u64,
    pub high: u64,
    /// The price at each of `LOOKS`, if there was one.
    pub then: [Option<u64>; 6],
}

/// Whether a column that starts at this Unix second is ever sold.
pub fn is_sold(starts: u64) -> bool {
    starts % (HOUR / 2) >= CLOSED && !is_among(&WILD, starts)
}

fn is_among(minutes: &[(u64, u64)], starts: u64) -> bool {
    let minute = starts % DAY / MINUTE;
    let among = |(first, n): &(u64, u64)| (*first..first + n).contains(&minute);
    !is_weekend(starts) && minutes.iter().any(among)
}

/// The first Unix day was a Thursday.
fn is_weekend(at: u64) -> bool {
    (at / DAY + 3) % 7 >= 5
}

/// Hundredths paid per unit staked on `low..low + row`, for a column that starts
/// at the Unix second `starts`, in `wait` milliseconds. None when the box is not on sale.
/// `extra` is asked on top, in thousandths of the chance.
pub fn multiplier(
    market: &Market,
    starts: u64,
    wait: u64,
    low: u64,
    row: u64,
    extra: u64,
) -> Option<u32> {
    let far = (low / row).abs_diff(market.price / row) > ROWS;
    let fast = market.fast.max(market.slow) > FASTEST * row;
    // After a gap nobody can tell which way it is going, but who sees prices elsewhere.
    let gap = market.then[..2].contains(&None);
    if !is_sold(starts) || far || fast || gap {
        return None;
    }
    let ask = |unknown: &[u64; 4]| {
        let level = level(market, starts, wait, unknown);
        let chance = chance(market, level, starts, wait, low, row);
        asked(market, level, starts, chance, low, row) + chance * extra / 1000
    };
    let mut most = ask(&UNKNOWN);
    // More movement makes some rows likelier and others less so: a market nobody knows may have stood still as well.
    if market.then[2..].contains(&None) {
        most = most.max(ask(&[0; 4]));
    }
    let pays = 100 * SURE / most;
    (LEAST..=MOST).contains(&pays).then_some(pays as u32)
}

/// What a square is priced at: its chance and a little more. More still where
/// few such moments were seen, or where they differed most from one time to another.
fn asked(market: &Market, level: u64, starts: u64, chance: u64, low: u64, row: u64) -> u64 {
    let (price, moves) = (market.price, moves(market, level));
    let rise = market.fast * 1000 / market.slow.max(1);
    let then = market.then[0].unwrap_or(price);
    let behind = price < low && price < then || price >= low + row && price > then;
    let jump = behind as u64 * price.abs_diff(then) * 1000 / level;
    let more = EDGE
        + 350u64.saturating_sub(moves) * CALM / 350
        + rise.saturating_sub(1250).min(2000) * RISE / 1000
        + starts.is_multiple_of(MINUTE) as u64 * MARK
        + is_among(&WARY, starts) as u64 * WARIER
        + jump.saturating_sub(300).min(2000) * BEHIND / 1000;
    let wild = moves.saturating_sub(3000).min(1500) * WILDER / 1500;
    chance * (1000 + more) / 1000 + (THIN + wild) * FINE
}

/// The average move in thousandths of a hundredth of a percent of the price.
fn moves(market: &Market, level: u64) -> u64 {
    (level as u128 * 10_000_000 / market.price.max(1) as u128) as u64
}

/// The chance of a touch, in parts of `SURE`.
fn chance(market: &Market, level: u64, starts: u64, wait: u64, low: u64, row: u64) -> u64 {
    let kind = kind(starts);
    let spread = deviation(level, path(starts, wait) + busy(starts) * 6 / 10);
    let lean = lean(market);
    let look = |table: &Table, part: u64, up: bool, gap: u64| {
        let lean = if up { lean } else { -lean };
        let gap = (gap as u128 * 10_000_000 / (spread * part).max(1) as u128) as u64;
        measured(table, lean, moves(market, level), wait, gap)
    };
    let reached = |up, gap| look(&REACH, REACHED[kind], up, gap);
    let held = |up, gap| look(&HOLD, HELD[kind], up, gap);
    let (price, top) = (market.price, low + row);
    if price < low {
        reached(true, low - price).saturating_sub(held(true, top - price))
    } else if price >= top {
        reached(false, price - top).saturating_sub(held(false, price - low))
    } else {
        SURE.saturating_sub(held(true, top - price) + held(false, price - low))
    }
}

/// The five-second move to expect: the two averages, the last seconds' range, how far
/// the price went in minutes, or `unknown` least moves, and the time of the week.
fn level(market: &Market, starts: u64, wait: u64, unknown: &[u64; 4]) -> u64 {
    let now = starts.saturating_sub(wait.div_ceil(1000));
    let hour = now % DAY / HOUR + is_weekend(now) as u64 * 24;
    let (fast, slow, wait) = (market.fast as i128, market.slow as i128, wait as i128);
    let least = least(market);
    let mut level = least;
    for (i, away) in AWAY.iter().enumerate() {
        level += match market.then[i + 2] {
            Some(then) => market.price.abs_diff(then) as i128 / away,
            None => least * unknown[i] as i128 / away,
        };
    }
    level += (fast - slow) * (FAST * 1000 - FADE * wait) / 1_000_000;
    level += (fast - slow * 3 / 2).max(0) * BURST / 1000;
    level += (market.high - market.low) as i128 * RANGE * 10 / (10_000 + wait);
    (level * HOURS[hour as usize] / 100).max(1) as u64
}

/// The slow average, and a little more: no market rests for long.
fn least(market: &Market) -> i128 {
    (market.slow + market.price / FLOOR).max(1) as i128
}

/// Which way the last moves lean, in thousandths: a price that just moved tends
/// to go on, the more so if it had been still, and less so after a jump.
fn lean(market: &Market) -> i128 {
    let least = least(market);
    let since = |then: i128| {
        let far = least * FURTHEST;
        (market.price as i128 - then).clamp(-far, far)
    };
    let way = |went: i128| went * 1000 / (went.abs() + least / HALFWAY).max(1);
    let last = |i: usize| market.then[i].map_or(0, |then| way(since(then as i128)));
    let five = since((market.low as i128 + market.high as i128) / 2);
    let size = (market.high - market.low) as i128 * 1000 / least;
    let after = (size - 2000).clamp(0, 8000);
    let lean1 = LEAN1 + LONE * 1000 / (1000 + 4 * size) - SNAP * after / 8000;
    let lean = LEAN5 * way(five) + lean1 * last(0) + LEAN10 * last(1);
    (FAR5 * five * 1000 / least + lean) / 1000
}

/// Where a column that starts then is in its minute, in one of three kinds of
/// minute: any, a fifth or a fifteenth.
fn kind(starts: u64) -> usize {
    let minute = starts / MINUTE;
    let kind = minute.is_multiple_of(5) as u64 + minute.is_multiple_of(15) as u64;
    (kind * 12 + starts % MINUTE / crate::COLUMN) as usize
}

/// The milliseconds that these five seconds count for: the price moves more at some times.
fn busy(starts: u64) -> u64 {
    let part = PATH[kind(starts)] * MINUTES[(starts / MINUTE % 60) as usize];
    crate::COLUMN * part * part / 100_000
}

/// The same for the time until a column starts.
fn path(starts: u64, wait: u64) -> u64 {
    let column = crate::COLUMN * 1000;
    let (mut at, mut left, mut path) = (starts, wait, 0);
    while left > 0 {
        at = at.saturating_sub(crate::COLUMN);
        path += busy(at) * left.min(column) / column;
        left = left.saturating_sub(column);
    }
    path
}

/// Standard deviation of the price after `ms` milliseconds: the average size
/// of a move is `sqrt(2 / pi)` deviations.
fn deviation(level: u64, ms: u64) -> u64 {
    let root = (ms as u128 * 314_159_265).isqrt();
    (level as u128 * root / 1_000_000) as u64
}

/// A table's chance at a distance of `gap` hundred thousandths of a spread.
fn measured(table: &Table, lean: i128, moves: u64, wait: u64, gap: u64) -> u64 {
    let (i, x) = between(&LEANS, (1000 + lean).max(0) as u64);
    let (j, y) = between(&MOVES.map(steps), steps(moves));
    let (k, z) = between(&WAITS.map(steps), steps(wait));
    let (g, w) = between(&GAPS, gap);
    let at = |i: usize, j: usize, k: usize| {
        let line = &table[i][j][k];
        mix(line[g] as u64 * FINE, line[g + 1] as u64 * FINE, w)
    };
    let at = |i: usize, j: usize| mix(at(i, j, k), at(i, j, k + 1), z);
    let at = |i: usize| mix(at(i, j), at(i, j + 1), y);
    mix(at(i), at(i + 1), x)
}

/// Nearly the base two logarithm: straight between powers of two.
fn steps(x: u64) -> u64 {
    let whole = x.max(1).ilog2();
    whole as u64 * ONE + ((x * ONE) >> whole)
}

/// The knot below `x`, and how far `x` is towards the next.
fn between(knots: &[u64], x: u64) -> (usize, u64) {
    let x = x.clamp(knots[0], knots[knots.len() - 1]);
    let i = knots.partition_point(|knot| *knot < x).max(1) - 1;
    (i, (x - knots[i]) * ONE / (knots[i + 1] - knots[i]))
}

fn mix(from: u64, to: u64, part: u64) -> u64 {
    (from * (ONE - part) + to * part) / ONE
}
