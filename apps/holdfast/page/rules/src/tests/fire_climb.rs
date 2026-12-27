use holdfast_sim::accuracy::GunMotion;
use holdfast_sim::gun::{gun_spawn, gun_step, GunTick};
use holdfast_sim::input::{from_move_input, packed, ADS, FIRE};
use holdfast_sim::movement::{Bx, MoveInput, Stance, World, TICK};
use holdfast_sim::player::{player_spawn, player_step, Match, PlayerTick};
use holdfast_sim::rng::Rng;

const FWD: MoveInput = MoveInput {
    forward: 1.0,
    right: 0.0,
    yaw: 0.0,
    jump: false,
    mantle: false,
    sprint: false,
    walk: false,
    stance: Stance::Stand,
};

#[test]
fn a_gun_fires_through_a_climb_without_its_sights_and_aims_again_as_the_climb_ends() {
    let w = World {
        boxes: vec![Bx { min: [-1.0, 0.0, -3.0], max: [1.0, 1.0, -1.0] }],
        floor: 0.0,
        terrain: None,
        ..Default::default()
    };
    let m = Match { world: &w, seed: 5 };
    let mut p = player_spawn(1.0, 0.0, 0.0, 0.0, false);
    let mut out = PlayerTick::default();
    let (mut t, mut climbing, mut fired, mut lowest) = (0, 0, 0, 1.0f64);
    for _ in 0..40 {
        player_step(&mut p, &packed(&from_move_input(t, &MoveInput { forward: 0.0, ..FWD }, 0.0, ADS)), &m, &mut out);
        t += 1
    }
    assert!(p.ads > 0.9);
    for _ in 0..9 {
        player_step(&mut p, &packed(&from_move_input(t, &FWD, 0.0, ADS)), &m, &mut out);
        t += 1
    }
    for k in 0..160 {
        let go = MoveInput { jump: k < 5, mantle: k < 5, ..FWD };
        player_step(&mut p, &packed(&from_move_input(t, &go, 0.0, ADS | FIRE)), &m, &mut out);
        t += 1;
        if p.mv.traverse.is_some() {
            climbing += 1;
            fired += usize::from(out.gun.count > 0);
            lowest = lowest.min(p.ads)
        }
    }
    assert!(climbing > 10 && fired >= 3, "{climbing} ticks climbing, {fired} shots during them");
    assert!(lowest < 0.2, "the sights only came down to {lowest} during the climb");
    assert!(p.mv.traverse.is_none() && p.ads > 0.9, "after the climb, aim still held: ads {}", p.ads);
}

fn shot_at(one_handed: bool, speed: f64) -> (f64, f64) {
    let m = GunMotion { stance: Stance::Stand, airborne: false, speed, vertical_speed: 0.0, ads: 0.0, one_handed };
    let (mut miss, mut kick) = (0.0, 0.0);
    for seed in 1..=400 {
        let (mut g, mut rng, mut out) = (gun_spawn(false, false), Rng::new(seed), GunTick::default());
        gun_step(&mut g, TICK, true, false, true, true, &m, &mut rng, &mut out);
        assert!(out.count > 0);
        miss += out.shots[0].0.hypot(out.shots[0].1) / 400.0;
        kick = g.recoil.vel_x.hypot(g.recoil.vel_y);
    }
    (miss, kick)
}

#[test]
fn held_one_handed_the_gun_scatters_and_kicks() {
    let ((two, kick), (one, kick_one)) = (shot_at(false, 0.0), shot_at(true, 0.0));
    assert!(one > 0.07 && one > two * 2.0 && kick_one > kick * 1.5, "{two} to {one} rad, kick {kick} to {kick_one}");
}

fn climbing_shot() -> f64 {
    let w = World {
        boxes: vec![Bx { min: [-1.0, 0.0, -3.0], max: [1.0, 1.0, -1.0] }],
        floor: 0.0,
        terrain: None,
        ..Default::default()
    };
    let mut miss = 0.0;
    for seed in 1..=200 {
        let m = Match { world: &w, seed };
        let (mut p, mut out, mut t) = (player_spawn(1.0, 0.0, 0.0, 0.0, false), PlayerTick::default(), 0);
        for _ in 0..9 {
            player_step(&mut p, &packed(&from_move_input(t, &FWD, 0.0, 0)), &m, &mut out);
            t += 1
        }
        let mut shot = None;
        for k in 0..64 {
            let climbing = p.mv.traverse.is_some();
            player_step(
                &mut p,
                &packed(&from_move_input(
                    t,
                    &MoveInput { jump: k < 5, mantle: k < 5, ..FWD },
                    0.0,
                    if climbing { FIRE } else { 0 },
                )),
                &m,
                &mut out,
            );
            t += 1;
            if out.gun.count > 0 {
                assert!(climbing);
                shot = Some(out.gun.shots[0].0.hypot(out.gun.shots[0].1));
                break;
            }
        }
        miss += shot.expect("fires during the climb") / 200.0;
    }
    miss
}

#[test]
fn a_shot_from_a_climb_scatters_far_more_than_one_from_a_jog() {
    let (jogging, climbing) = (shot_at(false, 4.4).0, climbing_shot());
    assert!(climbing > jogging + 0.05, "{jogging} jogging, {climbing} climbing");
}

#[test]
fn in_a_climb_a_gun_fires_only_toward_the_ledge() {
    let w = World {
        boxes: vec![Bx { min: [-1.0, 0.0, -3.0], max: [1.0, 1.0, -1.0] }],
        floor: 0.0,
        terrain: None,
        ..Default::default()
    };
    let shots = |turn: f64, tip: f64| {
        let m = Match { world: &w, seed: 5 };
        let (mut p, mut out, mut t, mut fired, mut climbing) =
            (player_spawn(1.0, 0.0, 0.0, 0.0, false), PlayerTick::default(), 0, 0, 0);
        for _ in 0..9 {
            player_step(&mut p, &packed(&from_move_input(t, &FWD, 0.0, 0)), &m, &mut out);
            t += 1
        }
        for k in 0..160 {
            let on = p.mv.traverse.is_some();
            let go = MoveInput { jump: k < 5, mantle: k < 5, yaw: if on { turn } else { 0.0 }, ..FWD };
            player_step(
                &mut p,
                &packed(&from_move_input(t, &go, if on { tip } else { 0.0 }, if on { FIRE } else { 0 })),
                &m,
                &mut out,
            );
            t += 1;
            if on && p.mv.traverse.is_some() {
                climbing += 1;
                fired += usize::from(out.gun.count > 0)
            }
        }
        assert!(climbing > 10, "{climbing} ticks climbing at {turn}");
        fired
    };
    assert!(
        shots(0.0, 0.0) >= 3
            && shots(0.9, 0.0) >= 3
            && shots(-0.9, 0.0) >= 3
            && shots(0.0, 0.9) >= 3
            && shots(0.0, -0.9) >= 3
            && shots(0.6, 0.6) >= 3
    );
    assert_eq!((shots(1.2, 0.0), shots(-1.2, 0.0), shots(3.1, 0.0)), (0, 0, 0));
    assert_eq!((shots(0.0, -1.5), shots(0.0, 1.2), shots(0.8, 0.8), shots(-0.8, -0.8)), (0, 0, 0, 0));
}
