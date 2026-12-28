//! One player's gun as plain data, stepped in place. Its spare magazines never run out.
use crate::accuracy::{
    cone_of, sample_cone, step_air, step_penalty, AccuracySpec, GunMotion, ONE_HAND_KICK, ONE_HAND_LONG,
};
use crate::attachments::GRIP_BIT;
use crate::fmath::{jmax, jmin};
use crate::input::to_int32;
use crate::recoil::{fire_recoil, shot_index_of, step_recoil, RecoilData, BULLET_SCALE, RESTING, TURN_TICKS};
use crate::rng::Rng;
use crate::weapons::{gun_def, GunDef, Mode, MAX_PELLETS, WARDEN};
use core::f64::consts::PI;

const RAD: f64 = PI / 180.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct GunData {
    pub dot: bool,
    pub grip: bool,
    pub ammo: f64,
    pub cooldown: f64,
    pub reloading: f64,
    pub held: bool,
    pub shots: f64,
    pub recoil: RecoilData,
    pub penalty: f64,
    /// The part of the penalty being off the ground added (accuracy::step_air).
    pub air: f64,
    /// Some(true) single shot, Some(false) full auto; None until the player's default (input
    /// SINGLE_FIRST) sets it on the first tick.
    pub single: Option<bool>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct GunTick {
    pub count: usize,
    pub shots: [(f64, f64); MAX_PELLETS],
    pub dry: bool,
    pub started_reload: bool,
    pub finished_reload: bool,
    /// When a shot was due, as a fraction of the tick ending on this one (1 on the tick itself): for
    /// sound, flash and tracer.
    pub at: f64,
}

impl GunData {
    /// The gun as its attachments make it.
    pub fn def(&self) -> &'static GunDef {
        gun_def(self.dot, self.grip)
    }
    /// Degrees right: how far the punch pushes a shot from the hip off the view, by the attachments'
    /// share.
    pub fn hip_push(&self) -> f64 {
        self.recoil.punch_x * BULLET_SCALE * self.def().def.recoil.wander
    }
}

/// A gun with a full magazine.
pub fn gun_spawn(dot: bool, grip: bool) -> GunData {
    GunData {
        dot,
        grip,
        ammo: gun_def(dot, grip).def.mag,
        cooldown: 0.0,
        reloading: 0.0,
        held: false,
        shots: 0.0,
        recoil: RESTING,
        penalty: 0.0,
        air: 0.0,
        single: None,
    }
}

/// The turn of the view the gun's kick gives this tick, radians (x right, y up): the last shot's step
/// (GunDef::steps) eased out over the ticks before the next shot can come, at most TURN_TICKS.
pub fn view_turn(g: &GunData, ads: f64, one_handed: bool, dt: f64) -> (f64, f64) {
    let (r, gd) = (&g.recoil, g.def());
    let span = jmax(1.0, jmin(TURN_TICKS, (60.0 / gd.def.rpm / dt).floor()));
    let j = (r.since_shot / dt + 0.5).floor();
    if r.index < 1.0 || j >= span {
        return (0.0, 0.0);
    }
    let (x, y) = gd.step(shot_index_of(r) as usize - 1);
    let hand = if one_handed { ONE_HAND_KICK } else { 1.0 };
    let w = 2.0 * (span - j) / (span * (span + 1.0)) * RAD * hand;
    (x * ads * w, y * w)
}

/// A tick of the gun. A pull on an empty magazine starts a reload only with `auto` (input MANUAL_RELOAD
/// clear).
#[allow(clippy::too_many_arguments)]
pub fn gun_step(
    g: &mut GunData,
    dt: f64,
    trigger: bool,
    want_reload: bool,
    auto: bool,
    can_fire: bool,
    m: &GunMotion,
    spread: &mut Rng,
    out: &mut GunTick,
) {
    let gd = g.def();
    let def = &gd.def;
    let mode = fire_mode(g);
    *out = GunTick::default();
    let cycle = 60.0 / def.rpm;
    step_recoil(&mut g.recoil, dt, cycle);
    settle_spread(g, dt, &def.accuracy, m);
    // A wait that ends inside this tick carries its overshoot into the next shot's wait, so the long-run
    // rate is the listed one; a gun already ready keeps none, so time spent idle is never banked.
    let late = if g.cooldown > 0.0 { jmin(0.0, g.cooldown - dt) } else { 0.0 };
    g.cooldown = jmax(0.0, g.cooldown - dt);
    if g.reloading > 0.0 {
        g.reloading -= dt;
        if g.reloading <= 0.0 {
            g.reloading = 0.0;
            g.ammo = def.mag;
            out.finished_reload = true;
        }
    }
    let pulled = trigger && !g.held;
    g.held = trigger;
    if g.reloading == 0.0 && g.ammo < def.mag && (want_reload || (auto && pulled && g.ammo == 0.0)) {
        g.reloading = if g.ammo > 0.0 { def.reload } else { def.reload_empty };
        out.started_reload = true;
        out.dry = pulled && g.ammo == 0.0;
        return;
    }
    if pulled && g.ammo == 0.0 && g.reloading == 0.0 {
        out.dry = true
    }
    // A single-shot press less than a tick before the wait ends is not spent: read as not yet held, it
    // fires on the tick the wait ends if still down. An earlier press is spent, so mashing gains nothing.
    if pulled
        && mode == Mode::Semi
        && g.cooldown > 0.0
        && g.cooldown < dt
        && can_fire
        && g.reloading == 0.0
        && g.ammo > 0.0
    {
        g.held = false
    }
    if !can_fire
        || g.reloading > 0.0
        || g.cooldown > 0.0
        || !(if mode == Mode::Auto { trigger } else { pulled })
        || g.ammo == 0.0
    {
        return;
    }
    let one_hand = if m.one_handed { ONE_HAND_LONG } else { 0.0 };
    let cone = cone_of(g.penalty, g.air, &def.accuracy, m, def.move_speed) + one_hand;
    let (sx, sy) = sample_cone(cone, spread);
    // The shot leaves along the view; from the hip the sideways kick the view does not take pushes the
    // bullet instead.
    out.shots[0] = ((1.0 - m.ads) * g.hip_push() * RAD + sx, sy);
    out.count = 1;
    let (vx, vy) = (g.recoil.vel_x, g.recoil.vel_y);
    fire_recoil(&mut g.recoil, &gd.pattern);
    if m.one_handed {
        g.recoil.vel_x = vx + (g.recoil.vel_x - vx) * ONE_HAND_KICK;
        g.recoil.vel_y = vy + (g.recoil.vel_y - vy) * ONE_HAND_KICK;
    }
    g.penalty += def.accuracy.fire;
    g.ammo -= 1.0;
    g.shots += 1.0;
    g.cooldown = cycle + late;
    out.at = 1.0 + late / dt;
}

/// Switched to single shot, the gun fires one round a press at its own cycle.
pub fn fire_mode(g: &GunData) -> Mode {
    if g.single == Some(true) {
        Mode::Semi
    } else {
        Mode::Auto
    }
}

/// Mixes the match seed, the player and a shot count into one generator seed (murmur3's finaliser).
pub fn shot_seed(match_seed: u32, player: f64, shot: f64) -> u32 {
    let mut h = (match_seed ^ (to_int32(player + 1.0) as u32).wrapping_mul(0x9e3779b1)).wrapping_mul(0x85ebca6b);
    h = (h ^ (h >> 13) ^ to_int32(shot) as u32).wrapping_mul(0xc2b2ae35);
    h = (h ^ (h >> 16)).wrapping_mul(0x85ebca6b);
    h ^ (h >> 13)
}

/// The penalty and its air leftover stepped a tick with motion `m`.
pub fn settle_spread(g: &mut GunData, dt: f64, spec: &AccuracySpec, m: &GunMotion) {
    let shot_index = shot_index_of(&g.recoil);
    g.penalty = step_penalty(g.penalty, dt, spec, m, shot_index);
    g.air = step_air(g.air, dt, spec, m, shot_index);
}

/// weapon, 0, the dot (1 on) plus twice the grip's bit, ammo, 1 (its magazines never run out), cooldown,
/// reloading, held, shots, penalty, the recoil, 0, 0, air.
pub const GUN_LEN: usize = 19;

pub fn load_gun(a: &[f64]) -> GunData {
    GunData {
        dot: a[2] as u32 & 1 == 1,
        grip: a[2] as u32 >> 1 == GRIP_BIT,
        ammo: a[3],
        cooldown: a[5],
        reloading: a[6],
        held: a[7] != 0.0,
        shots: a[8],
        penalty: a[9],
        recoil: RecoilData {
            punch_x: a[10],
            punch_y: a[11],
            vel_x: a[12],
            vel_y: a[13],
            index: a[14],
            since_shot: a[15],
        },
        air: a[18],
        single: None,
    }
}

pub fn store_gun(g: &GunData, a: &mut [f64]) {
    let r = &g.recoil;
    a[..GUN_LEN].copy_from_slice(&[
        WARDEN as f64,
        0.0,
        f64::from(g.dot) + 2.0 * if g.grip { GRIP_BIT as f64 } else { 0.0 },
        g.ammo,
        1.0,
        g.cooldown,
        g.reloading,
        f64::from(g.held),
        g.shots,
        g.penalty,
        r.punch_x,
        r.punch_y,
        r.vel_x,
        r.vel_y,
        r.index,
        r.since_shot,
        0.0,
        0.0,
        g.air,
    ]);
}
