//! The arena and what can be worked out in it, in whole centimetres and
//! milliseconds: the session engine has no fractions. `z` is up.

use thruput_sdk::*;

pub const SEATS: u32 = 8;
/// Half the width of a player, their height and their eyes.
pub const RADIUS: i32 = 35;
pub const TALL: i32 = 175;
pub const EYE: i32 = 162;
/// Where the head begins.
pub const NECK: i32 = 146;
/// A player walks up anything this high.
pub const STEP_UP: i32 = 46;
/// The highest a jump lifts the feet, with a little to spare.
pub const JUMP: i32 = 125;
/// Centimetres a second, a little over what a page moves at.
pub const SPEED: i32 = 640;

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
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Block {
    pub low: Point,
    pub high: Point,
}

const fn block(x: i32, y: i32, wide: i32, deep: i32, z: i32, tall: i32) -> Block {
    Block {
        low: at(x - wide / 2, y - deep / 2, z),
        high: at(x + wide / 2, y + deep / 2, z + tall),
    }
}

/// Nobody leaves the floor, which reaches this far from the middle.
pub const EDGE: i32 = 1900;

/// No jump gets anyone across a block this high, so it stops them at any height.
const WALL: i32 = 300;

/// Every half has its twin on the other side, so no start is better than another.
pub const BLOCKS: [Block; 24] = [
    // The deck in the middle, with a way up on two sides and cover on top.
    block(0, 0, 700, 700, 0, 160),
    block(0, 0, 160, 160, 160, 120),
    block(-410, 200, 120, 260, 0, 120),
    block(-530, 200, 120, 260, 0, 80),
    block(-650, 200, 120, 260, 0, 40),
    block(410, -200, 120, 260, 0, 120),
    block(530, -200, 120, 260, 0, 80),
    block(650, -200, 120, 260, 0, 40),
    // Long walls that split each side into two lanes.
    block(-600, 1000, 1000, 60, 0, 300),
    block(600, -1000, 1000, 60, 0, 300),
    block(1000, 700, 60, 900, 0, 300),
    block(-1000, -700, 60, 900, 0, 300),
    // Crates.
    block(300, 1050, 200, 200, 0, 110),
    block(-300, -1050, 200, 200, 0, 110),
    block(1450, 300, 240, 240, 0, 110),
    block(-1450, -300, 240, 240, 0, 110),
    block(1450, 300, 110, 110, 110, 110),
    block(-1450, -300, 110, 110, 110, 110),
    block(1400, -1400, 420, 140, 0, 200),
    block(-1400, 1400, 420, 140, 0, 200),
    // Low walls to duck behind on the way in.
    block(500, 550, 320, 60, 0, 100),
    block(-500, -550, 320, 60, 0, 100),
    block(1350, 1350, 140, 420, 0, 200),
    block(-1350, -1350, 140, 420, 0, 200),
];

pub const STARTS: [Point; 10] = [
    at(1700, 1700, 0),
    at(-1700, -1700, 0),
    at(1700, -1700, 0),
    at(-1700, 1700, 0),
    at(0, 1650, 0),
    at(0, -1650, 0),
    at(1700, 0, 0),
    at(-1700, 0, 0),
    at(700, 800, 0),
    at(-700, -800, 0),
];

fn overlaps(low: i32, high: i32, from: i32, to: i32) -> bool {
    low < to && from < high
}

/// How far along `ray` it enters the box, of 2^20 for its whole length, if it does before its end.
pub fn enters(from: Point, ray: Point, low: Point, high: Point) -> Option<i32> {
    let (mut first, mut last) = (0i64, 1i64 << 20);
    for (from, ray, low, high) in [
        (from.x, ray.x, low.x, high.x),
        (from.y, ray.y, low.y, high.y),
        (from.z, ray.z, low.z, high.z),
    ] {
        if ray == 0 {
            if from <= low || from >= high {
                return None;
            }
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
    BLOCKS
        .iter()
        .filter_map(|b| enters(from, ray, b.low, b.high))
        .fold(1 << 20, i32::min)
}

/// How far a shot gets before it meets a player standing at `feet`, and whether in the head.
pub fn body(from: Point, ray: Point, feet: Point) -> Option<(i32, bool)> {
    let part = |half: i32, low: i32, high: i32| {
        let low = at(feet.x - half, feet.y - half, feet.z + low);
        enters(from, ray, low, at(feet.x + half, feet.y + half, feet.z + high))
    };
    let head = part(14, NECK, TALL).map(|t| (t, true));
    let rest = part(RADIUS - 7, 0, NECK).map(|t| (t, false));
    head.into_iter().chain(rest).min_by_key(|(t, _)| *t)
}

/// The top of what is under a player's feet.
pub fn floor(p: Point) -> i32 {
    BLOCKS
        .iter()
        .filter(|b| {
            overlaps(b.low.x, b.high.x, p.x - RADIUS, p.x + RADIUS)
                && overlaps(b.low.y, b.high.y, p.y - RADIUS, p.y + RADIUS)
                && b.high.z <= p.z + STEP_UP
        })
        .map(|b| b.high.z)
        .fold(0, i32::max)
}

/// Whether a player can come from `from` to `to`: in nothing solid, and through nothing solid.
pub fn passes(from: Point, to: Point) -> bool {
    let inside = |v: i32| v.abs() <= EDGE - RADIUS;
    if !inside(to.x) || !inside(to.y) || to.z < 0 {
        return false;
    }
    let ray = at(to.x - from.x, to.y - from.y, to.z - from.z);
    // A page rounds to the centimetre, and stands right against what stops it.
    let half = RADIUS - 2;
    BLOCKS.iter().all(|b| {
        let low = at(b.low.x - half, b.low.y - half, b.low.z - TALL);
        let top = if b.high.z >= WALL { i32::MAX } else { b.high.z - STEP_UP };
        let high = at(b.high.x + half, b.high.y + half, top);
        let stands = overlaps(low.x, high.x, to.x, to.x + 1)
            && overlaps(low.y, high.y, to.y, to.y + 1)
            && overlaps(low.z, high.z, to.z, to.z + 1);
        !stands && enters(from, ray, low, high).is_none()
    })
}

pub const COST: i32 = 64;

/// What a move costs, in 64ths of a centimetre: how far it goes along the floor, or up or down if
/// that is more. Nobody jumps or falls much faster than they run.
pub fn cost(from: Point, to: Point) -> i32 {
    let square = |a: i32, b: i32| ((a - b) as i64 * (a - b) as i64) as u64;
    let flat = (square(from.x, to.x) + square(from.y, to.y)) * COST as u64 * COST as u64;
    (flat.isqrt() as i32).max((from.z - to.z).abs() * COST)
}

/// The whole part of the distance.
pub fn distance(a: Point, b: Point) -> i32 {
    let square = |a: i32, b: i32| ((a - b) as i64 * (a - b) as i64) as u64;
    (square(a.x, b.x) + square(a.y, b.y) + square(a.z, b.z)).isqrt() as i32
}
