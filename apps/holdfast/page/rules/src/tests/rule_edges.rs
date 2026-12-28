use holdfast_sim::accuracy::GunMotion;
use holdfast_sim::gun::{gun_spawn, gun_step, GunData, GunTick};
use holdfast_sim::input::{from_move_input, packed, FIRE, RELOAD};
use holdfast_sim::movement::{spawn, step, Bx, MoveInput, MoveState, Stance, World, JOG, TICK, TRAVERSALS};
use holdfast_sim::player::{player_spawn, player_step, Match, Player, PlayerTick};
use holdfast_sim::rng::Rng;
use holdfast_sim::weapons::BARE;

const IDLE: MoveInput = MoveInput {
    forward: 0.0,
    right: 0.0,
    yaw: 0.0,
    jump: false,
    mantle: false,
    sprint: false,
    walk: false,
    stance: Stance::Stand,
};
const FWD: MoveInput = MoveInput { forward: 1.0, ..IDLE };
const SPRINTING: MoveInput = MoveInput { forward: 1.0, sprint: true, ..IDLE };
const STILL: GunMotion =
    GunMotion { stance: Stance::Stand, airborne: false, speed: 0.0, vertical_speed: 0.0, ads: 0.0, one_handed: false };

fn ticks(s: f64) -> usize {
    (s / TICK).ceil() as usize
}
fn gstep(g: &mut GunData, trigger: bool, reload: bool) -> GunTick {
    let mut out = GunTick::default();
    gun_step(g, TICK, trigger, reload, true, true, &STILL, &mut Rng::new(1), &mut out);
    out
}

fn bx(min: [f64; 3], max: [f64; 3]) -> Bx {
    Bx { min, max }
}
fn world(boxes: Vec<Bx>) -> World {
    World { boxes, floor: 0.0, terrain: None, ..Default::default() }
}
fn step1(mut s: MoveState, i: MoveInput, w: &World) -> MoveState {
    step(&mut s, &i, w, TICK);
    s
}
fn run(mut s: MoveState, i: MoveInput, seconds: f64, w: &World) -> MoveState {
    for _ in 0..(seconds / TICK).round() as usize {
        step(&mut s, &i, w, TICK)
    }
    s
}
fn speed(s: &MoveState) -> f64 {
    s.vx.hypot(s.vz)
}

fn game(w: &World) -> Match<'_> {
    Match { world: w, seed: 5 }
}
fn tick(p: &mut Player, m: &Match, t: u32, mv: &MoveInput, buttons: u32) -> PlayerTick {
    let mut out = PlayerTick::default();
    assert!(player_step(p, &packed(&from_move_input(t, mv, 0.0, buttons)), m, &mut out));
    out
}

#[test]
fn a_reload_with_rounds_left_takes_the_reload_time_and_from_empty_the_empty_reload_time() {
    let d = &BARE;

    for (left, secs) in [(d.mag - 1.0, d.reload), (0.0, d.reload_empty)] {
        let mut g = GunData { ammo: left, ..gun_spawn(false, false) };
        assert!(gstep(&mut g, false, true).started_reload);
        let n = (1..2000).find(|_| gstep(&mut g, false, false).finished_reload).unwrap();
        assert_eq!(n, ticks(secs), "reloading with {left} left");
        assert_eq!(g.ammo, d.mag);
    }
}

#[test]
fn a_full_magazine_does_not_reload() {
    let d = &BARE;

    let mut g = gun_spawn(false, false);
    for _ in 0..64 {
        let t = gstep(&mut g, false, true);
        assert!(!t.started_reload && !t.finished_reload);
    }
    assert_eq!((g.ammo, g.reloading), (d.mag, 0.0));
}

#[test]
fn no_shot_is_fired_while_a_reload_is_under_way_even_with_rounds_in_the_magazine() {
    let d = &BARE;
    let mut g = GunData { ammo: d.mag - 1.0, ..gun_spawn(false, false) };
    assert!(gstep(&mut g, false, true).started_reload);
    for k in 1.. {
        let t = gstep(&mut g, k % 2 == 0, false);
        if t.finished_reload {
            break;
        }
        assert_eq!(t.count, 0, "fired {k} ticks into its reload");
    }
}

#[test]
fn holding_reload_through_a_reload_neither_restarts_nor_lengthens_it() {
    let d = &BARE;

    let mut g = GunData { ammo: d.mag - 1.0, ..gun_spawn(false, false) };
    assert!(gstep(&mut g, false, true).started_reload);
    let n = (1..2000).find(|_| {
        let t = gstep(&mut g, false, true);
        assert!(!t.started_reload, "restarted");
        t.finished_reload
    });
    assert_eq!(n, Some(ticks(d.reload)));
}

fn fired(g: &mut GunData, ticks: usize, trigger: impl Fn(usize) -> bool) -> Vec<usize> {
    (0..ticks).filter(|&t| gstep(g, trigger(t), false).count > 0).collect()
}
#[test]
fn the_gun_never_fires_faster_than_its_listed_rate_over_any_run_of_shots_however_the_trigger_is_worked() {
    let d = &BARE;

    let cycle = 60.0 / d.rpm;
    let mut seed = 0x2545f491u32;
    let mut pattern = vec![];
    for t in 0..600 {
        pattern.push(t % 2 == 0)
    }
    while pattern.len() < 6000 {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        let (on, off) =
            ((seed >> 8) as usize % 6 + 1, if seed % 7 == 0 { 200 } else { (seed >> 16) as usize % 14 + 1 });
        pattern.extend(std::iter::repeat_n(true, on).chain(std::iter::repeat_n(false, off)));
    }
    let mut g = GunData { ammo: 1e6, ..gun_spawn(false, false) };
    let shots = fired(&mut g, pattern.len(), |t| pattern[t]);
    assert!(shots.len() > 20);
    for i in 0..shots.len() {
        for j in i + 1..shots.len() {
            let (span, least) = ((shots[j] - shots[i]) as f64 * TICK, (j - i) as f64 * cycle - TICK);
            assert!(span > least - 1e-9, "shots {i}..{j} in {span} s, the listed rate needs more than {least} s");
        }
    }
}

#[test]
fn each_shot_takes_one_round() {
    let d = &BARE;

    let mut g = gun_spawn(false, false);
    assert_eq!(gstep(&mut g, true, false).count, 1);
    assert_eq!((g.ammo, g.shots), (d.mag - 1.0, 1.0));
}

#[test]
fn a_reload_runs_on_while_the_gun_is_lowered_for_a_sprint() {
    let w = world(vec![]);
    let m = game(&w);
    let mut p = player_spawn(1.0, 0.0, 0.0, 0.0, false);
    tick(&mut p, &m, 0, &IDLE, 0);
    assert_eq!(tick(&mut p, &m, 1, &IDLE, FIRE).gun.count, 1);
    tick(&mut p, &m, 2, &IDLE, 0);
    assert!(tick(&mut p, &m, 3, &IDLE, RELOAD).gun.started_reload);
    let mut lowered = false;
    let n = (1u32..400).find(|&k| {
        let o = tick(&mut p, &m, 3 + k, &SPRINTING, 0);
        lowered |= p.lowered == 1.0 && p.mv.sprinting;
        o.gun.finished_reload
    });
    assert!(lowered, "the gun went all the way down");
    assert_eq!(n, Some(ticks(BARE.reload) as u32));
    assert_eq!(p.gun.ammo, BARE.mag);
}

#[test]
fn backing_away_from_a_crate_the_climb_key_does_not_climb_it() {
    let crate_ = world(vec![bx([-1.0, 0.0, -3.0], [1.0, 1.0, -1.0])]);
    let mut s = run(spawn(0.0, 0.0, -0.5), IDLE, 0.2, &crate_);
    for i in 0..20 {
        s = step1(s, MoveInput { forward: -1.0, mantle: i % 2 == 0, ..IDLE }, &crate_);
        assert!(s.traverse.is_none(), "tick {i}");
    }
}

#[test]
fn a_stance_asked_for_in_the_air_waits_for_the_landing() {
    let open = world(vec![]);
    let stance = Stance::Crouch;

    let mut s = step1(run(spawn(0.0, 0.0, 0.0), IDLE, 0.1, &open), MoveInput { jump: true, ..IDLE }, &open);
    assert!(!s.grounded);
    while !s.grounded {
        s = step1(s, MoveInput { stance, ..IDLE }, &open);
        if !s.grounded {
            assert_eq!(s.stance, Stance::Stand, "{stance:?} taken in the air")
        }
    }
    assert_eq!(run(s, MoveInput { stance, ..IDLE }, 0.1, &open).stance, stance);
}

#[test]
fn a_vault_lands_moving_on_at_the_vault_exit_share_of_a_jog_and_a_climb_lands_still() {
    let go = MoveInput { jump: true, mantle: true, ..FWD };
    let exit = JOG * 0.8;
    let wall = world(vec![bx([-3.0, 0.0, -1.5], [3.0, 1.1, -1.0])]);
    let mut s = step1(run(spawn(0.0, 0.0, 0.0), FWD, 0.14, &wall), go, &wall);
    let t = s.traverse.expect("vaults");
    assert!(TRAVERSALS[t.kind].over);
    while s.traverse.is_some() {
        s = step1(s, IDLE, &wall)
    }
    assert!(s.grounded && (s.vx - t.dx * exit).abs() < 1e-12 && (s.vz - t.dz * exit).abs() < 1e-12, "{s:?}");

    let crate_ = world(vec![bx([-1.0, 0.0, -3.0], [1.0, 1.0, -1.0])]);
    let mut s = step1(run(spawn(0.0, 0.0, 0.0), FWD, 0.14, &crate_), go, &crate_);
    assert!(!TRAVERSALS[s.traverse.expect("climbs").kind].over);
    while s.traverse.is_some() {
        s = step1(s, IDLE, &crate_)
    }
    assert_eq!(speed(&s), 0.0);
}
