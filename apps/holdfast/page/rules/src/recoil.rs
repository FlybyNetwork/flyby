//! Recoil: the gun's fixed spray pattern and the punch each shot gives the aim.
use crate::fmath::{atan2, cos, exp, hypot, jmax, sin};
use crate::rng::Rng;
use core::f64::consts::{LN_10, PI};

/// `side` scales only the sideways part of each kick; `climb` and `wander` are the attachments' shares of
/// the rise and of the sideways part.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RecoilSpec {
    pub seed: u32,
    pub mag: f64,
    pub angle_var: f64,
    pub side: f64,
    pub climb: f64,
    pub wander: f64,
}
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Kick {
    pub angle: f64,
    pub mag: f64,
}

pub const PATTERN_LENGTH: usize = 64;
const SMOOTHING: f64 = 0.55;
const VELOCITY_DECAY: f64 = 4.5;
const PUNCH_DECAY: f64 = 8.0;
const PUNCH_LINEAR_DECAY: f64 = 18.0;
/// A hip shot's bullet is pushed sideways by this times the punch.
pub const BULLET_SCALE: f64 = 2.0;
const INDEX_DECAY: f64 = LN_10 * 2.0;
/// The first shots kick softer, rising to full.
pub const KICK_RAMP_SHOTS: f64 = 4.0;
const KICK_RAMP_FROM: f64 = 0.75;
const KICK_RAMP_GAIN: f64 = 0.25;
const KICK_RAMP_SPAN: f64 = 3.0;
const INDEX_HOLD: f64 = 1.1;
/// The most ticks a shot's turn of the view is eased over (gun::view_turn); fewer when the next shot comes
/// sooner.
pub const TURN_TICKS: f64 = 6.0;

pub fn recoil_pattern(spec: &RecoilSpec) -> [Kick; PATTERN_LENGTH] {
    let mut rng = Rng::new(spec.seed);
    let mut p = [Kick::default(); PATTERN_LENGTH];
    let mut a = 0.0;
    for (i, k) in p.iter_mut().enumerate() {
        let target = rng.range(-spec.angle_var, spec.angle_var);
        // Each kick takes two draws of the seed; all are of one size, so the second goes unused.
        rng.next();
        let mut mag = spec.mag;
        a += (target - a) * SMOOTHING;
        if (i as f64) < KICK_RAMP_SHOTS {
            mag *= KICK_RAMP_FROM + (KICK_RAMP_GAIN * i as f64) / KICK_RAMP_SPAN
        }
        let angle = (a * PI) / 180.0;
        // The round trip through x and y rounds, so an unscaled kick is left as it is.
        *k = if spec.side == 1.0 {
            Kick { angle, mag }
        } else {
            let (x, y) = (sin(angle) * mag * spec.side, cos(angle) * mag);
            Kick { angle: atan2(x, y), mag: hypot(x, y) }
        };
    }
    p
}

/// Degrees; x right, y up. `since_shot` starts far past any cycle time (finite, so the state survives
/// JSON).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct RecoilData {
    pub punch_x: f64,
    pub punch_y: f64,
    pub vel_x: f64,
    pub vel_y: f64,
    pub index: f64,
    pub since_shot: f64,
}
pub const RESTING: RecoilData =
    RecoilData { punch_x: 0.0, punch_y: 0.0, vel_x: 0.0, vel_y: 0.0, index: 0.0, since_shot: 1e9 };
pub fn shot_index_of(r: &RecoilData) -> f64 {
    r.index.floor()
}
/// How many of the pattern's kicks follow the first-shot ramp: a spray longer than the pattern repeats
/// these, never the soft first shots.
pub const fn held_stretch() -> usize {
    PATTERN_LENGTH - KICK_RAMP_SHOTS as usize
}
/// The pattern slot of the shot fired at index `i`.
pub fn pattern_slot(i: usize) -> usize {
    if i < PATTERN_LENGTH {
        i
    } else {
        PATTERN_LENGTH - held_stretch() + (i - PATTERN_LENGTH) % held_stretch()
    }
}

pub fn fire_recoil(r: &mut RecoilData, pattern: &[Kick; PATTERN_LENGTH]) {
    let k = pattern[pattern_slot(shot_index_of(r) as usize)];
    r.vel_x += sin(k.angle) * k.mag;
    r.vel_y += cos(k.angle) * k.mag;
    r.index += 1.0;
    r.since_shot = 0.0;
}

pub fn step_recoil(r: &mut RecoilData, dt: f64, cycle_time: f64) {
    r.vel_x *= exp(-VELOCITY_DECAY * dt);
    r.vel_y *= exp(-VELOCITY_DECAY * dt);
    let damp = exp(-PUNCH_DECAY * dt);
    r.punch_x *= damp;
    r.punch_y *= damp;
    let len = hypot(r.punch_x, r.punch_y);
    if len > 0.0 {
        let shrunk = jmax(0.0, len - PUNCH_LINEAR_DECAY * dt) / len;
        r.punch_x *= shrunk;
        r.punch_y *= shrunk;
    }
    r.punch_x += r.vel_x * dt;
    r.punch_y += r.vel_y * dt;
    r.since_shot += dt;
    // A held trigger fires on the first tick after the cycle, up to a tick late: still the spray, not a
    // pause.
    if r.since_shot > cycle_time * INDEX_HOLD + dt {
        r.index *= exp(-INDEX_DECAY * dt)
    }
}
