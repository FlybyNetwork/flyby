//! The spread cone a shot is drawn from. Terms are cone half-angles in radians.
use crate::fmath::{cos, exp, jmax, jmin, sin};
use crate::movement::{Stance, CROUCH_SPEED, JOG, SPRINT, WALK};
use crate::pow::pow;
use crate::rng::Rng;
use core::f64::consts::{LN_10, PI};

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AccuracySpec {
    pub spread: f64,
    pub stand: f64,
    pub crouch: f64,
    pub move_: f64,
    pub fire: f64,
    pub jump: f64,
    pub recovery_crouch: f64,
    pub recovery_stand: f64,
    pub recovery_crouch_final: f64,
    pub recovery_stand_final: f64,
}

#[derive(Clone, Copy, Debug)]
pub struct GunMotion {
    pub stance: Stance,
    pub airborne: bool,
    pub speed: f64,
    pub vertical_speed: f64,
    pub ads: f64,
    pub one_handed: bool,
}

pub const JUMP_SPEED: f64 = 5.75;
// Below this share of the gun's top speed there is no movement penalty: the counter-strafe window.
const MOVE_FREE: f64 = 0.34;
const MOVE_FULL: f64 = 0.95;
/// Fully aimed, the share of the stance's cone the penalty settles at.
const ADS_STANCE_FACTOR: f64 = 0.5;
const ADS_MOVE_FACTOR: f64 = 0.6;
/// Fully aimed on the ground, the share of the moving term kept up to the walk speed, and at the jog.
const ADS_WALK_MOVE: f64 = 0.006;
const ADS_JOG_MOVE: f64 = 0.012;
const RECOVERY_RAMP_FROM: f64 = 2.0;
const RECOVERY_RAMP_TO: f64 = 5.0;
const AIR_RECOVERY: f64 = 4.0;
const MOVE_CURVE: f64 = 0.25;
const AIR_CAP: f64 = 2.0;
const AIR_RISE_FROM: f64 = 0.25;
const AIR_RISE_SPAN: f64 = 0.75;
const CONE_CAP: f64 = 1.0;
/// The air leftover is snapped to none below this (radians), so a shot aimed at rest is exact in a finite
/// time.
const AIR_SNAP: f64 = 1e-6;
/// Fired one-handed from a ledge: the cone the gun gains, and how much harder it kicks.
pub const ONE_HAND_LONG: f64 = 0.12;
pub const ONE_HAND_KICK: f64 = 1.6;
/// The walk, jog and sprint speeds the cone is read at: a body's own speed is carried onto them gait by
/// gait (`pace`).
pub(crate) const PACE: [f64; 3] = [2.3, 4.4, 6.3];

fn remap01(x: f64, lo: f64, hi: f64) -> f64 {
    jmin(1.0, jmax(0.0, (x - lo) / (hi - lo)))
}
fn lerp(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}
/// `lerp` that is `a` and `b` exactly at its ends.
fn mix(a: f64, b: f64, t: f64) -> f64 {
    if t <= 0.0 {
        a
    } else if t >= 1.0 {
        b
    } else {
        lerp(a, b, t)
    }
}

/// A body's speed carried onto PACE: as it is up to the crouch's top speed (unchanged),
/// each gait's top speed to its PACE, straight between, and past the sprint in the sprint's proportion.
pub fn pace(speed: f64) -> f64 {
    if speed <= CROUCH_SPEED {
        speed
    } else if speed <= WALK {
        mix(CROUCH_SPEED, PACE[0], (speed - CROUCH_SPEED) / (WALK - CROUCH_SPEED))
    } else if speed <= JOG {
        mix(PACE[0], PACE[1], (speed - WALK) / (JOG - WALK))
    } else if speed <= SPRINT {
        mix(PACE[1], PACE[2], (speed - JOG) / (SPRINT - JOG))
    } else {
        speed * (PACE[2] / SPRINT)
    }
}

/// The speed `pace` carries to `read`.
pub fn unpace(read: f64) -> f64 {
    if read <= CROUCH_SPEED {
        read
    } else if read <= PACE[0] {
        CROUCH_SPEED + (WALK - CROUCH_SPEED) * (read - CROUCH_SPEED) / (PACE[0] - CROUCH_SPEED)
    } else if read <= PACE[1] {
        WALK + (JOG - WALK) * (read - PACE[0]) / (PACE[1] - PACE[0])
    } else if read <= PACE[2] {
        JOG + (SPRINT - JOG) * (read - PACE[1]) / (PACE[2] - PACE[1])
    } else {
        read * (SPRINT / PACE[2])
    }
}

fn target(spec: &AccuracySpec, m: &GunMotion) -> f64 {
    let ads_scale = lerp(1.0, ADS_STANCE_FACTOR, m.ads);
    if m.airborne {
        return spec.stand + spec.jump;
    }
    (if m.stance == Stance::Crouch { spec.crouch } else { spec.stand }) * ads_scale
}

pub fn step_penalty(penalty: f64, dt: f64, spec: &AccuracySpec, m: &GunMotion, shot_index: f64) -> f64 {
    toward(target(spec, m), penalty, dt, spec, m, shot_index)
}

/// The part of the penalty being off the ground added (the target's jump term): it rises and fades with
/// the penalty, at the same pace, and is none once under AIR_SNAP.
pub fn step_air(air: f64, dt: f64, spec: &AccuracySpec, m: &GunMotion, shot_index: f64) -> f64 {
    let next = toward(if m.airborne { spec.jump } else { 0.0 }, air, dt, spec, m, shot_index);
    if next < AIR_SNAP {
        0.0
    } else {
        next
    }
}

fn toward(goal: f64, penalty: f64, dt: f64, spec: &AccuracySpec, m: &GunMotion, shot_index: f64) -> f64 {
    if goal >= penalty {
        return goal;
    }
    let t = remap01(shot_index, RECOVERY_RAMP_FROM, RECOVERY_RAMP_TO);
    let stand = lerp(spec.recovery_stand, spec.recovery_stand_final, t);
    let crouch = lerp(spec.recovery_crouch, spec.recovery_crouch_final, t);
    let recovery = if m.airborne {
        spec.recovery_crouch * AIR_RECOVERY
    } else if m.stance == Stance::Stand {
        stand
    } else {
        crouch
    };
    goal + (penalty - goal) * exp((-dt * LN_10) / recovery)
}

/// The share of the stance's penalty, the firing growth and the base spread a shot's cone keeps: all of it
/// off the ground or from the hip.
fn aim_kept(m: &GunMotion) -> f64 {
    if m.airborne {
        return 1.0;
    }
    1.0 - m.ads * (1.0 - remap01(m.speed, 0.0, PACE[2]))
}

/// The share of the moving term fully aimed keeps: on the ground ADS_WALK_MOVE up to the walk speed, the
/// ADS_JOG_MOVE at the jog, ADS_MOVE_FACTOR by the sprint speed, straight between.
fn aimed_move(m: &GunMotion) -> f64 {
    if m.airborne {
        return ADS_MOVE_FACTOR;
    }
    if m.speed <= PACE[1] {
        mix(ADS_WALK_MOVE, ADS_JOG_MOVE, remap01(m.speed, PACE[0], PACE[1]))
    } else {
        mix(ADS_JOG_MOVE, ADS_MOVE_FACTOR, remap01(m.speed, PACE[1], PACE[2]))
    }
}

/// The cone, from the speed as a share of the gun's `top` running speed: on the ground the moving term
/// rises in a straight line with that share alone (no key or stance), off it on the steeper curve.
pub fn cone_of(penalty: f64, air: f64, spec: &AccuracySpec, m: &GunMotion, top: f64) -> f64 {
    let m = &GunMotion { speed: if m.one_handed { m.speed } else { pace(m.speed) }, ..*m };
    let moving = remap01(m.speed, MOVE_FREE * top, MOVE_FULL * top);
    let move_term =
        spec.move_ * (if m.airborne { pow(moving, MOVE_CURVE) } else { moving }) * lerp(1.0, aimed_move(m), m.ads);
    let rise = (m.vertical_speed.abs() / JUMP_SPEED).sqrt();
    let air_term =
        if m.airborne { jmin(AIR_CAP, jmax(0.0, (rise - AIR_RISE_FROM) / AIR_RISE_SPAN)) * spec.jump } else { 0.0 };
    let kept = aim_kept(m);
    if kept == 1.0 {
        jmin(CONE_CAP, penalty + move_term + air_term) + spec.spread
    } else {
        jmin(CONE_CAP, air + jmax(0.0, penalty - air) * kept + move_term + air_term) + spec.spread * kept
    }
}

/// Uniform over the disc of the cone, radians (x right, y up).
pub fn sample_cone(cone: f64, rng: &mut Rng) -> (f64, f64) {
    let r = cone * rng.next().sqrt();
    let a = rng.next() * PI * 2.0;
    (cos(a) * r, sin(a) * r)
}
