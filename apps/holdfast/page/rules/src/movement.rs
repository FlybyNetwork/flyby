//! How a body moves. On the ground it has friction with a stop speed and gathers speed toward the way it is
//! asked to go; in the air it has almost no control.
use crate::accuracy::PACE;
use crate::box_index::{BoxIndex, Near};
use crate::fmath::fd::atan2;
use crate::fmath::{cos, exp, hypot, jmax, jmin, sin};
use crate::input::STICK_STEPS;
use crate::player::{CLIMB_SINK, EYE_MARGIN};
use crate::terrain::{terrain_height, terrain_slope, TerrainSpec};
use std::sync::OnceLock;

const INF: f64 = f64::INFINITY;
pub const TICK: f64 = 1.0 / 64.0;
pub const GRAVITY: f64 = 15.24;
pub const RADIUS: f64 = 0.3;
pub const JUMP_SPEED: f64 = 5.75;
pub const SPRINT: f64 = 5.8;
pub(crate) const JOG: f64 = 4.0;
pub(crate) const WALK: f64 = 2.1;
pub(crate) const CROUCH_SPEED: f64 = 1.9;
const ACCEL: f64 = 14.0;
const FRICTION: f64 = 10.0;
const STOP_SPEED: f64 = 3.5;
const AIR_WISH_CAP: f64 = 0.57;
const AIR_ACCEL: f64 = 12.0;
// 0.26 s to crouch: matched by the transition clip.
const STANCE_RATE: f64 = 2.2;
const MIN_ACCEL_SPEED: f64 = 5.0;
// Resting exactly on a face would count as overlap after rounding, and the vertical pass would lift the
// player onto the box.
const SKIN: f64 = 1e-6;
// Over the 0.31 m lip from a container onto a high cube beside it.
pub const STEP_UP: f64 = 0.45;
// How far below a grounded body on the land the land is still followed down, not fallen to: the land's own
// drop, not a step.
const LAND_FOLLOW: f64 = 0.3;
const BACK_FACTOR: f64 = 0.8;
/// A standing walk or jog's top speed straight sideways, as a share of forward; between directions it
/// blends by the squared sideways share of the unit wish, and it multiplies the backwards cut.
const SIDE_FACTOR: f64 = 0.8;
const TRAVERSE_MIN: f64 = 0.3;
const TRAVERSE_MAX: f64 = 1.75;
const TRAVERSE_REACH: f64 = 0.5;
const VAULT_DEPTH: f64 = 1.0;
const TRAVERSE_FACING: f64 = 0.57;
const LEDGE_INSET: f64 = 0.25;
const AIR_REACH: f64 = 2.1;
const FOOT: f64 = 0.1;
const EDGE_SLIP: f64 = 2.0;
const SAG_RATE: f64 = 5.0;
const STAND_RECOVER: f64 = 0.25;
const STEEP: f64 = 1.0;
const AIR_LOWEST: f64 = 0.1;
const PROBE_STEP: f64 = 0.05;
const PROBE_DEPTH: f64 = 3.0;
const ENTER_SLACK: f64 = 0.2;
const CATCH_LIMIT: f64 = 0.6;
const CATCH_STEP: f64 = 1.0 / 32.0;
const THIN_MARGIN: f64 = 0.12;
const MIN_LEDGE_DEPTH: f64 = 0.2;
const VAULT_CLEAR: f64 = 0.15;
const VAULT_MIN_REACH: f64 = 1.2;
const CLEAR_LIFT: f64 = 0.8;
const CLEAR_LIFT_SPAN: f64 = 0.19;
/// A vault waits at the wall's face until its feet are no further than this under the top.
const FEET_UNDER: f64 = 0.28;
const VAULT_EXIT: f64 = 0.8;
const SPRINT_FORWARD: f64 = 0.5;
const EYE_SLACK: f64 = 0.05;
const SLIP_START: f64 = 0.85;
const SLIP_SPAN: f64 = 0.3;
const VAULT_RUN: f64 = 0.9;
const REACH_FORWARD: f64 = 0.3;
const REACH_RISE: f64 = 0.6;
const STACK_TRIES: f64 = 4.0;
const SNAP_DOWN: f64 = 0.02;
const FINE: f64 = 0.01;
/// The camera's ease over a step up or down: a critically damped spring of this rate, per second.
const STEP_EASE_RATE: f64 = 60.0;
const CAMERA_MARGIN: f64 = 0.1;
/// Seconds after standing up from a crouch before crouch can be entered again.
const CROUCH_AGAIN: f64 = 0.2;
/// Seconds on the ground after a jump lands before the next one.
const JUMP_AGAIN: f64 = 0.15;
/// Seconds of unbroken sprint to build from the jog speed to the sprint speed.
const SPRINT_BUILD: f64 = 1.0;
/// Slope along the direction of travel below which the ground costs and gives nothing.
const CLIMB_FREE: f64 = 0.2;
const CLIMB_LOSS: f64 = 0.15;
const DESCENT_GAIN: f64 = 0.05;
/// Running downhill a sprint builds faster, up to 1 + DESCENT_BUILD times as fast from a slope of
/// DESCENT_BUILD_AT.
const DESCENT_BUILD: f64 = 2.0;
const DESCENT_BUILD_AT: f64 = 0.4;

/// The eye over the feet, settled in each stance: crouched, where the drawn head's eyes are in its idle
/// aimed pose, so a head that shows over cover sees over it.
const STAND_EYE: f64 = 1.62;
const CROUCH_EYE: f64 = 1.21;
/// The lowest eye: a body held or vaulting under something low has its eye below a crouch's, and is drawn on
/// the way to lying.
pub const LOW_EYE: f64 = 0.35;
/// The top of a head above its eye, metres.
pub const HEAD_TOP: f64 = 0.15;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Stance {
    Stand = 0,
    Crouch = 1,
}
impl Stance {
    pub fn height(self) -> f64 {
        [1.8, 1.25][self as usize]
    }
    pub const fn eye(self) -> f64 {
        [STAND_EYE, CROUCH_EYE][self as usize]
    }
    pub fn from_index(i: f64) -> Stance {
        if i == 1.0 {
            Stance::Crouch
        } else {
            Stance::Stand
        }
    }
}

/// The settled eyes stance changes are paced on: the eye goes between two stances in as many ticks as
/// it takes at STANCE_RATE between these.
const PACED_EYE: [f64; 3] = [1.62, 1.05, 0.3];

/// Maps `v` between two scales piecewise through each stance's pair, each stance's own value exactly.
fn rescale(v: f64, from: [f64; 3], to: [f64; 3]) -> f64 {
    if let Some(i) = from.iter().position(|&f| f == v) {
        return to[i];
    }
    let (hi, lo) = if v >= from[1] { (0, 1) } else { (1, 2) };
    to[lo] + (v - from[lo]) * (to[hi] - to[lo]) / (from[hi] - from[lo])
}
/// Where an eye stands between the stances, on the paced scale: how tall the body stands, whatever its
/// drawn eye.
pub fn posture(eye: f64) -> f64 {
    rescale(eye, [STAND_EYE, CROUCH_EYE, LOW_EYE], PACED_EYE)
}
/// The eye a tick of `dt` brings from `eye` toward stance `to`'s.
pub(crate) fn eye_toward(eye: f64, to: Stance, dt: f64) -> f64 {
    let (at, goal) = (posture(eye), PACED_EYE[to as usize]);
    rescale(
        at + jmax(-STANCE_RATE * dt, jmin(STANCE_RATE * dt, goal - at)),
        PACED_EYE,
        [STAND_EYE, CROUCH_EYE, LOW_EYE],
    )
}
/// Whether the eye is further than EYE_SLACK from stance `s`'s on the paced scale.
fn eye_off(eye: f64, s: Stance) -> bool {
    (posture(eye) - PACED_EYE[s as usize]).abs() > EYE_SLACK
}

pub struct Traversal {
    pub over: bool,
    pub fits: f64,
    pub seconds: f64,
    pub rise: [f64; 9],
    pub advance: [f64; 9],
}
/// `u²(3 - 2u)` at nine even times: how far along a climb goes, then how high one onto a ledge, up by five eighths of its
/// time, and one over a wall, up by half its time and down from five eighths on. Over a high one they are up by three
/// eighths, or their feet would go deep into it.
const ALONG: [f64; 9] = [0.0, 0.043, 0.156, 0.316, 0.5, 0.684, 0.844, 0.957, 1.0];
const ONTO: [f64; 9] = [0.0, 0.104, 0.352, 0.648, 0.896, 1.0, 1.0, 1.0, 1.0];
const OVER: [f64; 9] = [0.0, 0.156, 0.5, 0.844, 1.0, 1.0, 0.741, 0.259, 0.0];
const OVER_HIGH: [f64; 9] = [0.0, 0.259, 0.741, 1.0, 1.0, 1.0, 0.741, 0.259, 0.0];
pub const TRAVERSALS: [Traversal; 6] = [
    Traversal { over: false, fits: 0.4, seconds: 0.3, rise: ONTO, advance: ALONG },
    Traversal { over: false, fits: 0.8, seconds: 0.67, rise: ONTO, advance: ALONG },
    Traversal { over: false, fits: 1.6, seconds: 0.67, rise: ONTO, advance: ALONG },
    Traversal { over: true, fits: 0.4, seconds: 0.67, rise: OVER, advance: ALONG },
    Traversal { over: true, fits: 0.8, seconds: 0.67, rise: OVER, advance: ALONG },
    Traversal { over: true, fits: 1.6, seconds: 1.67, rise: OVER_HIGH, advance: ALONG },
];

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Traversing {
    pub kind: usize,
    pub t: f64,
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub dx: f64,
    pub dz: f64,
    pub height: f64,
    pub travel: f64,
    pub crouch: bool,
    pub clear: f64,
    pub sag: f64,
}

impl Traversing {
    /// How far through the climb, 0 to 1, at its time `t`.
    pub fn progress(&self) -> f64 {
        jmin(1.0, self.t / TRAVERSALS[self.kind].seconds)
    }
}

/// Whether a climb this far through is over after the tick that took it there.
fn ends(u: f64) -> bool {
    u >= 1.0
}

#[derive(Clone, Copy, Debug)]
pub struct Bx {
    pub min: [f64; 3],
    pub max: [f64; 3],
}

/// A round shape (a trunk or thick limb): the points within `r` of the segment a..b.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Capsule {
    pub a: [f64; 3],
    pub b: [f64; 3],
    pub r: f64,
}
impl Capsule {
    pub fn bounds(&self) -> Bx {
        let (a, b, r) = (self.a, self.b, self.r);
        Bx {
            min: [jmin(a[0], b[0]) - r, jmin(a[1], b[1]) - r, jmin(a[2], b[2]) - r],
            max: [jmax(a[0], b[0]) + r, jmax(a[1], b[1]) + r, jmax(a[2], b[2]) + r],
        }
    }
    /// Whether p is inside the shape or on its surface.
    pub fn holds(&self, p: [f64; 3]) -> bool {
        let (ba, pa) = (
            [self.b[0] - self.a[0], self.b[1] - self.a[1], self.b[2] - self.a[2]],
            [p[0] - self.a[0], p[1] - self.a[1], p[2] - self.a[2]],
        );
        let baba = ba[0] * ba[0] + ba[1] * ba[1] + ba[2] * ba[2];
        let along =
            if baba > 0.0 { jmin(jmax((ba[0] * pa[0] + ba[1] * pa[1] + ba[2] * pa[2]) / baba, 0.0), 1.0) } else { 0.0 };
        let off = [pa[0] - ba[0] * along, pa[1] - ba[1] * along, pa[2] - ba[2] * along];
        off[0] * off[0] + off[1] * off[1] + off[2] * off[2] <= self.r * self.r
    }
}

#[derive(Default)]
pub struct World {
    pub boxes: Vec<Bx>,
    pub floor: f64,
    pub terrain: Option<TerrainSpec>,
    /// Boxes no climb, vault or ledge uses (a tree's trunk), by place in `boxes`, ascending.
    pub sheer: Vec<usize>,
    /// Boxes only bodies meet (a tree's body boxes, inside its drawn stem), by place in `boxes`,
    /// ascending.
    pub body_only: Vec<usize>,
    /// Boxes only lines meet (a piece's drawn shape, inside its body-only plain box), by place in `boxes`,
    /// ascending.
    pub shot_only: Vec<usize>,
    pub capsules: Vec<Capsule>,
    /// Each box's material (material::MATERIALS), by place in `boxes`; empty for a world that names none.
    pub materials: Vec<u8>,
    /// Boxes standing for hollow things (a closed container, a crate), by place in `boxes`, ascending: a
    /// line through one crosses only its near and far skin (material::SKIN).
    pub hollow: Vec<usize>,
    /// The world file's ladders. Nobody climbs one: only the world's hash reads them.
    pub ladders: Vec<[f64; 7]>,
    /// The level of this world's water; none where there is no sea.
    pub sea: Option<f64>,
    /// Built from `boxes` on first use; `reindex` after changing them in place. Not part of the world's
    /// hash.
    pub index: OnceLock<BoxIndex>,
    /// Built from the capsules' bounds on first use. Not part of the world's hash.
    pub capsule_index: OnceLock<BoxIndex>,
}

impl World {
    pub fn box_index(&self) -> &BoxIndex {
        self.index.get_or_init(|| BoxIndex::build(&self.boxes))
    }
    pub fn capsule_index(&self) -> &BoxIndex {
        self.capsule_index
            .get_or_init(|| BoxIndex::build(&self.capsules.iter().map(Capsule::bounds).collect::<Vec<_>>()))
    }
    pub fn is_sheer(&self, i: usize) -> bool {
        !self.sheer.is_empty() && self.sheer.binary_search(&i).is_ok()
    }
    /// Whether box i stops lines: every box but the body-only ones.
    pub fn stops_lines(&self, i: usize) -> bool {
        self.body_only.is_empty() || self.body_only.binary_search(&i).is_err()
    }
    /// Whether bodies meet box i: every box but the shot-only ones.
    pub fn meets_bodies(&self, i: usize) -> bool {
        self.shot_only.is_empty() || self.shot_only.binary_search(&i).is_err()
    }
    pub fn is_hollow(&self, i: usize) -> bool {
        !self.hollow.is_empty() && self.hollow.binary_search(&i).is_ok()
    }
    /// Box i as bodies meet it: a sheer box has no top, so nothing stands on, steps onto or lands on it.
    pub fn body(&self, i: usize) -> Bx {
        let b = self.boxes[i];
        if self.is_sheer(i) {
            Bx { min: b.min, max: [b.max[0], INF, b.max[2]] }
        } else {
            b
        }
    }
    /// Boxes bodies meet whose x, z span may meet the rectangle between x0, x1 and z0, z1, ascending.
    pub fn near(&self, x0: f64, x1: f64, z0: f64, z1: f64) -> impl Iterator<Item = usize> + '_ {
        self.near_lines(x0, x1, z0, z1).filter(|&i| self.meets_bodies(i))
    }
    /// Every box, shot-only ones too, whose x, z span may meet the rectangle between x0, x1 and z0, z1,
    /// ascending.
    pub fn near_lines(&self, x0: f64, x1: f64, z0: f64, z1: f64) -> Near<'_> {
        self.box_index().near(self.boxes.len(), x0, x1, z0, z1)
    }
    /// Boxes whose x, z span may meet the segment a..b, ascending.
    pub fn along(&self, a: [f64; 3], b: [f64; 3]) -> Near<'_> {
        self.box_index().along(self.boxes.len(), a, b)
    }
    /// Capsules whose x, z span may meet the segment a..b, ascending.
    pub fn capsules_along(&self, a: [f64; 3], b: [f64; 3]) -> Near<'_> {
        self.capsule_index().along(self.capsules.len(), a, b)
    }
}

/// The sea's level, how deep feet hang under it while swimming (eyes just over the
/// surface), the speed of a stroke, how fast a swimmer gathers and loses it, and how water takes a fall.
pub const SEA: f64 = -12.0;
pub const SWIM_DEPTH: f64 = 1.3;
pub const SWIM_SPEED: f64 = 2.2;
const SWIM_ACCEL: f64 = 4.0;
const SWIM_DRAG: f64 = 2.0;
const SWIM_RISE: f64 = 1.5;
const SWIM_SETTLE: f64 = 6.0;
/// A swimmer's posture (swim_posture): forward stick past SWIM_STROKE_INPUT strokes it flat (a front
/// crawl), the posture running between treading (0) and flat (1) in SWIM_FLAT_TIME.
pub const SWIM_STROKE_INPUT: f64 = 0.3;
pub const SWIM_FLAT_TIME: f64 = 0.4;
pub const SWIM_PITCH_RATE: f64 = 2.5;
pub const SWIM_PITCH_MAX: f64 = 1.0;
pub const SWIM_SHOULDER: f64 = 1.3;
pub const SWIM_SINK: f64 = 0.15;
pub const SWIM_EYE_LEVEL: f64 = 1.48;
pub const SWIM_EYE_AHEAD: f64 = 0.33;
pub const SWIM_NECK_AHEAD: f64 = 0.23;
/// How far over the water a body's eyes stay: in the shallows it does not crouch under the surface.
const HEAD_CLEAR: f64 = 0.15;

/// The height feet float at in this world's water.
pub fn float_at(w: &World) -> f64 {
    w.sea.map_or(-INF, |sea| sea - SWIM_DEPTH)
}

/// Whether a body is swimming: off the ground with its feet at or under the float line, or on a bed under
/// it (a diver that touched the bottom is lifted off it again on its next tick).
pub fn swimming(w: &World, s: &MoveState) -> bool {
    swims(w.sea, s.y, s.grounded, s.traverse.is_some())
}
/// `swimming` for feet at `y` in a sea at `sea`.
pub fn swims(sea: Option<f64>, y: f64, grounded: bool, climbing: bool) -> bool {
    let float = sea.map_or(-INF, |sea| sea - SWIM_DEPTH);
    !climbing && (y < float || (!grounded && y <= float + SNAP_DOWN))
}

/// Whether a body's eyes are under the sea: only then does it spend breath.
pub fn under_water(w: &World, s: &MoveState) -> bool {
    w.sea.is_some_and(|sea| crate::player::eye_height(s) < sea)
}
/// How far a swimmer's eye is under and ahead of the upright eye over its feet.
pub fn swim_eye(s: &MoveState) -> (f64, f64) {
    let (flat, head) = (s.swim_flat, swim_turns(s.swim_flat, s.swim_pitch).1);
    let (up, ahead, (sh, ch)) =
        (SWIM_EYE_LEVEL - SWIM_SHOULDER, SWIM_EYE_AHEAD - SWIM_NECK_AHEAD, (sin(head), 1.0 - cos(head)));
    ((s.eye - SWIM_EYE_LEVEL) * flat + up * ch + ahead * sh, SWIM_EYE_AHEAD * flat + up * sh - ahead * ch)
}

pub fn ground_at(w: &World, x: f64, z: f64) -> f64 {
    match &w.terrain {
        Some(t) => terrain_height(t, x, z),
        None => w.floor,
    }
}

/// `sprint` is the key, held or toggled on, and off while firing or aiming has ended the run.
#[derive(Clone, Copy, Debug)]
pub struct MoveInput {
    pub forward: f64,
    pub right: f64,
    pub yaw: f64,
    pub jump: bool,
    pub mantle: bool,
    pub sprint: bool,
    pub walk: bool,
    pub stance: Stance,
}

#[derive(Clone, Copy, Debug)]
pub struct MoveState {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub vx: f64,
    pub vy: f64,
    pub vz: f64,
    pub stance: Stance,
    pub eye: f64,
    pub grounded: bool,
    pub sprinting: bool,
    pub jump_held: bool,
    pub mantle_held: bool,
    pub reaching: bool,
    pub recover: f64,
    pub traverse: Option<Traversing>,
    /// Seconds still owed after a jump lands before the next; below zero while that jump is in the air.
    pub jump_wait: f64,
    /// Metres the first-person camera is from the true eye after a step up or down (below it going up),
    /// and its rate: a view value only; shots, hit shapes and sight use the true eye.
    pub step_ease: f64,
    pub step_ease_rate: f64,
    /// The swim posture, 0 treading to 1 flat, and the flat body's pitch (radians, up positive), stepped
    /// by swim_posture.
    pub swim_flat: f64,
    pub swim_pitch: f64,
    /// Where the eye would stand had it not followed a vaulting body down, until the eye is there too: the
    /// rules time the stand-up by it (`stood`), so a vault moves the view and not the body.
    pub risen: Option<f64>,
}

impl MoveState {
    /// The eye the rules read for how far the body stands: its own, but after a vault the one the stand-up
    /// alone gives.
    pub fn stood(&self) -> f64 {
        self.risen.unwrap_or(self.eye)
    }
    /// A tick of the eye toward stance `to`'s, `risen` with it.
    fn ease_eye(&mut self, to: Stance, dt: f64) {
        self.eye = eye_toward(self.eye, to, dt);
        self.risen = self.risen.map(|e| eye_toward(e, to, dt)).filter(|&e| e != self.eye);
    }
}

pub fn spawn(x: f64, y: f64, z: f64) -> MoveState {
    MoveState {
        x,
        y,
        z,
        vx: 0.0,
        vy: 0.0,
        vz: 0.0,
        stance: Stance::Stand,
        eye: Stance::Stand.eye(),
        grounded: false,
        sprinting: false,
        jump_held: false,
        mantle_held: false,
        reaching: false,
        recover: 0.0,
        traverse: None,
        jump_wait: 0.0,
        step_ease: 0.0,
        step_ease_rate: 0.0,
        swim_flat: 0.0,
        swim_pitch: 0.0,
        risen: None,
    }
}

/// Ground standing higher than `y` lifts the body onto it: true where that would put the body into a box
/// overhead.
fn lifted_into_box(w: &World, x: f64, y: f64, z: f64, height: f64, skip: &dyn Fn(usize) -> bool) -> bool {
    let g = ground_at(w, x, z);
    g > y && overlaps_but(w, x, g, z, height, skip).is_some()
}

fn touches(b: &Bx, x: f64, y: f64, z: f64, height: f64) -> bool {
    x + RADIUS > b.min[0]
        && x - RADIUS < b.max[0]
        && z + RADIUS > b.min[2]
        && z - RADIUS < b.max[2]
        && y + height > b.min[1]
        && y < b.max[1]
}

fn overlaps(w: &World, x: f64, y: f64, z: f64, height: f64) -> Option<Bx> {
    overlaps_but(w, x, y, z, height, &|_| false)
}

/// As `overlaps`, leaving out the boxes `skip` names.
fn overlaps_but(w: &World, x: f64, y: f64, z: f64, height: f64, skip: &dyn Fn(usize) -> bool) -> Option<Bx> {
    w.near(x - RADIUS, x + RADIUS, z - RADIUS, z + RADIUS)
        .filter(|&i| !skip(i))
        .map(|i| w.body(i))
        .find(|b| touches(b, x, y, z, height))
}

/// Everything a body at (x, y, z) overlaps, taken together so no answer depends on the order boxes are
/// listed in.
struct Hits {
    top: f64,
    under: f64,
    lo: [f64; 2],
    hi: [f64; 2],
    ground: f64,
}

fn hits(w: &World, x: f64, y: f64, z: f64, height: f64, feet: f64) -> Option<Hits> {
    hits_but(w, x, y, z, height, feet, &|_| false)
}

/// As `hits`, leaving out the boxes `skip` names.
fn hits_but(w: &World, x: f64, y: f64, z: f64, height: f64, feet: f64, skip: &dyn Fn(usize) -> bool) -> Option<Hits> {
    let mut h: Option<Hits> = None;
    for i in w.near(x - RADIUS, x + RADIUS, z - RADIUS, z + RADIUS) {
        let b = &w.body(i);
        if !touches(b, x, y, z, height) || skip(i) {
            continue;
        }
        let ground = if b.max[1] <= feet + SKIN { b.max[1] } else { -INF };
        h = Some(match h {
            None => Hits { top: b.max[1], under: b.min[1], lo: [b.min[0], b.min[2]], hi: [b.max[0], b.max[2]], ground },
            Some(o) => Hits {
                top: jmax(o.top, b.max[1]),
                under: jmin(o.under, b.min[1]),
                lo: [jmin(o.lo[0], b.min[0]), jmin(o.lo[1], b.min[2])],
                hi: [jmax(o.hi[0], b.max[0]), jmax(o.hi[1], b.max[2])],
                ground: jmax(o.ground, ground),
            },
        });
    }
    h
}

/// Lands a body at `y` and lifts it onto any ground (a top at or below `feet`) it still overlaps there.
fn settle(w: &World, x: f64, mut y: f64, z: f64, height: f64, feet: f64) -> f64 {
    let mut tries = 1.0;
    while tries < STACK_TRIES {
        match hits(w, x, y, z, height, feet) {
            Some(h) if h.ground > y => {
                y = h.ground;
                tries += 1.0
            }
            _ => break,
        }
    }
    y
}

/// The highest ground at or below feet at `y`: a box top less than `reach` under them, or the land less
/// than `land`.
fn support(w: &World, x: f64, y: f64, z: f64, height: f64, reach: f64, land: f64) -> Option<f64> {
    let g = ground_at(w, x, z);
    let at = jmax(hits(w, x, y - reach, z, height, y).map_or(-INF, |h| h.ground), if y - g < land { g } else { -INF });
    if at == -INF {
        None
    } else {
        Some(settle(w, x, at, z, height, y))
    }
}

fn sample(curve: &[f64; 9], u: f64) -> f64 {
    let f = jmin(jmax(u, 0.0), 1.0) * 8.0;
    let i = jmin(f.floor(), 7.0);
    let k = i as usize;
    curve[k] + (curve[k + 1] - curve[k]) * (f - i)
}

/// The climb or vault ahead that `ok` allows, the vault first when `prefer_over` or the wall is thin.
fn find_traversal(
    w: &World,
    s: &MoveState,
    aim_x: f64,
    aim_z: f64,
    prefer_over: bool,
    ok: impl Fn(&Traversing) -> bool,
) -> Option<Traversing> {
    let lowest = if s.grounded { TRAVERSE_MIN } else { AIR_LOWEST };
    // Its faces set the climb's way, so between equal tops the box nearest the body wins, then the lesser
    // by its corners: never the order the boxes are listed in.
    let near = |b: &Bx| {
        let (ox, oz) =
            (jmax(b.min[0] - s.x, jmax(0.0, s.x - b.max[0])), jmax(b.min[2] - s.z, jmax(0.0, s.z - b.max[2])));
        ox * ox + oz * oz
    };
    let better = |b: &Bx, o: &Bx| -> bool {
        if b.max[1] != o.max[1] {
            return b.max[1] > o.max[1];
        }
        if near(b) != near(o) {
            return near(b) < near(o);
        }
        b.min.iter().chain(&b.max).zip(o.min.iter().chain(&o.max)).find(|(p, q)| p != q).is_some_and(|(p, q)| p < q)
    };
    // A solid the body is already in is not the one to climb: it would be found first, under the body,
    // with no face ahead, and hide the wall beyond it.
    let solid = |x: f64, z: f64| -> Option<Bx> {
        let mut found: Option<Bx> = None;
        for i in w.near(x, x, z, z) {
            let b = &w.boxes[i];
            if x > b.min[0]
                && x < b.max[0]
                && z > b.min[2]
                && z < b.max[2]
                && b.min[1] < s.y + Stance::Stand.height()
                && b.max[1] - s.y >= lowest
                && !touches(&w.body(i), s.x, s.y, s.z, s.stance.height())
                && found.is_none_or(|o| better(b, &o))
            {
                found = Some(*b)
            }
        }
        found
    };
    let mut hit = None;
    let mut d = 0.0;
    while d <= RADIUS + TRAVERSE_REACH && hit.is_none() {
        hit = solid(s.x + aim_x * d, s.z + aim_z * d);
        d += PROBE_STEP;
    }
    let hit = hit?;
    let (mut dx, mut dz, mut facing) = (0.0, 0.0, TRAVERSE_FACING);
    for (nx, nz, outside) in [
        (1.0, 0.0, s.x <= hit.min[0]),
        (-1.0, 0.0, s.x >= hit.max[0]),
        (0.0, 1.0, s.z <= hit.min[2]),
        (0.0, -1.0, s.z >= hit.max[2]),
    ] {
        let dot = nx * aim_x + nz * aim_z;
        if outside && dot > facing {
            dx = nx;
            dz = nz;
            facing = dot;
        }
    }
    if dx == 0.0 && dz == 0.0 {
        return None;
    }

    let top_at = |d: f64| solid(s.x + dx * d, s.z + dz * d).map_or(-INF, |b| b.max[1]);
    let (mut enter, mut exit, mut top) = (-1.0, -1.0, -INF);
    let mut d = 0.0;
    while d <= PROBE_DEPTH {
        let here = top_at(d);
        if enter < 0.0 {
            if here > -INF {
                enter = d
            } else if d > RADIUS + TRAVERSE_REACH + ENTER_SLACK {
                return None;
            }
        } else if here == -INF {
            exit = d;
            break;
        }
        if enter >= 0.0 {
            top = jmax(top, here)
        }
        d += PROBE_STEP;
    }
    if enter < 0.0 {
        return None;
    }
    let base = if s.grounded { s.y } else { floor_under(w, s.x, s.z, s.y) };
    let height = top - base;
    let limit = if s.grounded { TRAVERSE_MAX } else { AIR_REACH };
    let pick = |over: bool, rise: f64| -> usize {
        let mut best: isize = -1;
        for (i, t) in TRAVERSALS.iter().enumerate() {
            if t.over == over && (best < 0 || (t.fits - rise).abs() < (TRAVERSALS[best as usize].fits - rise).abs()) {
                best = i as isize
            }
        }
        best as usize
    };
    let room = |d: f64, y: f64| -> Option<Stance> {
        let fits = |h: f64| {
            overlaps(w, s.x + dx * d, y, s.z + dz * d, h).is_none()
                && !lifted_into_box(w, s.x + dx * d, y, s.z + dz * d, h, &|_| false)
        };
        if fits(Stance::Stand.height()) {
            Some(Stance::Stand)
        } else if fits(Stance::Crouch.height()) {
            Some(Stance::Crouch)
        } else {
            None
        }
    };
    let begin = |kind: usize, reach: f64, rise: f64, fit: Stance| -> Traversing {
        let t = &TRAVERSALS[kind];
        let (mut from, mut rise) = (base, rise);
        if !s.grounded && !t.over && rise > t.fits {
            from = base + rise - t.fits;
            rise = t.fits;
        }
        let mut u = 0.0;
        while u < CATCH_LIMIT && sample(&t.rise, u) * rise < s.y - from {
            u += CATCH_STEP
        }
        let done = sample(&t.advance, u);
        let travel = reach / (1.0 - done);
        Traversing {
            kind,
            t: u * t.seconds,
            x: s.x - dx * done * travel,
            y: from,
            z: s.z - dz * done * travel,
            dx,
            dz,
            height: rise,
            travel,
            crouch: fit == Stance::Crouch,
            sag: jmin(0.0, s.y - from - sample(&t.rise, u) * rise),
            // The face lies up to a probe's step before `enter`.
            clear: jmax(0.0, enter - if t.over { PROBE_STEP } else { RADIUS }) + done * travel,
        }
    };
    let (mut up, mut over) = (None, None);
    let depth = if exit < 0.0 { INF } else { exit - enter };
    let thin = depth < 2.0 * (RADIUS + THIN_MARGIN);
    let onto = enter + if thin { depth / 2.0 } else { jmin(LEDGE_INSET, depth / 2.0) };
    let ledge = jmax(jmax(top_at(onto - RADIUS), top_at(onto)), top_at(onto + RADIUS));
    // A climb is judged by the ledge it stands on, a vault by all it clears; a vault lands no higher than
    // a step.
    if depth >= MIN_LEDGE_DEPTH && ledge > -INF && ledge - s.y <= limit && ledge - base >= TRAVERSE_MIN {
        if let Some(fit) = room(onto, ledge + SKIN) {
            up = Some(begin(pick(false, ledge - base), onto, ledge - base, fit))
        }
    }
    let reach = jmax(exit + RADIUS + VAULT_CLEAR, VAULT_MIN_REACH);
    if exit >= 0.0
        && depth <= VAULT_DEPTH
        && top - s.y <= limit
        && height >= TRAVERSE_MIN
        && height <= TRAVERSE_MAX
        && ground_at(w, s.x + dx * reach, s.z + dz * reach) - base <= STEP_UP
    {
        // A caught vault may drop past a step on its far side: the catch's scratch run (`settles`) judges
        // that landing.
        if let Some(fit) = room(reach, base + SKIN) {
            over = Some(begin(pick(true, height), reach, height, fit))
        }
    }
    // Neither passes a sheer box: the ledge or wall itself, or one its footprint meets anywhere on the
    // way.
    if !w.sheer.is_empty() {
        up = up.filter(|t| !sweeps_sheer(w, s, t));
        over = over.filter(|t| !sweeps_sheer(w, s, t));
    }
    // From inside a solid the probe passes the solids the body is in, so what it finds can lie under
    // others the way up runs through (the steps of a stair over its head).
    if overlaps(w, s.x, s.y, s.z, s.stance.height()).is_some() {
        up = up.filter(|t| !path_enters(w, s, t));
        over = over.filter(|t| !path_enters(w, s, t));
    }
    // `ok` may be costly: the second choice is judged only when the first is refused.
    if prefer_over || thin {
        over.filter(&ok).or_else(|| up.filter(&ok))
    } else {
        up.filter(&ok).or_else(|| over.filter(&ok))
    }
}

#[cfg(any(feature = "bots", test))]
/// Where the climb or vault a mantle press on the ground at `s` takes, facing (aim_x, aim_z) at a walk or
/// at a run (`run`), sets the body down, and whether it goes over.
pub fn mantle_end(w: &World, s: &MoveState, aim_x: f64, aim_z: f64, run: bool) -> Option<([f64; 3], bool)> {
    find_traversal(w, s, aim_x, aim_z, run, |_| true).map(|t| {
        let (x, y, z) = end_of(&t);
        ([x, y, z], TRAVERSALS[t.kind].over)
    })
}

/// Whether the rectangle the body's circle covers from where it stands to where `tr` ends meets a sheer
/// box's footprint, at any height: a sheer box is a wall without top, so nothing passes over it.
fn sweeps_sheer(w: &World, s: &MoveState, tr: &Traversing) -> bool {
    let (ex, _, ez) = end_of(tr);
    sheer_between(w, s.x, s.z, ex, ez)
}

/// Whether `tr`, stepped at TICK as `moved` steps it, puts the body `s` into a solid it was not in the
/// tick before and that lies wholly above its head standing where it began.
fn path_enters(w: &World, s: &MoveState, tr: &Traversing) -> bool {
    let above = s.y + Stance::Stand.height();
    let (mut t, mut was) = (*tr, (s.x, s.y, s.z, s.stance.height()));
    loop {
        t.t += TICK;
        let u = t.progress();
        let (forward, lift) = traverse_at(&t, u);
        t.sag = jmin(0.0, t.sag + SAG_RATE * TICK);
        let (x, z) = (t.x + t.dx * forward, t.z + t.dz * forward);
        let y = jmax(t.y + lift * t.height + t.sag, ground_at(w, x, z));
        let height = if ends(u) && t.crouch { Stance::Crouch.height() } else { Stance::Stand.height() };
        let (px, py, pz, ph) = was;
        if overlaps_but(w, x, y, z, height, &|i| w.boxes[i].min[1] < above || touches(&w.body(i), px, py, pz, ph))
            .is_some()
        {
            return true;
        }
        if ends(u) {
            return false;
        }
        was = (x, y, z, height);
    }
}

/// Whether the rectangle a body's circle covers moving from (x0, z0) to (x1, z1) meets a sheer box's
/// footprint.
pub fn sheer_between(w: &World, x0: f64, z0: f64, x1: f64, z1: f64) -> bool {
    if w.sheer.is_empty() {
        return false;
    }
    let (lx, hx, lz, hz) = (jmin(x0, x1) - RADIUS, jmax(x0, x1) + RADIUS, jmin(z0, z1) - RADIUS, jmax(z0, z1) + RADIUS);
    w.near(lx, hx, lz, hz).any(|i| {
        let b = &w.boxes[i];
        w.is_sheer(i) && hx > b.min[0] && lx < b.max[0] && hz > b.min[2] && lz < b.max[2]
    })
}

/// How far along its direction and how far up its height a traversal has the body at `u` of its time.
fn traverse_at(tr: &Traversing, u: f64) -> (f64, f64) {
    let kind = &TRAVERSALS[tr.kind];
    let lift = sample(&kind.rise, u);
    let raw = sample(&kind.advance, u) * tr.travel;
    let on = if !kind.over {
        (lift - CLEAR_LIFT) / CLEAR_LIFT_SPAN
    } else if u < 0.5 {
        1.0 - (1.0 - lift) * tr.height / FEET_UNDER
    } else {
        1.0
    };
    (if raw <= tr.clear { raw } else { tr.clear + (raw - tr.clear) * jmax(0.0, jmin(1.0, on)) }, lift)
}

/// How high a vaulting eye that was at `was` a tick ago may be, to be under what hangs over the rest of
/// the way by the time it gets there, sinking no faster than CLIMB_SINK where there is time to.
fn vault_ceiling(w: &World, tr: &Traversing, feet: f64, was: f64, dt: f64) -> f64 {
    let (top, end, room) = (tr.y + tr.height, end_of(tr), Stance::Crouch.height() - Stance::Crouch.eye());
    let over = |b: &Bx, x: f64, z: f64| {
        x + EYE_MARGIN > b.min[0] && x - EYE_MARGIN < b.max[0] && z + EYE_MARGIN > b.min[2] && z - EYE_MARGIN < b.max[2]
    };
    let at = |t: f64| {
        let f = traverse_at(tr, jmin(1.0, t / TRAVERSALS[tr.kind].seconds)).0;
        (tr.x + tr.dx * f, tr.z + tr.dz * f)
    };
    let lands_under = |b: &Bx| b.min[1] > end.1 && over(b, end.0, end.2);
    let (x, z) = at(tr.t);
    // What hangs lower than the vault's top is come under only past the wall, as the feet come down: until
    // then the eye stays its own width over them and over what it is passing.
    let floor = w
        .near(x - EYE_MARGIN, x + EYE_MARGIN, z - EYE_MARGIN, z + EYE_MARGIN)
        .map(|i| &w.boxes[i])
        .filter(|b| b.min[1] <= feet && b.max[1] <= top + SKIN && over(b, x, z) && !lands_under(b))
        .fold(feet, |m, b| jmax(m, b.max[1]))
        + EYE_MARGIN;
    let mut most = INF;
    for i in w.near(
        jmin(x, end.0) - EYE_MARGIN,
        jmax(x, end.0) + EYE_MARGIN,
        jmin(z, end.2) - EYE_MARGIN,
        jmax(z, end.2) + EYE_MARGIN,
    ) {
        let b = &w.boxes[i];
        // What ends within the eye's own width of the vault's top is part of what is vaulted (a sloping
        // rail's next piece.
        let clears = b.min[1] > top + SKIN && b.max[1] > top + 2.0 * EYE_MARGIN;
        if !clears && !lands_under(b) {
            continue;
        }
        let under = b.min[1] - room;
        // In a gap lower than that the eye goes through the middle of it.
        let under = if clears { jmax(under, (top + b.min[1]) / 2.0) } else { under };
        let mut ahead = 0.0;
        loop {
            let (x, z) = at(tr.t + ahead);
            if over(b, x, z) {
                let cap = under + jmax(CLIMB_SINK, (was - under) / (ahead + dt)) * ahead;
                most = jmin(most, if clears { cap } else { jmax(cap, floor) });
                break;
            }
            if ends((tr.t + ahead) / TRAVERSALS[tr.kind].seconds) {
                break;
            }
            ahead += dt;
        }
    }
    // Caught in the air already under something, it eases down through it: in a solid for some ticks, but
    // never thrown.
    jmax(most, was - 2.0 * CLIMB_SINK * dt)
}

/// The highest of the land and the box tops under a body's footprint at (x, z) that is no higher than `y`.
pub(crate) fn floor_under(w: &World, x: f64, z: f64, y: f64) -> f64 {
    let mut top = ground_at(w, x, z);
    for i in w.near(x - RADIUS, x + RADIUS, z - RADIUS, z + RADIUS) {
        let b = &w.body(i);
        if x + RADIUS > b.min[0]
            && x - RADIUS < b.max[0]
            && z + RADIUS > b.min[2]
            && z - RADIUS < b.max[2]
            && b.max[1] <= y + SKIN
        {
            top = jmax(top, b.max[1])
        }
    }
    top
}

/// Where a climb or vault sets the body down.
fn end_of(tr: &Traversing) -> (f64, f64, f64) {
    let (forward, lift) = traverse_at(tr, 1.0);
    (tr.x + tr.dx * forward, tr.y + lift * tr.height, tr.z + tr.dz * forward)
}

/// The upward speed a body in the air at `vy` moves with through a tick of `dt`: the pull comes before the
/// move, so a landing meets the ground at this speed.
pub fn pulled(vy: f64, swim: bool, dt: f64) -> f64 {
    if swim {
        lifted(vy, SWIM_RISE, dt)
    } else {
        vy - GRAVITY * dt
    }
}
/// A swimmer's upward speed after a tick of `dt` settling from `vy` toward `to`.
fn lifted(vy: f64, to: f64, dt: f64) -> f64 {
    vy + (to - vy) * jmin(1.0, SWIM_SETTLE * dt)
}

/// Standing up starts the wait before the next crouch, unless a longer one is already running.
fn stood_up(s: &mut MoveState) {
    if s.recover < STAND_RECOVER {
        s.recover = STAND_RECOVER
    }
}

fn side_kept(share: f64) -> f64 {
    1.0 - (1.0 - SIDE_FACTOR) * share * share
}

/// The share of its top speed a standing walk or jog on the ground keeps for the sideways part of its
/// velocity at `yaw` (`moved`'s cut, read from the velocity), 1 for any other body.
pub fn side_cut(s: &MoveState, yaw: f64) -> f64 {
    let speed = hypot(s.vx, s.vz);
    if !walks(s) || speed == 0.0 {
        return 1.0;
    }
    side_kept((s.vx * cos(yaw) - s.vz * sin(yaw)) / speed)
}

/// A body's speed as the speed straight ahead on level ground its move matches.
pub fn gait(w: &World, s: &MoveState, yaw: f64) -> f64 {
    let v = hypot(s.vx, s.vz);
    if v == 0.0 {
        return v;
    }
    let ((slope_x, slope_z), f) = (ground_slope(w, s), -(s.vx * sin(yaw) + s.vz * cos(yaw)) / v);
    v / ((1.0 - (1.0 - BACK_FACTOR) * jmax(0.0, -f)) * side_cut(s, yaw) * hill((s.vx * slope_x + s.vz * slope_z) / v))
}

/// The slope of the land under a body standing on the land itself, not on a box above it; none for any
/// other body.
fn ground_slope(w: &World, s: &MoveState) -> (f64, f64) {
    match &w.terrain {
        Some(t) if s.grounded && s.y - terrain_height(t, s.x, s.z) < SNAP_DOWN => terrain_slope(t, s.x, s.z),
        _ => (0.0, 0.0),
    }
}

/// The share of its flat top speed a move keeps on ground rising `grade` along it (falling below 0).
pub(crate) fn hill(grade: f64) -> f64 {
    let over = jmin(1.0, jmax(0.0, (grade.abs() - CLIMB_FREE) / (STEEP * SLIP_START - CLIMB_FREE)));
    if grade > 0.0 {
        1.0 - CLIMB_LOSS * over
    } else {
        1.0 + DESCENT_GAIN * over
    }
}

/// The speed a gun's cone reads for a body, its gait on the scale of accuracy::PACE.
pub fn aim_pace(w: &World, s: &MoveState, input: &MoveInput) -> f64 {
    let v = hypot(s.vx, s.vz);
    if v == 0.0 {
        return 0.0;
    }
    let (sn, cs, (slope_x, slope_z)) = (sin(input.yaw), cos(input.yaw), ground_slope(w, s));
    let hill_at = |f: f64, r: f64| hill((-sn * f + cs * r) * slope_x + (-cs * f - sn * r) * slope_z);
    let (f, r) = (-(s.vx * sn + s.vz * cs) / v, (s.vx * cs - s.vz * sn) / v);
    let moving = paced_along(s.stance, v, f, r, hill_at(f, r));
    let unit = hypot(input.forward, input.right);
    if unit == 0.0 {
        return moving;
    }
    let (f, r, hill) = (input.forward / unit, input.right / unit, hill_at(input.forward / unit, input.right / unit));
    let top = max_speed(s, input)
        * (1.0 - (1.0 - BACK_FACTOR) * jmax(0.0, -f))
        * (if walks(s) { side_kept(r) } else { 1.0 })
        * hill;
    jmax(moving, paced_along(s.stance, jmin(v, top), f, r, hill))
}

/// `aim_pace` along one direction, (`f`, `r`) a unit share forward and right of the view, on ground giving
/// `hill`.
fn paced_along(stance: Stance, v: f64, f: f64, r: f64, hill: f64) -> f64 {
    let b = (1.0 - (1.0 - BACK_FACTOR) * jmax(0.0, -f)) * hill;
    let k = side_kept(r);
    let walk = (WALK * b * k, PACE[0] * b);
    let own = match stance {
        Stance::Crouch => (CROUCH_SPEED * b, CROUCH_SPEED * b),
        Stance::Stand => walk,
    };
    if v <= own.0 {
        return v * own.1 / own.0;
    }
    // Above a lower stance the walk counts in full once it leads that stance by what it leads the crouch
    // by straight ahead, from nothing where the two meet, so the reading has no step between directions.
    let lead = jmin(1.0, (walk.0 - own.0) / ((WALK - CROUCH_SPEED) * b));
    let rungs = [
        own,
        if lead > 0.0 { (walk.0, own.1 + (walk.1 - own.1) * lead) } else { own },
        (JOG * b * k, PACE[1] * b),
        (SPRINT * hill, PACE[2] * hill),
    ];
    for p in rungs.windows(2) {
        let ((lo, from), (hi, to)) = (p[0], p[1]);
        if hi > lo && v <= hi {
            return from + (to - from) * (v - lo) / (hi - lo);
        }
    }
    v * PACE[2] / SPRINT
}

/// A body standing on the ground and not sprinting: a walk or jog, the gaits cut for sideways.
pub fn walks(s: &MoveState) -> bool {
    s.stance == Stance::Stand && s.grounded && !s.sprinting
}

pub fn max_speed(s: &MoveState, input: &MoveInput) -> f64 {
    if s.stance == Stance::Crouch {
        return CROUCH_SPEED;
    }
    if s.sprinting {
        return SPRINT;
    }
    if input.walk {
        WALK
    } else if part_way(input) {
        jmin(JOG, WALK / hypot(input.forward, input.right))
    } else {
        JOG
    }
}

/// Whether the move asked for is shorter than any key's: standing, only a changed page sends one, and it
/// goes no faster than a walk and never sprints, or it would outrun a walk on a walk's quiet steps.
fn part_way(input: &MoveInput) -> bool {
    hypot(input.forward, input.right) < 1.0 - 1.0 / STICK_STEPS
}

/// One step of a body.
pub fn step(s: &mut MoveState, input: &MoveInput, w: &World, dt: f64) {
    // The wait a jump leaves is below zero until the jump lands; from there it runs out with time, on the
    // ground or off a kerb, so no step down shortens it.
    if s.jump_wait < 0.0 && s.grounded {
        s.jump_wait = -s.jump_wait
    }
    if s.jump_wait > 0.0 {
        s.jump_wait = jmax(0.0, s.jump_wait - dt)
    }
    moved(s, input, w, dt, true);
    // A ledge taken from a jump is not a landing: a climb owes nothing.
    if s.traverse.is_some() {
        s.jump_wait = 0.0
    }
    eased_eye(s, dt);
    swim_posture(s, input, w, dt);
}

/// The body's turns in the swim posture `flat` at `pitch`.
pub fn swim_turns(flat: f64, pitch: f64) -> (f64, f64) {
    (flat * (core::f64::consts::FRAC_PI_2 - pitch), flat * jmax(0.0, -pitch))
}

/// Steps the swim posture: toward flat while a swimmer strokes forward, toward treading otherwise, never
/// faster than SWIM_FLAT_TIME end to end.
fn swim_posture(s: &mut MoveState, input: &MoveInput, w: &World, dt: f64) {
    if !swimming(w, s) {
        (s.swim_flat, s.swim_pitch) = (0.0, 0.0);
        return;
    }
    let (to, k) = (if input.forward > SWIM_STROKE_INPUT { 1.0 } else { 0.0 }, dt / SWIM_FLAT_TIME);
    s.swim_flat = if to > s.swim_flat { jmin(to, s.swim_flat + k) } else { jmax(to, s.swim_flat - k) };
    let way = if s.y < float_at(w) - SNAP_DOWN {
        jmax(-SWIM_PITCH_MAX, jmin(SWIM_PITCH_MAX, atan2(s.vy, jmax(hypot(s.vx, s.vz), SWIM_SPEED / 2.0))))
    } else {
        0.0
    };
    let turn = SWIM_PITCH_RATE * dt;
    s.swim_pitch += jmax(-turn, jmin(turn, way - s.swim_pitch));
}

/// Settles the camera's step offset over `dt` (the spring's exact solution, so any dt agrees), through a
/// climb too so one begun mid-ease does not snap the view. Nothing the rules decide reads it.
fn eased_eye(s: &mut MoveState, dt: f64) {
    let (x, v, k) = (s.step_ease, s.step_ease_rate, STEP_EASE_RATE);
    let (e, c) = (exp(-k * dt), v + k * x);
    s.step_ease = (x + c * dt) * e;
    s.step_ease_rate = (v - k * c * dt) * e;
    // Above the true eye it only trails heights the body's own top has just cleared, so it needs no
    // ceiling check.
    let low = -jmax(0.0, s.eye - CAMERA_MARGIN);
    if s.step_ease < low {
        s.step_ease = low;
        s.step_ease_rate = 0.0
    }
    if s.step_ease.abs() < 1e-6 && s.step_ease_rate.abs() < 1e-4 {
        s.step_ease = 0.0;
        s.step_ease_rate = 0.0
    }
}

fn moved(s: &mut MoveState, input: &MoveInput, w: &World, dt: f64, catches: bool) {
    let mut input = *input;
    // In the water jump strokes up and a stance under standing strokes down, at a stroke's speed; neither,
    // it floats up.
    let stroke = if input.jump {
        SWIM_SPEED
    } else if input.stance != Stance::Stand {
        -SWIM_SPEED
    } else {
        SWIM_RISE
    };
    // Nobody crouches with their eyes under the water: in the shallows a body stands.
    if w.sea.is_some_and(|sea| input.stance == Stance::Crouch && s.y + Stance::Crouch.eye() < sea + HEAD_CLEAR) {
        input.stance = Stance::Stand
    }
    if let Some(mut tr) = s.traverse {
        let kind = &TRAVERSALS[tr.kind];
        tr.t += dt;
        let u = tr.progress();
        let (forward, lift) = traverse_at(&tr, u);
        let was = (s.y, s.y + s.eye);
        s.x = tr.x + tr.dx * forward;
        s.z = tr.z + tr.dz * forward;
        tr.sag = jmin(0.0, tr.sag + SAG_RATE * dt);
        s.y = jmax(tr.y + lift * tr.height + tr.sag, ground_at(w, s.x, s.z));
        s.vx = 0.0;
        s.vy = 0.0;
        s.vz = 0.0;
        s.grounded = false;
        s.sprinting = false;
        s.jump_held = input.jump;
        s.mantle_held = input.mantle;
        s.traverse = Some(tr);
        if tr.followed().is_some() {
            let eye = crate::hitbox::vault_eye_height(
                s,
                was,
                |v| tr.y + sample(&kind.rise, v) * tr.height + jmin(0.0, tr.sag + SAG_RATE * (v - u) * kind.seconds),
                dt,
            );
            s.eye = jmin(eye, vault_ceiling(w, &tr, s.y, was.1, dt) - s.y);
        }
        s.recover = jmax(0.0, s.recover - dt);
        if ends(u) {
            s.traverse = None;
            if tr.crouch {
                s.stance = Stance::Crouch
            }
            // On the ground only over something to stand on: a vault off a raised edge ends in the air.
            s.grounded = support(w, s.x, s.y, s.z, s.stance.height(), SNAP_DOWN, SNAP_DOWN).is_some();
            let g = ground_at(w, s.x, s.z);
            if !s.grounded
                && w.terrain.is_some()
                && s.y - g < STEP_UP
                && overlaps(w, s.x, g, s.z, s.stance.height()).is_none()
            {
                s.step_ease += s.y - g;
                s.y = g;
                s.grounded = true;
            }
            // A press reaches for one ledge: a vault that ends in the air does not catch the next (on the
            // ground the next tick clears it).
            if !s.grounded {
                s.reaching = false
            }
            if kind.over {
                s.vx = tr.dx * JOG * VAULT_EXIT;
                s.vz = tr.dz * JOG * VAULT_EXIT;
            }
        }
        let climbed = tr.followed().is_none();
        if climbed {
            s.eye = eye_toward(s.eye, s.stance, dt)
        }
        if s.traverse.is_none() {
            s.risen = (!climbed).then(|| eye_toward(STAND_EYE, s.stance, dt)).filter(|e| (e - s.eye).abs() > SKIN)
        }
        return;
    }

    // Out of its depth a body floats off the bed, upright, and stays so while it swims.
    let float = float_at(w);
    if s.y < float {
        s.grounded = false
    }
    let swim = swimming(w, s);
    if swim {
        input.stance = Stance::Stand;
        if s.stance != Stance::Stand {
            s.stance = Stance::Stand
        }
    }
    // The land's slope counts only for a player standing on the land itself, not on a box above it.
    let (slope_x, slope_z) = ground_slope(w, s);
    let steep = hypot(slope_x, slope_z);
    let slip = slip_at(steep);
    // At full slip (SLIP_START + SLIP_SPAN, a slope of 1.15) the land is too steep to stand on: nobody
    // goes up it.
    let too_steep = slip == 1.0 && unstandable(w, s.x, s.z);
    // A jump refused only for that leaves the key unspent, so a tap or a held key jumps from the first
    // ground it can.
    let mut refused = false;
    let entry = hypot(s.vx, s.vz);
    let just_stood =
        s.stance == Stance::Stand && input.stance == Stance::Crouch && s.recover > STAND_RECOVER - CROUCH_AGAIN;
    // Between standing and crouching, the head finishes one move before the next begins: tapping crouch
    // cannot shake it.
    let settling = eye_off(s.stood(), s.stance);
    // A solid the body is already in does not hold it down: only one its taller stance would newly reach.
    let (x, y, z, was) = (s.x, s.y, s.z, s.stance.height());
    if input.stance != s.stance
        && s.grounded
        && !just_stood
        && !settling
        && (input.stance.height() <= was
            || overlaps_but(w, x, y, z, input.stance.height(), &|i| touches(&w.body(i), x, y, z, was)).is_none())
    {
        if input.stance == Stance::Stand {
            stood_up(s)
        }
        s.stance = input.stance;
    }
    let height = s.stance.height();
    s.ease_eye(s.stance, dt);

    let (mut f, mut r) = (input.forward, input.right);
    let len = hypot(f, r);
    if len > 1.0 {
        f /= len;
        r /= len;
    }
    s.sprinting = input.sprint && s.stance == Stance::Stand && f > SPRINT_FORWARD && s.grounded && !part_way(&input);
    let unit = hypot(f, r);
    let wish_side = if unit > 0.0 { side_kept(r / unit) } else { 1.0 };
    // Only a standing walk or jog on the ground is cut for sideways; a sprint builds from the jog's cut
    // top.
    let ahead = if s.stance == Stance::Stand && unit > 0.0 && part_way(&input) { f / unit } else { f };
    let dir = (1.0 - (1.0 - BACK_FACTOR) * jmax(0.0, -ahead))
        * if s.stance == Stance::Stand && s.grounded && !s.sprinting { wish_side } else { 1.0 };
    let (sn, cs) = (sin(input.yaw), cos(input.yaw));
    let wish_x = -sn * f + cs * r;
    let wish_z = -cs * f - sn * r;
    let wish_len = hypot(wish_x, wish_z);
    s.recover = jmax(0.0, s.recover - dt);
    let limit =
        if s.recover > 0.0 { CROUCH_SPEED + (SPRINT - CROUCH_SPEED) * (1.0 - s.recover / STAND_RECOVER) } else { INF };
    let grade = if wish_len > 0.0 { (wish_x * slope_x + wish_z * slope_z) / wish_len } else { 0.0 };
    let hill = hill(grade);
    // The sprint builds from the speed already held.
    let run = if s.sprinting {
        jmin(
            SPRINT,
            jmax(JOG * wish_side, entry / (hill * wish_len))
                + (SPRINT - JOG) / SPRINT_BUILD
                    * dt
                    * (1.0 + DESCENT_BUILD * jmin(1.0, jmax(0.0, -grade) / DESCENT_BUILD_AT)),
        )
    } else {
        max_speed(s, &input)
    };
    let top = jmin(run, limit) * dir * hill;

    if s.grounded {
        let speed = hypot(s.vx, s.vz);
        let gait = speed / side_cut(s, input.yaw);
        let pull = (GRAVITY * dt * slip) / (1.0 + steep * steep);
        if slip > 0.0 {
            s.vx -= slope_x * pull;
            s.vz -= slope_z * pull;
        }
        if speed > 0.0 {
            let drop = jmax(speed, STOP_SPEED) * FRICTION * dt * (1.0 - slip);
            let k = jmax(0.0, speed - drop) / speed;
            s.vx *= k;
            s.vz *= k;
        }
        if wish_len > 0.0 {
            let (dx, dz, wish) = (wish_x / wish_len, wish_z / wish_len, top * wish_len);
            let add = jmin(ACCEL * jmax(wish, MIN_ACCEL_SPEED) * dt, jmax(0.0, wish - (s.vx * dx + s.vz * dz)));
            s.vx += dx * add;
            s.vz += dz * add;
            let (now, cap) = (hypot(s.vx, s.vz), jmax(wish, speed));
            if now > cap {
                s.vx *= cap / now;
                s.vz *= cap / now;
            }
        }
        // A way up taken off is turned down as much again, up to a tick's pull.
        if too_steep {
            let k = jmin(pull, held_off_steep(s, slope_x, slope_z));
            s.vx -= slope_x * k;
            s.vz -= slope_z * k;
        }
        s.reaching = false;
        if input.mantle && !s.mantle_held && f >= 0.0 {
            if let Some(found) = find_traversal(w, s, -sn, -cs, s.sprinting || gait > JOG * VAULT_RUN, |_| true) {
                (s.traverse, s.risen) = (Some(found), None);
                if s.stance == Stance::Crouch {
                    stood_up(s)
                }
                s.stance = Stance::Stand;
                s.vx = 0.0;
                s.vz = 0.0;
                s.jump_held = input.jump;
                s.mantle_held = true;
                return;
            }
        }
        // Nobody jumps off land too steep to stand on: hop by hop it would be a way up it.
        refused = too_steep && input.jump && !s.jump_held && s.jump_wait == 0.0;
        if input.jump && !s.jump_held && s.jump_wait == 0.0 && !too_steep {
            s.vy = JUMP_SPEED;
            s.jump_wait = -JUMP_AGAIN;
            s.grounded = false;
            s.reaching = input.mantle && !s.mantle_held;
        }
    } else {
        if !s.reaching {
            s.reaching = input.mantle && !s.mantle_held
        }
        // A scratch run judges no catch of its own.
        if catches && s.reaching && f > REACH_FORWARD && s.vy < JUMP_SPEED * REACH_RISE {
            let was = *s;
            if let Some(found) = find_traversal(w, s, -sn, -cs, false, |t| settles(w, &was, &input, t)) {
                catch(s, found, &input);
                return;
            }
        }
    }
    if swim {
        let speed = hypot(s.vx, s.vz);
        if speed > 0.0 {
            let k = jmax(0.0, speed - jmax(speed, 1.0) * SWIM_DRAG * dt) / speed;
            s.vx *= k;
            s.vz *= k;
        }
        if wish_len > 0.0 {
            let (dx, dz, wish) = (
                wish_x / wish_len,
                wish_z / wish_len,
                SWIM_SPEED * wish_len * (1.0 - (1.0 - BACK_FACTOR) * jmax(0.0, -f)),
            );
            let add = jmin(SWIM_ACCEL * SWIM_SPEED * dt, jmax(0.0, wish - (s.vx * dx + s.vz * dz)));
            s.vx += dx * add;
            s.vz += dz * add;
        }
    } else if !s.grounded && wish_len > 0.0 {
        let (dx, dz, wish) = (wish_x / wish_len, wish_z / wish_len, jmin(top * wish_len, AIR_WISH_CAP));
        let add = jmin(AIR_ACCEL * top * dt, jmax(0.0, wish - (s.vx * dx + s.vz * dz)));
        // The keys turn and slow a body in the air but never speed it past what it had, a standing jump's
        // nudge aside.
        let cap = jmax(hypot(s.vx, s.vz), AIR_WISH_CAP);
        s.vx += dx * add;
        s.vz += dz * add;
        let now = hypot(s.vx, s.vz);
        if now > cap {
            s.vx *= cap / now;
            s.vz *= cap / now;
        }
    }
    s.jump_held = input.jump && !refused;
    s.mantle_held = input.mantle;
    // Water takes a fall and lifts what has sunk; air only pulls down.
    if swim {
        s.vy = lifted(s.vy, stroke, dt)
    } else if !s.grounded {
        s.vy = pulled(s.vy, false, dt)
    }

    // A solid the body already overlaps as the move begins neither blocks, stops nor lifts it this tick:
    // it walks out under its own keys at its own speed, and every other solid meets it as any body.
    let (x0, y0, z0) = (s.x, s.y, s.z);
    let was_in = |i: usize| touches(&w.body(i), x0, y0, z0, height);
    let mut stepped = false;
    // Each axis may step, but a tick rises no more than a step from where it began: two faces met at once
    // are not a double step.
    for axis in [0usize, 2] {
        let v = if axis == 0 { s.vx } else { s.vz };
        if v == 0.0 {
            continue;
        }
        let (was_x, was_y, was_z) = (s.x, s.y, s.z);
        let nx = s.x + if axis == 0 { v * dt } else { 0.0 };
        let nz = s.z + if axis == 2 { v * dt } else { 0.0 };
        match hits_but(w, nx, s.y, nz, height, s.y, &was_in) {
            None => {
                s.x = nx;
                s.z = nz;
            }
            Some(h)
                if (s.grounded || swim)
                    && h.top > s.y
                    && h.top - y0 <= STEP_UP
                    && overlaps_but(w, nx, h.top, nz, height, &was_in).is_none() =>
            {
                s.x = nx;
                s.z = nz;
                s.y = h.top;
                stepped = true;
            }
            // Back to the nearest face met, so the body is left in none of the boxes.
            Some(h) => {
                if axis == 0 {
                    s.x = if v > 0.0 { h.lo[0] - RADIUS - SKIN } else { h.hi[0] + RADIUS + SKIN };
                    s.vx = 0.0;
                } else {
                    s.z = if v > 0.0 { h.lo[1] - RADIUS - SKIN } else { h.hi[1] + RADIUS + SKIN };
                    s.vz = 0.0;
                }
            }
        }
        // Wherever the move ends, ground rising under a box overhead would lift the body into it: the move
        // is refused, as a wall.
        if lifted_into_box(w, s.x, s.y, s.z, height, &was_in) {
            s.x = was_x;
            s.y = was_y;
            s.z = was_z;
            if axis == 0 {
                s.vx = 0.0
            } else {
                s.vz = 0.0
            }
        }
    }
    // The velocity's way up is read at the start, so weaving across a gully or round a pit would still
    // climb.
    if too_steep && steep_above(w, s.x, s.z, y0) {
        let (x1, z1) = (s.x, s.z);
        let at = |m: f64| (x0 + (x1 - x0) * m, z0 + (z1 - z0) * m);
        let (mut lo, mut hi) = (0.0, if s.y == y0 { 1.0 } else { 0.0 });
        for _ in 0..16 {
            let m = 0.5 * (lo + hi);
            let (x, z) = at(m);
            if steep_above(w, x, z, y0) || hits_but(w, x, y0, z, height, y0, &was_in).is_some() {
                hi = m
            } else {
                lo = m
            }
        }
        let ((x, z), (bx, bz)) = (at(lo), at(hi));
        (s.x, s.y, s.z) = (x, y0, z);
        let (gx, gz) = fine_slope(w, bx, bz);
        held_off_steep(s, gx, gz);
    }

    // Feet sunk in a floor no deeper than a kerb's height (from where the tick began) stand on its top, as
    // a step up onto a kerb: a body standing shallowly in a floor does not fall through it.
    if s.grounded && s.vy <= 0.0 {
        let floor = |i: usize| was_in(i) && w.body(i).max[1] - y0 <= STEP_UP;
        if let Some(h) = hits_but(w, s.x, s.y, s.z, height, s.y, &|i| !floor(i))
            .filter(|h| overlaps_but(w, s.x, h.top, s.z, height, &was_in).is_none())
        {
            s.y = h.top;
            stepped = true;
        }
    }
    // The solids it is still in skip its rise, fall and following of the land as they skip its step.
    let (x1, y1, z1) = (s.x, s.y, s.z);
    let still_in = |i: usize| was_in(i) && touches(&w.body(i), x1, y1, z1, height);
    let mut ny = s.y + s.vy * dt;
    let follows = w.terrain.is_some() && s.grounded && s.vy <= 0.0;
    // Going down a step mirrors going up one: walked off an edge, the body stands on footing a step's
    // height below.
    let steps_down = s.grounded && s.vy <= 0.0 && !swim;
    let g = ground_at(w, s.x, s.z);
    s.grounded = false;
    // Rising, the lowest underside met stops the head; falling, only a top the feet were at or above is
    // ground.
    let hit = hits_but(w, s.x, ny, s.z, height, s.y, &still_in);
    if let Some(h) = &hit {
        if s.vy > 0.0 {
            ny = h.under - height - SKIN;
            s.vy = 0.0;
        } else if h.ground > -INF {
            ny = settle(w, s.x, h.ground, s.z, height, s.y);
            s.vy = 0.0;
            s.grounded = true;
        }
    }
    if ny <= g
        || (follows
            && hit.is_none()
            && ny - g < if y0 - ground_at(w, x0, z0) > SNAP_DOWN { STEP_UP } else { LAND_FOLLOW }
            && overlaps_but(w, s.x, g, s.z, height, &still_in).is_none())
    {
        // Off a box down onto the land is a step down; following the land's own slope is not.
        if ny > g && y0 - ground_at(w, x0, z0) > SNAP_DOWN {
            stepped = true
        }
        ny = g;
        s.vy = 0.0;
        s.grounded = true;
    }
    if !s.grounded && s.vy <= 0.0 {
        if let Some(at) = support(w, s.x, ny, s.z, height, SNAP_DOWN, SNAP_DOWN) {
            ny = at;
            s.grounded = true;
        } else if steps_down {
            if let Some(at) = support(
                w,
                s.x,
                ny,
                s.z,
                height,
                STEP_UP + SKIN,
                if w.terrain.is_some() { SNAP_DOWN } else { STEP_UP + SKIN },
            )
            .filter(|&at| overlaps_but(w, s.x, at, s.z, height, &still_in).is_none())
            {
                ny = at;
                s.grounded = true;
                stepped = true;
            }
        }
    }
    // A body rising through the water stops at the float line, and one at it stays there.
    if swim && !s.grounded && s.y <= float + SNAP_DOWN && ny >= float {
        ny = float;
        s.vy = 0.0;
    }
    if s.grounded && s.vy < 0.0 {
        s.vy = 0.0
    }
    // A step up or down on the ground moves the body at once; the camera keeps where it was and eases
    // after (eased_eye).
    if stepped && s.grounded && !swim {
        s.step_ease -= ny - y0
    }
    s.y = ny;
    if s.grounded && ny > g {
        slip_off_edge(w, s, height, dt)
    }
    held_under(w, s, height);
}

#[cfg(any(feature = "bots", test))]
/// The slope a body starts to slip on: the walking map links no way up a steeper one.
pub fn slips() -> f64 {
    STEEP * SLIP_START
}
/// How far land of slope `steep` has taken a body's footing: none to SLIP_START, all at SLIP_START +
/// SLIP_SPAN.
fn slip_at(steep: f64) -> f64 {
    jmin(1.0, jmax(0.0, (steep - STEEP * SLIP_START) / (STEEP * SLIP_SPAN)))
}

/// Whether the land at `x`, `z` is above `y` and too steep to stand on, read over a centimetre.
fn steep_above(w: &World, x: f64, z: f64, y: f64) -> bool {
    let (dx, dz) = fine_slope(w, x, z);
    ground_at(w, x, z) > y && slip_at(hypot(dx, dz)) == 1.0
}

/// The land's slope at `x`, `z` read over a centimetre either side.
fn fine_slope(w: &World, x: f64, z: f64) -> (f64, f64) {
    (
        (ground_at(w, x + FINE, z) - ground_at(w, x - FINE, z)) / (2.0 * FINE),
        (ground_at(w, x, z + FINE) - ground_at(w, x, z - FINE)) / (2.0 * FINE),
    )
}

/// Whether the ground under the feet at `x`, `z` is too steep to stand on.
fn unstandable(w: &World, x: f64, z: f64) -> bool {
    let h = ground_at(w, x, z);
    let gentler = |a: f64, b: f64| if a.abs() <= b.abs() { a } else { b };
    let dx = gentler(ground_at(w, x + FINE, z) - h, h - ground_at(w, x - FINE, z));
    let dz = gentler(ground_at(w, x, z + FINE) - h, h - ground_at(w, x, z - FINE));
    slip_at(hypot(dx, dz) / FINE) == 1.0
}

/// On land too steep to stand on nothing carries a body up it, keys or speed brought in: its velocity up
/// the land is taken off. Returns the multiple of the slope taken off (0 when none).
fn held_off_steep(s: &mut MoveState, slope_x: f64, slope_z: f64) -> f64 {
    let up = s.vx * slope_x + s.vz * slope_z;
    if up <= 0.0 {
        return 0.0;
    }
    let k = up / (slope_x * slope_x + slope_z * slope_z);
    s.vx -= slope_x * k;
    s.vz -= slope_z * k;
    k
}

/// Keeps the eye, as it eases down to a lower stance, under any solid over the body.
fn held_under(w: &World, s: &mut MoveState, height: f64) {
    let low = if height - s.stance.eye() < HEAD_TOP { height - HEAD_TOP } else { s.stance.eye() };
    let head = height - low;
    let (x, y, z) = (s.x, s.y, s.z);
    let held = |eye: f64| -> f64 {
        let top = y + eye + head;
        if top <= y + height {
            return eye;
        }
        hits_but(w, x, y + height, z, top - y - height, -INF, &|i| touches(&w.body(i), x, y, z, height))
            .map_or(eye, |h| jmax(low, jmin(eye, h.under - y - head)))
    };
    s.eye = held(s.eye);
    s.risen = s.risen.map(held);
}

/// The body as a ledge caught in a fall leaves it on the catch tick.
fn catch(s: &mut MoveState, tr: Traversing, input: &MoveInput) {
    if s.stance == Stance::Crouch {
        stood_up(s)
    }
    (s.traverse, s.risen) = (Some(tr), None);
    s.stance = Stance::Stand;
    s.vx = 0.0;
    s.vy = 0.0;
    s.vz = 0.0;
    s.jump_held = input.jump;
    s.mantle_held = true;
}

/// Ticks a scratch run after a catch may take.
pub const SETTLE_TICKS: u32 = 171;

/// Whether the body `was`, catching `tr` this tick and then left with no input, stands still on the ground
/// two ticks running within SETTLE_TICKS.
fn settles(w: &World, was: &MoveState, input: &MoveInput, tr: &Traversing) -> bool {
    let mut s = *was;
    catch(&mut s, *tr, input);
    let idle = MoveInput {
        forward: 0.0,
        right: 0.0,
        yaw: input.yaw,
        jump: false,
        mantle: false,
        sprint: false,
        walk: false,
        stance: Stance::Stand,
    };
    let mut stood = 0;
    for _ in 0..SETTLE_TICKS {
        let before = s;
        moved(&mut s, &idle, w, TICK, false);
        let still = s.grounded && s.traverse.is_none() && (s.x, s.y, s.z) == (before.x, before.y, before.z);
        stood = if still { stood + 1 } else { 0 };
        if stood == 2 {
            return true;
        }
    }
    false
}

/// The way a grounded body at (x, y, z) slips off an edge, or None where it stands.
fn slip_way(w: &World, x: f64, y: f64, z: f64, balance: bool) -> Option<(f64, f64)> {
    let (mut gap, mut nearest, mut sum, mut count) = (INF, (0.0, 0.0), (0.0, 0.0), 0);
    for i in w.near(x - RADIUS, x + RADIUS, z - RADIUS, z + RADIUS) {
        let b = &w.body(i);
        if b.max[1] > y + SKIN || b.max[1] < y - STEP_UP {
            continue;
        }
        let o = (x - jmax(b.min[0], jmin(b.max[0], x)), z - jmax(b.min[2], jmin(b.max[2], z)));
        let d = jmax(o.0.abs(), o.1.abs());
        if d >= RADIUS {
            continue;
        }
        if d < gap {
            gap = d;
            nearest = o;
        }
        let h = hypot(o.0, o.1);
        if h > 0.0 {
            sum = (sum.0 + o.0 / h, sum.1 + o.1 / h);
            count += 1;
        }
    }
    if gap == INF || gap <= FOOT || y - ground_at(w, x, z) <= STEP_UP {
        return None;
    }
    let (ox, oz) = if balance && count > 1 { sum } else { nearest };
    let len = hypot(ox, oz);
    if len == 0.0 {
        None
    } else {
        Some((ox / len, oz / len))
    }
}

/// A moving body slips away from the nearest footing.
fn slip_off_edge(w: &World, s: &mut MoveState, height: f64, dt: f64) {
    let rest = s.vx == 0.0 && s.vz == 0.0;
    let Some(way) = slip_way(w, s.x, s.y, s.z, rest) else {
        return;
    };
    let nx = s.x + way.0 * EDGE_SLIP * dt;
    let nz = s.z + way.1 * EDGE_SLIP * dt;
    // Held where the next slip would come back at all: straight back across a gap, or at an angle among
    // three or four crates.
    if rest && slip_way(w, nx, s.y, nz, true).is_some_and(|b| b.0 * way.0 + b.1 * way.1 < 0.0) {
        return;
    }
    // A solid the body is already in (a slab its head is in) does not stop the slip.
    let (x, y, z) = (s.x, s.y, s.z);
    if overlaps_but(w, nx, y + SKIN, nz, height, &|i| touches(&w.body(i), x, y, z, height)).is_none() {
        s.x = nx;
        s.z = nz;
    }
}

/// Field order of the flat block the page reads (js/layout.json).
pub const STATE_LEN: usize = 31;

fn b(v: f64) -> bool {
    v != 0.0
}
fn f(v: bool) -> f64 {
    if v {
        1.0
    } else {
        0.0
    }
}

pub fn load(a: &[f64]) -> MoveState {
    MoveState {
        x: a[0],
        y: a[1],
        z: a[2],
        vx: a[3],
        vy: a[4],
        vz: a[5],
        stance: Stance::from_index(a[6]),
        eye: a[7],
        grounded: b(a[8]),
        sprinting: b(a[9]),
        jump_held: b(a[10]),
        mantle_held: b(a[11]),
        reaching: b(a[12]),
        recover: a[15],
        traverse: if a[17] == 1.0 {
            Some(Traversing {
                kind: a[18] as usize,
                t: a[19],
                x: a[20],
                y: a[21],
                z: a[22],
                dx: a[23],
                dz: a[24],
                height: a[25],
                travel: a[26],
                crouch: b(a[27]),
                clear: a[28],
                sag: a[29],
            })
        } else {
            None
        },
        jump_wait: a[30],
        step_ease: 0.0,
        step_ease_rate: 0.0,
        swim_flat: 0.0,
        swim_pitch: 0.0,
        risen: if a[17] >= 2.0 && a[20] > 0.0 { Some(a[20]) } else { None },
    }
}

pub fn store(s: &MoveState, a: &mut [f64]) {
    let head = [
        s.x,
        s.y,
        s.z,
        s.vx,
        s.vy,
        s.vz,
        s.stance as usize as f64,
        s.eye,
        f(s.grounded),
        f(s.sprinting),
        f(s.jump_held),
        f(s.mantle_held),
        f(s.reaching),
        0.0,
        0.0,
        s.recover,
        0.0,
        f(s.traverse.is_some()),
    ];
    a[..18].copy_from_slice(&head);
    let t = s.traverse.unwrap_or_default();
    a[18..30].copy_from_slice(&[
        t.kind as f64,
        t.t,
        t.x,
        t.y,
        t.z,
        t.dx,
        t.dz,
        t.height,
        t.travel,
        f(t.crouch),
        t.clear,
        t.sag,
    ]);
    if let (None, Some(e)) = (s.traverse, s.risen) {
        a[17] = 4.0;
        a[20] = e
    }
    a[30] = s.jump_wait;
}
