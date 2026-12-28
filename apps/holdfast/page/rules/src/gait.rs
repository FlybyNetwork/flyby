//! The gait a body is drawn in, chosen from its movement as the page chooses its clip, and how far that
//! stride carries the head, chest and stomach on average from the still body's: numbers measured on the soldier
//! the page draws, which is bought and not here, over whole strides of the clip it plays.
use crate::fmath::{cos, fd::atan2, hypot, jmax, sin};
use crate::movement::{self, MoveState, Stance, World, JOG, WALK};
use core::f64::consts::PI;

/// The shapes a stride carries here, the first of hitbox.rs SHAPES: head, chest left and right, stomach.
pub const CARRIED: usize = 4;
const WAYS: usize = 8;
const KINDS: usize = 5;
const PITCHES: usize = crate::hitbox::PITCHES.len();
/// Millimetres, little-endian 16-bit: per gait (WALKING on), way (ahead, then
/// clockwise), pitch (hitbox.rs PITCHES) and shape, its end a then its end b, each right, up and ahead.
static TABLE: &[u8; KINDS * WAYS * PITCHES * CARRIED * 12] = include_bytes!("gaits.bin");

/// Number `k` of a table baked for the hit shapes, little-endian 16-bit.
pub(crate) fn baked(table: &[u8], k: usize) -> f64 {
    i16::from_le_bytes([table[2 * k], table[2 * k + 1]]) as f64
}

/// A stride's place in the table is its kind times WAYS plus its way; STILL is past the last.
const WALKING: usize = 0;
const JOGGING: usize = 1;
const SPRINTING: usize = 2;
const CROUCH_WALKING: usize = 3;
const CROUCH_JOGGING: usize = 4;
pub const STILL: usize = KINDS * WAYS;

/// Seconds a stride takes to blend in over the last.
const FADE: f64 = 0.12;
/// How far past its 45° sector a heading goes before the way changes, radians.
const WAY_HELD: f64 = PI / 8.0 + 0.12;
/// How much less of its stride an aimed gun is drawn with, the best single share.
const AIMED_LESS: f64 = 0.18;

/// The stride a body is blending to, the way it last went, the seconds left of the blend, and what is left
/// of the strides it blends from with their weights; the rest of the weight is `to`'s.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Gait {
    to: u8,
    way: u8,
    left: f64,
    from: [(u8, f64); 3],
}
impl Default for Gait {
    fn default() -> Gait {
        Gait { to: STILL as u8, way: 0, left: 0.0, from: [(STILL as u8, 0.0); 3] }
    }
}

/// How many numbers `Gait::pack` gives: the nine that say it, eleven the page keeps room for, always 0, and
/// a last that is always 1.
pub const LEN: usize = 21;

impl Gait {
    /// `dt` seconds on, for a body moving as `s` with its view at `yaw`.
    pub fn step(mut self, w: &World, s: &MoveState, yaw: f64, dt: f64) -> Gait {
        self.face(w, s, yaw);
        let to = self.choose(w, s, yaw);
        self.turn(to as u8);
        self.run(dt)
    }
    /// The stride blended to: its place in the table, or STILL.
    pub fn stride(&self) -> usize {
        self.to as usize
    }
    /// How much of the body stands still, 0 to 1: the weight no stride has.
    pub fn still(&self) -> f64 {
        let own = 1.0 - self.from.iter().map(|f| f.1).sum::<f64>();
        [(self.to, own)].into_iter().chain(self.from).filter(|g| g.0 as usize >= STILL).map(|g| g.1).sum()
    }

    /// The way it goes, kept until its heading is well out of the last one's sector.
    fn face(&mut self, w: &World, s: &MoveState, yaw: f64) {
        if !on_foot(w, s) || !(hypot(s.vx, s.vz) > 0.3) {
            return;
        }
        let (sy, cy) = (sin(yaw), cos(yaw));
        let angle = atan2(cy * s.vx - sy * s.vz, -sy * s.vx - cy * s.vz);
        if crate::player::wrap_yaw(angle - self.way as f64 * (PI / 4.0)).abs() > WAY_HELD {
            self.way = ((angle / (PI / 4.0)).round() as i64).rem_euclid(WAYS as i64) as u8;
        }
    }
    fn choose(&self, w: &World, s: &MoveState, yaw: f64) -> usize {
        if !on_foot(w, s) {
            return STILL;
        }
        let speed = hypot(s.vx, s.vz);
        if !(speed > 0.3) {
            return STILL;
        }
        let kind = match s.stance {
            Stance::Crouch => {
                if speed > 1.65 {
                    CROUCH_JOGGING
                } else {
                    CROUCH_WALKING
                }
            }
            Stance::Stand => {
                if s.sprinting && speed > JOG {
                    SPRINTING
                } else if movement::gait(w, s, yaw) > (WALK + JOG) / 2.0 {
                    JOGGING
                } else {
                    WALKING
                }
            }
        };
        kind * WAYS + self.way as usize
    }
    fn turn(&mut self, to: u8) {
        if to == self.to {
            return;
        }
        let own = jmax(0.0, 1.0 - self.from.iter().map(|f| f.1).sum::<f64>());
        // What is left of `to` from before is the start of its new weight; the least of what is left makes
        // room.
        let k = self
            .from
            .iter()
            .position(|f| f.0 == to && f.1 > 0.0)
            .unwrap_or_else(|| (0..3).fold(0, |m, k| if self.from[k].1 < self.from[m].1 { k } else { m }));
        let lost = if self.from[k].0 == to { 0.0 } else { self.from[k].1 };
        self.from[k] = (self.to, own + lost);
        self.to = to;
        self.left = FADE;
    }
    fn run(mut self, dt: f64) -> Gait {
        let k = if self.left > dt { 1.0 - dt / self.left } else { 0.0 };
        for f in &mut self.from {
            f.1 *= k
        }
        self.left = jmax(0.0, self.left - dt);
        self
    }

    /// How far it carries each shape's two ends from the still body's.
    pub fn carry(&self, aim: f64, n: usize, t: f64) -> Option<[[f64; 6]; CARRIED]> {
        let own = 1.0 - self.from.iter().map(|f| f.1).sum::<f64>();
        let mut out = [[0.0; 6]; CARRIED];
        let mut any = false;
        let share = 1.0 - AIMED_LESS * aim;
        for (at, weight) in [(self.to, own)].into_iter().chain(self.from) {
            if at as usize >= STILL || !(weight > 0.0) {
                continue;
            }
            any = true;
            let at = at as usize;
            let row = (at * PITCHES + n) * CARRIED * 6;
            for (i, ends) in out.iter_mut().enumerate() {
                for (k, x) in ends.iter_mut().enumerate() {
                    let mm = |set: usize| baked(TABLE, row + (set * CARRIED + i) * 6 + k);
                    let (lo, hi) = (mm(0), mm(1));
                    *x += share * weight * (lo + (hi - lo) * t) / 1000.0;
                }
            }
        }
        any.then_some(out)
    }

    pub fn pack(&self) -> [f64; LEN] {
        let (f, mut a) = (self.from, [0.0; LEN]);
        a[..3].copy_from_slice(&[self.to as f64, self.way as f64, self.left]);
        for (k, (stride, weight)) in f.into_iter().enumerate() {
            (a[3 + 2 * k], a[4 + 2 * k]) = (stride as f64, weight)
        }
        a[LEN - 1] = 1.0;
        a
    }
    /// A packed gait, or a still one from numbers `pack` cannot give.
    pub fn unpack(a: &[f64; LEN]) -> Gait {
        let share = |x: f64| (0.0..=1.0).contains(&x);
        if ![a[0], a[3], a[5], a[7]].into_iter().all(|x| x >= 0.0 && x < (STILL + 1) as f64)
            || !(a[1] >= 0.0 && a[1] < WAYS as f64)
            || ![a[2], a[4], a[6], a[8]].into_iter().all(share)
        {
            return Gait::default();
        }
        Gait {
            to: a[0] as u8,
            way: a[1] as u8,
            left: a[2],
            from: [(a[3] as u8, a[4]), (a[5] as u8, a[6]), (a[7] as u8, a[8])],
        }
    }
}

/// Whether a body goes on its feet: not in the air, in deep water or in a climb.
fn on_foot(w: &World, s: &MoveState) -> bool {
    s.grounded && s.traverse.is_none() && !movement::swimming(w, s)
}
