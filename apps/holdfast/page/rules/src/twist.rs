//! Where a standing body's hit shapes go when its hips are not square to its view: left planted as the
//! view turns, or brought round by a turn step. Only the hit shapes read it.
use crate::body_state::{BodyState, QUARTER, STEP_TICKS};
use crate::fmath::{cos, jmax, jmin, sin};
use crate::hitbox::{MAX_TWIST, PITCHES};

const TWISTS: [f64; 7] = [-MAX_TWIST, -0.75, -0.3, 0.0, 0.3, 0.75, MAX_TWIST];
/// The shapes with a place for each angle; those after them, the legs, are turned about the feet with the
/// hips.
const UPPER: usize = 8;
/// Thousandths, little-endian 16-bit. Metres from the square body's, per angle,
/// pitch and shape, its end a then its end b, each right, up and ahead. Measured on the soldier the page draws, which
/// is bought and not here.
static TABLE: &[u8; 2 * TWISTS.len() * PITCHES.len() * UPPER * 6] = include_bytes!("twists.bin");
fn at(k: usize) -> f64 {
    crate::gait::baked(TABLE, k) / 1000.0
}
/// Between the numbers at `lo` and `hi`, `t` of the way.
fn between(lo: usize, hi: usize, t: f64) -> f64 {
    let (a, b) = (at(lo), at(hi));
    a + (b - a) * t
}

/// Which way the hips face at this moment, less the view's `yaw`: a turn step has them part of the way
/// round. The clip that a page draws it by keeps a pace of its own, so halfway round the legs can stand up to 28
/// degrees from the drawn ones.
pub fn angle(h: &BodyState, yaw: f64) -> f64 {
    let t = jmax(0.0, jmin(1.0, h.ticks / STEP_TICKS));
    h.hips(yaw) + h.step as f64 * QUARTER * t * t * (3.0 - 2.0 * t)
}

/// A body's twist at one moment, for the shapes to be moved by.
pub struct Twist {
    sin: f64,
    cos: f64,
    row: usize,
    between: f64,
    pitch: f64,
}

impl Twist {
    /// For hips `h` under a view at `yaw`, `t` of the way from pitch `n` to the next; None
    /// square.
    pub fn of(h: &BodyState, yaw: f64, n: usize, t: f64) -> Option<Twist> {
        let a = angle(h, yaw);
        if a == 0.0 {
            return None;
        }
        let x = jmax(-MAX_TWIST, jmin(MAX_TWIST, a));
        let k = (1..TWISTS.len() - 1).take_while(|&k| x > TWISTS[k]).count();
        let row = (k * PITCHES.len() + n) * UPPER * 6;
        Some(Twist { sin: sin(a), cos: cos(a), row, between: (x - TWISTS[k]) / (TWISTS[k + 1] - TWISTS[k]), pitch: t })
    }
    /// Where `q`, shape `i`'s end from number `o` of the square body (right, up, ahead), is.
    pub fn moved(&self, i: usize, o: usize, q: [f64; 3]) -> [f64; 3] {
        // The end's place among the shape's six numbers.
        let e = if o == 0 { 0 } else { 3 };
        if i >= UPPER {
            return [q[0] * self.cos - q[2] * self.sin, q[1], q[0] * self.sin + q[2] * self.cos];
        }
        core::array::from_fn(|k| {
            let c = self.row + i * 6 + e + k;
            let pitched = |c: usize| between(c, c + UPPER * 6, self.pitch);
            let (lo, hi) = (pitched(c), pitched(c + PITCHES.len() * UPPER * 6));
            q[k] + lo + (hi - lo) * self.between
        })
    }
}
