use holdfast_sim::input::{from_move_input, packed, ADS, FIRE, RELOAD};
use holdfast_sim::movement::{MoveInput, Stance, World, JOG};
use holdfast_sim::player::{player_spawn, player_step, Match, Player, PlayerTick};
use holdfast_sim::weapons::BARE;

const SPRINT: MoveInput = MoveInput {
    forward: 1.0,
    right: 0.0,
    yaw: 0.0,
    jump: false,
    mantle: false,
    sprint: true,
    walk: false,
    stance: Stance::Stand,
};

fn sprinting(w: &World) -> (Player, u32) {
    let m = Match { world: w, seed: 3 };
    let mut p = player_spawn(1.0, 0.0, 0.0, 0.0, false);
    let mut out = PlayerTick::default();
    for t in 0..192 {
        assert!(player_step(&mut p, &packed(&from_move_input(t, &SPRINT, 0.0, 0)), &m, &mut out))
    }
    assert!(p.mv.sprinting && p.mv.vx.hypot(p.mv.vz) > JOG);
    (p, 192)
}

fn shots(p: &mut Player, from: u32, w: &World, buttons: u32, held: u32, ticks: u32) -> (usize, bool, Option<u32>) {
    let m = Match { world: w, seed: 3 };
    let (mut out, mut n, mut ran, mut first) = (PlayerTick::default(), 0, false, None);
    for t in 0..ticks {
        assert!(player_step(
            p,
            &packed(&from_move_input(from + t, &SPRINT, 0.0, if t < held { buttons } else { 0 })),
            &m,
            &mut out
        ));
        if out.gun.count > 0 {
            assert_eq!(p.lowered, 0.0, "a shot with the gun {} lowered", p.lowered);
            n += 1;
            first = first.or(Some(t));
        }
        if t < held {
            ran |= p.mv.sprinting
        }
    }
    (n, ran, first)
}
fn raise() -> u32 {
    (BARE.raise * 64.0).ceil() as u32
}

#[test]
fn out_of_a_sprint_the_gun_comes_up_before_it_fires_and_a_click_on_the_way_up_is_kept() {
    let w = World { boxes: vec![], floor: 0.0, terrain: None, ..Default::default() };

    let (mut p, t) = sprinting(&w);
    assert_eq!(p.lowered, 1.0, "a full sprint has the gun down");
    let (clicked, ran, first) = shots(&mut p, t, &w, FIRE, 2, 64);
    assert_eq!((clicked, ran, first), (1, false, Some(raise() - 1)), "a click out of a sprint");
    let _ = shots(&mut p, t + 64, &w, 0, 0, 128);
    assert!(p.mv.sprinting && p.lowered == 1.0, "the sprint did not come back");
    let (mut p, t) = sprinting(&w);
    let (held, ran, first) = shots(&mut p, t, &w, FIRE, 64, 64);
    let most = (BARE.rpm / 60.0).ceil() as usize + 1;
    assert!(
        !ran && first == Some(raise() - 1) && held >= 2 && held <= most,
        "holding fire for a second out of a sprint fired {held}, first at {first:?}"
    );
}

#[test]
fn a_gun_that_is_up_fires_at_once_a_short_sprint_costs_less_and_a_kept_click_lasts_one_tick() {
    let w = World { boxes: vec![], floor: 0.0, terrain: None, ..Default::default() };
    let m = Match { world: &w, seed: 3 };
    let jog = MoveInput { sprint: false, ..SPRINT };
    let mut out = PlayerTick::default();
    let mut p = player_spawn(1.0, 0.0, 0.0, 0.0, false);
    for t in 0..128 {
        assert!(player_step(&mut p, &packed(&from_move_input(t, &jog, 0.0, 0)), &m, &mut out))
    }
    assert_eq!(p.lowered, 0.0);
    assert!(player_step(&mut p, &packed(&from_move_input(128, &jog, 0.0, FIRE)), &m, &mut out));
    assert_eq!(out.gun.count, 1);
    let mut p = player_spawn(1.0, 0.0, 0.0, 0.0, false);
    let mut t = 0;
    while !p.mv.sprinting {
        assert!(player_step(&mut p, &packed(&from_move_input(t, &SPRINT, 0.0, 0)), &m, &mut out));
        t += 1;
        assert!(t < 200)
    }
    for _ in 0..3 {
        assert!(player_step(&mut p, &packed(&from_move_input(t, &SPRINT, 0.0, 0)), &m, &mut out));
        t += 1
    }
    assert!(p.lowered > 0.0 && p.lowered < 0.5, "lowered {}", p.lowered);
    let (n, _, first) = shots(&mut p, t, &w, FIRE, 64, 64);
    assert!(n >= 1 && first.is_some_and(|f| f >= 1 && f <= 5), "after a short sprint the first shot was at {first:?}");
    let (mut p, t) = sprinting(&w);
    p.gun.ammo = 3.0;
    assert!(player_step(&mut p, &packed(&from_move_input(t, &SPRINT, 0.0, FIRE | RELOAD)), &m, &mut out));
    assert!(p.queued);
    let (n, _, _) = shots(&mut p, t + 1, &w, 0, 0, 30);
    assert!(n == 0 && !p.queued, "a kept click fired {n} after a reload began");
    let (mut p, t) = sprinting(&w);
    p.health = 0.0;
    p.dead = true;
    assert!(player_step(&mut p, &packed(&from_move_input(t, &SPRINT, 0.0, FIRE)), &m, &mut out));
    assert!(!p.queued && p.lowered == 0.0 && out.gun.count == 0);
}

#[test]
fn aiming_out_of_a_sprint_ends_it_and_brings_the_sight_up() {
    let w = World { boxes: vec![], floor: 0.0, terrain: None, ..Default::default() };
    let (mut p, t) = sprinting(&w);
    let (n, ran, _) = shots(&mut p, t, &w, ADS, 64, 64);
    assert!(
        n == 0 && !ran && p.ads > 0.9,
        "aimed for a second out of a sprint: ads {}, sprinting {}",
        p.ads,
        p.mv.sprinting
    );
    assert!(p.mv.vx.hypot(p.mv.vz) < 4.5, "still at {} m/s", p.mv.vx.hypot(p.mv.vz));
}
