//! One player's tick (movement, the gun, the aim) over one flat block.
use crate::accuracy::{unpace, GunMotion};
use crate::attachments::GRIP_BIT;
use crate::body_state::{BodyState, STEP_TICKS};
use crate::damage::{apply_damage, MAX_HEALTH, PLATE_HP};
use crate::deathmatch::{heal, CALM_MOST};
use crate::fmath::{cos, hypot, jmax, jmin, sin};
use crate::gait::Gait;
use crate::gun::{gun_spawn, gun_step, load_gun, shot_seed, store_gun, view_turn, GunData, GunTick, GUN_LEN};
use crate::input::{move_input, unpack, PlayerInput, ADS, FIRE, IDLE, MANUAL_RELOAD, RELOAD, SINGLE_FIRST};
use crate::movement::{
    aim_pace, load, spawn, step, store, swim_eye, swimming, under_water, Bx, MoveInput, MoveState, Stance, World,
    LOW_EYE, STATE_LEN, SWIM_PITCH_MAX, TICK,
};
use crate::pow::pow;
use crate::rng::Rng;
use crate::weapons::{BARE, GUNS, MAX_PELLETS, WARDEN};
use core::f64::consts::{PI, TAU};

/// Bumped whenever a field of the block moves or changes meaning.
pub const LAYOUT_VERSION: u32 = 34;
/// Bumped whenever a rule changes what a tick does.
pub const RULES_VERSION: u32 = 157;

pub struct Match<'a> {
    pub world: &'a World,
    pub seed: u32,
}

#[derive(Clone, Copy, Debug)]
pub struct Player {
    pub mv: MoveState,
    pub id: f64,
    pub ads: f64,
    pub health: f64,
    pub armor: f64,
    pub dead: bool,
    pub life_shots: f64,
    pub yaw: f64,
    pub pitch: f64,
    pub gun: GunData,
    /// Set by a spawn; while set the gun does not fire. Cleared on the first tick the trigger is up.
    pub must_release: bool,
    /// Set by a spawn: `fresh` until the first tick, `fresh_alive` until the first tick alive. Nothing
    /// here reads them; the block keeps them.
    pub fresh: bool,
    pub fresh_alive: bool,
    /// How far the gun is lowered for a sprint, 0 up to 1 down.
    pub lowered: f64,
    /// The trigger was pulled while the gun was coming up: the shot is taken on the tick it is up.
    pub queued: bool,
    /// Seconds left before the body may sprint again after a shot (SPRINT_AFTER_SHOT).
    pub sprint_wait: f64,
    /// Ticks of breath used: up one for a tick with the eyes under the sea, down BREATH_BACK for one not.
    pub breath: f64,
    /// How far the arms are drawn raised to the sights, 0 to 1 (hitbox::show_aim): what the hit arms
    /// follow.
    pub shown_aim: f64,
    /// Which way the drawn body's hips face and the turn step under way.
    pub hips: BodyState,
    /// The gait the body is drawn in: what the hit head, chest and stomach are carried by. Derived like
    /// shown_aim: load_player gives a still body's.
    pub shown_gait: Gait,
    /// The plates the vest holds; `armor` is what is left of them, PLATE_HP each.
    pub carrier: f64,
    /// Ticks since the player last took damage (deathmatch::heal), up to CALM_MOST; -1 without the kit.
    pub calm: f64,
    /// Health and armour as the last tick left them, so a tick sees damage taken between ticks. 0 without
    /// the kit.
    pub whole: f64,
    /// The last tick's view turn (PlayerTick::turn).
    pub turned: (f64, f64),
}

/// `turn` is the view turn the gun's recoil gives this tick (gun::view_turn, radians x right, y up): the
/// host adds it to the view it sends from the next tick on, as a mouse move.
#[derive(Clone, Copy, Debug, Default)]
pub struct PlayerTick {
    pub tick: u32,
    pub gun: GunTick,
    pub eye: [f64; 3],
    pub dirs: [[f64; 3]; MAX_PELLETS],
    pub turn: (f64, f64),
}

/// A first life, before any kit: no armour, a full magazine.
pub fn player_spawn(id: f64, x: f64, y: f64, z: f64, dot: bool) -> Player {
    Player {
        mv: spawn(x, y, z),
        id,
        ads: 0.0,
        health: MAX_HEALTH,
        armor: 0.0,
        dead: false,
        life_shots: 0.0,
        yaw: 0.0,
        pitch: 0.0,
        gun: gun_spawn(dot, false),
        must_release: true,
        fresh: true,
        fresh_alive: true,
        lowered: 0.0,
        queued: false,
        sprint_wait: 0.0,
        breath: 0.0,
        shown_aim: 0.0,
        hips: BodyState::UNSEEN,
        shown_gait: Default::default(),
        carrier: 1.0,
        calm: -1.0,
        whole: 0.0,
        turned: (0.0, 0.0),
    }
}

/// Seconds after a shot before the body may sprint again; restarted by each shot.
pub const SPRINT_AFTER_SHOT: f64 = 0.30;
/// Ticks a swimmer's breath lasts (20 s), the ticks of it a tick out of the water gives back, and how far
/// past BREATH the count runs before it comes back to it. Nobody drowns.
pub const BREATH: f64 = 1280.0;
pub const BREATH_BACK: f64 = 4.0;
const BREATH_OVER: f64 = 32.0;
/// The share of the way into or out of the sights still to go at the gun's aim time (WeaponDef::ads_time):
/// it is at full aim once this close.
pub const AIM_LEFT: f64 = 0.05;
/// The speed a body's gun cone reads (movement::aim_pace), as the speed straight ahead on level ground
/// `pace` carries to it.
pub fn gun_speed(w: &World, mv: &MoveState, input: &MoveInput) -> f64 {
    unpace(aim_pace(w, mv, input))
}
/// Within this of the side it eases toward, the aim lands on it exactly: a geometric ease alone never
/// arrives.
pub const AIM_SETTLED: f64 = 1e-4;
/// `ads` eased `dt` toward aimed or not by a gun that takes `time` to come within AIM_LEFT of either.
pub fn ease_aim(ads: f64, aiming: bool, dt: f64, time: f64) -> f64 {
    let eased = ads + ((if aiming { 1.0 } else { 0.0 }) - ads) * (1.0 - pow(AIM_LEFT, dt / time));
    if aiming && eased > 1.0 - AIM_SETTLED {
        1.0
    } else if !aiming && eased < AIM_SETTLED {
        0.0
    } else {
        eased
    }
}
/// How far to either side of a climb's direction a gun may be fired during it, radians: the body faces the
/// ledge.
pub const CLIMB_AIM: f64 = 1.0471975511965976;
/// `yaw` and `pitch` are where the player looks. Outside the cone in a climb, to a side or up or down, the
/// gun does not fire; the view itself is never held.
pub fn may_fire(m: &MoveState, yaw: f64, pitch: f64) -> bool {
    !m.sprinting
        && m.traverse
            .is_none_or(|t| cos(pitch) * (-sin(yaw) * t.dx - cos(yaw) * t.dz) >= cos(CLIMB_AIM) * hypot(t.dx, t.dz))
}

/// A hit from anything: plates first, then health. A dead player takes nothing. False for no number.
pub fn apply_hit(p: &mut Player, damage: f64) -> bool {
    if !damage.is_finite() {
        return false;
    }
    if !p.dead {
        (p.health, p.armor, p.dead) = apply_damage(p.health, p.armor, damage)
    }
    true
}

pub const LEFT_DEAD: u8 = 1;
/// What a host's hits left a player with, to be put on a prediction of that player.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Left {
    pub health: f64,
    pub armor: f64,
    pub carrier: f64,
    pub state: u8,
}

impl Left {
    /// Puts it on `p`. A dead `p` is left as it is: its next life comes whole.
    pub fn put(&self, p: &mut Player) {
        if !p.dead {
            (p.carrier, p.health, p.armor, p.dead) = (self.carrier, self.health, self.armor, self.state == LEFT_DEAD)
        }
    }
}

/// Whether a block holds a player the step can run: what it reckons with is finite and in range.
pub fn sound(a: &[f64]) -> bool {
    let finite = a[..6]
        .iter()
        .chain(&a[30..STATE_LEN])
        .chain(&a[STATE_LEN + 2..STATE_LEN + 3])
        .chain(&a[EASE_AT..EASE_AT + 2])
        .chain(&a[TURNED_AT..TURNED_AT + 2])
        .all(|v| v.is_finite());
    let whole = |v: f64, most: f64| v >= 0.0 && v <= most && v == v.trunc();
    let unit = |v: f64| (0.0..=1.0).contains(&v);
    let fit = a[GUN_AT + 2];
    finite
        && unit(a[LOWERED_AT])
        && whole(a[QUEUED_AT], 1.0)
        && (0.0..=SPRINT_AFTER_SHOT).contains(&a[SPRINT_WAIT_AT])
        && whole(a[BREATH_AT], BREATH + BREATH_OVER - 1.0)
        && unit(a[SWIM_AT])
        && a[SWIM_AT + 1].abs() <= SWIM_PITCH_MAX
        && a[STATE_LEN + 7].abs() <= PITCH_LIMIT
        && (0.0..=a[CARRIER_AT] * PLATE_HP).contains(&a[STATE_LEN + 3])
        && whole(a[CARRIER_AT], 5.0)
        && (a[CALM_AT] == -1.0 || whole(a[CALM_AT], CALM_MOST))
        && a[WHOLE_AT] >= 0.0
        && whole(a[SWITCH_AT] % SWITCH_FRESH, 2.0)
        && whole(fit, 2.0 * GRIP_BIT as f64 + 1.0)
        && (fit < 2.0 || fit >= 2.0 * GRIP_BIT as f64)
        && whole(a[GUN_AT + 3], BARE.mag)
        && a[HIPS_AT].abs() <= 4.0
        && whole(a[HIPS_AT + 1].abs(), STEP_TICKS)
}

/// Yaw to [-π, π), the same number however often it is wrapped (π itself goes to -π).
pub fn wrap_yaw(y: f64) -> f64 {
    if (-PI..PI).contains(&y) {
        return y;
    }
    // `%` is exact and so is the one-turn shift (Sterbenz): every finite yaw lands in [-π, π), however
    // large.
    let r = y % TAU;
    if r >= PI {
        r - TAU
    } else if r < -PI {
        r + TAU
    } else {
        r
    }
}
pub const PITCH_LIMIT: f64 = PI / 2.0;
pub fn clamp_pitch(p: f64) -> f64 {
    jmax(-PITCH_LIMIT, jmin(PITCH_LIMIT, p))
}
/// How far the view may look up and down with the eye at its usual heights, and with it at LOW_EYE over the
/// feet (a vault under something low), radians; the limits narrow from one to the other over the LOOK_BAND
/// above that.
pub const STAND_LOOK: f64 = 1.5;
const LOW_UP: f64 = 0.6;
const LOW_DOWN: f64 = 0.3;
const LOOK_BAND: f64 = 0.3;
/// A stored view outside the limits is brought inside at SETTLE_RATE, rad/s.
const SETTLE_RATE: f64 = 3.0;
fn look_limits(eye: f64) -> (f64, f64) {
    let t = jmax(0.0, jmin(1.0, (eye - LOW_EYE) / LOOK_BAND));
    (-STAND_LOOK + (STAND_LOOK - LOW_DOWN) * (1.0 - t), STAND_LOOK - (STAND_LOOK - LOW_UP) * (1.0 - t))
}
/// The pitch a tick stores and shoots along, from the last one stored and the one sent (a request): with
/// the eye above the LOOK_BAND, as sent.
pub fn look(stored: f64, eye: f64, sent: f64) -> f64 {
    if eye >= LOW_EYE + LOOK_BAND {
        return sent;
    }
    let ((down, up), glide) = (look_limits(eye), SETTLE_RATE * TICK);
    jmax(jmin(down, stored + glide), jmin(jmax(up, stored - glide), sent))
}

/// The hips' height, and the tilt of a body drawn with its eye off to a side.
pub const LEAN_PIVOT: f64 = 1.0;
pub const LEAN_TILT: f64 = 0.34;
pub const EYE_MARGIN: f64 = 0.15;
pub const EYE_HEAD_MARGIN: f64 = 0.1;
const EYE_SLIDES: f64 = 3.0;
/// A move counts as going into a margin only when it closes on it by more than this share of its length: a
/// slide along one face, rounded a hair into a face it shares with a box beside, is not stopped there.
const EYE_GRAZE: f64 = 1e-9;

/// The fastest an eye above the climbing body it was caught with comes down to it, m/s.
pub(crate) const CLIMB_SINK: f64 = 3.0;
/// The fastest a climb begun low raises the eye over its feet, m/s.
pub(crate) const CLIMB_LIFT: f64 = 5.0;

/// The height of the eye (eye_point's): lowered by a swimmer's posture, never moved by a wall.
pub fn eye_height(m: &MoveState) -> f64 {
    m.y + m.eye - swim_eye(m).0
}

/// The first-person eye, where shots start. A swimmer's is ahead of its body's radius, where its drawn
/// face is (swim_eye), so a wall in front pulls it back.
pub fn eye_point(m: &MoveState, yaw: f64, w: &World) -> [f64; 3] {
    let fore = swim_eye(m).1;
    let eye_y = eye_height(m);
    let (s, c) = (sin(yaw), cos(yaw));
    let (sx, sz) = (-s * fore, -c * fore);
    let (mut px, mut pz, mut vx, mut vz, mut left) = (m.x, m.z, sx, sz, 1.0);
    let mut met = [(0.0, 0.0); EYE_SLIDES as usize];
    let mut k = 0;
    while k < met.len() && (vx != 0.0 || vz != 0.0) {
        let (dx, dz) = (vx * left, vz * left);
        let (ex, ez) = (px + dx, pz + dz);
        let mut hit: Option<(f64, f64, f64)> = None;
        for i in
            w.near(px.min(ex) - EYE_MARGIN, px.max(ex) + EYE_MARGIN, pz.min(ez) - EYE_MARGIN, pz.max(ez) + EYE_MARGIN)
        {
            let b = &w.boxes[i];
            if !(eye_y > b.min[1] && eye_y < b.max[1] + EYE_HEAD_MARGIN) {
                continue;
            }
            if let Some(h) = eye_meets(px, pz, dx, dz, b) {
                if hit.map_or(true, |o| h.0 < o.0) {
                    hit = Some(h)
                }
            }
        }
        let Some((t, nx, nz)) = hit else {
            (px, pz) = (ex, ez);
            break;
        };
        (px, pz, left) = (px + t * dx, pz + t * dz, left * (1.0 - t));
        met[k] = (nx, nz);
        k += 1;
        // On along the reach's slide along the newest margin met that goes back into none of the others,
        // else the next newest.
        (vx, vz) = (0.0, 0.0);
        for i in (0..k).rev() {
            let into = sx * met[i].0 + sz * met[i].1;
            let (cx, cz) = (sx - into * met[i].0, sz - into * met[i].1);
            let graze = -EYE_GRAZE * (cx * cx + cz * cz).sqrt();
            if (0..k).all(|j| j == i || cx * met[j].0 + cz * met[j].1 >= graze) {
                (vx, vz) = (cx, cz);
                break;
            }
        }
    }
    [px, eye_y, pz]
}

/// Where the move from px, pz by dx, dz (0 to 1 of it) first goes into the points within EYE_MARGIN of box
/// b's x, z footprint, and the outward normal there.
fn eye_meets(px: f64, pz: f64, dx: f64, dz: f64, b: &Bx) -> Option<(f64, f64, f64)> {
    let (x0, x1, z0, z1, r) = (b.min[0], b.max[0], b.min[2], b.max[2], EYE_MARGIN);
    let graze = EYE_GRAZE * (dx * dx + dz * dz).sqrt();
    let gx = if px < x0 {
        px - x0
    } else if px > x1 {
        px - x1
    } else {
        0.0
    };
    let gz = if pz < z0 {
        pz - z0
    } else if pz > z1 {
        pz - z1
    } else {
        0.0
    };
    let g = gx * gx + gz * gz;
    if g <= r * r {
        if g == 0.0 {
            return None;
        }
        let l = g.sqrt();
        let (nx, nz) = (gx / l, gz / l);
        return if dx * nx + dz * nz < -graze { Some((0.0, nx, nz)) } else { None };
    }
    let mut best: Option<(f64, f64, f64)> = None;
    let mut keep = |h: Option<(f64, f64, f64)>| {
        if let Some(h) = h {
            if dx * h.1 + dz * h.2 < -graze && best.map_or(true, |o| h.0 < o.0) {
                best = Some(h)
            }
        }
    };
    keep(slab_meets(px, pz, dx, dz, [x0 - r, x1 + r, z0, z1], 0));
    keep(slab_meets(px, pz, dx, dz, [x0, x1, z0 - r, z1 + r], 1));
    for (cx, cz) in [(x0, z0), (x1, z0), (x0, z1), (x1, z1)] {
        let (fx, fz) = (px - cx, pz - cz);
        let (a, h, q) = (dx * dx + dz * dz, fx * dx + fz * dz, fx * fx + fz * fz - r * r);
        let d = h * h - a * q;
        if q <= 0.0 || h >= 0.0 || d < 0.0 {
            continue;
        }
        let t = (-h - d.sqrt()) / a;
        if t >= 0.0 && t <= 1.0 {
            keep(Some((t, (px + t * dx - cx) / r, (pz + t * dz - cz) / r)))
        }
    }
    best
}

/// Where the move first enters the open rectangle [x0, x1, z0, z1] through a side across axis `across` (0
/// x, 1 z), and that side's outward normal.
fn slab_meets(
    px: f64,
    pz: f64,
    dx: f64,
    dz: f64,
    [x0, x1, z0, z1]: [f64; 4],
    across: usize,
) -> Option<(f64, f64, f64)> {
    let (mut near, mut far, mut n, mut by) = (f64::NEG_INFINITY, f64::INFINITY, (0.0, 0.0), 2);
    for (j, p, d, lo, hi, axis) in [(0, px, dx, x0, x1, (1.0, 0.0)), (1, pz, dz, z0, z1, (0.0, 1.0))] {
        if d == 0.0 {
            if !(p > lo && p < hi) {
                return None;
            }
            continue;
        }
        let (a, b) = ((lo - p) / d, (hi - p) / d);
        let (t0, t1) = if a < b { (a, b) } else { (b, a) };
        if t0 > near {
            near = t0;
            by = j;
            n = if d > 0.0 { (-axis.0, -axis.1) } else { axis }
        }
        if t1 < far {
            far = t1
        }
    }
    if by == across && near >= 0.0 && near < far && near <= 1.0 {
        Some((near, n.0, n.1))
    } else {
        None
    }
}

/// The way a shot flies: the view, turned off it by the shot's offset (x right, y up, radians) as an angle
/// in the view's own plane, so the cone is the same disc at any pitch.
pub fn shot_direction(yaw: f64, pitch: f64, shot: (f64, f64)) -> [f64; 3] {
    let (sy, cy, sp, cp) = (sin(yaw), cos(yaw), sin(pitch), cos(pitch));
    let ahead = [-sy * cp, sp, -cy * cp];
    let r = hypot(shot.0, shot.1);
    if r == 0.0 {
        return ahead;
    }
    let (right, up, c, s) = ([cy, 0.0, -sy], [sy * sp, cp, cy * sp], cos(r), sin(r) / r);
    [0, 1, 2].map(|i| ahead[i] * c + (right[i] * shot.0 + up[i] * shot.1) * s)
}

/// One tick of one player from its packed input (input::pack's INPUT_BYTES). False, nothing changed, for
/// bytes that are no input.
pub fn player_step(p: &mut Player, packed: &[u8], m: &Match, out: &mut PlayerTick) -> bool {
    let Some(mut input) = unpack(packed) else { return false };
    input.pitch = clamp_pitch(input.pitch);
    if p.gun.single.is_none() && !p.dead && !input.held(IDLE) {
        p.gun.single = Some(input.held(SINGLE_FIRST))
    }
    tick(p, &input, m, out);
    step_shown(p, m.world);
    if p.calm >= 0.0 {
        p.whole = p.health + p.armor
    }
    // Added to 0 so no -0 is kept.
    p.turned = (0.0 + out.turn.0, 0.0 + out.turn.1);
    true
}

/// The drawn arms, hips and gait one tick on, toward the aim, view and stance `p` ends its tick with.
pub fn step_shown(p: &mut Player, w: &World) {
    p.shown_aim = crate::hitbox::show_aim(p.shown_aim, p.ads > 0.5, TICK);
    // A swimmer is drawn square to its view.
    p.hips = if swimming(w, &p.mv) { BodyState::square(p.yaw) } else { p.hips.next(p.yaw, &p.mv, TICK) };
    p.shown_gait = p.shown_gait.step(w, &p.mv, p.yaw, TICK);
}

fn tick(p: &mut Player, input: &PlayerInput, m: &Match, out: &mut PlayerTick) {
    let mut mi = if p.dead {
        MoveInput {
            forward: 0.0,
            right: 0.0,
            yaw: input.yaw,
            jump: false,
            mantle: false,
            sprint: false,
            walk: false,
            stance: p.mv.stance,
        }
    } else {
        move_input(input)
    };
    // Firing or aiming ends a sprint, and it stays ended while a shot is owed.
    p.sprint_wait = jmax(0.0, p.sprint_wait - TICK);
    if input.held(FIRE) || input.held(ADS) || p.queued || p.sprint_wait > 0.0 {
        mi.sprint = false
    }
    // An idle seat's stance is no dive: a hidden page floats its swimmer up to breathe.
    if input.held(IDLE) && swimming(m.world, &p.mv) {
        mi.stance = Stance::Stand
    }
    if !p.dead {
        heal(p)
    }
    step(&mut p.mv, &mi, m.world, TICK);
    p.breath = if p.dead {
        0.0
    } else if !under_water(m.world, &p.mv) {
        jmax(0.0, p.breath - BREATH_BACK)
    } else if p.breath + 1.0 >= BREATH + BREATH_OVER {
        BREATH
    } else {
        p.breath + 1.0
    };
    p.yaw = input.yaw;
    p.pitch = look(p.pitch, p.mv.eye, input.pitch);
    *out = PlayerTick { tick: input.tick, eye: eye_point(&p.mv, p.yaw, m.world), ..PlayerTick::default() };
    let wet = swimming(m.world, &p.mv);
    p.must_release &= input.held(FIRE);
    p.fresh = false;
    p.fresh_alive &= p.dead;
    let rate = TICK / p.gun.def().def.raise;
    p.lowered = if p.dead {
        0.0
    } else if p.mv.sprinting || wet {
        jmin(1.0, p.lowered + rate)
    } else {
        jmax(0.0, p.lowered - rate)
    };
    // A pull while the gun comes up is kept for the tick it is up; a swimmer's is not kept for the shore.
    let up = p.lowered == 0.0;
    let pull = !p.dead && (p.queued || (!p.must_release && input.held(FIRE)));
    p.queued = pull && !up && !wet;
    if wet {
        p.gun.reloading = 0.0
    }
    let ads = p.ads;
    if p.dead {
        p.ads = ease_aim(ads, false, TICK, p.gun.def().def.ads_time);
        return;
    }
    // A body on a ledge is held, not in the air: it costs what moving at full speed costs and the one-
    // handed amount on top, with no help from the sights, so a climb is never the steadier way to shoot.
    let climbing = p.mv.traverse.is_some();
    let motion = GunMotion {
        stance: p.mv.stance,
        airborne: !p.mv.grounded && !climbing,
        speed: if climbing { BARE.move_speed } else { gun_speed(m.world, &p.mv, &mi) },
        vertical_speed: p.mv.vy,
        ads: if climbing { 0.0 } else { ads },
        one_handed: climbing,
    };
    gun_step(
        &mut p.gun,
        TICK,
        up && pull,
        input.held(RELOAD) && !wet,
        !input.held(MANUAL_RELOAD) && !wet,
        up && may_fire(&p.mv, p.yaw, p.pitch),
        &motion,
        &mut Rng::new(shot_seed(m.seed, p.id, p.life_shots)),
        &mut out.gun,
    );
    if out.gun.count > 0 {
        p.life_shots += 1.0;
        p.sprint_wait = SPRINT_AFTER_SHOT;
        out.dirs[0] = shot_direction(p.yaw, p.pitch, out.gun.shots[0]);
    }
    out.turn = view_turn(&p.gun, motion.ads, motion.one_handed, TICK);
    p.ads = ease_aim(ads, input.held(ADS) && !climbing && !wet, TICK, p.gun.def().def.ads_time);
}

/// The player block's places, f64 each; the page names them all in js/layout.json. Those named there
/// and not here are always 0.
pub const GUN_AT: usize = STATE_LEN + 8;
pub const VERSION_AT: usize = GUN_AT + GUN_LEN;
pub const RELEASE_AT: usize = VERSION_AT + 1;
/// The guns carried, a bit for each place in the page's list.
pub const CARRIED_AT: usize = 63;
pub const LOWERED_AT: usize = 65;
pub const QUEUED_AT: usize = 66;
/// Spare rounds as hf_pl_spawn was given them: the gun never draws on them.
pub const POOLS_AT: usize = 67;
pub const SPRINT_WAIT_AT: usize = 278;
pub const BREATH_AT: usize = 279;
/// MoveState::step_ease and its rate.
pub const EASE_AT: usize = 280;
pub const CARRIER_AT: usize = 282;
/// The swim posture and its pitch (MoveState::swim_flat, swim_pitch).
pub const SWIM_AT: usize = 285;
pub const FRESH_ALIVE_AT: usize = 290;
pub const CALM_AT: usize = 293;
pub const WHOLE_AT: usize = 294;
/// GunData::single: 0 unset, 1 full auto, 2 single shot; SWITCH_FRESH more while Player::fresh.
pub const SWITCH_AT: usize = 295;
const SWITCH_FRESH: f64 = 531441.0;
pub const TURNED_AT: usize = 296;
/// Player::hips (BodyState::pack).
pub const HIPS_AT: usize = 301;
pub const PLAYER_LEN: usize = HIPS_AT + 2;
const _: () = assert!(WARDEN < GUNS);
/// The tick's output block: 0 shots, 1 dry, 2 startedReload, 3 finishedReload, 4 always 0, 5..8 eye, then
/// per shot (8 + 5k) offset x, y and direction x, y, z; then the gun in hand, 0, 0, -1 (no other gun is
/// coming), when in the tick the shot was due, the view turn and the tick.
pub const SWAP_OUT_AT: usize = 8 + 5 * MAX_PELLETS;
pub const OUT_LEN: usize = SWAP_OUT_AT + 8;

pub fn load_player(a: &[f64]) -> Player {
    let mut mv = load(&a[..STATE_LEN]);
    (mv.step_ease, mv.step_ease_rate) = (a[EASE_AT], a[EASE_AT + 1]);
    (mv.swim_flat, mv.swim_pitch) = (a[SWIM_AT], a[SWIM_AT + 1]);
    let single = match a[SWITCH_AT] % SWITCH_FRESH {
        1.0 => Some(false),
        2.0 => Some(true),
        _ => None,
    };
    Player {
        mv,
        id: a[STATE_LEN],
        ads: a[STATE_LEN + 1],
        health: a[STATE_LEN + 2],
        armor: a[STATE_LEN + 3],
        dead: a[STATE_LEN + 4] != 0.0,
        life_shots: a[STATE_LEN + 5],
        yaw: a[STATE_LEN + 6],
        pitch: a[STATE_LEN + 7],
        gun: GunData { single, ..load_gun(&a[GUN_AT..GUN_AT + GUN_LEN]) },
        must_release: a[RELEASE_AT] % 2.0 != 0.0,
        fresh: a[RELEASE_AT] >= 2.0,
        fresh_alive: a[FRESH_ALIVE_AT] != 0.0,
        lowered: a[LOWERED_AT],
        queued: a[QUEUED_AT] != 0.0,
        sprint_wait: a[SPRINT_WAIT_AT],
        breath: a[BREATH_AT],
        shown_aim: if a[STATE_LEN + 1] > 0.5 { 1.0 } else { 0.0 },
        hips: BodyState::unpack([a[HIPS_AT], a[HIPS_AT + 1]]),
        shown_gait: Default::default(),
        carrier: a[CARRIER_AT],
        calm: a[CALM_AT],
        whole: a[WHOLE_AT],
        turned: (a[TURNED_AT], a[TURNED_AT + 1]),
    }
}

pub fn store_player(p: &Player, a: &mut [f64]) {
    store(&p.mv, &mut a[..STATE_LEN]);
    a[EASE_AT..EASE_AT + 2].copy_from_slice(&[p.mv.step_ease, p.mv.step_ease_rate]);
    a[SWIM_AT..SWIM_AT + 2].copy_from_slice(&[p.mv.swim_flat, p.mv.swim_pitch]);
    a[STATE_LEN..GUN_AT].copy_from_slice(&[
        p.id,
        p.ads,
        p.health,
        p.armor,
        f64::from(p.dead),
        p.life_shots,
        p.yaw,
        p.pitch,
    ]);
    store_gun(&p.gun, &mut a[GUN_AT..GUN_AT + GUN_LEN]);
    a[VERSION_AT] = LAYOUT_VERSION as f64;
    a[RELEASE_AT] = f64::from(p.must_release) + 2.0 * f64::from(p.fresh);
    a[CARRIED_AT] = (1 << WARDEN) as f64;
    a[LOWERED_AT] = p.lowered;
    a[QUEUED_AT] = f64::from(p.queued);
    a[SPRINT_WAIT_AT] = p.sprint_wait;
    a[BREATH_AT] = p.breath;
    a[CARRIER_AT] = p.carrier;
    a[FRESH_ALIVE_AT] = f64::from(p.fresh_alive);
    (a[CALM_AT], a[WHOLE_AT]) = (p.calm, p.whole);
    a[SWITCH_AT] = p.gun.single.map_or(0.0, |s| if s { 2.0 } else { 1.0 }) + if p.fresh { SWITCH_FRESH } else { 0.0 };
    (a[TURNED_AT], a[TURNED_AT + 1]) = p.turned;
    a[HIPS_AT..HIPS_AT + 2].copy_from_slice(&p.hips.pack());
}

pub fn store_tick(t: &PlayerTick, a: &mut [f64]) {
    a.fill(0.0);
    a[..8].copy_from_slice(&[
        t.gun.count as f64,
        f64::from(t.gun.dry),
        f64::from(t.gun.started_reload),
        f64::from(t.gun.finished_reload),
        0.0,
        t.eye[0],
        t.eye[1],
        t.eye[2],
    ]);
    let (s, d) = (t.gun.shots[0], t.dirs[0]);
    a[8..13].copy_from_slice(&[s.0, s.1, d[0], d[1], d[2]]);
    a[SWAP_OUT_AT..OUT_LEN].copy_from_slice(&[
        WARDEN as f64,
        0.0,
        0.0,
        -1.0,
        t.gun.at,
        t.turn.0,
        t.turn.1,
        t.tick as f64,
    ]);
}
