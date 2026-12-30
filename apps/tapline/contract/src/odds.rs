//! What a box pays, from how the price has been moving.
//!
//! The price touches a box above it when its highest point in the column reaches
//! the near side, unless all of the column lies beyond the far side. How often
//! each happens was measured on two years of real prices, by the distance in
//! spreads the price is expected to have by then. Boxes below are the same
//! upside down. `backtest/backtest.py` measures, tests and writes `fitted.rs`.

use crate::fitted::*;
use thruput_sdk::*;

/// Fractions here have 20 binary places.
const ONE: u64 = 1 << 20;
/// Chances are counted in ten thousandths, times this so that little is lost between entries.
const FINE: u64 = 1 << 10;
const SURE: u64 = 10_000 * FINE;
/// Multipliers have two decimal places.
pub const LEAST: u64 = 105;
pub const MOST: u64 = 10_000;
/// Columns that start sooner, in milliseconds, pay half of `MOST` at most: who sees other exchanges first gains most from long shots there.
const SOON: u64 = 10_000;
/// Rows sold above and below the price: the tables were tested on these.
const ROWS: u64 = 12;

/// How much more prices move just after an hour and a half hour than the averages can know, in hundredths, for each
/// five seconds of that minute.
const HOUR_JUMPS: [u64; 12] = [230, 210, 140, 120, 115, 115, 115, 115, 115, 110, 110, 100];
const HALF_JUMPS: [u64; 12] = [165, 160, 115, 105, 105, 105, 105, 105, 105, 100, 100, 100];
/// And in weekday minutes of the day, first, how many, and how much: as US shares start to trade, and in the last
/// minute before they stop, in summer and in winter.
const WILD: [(u64, u64, u64); 8] = [
    (810, 1, 230),
    (811, 1, 180),
    (812, 1, 130),
    (870, 1, 230),
    (871, 1, 180),
    (872, 1, 130),
    (1199, 1, 165),
    (1259, 1, 165),
];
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

/// What the pool keeps, in thousandths of a chance.
const EDGE: u64 = 15;
/// What `asked` adds, in thousandths: in calm, when the pace just rose, at a whole minute,
/// in the minutes above, and behind a sudden move.
const CALM: u64 = 400;
const RISE: u64 = 30;
const MARK: u64 = 30;
const WARIER: u64 = 100;
const BEHIND: u64 = 100;
/// And in ten thousandths, when the price moves wildly.
const WILDER: u64 = 100;
/// What is added of `extra`, in thousandths of it: towards where the price just went, and on weekends.
const TOWARDS: u64 = 2500;
const WEEKEND: u64 = 625;

/// A row is about this many tenths of an average five-second move high,
const TALL: u64 = 8;
/// in steps of 1, 2, 3, 5 and 10. The step that is nearest changes at these, in thousandths.
const STEPS: [(u64, u64); 4] = [(1414, 1), (2449, 2), (3873, 3), (7071, 5)];

/// Seconds to look back to for a price. The first two tell which way it goes, the others how far.
pub const LOOKS: [u64; 6] = [1, 10, 120, 300, 600, 3600];
/// How far a price may have gone since a time that nobody knows the price at, in the least
/// average moves: twice what is usual.
const UNKNOWN: [u64; 4] = [10, 15, 22, 54];

/// In hundredths. Below it a box is likely, see `Share::likely`.
const TWICE: u64 = 200;
/// The part of a least average move at which its way counts for half, and how many of them count at most.
const HALFWAY: i128 = 25;
const FURTHEST: i128 = 6;

/// What a market asks beyond the odds' own margin.
#[contract_type]
#[derive(Clone, Copy, Debug)]
pub struct Share {
    /// In thousandths of a box's chance: all of it for one that hardly ever wins, nothing for one that always does.
    /// See `margin`.
    pub more: u64,
    /// For every box alike, in ten thousandths of a sure thing. It weighs most on long shots, whose chance is known least.
    pub thin: u64,
    /// How much of `lean` counts, in hundredths.
    pub lean: u64,
    /// In thousandths of a box's chance: all of it for one that wins one time in three, and next to nothing for one that
    /// hardly ever wins or always does.
    pub near: u64,
    /// A box that would pay less than twice the stake pays so many hundredths less of that.
    pub likely: u64,
    /// Asked on top of `thin` in the first minute of an hour and a half hour, for each time that prices move harder then.
    pub jumpy: u64,
    /// The most hundredths that a box pays. `MOST` at most, or half of that for columns that start within `SOON`.
    pub most: u64,
    /// While the slow average is more than this, in millionths of the price, all boxes pay `cut` hundredths less.
    pub wild: u64,
    pub cut: u64,
    /// And so many hundredths less while the markets that the price is made from are far apart.
    pub apart: u64,
}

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
    /// Whether the markets that the price is made from are far apart.
    pub apart: bool,
}

/// How high the rows of a new column are, if a five-second move is `slow` on average: the height that the
/// column before it `had`, until that is a half too much or too little.
pub fn height(slow: u64, least: u64, had: Option<u64>) -> u64 {
    let want = (slow.saturating_mul(TALL) / 10).max(least);
    let near = |had: &u64| want <= had.saturating_mul(3) / 2 && *had <= want.saturating_mul(3) / 2;
    had.filter(near).unwrap_or_else(|| {
        let ten = 10u64.pow(want.max(1).ilog10());
        let part = (want as u128 * 1000 / ten as u128) as u64;
        let step = STEPS.iter().find(|(end, _)| part < *end);
        ten.saturating_mul(step.map_or(10, |(_, step)| *step))
            .max(least)
    })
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
pub fn multiplier(
    market: &Market,
    starts: u64,
    wait: u64,
    low: u64,
    row: u64,
    share: Share,
) -> Option<u32> {
    let pays = offer(market, starts, wait, low, row, share)?;
    let is_sold = is_near(market, low, row) && (LEAST..=most(wait, share)).contains(&pays);
    is_sold.then_some(pays as u32)
}

/// Whether a box is among the rows that are sold. A tap counts beyond them too, as the price may move away before it lands.
pub fn is_near(market: &Market, low: u64, row: u64) -> bool {
    (low / row).abs_diff(market.price / row) <= ROWS
}

/// The same for a tap that was `sold` so many milliseconds before its column: also when the box has become too likely to be
/// sold, as long as it brings more than the stake, and the most that was sold then when it has become less likely.
pub fn landing(
    market: &Market,
    starts: u64,
    wait: u64,
    sold: u64,
    low: u64,
    row: u64,
    share: Share,
) -> Option<u32> {
    let pays = offer(market, starts, wait, low, row, share)?;
    (pays > 100).then_some(pays.min(most(sold, share)) as u32)
}

/// The most that is sold for a column that starts in `wait` milliseconds.
fn most(wait: u64, share: Share) -> u64 {
    share.most.min(if wait < SOON { MOST / 2 } else { MOST })
}

/// Whether the average five-second move is more than `limit` millionths of the price.
pub fn is_wild(slow: u64, price: u64, limit: u64) -> bool {
    slow as u128 * 1_000_000 > price as u128 * limit as u128
}

fn offer(market: &Market, starts: u64, wait: u64, low: u64, row: u64, share: Share) -> Option<u64> {
    // After a gap nobody can tell which way it is going, but who sees prices elsewhere.
    if market.then[..2].contains(&None) {
        return None;
    }
    let lean = lean(market) * share.lean as i128 / 100;
    let thin = share.thin + share.jumpy * (jumps_by_clock(starts) - 100) / 100;
    let ask = |unknown: &[u64; 4]| {
        let level = level(market, starts, wait, unknown);
        let chance = chance(market, level, lean, starts, wait, low, row);
        let asked = asked(market, level, starts, chance, low, row) + thin * FINE;
        asked + asked * margin(market, starts, chance, low, row, share) / FINE / 1000
    };
    let mut most = ask(&UNKNOWN);
    // More movement makes some rows likelier and others less so: a market nobody knows may have stood still as well.
    if market.then[2..].contains(&None) {
        most = most.max(ask(&[0; 4]));
    }
    let is_wild = is_wild(market.fast.max(market.slow), market.price, share.wild);
    let cut = if is_wild { share.cut } else { 0 };
    let apart = if market.apart { share.apart } else { 0 };
    let part = 100 - cut - apart;
    // Without `thin` a box may have no chance at all.
    let pays = part * SURE / most.max(1);
    let less = if pays < TWICE { share.likely } else { 0 };
    Some(pays * (100 - less) / 100)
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
    chance * (1000 + more) / 1000 + wild * FINE
}

/// What is asked on top, in thousandths of what a square is priced at, times `FINE`: `more` of the chance that it
/// loses. More towards where the price went in the last second, as who sees another exchange first taps
/// there, and more on weekends, when fewer trades say where the price is. And `near`.
fn margin(market: &Market, starts: u64, chance: u64, low: u64, row: u64, share: Share) -> u64 {
    let (price, then) = (market.price, market.then[0].unwrap_or(market.price));
    let towards = price < low && price > then || price >= low + row && price < then;
    let usual = market.fast.max(market.slow).max(1);
    let went = towards as u64 * (price.abs_diff(then).min(usual) * 2000 / usual).min(1000);
    let more = 1000 + TOWARDS * went / 1000 + is_weekend(starts) as u64 * WEEKEND;
    let lost = SURE.saturating_sub(chance);
    let near = share.near * (chance * lost / SURE * lost / SURE) * 27 / 4;
    (share.more * more * lost / 1000 + near) / 10_000
}

/// The average move in thousandths of a hundredth of a percent of the price.
fn moves(market: &Market, level: u64) -> u64 {
    (level as u128 * 10_000_000 / market.price.max(1) as u128) as u64
}

/// The chance of a touch, in parts of `SURE`.
fn chance(
    market: &Market,
    level: u64,
    lean: i128,
    starts: u64,
    wait: u64,
    low: u64,
    row: u64,
) -> u64 {
    let kind = kind(starts);
    let spread = deviation(level, path(starts, wait) + busy(starts) * 6 / 10);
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
    let part = PATH[kind(starts)] * MINUTES[(starts / MINUTE % 60) as usize] * jumps(starts) / 100;
    crate::COLUMN * part * part / 100_000
}

fn jumps(starts: u64) -> u64 {
    let minute = starts % DAY / MINUTE;
    let mut wild = WILD.iter().filter(|_| !is_weekend(starts));
    let much = wild.find(|(first, n, _)| (*first..first + n).contains(&minute));
    much.map_or(jumps_by_clock(starts), |(_, _, much)| *much)
}

/// The same for the first minute of each hour and half hour.
fn jumps_by_clock(starts: u64) -> u64 {
    let slot = (starts % MINUTE / crate::COLUMN) as usize;
    match starts / MINUTE % 60 {
        0 => HOUR_JUMPS[slot],
        30 => HALF_JUMPS[slot],
        _ => 100,
    }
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
