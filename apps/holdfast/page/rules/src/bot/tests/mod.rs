//! What the tests of a bot share: the worlds they are set in, and the bots that play there.
mod aiming;
mod character;
mod cover;
mod firing;
mod hits;
mod kills;
mod moving;
mod peeking;
mod swimming;
mod targets;

use super::*;
use super::{
    aiming::*, character::*, cover::*, deciding::*, firing::*, moving::*, peeking::*, swimming::*, targets::*,
};
use crate::aim::{aim, off_by, toward, Aim, AIM};
use crate::ballistics::ROUND;
use crate::damage::MAX_HEALTH;
use crate::hear::Heard;
use crate::hitbox::{body as shape, BodyPose};
use crate::input::{PlayerInput, ADS, FIRE};
use crate::movement::{float_at, posture, spawn, swimming, MoveState, Stance, World, TICK};
use crate::nav::{Nav, NAV};
use crate::player::{eye_point, wrap_yaw, Player};
use crate::sense::{clear, cover, exposed, Seen};
use crate::terrain::terrain_height;
use crate::weapons::gun_def;

thread_local! { pub static LOOKS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) } }

fn hide_scene(
    boxes: Vec<crate::movement::Bx>,
    from: [f64; 3],
    spot: [f64; 3],
    seed: u32,
    secs: f64,
    set: impl Fn(&mut Bot, &mut crate::player::Player),
    push: impl Fn(&mut MoveState),
) -> Vec<(bool, f64, bool, bool, Phase, &'static str, bool)> {
    use crate::input::packed;
    use crate::nav::NAV;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
    let m = Match { world: &w, seed: 7 };
    let foe = player_spawn(1.0, 0.0, 0.0, -20.0, false);
    let mut me = player_spawn(2.0, from[0], from[1], from[2], false);
    let others =
        [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }), None];
    let mut b = Bot::steady(seed);
    (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
    b.seen[0] = Seen { notice: 1.0, known: true, at: [0.0, 0.0, -20.0], age: 0.0, ..Seen::default() };
    (b.fresh, b.target, b.against, b.engaged) = (false, Some(0), Some(0), true);
    (b.aim.yaw, b.aim.pitch) = toward(eye_point(&me.mv, 0.0, &w), [0.0, foe.mv.eye * 0.72, -20.0]);
    set(&mut b, &mut me);
    (0..(secs / TICK) as u32)
        .map(|tick| {
            let shots = me.life_shots;
            let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
            assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
            push(&mut me.mv);
            (
                (me.life_shots > shots),
                (me.mv.x - spot[0]).hypot(me.mv.z - spot[2]),
                (posture(me.mv.eye) - posture(Stance::Crouch.eye())).abs() < 0.05,
                b.hide,
                b.phase,
                b.why,
                b.due,
            )
        })
        .collect()
}
const LOW_WALL: crate::movement::Bx = crate::movement::Bx { min: [-2.0, 0.0, -1.6], max: [6.0, 1.4, -1.0] };
const SPOT: [f64; 3] = [1.5, 0.0, 0.0];
fn run_to_hide(b: &mut Bot, _: &mut crate::player::Player) {
    (b.phase, b.cover, b.hide, b.peek) = (Phase::Move, Some(SPOT), true, None);
    b.phase_for = b.time_for(BOT.hide, true)
}

fn sizes(far: f64, ammo: f64) -> Vec<u32> {
    sizes_as(Temper::Steady, far, ammo)
}
fn sizes_as(temper: Temper, far: f64, ammo: f64) -> Vec<u32> {
    let mut b = Bot { temper, ..Bot::steady(5) };
    b.habits.hold = 1.0;
    let mut seen: Vec<u32> = (0..400).map(|_| b.burst(far, ammo, &BOT)).collect();
    seen.sort();
    seen.dedup();
    seen
}

fn open_ground(boxes: Vec<crate::movement::Bx>) -> (World, Nav) {
    let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -40.0, 40.0, -40.0, 40.0, &crate::nav::NAV);
    (w, nav)
}

const HOME: [f64; 2] = [0.0, 0.0];
fn duel_with(
    ammo: f64,
    seed: u32,
    far: f64,
    style: Option<Style>,
    hits: &[u32],
    secs: f64,
) -> Vec<(bool, f64, bool, Style, Phase, &'static str)> {
    duel_set(ammo, seed, far, style, hits, secs, |_| {}).0
}
fn duel_set(
    ammo: f64,
    seed: u32,
    far: f64,
    style: Option<Style>,
    hits: &[u32],
    secs: f64,
    set: impl Fn(&mut Bot),
) -> (Vec<(bool, f64, bool, Style, Phase, &'static str)>, Bot, [f64; 2]) {
    use crate::input::packed;
    use crate::nav::NAV;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let w = World { floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
    let m = Match { world: &w, seed: 7 };
    let body = |id: f64, z: f64| player_spawn(id, 0.0, 0.0, z, false);
    let (foe, mut me) = (body(1.0, -far), body(2.0, 0.0));
    me.gun.ammo = ammo;
    let others =
        [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }), None];
    let mut b = Bot::steady(seed);
    (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
    b.seen[0] = Seen { notice: 1.0, known: true, at: [0.0, 0.0, -far], age: 0.0, ..Seen::default() };
    (b.fresh, b.target, b.against) = (false, Some(0), Some(0));
    if let Some(st) = style {
        (b.style, b.engaged, b.phase) = (st, true, Phase::Settle);
        b.settle(far, true, far > BOT.close, &BOT)
    }
    (b.aim.yaw, b.aim.pitch) = toward(eye_point(&me.mv, 0.0, &w), [0.0, foe.mv.eye * 0.72, -far]);
    set(&mut b);
    let mid = (Stance::Stand.eye() + Stance::Crouch.eye()) / 2.0;
    let ticks = (0..(secs / TICK) as u32)
        .map(|tick| {
            if hits.contains(&tick) {
                b.struck([0.0, Stance::Stand.eye(), -far], 0)
            }
            let shots = me.life_shots;
            let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
            assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
            (me.life_shots > shots, me.mv.vx.hypot(me.mv.vz), me.mv.eye < mid, b.style, b.phase, b.why)
        })
        .collect();
    (ticks, b, [me.mv.x, me.mv.z])
}

fn quay(flights: &[f64], more: &[crate::movement::Bx]) -> World {
    use crate::movement::Bx;
    let mut boxes = vec![Bx { min: [-20.0, -10.0, -90.0], max: [20.0, 1.0, -20.0] }];
    for &x in flights {
        for k in 0..12 {
            let top = -2.0 + 0.25 * k as f64;
            boxes.push(Bx {
                min: [x - 1.0, -10.0, -20.0 + 0.3 * (11 - k) as f64],
                max: [x + 1.0, top, -20.0 + 0.3 * (12 - k) as f64],
            });
        }
    }
    boxes.extend_from_slice(more);
    World { floor: -10.0, sea: Some(0.0), terrain: None, boxes, ..Default::default() }
}

#[allow(clippy::too_many_arguments)]
fn ticks_set(
    w: &World,
    nav: &Nav,
    at: [f64; 3],
    far: f64,
    ammo: f64,
    ending: bool,
    phase: Phase,
    phase_for: f64,
    seed: u32,
    n: u32,
    set: impl Fn(&mut Bot, &mut Player),
    stop: impl Fn(&Bot, &mut Player) -> bool,
) -> Bot {
    use crate::player::player_spawn;
    let body = |id: f64, at: [f64; 3]| player_spawn(id, at[0], at[1], at[2], false);
    let (foe, mut me) = (body(1.0, [at[0], at[1], at[2] - far]), body(2.0, at));
    (me.gun.ammo, me.ads) = (ammo, 1.0);
    if ending {
        me.gun.reloading = TICK
    }
    let others =
        [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }), None];
    let mut b = Bot::steady(seed);
    (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
    b.seen[0] = Seen { notice: 1.0, known: true, at: [foe.mv.x, foe.mv.y, foe.mv.z], age: 0.0, ..Seen::default() };
    (b.fresh, b.target, b.against, b.engaged, b.phase, b.phase_for, b.left, b.bursts) =
        (false, Some(0), Some(0), true, phase, phase_for, 1, 1);
    (b.aim.yaw, b.aim.pitch) = toward(eye_point(&me.mv, 0.0, w), [foe.mv.x, foe.mv.y + foe.mv.eye * 0.72, foe.mv.z]);
    set(&mut b, &mut me);
    for tick in 1..=n {
        b.think(w, nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
        if stop(&b, &mut me) {
            break;
        }
    }
    b
}
fn on_ground(
    boxes: Vec<crate::movement::Bx>,
    shot: bool,
    set: impl Fn(&mut Bot, &mut Player),
) -> (Phase, &'static str, PlayerInput) {
    use crate::nav::NAV;
    use crate::player::player_spawn;
    let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -30.0, 30.0, -30.0, 30.0, &NAV);
    let body = |id: f64, z: f64| player_spawn(id, 0.0, 0.0, z, false);
    let (foe, behind, mut me) = (body(1.0, -20.0), body(2.0, 15.0), body(3.0, 0.0));
    let others = [
        Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
        Some(Body { mv: &behind.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
        None,
    ];
    let mut b = Bot::steady(7);
    (b.seen, b.foes) = (vec![Seen::default(); 3], vec![NO_FOE; 3]);
    b.seen[0] = Seen { notice: 1.0, known: true, at: [0.0, 0.0, -20.0], age: 0.0, ..Seen::default() };
    if shot {
        (b.seen[1].known, b.seen[1].at, b.foes[1].hit, b.foes[1].ages[0]) = (true, [0.0, 0.0, 15.0], 0.3, 0.3)
    }
    (b.fresh, b.target, b.against) = (false, Some(0), Some(0));
    (b.aim.yaw, b.aim.pitch) = toward(eye_point(&me.mv, 0.0, &w), [0.0, Stance::Stand.eye(), -20.0]);
    set(&mut b, &mut me);
    let mut may = true;
    let out = b.think(&w, &nav, HOME, &me, 2, &others, 1, &mut may, &BOT);
    (b.phase, b.why, out)
}

fn hides_from(boxes: Vec<crate::movement::Bx>, me: [f64; 3], threat: [f64; 3], due: bool) -> (Bot, World, Nav) {
    use crate::nav::NAV;
    let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -30.0, 30.0, -30.0, 30.0, &NAV);
    let mut b = Bot::steady(7);
    (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
    b.seen[0] = Seen { notice: 1.0, known: true, at: [threat[0], 0.0, threat[2]], age: 0.0, ..Seen::default() };
    (b.fresh, b.target, b.against, b.due) = (false, Some(0), Some(0), due);
    let mv = spawn(me[0], me[1], me[2]);
    (b.aim.yaw, b.aim.pitch) = toward(eye_point(&mv, 0.0, &w), threat);
    b.take_cover(&nav, &w, &mv, threat, true, &BOT);
    (b, w, nav)
}

const ENEMY: [f64; 3] = [0.0, 10.0, -20.0];
const CRATE_LEFT: crate::movement::Bx =
    crate::movement::Bx { min: [-4.5, 0.0, -0.5], max: [-2.5, Stance::Crouch.eye() + 0.95, 0.3] };
