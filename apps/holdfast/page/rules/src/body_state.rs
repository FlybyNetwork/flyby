//! Which way a body's hips face as it turns on the spot: they stay planted until the view leads them by
//! HIP_LIMIT, then a turn step brings them round a quarter.
use crate::fmath::{hypot, jmax, jmin};
use crate::hitbox::{show_yaw, turn_yaw, MAX_TWIST};
use crate::movement::{MoveState, Stance};
use crate::player::wrap_yaw;
use core::f64::consts::PI;

/// How far a standing view may lead still hips before they step round, rad.
pub const HIP_LIMIT: f64 = 1.0;
/// Ticks a turn step takes, at the end of which the hips face QUARTER further round.
pub const STEP_TICKS: f64 = 29.0;
pub const QUARTER: f64 = core::f64::consts::FRAC_PI_2;
/// The slowest ground speed at which the hips come round with the view, m/s.
const STILL: f64 = 0.3;

/// `facing` is the way the hips are planted, in the world.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct BodyState {
    pub facing: f64,
    pub step: i32,
    pub ticks: f64,
}

impl BodyState {
    /// A body spawned or placed and not stepped since: its first step squares it to its view, whichever
    /// way that is.
    pub const UNSEEN: BodyState = BodyState { facing: 4.0, step: 0, ticks: 0.0 };
    fn seen(self, yaw: f64) -> BodyState {
        if self.facing.abs() <= PI {
            self
        } else {
            BodyState::square(yaw)
        }
    }
    /// Square to its view.
    pub fn square(yaw: f64) -> BodyState {
        BodyState { facing: wrap_yaw(yaw), step: 0, ticks: 0.0 }
    }
    /// The hips' facing less the view's, within MAX_TWIST for a body on its feet.
    pub fn hips(&self, yaw: f64) -> f64 {
        wrap_yaw(self.seen(yaw).facing - yaw)
    }

    /// As two numbers: the facing, then the turn step, its way's sign on one more than the ticks it has
    /// run, 0 for none.
    pub fn pack(&self) -> [f64; 2] {
        [self.facing, if self.step == 0 { 0.0 } else { self.step as f64 * (self.ticks + 1.0) }]
    }
    pub fn unpack([facing, step]: [f64; 2]) -> BodyState {
        BodyState { facing, step: (step > 0.0) as i32 - (step < 0.0) as i32, ticks: jmax(0.0, step.abs() - 1.0) }
    }

    /// One tick on, toward the view and movement the tick ends with.
    pub fn next(self, yaw: f64, s: &MoveState, dt: f64) -> BodyState {
        if s.stance != Stance::Stand || s.traverse.is_some() || s.swim_flat > 0.0 {
            return BodyState { facing: show_yaw(yaw, s), step: 0, ticks: 0.0 };
        }
        let mut b = self.seen(yaw);
        if !(s.grounded && hypot(s.vx, s.vz) <= STILL) {
            return BodyState { facing: turn_yaw(b.facing, yaw, dt), step: 0, ticks: 0.0 };
        }
        if b.step != 0 {
            b.ticks += 1.0;
            if b.ticks >= STEP_TICKS {
                b = BodyState::square(b.facing + b.step as f64 * QUARTER)
            }
        }
        let behind = b.hips(yaw);
        if b.step == 0 && behind.abs() > HIP_LIMIT {
            b = BodyState { step: if behind < 0.0 { 1 } else { -1 }, ..b }
        }
        BodyState { facing: wrap_yaw(yaw + jmax(-MAX_TWIST, jmin(MAX_TWIST, behind))), ..b }
    }
}
