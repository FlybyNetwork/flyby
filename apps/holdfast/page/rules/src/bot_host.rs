//! The dock alone, the Warden with a red dot and a vertical grip, everyone for themselves.
use crate::area::DOCK;
use crate::bot::{turn_shots, Body, Bot, BOT};
use crate::hitbox::BodyPose;
use crate::input::{pack, INPUT_BYTES};
use crate::movement::{eye_toward, spawn, Stance, World, TICK};
use crate::nav::{Nav, NAV};
use crate::player::{player_spawn, player_step, step_shown, Match, Player, PlayerTick};
use crate::weapons::SHOT_REACH;
use core::ptr::addr_of_mut;

/// Metres of the world kept round the dock.
const ROUND: f64 = 30.0;
/// x, y, z, yaw, pitch, stance bits, shots, the shot's eye (3) and way (3), reload begun, rounds, on the
/// ground, metres to the target (0 with none).
const OUT: usize = 17;
const CROUCHED: u32 = 1;
const AIMING: u32 = 2;
const SPRINTING: u32 = 4;
const RELOADING: u32 = 8;

struct Mind {
    bot: Bot,
    player: Player,
    home: [f64; 2],
    up: bool,
    health: f64,
    armor: f64,
}
/// Another seat as it is seen: a body moved about by the host and drawn by the rules.
struct Seen {
    player: Player,
    alive: bool,
    shot: f64,
}
struct Host {
    world: World,
    nav: Nav,
    tick: u32,
    minds: Vec<Option<Mind>>,
    seen: Vec<Seen>,
    out: Vec<f64>,
    boxes: Vec<f64>,
}

static mut HOST: Option<Host> = None;
// Single-threaded wasm, as in lib.rs.
unsafe fn host() -> &'static mut Host {
    (*addr_of_mut!(HOST)).as_mut().expect("hb_load first")
}
unsafe fn mind(seat: usize) -> &'static mut Mind {
    host().minds[seat].as_mut().expect("hb_bot first")
}

/// The world with only the boxes about the dock: the rules there are the same, and every look costs less.
fn about_dock(w: World) -> World {
    let near = |lo: [f64; 3], hi: [f64; 3]| {
        hi[0] > DOCK.min[0] - ROUND
            && lo[0] < DOCK.max[0] + ROUND
            && hi[2] > DOCK.min[1] - ROUND
            && lo[2] < DOCK.max[1] + ROUND
    };
    let mut place = vec![usize::MAX; w.boxes.len()];
    let (mut boxes, mut materials) = (Vec::new(), Vec::new());
    for (i, b) in w.boxes.iter().enumerate().filter(|(_, b)| near(b.min, b.max)) {
        place[i] = boxes.len();
        boxes.push(*b);
        materials.extend(w.materials.get(i));
    }
    let kept = |list: &[usize]| list.iter().map(|&i| place[i]).filter(|&i| i != usize::MAX).collect();
    let capsules = w
        .capsules
        .iter()
        .filter(|c| {
            let b = c.bounds();
            near(b.min, b.max)
        })
        .copied()
        .collect();
    World {
        floor: w.floor,
        sea: w.sea,
        sheer: kept(&w.sheer),
        body_only: kept(&w.body_only),
        shot_only: kept(&w.shot_only),
        hollow: kept(&w.hollow),

        terrain: w.terrain,
        boxes,
        materials,
        capsules,
        ..Default::default()
    }
}

fn armed(at: [f64; 3], yaw: f64) -> Player {
    let mut p = player_spawn(0.0, at[0], at[1], at[2], true);
    (p.yaw, p.gun.grip) = (yaw, true);
    p
}

/// Loads the dock from hf_alloc's buffer for `seats` seats, and walks its ground once. Returns its boxes,
/// or E_DATA.
#[no_mangle]
pub unsafe extern "C" fn hb_load(n: usize, seats: usize) -> i32 {
    let Some(world) = crate::world_from_flat(&crate::scratch()[..n]).map(about_dock) else {
        return crate::E_DATA;
    };
    let nav = Nav::build(&world, DOCK.min[0], DOCK.max[0], DOCK.min[1], DOCK.max[1], &NAV);
    let seen = (0..seats).map(|_| Seen { player: armed([0.0; 3], 0.0), alive: false, shot: 0.0 }).collect();
    let boxes: Vec<f64> = world
        .boxes
        .iter()
        .enumerate()
        .flat_map(|(i, b)| {
            [
                b.min[0],
                b.min[1],
                b.min[2],
                b.max[0],
                b.max[1],
                b.max[2],
                world.meets_bodies(i) as u32 as f64 + 2.0 * world.stops_lines(i) as u32 as f64,
            ]
        })
        .collect();
    let count = world.boxes.len() as i32;
    *addr_of_mut!(HOST) = Some(Host {
        world,
        nav,
        tick: 0,
        minds: (0..seats).map(|_| None).collect(),
        seen,
        out: vec![0.0; OUT * seats],
        boxes,
    });
    count
}
/// The boxes about the dock, 7 numbers each: min and max in world metres, then 1 if bodies meet it plus 2
/// if lines do.
#[no_mangle]
pub unsafe extern "C" fn hb_boxes() -> *const f64 {
    host().boxes.as_ptr()
}

/// A new bot on `seat`: `skill` is how well it aims and `quick` how fast its eye is, 0 to 1 (Bot::skill,
/// Bot::quick).
#[no_mangle]
pub unsafe extern "C" fn hb_bot(seat: usize, seed: u32, skill: f64, quick: f64) {
    let mut bot = Bot::new(seed);
    (bot.skill, bot.quick) = (skill, quick);
    host().minds[seat] =
        Some(Mind { bot, player: armed([0.0; 3], 0.0), home: [0.0; 2], up: false, health: 100.0, armor: 0.0 });
}
#[no_mangle]
pub unsafe extern "C" fn hb_gone(seat: usize) {
    host().minds[seat] = None
}

/// A new life for the bot on `seat`, which roams about (`home_x`, `home_z`).
#[no_mangle]
pub unsafe extern "C" fn hb_place(seat: usize, x: f64, y: f64, z: f64, yaw: f64, home_x: f64, home_z: f64) {
    let m = mind(seat);
    (m.player, m.home, m.up) = (armed([x, y, z], yaw), [home_x, home_z], true);
    m.bot.placed();
}
/// Puts the bot back where the session has it: it knows all it knew, and plans its walk afresh.
#[no_mangle]
pub unsafe extern "C" fn hb_put(seat: usize, x: f64, y: f64, z: f64) {
    let m = mind(seat);
    let (stance, eye) = (m.player.mv.stance, m.player.mv.eye);
    m.player.mv = spawn(x, y, z);
    (m.player.mv.stance, m.player.mv.eye) = (stance, eye);
    m.bot.regrid();
}
/// What the session says of the bot itself.
#[no_mangle]
pub unsafe extern "C" fn hb_vitals(seat: usize, up: u32, health: f64, armor: f64) {
    let m = mind(seat);
    (m.up, m.health, m.armor) = (up != 0, health, armor);
}
#[no_mangle]
pub unsafe extern "C" fn hb_rounds(seat: usize, rounds: f64) {
    mind(seat).player.gun.ammo = rounds
}

/// Where and how `seat` is seen this tick.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn hb_see(
    seat: usize,
    alive: u32,
    x: f64,
    y: f64,
    z: f64,
    vx: f64,
    vy: f64,
    vz: f64,
    yaw: f64,
    pitch: f64,
    stance: u32,
) {
    let s = &mut host().seen[seat];
    let p = &mut s.player;
    s.alive = alive != 0;
    (p.yaw, p.pitch) = (yaw, pitch);
    let m = &mut p.mv;
    (m.x, m.y, m.z, m.vx, m.vy, m.vz) = (x, y, z, vx, vy, vz);
    m.stance = if stance & CROUCHED != 0 { Stance::Crouch } else { Stance::Stand };
    m.eye = eye_toward(m.eye, m.stance, TICK);
    (m.grounded, m.sprinting) = (vy.abs() < 1.0, stance & SPRINTING != 0);
    p.ads = if stance & AIMING != 0 { 1.0 } else { 0.0 };
}
/// `seat` was heard to fire this tick.
#[no_mangle]
pub unsafe extern "C" fn hb_shot(seat: usize) {
    let h = host();
    h.seen[seat].shot = SHOT_REACH
}
/// The bot on `seat` was hit by `by`, whose eye was at (x, y, z).
#[no_mangle]
pub unsafe extern "C" fn hb_struck(seat: usize, by: usize, x: f64, y: f64, z: f64) {
    mind(seat).bot.struck([x, y, z], by)
}
#[no_mangle]
pub unsafe extern "C" fn hb_killed(seat: usize, victim: usize) {
    mind(seat).bot.killed(victim)
}
/// `seat` has a new holder.
#[no_mangle]
pub unsafe extern "C" fn hb_forget(seat: usize) {
    for m in host().minds.iter_mut().flatten() {
        m.bot.forget(seat)
    }
}

/// One tick of every bot that is up, as a match runs it: all sense the same bodies, and one walk is
/// planned among them.
#[no_mangle]
pub unsafe extern "C" fn hb_tick() {
    let Host { world, nav, tick, minds, seen, out, .. } = host();
    for s in seen.iter_mut().filter(|s| s.alive) {
        step_shown(&mut s.player, world);
    }
    let bodies: Vec<Option<Body>> = seen
        .iter()
        .map(|s| {
            s.alive.then(|| {
                let (p, pose) = (&s.player, BodyPose::of_player(&s.player));
                Body {
                    mv: &p.mv,
                    yaw: p.yaw,
                    pitch: p.pitch,
                    facing: pose.yaw + crate::twist::angle(&pose.hips, pose.yaw),
                    gait: pose.gait,
                    shot: s.shot,
                }
            })
        })
        .collect();

    let rules = Match { world, seed: 1 };
    let (mut may_plan, mut t, mut packed) = (true, PlayerTick::default(), [0u8; INPUT_BYTES]);
    for (seat, m) in minds.iter_mut().enumerate() {
        let Some(m) = m.as_mut().filter(|m| m.up) else {
            continue;
        };
        let mut others = bodies.clone();
        others[seat] = None;
        (m.player.health, m.player.armor) = (m.health, m.armor);
        let input = m.bot.think(world, nav, m.home, &m.player, seat, &others, *tick, &mut may_plan, &BOT);
        pack(&input, &mut packed);
        let p = &mut m.player;
        player_step(p, &packed, &rules, &mut t);
        turn_shots(&mut t, p, m.bot.shot_off());
        // A fall or the water hurts nobody here: only the session does.
        p.dead = false;
        let bits = if p.mv.stance == Stance::Stand { 0 } else { CROUCHED }
            + if p.ads > 0.5 { AIMING } else { 0 }
            + if p.mv.sprinting { SPRINTING } else { 0 }
            + if p.gun.reloading > 0.0 { RELOADING } else { 0 };
        let far = m
            .bot
            .target
            .and_then(|j| bodies[j].as_ref())
            .map_or(0.0, |b| (b.mv.x - p.mv.x).hypot(b.mv.z - p.mv.z).hypot(b.mv.y - p.mv.y));
        let [e, d] = [t.eye, t.dirs[0]];
        out[seat * OUT..(seat + 1) * OUT].copy_from_slice(&[
            p.mv.x,
            p.mv.y,
            p.mv.z,
            p.yaw,
            p.pitch,
            bits as f64,
            t.gun.count as f64,
            e[0],
            e[1],
            e[2],
            d[0],
            d[1],
            d[2],
            t.gun.started_reload as u32 as f64,
            p.gun.ammo,
            p.mv.grounded as u32 as f64,
            far,
        ]);
    }
    drop(bodies);
    for s in seen.iter_mut() {
        s.shot = 0.0
    }
    *tick += 1;
}
#[no_mangle]
pub unsafe extern "C" fn hb_out(seat: usize) -> *const f64 {
    host().out[seat * OUT..].as_ptr()
}
