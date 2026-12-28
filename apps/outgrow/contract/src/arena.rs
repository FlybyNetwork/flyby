//! The rules of the arena, free of storage, tokens and callers. `src/rules.ts` has the same ones for the page.
//!
//! Lengths are in 16ths of a unit from the arena's middle, times in milliseconds, money in the token's smallest unit.
//! Money only ever moves here, from one place to another: what comes in is `enter`'s, what goes out is in an `Out`.

use alloc::vec::Vec;
use thruput_sdk::*;

pub const SEATS: usize = 16;
/// The most pieces a player can be in.
pub const PIECES: usize = 8;
pub const STAKE: u64 = 50_000_000;
/// Of each stake, what is scattered as dots.
pub const SCATTER: u64 = STAKE / 5;

/// From the middle of the arena, a hexagon, to each of its sides.
pub const ARENA: i32 = 1500 * 16;
/// The radius of a stake.
pub const RADIUS: i32 = 48 * 16;
/// How far a stake goes in a second. Four times the size is half as fast.
pub const SPEED: i32 = 340 * 16;
/// A pointer nearer than this slows a piece down.
const NEAR: i32 = 60 * 16;
/// The farthest that a player can point.
pub const FAR: i32 = 2000 * 16;

/// Nobody can eat whoever just came, nor be eaten by them, until they split, shoot or want to leave.
pub const SAFE_MS: u32 = 20_000;
/// How many places are looked at for them.
const PLACES: usize = 24;
/// From the wish to leave to the money.
pub const LEAVE_MS: u32 = 3000;
/// Whoever is silent for this long is taken to want to leave.
pub const SILENT_MS: u64 = 12_000;

pub const LUNGE_MS: u32 = 450;
const LUNGE: i32 = 200 * 16;
/// How long pieces stay apart, and how much longer for each stake in them.
pub const APART_MS: u32 = 8000;
/// No piece is smaller than this after a split or a shot.
pub const LEAST: u64 = STAKE / 4;

pub const SHOT: u64 = STAKE / 25;
pub const FLIGHT_MS: u32 = 400;
const FLIGHT: i32 = 300 * 16;
/// So many can be in the air. A shot that finds no room is not fired.
pub const SHOTS: usize = 40;

pub const VIRUS: i32 = 80 * 16;
/// So many are there on their own, and so many at most.
pub const VIRUSES: usize = 10;
pub const MOST_VIRUSES: usize = 14;
/// Shots that make a virus send out a new one.
pub const HITS: u32 = 5;
const THROW: i32 = 500 * 16;

/// Room for dots, and how many the arena fills up to from what lies in its pool.
pub const DOTS: usize = 192;
pub const STREWN: usize = 150;
pub const DOT: u64 = STAKE / 125;

/// A piece with more than this many stakes leaks a share of what is above, twice a second.
pub const LEAK_FROM: u64 = 2 * STAKE;
pub const LEAK_MS: u32 = 500;
pub const LEAK: u64 = 20;
/// As often, every piece loses such a part of what it has above the least, and that comes up elsewhere as dots.
pub const FADE: u64 = 200;

#[contract_type]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Spot {
    pub x: i32,
    pub y: i32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Piece {
    /// Eight for each seat.
    pub id: u32,
    pub at: Spot,
    pub worth: u64,
    /// How far the lunge that it is in goes in all, and the time it has left.
    pub lunge: Spot,
    pub lunges: u32,
    /// Until it can join its others.
    pub apart: u32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Virus {
    pub at: Spot,
    /// What was shot into it, and how often.
    pub worth: u64,
    pub hits: u32,
    pub lunge: Spot,
    pub lunges: u32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Shot {
    pub from: Spot,
    pub way: Spot,
    pub worth: u64,
    pub left: u32,
}

/// A dot without worth is an empty place.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Dot {
    pub at: Spot,
    pub worth: u32,
}

/// What a player wants, as they last said.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Wish {
    /// Where they point, from the middle of their pieces.
    pub aim: Spot,
    /// How often they split and shot in this life.
    pub splits: u32,
    pub shots: u32,
    pub leaves: bool,
    /// Taken out like one who leaves, but nobody may eat a newcomer for it.
    pub is_silent: bool,
}

/// What the arena remembers of whoever sits in a seat.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Life {
    pub splits: u32,
    pub shots: u32,
    pub safe: u32,
    /// Milliseconds since they wanted to leave, or none if they do not.
    pub leaving: Option<u32>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Arena {
    pub random: u64,
    /// Money that lies nowhere yet: it becomes dots.
    pub pool: u64,
    pub leak: u32,
    pub lives: Vec<Life>,
    pub pieces: Vec<Piece>,
    pub viruses: Vec<Virus>,
    pub shots: Vec<Shot>,
}

#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Why {
    Eaten = 0,
    Left = 1,
    /// The round was over.
    Over = 2,
    /// Their stake had waited for a round, and is back.
    Back = 3,
}

/// Somebody who is out, and what is theirs.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Out {
    pub seat: u32,
    pub why: Why,
    pub by: u32,
    /// What they get or, if they were eaten, what they lost in that step.
    pub worth: u64,
}

/// The dots, and which of them changed.
pub struct Ground {
    pub dots: Vec<Dot>,
    pub changed: Vec<bool>,
}

impl Ground {
    pub fn new(dots: Vec<Dot>) -> Self {
        let changed = alloc::vec![false; dots.len()];
        Ground { dots, changed }
    }

    fn set(&mut self, n: usize, dot: Dot) {
        self.dots[n] = dot;
        self.changed[n] = true;
    }

    fn free(&self) -> Option<usize> {
        self.dots.iter().position(|dot| dot.worth == 0)
    }
}

pub fn root(n: u64) -> i32 {
    n.isqrt() as i32
}

pub fn radius(worth: u64) -> i32 {
    root(worth / 1000 * (RADIUS as u64 * RADIUS as u64) / (STAKE / 1000))
}

/// How far a piece of this radius goes in a second.
pub fn speed(radius: i32) -> i32 {
    root(SPEED as u64 * SPEED as u64 * RADIUS as u64 / radius.max(1) as u64)
}

fn square(a: Spot, b: Spot) -> i64 {
    let (x, y) = ((a.x - b.x) as i64, (a.y - b.y) as i64);
    x * x + y * y
}

fn length(way: Spot) -> i32 {
    root(square(way, Spot::default()) as u64)
}

/// `way` made as long as `long`.
pub fn along(way: Spot, long: i32) -> Spot {
    let whole = length(way).max(1) as i64;
    let part = |v: i32| (v as i64 * long as i64 / whole) as i32;
    Spot { x: part(way.x), y: part(way.y) }
}

fn plus(a: Spot, b: Spot) -> Spot {
    Spot { x: a.x + b.x, y: a.y + b.y }
}

/// How much of a lunge of `whole` milliseconds is done between two times before its end. It slows down evenly.
fn lunged(way: Spot, whole: u32, before: u32, after: u32) -> Spot {
    let (whole, before, after) = (whole as i64, before as i64, after as i64);
    let part = |v: i32| (v as i64 * (before * before - after * after) / (whole * whole)) as i32;
    Spot { x: part(way.x), y: part(way.y) }
}

/// The nearest place that is no farther than `side` from the middle towards any side of the hexagon.
pub fn inside(mut at: Spot, side: i32) -> Spot {
    // Its three directions, of 1024: up, and 30 degrees above and below the right.
    for (x, y) in [(0, 1024), (887, 512), (887, -512)] {
        let out = (at.x * x + at.y * y) / 1024;
        let over = out - out.clamp(-side, side);
        if over != 0 {
            at.x -= over * x / 1024;
            at.y -= over * y / 1024;
        }
    }
    at
}

/// Eight ways out from a middle, of 1024.
const ROUND: [(i32, i32); 8] = [
    (1024, 0), (724, 724), (0, 1024), (-724, 724), (-1024, 0), (-724, -724), (0, -1024), (724, -724),
];

/// Whether something of radius `a` that is big enough covers most of something of radius `b`.
fn covers(a: i32, b: i32, square: i64) -> bool {
    let reach = (a - b * 3 / 10) as i64;
    reach > 0 && square < reach * reach
}

/// Whether one piece is so much bigger that it can eat the other: by a quarter.
pub fn beats(a: u64, b: u64) -> bool {
    a * 4 >= b * 5
}

pub fn seat(piece: &Piece) -> usize {
    piece.id as usize / PIECES
}

impl Arena {
    pub fn new(random: u64) -> Self {
        let lives = alloc::vec![Life::default(); SEATS];
        let mut arena = Arena { random: random | 1, lives, ..Arena::default() };
        for _ in 0..VIRUSES {
            arena.add_virus();
        }
        arena
    }

    /// A number below `most`.
    pub fn roll(&mut self, most: u32) -> u32 {
        self.random ^= self.random << 13;
        self.random ^= self.random >> 7;
        self.random ^= self.random << 17;
        // The high bits; the low ones repeat too soon.
        ((self.random >> 32) % most as u64) as u32
    }

    /// Anywhere in the hexagon as far as `side`.
    fn anywhere(&mut self, side: i32) -> Spot {
        // Its corners are farther out than its sides, by 2 / √3.
        let wide = side * 1182 / 1024;
        loop {
            let x = self.roll(2 * wide as u32) as i32 - wide;
            let y = self.roll(2 * side as u32) as i32 - side;
            let at = Spot { x, y };
            if inside(at, side) == at {
                return at;
            }
        }
    }

    /// The best of a few places: as far as can be from everyone.
    fn apart(&mut self, side: i32) -> Spot {
        let mut best = (Spot::default(), i64::MIN);
        for _ in 0..6 {
            let at = self.anywhere(side);
            let near = self.pieces.iter().map(|p| square(p.at, at)).min().unwrap_or(0);
            if near > best.1 {
                best = (at, near);
            }
        }
        best.0
    }

    /// The best of a few places for somebody new: as far as can be from everyone who could eat them.
    fn quiet(&mut self, side: i32) -> Spot {
        let mut best = (Spot::default(), i32::MIN);
        for _ in 0..PLACES {
            let at = self.anywhere(side);
            let big = self.pieces.iter().filter(|p| p.worth >= STAKE);
            // Whoever is bigger reaches farther, and splits farther still.
            let near = big.map(|p| root(square(p.at, at) as u64) - 2 * radius(p.worth)).min().unwrap_or(i32::MAX);
            if near > best.1 {
                best = (at, near);
            }
        }
        best.0
    }

    fn add_virus(&mut self) {
        let at = self.apart(ARENA * 7 / 8);
        self.viruses.push(Virus { at, ..Virus::default() });
    }

    /// All the money there is, but for the dots.
    pub fn money(&self) -> u64 {
        let pieces = self.pieces.iter().map(|p| p.worth);
        let viruses = self.viruses.iter().map(|v| v.worth);
        pieces.chain(viruses).chain(self.shots.iter().map(|s| s.worth)).sum::<u64>() + self.pool
    }

    /// What everyone in the arena is worth, by seat.
    pub fn worths(&self) -> [u64; SEATS] {
        let mut worths = [0; SEATS];
        for piece in &self.pieces {
            worths[seat(piece)] += piece.worth;
        }
        worths
    }

    /// Puts a stake into the arena.
    pub fn enter(&mut self, seat: usize, side: i32) {
        let at = self.quiet(side * 7 / 8);
        self.pool += SCATTER;
        self.lives[seat] = Life { safe: SAFE_MS, ..Life::default() };
        self.pieces.push(Piece { id: (seat * PIECES) as u32, at, worth: STAKE - SCATTER, ..Piece::default() });
    }

    fn drop(&mut self, ground: &mut Ground, at: Spot, worth: u64) {
        let fits = u32::try_from(worth).ok().filter(|worth| *worth > 0);
        match (ground.free(), fits) {
            (Some(n), Some(worth)) => ground.set(n, Dot { at, worth }),
            _ => self.pool += worth,
        }
    }

    fn count(&self, of: usize) -> usize {
        self.pieces.iter().filter(|p| seat(p) == of).count()
    }

    fn free_id(&self, seat: usize) -> u32 {
        let first = (seat * PIECES) as u32;
        let is_free = |id: &u32| self.pieces.iter().all(|p| p.id != *id);
        (first..first + PIECES as u32).find(is_free).unwrap_or(first)
    }

    /// Sends `worth` of a piece off as one of its own.
    fn part(&mut self, n: usize, worth: u64, way: Spot) {
        let id = self.free_id(seat(&self.pieces[n]));
        let piece = &mut self.pieces[n];
        let apart = APART_MS + (piece.worth * 1000 / STAKE).min(50_000) as u32;
        piece.worth -= worth;
        piece.apart = apart;
        let at = piece.at;
        self.pieces.push(Piece { id, at, worth, lunge: way, lunges: LUNGE_MS, apart });
    }

    fn split(&mut self, of: usize, target: Spot) {
        let mut count = self.count(of);
        for n in 0..self.pieces.len() {
            let piece = self.pieces[n];
            if seat(&piece) != of || piece.worth < 2 * LEAST || count >= PIECES {
                continue;
            }
            let way = Spot { x: target.x - piece.at.x, y: target.y - piece.at.y };
            let far = LUNGE + radius(piece.worth);
            self.part(n, piece.worth / 2, along(way, far));
            count += 1;
        }
    }

    fn shoot(&mut self, of: usize, target: Spot) {
        for n in 0..self.pieces.len() {
            let piece = self.pieces[n];
            if seat(&piece) != of || piece.worth < LEAST + SHOT || self.shots.len() >= SHOTS {
                continue;
            }
            let way = Spot { x: target.x - piece.at.x, y: target.y - piece.at.y };
            let from = plus(piece.at, along(way, radius(piece.worth)));
            self.pieces[n].worth -= SHOT;
            self.shots.push(Shot { from, way: along(way, FLIGHT), worth: SHOT, left: FLIGHT_MS });
        }
    }

    /// Where the middle of each player's pieces is, the bigger ones counting for more.
    pub fn middles(&self) -> [Spot; SEATS] {
        let mut sums = [(0i64, 0i64, 0i64); SEATS];
        for p in &self.pieces {
            // Small enough for the sum, and never nothing.
            let weight = (p.worth / 1000) as i64 + 1;
            let sum = &mut sums[seat(p)];
            *sum = (sum.0 + p.at.x as i64 * weight, sum.1 + p.at.y as i64 * weight, sum.2 + weight);
        }
        sums.map(|(x, y, all)| Spot { x: (x / all.max(1)) as i32, y: (y / all.max(1)) as i32 })
    }

    /// Lets `ms` go by. `wishes` are by seat, and `side` is how far the arena reaches now.
    pub fn step(&mut self, ground: &mut Ground, wishes: &[Wish; SEATS], ms: u32, side: i32) -> Vec<Out> {
        let middles = self.middles();
        let targets: [Spot; SEATS] = core::array::from_fn(|n| plus(middles[n], wishes[n].aim));
        for n in 0..SEATS {
            let (wish, life) = (wishes[n], self.lives[n]);
            // One of each in a step, and the next in the next.
            let (splits, shots) = (wish.splits.min(life.splits + 1), wish.shots.min(life.shots + 1));
            if life.splits < splits {
                self.split(n, targets[n]);
            }
            if life.shots < shots {
                self.shoot(n, targets[n]);
            }
            let acts = life.splits < splits || life.shots < shots || wish.leaves;
            let safe = if acts { 0 } else { life.safe.saturating_sub(ms) };
            let leaving = (wish.leaves || wish.is_silent).then(|| life.leaving.map_or(0, |since| since + ms));
            self.lives[n] = Life { splits, shots, safe, leaving };
        }
        self.go(&targets, ms, side);
        let mut radii: Vec<i32> = self.pieces.iter().map(|p| radius(p.worth)).collect();
        self.push(&mut radii, side);
        let mut outs = self.eat(&radii);
        self.fly(ground, ms, side);
        self.burst(ground);
        self.graze(ground);
        self.leak(ground, ms);
        outs.extend(self.leave());
        self.strew(ground, side);
        outs
    }

    fn go(&mut self, targets: &[Spot; SEATS], ms: u32, side: i32) {
        for p in &mut self.pieces {
            let (radius, target) = (radius(p.worth), targets[seat(p)]);
            let way = Spot { x: target.x - p.at.x, y: target.y - p.at.y };
            let far = length(way);
            let most = speed(radius) * ms as i32 / 1000;
            let step = if far < NEAR { most * far / NEAR } else { most };
            let mut at = plus(p.at, along(way, step));
            if p.lunges > 0 {
                let after = p.lunges.saturating_sub(ms);
                at = plus(at, lunged(p.lunge, LUNGE_MS, p.lunges, after));
                p.lunges = after;
            }
            p.apart = p.apart.saturating_sub(ms);
            p.at = inside(at, (side - radius).max(side / 4));
        }
    }

    /// Pieces of one player join once they can, and until then push each other away.
    fn push(&mut self, radii: &mut Vec<i32>, side: i32) {
        let mut a = 0;
        while a < self.pieces.len() {
            let mut b = a + 1;
            while b < self.pieces.len() {
                let (one, other) = (self.pieces[a], self.pieces[b]);
                if seat(&one) != seat(&other) {
                    b += 1;
                    continue;
                }
                let (far, touch) = (square(one.at, other.at), radii[a] + radii[b]);
                if far >= touch as i64 * touch as i64 {
                    b += 1;
                    continue;
                }
                if one.apart == 0 && other.apart == 0 {
                    let reach = radii[a].max(radii[b]) as i64;
                    if far < reach * reach {
                        let big = if one.worth >= other.worth { one } else { other };
                        self.pieces[a] = Piece { worth: one.worth + other.worth, ..big };
                        radii[a] = radius(self.pieces[a].worth);
                        self.pieces.swap_remove(b);
                        radii.swap_remove(b);
                        continue;
                    }
                } else if one.lunges == 0 && other.lunges == 0 {
                    let mut way = Spot { x: other.at.x - one.at.x, y: other.at.y - one.at.y };
                    if way == Spot::default() {
                        way.x = 1;
                    }
                    let shift = along(way, (touch - root(far as u64)) / 2);
                    let (one, other) = (plus(one.at, Spot { x: -shift.x, y: -shift.y }), plus(other.at, shift));
                    self.pieces[a].at = inside(one, (side - radii[a]).max(side / 4));
                    self.pieces[b].at = inside(other, (side - radii[b]).max(side / 4));
                }
                b += 1;
            }
            a += 1;
        }
    }

    fn eat(&mut self, radii: &[i32]) -> Vec<Out> {
        let mut outs = Vec::new();
        let mut lost = [0; SEATS];
        // The biggest first, so that of a chain the end gets it all.
        let mut order: Vec<usize> = (0..self.pieces.len()).collect();
        order.sort_unstable_by_key(|n| (core::cmp::Reverse(self.pieces[*n].worth), *n));
        for (i, &a) in order.iter().enumerate() {
            let one = self.pieces[a];
            if one.worth == 0 || self.lives[seat(&one)].safe > 0 {
                continue;
            }
            for &b in &order[i + 1..] {
                let other = self.pieces[b];
                let is_prey = other.worth > 0 && seat(&other) != seat(&one) && self.lives[seat(&other)].safe == 0;
                if !is_prey || (one.at.x - other.at.x).abs() > radii[a] || !beats(one.worth, other.worth) {
                    continue;
                }
                if !covers(radii[a], radii[b], square(one.at, other.at)) {
                    continue;
                }
                self.pieces[a].worth += other.worth;
                self.pieces[b].worth = 0;
                let of = seat(&other);
                lost[of] += other.worth;
                if !self.pieces.iter().any(|p| p.worth > 0 && seat(p) == of) {
                    outs.push(Out { seat: of as u32, why: Why::Eaten, by: seat(&one) as u32, worth: lost[of] });
                }
            }
        }
        self.pieces.retain(|p| p.worth > 0);
        outs
    }

    /// Shots fly, into a virus or to the ground, and viruses that were sent out go their way.
    fn fly(&mut self, ground: &mut Ground, ms: u32, side: i32) {
        for v in &mut self.viruses {
            if v.lunges > 0 {
                let after = v.lunges.saturating_sub(ms);
                v.at = inside(plus(v.at, lunged(v.lunge, LUNGE_MS, v.lunges, after)), side - VIRUS);
                v.lunges = after;
            }
        }
        for mut shot in core::mem::take(&mut self.shots) {
            shot.left = shot.left.saturating_sub(ms);
            let at = plus(shot.from, lunged(shot.way, FLIGHT_MS, FLIGHT_MS, shot.left));
            let hit = self.viruses.iter().position(|v| square(v.at, at) < VIRUS as i64 * VIRUS as i64);
            if let Some(n) = hit {
                let is_full = self.viruses.len() >= MOST_VIRUSES;
                let virus = &mut self.viruses[n];
                virus.worth += shot.worth;
                virus.hits += 1;
                if virus.hits >= HITS && !is_full {
                    // What was shot in goes along.
                    let new = Virus { at: virus.at, worth: virus.worth, hits: 0, lunge: along(shot.way, THROW), lunges: LUNGE_MS };
                    *virus = Virus { at: virus.at, ..Virus::default() };
                    self.viruses.push(new);
                }
            } else if shot.left > 0 {
                self.shots.push(shot);
            } else {
                self.drop(ground, inside(at, side), shot.worth);
            }
        }
    }

    /// A piece that is clearly bigger than a virus and covers it falls apart, into pieces that many can eat.
    fn burst(&mut self, ground: &mut Ground) {
        for n in 0..self.pieces.len() {
            let piece = self.pieces[n];
            let radius = radius(piece.worth);
            if radius * 10 < VIRUS * 11 {
                continue;
            }
            let Some(v) = self.viruses.iter().position(|v| covers(radius, VIRUS, square(v.at, piece.at))) else {
                continue;
            };
            let virus = self.viruses.swap_remove(v);
            let of = seat(&piece);
            let more = (PIECES - self.count(of)) as u64;
            for i in 0..more {
                let (x, y) = ROUND[(i as usize * 8 / more as usize + n) % 8];
                let far = LUNGE + radius;
                self.part(n, piece.worth / (more + 1), Spot { x: x * far / 1024, y: y * far / 1024 });
            }
            self.drop(ground, virus.at, virus.worth);
        }
        while self.viruses.len() < VIRUSES {
            self.add_virus();
        }
    }

    fn graze(&mut self, ground: &mut Ground) {
        for p in &mut self.pieces {
            let reach = radius(p.worth);
            let (left, right, top, bottom) = (p.at.x - reach, p.at.x + reach, p.at.y - reach, p.at.y + reach);
            for n in 0..ground.dots.len() {
                let Dot { at, worth } = ground.dots[n];
                if worth == 0 || at.x < left || at.x > right || at.y < top || at.y > bottom {
                    continue;
                }
                if square(at, p.at) < reach as i64 * reach as i64 {
                    p.worth += worth as u64;
                    ground.set(n, Dot::default());
                }
            }
        }
    }

    fn leak(&mut self, ground: &mut Ground, ms: u32) {
        self.leak += ms;
        if self.leak < LEAK_MS {
            return;
        }
        self.leak = 0;
        for n in 0..self.pieces.len() {
            let faded = self.pieces[n].worth.saturating_sub(LEAST) / FADE;
            self.pieces[n].worth -= faded;
            self.pool += faded;
            let piece = self.pieces[n];
            let lost = piece.worth.saturating_sub(LEAK_FROM) / LEAK;
            if lost < DOT / 10 {
                continue;
            }
            self.pieces[n].worth -= lost;
            let far = radius(piece.worth) * 9 / 8;
            let (x, y) = ROUND[self.roll(8) as usize];
            let at = inside(plus(piece.at, Spot { x: x * far / 1024, y: y * far / 1024 }), ARENA);
            self.drop(ground, at, lost);
        }
    }

    fn leave(&mut self) -> Vec<Out> {
        let mut outs = Vec::new();
        for n in 0..SEATS {
            if self.lives[n].leaving.is_some_and(|since| since >= LEAVE_MS) {
                outs.extend(self.take(n, Why::Left));
            }
        }
        outs
    }

    /// Takes all pieces of a player out.
    pub fn take(&mut self, of: usize, why: Why) -> Option<Out> {
        let worth = self.worths()[of];
        self.pieces.retain(|p| seat(p) != of);
        self.lives[of] = Life::default();
        (worth > 0).then_some(Out { seat: of as u32, why, by: 0, worth })
    }

    /// Turns a little of what is in the pool into a dot.
    fn strew(&mut self, ground: &mut Ground, side: i32) {
        if self.pool < DOT || ground.dots.iter().filter(|d| d.worth > 0).count() >= STREWN {
            return;
        }
        let Some(n) = ground.free() else { return };
        let worth = (self.pool / 50).clamp(DOT, 5 * DOT);
        self.pool -= worth;
        let at = self.anywhere(side);
        ground.set(n, Dot { at, worth: worth as u32 });
    }

    /// Ends a round: everyone is out with what they are worth, and all that lies about goes back to the pool.
    pub fn finish(&mut self, ground: &mut Ground) -> Vec<Out> {
        let outs = (0..SEATS).filter_map(|n| self.take(n, Why::Over)).collect();
        for n in 0..ground.dots.len() {
            self.pool += ground.dots[n].worth as u64;
            ground.set(n, Dot::default());
        }
        self.pool += self.shots.iter().map(|s| s.worth).sum::<u64>() + self.viruses.iter().map(|v| v.worth).sum::<u64>();
        self.shots.clear();
        self.viruses.clear();
        while self.viruses.len() < VIRUSES {
            self.add_virus();
        }
        outs
    }
}

/// Reads whole numbers one after another. A call's memory is never freed, so the arena is kept as bytes, and read once.
struct Reader<'a>(&'a [u8]);

impl Reader<'_> {
    fn next<const N: usize>(&mut self) -> [u8; N] {
        let (first, rest) = self.0.split_first_chunk().or_throw(Broken::Arena);
        self.0 = rest;
        *first
    }

    fn byte(&mut self) -> u8 {
        self.next::<1>()[0]
    }

    fn short(&mut self) -> u32 {
        u16::from_be_bytes(self.next()) as u32
    }

    fn long(&mut self) -> u64 {
        u64::from_be_bytes(self.next())
    }

    fn spot(&mut self) -> Spot {
        let mut part = || i16::from_be_bytes(self.next()) as i32;
        Spot { x: part(), y: part() }
    }

    fn list<T>(&mut self, most: usize, read: impl Fn(&mut Self) -> T) -> Vec<T> {
        let count = self.byte() as usize;
        // With room for more, as a list that grows leaves its old place behind.
        let mut list = Vec::with_capacity(count.max(most));
        list.extend((0..count).map(|_| read(self)));
        list
    }
}

#[contract_exception]
pub enum Broken {
    Arena = 100,
}

pub fn put_spot(bytes: &mut Vec<u8>, at: Spot) {
    bytes.extend_from_slice(&(at.x as i16).to_be_bytes());
    bytes.extend_from_slice(&(at.y as i16).to_be_bytes());
}

fn put_short(bytes: &mut Vec<u8>, n: u32) {
    bytes.extend_from_slice(&(n.min(u16::MAX as u32) as u16).to_be_bytes());
}

impl Arena {
    pub fn decode(bytes: &[u8]) -> Self {
        let mut r = Reader(bytes);
        Arena {
            random: r.long(),
            pool: r.long(),
            leak: r.short(),
            lives: r.list(SEATS, |r| Life {
                splits: u32::from_be_bytes(r.next()),
                shots: u32::from_be_bytes(r.next()),
                safe: r.short(),
                leaving: Some(r.short()).filter(|ms| *ms != u16::MAX as u32),
            }),
            pieces: r.list(SEATS * PIECES, |r| Piece {
                id: r.byte() as u32,
                at: r.spot(),
                worth: r.long(),
                lunge: r.spot(),
                lunges: r.short(),
                apart: r.short(),
            }),
            viruses: r.list(MOST_VIRUSES + 1, |r| Virus {
                at: r.spot(),
                worth: r.long(),
                hits: r.byte() as u32,
                lunge: r.spot(),
                lunges: r.short(),
            }),
            shots: r.list(SHOTS, |r| Shot { from: r.spot(), way: r.spot(), worth: r.long(), left: r.short() }),
        }
    }

    pub fn encode(&self) -> Vec<u8> {
        let (lives, pieces) = (self.lives.len() * 12, self.pieces.len() * 21);
        let mut bytes = Vec::with_capacity(22 + lives + pieces + self.viruses.len() * 19 + self.shots.len() * 18);
        let b = &mut bytes;
        b.extend_from_slice(&self.random.to_be_bytes());
        b.extend_from_slice(&self.pool.to_be_bytes());
        put_short(b, self.leak);
        b.push(self.lives.len() as u8);
        for life in &self.lives {
            b.extend_from_slice(&life.splits.to_be_bytes());
            b.extend_from_slice(&life.shots.to_be_bytes());
            put_short(b, life.safe);
            put_short(b, life.leaving.unwrap_or(u32::MAX));
        }
        b.push(self.pieces.len() as u8);
        for p in &self.pieces {
            b.push(p.id as u8);
            put_spot(b, p.at);
            b.extend_from_slice(&p.worth.to_be_bytes());
            put_spot(b, p.lunge);
            put_short(b, p.lunges);
            put_short(b, p.apart);
        }
        b.push(self.viruses.len() as u8);
        for v in &self.viruses {
            put_spot(b, v.at);
            b.extend_from_slice(&v.worth.to_be_bytes());
            b.push(v.hits as u8);
            put_spot(b, v.lunge);
            put_short(b, v.lunges);
        }
        b.push(self.shots.len() as u8);
        for s in &self.shots {
            put_spot(b, s.from);
            put_spot(b, s.way);
            b.extend_from_slice(&s.worth.to_be_bytes());
            put_short(b, s.left);
        }
        bytes
    }
}

pub fn encode_dots(dots: &[Dot]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(dots.len() * 8);
    for dot in dots {
        put_spot(&mut bytes, dot.at);
        bytes.extend_from_slice(&dot.worth.to_be_bytes());
    }
    bytes
}

pub fn decode_dots(bytes: &[u8], dots: &mut Vec<Dot>) {
    let mut r = Reader(bytes);
    while !r.0.is_empty() {
        dots.push(Dot { at: r.spot(), worth: u32::from_be_bytes(r.next()) });
    }
}
