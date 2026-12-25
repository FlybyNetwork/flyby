//! The dock and what can be worked out in it, in whole centimetres and
//! milliseconds: the session engine has no fractions. `z` is up.

use crate::dock::*;
use thruput_sdk::*;

pub const SEATS: u32 = 8;
/// Half the width of a player, and how high they are to what they walk under. Whether they crouch
/// makes no difference there: a step does not tell when in it they did.
pub const RADIUS: i32 = 30;
pub const LOW: i32 = 125;
/// A player walks up anything this high.
pub const STEP_UP: i32 = 46;
/// The highest a jump lifts the feet, with a little to spare.
pub const JUMP: i32 = 125;
/// How high above where they stood a player climbs, and from how far off.
pub const CLIMB: i32 = 250;
pub const GRASP: i32 = 100;
/// Centimetres a second, a little over what a page moves at.
pub const SPEED: i32 = 640;

/// How far a player's middle can go, and the ground's edge along x: past it is water.
const EAST_END: i32 = 8900 - RADIUS;
const WEST_END: i32 = -6250 + RADIUS;
const SIDE: i32 = 4450 - RADIUS;
/// Above everything.
const SKY: i32 = 10_000;
pub const QUAY: i32 = 6030;
/// How deep a swimmer's feet go, and from where they are as good as on the ground.
pub const BED: i32 = -400;
pub const WATER: i32 = -100;

pub const HEAD: u32 = 0;
pub const CHEST: u32 = 1;
pub const STOMACH: u32 = 2;
pub const LEG: u32 = 4;

#[contract_type]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Point {
    pub x: i32,
    pub y: i32,
    pub z: i32,
}

const fn at(x: i32, y: i32, z: i32) -> Point {
    Point { x, y, z }
}

/// Something solid, between two corners.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Block {
    pub low: Point,
    pub high: Point,
    /// Whether shots go through it.
    pub bare: bool,
}

/// Where the eyes are above the feet.
pub fn eye(crouched: bool) -> i32 {
    if crouched { 121 } else { 162 }
}

pub fn block(n: usize) -> Block {
    let packed = BOXES[n];
    let part = |from: u32, bits: u32| (packed >> from) as i32 & ((1 << bits) - 1);
    let (x, y) = (WEST + part(0, 14), NORTH + part(14, 14));
    let level = part(52, 12) as usize;
    let (low, high) = LEVELS[level];
    Block {
        low: at(x, y, low as i32),
        high: at(x + part(28, 12), y + part(40, 12), high as i32),
        bare: level >= BODY_ONLY,
    }
}

/// The columns or rows of cells that something between `low` and `high` is in.
fn cells(low: i32, high: i32, corner: i32, count: i32) -> core::ops::Range<i32> {
    ((low - corner) >> CELL).max(0)..(((high - 1 - corner) >> CELL) + 1).min(count)
}

/// The blocks in a cell, by number.
fn within(column: i32, row: i32) -> impl Iterator<Item = usize> {
    let cell = (row * WIDE + column) as usize;
    let own = HOME[cell] as usize..HOME[cell + 1] as usize;
    let others = &OTHERS[REACH[cell] as usize..REACH[cell + 1] as usize];
    own.chain(others.iter().map(|n| *n as usize))
}

/// The blocks in the cells round a way, seen from above and `half` wider on each side. Some come more than once.
fn near(from: Point, to: Point, half: i32) -> impl Iterator<Item = Block> {
    let columns = cells(from.x.min(to.x) - half, from.x.max(to.x) + half, WEST, WIDE);
    let rows = cells(from.y.min(to.y) - half, from.y.max(to.y) + half, NORTH, DEEP);
    rows.flat_map(move |row| columns.clone().flat_map(move |column| within(column, row)))
        .map(block)
}

fn overlaps(low: i32, high: i32, from: i32, to: i32) -> bool {
    low < to && from < high
}

/// Whether the way is nowhere wholly to one side of the box, which most are.
fn meets(from: Point, ray: Point, low: Point, high: Point) -> bool {
    let along = |from: i32, ray: i32, low: i32, high: i32| from.max(from + ray) > low && from.min(from + ray) < high;
    along(from.x, ray.x, low.x, high.x) && along(from.y, ray.y, low.y, high.y) && along(from.z, ray.z, low.z, high.z)
}

/// How far along `ray` it enters the box, of 2^20 for its whole length, if it does before its end.
pub fn enters(from: Point, ray: Point, low: Point, high: Point) -> Option<i32> {
    if !meets(from, ray, low, high) {
        return None;
    }
    let (mut first, mut last) = (0i64, 1i64 << 20);
    for (from, ray, low, high) in [
        (from.x, ray.x, low.x, high.x),
        (from.y, ray.y, low.y, high.y),
        (from.z, ray.z, low.z, high.z),
    ] {
        if ray == 0 {
            continue;
        }
        let along = |edge: i32| (((edge - from) as i64) << 20) / ray as i64;
        let (a, b) = (along(low), along(high));
        first = first.max(a.min(b));
        last = last.min(a.max(b));
        if first >= last {
            return None;
        }
    }
    Some(first as i32)
}

/// How far a shot gets before something solid, of 2^20.
pub fn wall(from: Point, ray: Point) -> i32 {
    let to = at(from.x + ray.x, from.y + ray.y, from.z + ray.z);
    let (west, east) = (from.x.min(to.x), from.x.max(to.x));
    let columns = cells(west, east + 1, WEST, WIDE);
    let mut end = 1 << 20;
    for i in 0..columns.len() as i32 {
        // From the shooter on, so that what is behind the first wall is not looked at.
        let column = if ray.x < 0 { columns.end - 1 - i } else { columns.start + i };
        let left = WEST + (column << CELL);
        let (first, last) = (left.max(west), (left + (1 << CELL)).min(east));
        let y = |x: i32| from.y + ray.y * (x - from.x) / ray.x;
        let (a, b) = if ray.x == 0 { (from.y, to.y) } else { (y(first), y(last)) };
        for row in cells(a.min(b) - 1, a.max(b) + 2, NORTH, DEEP) {
            end = within(column, row)
                .map(block)
                .filter(|b| !b.bare)
                .filter_map(|b| enters(from, ray, b.low, b.high))
                .fold(end, i32::min);
        }
        let stops = from.x + part(ray.x, end);
        if end < 1 << 20 && (first + 1..last).contains(&stops) {
            break;
        }
    }
    end
}

/// How far a ray gets along one axis in `t` of 2^20.
pub fn part(ray: i32, t: i32) -> i32 {
    ((ray as i64 * t as i64) >> 20) as i32
}

/// How far a shot gets before it meets a player standing at `feet`, and where it hits them.
pub fn body(from: Point, ray: Point, feet: Point, crouched: bool) -> Option<(i32, u32)> {
    let [knee, waist, neck, tall] = if crouched { [45, 65, 95, 125] } else { [90, 115, 150, 180] };
    let enter = |half: i32, low: i32, high: i32| {
        let low = at(feet.x - half, feet.y - half, feet.z + low);
        enters(from, ray, low, at(feet.x + half, feet.y + half, feet.z + high))
    };
    // A centimetre into the neck, or a level shot would pass between the two.
    let head = enter(13, neck - 1, tall).map(|t| (t, HEAD));
    let rest = enter(25, 0, neck).map(|t| {
        let high = from.z + part(ray.z, t) - feet.z;
        let zone = if high >= waist { CHEST } else if high >= knee { STOMACH } else { LEG };
        (t, zone)
    });
    head.into_iter().chain(rest).min_by_key(|(t, _)| *t)
}

/// 0.97^(2^n / 952.5) for each n, of 2^30: what is left of a shot after so many centimetres.
const FADES: [u64; 16] = [
    1073707488, 1073673154, 1073604488, 1073467169, 1073192584, 1072643624, 1071546548, 1069355760,
    1064987613, 1056304775, 1039150896, 1005674325, 941921815, 826284946, 635857519, 376547486,
];

/// What a shot takes that hits someone this many centimetres away.
pub fn damage(zone: u32, far: i32) -> u32 {
    let whole = match zone {
        HEAD => 132,
        CHEST => 33,
        STOMACH => 41,
        _ => 25,
    };
    let bits = (0..FADES.len()).filter(|n| far >> n & 1 == 1);
    let left = bits.fold(1 << 30, |left, n| (left * FADES[n] + (1 << 29)) >> 30);
    ((whole * left + (1 << 29)) >> 30) as u32
}

/// The top of what is under a player's feet.
pub fn floor(p: Point) -> i32 {
    near(p, p, RADIUS)
        .filter(|b| b.high.z <= p.z + STEP_UP && beside(p, b, RADIUS))
        .map(|b| b.high.z)
        .fold(if p.x <= QUAY { 0 } else { BED }, i32::max)
}

fn beside(p: Point, b: &Block, half: i32) -> bool {
    overlaps(b.low.x, b.high.x, p.x - half, p.x + half) && overlaps(b.low.y, b.high.y, p.y - half, p.y + half)
}

/// Where whoever falls here comes to rest: water carries them.
pub fn rest(p: Point) -> i32 {
    floor(p).max(if p.x <= QUAY { 0 } else { WATER })
}

/// The highest top within reach of a player who climbs there from where they `stood`.
pub fn ledge(p: Point, stood: i32) -> Option<i32> {
    near(p, p, RADIUS + GRASP)
        .filter(|b| b.high.z <= stood + CLIMB && beside(p, b, RADIUS + GRASP))
        .map(|b| b.high.z)
        .max()
}

/// How far below a jump's height gravity has a player who has been off the ground for so long, at the least.
pub fn sunk(ms: u64) -> i32 {
    let late = ms.saturating_sub(900).min(4000) as i32;
    late * late / 1312
}

/// Whether a player may be there at all, whatever is solid.
pub fn inside(p: Point) -> bool {
    let bottom = if p.x <= QUAY { 0 } else { BED };
    (WEST_END..=EAST_END).contains(&p.x) && (-SIDE..=SIDE).contains(&p.y) && (bottom..=SKY).contains(&p.z)
}

/// Whether a player can come from `from` to `to`: in nothing solid, and through nothing solid. Both are `inside`.
pub fn passes(from: Point, to: Point) -> bool {
    let ray = at(to.x - from.x, to.y - from.y, to.z - from.z);
    // A page rounds to the centimetre, and stands right against what stops it.
    let half = RADIUS - 2;
    near(from, to, half).all(|b| {
        let low = at(b.low.x - half, b.low.y - half, b.low.z - LOW);
        let high = at(b.high.x + half, b.high.y + half, b.high.z - STEP_UP);
        let stands = overlaps(low.x, high.x, to.x, to.x + 1)
            && overlaps(low.y, high.y, to.y, to.y + 1)
            && overlaps(low.z, high.z, to.z, to.z + 1);
        !stands && enters(from, ray, low, high).is_none()
    })
}

pub const COST: i32 = 64;

/// What a move costs, in 64ths of a centimetre: how far it goes along the floor, or up if that is
/// more. Nobody jumps much faster than they run, but falling is up to four times as fast.
pub fn cost(from: Point, to: Point) -> i32 {
    let square = |a: i32, b: i32| ((a - b) as i64 * (a - b) as i64) as u64;
    let flat = (square(from.x, to.x) + square(from.y, to.y)) * COST as u64 * COST as u64;
    let up = to.z - from.z;
    (flat.isqrt() as i32).max(if up > 0 { up * COST } else { -up * COST / 4 })
}

/// The square of the distance.
pub fn apart(a: Point, b: Point) -> i32 {
    let square = |a: i32, b: i32| (a - b) * (a - b);
    square(a.x, b.x) + square(a.y, b.y) + square(a.z, b.z)
}

/// The whole part of a ray's length.
pub fn length(ray: Point) -> i32 {
    apart(ray, Point::default()).isqrt()
}
