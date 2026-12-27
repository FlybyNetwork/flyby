//! The one gun, and how its attachments leave it.
use crate::accuracy::AccuracySpec;
use crate::attachments::{GRIP, RED_DOT};
use crate::fmath::jmax;
use crate::recoil::{
    fire_recoil, held_stretch, recoil_pattern, step_recoil, Kick, RecoilSpec, BULLET_SCALE, PATTERN_LENGTH, RESTING,
};
use std::sync::OnceLock;

/// The gun's place in the page's list of guns, and how many that list has.
pub const WARDEN: usize = 5;
pub const GUNS: usize = 11;
/// The page's numbers for the gun's class (a rifle) and its cartridge.
pub const CLASS: usize = 2;
pub const CALIBRE: usize = 4;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Semi,
    Auto,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WeaponDef {
    pub mode: Mode,
    pub rpm: f64,
    pub mag: f64,
    /// Seconds to refill a magazine part full, and an empty one.
    pub reload: f64,
    pub reload_empty: f64,
    pub move_speed: f64,
    pub ads_time: f64,
    pub ads_zoom: f64,
    pub recoil: RecoilSpec,
    pub accuracy: AccuracySpec,
    /// Seconds to bring the gun up from a sprint before it can fire, and to lower it going into one.
    pub raise: f64,
}
pub const BARE: WeaponDef = WeaponDef {
    mode: Mode::Auto,
    rpm: 667.0,
    mag: 30.0,
    reload: 2.0,
    reload_empty: 2.6,
    move_speed: 225.0 * 0.01905,
    ads_time: 0.26,
    ads_zoom: 1.25,
    recoil: RecoilSpec { seed: 38966, mag: 23.0, angle_var: 70.0, side: 0.75, climb: 1.0, wander: 1.0 },
    accuracy: AccuracySpec {
        spread: 0.0006,
        stand: 0.0049,
        crouch: 0.0041,
        move_: 0.13788,
        fire: 0.007,
        jump: 0.094,
        recovery_crouch: 0.242,
        recovery_stand: 0.339,
        recovery_crouch_final: 0.333,
        recovery_stand_final: 0.466,
    },
    raise: 0.25,
};
#[cfg(any(feature = "bots", test))]
/// Metres a shot is heard from.
pub const SHOT_REACH: f64 = 700.0;
/// The shots a tick's output has room for; the gun fires one.
pub const MAX_PELLETS: usize = 9;

/// The gun as fitted, with its spray pattern.
pub struct GunDef {
    pub def: WeaponDef,
    pub pattern: [Kick; PATTERN_LENGTH],
    pub steps: Vec<(f64, f64)>,
}
impl GunDef {
    fn new(dot: bool, grip: bool) -> GunDef {
        let mut def = BARE;
        for a in [dot.then_some(RED_DOT), grip.then_some(GRIP)].into_iter().flatten() {
            def.recoil.climb *= a.recoil;
            def.recoil.wander *= a.recoil;
            def.ads_time *= a.ads_time;
        }
        let mut g = GunDef { pattern: recoil_pattern(&def.recoil), def, steps: Vec::new() };
        let at = spray_pattern(&g, jmax(def.mag, PATTERN_LENGTH as f64) as usize + 1);
        g.steps = at.windows(2).map(|w| (w[1].0 - w[0].0, w[1].1 - w[0].1)).collect();
        g
    }
    /// The step of the shot fired at pattern index `i`.
    pub fn step(&self, i: usize) -> (f64, f64) {
        let n = self.steps.len();
        self.steps[if i < n { i } else { n - held_stretch() + (i - n) % held_stretch() }]
    }
}

static DEFS: OnceLock<[GunDef; 4]> = OnceLock::new();
/// The gun with each fitting, built on first use and never again: the step allocates nothing.
pub fn gun_def(dot: bool, grip: bool) -> &'static GunDef {
    let all = DEFS
        .get_or_init(|| [(false, false), (true, false), (false, true), (true, true)].map(|(d, g)| GunDef::new(d, g)));
    &all[dot as usize + 2 * grip as usize]
}

/// Where each bullet of an uncorrected held spray goes, degrees from the first shot (x right, y up): the
/// punch at BULLET_SCALE, by the attachments' shares. The rise is that of kicks not yet narrowed sideways.
pub fn spray_pattern(g: &GunDef, shots: usize) -> Vec<(f64, f64)> {
    let recoil = g.def.recoil;
    let across = held_punch(&g.pattern, g.def.rpm, shots);
    let up = held_punch(&recoil_pattern(&RecoilSpec { side: 1.0, ..recoil }), g.def.rpm, shots);
    across.iter().zip(up).map(|(a, u)| (a.0 * recoil.wander, u.1 * recoil.climb)).collect()
}
fn held_punch(pattern: &[Kick; PATTERN_LENGTH], rpm: f64, shots: usize) -> Vec<(f64, f64)> {
    let mut r = RESTING;
    let (dt, cycle) = (1.0 / 64.0, 60.0 / rpm);
    let (mut t, mut next, mut out) = (0.0, 0.0, Vec::with_capacity(shots));
    while out.len() < shots {
        if t >= next {
            out.push((r.punch_x * BULLET_SCALE, r.punch_y * BULLET_SCALE));
            fire_recoil(&mut r, pattern);
            next += cycle;
        }
        step_recoil(&mut r, dt, cycle);
        t += dt;
    }
    out
}
