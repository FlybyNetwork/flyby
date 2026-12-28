use holdfast_sim::hitbox::{body, show_aim, show_yaw, BodyPose};
use holdfast_sim::input::{packed, PlayerInput, ADS};
use holdfast_sim::movement::{spawn, Stance, Traversing, World, TICK};
use holdfast_sim::player::{player_spawn, player_step, Match, Player, PlayerTick};

fn open() -> World {
    World { boxes: vec![], floor: 0.0, terrain: None, ..Default::default() }
}

fn step(p: &mut Player, w: &World, tick: u32, aim: bool) {
    let m = Match { world: w, seed: 1 };
    let i = PlayerInput {
        tick,
        buttons: if aim { ADS } else { 0 },
        stance: Stance::Stand,
        forward: 0.0,
        right: 0.0,
        yaw: 0.3,
        pitch: 0.1,
    };
    assert!(player_step(p, &packed(&i), &m, &mut PlayerTick::default()));
}

fn arms(b: &BodyPose) -> Vec<[f64; 3]> {
    let s = body(b, &open()).shapes;
    (4..8).flat_map(|i| [s[i].cap.a, s[i].cap.b]).collect()
}
fn gap(a: &[[f64; 3]], b: &[[f64; 3]]) -> f64 {
    a.iter()
        .zip(b)
        .map(|(u, v)| ((u[0] - v[0]).powi(2) + (u[1] - v[1]).powi(2) + (u[2] - v[2]).powi(2)).sqrt())
        .fold(0.0, f64::max)
}

fn settled() -> (Player, World) {
    let (w, mut p) = (open(), player_spawn(1.0, 0.0, 0.1, 0.0, false));
    for t in 0..20 {
        step(&mut p, &w, t, false)
    }
    (p, w)
}

#[test]
fn a_tap_on_the_sights_that_never_passes_half_leaves_the_hit_arms_down() {
    let (mut p, w) = settled();
    let rest = arms(&BodyPose::of_player(&p));
    let mut most = 0.0f64;
    for t in 20..60 {
        step(&mut p, &w, t, t < 22);
        most = most.max(p.ads);
        assert_eq!(p.shown_aim, 0.0, "tick {t}");
        assert!(gap(&arms(&BodyPose::of_player(&p)), &rest) < 1e-12, "tick {t}: the hit arms moved");
    }
    assert!(most > 0.05 && most < 0.5, "the tap reached {most}: not a tap that stays under half");
}

#[test]
fn the_shown_aim_eases_at_the_drawn_rate() {
    let close = |a: f64, b: f64| (a - b).abs() < 1e-15;
    assert!(close(show_aim(0.2, true, TICK), 0.2 + 0.8 * 14.0 / 64.0));
    assert!(close(show_aim(0.6, false, TICK), 0.6 - 0.6 * 14.0 / 64.0));
    assert_eq!(show_aim(0.3, true, 0.5), 1.0, "a step longer than the ease lands on the hold");
}

fn posed(stance: Stance, aim: f64, pitch: f64) -> Vec<[f64; 3]> {
    arms(&BodyPose {
        x: 0.0,
        y: 0.0,
        z: 0.0,
        eye: stance.eye(),
        yaw: 0.4,
        aim,
        pitch,
        swim: [0.0; 2],
        climb: None,
        gait: Default::default(),
        hips: holdfast_sim::body_state::BodyState::UNSEEN,
    })
}
fn mean_y(a: &[[f64; 3]]) -> f64 {
    a.iter().map(|q| q[1]).sum::<f64>() / a.len() as f64
}
fn halfway(a: &[[f64; 3]], b: &[[f64; 3]]) -> Vec<[f64; 3]> {
    a.iter().zip(b).map(|(u, v)| core::array::from_fn(|n| (u[n] + v[n]) / 2.0)).collect()
}

#[test]
fn the_arms_follow_the_view_across_its_whole_range_aimed_and_not_blended_between_the_measured_pitches() {
    let deg = core::f64::consts::PI / 180.0;
    for stance in [Stance::Stand, Stance::Crouch] {
        for aim in [0.0, 1.0] {
            let at = |d: f64| posed(stance, aim, d * deg);
            let (level, up30, up60, down30, down60) = (at(0.0), at(30.0), at(60.0), at(-30.0), at(-60.0));
            assert!(gap(&up60, &up30) > 0.05, "{stance:?} aim {aim}: the arms at 60° up are those at 30°");
            assert!(gap(&down60, &down30) > 0.05, "{stance:?} aim {aim}: the arms at 60° down are those at 30°");
            assert!(
                gap(&at(45.0), &halfway(&up30, &up60)) < 1e-9,
                "{stance:?} aim {aim}: 45° up is not half way from 30° to 60°"
            );
            assert!(
                gap(&at(-15.0), &halfway(&level, &down30)) < 1e-9,
                "{stance:?} aim {aim}: 15° down is not half way to 30°"
            );
            if aim == 1.0 {
                assert!(
                    mean_y(&up30) > mean_y(&level) + 0.03 && mean_y(&up60) > mean_y(&up30) + 0.03,
                    "{stance:?}: looking up does not raise the aimed arms"
                );
                assert!(
                    mean_y(&down30) < mean_y(&level) - 0.03,
                    "{stance:?}: looking down does not lower the aimed arms"
                );
            }
        }
        assert!(
            gap(
                &posed(stance, 0.5, 60.0 * deg),
                &halfway(&posed(stance, 0.0, 60.0 * deg), &posed(stance, 1.0, 60.0 * deg))
            ) < 1e-9,
            "{stance:?}: half aimed is not half raised"
        );
    }
}

#[test]
fn an_upright_body_faces_the_view_and_a_climber_faces_along_the_climb() {
    let mut s = spawn(0.0, 0.0, 0.0);
    assert_eq!(show_yaw(1.4, &s), 1.4, "standing");
    s.stance = Stance::Crouch;
    assert_eq!(show_yaw(1.4, &s), 1.4, "crouched");
    s.stance = Stance::Stand;
    s.traverse = Some(Traversing {
        kind: 0,
        t: 0.1,
        x: 0.0,
        y: 0.0,
        z: 0.0,
        dx: 1.0,
        dz: 0.0,
        height: 1.0,
        travel: 1.0,
        crouch: false,
        clear: 0.0,
        sag: 0.0,
    });
    let h = show_yaw(1.4, &s);
    assert!((h + core::f64::consts::FRAC_PI_2).abs() < 1e-12, "a climb toward +x faces {h}");
}
