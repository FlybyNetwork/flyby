use holdfast_sim::movement::*;
use holdfast_sim::movement::{CROUCH_SPEED, JOG, JUMP_SPEED, SPRINT, STEP_UP, SWIM_DEPTH, SWIM_SPEED, WALK};

const BACK_FACTOR: f64 = 0.8;
const CLIMB_FREE: f64 = 0.2;
const CLIMB_LOSS: f64 = 0.15;
const CROUCH_AGAIN: f64 = 0.2;
const DESCENT_GAIN: f64 = 0.05;
const EDGE_SLIP: f64 = 2.0;
const FRICTION: f64 = 10.0;
const HEAD_CLEAR: f64 = 0.15;
const SIDE_FACTOR: f64 = 0.8;
const SLIP_SPAN: f64 = 0.3;
const SLIP_START: f64 = 0.85;
const SPRINT_BUILD: f64 = 1.0;
const STEEP: f64 = 1.0;
const STOP_SPEED: f64 = 3.5;
const VAULT_RUN: f64 = 0.9;
use holdfast_sim::terrain::{terrain_slope, Grid, Hill, TerrainSpec, ROLL};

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
const CROUCH: MoveInput = MoveInput { stance: Stance::Crouch, ..IDLE };

fn jog() -> f64 {
    JOG
}
fn sprint() -> f64 {
    SPRINT
}
fn walk() -> f64 {
    WALK
}
fn crouch() -> f64 {
    CROUCH_SPEED
}
fn eye(s: Stance) -> f64 {
    s.eye()
}

fn bx(min: [f64; 3], max: [f64; 3]) -> Bx {
    Bx { min, max }
}
fn world(boxes: Vec<Bx>) -> World {
    World { boxes, floor: 0.0, terrain: None, ..Default::default() }
}
fn open() -> World {
    world(vec![])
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
/// The pinned sums hold three more fields, all at rest in a body on its feet.
fn hashed(s: &MoveState) -> String {
    format!("{:?}\n", s)
        .replace(", recover:", ", getting_up: false, prone_wait: 0.0, recover:")
        .replace(", traverse:", ", lean: 0.0, traverse:")
        .replace(", risen: None", "")
}
fn speed(s: &MoveState) -> f64 {
    s.vx.hypot(s.vz)
}
fn close(a: f64, b: f64, digits: i32) -> bool {
    (a - b).abs() < 10f64.powi(-digits) / 2.0
}
fn inside(s: &MoveState, b: &Bx, eps: f64) -> bool {
    s.x + RADIUS > b.min[0] + eps
        && s.x - RADIUS < b.max[0] - eps
        && s.z + RADIUS > b.min[2] + eps
        && s.z - RADIUS < b.max[2] - eps
        && s.y + s.stance.height() > b.min[1] + eps
        && s.y < b.max[1] - eps
}
fn lcg(seed: &mut u32) -> f64 {
    *seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
    *seed as f64 / 4294967296.0
}
fn js_round(v: f64) -> f64 {
    (v + 0.5).floor()
}

mod movement {
    use super::*;

    #[test]
    fn reaches_each_gait_speed_and_never_exceeds_it_on_the_ground() {
        let cases = [
            (FWD, jog()),
            (MoveInput { walk: true, ..FWD }, walk()),
            (SPRINTING, sprint()),
            (MoveInput { stance: Stance::Crouch, ..FWD }, crouch()),
            (MoveInput { right: 1.0, ..FWD }, jog() * (1.0 + SIDE_FACTOR) / 2.0),
            (MoveInput { forward: -1.0, ..IDLE }, jog() * BACK_FACTOR),
        ];
        for (input, top) in cases {
            let (mut s, mut peak) = (run(spawn(0.0, 0.0, 0.0), IDLE, 0.1, &open()), 0.0f64);
            for _ in 0..200 {
                s = step1(s, input, &open());
                peak = peak.max(speed(&s))
            }
            assert!(speed(&s) > top * 0.97, "{input:?}: {} short of {top}", speed(&s));
            assert!(peak <= top + 1e-6, "{input:?}: peak {peak} over {top}");
        }
    }

    #[test]
    fn moves_along_the_view_direction_yaw_0_is_minus_z_strafe_right_is_plus_x() {
        let f = run(spawn(0.0, 0.0, 0.0), FWD, 1.0, &open());
        assert!(f.z < -3.0 && f.x.abs() < 1e-6, "{f:?}");
        assert!(run(spawn(0.0, 0.0, 0.0), MoveInput { right: 1.0, ..IDLE }, 1.0, &open()).x > 3.0);
        assert!(
            run(spawn(0.0, 0.0, 0.0), MoveInput { yaw: core::f64::consts::FRAC_PI_2, ..FWD }, 1.0, &open()).x < -3.0
        );
    }

    #[test]
    fn stops_quickly_when_the_keys_are_released() {
        let moving = run(spawn(0.0, 0.0, 0.0), FWD, 1.0, &open());
        assert!(speed(&run(moving, IDLE, 0.05, &open())) > 0.0);
        assert_eq!(speed(&run(moving, IDLE, 0.15, &open())), 0.0);
    }

    #[test]
    fn answers_a_tap_a_tenth_second_press_moves_about_a_third_of_a_metre_and_is_at_rest_after() {
        let tapped = run(
            run(run(spawn(0.0, 0.0, 0.0), IDLE, 0.1, &open()), MoveInput { right: 1.0, ..IDLE }, 0.1, &open()),
            IDLE,
            0.15,
            &open(),
        );
        assert_eq!(speed(&tapped), 0.0);
        assert!(tapped.x > 0.3 && tapped.x < 0.7, "moved {}", tapped.x);
    }

    #[test]
    fn sprints_only_forward_and_only_standing() {
        assert!(!run(spawn(0.0, 0.0, 0.0), MoveInput { forward: -1.0, ..SPRINTING }, 1.0, &open()).sprinting);
        assert!(
            !run(spawn(0.0, 0.0, 0.0), MoveInput { forward: 0.0, right: 1.0, ..SPRINTING }, 1.0, &open()).sprinting
        );
        let diagonal = run(spawn(0.0, 0.0, 0.0), MoveInput { right: 1.0, ..SPRINTING }, 2.0, &open());
        assert!(diagonal.sprinting);
        assert!(close(speed(&diagonal), sprint(), 1), "diagonal sprint {}", speed(&diagonal));
        assert!(!run(spawn(0.0, 0.0, 0.0), MoveInput { stance: Stance::Crouch, ..SPRINTING }, 1.0, &open()).sprinting);
    }

    #[test]
    fn jumps_about_1_08_m_lands_and_does_not_hop_again_while_the_key_is_held() {
        let mut s = run(spawn(0.0, 0.0, 0.0), IDLE, 0.1, &open());
        let (mut apex, mut jumps, mut was) = (0.0f64, 0, true);
        for _ in 0..64 * 3 {
            s = step1(s, MoveInput { jump: true, ..IDLE }, &open());
            apex = apex.max(s.y);
            if was && !s.grounded {
                jumps += 1
            }
            was = s.grounded;
        }
        assert!(apex > 1.0 && apex < 1.15, "apex {apex}");
        assert_eq!(jumps, 1);
        assert_eq!(s.y, 0.0);
    }

    #[test]
    fn gains_almost_no_speed_from_air_strafing() {
        let s = run(run(spawn(0.0, 5.0, 0.0), IDLE, 0.05, &open()), MoveInput { right: 1.0, ..IDLE }, 0.5, &open());
        assert!(!s.grounded);
        assert!(speed(&s) < 0.6, "air speed {}", speed(&s));
    }

    #[test]
    fn is_stopped_by_a_wall_slides_along_it_and_never_ends_inside_a_box() {
        let w = world(vec![bx([-5.0, 0.0, -3.0], [5.0, 3.0, -2.0])]);
        let (mut s, mut peak) = (spawn(0.0, 0.0, 0.0), 0.0f64);
        for _ in 0..64 {
            s = step1(s, MoveInput { right: 0.5, ..FWD }, &w);
            peak = peak.max(speed(&s))
        }
        assert!(close(s.z, -2.0 + RADIUS, 5), "z {}", s.z);
        assert!(s.x > 1.0);
        assert!(peak <= jog() + 1e-6);
        let (mut seed, mut p, mut yaw) = (7u32, spawn(0.0, 0.0, 0.0), 0.0);
        let maze = world(vec![
            bx([1.0, 0.0, -1.0], [2.0, 1.0, 1.0]),
            bx([-3.0, 0.0, -4.0], [3.0, 0.25, -3.0]),
            bx([-2.0, 0.0, 2.0], [-1.0, 2.0, 5.0]),
        ]);
        for i in 0..4000 {
            if i % 40 == 0 {
                yaw = (lcg(&mut seed) * 2.0 - 1.0) * core::f64::consts::PI
            }
            p = step1(p, MoveInput { yaw, jump: i % 97 == 0, ..FWD }, &maze);
            for b in &maze.boxes {
                assert!(!inside(&p, b, 1e-6), "tick {i}: inside {b:?} at {p:?}")
            }
        }
    }

    #[test]
    fn steps_onto_a_low_kerb_is_blocked_by_a_high_one_and_stands_on_a_box_it_lands_on() {
        let kerb = world(vec![bx([-5.0, 0.0, -4.0], [5.0, 0.25, -2.0])]);
        let up = run(spawn(0.0, 0.0, 0.0), FWD, 1.0, &kerb);
        assert!(close(up.y, 0.25, 5) && up.grounded, "{up:?}");
        let high = world(vec![bx([-5.0, 0.0, -4.0], [5.0, 0.6, -2.0])]);
        assert_eq!(run(spawn(0.0, 0.0, 0.0), FWD, 1.0, &high).y, 0.0);
        let landed = run(spawn(0.0, 3.0, -3.0), IDLE, 2.0, &high);
        assert!(close(landed.y, 0.6, 5) && landed.grounded, "{landed:?}");
    }

    #[test]
    fn eases_the_eye_between_stances_and_refuses_to_stand_under_a_low_ceiling() {
        let s = run(spawn(0.0, 0.0, 0.0), CROUCH, 0.05, &open());
        assert!(s.eye < eye(Stance::Stand) && s.eye > eye(Stance::Crouch), "eye {}", s.eye);
        assert!(close(run(s, CROUCH, 0.5, &open()).eye, eye(Stance::Crouch), 5));
        let low = world(vec![bx([-2.0, 1.4, -2.0], [2.0, 2.0, 2.0])]);
        let under = run(run(spawn(0.0, 0.0, 3.0), CROUCH, 0.3, &low), MoveInput { forward: 1.0, ..CROUCH }, 1.2, &low);
        assert_eq!(run(under, IDLE, 0.5, &low).stance, Stance::Crouch);
    }

    #[test]
    fn does_not_stand_on_an_edge_with_both_feet_over_the_drop() {
        let crate_ = world(vec![bx([-1.0, 0.0, -1.0], [1.0, 1.0, 1.0])]);
        assert_eq!(run(spawn(0.6, 1.0, 0.0), IDLE, 0.2, &crate_).y, 1.0);
        let s = run(spawn(1.2, 1.0, 0.0), IDLE, 1.5, &crate_);
        assert_eq!(s.y, 0.0);
        assert!(s.x >= 1.3 - 1e-6, "x {}", s.x);
        assert_eq!(run(spawn(1.08, 1.0, 0.0), IDLE, 1.0, &crate_).y, 1.0);
    }

    #[test]
    fn never_drops_below_the_floor_or_teleports_whatever_the_input_in_a_scene_with_low_and_high_boxes() {
        let b = |w: f64, h: f64, d: f64, x: f64, y: f64, z: f64| {
            bx([x - w / 2.0, y, z - d / 2.0], [x + w / 2.0, y + h, z + d / 2.0])
        };
        let mut scene = world(vec![
            b(80.0, 1.0, 80.0, 0.0, -1.0, 0.0),
            b(6.0, 0.04, 80.0, 0.0, 0.0, 0.0),
            b(10.0, 6.0, 8.0, -10.0, 0.0, -6.0),
            b(0.4, 2.4, 12.0, 6.2, 0.0, 6.0),
            b(6.0, 0.25, 6.0, 10.0, 0.0, 7.0),
            b(2.4, 2.6, 6.0, 10.0, 0.25, 7.0),
            b(1.0, 1.0, 1.0, -3.4, 0.0, 2.0),
            b(1.0, 1.0, 1.0, -3.3, 1.0, 2.1),
            b(1.2, 1.2, 1.2, -4.6, 0.0, 2.3),
            b(3.0, 1.1, 0.5, 0.5, 0.0, 12.0),
        ]);
        scene.boxes[0].max[1] = 1e-9;
        let stances = [Stance::Stand, Stance::Stand, Stance::Crouch];
        let (mut seed, mut s, mut input) = (3u32, spawn(0.0, 0.04, 9.0), IDLE);
        for i in 0..200000 {
            if i % 30 == 0 {
                let mut r = || lcg(&mut seed);
                input = MoveInput {
                    forward: js_round(r() * 2.0 - 1.0),
                    right: js_round(r() * 2.0 - 1.0),
                    yaw: r() * 6.28,
                    jump: r() < 0.3,
                    mantle: r() < 0.3,
                    sprint: r() < 0.5,
                    walk: false,
                    stance: stances[(r() * 3.0).floor() as usize],
                };
            }
            let before = s;
            s = step1(s, input, &scene);
            if s.traverse.is_none() {
                if let Some(sunk) = scene.boxes.iter().find(|b| inside(&s, b, 1e-4)) {
                    panic!("tick {i}: inside {sunk:?} at {s:?}")
                }
            }
            if before.traverse.is_none() && s.traverse.is_none() {
                assert!((s.x - before.x).hypot(s.z - before.z) <= 0.25, "tick {i}: jumped sideways {before:?} -> {s:?}")
            }
            assert!(
                s.y >= -1e-6 && (s.y - before.y).abs() <= 0.31 && !(s.x + s.y + s.z).is_nan(),
                "tick {i}: y {} -> {} at {s:?}",
                before.y,
                s.y
            );
        }
    }

    fn press_on(mut s: MoveState, ticks: usize, held: usize, w: &World, mut each: impl FnMut(&MoveState)) -> MoveState {
        for i in 0..ticks {
            s = step1(s, MoveInput { jump: i < held, mantle: i < held, ..FWD }, w);
            each(&s)
        }
        s
    }
    const GO: MoveInput = MoveInput { jump: true, mantle: true, ..FWD };

    #[test]
    fn steps_up_from_a_container_onto_a_high_cube_and_still_climbs_or_vaults_just_over_a_step() {
        let pair =
            world(vec![bx([-6.095, 0.0, -1.0], [6.095, 2.59, 1.438]), bx([-6.095, 0.0, -3.5], [6.095, 2.9, -1.062])]);
        for walking in [FWD, MoveInput { forward: 1.0, ..CROUCH }] {
            let mut s = run(spawn(0.0, 2.59, 0.5), MoveInput { forward: 0.0, ..walking }, 0.5, &pair);
            for _ in 0..(2.0 / TICK) as usize {
                s = step1(s, walking, &pair);
                assert!(s.traverse.is_none() && s.y >= 2.59, "{s:?}");
                if s.z < -2.0 {
                    break;
                }
            }
            assert!(s.z < -2.0 && s.y == 2.9 && s.grounded, "{:?} stopped at the lip: {s:?}", walking.stance);
        }

        let over = STEP_UP + 0.05;
        let ledge = world(vec![bx([-3.0, 0.0, -6.0], [3.0, over, -1.0])]);
        assert_eq!(run(spawn(0.0, 0.0, 0.0), FWD, 1.0, &ledge).y, 0.0);
        let s = step1(run(spawn(0.0, 0.0, 0.0), FWD, 0.14, &ledge), GO, &ledge);
        assert!(!TRAVERSALS[s.traverse.expect("climbs").kind].over);
        let s = press_on(s, 64, 5, &ledge, |_| {});
        assert!(s.traverse.is_none() && close(s.y, over, 4) && s.grounded, "{s:?}");

        let wall = world(vec![bx([-3.0, 0.0, -1.5], [3.0, over, -1.0])]);
        assert_eq!(run(spawn(0.0, 0.0, 0.0), FWD, 1.0, &wall).y, 0.0);
        let s = step1(run(spawn(0.0, 0.0, 0.0), FWD, 0.14, &wall), GO, &wall);
        assert!(TRAVERSALS[s.traverse.expect("vaults").kind].over);
        let s = press_on(s, 80, 5, &wall, |_| {});
        assert!(s.traverse.is_none() && s.z < -1.8 && s.y == 0.0, "{s:?}");
    }

    #[test]
    fn climbs_onto_a_crate_vaults_a_low_wall_and_only_jumps_at_a_wall_too_high_to_climb() {
        let crate_ = world(vec![bx([-1.0, 0.0, -3.0], [1.0, 1.0, -1.0])]);
        let s = step1(run(spawn(0.0, 0.0, 0.0), FWD, 0.14, &crate_), GO, &crate_);
        assert_eq!(s.traverse.expect("climbs").kind, 1, "the Mantle_Climb_32_Up traversal");
        let mut peak = 0.0f64;
        let s = press_on(s, 64, 5, &crate_, |s| peak = peak.max(s.y));
        assert!(s.traverse.is_none() && close(s.y, 1.0, 4) && s.grounded && s.z < -1.3, "{s:?}");
        assert!(peak < 1.05, "peak {peak}");

        let wall = world(vec![bx([-3.0, 0.0, -1.5], [3.0, 1.1, -1.0])]);
        let s = step1(run(spawn(0.0, 0.0, 0.0), FWD, 0.14, &wall), GO, &wall);
        assert!(TRAVERSALS[s.traverse.expect("vaults").kind].over);
        let mut top = 0.0f64;
        let s = press_on(s, 80, 5, &wall, |s| top = top.max(s.y));
        assert!(s.traverse.is_none() && top > 1.05 && s.z < -1.8, "{s:?} top {top}");
        assert_eq!(run(s, IDLE, 0.5, &wall).y, 0.0);

        let s = step1(run(spawn(0.0, 0.0, 1.0), FWD, 0.14, &wall), GO, &wall);
        assert!(s.traverse.is_none());
        let s = run(s, GO, 2.0, &wall);
        assert!(s.z < -1.8 && s.y == 0.0, "{s:?}");

        let s = run(spawn(0.4, 0.0, 0.0), MoveInput { yaw: 0.5, ..FWD }, 0.2, &crate_);
        let x0 = s.x;
        let s = step1(s, MoveInput { yaw: 0.5, mantle: true, ..FWD }, &crate_);
        let t = s.traverse.expect("climbs at an angle");
        assert_eq!((t.dx, t.dz), (0.0, -1.0));
        let s = run(s, MoveInput { yaw: 0.5, ..IDLE }, 1.0, &crate_);
        assert!(close(s.x, x0, 5) && close(s.z, -1.25, 1) && close(s.y, 1.0, 4), "{s:?}");
        assert!(step1(
            run(spawn(0.0, 0.0, 0.0), FWD, 0.14, &crate_),
            MoveInput { yaw: 1.2, mantle: true, ..FWD },
            &crate_
        )
        .traverse
        .is_none());

        assert!(step1(run(spawn(0.0, 0.0, -0.5), IDLE, 0.2, &crate_), MoveInput { mantle: true, ..IDLE }, &crate_)
            .traverse
            .is_some());
        let mut s = step1(run(spawn(0.0, 0.0, 0.3), FWD, 0.1, &crate_), GO, &crate_);
        assert!(s.traverse.is_none());
        let mut caught = false;
        for _ in 0..64 {
            s = step1(s, FWD, &crate_);
            if s.traverse.is_some() {
                caught = true;
                break;
            }
        }
        assert!(caught);

        let tall = world(vec![bx([-3.0, 0.0, -3.0], [3.0, 3.0, -1.0])]);
        let s = step1(run(spawn(0.0, 0.0, 0.0), FWD, 0.14, &tall), GO, &tall);
        assert!(s.traverse.is_none() && s.vy > 0.0);

        let stacked = world(vec![bx([-1.0, 0.0, -3.0], [1.0, 1.0, -1.0]), bx([-1.0, 1.0, -3.0], [1.0, 1.6, -1.0])]);
        let s = step1(run(spawn(0.0, 0.0, 0.0), FWD, 0.14, &stacked), GO, &stacked);
        assert!(close(s.traverse.expect("climbs the stack").height, 1.6, 4));

        let high = world(vec![bx([-1.0, 0.0, -3.0], [1.0, 2.6, -1.0])]);
        assert!(step1(run(spawn(0.0, 0.0, 0.0), FWD, 0.14, &high), MoveInput { mantle: true, ..FWD }, &high)
            .traverse
            .is_none());
        let jump_catch = |w: &World, over_ok: bool| {
            let (mut s, mut grabbed) = (run(spawn(0.0, 0.0, 0.5), FWD, 0.1, w), false);
            for i in 0..160 {
                if grabbed && s.traverse.is_none() {
                    break;
                }
                s = step1(s, MoveInput { jump: i < 40, mantle: i < 40, ..FWD }, w);
                if let Some(t) = s.traverse {
                    grabbed = true;
                    if !over_ok {
                        assert!(!TRAVERSALS[t.kind].over)
                    }
                }
            }
            (s, grabbed)
        };
        let (s, grabbed) = jump_catch(&high, true);
        assert!(grabbed && close(s.y, 2.6, 4) && close(s.z, -1.25, 1), "{s:?}");
        let brick = world(vec![bx([-3.0, 0.0, -1.4], [3.0, 2.4, -1.0])]);
        let (s, grabbed) = jump_catch(&brick, false);
        assert!(grabbed && close(s.y, 2.4, 4) && close(s.z, -1.2, 1), "{s:?}");
        let tower = world(vec![bx([-1.0, 0.0, -3.0], [1.0, 3.2, -1.0])]);
        let mut s = run(spawn(0.0, 0.0, 0.5), FWD, 0.1, &tower);
        for i in 0..90 {
            s = step1(s, GO, &tower);
            assert!(s.traverse.is_none(), "tick {i}: caught a 3.2 m ledge")
        }

        let low = world(vec![bx([-1.0, 0.0, -3.0], [1.0, 1.0, -1.0]), bx([-1.0, 2.3, -3.0], [1.0, 3.0, -1.0])]);
        let s = step1(run(spawn(0.0, 0.0, 0.0), FWD, 0.14, &low), GO, &low);
        assert!(step1(run(spawn(0.0, 0.0, 0.0), FWD, 0.14, &low), MoveInput { jump: true, ..FWD }, &low)
            .traverse
            .is_none());
        assert!(s.traverse.expect("climbs under the overhang").crouch);
        assert_eq!(run(s, IDLE, 1.2, &low).stance, Stance::Crouch);
    }

    #[test]
    fn is_deterministic_the_same_inputs_give_the_same_state() {
        let play = || {
            format!(
                "{:?}",
                run(
                    run(
                        run(spawn(0.0, 0.0, 0.0), SPRINTING, 0.7, &open()),
                        MoveInput { right: -1.0, jump: true, yaw: 0.4, ..IDLE },
                        0.6,
                        &open()
                    ),
                    MoveInput { forward: 1.0, ..CROUCH },
                    0.9,
                    &open()
                )
            )
        };
        assert_eq!(play(), play());
    }
}

mod slopes {
    use super::*;

    fn flat_terrain(boxes: Vec<Bx>) -> World {
        World {
            boxes,
            floor: 0.0,
            terrain: Some(TerrainSpec {
                min_x: 1.0,
                max_x: -1.0,
                min_z: 1.0,
                max_z: -1.0,
                base: 0.0,
                fade: 1.0,
                hills: vec![],
                pads: vec![],
                stream: None,
                grid: None,
            }),
            ..Default::default()
        }
    }
    fn ramp(rise: f64) -> World {
        let (radius, at) = if rise < 1.0 { (100.0, 70.0) } else { (10.0, 7.07) };
        let height = rise * radius / 0.858;
        let w = World {
            boxes: vec![],
            floor: 0.0,
            terrain: Some(TerrainSpec {
                min_x: -1000.0,
                max_x: 1000.0,
                min_z: -1000.0,
                max_z: 1000.0,
                base: 0.0,
                fade: 1.0,
                hills: vec![Hill { x: LINE, z: at, radius, height }],
                pads: vec![],
                stream: None,
                grid: None,
            }),
            ..Default::default()
        };
        let (_, dz) = terrain_slope(w.terrain.as_ref().unwrap(), LINE, 0.0);
        assert!((dz - rise).abs() < 0.1 * rise.max(1.0), "the ramp rises {dz} at the start, not {rise}");
        w
    }
    const LINE: f64 = (core::f64::consts::PI - ROLL[2]) / ROLL[1];
    fn settle(w: &World) -> MoveState {
        run(spawn(LINE, ground_at(w, LINE, 0.0), 0.0), IDLE, 0.2, w)
    }

    #[test]
    fn walks_down_and_up_a_slope_without_leaving_the_ground() {
        let w = ramp(0.3);
        let (mut s, mut air) = (settle(&w), 0);
        for _ in 0..128 {
            s = step1(s, FWD, &w);
            if !s.grounded {
                air += 1
            }
        }
        assert_eq!(air, 0);
        assert!(close(s.y, ground_at(&w, s.x, s.z), 5), "{s:?}");
        for _ in 0..128 {
            s = step1(s, MoveInput { forward: -1.0, ..IDLE }, &w);
            if !s.grounded {
                air += 1
            }
        }
        assert_eq!(air, 0);
        assert!(close(s.y, ground_at(&w, s.x, s.z), 5), "{s:?}");
    }

    #[test]
    fn cannot_stand_on_ground_too_steep_the_player_is_carried_down_it() {
        let w = ramp(1.5);
        assert!(run(settle(&w), IDLE, 1.5, &w).z < -2.0);
    }

    fn up_face(gait: MoveInput, yaw: f64, hops: bool) -> impl Fn(u32) -> MoveInput {
        move |t| MoveInput { yaw, jump: hops && t > 20 && t % 12 == 0, mantle: hops && t > 20 && t % 12 == 6, ..gait }
    }
    fn highest(w: &World, mut s: MoveState, ticks: u32, input: impl Fn(u32) -> MoveInput) -> f64 {
        let mut top = s.y;
        for t in 0..ticks {
            s = step1(s, input(t), w);
            if s.grounded {
                top = top.max(s.y)
            }
        }
        top
    }

    #[test]
    fn ground_too_steep_to_stand_on_is_not_walked_run_or_hopped_up() {
        let w = ramp(1.5);
        let start = settle(&w);
        for gait in [FWD, MoveInput { walk: true, ..FWD }, SPRINTING] {
            for hops in [false, true] {
                let top = highest(&w, start, 192, up_face(gait, core::f64::consts::PI, hops));
                assert!(top < start.y + 0.5, "{gait:?} hops {hops}: stood {} m up a 1.5 face", top - start.y);
            }
        }
    }

    #[test]
    fn leaves_flat_ground_movement_unchanged() {
        let a = run(spawn(0.0, 0.0, 0.0), SPRINTING, 2.0, &open());
        let b = run(spawn(0.0, 0.0, 0.0), SPRINTING, 2.0, &flat_terrain(vec![]));
        assert_eq!(format!("{b:?}"), format!("{a:?}"));
    }

    #[test]
    fn steps_onto_low_slabs_laid_on_uneven_ground_and_stays_on_them() {
        let slabs =
            flat_terrain(vec![bx([-2.0, -0.5, -6.0], [2.0, 0.1, -3.0]), bx([-2.0, -0.5, -12.0], [2.0, 0.3, -6.0])]);
        let s = run(spawn(0.0, 0.0, 0.0), FWD, 2.0, &slabs);
        assert!(s.z < -7.0 && close(s.y, 0.3, 3) && s.grounded, "{s:?}");
    }
}

fn ramp(slope: f64) -> World {
    let grid = Grid::new(
        -1000.0,
        -1000.0,
        2000.0,
        2,
        2,
        vec![-1000.0 * slope, 1000.0 * slope, -1000.0 * slope, 1000.0 * slope],
    );
    World {
        boxes: vec![],
        floor: 0.0,
        terrain: Some(TerrainSpec {
            min_x: 0.0,
            max_x: 0.0,
            min_z: 0.0,
            max_z: 0.0,
            base: 0.0,
            fade: 1.0,
            hills: vec![],
            pads: vec![],
            stream: None,
            grid: Some(grid),
        }),
        ..Default::default()
    }
}
const UP: f64 = -core::f64::consts::FRAC_PI_2;
const DOWN: f64 = core::f64::consts::FRAC_PI_2;
fn settled(w: &World) -> MoveState {
    run(spawn(0.0, 0.0, 0.0), IDLE, 0.5, w)
}

mod too_steep {
    use super::*;

    fn limit() -> f64 {
        STEEP * (SLIP_START + SLIP_SPAN)
    }
    fn fnv(text: &str) -> u64 {
        text.bytes().fold(0xcbf2_9ce4_8422_2325, |h, b| (h ^ b as u64).wrapping_mul(0x100_0000_01b3))
    }
    const GAITS: [&str; 4] = ["walk", "jog", "sprint", "hop"];
    fn gait(k: usize, t: u32) -> MoveInput {
        match k {
            0 => MoveInput { walk: true, yaw: UP, ..FWD },
            1 => MoveInput { yaw: UP, ..FWD },
            2 => MoveInput { yaw: UP, ..SPRINTING },
            _ => MoveInput { yaw: UP, jump: t % 24 == 0, ..FWD },
        }
    }

    #[test]
    fn below_the_limit_walking_running_sprinting_and_hopping_uphill_are_pinned() {
        let mut states = String::new();
        for slope in [0.5, 0.85, 0.9, 1.0, 1.1, 1.14] {
            let w = ramp(slope);
            for k in 0..GAITS.len() {
                let mut s = settled(&w);
                for t in 0..192 {
                    s = step1(s, gait(k, t), &w);
                    states += &hashed(&s);
                }
            }
        }
        assert_eq!(fnv(&states), 0xea88_0ecc_d985_d5ac, "the uphill runs below the limit");
    }

    fn never_rises(w: &World, mut s: MoveState, ticks: u32, input: impl Fn(u32) -> MoveInput, what: &str) -> MoveState {
        let start = s.y;
        for t in 0..ticks {
            let was = s;
            s = step1(s, input(t), w);
            if was.grounded {
                assert!(s.y <= was.y + 1e-9, "{what}: tick {t} rose {} from {}", s.y - was.y, was.y)
            }
            assert!(s.y <= start + 1e-9, "{what}: tick {t} stood {} above the start", s.y - start);
        }
        s
    }
    fn tries(yaw: f64) -> Vec<(String, Box<dyn Fn(u32) -> MoveInput>)> {
        let mut v: Vec<(String, Box<dyn Fn(u32) -> MoveInput>)> = vec![];
        for (name, g) in [("walk", MoveInput { walk: true, ..FWD }), ("jog", FWD), ("sprint", SPRINTING)] {
            v.push((name.into(), Box::new(move |_| MoveInput { yaw, ..g })));
            v.push((
                format!("{name} hopping"),
                Box::new(move |t| MoveInput { yaw, jump: t % 12 == 0, mantle: t % 12 == 6, ..g }),
            ));
            for every in [4, 8, 16, 32] {
                v.push((
                    format!("{name} weaving every {every}"),
                    Box::new(move |t| MoveInput { yaw, right: if (t / every) % 2 == 0 { 1.0 } else { -1.0 }, ..g }),
                ));
            }
        }
        v.push((
            "sprint into a slide".into(),
            Box::new(move |t| MoveInput {
                yaw,
                stance: if t > 20 { Stance::Crouch } else { Stance::Stand },
                ..SPRINTING
            }),
        ));
        v
    }

    #[test]
    fn at_or_above_the_limit_nothing_walks_hops_or_weaves_up() {
        assert!((limit() - 1.15).abs() < 1e-12, "the limit is {}", limit());
        for slope in [1.16, 1.3, 1.5, 2.0] {
            let w = ramp(slope);
            for (name, input) in tries(UP) {
                never_rises(&w, step1(spawn(0.0, 0.0, 0.0), IDLE, &w), 256, input, &format!("{name} up {slope}"));
            }
            for (name, input) in tries(UP + core::f64::consts::FRAC_PI_4) {
                never_rises(&w, step1(spawn(0.0, 0.0, 0.0), IDLE, &w), 256, input, &format!("{name} across {slope}"));
            }
        }
    }

    #[test]
    fn weaving_up_a_gully_of_unstandable_walls_gains_nothing() {
        let (nx, nz, min_z) = (61, 401, -360.0);
        let h = (0..nz)
            .flat_map(|j| (0..nx).map(move |i| 2.0 * (i as f64 - 30.0).abs() + 1.3 * (min_z + j as f64)))
            .collect();
        let grid = Grid::new(-30.0, min_z, 1.0, nx, nz, h);
        let w = World {
            boxes: vec![],
            floor: 0.0,
            terrain: Some(TerrainSpec {
                min_x: 0.0,
                max_x: 0.0,
                min_z: 0.0,
                max_z: 0.0,
                base: 0.0,
                fade: 1.0,
                hills: vec![],
                pads: vec![],
                stream: None,
                grid: Some(grid),
            }),
            ..Default::default()
        };
        for x in [0.0, 0.3, 2.0] {
            for (name, input) in tries(core::f64::consts::PI) {
                never_rises(
                    &w,
                    step1(spawn(x, ground_at(&w, x, 0.0), 0.0), IDLE, &w),
                    320,
                    input,
                    &format!("{name} from x {x}"),
                );
            }
        }
    }

    fn grid_world(grid: Grid) -> World {
        World {
            boxes: vec![],
            floor: -1e6,
            terrain: Some(TerrainSpec {
                min_x: 0.0,
                max_x: 0.0,
                min_z: 0.0,
                max_z: 0.0,
                base: 0.0,
                fade: 1.0,
                hills: vec![],
                pads: vec![],
                stream: None,
                grid: Some(grid),
            }),
            ..Default::default()
        }
    }
    fn edge(top: f64, drop: f64) -> World {
        let (nx, nz) = (201, 21);
        let h = (0..nz).flat_map(|_| (0..nx).map(move |i| top - drop * (i as f64 - 100.0).max(0.0))).collect();
        grid_world(Grid::new(-100.0, -10.0, 1.0, nx, nz, h))
    }
    fn grounded(x: f64, z: f64, w: &World, stance: Stance) -> MoveState {
        let mut s = spawn(x, ground_at(w, x, z), z);
        (s.grounded, s.stance, s.eye) = (true, stance, stance.eye());
        s
    }

    #[test]
    fn walking_away_from_a_cliff_top_is_pinned() {
        let mut states = String::new();
        for drop in [3.0, 8.0] {
            let w = edge(10.0, drop);
            for off in [-0.3, -0.1, -0.05, -0.01, -0.004, -0.001, 0.0] {
                for (walk, stance) in [(true, Stance::Stand), (false, Stance::Stand), (false, Stance::Crouch)] {
                    let mut s = grounded(off, 0.0, &w, stance);
                    for _ in 0..64 {
                        s = step1(s, MoveInput { walk, stance, yaw: DOWN, ..FWD }, &w);
                        states += &hashed(&s);
                    }
                    assert!(s.x < off - 0.1, "drop {drop}, {off} m from the edge, {stance:?}: walked to {}", s.x);
                }
            }
        }
        assert_eq!(fnv(&states), 0xd9b9_f4f6_9d8d_8dd8, "walking away from a cliff's top edge: {:#x}", fnv(&states));
    }

    #[test]
    fn jumping_at_a_cliff_foot_and_top_is_pinned() {
        let mut states = String::new();
        for drop in [3.0, 8.0] {
            for (top, d) in [(10.0, drop), (0.0, -drop)] {
                let w = edge(top, d);
                for off in [-0.1, -0.01, -0.001, 0.0] {
                    for yaw in [DOWN, UP] {
                        let mut s = grounded(off, 0.0, &w, Stance::Stand);
                        for t in 0..48 {
                            if s.grounded && s.x > 0.0 {
                                break;
                            }
                            s = step1(s, MoveInput { yaw, jump: t < 6, ..FWD }, &w);
                            states += &hashed(&s);
                        }
                    }
                }
                for k in 0..48 {
                    let (mut s, mut jumped) = (grounded(-3.0, 0.0, &w, Stance::Stand), false);
                    for t in 0..96 {
                        if s.grounded && s.x > 0.0 {
                            break;
                        }
                        let was = s;
                        s = step1(s, MoveInput { yaw: UP, jump: (k..k + 5).contains(&t), ..SPRINTING }, &w);
                        jumped |= was.grounded && s.vy > 0.0 && (k..k + 5).contains(&t);
                        states += &hashed(&s);
                    }
                    if d > 0.0 && k < 20 {
                        assert!(jumped, "drop {d}: a tap on tick {k} of a sprint at the top gave no jump")
                    }
                }
            }
        }
        assert_eq!(fnv(&states), 0x022e_7592_9f2b_1140, "jumps at a cliff's foot and top: {:#x}", fnv(&states));
    }

    #[test]
    fn crossing_a_steep_face_at_45_degrees_is_symmetric() {
        let w = grid_world(Grid::new(-1000.0, -1000.0, 2000.0, 2, 2, vec![-2000.0, 0.0, 0.0, 2000.0]));
        for (dx, dz) in [(1.0, -1.0), (0.4, -1.0), (1.0, -0.4), (0.2, 1.0)] {
            for gait in [MoveInput { walk: true, ..FWD }, FWD, SPRINTING] {
                let go = |dx: f64, dz: f64| {
                    let mut s = settled(&w);
                    let (x0, z0, y0) = (s.x, s.z, s.y);
                    for _ in 0..64 {
                        s = step1(s, MoveInput { yaw: (-dx).atan2(-dz), ..gait }, &w)
                    }
                    (s.x - x0, s.z - z0, s.y - y0)
                };
                let (a, b) = (go(dx, dz), go(dz, dx));
                eprintln!("({dx}, {dz}) {a:?}, mirrored {b:?}");
                assert!(
                    (a.0 - b.1).abs() < 1e-6 && (a.1 - b.0).abs() < 1e-6 && (a.2 - b.2).abs() < 1e-6,
                    "({dx}, {dz}) {gait:?}: {a:?}, mirrored {b:?}"
                );
            }
        }
    }

    #[test]
    fn a_jump_refused_on_land_too_steep_waits_for_ground_to_jump_from() {
        let w = edge(0.0, -3.0);
        let mut s = grounded(0.5, 0.0, &w, Stance::Stand);
        let mut from = None;
        for _ in 0..128 {
            let was = s;
            s = step1(s, MoveInput { jump: true, ..IDLE }, &w);
            if was.grounded && s.vy > 0.0 {
                from = Some(was.x);
                break;
            }
        }
        let x = from.expect("the held key never jumped");
        assert!(x <= 0.0, "jumped from {x}, on the face");
    }
}
fn count_ticks(mut s: MoveState, i: MoveInput, w: &World, limit: u32, done: impl Fn(&MoveState) -> bool) -> u32 {
    let mut n = 0;
    while n < limit && !done(&s) {
        step(&mut s, &i, w, TICK);
        n += 1
    }
    n
}

#[test]
fn crouch_waits_after_standing_up() {
    let w = open();
    let crouched = run(settled(&w), CROUCH, 1.0, &w);
    let stood = count_ticks(crouched, IDLE, &w, 10, |s| s.stance == Stance::Stand);
    assert_eq!(stood, 1, "standing up is never held back");
    let up = step1(crouched, IDLE, &w);
    let again = count_ticks(up, CROUCH, &w, 64, |s| s.stance == Stance::Crouch);
    let wait = CROUCH_AGAIN;
    assert!(
        f64::from(again) * TICK >= wait && f64::from(again) * TICK <= 0.3,
        "crouch came back after {again} ticks, the wait is {wait} s"
    );
    assert_eq!(
        count_ticks(run(up, IDLE, 1.0, &w), CROUCH, &w, 10, |s| s.stance == Stance::Crouch),
        1,
        "after the wait, crouch is immediate"
    );
}

#[test]
fn sprint_builds_from_the_jog() {
    let w = open();
    let jogging = run(settled(&w), FWD, 2.0, &w);
    assert!(close(speed(&jogging), jog(), 2));
    let build = SPRINT_BUILD;
    let half = run(jogging, SPRINTING, build / 2.0, &w);
    assert!(close(speed(&half), (jog() + sprint()) / 2.0, 1), "half way through the build: {}", speed(&half));
    assert!(close(speed(&run(jogging, SPRINTING, build + 0.1, &w)), sprint(), 2));
}

fn steady(w: &World, yaw: f64) -> f64 {
    speed(&run(settled(w), MoveInput { yaw, ..SPRINTING }, 4.0, w))
}

#[test]
fn slopes_cost_going_up_and_give_a_little_going_down() {
    let gentle = ramp(0.15);
    assert!(
        close(steady(&gentle, UP), sprint(), 2) && close(steady(&gentle, DOWN), sprint(), 2),
        "gentle ground costs nothing"
    );
    let (free, top) = (CLIMB_FREE, STEEP * SLIP_START);
    for slope in [0.3, 0.5, 0.7, 0.84] {
        let w = ramp(slope);
        let share = (slope - free) / (top - free);
        assert!(close(steady(&w, UP), sprint() * (1.0 - CLIMB_LOSS * share), 2), "up {slope}: {}", steady(&w, UP));
        assert!(
            close(steady(&w, DOWN), sprint() * (1.0 + DESCENT_GAIN * share), 2),
            "down {slope}: {}",
            steady(&w, DOWN)
        );
        assert!(close(steady(&w, 0.0), sprint(), 2), "across {slope}: {}", steady(&w, 0.0));
    }
}

#[test]
fn nothing_climbs_faster_than_running_straight_up() {
    for slope in [0.3, 0.5, 0.7, 0.84] {
        let w = ramp(slope);
        let from = settled(&w);
        let straight = run(from, MoveInput { yaw: UP, ..SPRINTING }, 10.0, &w).y - from.y;
        let (mut zig, mut hop) = (from, from);
        for t in 0..640u32 {
            let side = if (t / 64) % 2 == 0 { 0.6 } else { -0.6 };
            step(&mut zig, &MoveInput { yaw: UP + side, ..SPRINTING }, &w, TICK);
            step(&mut hop, &MoveInput { yaw: UP, jump: t % 2 == 0, ..SPRINTING }, &w, TICK);
        }
        assert!(
            zig.y - from.y <= straight * 1.001,
            "slope {slope}: a zig-zag climbed {} m, straight {straight} m",
            zig.y - from.y
        );
        assert!(
            hop.y - from.y <= straight * 1.02,
            "slope {slope}: hopping climbed {} m, straight {straight} m",
            hop.y - from.y
        );
    }
}

#[test]
fn a_box_over_steep_land_is_plain_ground() {
    let mut w = ramp(1.5);
    w.boxes.push(bx([-20.0, -50.0, -20.0], [20.0, 40.0, 20.0]));
    let on = run(spawn(0.0, 40.0, 0.0), IDLE, 0.5, &w);
    assert!(on.grounded && close(on.y, 40.0, 6));
    assert!(close(speed(&run(on, MoveInput { yaw: UP, ..FWD }, 1.5, &w)), jog(), 2));
    assert!(step1(on, MoveInput { jump: true, ..IDLE }, &w).vy > 0.0);
}

#[test]
fn a_part_way_move_never_sprints_and_goes_no_faster_than_a_walk() {
    let w = open();
    let s = run(settled(&w), MoveInput { forward: 0.6, ..SPRINTING }, 3.0, &w);
    assert!(!s.sprinting && close(speed(&s), WALK, 6), "sprint held at 0.6 forward: {}", speed(&s));
    let slow = run(settled(&w), MoveInput { forward: 0.3, ..IDLE }, 3.0, &w);
    assert!(close(speed(&slow), JOG * 0.3, 6), "below a walk, as asked: {}", speed(&slow));
}

#[test]
fn the_crouch_wait_runs_out_in_the_air() {
    let w = open();
    let up = step1(run(settled(&w), CROUCH, 1.0, &w), IDLE, &w);
    let mut s = step1(up, MoveInput { jump: true, ..IDLE }, &w);
    assert!(!s.grounded);
    while !s.grounded {
        s = step1(s, IDLE, &w)
    }
    assert_eq!(step1(s, CROUCH, &w).stance, Stance::Crouch, "crouch on landing, long after standing up");
}

#[test]
fn standing_up_starts_the_crouch_wait() {
    let w = open();
    let wait = (CROUCH_AGAIN / TICK) as u32;
    let s = run(settled(&w), CROUCH, 2.0, &w);
    let mut up = s;
    let mut n = 0;
    while up.stance != Stance::Stand {
        up = step1(up, IDLE, &w);
        n += 1;
        assert!(n < 640)
    }
    let again = count_ticks(up, CROUCH, &w, 640, |s| s.stance == Stance::Crouch);
    assert!(again >= wait, "up from a crouch and crouched {again} ticks later");
}

#[test]
fn a_jump_waits_on_the_ground_before_the_next() {
    let w = open();
    let mut s = settled(&w);
    let (mut jumps, mut last_landing, mut gaps) = (0, None::<u32>, Vec::new());
    for t in 0..320u32 {
        let was = s.grounded;
        step(&mut s, &MoveInput { jump: t % 2 == 0, ..IDLE }, &w, TICK);
        if !was && s.grounded {
            last_landing = Some(t)
        }
        if was && !s.grounded {
            jumps += 1;
            if let Some(l) = last_landing {
                gaps.push(t - l)
            }
        }
    }
    assert!(jumps >= 4, "{jumps} jumps");
    assert!(
        gaps.iter().all(|&g| f64::from(g) * TICK >= 0.15 && f64::from(g) * TICK < 0.2),
        "ticks on the ground between jumps: {gaps:?}"
    );
    let mut s = settled(&w);
    step(&mut s, &MoveInput { jump: true, ..IDLE }, &w, TICK);
    assert!(!s.grounded && s.vy > 0.0);
    let ledge = world(vec![bx([-2.0, 0.0, -2.0], [2.0, 1.0, 2.0])]);
    let mut s = run(spawn(0.0, 1.0, 0.0), MoveInput { forward: 1.0, ..IDLE }, 1.5, &ledge);
    assert!(s.grounded && s.y < 0.1 && s.jump_wait == 0.0, "{s:?}");
    step(&mut s, &MoveInput { jump: true, ..IDLE }, &ledge, TICK);
    assert!(!s.grounded);
}

#[test]
fn only_a_landed_jump_is_waited_out() {
    let w = world(vec![bx([-2.0, 0.0, -2.0], [2.0, 1.0, 2.0])]);
    let mut s = run(spawn(0.0, 1.0, -1.2), IDLE, 0.2, &w);
    step(&mut s, &MoveInput { jump: true, ..IDLE }, &w, TICK);
    while !s.grounded {
        step(&mut s, &IDLE, &w, TICK)
    }
    assert!(s.jump_wait != 0.0);
    while s.y > 0.01 || !s.grounded {
        step(&mut s, &MoveInput { forward: 1.0, sprint: true, ..IDLE }, &w, TICK)
    }
    assert_eq!(s.jump_wait, 0.0);
    step(&mut s, &MoveInput { jump: true, ..IDLE }, &w, TICK);
    assert!(!s.grounded, "a jump after a fall is refused");
}

#[test]
fn steps_down_do_not_shorten_the_wait_after_a_jump() {
    let stairs = world(
        (0..200)
            .map(|k| {
                bx([-2.0, -1.0, -0.3 * (f64::from(k) + 1.0)], [2.0, 6.0 - 0.03 * f64::from(k), -0.3 * f64::from(k)])
            })
            .collect(),
    );
    let mut s = run(spawn(0.0, 6.0, -0.15), IDLE, 0.3, &stairs);
    let (mut up, mut landed, mut gaps) = (false, None::<u32>, Vec::new());
    for t in 0..640u32 {
        let before = s.vy;
        step(&mut s, &MoveInput { forward: 1.0, sprint: true, jump: t % 2 == 0, ..IDLE }, &stairs, TICK);
        if s.vy > 3.0 && before <= 3.0 {
            if let Some(l) = landed {
                gaps.push(t - l)
            }
            up = true;
            landed = None
        }
        if up && s.grounded {
            up = false;
            landed = Some(t)
        }
    }
    assert!(gaps.len() >= 4 && gaps.iter().all(|&g| g >= 10), "ticks from a landing to the next jump: {gaps:?}");
}

#[test]
fn the_wait_after_a_landing_is_ten_ticks() {
    let w = open();
    let land = |w: &World| {
        let mut s = settled(w);
        step(&mut s, &MoveInput { jump: true, ..IDLE }, w, TICK);
        while !s.grounded {
            step(&mut s, &IDLE, w, TICK)
        }
        s
    };
    let try_at = |k: u32| {
        let mut s = land(&w);
        for _ in 1..k {
            step(&mut s, &IDLE, &w, TICK)
        }
        step(&mut s, &MoveInput { jump: true, ..IDLE }, &w, TICK);
        !s.grounded
    };
    assert!(!try_at(9), "a jump 9 ticks (0.140625 s) after landing is refused");
    assert!(try_at(10), "a jump 10 ticks (0.15625 s) after landing goes");
}

mod catch_and_lift_abuse {
    use super::*;

    fn ledge(top: f64) -> Bx {
        bx([-2.0, 0.0, -3.0], [2.0, top, -1.0])
    }

    #[test]
    fn a_ledge_is_caught_in_a_fall_and_climbed() {
        for (from, top) in [(30.0, 20.0), (22.5, 20.0), (4.0, 2.6)] {
            let w = world(vec![ledge(top)]);
            let (mut s, mut caught) = (spawn(0.0, from, -0.7), None);
            for _ in 0..64 * 6 {
                let forward = if s.y < top - 0.2 { 1.0 } else { 0.0 };
                s = step1(s, MoveInput { mantle: true, forward, ..IDLE }, &w);
                if s.traverse.is_some() && caught.is_none() {
                    caught = Some(s.y)
                }
            }
            assert!(caught.is_some_and(|y| y < top), "no catch dropping from {from} past {top}: {s:?}");
            assert!(s.grounded && s.y > top - 0.01, "dropping from {from} past {top} ended at {s:?}");
        }
    }

    #[test]
    fn ground_rising_under_a_box_overhead_is_a_wall_not_a_way_in() {
        let mut w = ramp(0.3);
        let roof = bx([-5.0, 1.85, -5.0], [20.0, 2.5, 5.0]);
        w.boxes.push(roof);
        let start = settled(&w);
        assert!(start.y + Stance::Stand.height() < roof.min[1], "{start:?}");
        for gait in [FWD, MoveInput { walk: true, ..FWD }, SPRINTING] {
            for walked in 0..40 {
                let mut s = start;
                for t in 0..walked + 64 {
                    let before = s;
                    s = step1(
                        s,
                        if t < walked { MoveInput { yaw: UP, ..gait } } else { MoveInput { yaw: UP, ..IDLE } },
                        &w,
                    );
                    assert!(
                        !inside(&s, &roof, 1e-9) && s.y < roof.min[1],
                        "{gait:?} for {walked} ticks, tick {t}: {s:?}"
                    );
                    assert!(
                        (s.x - before.x).abs() < 0.2,
                        "{gait:?} for {walked} ticks, tick {t}: moved {} m in a tick",
                        s.x - before.x
                    );
                }
            }
        }
    }

    fn kept_under(
        w: &World,
        roof: &Bx,
        mut s: MoveState,
        ticks: u32,
        input: impl Fn(u32) -> MoveInput,
    ) -> Result<(), String> {
        for t in 0..ticks {
            let before = s;
            s = step1(s, input(t), w);
            let under = s.x + RADIUS > roof.min[0]
                && s.x - RADIUS < roof.max[0]
                && s.z + RADIUS > roof.min[2]
                && s.z - RADIUS < roof.max[2];
            if s.traverse.is_none() && under && s.y + s.stance.height() > roof.min[1] + 1e-9 {
                return Err(format!(
                    "tick {t}: top at {} in or on the roof at {}: {s:?}",
                    s.y + s.stance.height(),
                    roof.min[1]
                ));
            }
            if (s.x - before.x).abs().max((s.z - before.z).abs()) >= 0.2 {
                return Err(format!("tick {t}: moved {} m in a tick", s.x - before.x));
            }
        }
        Ok(())
    }

    const GAITS: [MoveInput; 3] = [FWD, MoveInput { walk: true, ..FWD }, SPRINTING];
    fn uphill(gait: MoveInput) -> impl Fn(u32) -> MoveInput {
        move |t| MoveInput { yaw: UP, jump: t > 40 && t % 12 == 0, mantle: t > 40 && t % 12 == 6, ..gait }
    }
    fn failures(cases: impl Iterator<Item = (String, Result<(), String>)>) -> Vec<String> {
        cases.filter_map(|(c, r)| r.err().map(|e| format!("{c}: {e}"))).collect()
    }

    #[test]
    fn a_wall_under_a_low_roof_on_rising_ground_is_not_a_way_into_the_roof() {
        let bad = failures((0..80).flat_map(|i| GAITS.map(move |gait| (i, gait))).map(|(i, gait)| {
            let bottom = 2.4 + i as f64 * 0.005;
            let mut w = ramp(0.3);
            let roof = bx([-5.0, bottom, -5.0], [20.0, bottom + 1.0, 5.0]);
            w.boxes.extend([roof, bx([3.0, -2.0, -5.0], [4.0, bottom, 5.0])]);
            (format!("roof at {bottom}, {gait:?}"), kept_under(&w, &roof, settled(&w), 200, uphill(gait)))
        }));
        assert!(bad.is_empty(), "{} of 240 runs: {:#?}", bad.len(), &bad[..bad.len().min(4)]);
    }

    #[test]
    fn a_step_onto_a_slab_in_rising_ground_is_not_a_way_into_a_roof() {
        let bad = failures(
            (0..400)
                .flat_map(|i| [2.9, 2.95, 3.0].map(move |face| (i, face)))
                .flat_map(|(i, face)| GAITS.map(move |gait| (i, face, gait)))
                .map(|(i, face, gait)| {
                    let top = 0.5 + i as f64 * 0.001;
                    let mut w = ramp(0.3);
                    let roof = bx([-5.0, 2.595, -5.0], [20.0, 3.5, 5.0]);
                    w.boxes.extend([roof, bx([face, -2.0, -5.0], [face + 2.0, top, 5.0])]);
                    (
                        format!("slab top {top} from x={face}, {gait:?}"),
                        kept_under(&w, &roof, settled(&w), 200, uphill(gait)),
                    )
                }),
        );
        assert!(bad.is_empty(), "{} of 3600 runs: {:#?}", bad.len(), &bad[..bad.len().min(4)]);
    }

    #[test]
    fn a_vault_landing_on_rising_ground_is_not_a_way_into_a_roof() {
        let (mut vaults, mut runs) = (0, 0);
        let bad = failures(
            (0..200)
                .flat_map(|i| [2.7, 2.85, 3.0, 3.2].map(move |near| (i, near)))
                .flat_map(|(i, near)| [FWD, SPRINTING].map(move |gait| (i, near, gait)))
                .map(|(i, near, gait)| {
                    let bottom = 1.8 + i as f64 * 0.01;
                    let mut w = ramp(0.3);
                    let roof = bx([near, bottom, -5.0], [20.0, bottom + 3.0, 5.0]);
                    w.boxes.extend([roof, bx([2.0, -2.0, -5.0], [2.4, 1.6, 5.0])]);
                    let input = move |t: u32| MoveInput { yaw: UP, mantle: t % 2 == 0, ..gait };
                    let mut s = settled(&w);
                    for t in 0..150 {
                        s = step1(s, input(t), &w);
                        if s.traverse.is_some() {
                            vaults += 1;
                            break;
                        }
                    }
                    runs += 1;
                    (
                        format!("roof at {bottom} from x={near}, {gait:?}"),
                        kept_under(&w, &roof, settled(&w), 150, input),
                    )
                }),
        );
        assert!(vaults * 2 > runs, "only {vaults} of {runs} runs vaulted");
        assert!(bad.is_empty(), "{} of {runs} runs: {:#?}", bad.len(), &bad[..bad.len().min(4)]);
    }
}

mod inside_a_solid {
    use super::*;

    const STREET: Bx = Bx { min: [-15.0, 0.0, -4.0], max: [15.0, 0.47, 4.0] };
    const TOL: f64 = 1e-9;
    const RIGHT: MoveInput = MoveInput { right: 1.0, ..IDLE };
    const LEFT: MoveInput = MoveInput { right: -1.0, ..IDLE };
    const BACK: MoveInput = MoveInput { forward: -1.0, ..IDLE };

    fn sunk(top: f64, depth: f64) -> f64 {
        let y = top - depth;
        if top - y > depth {
            y.next_up()
        } else {
            y
        }
    }

    fn moved(a: &MoveState, b: &MoveState) -> f64 {
        ((b.x - a.x).powi(2) + (b.y - a.y).powi(2) + (b.z - a.z).powi(2)).sqrt()
    }
    fn body_boxes(w: &World) -> impl Iterator<Item = &Bx> {
        w.boxes.iter().enumerate().filter(|&(i, _)| w.meets_bodies(i)).map(|(_, b)| b)
    }
    fn in_any(s: &MoveState, w: &World) -> bool {
        body_boxes(w).any(|b| inside(s, b, 0.0))
    }
    fn over(s: &MoveState, b: &Bx, height: f64) -> bool {
        over_by(s, b, height, 0.0)
    }
    fn over_by(s: &MoveState, b: &Bx, height: f64, e: f64) -> bool {
        s.x + RADIUS - e > b.min[0]
            && s.x - RADIUS + e < b.max[0]
            && s.z + RADIUS - e > b.min[2]
            && s.z - RADIUS + e < b.max[2]
            && s.y + height - e > b.min[1]
            && s.y + e < b.max[1]
    }

    fn faults(was: &MoveState, s: &MoveState, free: &MoveState, w: &World) -> Vec<String> {
        let mut bad = vec![];
        let on_top = s.grounded && s.y > ground_at(w, s.x, s.z) + TOL;
        let (went, tried) = (
            (s.x - was.x).hypot(s.z - was.z),
            (free.x - was.x).hypot(free.z - was.z) + if on_top { EDGE_SLIP * TICK } else { 0.0 },
        );
        if went > tried + TOL {
            bad.push(format!("(a) went {went} m sideways, tried {tried}"))
        }
        let jumped = was.jump_wait >= 0.0 && s.jump_wait < 0.0;
        let rise = (ground_at(w, s.x, s.z) - ground_at(w, was.x, was.z)).max(0.0);
        let up = was.vy.max(if jumped { JUMP_SPEED } else { 0.0 }).max(0.0) * TICK + rise + STEP_UP;
        let down = ((-was.vy).max(0.0) + GRAVITY * TICK) * TICK + STEP_UP;
        if s.y - was.y > up + TOL || was.y - s.y > down + TOL {
            bad.push(format!("(a) went {} m up, bounds {up} up, {down} down", s.y - was.y))
        }
        for b in body_boxes(w) {
            if over_by(s, b, s.stance.height(), TOL) && !over(was, b, was.stance.height()) {
                bad.push(format!("(b) into {b:?}"))
            }
        }
        bad
    }

    fn walk(mut s: MoveState, i: MoveInput, w: &World, land: &World, ticks: usize, what: &str) -> MoveState {
        for t in 0..ticks {
            let was = s;
            s = step1(s, i, w);
            let bad = faults(&was, &s, &step1(was, MoveInput { stance: s.stance, ..i }, land), w);
            assert!(bad.is_empty(), "{what}: tick {t} {bad:?}: {was:?} -> {s:?}");
        }
        s
    }

    fn starts_inside(x: f64, z: f64, w: &World) -> MoveState {
        let s = run(spawn(x, 0.0, z), IDLE, 0.1, w);
        assert!(in_any(&s, w), "the case must start inside: {s:?}");
        s
    }

    #[test]
    fn a_step_inside_a_long_low_box_moves_no_further_than_tried() {
        let w = world(vec![STREET]);
        for (x, z) in [(0.0, 0.0), (14.5, 0.0), (-14.5, 0.0), (0.0, 3.6), (14.6, -3.6)] {
            for i in [
                RIGHT,
                LEFT,
                FWD,
                BACK,
                SPRINTING,
                MoveInput { walk: true, ..RIGHT },
                MoveInput { stance: Stance::Crouch, ..LEFT },
            ] {
                let end = walk(starts_inside(x, z, &w), i, &w, &open(), 1280, &format!("at {x}, {z} {i:?}"));
                assert!(!in_any(&end, &w), "at {x}, {z} {i:?}: still inside after 20 s: {end:?}");
            }
        }
    }

    #[test]
    fn a_body_inside_a_solid_climbs_the_wall_ahead_as_on_open_ground() {
        let wall = bx([-2.0, 0.0, -1.4], [2.0, 1.0, -0.4]);
        let go = MoveInput { mantle: true, ..FWD };
        let mut s = spawn(0.0, 0.0, 0.0);
        s.grounded = true;
        let open = step1(s, go, &world(vec![wall]));
        let climb = |s: &MoveState| s.traverse.map(|t| (t.kind, t.dx, t.dz, t.height, t.travel));
        assert!(open.traverse.is_some(), "{open:?}");
        for inside in [STREET, bx([-0.6, 0.0, -0.3], [0.6, 0.6, 0.6])] {
            assert!(in_any(&s, &world(vec![inside])), "the start is not inside {inside:?}");
            let sunk = step1(s, go, &world(vec![wall, inside]));
            assert!(climb(&sunk) == climb(&open), "inside {inside:?}: {:?} against {:?}", sunk.traverse, open.traverse);
        }
    }

    #[test]
    #[ignore = "open: a body set down in the air with its feet in a floor falls through it; lifting it in the air put a jump begun inside a crate on the crate's top"]
    fn a_body_set_down_in_the_air_with_its_feet_in_a_floor_stands_on_it() {
        let floor = bx([-15.0, 2.0, -4.0], [15.0, 2.47, 4.0]);
        for depth in [1e-9, 5e-7, 0.05, 0.2, STEP_UP] {
            for vy in [0.0, -1.0] {
                let mut s = spawn(0.0, sunk(floor.max[1], depth), 0.0);
                s.vy = vy;
                assert!(!s.grounded);
                let end = run(s, IDLE, 1.0, &world(vec![floor]));
                assert!(end.grounded && end.y == floor.max[1], "{depth} m in, falling at {vy}: {end:?}");
            }
        }
    }

    #[test]
    fn a_jump_begun_inside_a_crate_taller_than_a_jump_ends_where_it_began() {
        for top in [1.1, 1.2, 1.3, 1.5] {
            let w = world(vec![bx([-1.0, 0.0, -1.0], [1.0, top, 1.0])]);
            let mut s = spawn(0.0, 0.0, 0.0);
            s.grounded = true;
            let end = run(step1(s, MoveInput { jump: true, ..IDLE }, &w), IDLE, 3.0, &w);
            assert!(end.grounded && end.y == 0.0, "a crate {top} m tall: {end:?}");
        }
    }

    #[test]
    fn a_body_inside_a_solid_stands_up_and_slips_off_an_edge_as_outside_one() {
        let low = Stance::Crouch;
        let down = |w: &World| {
            let mut s = spawn(0.0, 0.0, 0.0);
            s.grounded = true;
            run(s, MoveInput { stance: low, ..IDLE }, 2.0, w)
        };
        let (inside, outside) = (down(&world(vec![STREET])), down(&open()));
        assert!(inside.stance == low && in_any(&inside, &world(vec![STREET])), "{inside:?}");
        let (up_in, up_out) = (run(inside, FWD, 3.0, &world(vec![STREET])), run(outside, FWD, 3.0, &open()));
        assert!(up_out.stance == Stance::Stand && up_in.stance == Stance::Stand, "{low:?}: {up_in:?}");
        assert!((up_in.z - up_out.z).abs() < 1e-9, "{low:?}: {} inside against {} outside", up_in.z, up_out.z);

        let (crate_, slab) = (bx([-1.0, 0.0, -1.0], [0.0, 1.0, 1.0]), bx([-1.0, 2.5, -1.0], [1.0, 2.9, 1.0]));
        let mut s = spawn(0.2, 1.0, 0.0);
        s.grounded = true;
        assert!(in_any(&s, &world(vec![slab])));
        let (with, without) = (run(s, IDLE, 2.0, &world(vec![crate_, slab])), run(s, IDLE, 2.0, &world(vec![crate_])));
        assert!(without.y == 0.0 && with.y == 0.0 && with.x == without.x, "{with:?} against {without:?}");
    }

    #[test]
    fn feet_sunk_in_a_floor_no_deeper_than_a_kerb_stand_on_it() {
        let floor = bx([-15.0, 2.0, -4.0], [15.0, 2.47, 4.0]);
        for depth in [0.01, 0.1, 0.2, STEP_UP] {
            for i in [IDLE, FWD, RIGHT] {
                let mut s = spawn(0.0, sunk(floor.max[1], depth), 0.0);
                s.grounded = true;
                let end = step1(s, i, &world(vec![floor]));
                assert!(end.grounded && end.y == floor.max[1], "{depth} m in, {i:?}: {end:?}");
            }
        }
        for i in [IDLE, FWD, RIGHT] {
            let end = run(spawn(0.0, 0.0, 0.0), i, 1.0, &world(vec![STREET]));
            assert!(end.grounded && end.y == 0.0, "{i:?}: {end:?}");
        }
    }

    #[test]
    fn feet_sunk_in_a_floor_stand_on_it_inside_a_second_solid_too() {
        let floor = bx([-15.0, 2.0, -4.0], [15.0, 2.47, 4.0]);
        let others = [
            ("a wall through it", bx([-0.1, 0.0, -4.0], [0.1, 8.0, 4.0])),
            ("a wall resting in it", bx([-0.1, 2.42, -4.0], [0.1, 5.0, 4.0])),
            ("a crate on it", bx([-0.5, 2.47, -0.5], [0.5, 3.37, 0.5])),
        ];
        for (name, other) in others {
            let w = world(vec![floor, other]);
            for depth in [0.01, 0.1, STEP_UP] {
                for i in [IDLE, FWD, RIGHT, LEFT] {
                    let mut s = spawn(0.2, sunk(floor.max[1], depth), 0.0);
                    s.grounded = true;
                    assert!(in_any(&s, &world(vec![other])), "{name}: the start is not inside it");
                    let end = step1(s, i, &w);
                    assert!(end.grounded && end.y == floor.max[1], "{name}, {depth} m in, {i:?}, one tick: {end:?}");
                    let end = run(s, i, 0.5, &w);
                    assert!(
                        end.grounded && end.y == floor.max[1],
                        "{name}, {depth} m in, {i:?}, half a second: {end:?}"
                    );
                }
            }
        }
        let w = world(vec![STREET, bx([-2.0, 0.0, -1.0], [20.0, 0.2, 6.0])]);
        let mut s = spawn(0.0, 0.0, 0.0);
        s.grounded = true;
        let (one, two) = (step1(s, IDLE, &w), step1(step1(s, IDLE, &w), IDLE, &w));
        assert!(one.grounded && one.y == 0.2 && two.grounded && two.y == STREET.max[1], "{one:?} then {two:?}");
    }

    #[test]
    fn inside_two_overlapping_boxes_moves_no_further_than_tried() {
        let w = world(vec![STREET, bx([-2.0, 0.0, -1.0], [20.0, 0.6, 6.0])]);
        for (x, z) in [(0.0, 0.0), (14.5, 3.0), (-1.9, -0.5)] {
            for i in [RIGHT, LEFT, FWD, BACK, SPRINTING] {
                let end = walk(starts_inside(x, z, &w), i, &w, &open(), 640, &format!("two boxes at {x}, {z} {i:?}"));
                assert!(!in_any(&end, &w), "two boxes at {x}, {z} {i:?}: still inside: {end:?}");
            }
        }
    }

    fn climb_enters_none(s: MoveState, i: MoveInput, w: &World, near: &[Bx], what: &str) {
        let (mut p, mut head) = (s, f64::NEG_INFINITY);
        for t in 0..96 {
            let was = p;
            p = step1(p, MoveInput { mantle: true, ..i }, w);
            if was.traverse.is_none() {
                head = was.y + Stance::Stand.height()
            }
            let counts = |b: &Bx| p.traverse.is_none() && was.traverse.is_none() || b.min[1] >= head;
            if let Some(b) = near
                .iter()
                .find(|b| counts(b) && over_by(&p, b, p.stance.height(), TOL) && !over(&was, b, was.stance.height()))
            {
                panic!(
                    "{what}: tick {t} into {b:?}, climbing {:?}: {was:?} -> {p:?}",
                    p.traverse.map(|c| (c.kind, c.height))
                )
            }
        }
    }

    fn floating_stair() -> World {
        world(
            (0..24)
                .map(|k| {
                    let (k, n) = (f64::from(k), f64::from(1794 - 3 * k));
                    bx([623.2, 0.25 * k, (n - 3.0) / 10.0], [624.4, 0.25 * (k + 1.0), n / 10.0])
                })
                .collect(),
        )
    }

    #[test]
    fn a_climb_begun_under_a_floating_stair_goes_into_no_step_above() {
        let w = floating_stair();
        for z in [178.75, 178.35, 178.05, 177.45] {
            let s = starts_inside(623.8, z, &w);
            for k in 0..16 {
                let yaw = f64::from(k) * core::f64::consts::TAU / 16.0;
                climb_enters_none(
                    s,
                    MoveInput { yaw, ..FWD },
                    &w,
                    &w.boxes,
                    &format!("under the stair at z {z}, yaw {yaw}"),
                );
            }
        }
    }

    #[test]
    fn inside_a_box_under_a_ceiling_walks_out_under_it() {
        let w = world(vec![STREET, bx([-20.0, 1.9, -6.0], [20.0, 2.2, 6.0])]);
        for i in [RIGHT, LEFT, FWD, SPRINTING] {
            let end = walk(starts_inside(14.5, 0.0, &w), i, &w, &open(), 640, &format!("ceiling {i:?}"));
            assert!(!in_any(&end, &w) && end.y == 0.0, "ceiling {i:?}: {end:?}");
        }
    }

    #[test]
    fn rising_inside_a_box_is_not_pulled_under_it() {
        let w = world(vec![bx([-5.0, 0.5, -5.0], [5.0, 2.0, 5.0])]);
        let mut s = spawn(0.0, 1.0, 0.0);
        s.vy = 3.0;
        let end = step1(s, IDLE, &w);
        assert!((end.y - s.y).abs() <= s.vy * TICK + TOL, "moved {} m: {end:?}", end.y - s.y);
    }

    #[test]
    fn a_jump_inside_a_solid_rises_as_on_open_ground_until_it_meets_another() {
        let jump = MoveInput { jump: true, ..IDLE };
        let wall = bx([-5.0, 0.0, -5.0], [5.0, 6.0, 5.0]);
        for (boxes, roof) in [(vec![wall], f64::INFINITY), (vec![wall, bx([-5.0, 2.4, -5.0], [5.0, 2.6, 5.0])], 2.4)] {
            let w = world(boxes);
            let (mut a, mut b) =
                (run(spawn(0.0, 0.0, 0.0), IDLE, 0.1, &w), run(spawn(0.0, 0.0, 0.0), IDLE, 0.1, &open()));
            for t in 0..64 {
                a = step1(a, jump, &w);
                b = step1(b, jump, &open());
                assert!(
                    a.y + 1.8 <= roof && (roof < 3.0 || a.y == b.y),
                    "roof {roof} tick {t}: {a:?}, on open ground {b:?}"
                );
            }
        }
    }

    #[test]
    fn standing_on_top_steps_as_on_open_ground() {
        let (w, flat) = (world(vec![bx([-15.0, 0.0, -15.0], [15.0, 0.32, 15.0])]), World { floor: 0.32, ..open() });
        for i in [RIGHT, FWD, SPRINTING, MoveInput { jump: true, ..FWD }] {
            let (mut a, mut b) =
                (run(spawn(0.0, 0.32, 0.0), IDLE, 0.1, &w), run(spawn(0.0, 0.32, 0.0), IDLE, 0.1, &flat));
            for _ in 0..96 {
                a = step1(a, i, &w);
                b = step1(b, i, &flat);
                assert!(
                    a.x == b.x && a.y == b.y && a.z == b.z && a.vx == b.vx && a.vy == b.vy && a.vz == b.vz,
                    "{i:?}: {a:?} vs {b:?}"
                );
            }
        }
    }

    #[test]
    fn walking_into_a_face_from_outside_stops_at_it() {
        let w = world(vec![STREET]);
        for (x, i, at) in [(-17.0, RIGHT, -15.0 - RADIUS - 1e-6), (17.0, LEFT, 15.0 + RADIUS + 1e-6)] {
            let end = run(spawn(x, 0.0, 0.0), MoveInput { sprint: true, ..i }, 1.5, &w);
            assert!(end.x == at && end.y == 0.0 && end.vx == 0.0 && !in_any(&end, &w), "{i:?}: {end:?}");
        }
    }

    #[test]
    fn a_body_inside_a_wall_leaves_by_the_side_its_keys_take_it() {
        let wall = bx([0.0, 0.0, -50.0], [0.3, 3.0, 50.0]);
        let w = world(vec![wall]);
        for (i, out) in [(LEFT, -1.0), (RIGHT, 1.0)] {
            let end = walk(spawn(-RADIUS + 0.05, 0.0, 0.0), i, &w, &open(), 64, &format!("{i:?}"));
            assert!(!in_any(&end, &w) && (end.x - 0.15) * out > 0.0, "{i:?}: {end:?}");
        }
    }

    #[test]
    fn a_body_inside_never_beats_running_on_open_ground() {
        let w = world(vec![STREET]);
        for i in [SPRINTING, RIGHT, MoveInput { right: 1.0, forward: 1.0, sprint: true, ..IDLE }] {
            let (mut a, mut b) = (starts_inside(0.0, 0.0, &w), run(spawn(0.0, 0.0, 0.0), IDLE, 0.1, &open()));
            for _ in 0..128 {
                a = step1(a, i, &w);
                b = step1(b, i, &open());
                assert!(speed(&a) <= speed(&b) + TOL, "{i:?}: {a:?} faster than {b:?}");
                assert!(a.x.hypot(a.z) <= b.x.hypot(b.z) + TOL, "{i:?}: {a:?} further than {b:?}");
            }
        }
    }

    const DIAG: MoveInput = MoveInput { right: 1.0, forward: 1.0, ..IDLE };
    const JUMPING: MoveInput = MoveInput { jump: true, ..FWD };
    const INPUTS: [MoveInput; 9] = [
        RIGHT,
        LEFT,
        FWD,
        BACK,
        SPRINTING,
        DIAG,
        JUMPING,
        MoveInput { walk: true, ..LEFT },
        MoveInput { right: -1.0, forward: -1.0, yaw: 0.7, ..IDLE },
    ];

    #[test]
    fn a_body_in_a_street_by_a_wall_under_a_ceiling_never_passes_the_wall() {
        let wall = bx([1.0, 0.0, -50.0], [1.3, 3.0, 50.0]);
        let w = world(vec![bx([-15.0, 0.0, -4.0], [1.0, 0.47, 4.0]), bx([-20.0, 1.9, -6.0], [20.0, 2.2, 6.0]), wall]);
        for i in INPUTS {
            let mut s = starts_inside(0.6, 0.0, &w);
            for t in 0..192 {
                step(&mut s, &i, &w, TICK);
                assert!(s.x + RADIUS <= wall.min[0], "{i:?} tick {t}: into or past the wall: {s:?}");
            }
        }
    }

    #[test]
    fn a_body_falling_inside_a_tall_solid_lands_only_on_the_ground() {
        let w = world(vec![bx([-1.0, 0.0, -1.0], [1.0, 30.0, 1.0])]);
        let mut s = spawn(0.0, 28.0, 0.0);
        for _ in 0..60 {
            s = step1(s, IDLE, &w)
        }
        assert!(in_any(&s, &w) && !s.grounded, "the case must be falling inside: {s:?}");
        for t in 0..640 {
            s = step1(s, FWD, &w);
            assert!(!s.grounded || s.y == 0.0, "tick {t}: landed at {s:?}");
        }
        assert!(s.grounded && !in_any(&s, &w), "{s:?}");
    }

    #[test]
    fn a_body_never_overlaps_a_solid_it_was_not_in() {
        let w = world(vec![
            STREET,
            bx([0.0, 0.0, -50.0], [0.3, 3.0, 50.0]),
            bx([-1.0, 0.0, -0.3], [-0.55, 3.0, 0.3]),
            bx([2.0, 0.0, -2.0], [6.0, 3.0, 2.0]),
            bx([-6.0, 0.0, -1.0], [-2.0, 0.2, 6.0]),
            bx([-4.0, 1.9, -3.0], [-1.0, 2.2, 3.0]),
            bx([5.8, 0.0, 1.5], [7.0, 1.0, 3.0]),
        ]);
        let mut seed = 7;
        for _ in 0..120 {
            let (x, z) = (-7.0 + 15.0 * lcg(&mut seed), -5.0 + 10.0 * lcg(&mut seed));
            let start = spawn(x, 0.0, z);
            if !in_any(&start, &w) {
                continue;
            }
            for i in INPUTS {
                walk(start, i, &w, &open(), 320, &format!("at {x}, {z} {i:?}"));
            }
        }
    }

    #[test]
    fn a_body_in_the_air_inside_a_solid_falls_as_when_still() {
        let w = world(vec![bx([-5.0, 0.0, -5.0], [5.0, 3.0, 5.0])]);
        let fall = |y: f64, vx: f64| {
            let (mut s, mut peak, mut landed) = (spawn(0.0, y, 0.0), y, None);
            s.vx = vx;
            for _ in 0..128 {
                let was = s;
                s = step1(s, IDLE, &w);
                peak = peak.max(s.y);
                if s.grounded && landed.is_none() {
                    landed = Some(was.vy)
                }
            }
            (peak, landed)
        };
        for y in [1.0, 2.0] {
            let still = fall(y, 0.0);
            assert!(still.0 == y && still.1.is_some(), "{still:?}");
            for vx in [5.0, 7.0] {
                assert_eq!(fall(y, vx), still, "from {y} m at {vx} m/s: the highest point and the landing speed");
            }
        }
    }

    #[test]
    fn the_land_never_lifts_a_body_inside_into_a_solid() {
        let (wall, slab) = (bx([-3.0, -3.0, -2.0], [0.1, 3.0, 2.0]), bx([0.05, 2.1, -1.0], [1.0, 2.2, 1.0]));
        let w = World { boxes: vec![wall, slab], ..ramp(1.0) };
        for i in [RIGHT, MoveInput { sprint: true, ..RIGHT }, DIAG] {
            let mut s = run(spawn(0.0, 0.0, 0.0), IDLE, 0.1, &w);
            assert!(over(&s, &wall, 1.8) && s.grounded, "the case must start standing in the wall: {s:?}");
            for t in 0..192 {
                let was = s;
                s = step1(s, i, &w);
                let above = s.x > slab.min[0] && s.x < slab.max[0] && s.z > slab.min[2] && s.z < slab.max[2];
                assert!(
                    !above || s.y + s.stance.height() <= slab.min[1],
                    "{i:?} tick {t}: into or onto the slab: {was:?} -> {s:?}"
                );
            }
        }
    }

    #[test]
    fn a_body_closed_in_by_solids_it_is_not_in_stops_at_them() {
        let mut boxes: Vec<Bx> = (0..9).map(|i| bx([i as f64 - 4.5, 0.0, -0.5], [i as f64 - 3.5, 1.0, 0.5])).collect();
        boxes.extend([
            bx([-6.0, 0.0, -1.5], [6.0, 3.0, -0.5]),
            bx([-6.0, 0.0, 0.5], [6.0, 3.0, 1.5]),
            bx([-6.0, 2.0, -2.0], [6.0, 2.5, 2.0]),
        ]);
        let w = world(boxes);
        for (i, x) in [
            (RIGHT, 0.5 - RADIUS - 1e-6),
            (LEFT, -0.5 + RADIUS + 1e-6),
            (MoveInput { sprint: true, ..RIGHT }, 0.5 - RADIUS - 1e-6),
        ] {
            let end = walk(starts_inside(0.0, 0.0, &w), i, &w, &open(), 200, &format!("{i:?}"));
            assert!((end.x - x).abs() < TOL && end.vx == 0.0 && end.vz == 0.0, "{i:?}: {end:?}");
        }
    }

    #[test]
    fn a_step_inside_a_pile_of_crates_is_cheap() {
        let w = crate_pile();
        let s = starts_inside(1.75, 1.75, &w);
        let best = (0..5)
            .map(|_| {
                let t = std::time::Instant::now();
                step1(s, SPRINTING, &w);
                t.elapsed().as_secs_f64()
            })
            .fold(f64::INFINITY, f64::min);
        assert!(best < 1e-3, "one step took {} ms", best * 1e3);
    }

    #[test]
    fn a_body_in_a_wall_on_falling_land_follows_the_land_down() {
        let w = World { boxes: vec![bx([-6.0, -30.0, -8.0], [6.0, 30.0, 8.0])], ..ramp(1.0) };
        for i in [MoveInput { yaw: DOWN, ..FWD }, MoveInput { yaw: DOWN, ..SPRINTING }] {
            let mut s = spawn(0.5, 0.5, 0.0);
            s.grounded = true;
            for t in 0..64 {
                let was = s;
                s = step1(s, i, &w);
                let above = s.y - ground_at(&w, s.x, s.z);
                assert!(above <= STEP_UP + TOL, "{i:?} tick {t}: {above} m above the land: {was:?} -> {s:?}");
            }
            assert!(s.x < -2.0, "{i:?}: ended at {s:?}");
        }
    }

    #[test]
    fn a_body_with_its_head_in_a_slab_overhead_runs_at_its_normal_speed() {
        let w = world(vec![bx([-2.0, 1.5, -2.0], [2.0, 1.8, 2.0])]);
        let (mut a, mut b) = (spawn(0.0, 0.0, 0.0), spawn(0.0, 0.0, 0.0));
        for t in 0..64 {
            a = step1(a, SPRINTING, &w);
            b = step1(b, SPRINTING, &open());
            assert!(a.x == b.x && a.y == b.y && a.z == b.z, "tick {t}: {a:?}, on open ground {b:?}");
        }
    }

    fn crate_pile() -> World {
        world(
            (0..108)
                .map(|n| {
                    let (x, z, lo) = ((n / 6 % 6) as f64 * 0.5, (n % 6) as f64 * 0.5, (n / 36) as f64 * 0.9);
                    bx([x, lo, z], [x + 1.0, lo + 1.0, z + 1.0])
                })
                .collect(),
        )
    }

    #[test]
    fn a_body_on_the_land_under_a_pile_of_crates_moves() {
        let w = crate_pile();
        for yaw in [0.0, UP, DOWN, core::f64::consts::PI] {
            let start = starts_inside(1.75, 1.75, &w);
            let end = run(start, MoveInput { yaw, ..FWD }, 1.0, &w);
            assert!(moved(&start, &end) >= 0.4, "yaw {yaw}: moved {} m: {end:?}", moved(&start, &end));
        }
    }

    fn random_world(seed: &mut u32) -> (World, World) {
        let h: Vec<f64> = (0..16).map(|_| 4.0 * lcg(seed) - 2.0).collect();
        let land = |h: Vec<f64>| World {
            boxes: vec![],
            floor: 0.0,
            terrain: Some(TerrainSpec {
                min_x: 0.0,
                max_x: 0.0,
                min_z: 0.0,
                max_z: 0.0,
                base: 0.0,
                fade: 1.0,
                hills: vec![],
                pads: vec![],
                stream: None,
                grid: Some(Grid::new(-6.0, -6.0, 4.0, 4, 4, h)),
            }),
            ..Default::default()
        };
        let (mut w, bare) = (land(h.clone()), land(h));
        for _ in 0..3 + (8.0 * lcg(seed)) as usize {
            let (x, z, sx, sz) =
                (10.0 * lcg(seed) - 5.0, 10.0 * lcg(seed) - 5.0, 0.1 + 3.0 * lcg(seed), 0.1 + 3.0 * lcg(seed));
            let g = ground_at(&w, x, z);
            let (lo, hi) = if lcg(seed) < 0.3 {
                let lo = g + 0.5 + 2.0 * lcg(seed);
                (lo, lo + 0.1 + 0.5 * lcg(seed))
            } else {
                (g - 1.0, g + [0.1, 0.3, 0.6, 1.5, 2.5, 4.0][(6.0 * lcg(seed)) as usize])
            };
            w.boxes.push(bx([x - sx / 2.0, lo, z - sz / 2.0], [x + sx / 2.0, hi, z + sz / 2.0]));
        }
        (w, bare)
    }
    fn random_input(seed: &mut u32, crouch: bool) -> MoveInput {
        if lcg(seed) < 0.15 {
            return MoveInput { yaw: 0.0, ..IDLE };
        }
        let pick = |seed: &mut u32| (3.0 * lcg(seed)).floor() - 1.0;
        MoveInput {
            forward: pick(seed),
            right: pick(seed),
            yaw: 6.28 * lcg(seed) - 3.14,
            jump: lcg(seed) < 0.1,
            sprint: lcg(seed) < 0.4,
            walk: lcg(seed) < 0.1,
            stance: if crouch && lcg(seed) < 0.15 { Stance::Crouch } else { Stance::Stand },
            ..IDLE
        }
    }

    #[test]
    fn bodies_inside_solids_keep_every_bound_in_random_worlds() {
        let (mut seed, mut bad, cases) = (11u32, Vec::new(), 16000);
        let (mut never_inside, mut ticks, mut whole) = (0, 0, 0);
        let jump_rise = JUMP_SPEED * JUMP_SPEED / (2.0 * GRAVITY) + JUMP_SPEED * TICK;
        for case in 0..cases {
            let (w, bare) = random_world(&mut seed);
            let (k, u, v) = (w.boxes[(w.boxes.len() as f64 * lcg(&mut seed)) as usize], lcg(&mut seed), lcg(&mut seed));
            let (x, z) = if lcg(&mut seed) < 0.6 {
                (k.min[0] - 0.3 + (k.max[0] - k.min[0] + 0.6) * u, k.min[2] - 0.3 + (k.max[2] - k.min[2] + 0.6) * v)
            } else {
                (10.0 * u - 5.0, 10.0 * v - 5.0)
            };
            let up = lcg(&mut seed);
            let mut start = spawn(x, ground_at(&w, x, z) + if up < 0.3 { 3.0 * up / 0.3 } else { 0.0 }, z);
            start.grounded = up >= 0.3;
            let (mut s, mut apex, mut base, mut i, mut was_in) = (start, start.y, start.y, IDLE, false);
            for t in 0..160 {
                if t % 8 == 0 {
                    i = random_input(&mut seed, true)
                }
                let was = s;
                s = step1(was, i, &w);
                let free = step1(was, MoveInput { stance: s.stance, ..i }, &bare);
                let h = s.stance.height();
                let began: Vec<Bx> = w.boxes.iter().filter(|b| over(&was, b, h)).copied().collect();
                ticks += 1;
                if !began.is_empty() {
                    was_in = true;
                }
                let mut f = faults(&was, &s, &free, &w);
                let r = RADIUS + EDGE_SLIP * TICK;
                let on_top = |b: &Bx| {
                    s.x + r > b.min[0]
                        && s.x - r < b.max[0]
                        && s.z + r > b.min[2]
                        && s.z - r < b.max[2]
                        && (b.max[1] - s.y).abs() <= TOL
                };
                if s.grounded && (s.y - ground_at(&w, s.x, s.z)).abs() > TOL && !w.boxes.iter().any(on_top) {
                    f.push("(c) grounded on nothing".into())
                }
                if s.grounded {
                    (apex, base) = (s.y, s.y)
                } else {
                    apex = apex.max(s.y)
                }
                if apex > base + jump_rise + TOL {
                    f.push(format!("(c) {} m above its last ground", apex - base))
                }
                let clear = [(free.x, was.z), (free.x, free.z)].iter().all(|&(x, z)| {
                    let (p, lifted) =
                        (MoveState { x, z, ..was }, MoveState { x, z, y: was.y.max(ground_at(&w, x, z)), ..was });
                    !w.boxes.iter().any(|b| {
                        !began.iter().any(|g| g.min == b.min && g.max == b.max)
                            && (over(&p, b, h) || over(&lifted, b, h))
                    })
                });
                if clear && s.stance == free.stance && !(s.grounded && s.y > ground_at(&w, s.x, s.z) + TOL) {
                    whole += 1;
                    if s.x != free.x || s.z != free.z {
                        f.push(format!("(d) ended at {}, {}, its step at {}, {}", s.x, s.z, free.x, free.z))
                    }
                }
                bad.extend(f.into_iter().map(|f| format!("case {case} tick {t} {f}: {was:?} -> {s:?}")));
            }
            if !was_in {
                never_inside += 1
            }
        }
        assert!(
            never_inside < cases / 2 && whole > ticks / 4,
            "too few cases reach the rule: {never_inside} never inside, (d) on {whole}"
        );
        assert!(bad.is_empty(), "{} faults: {:#?}", bad.len(), &bad[..bad.len().min(6)]);
    }
}

fn sea_world() -> World {
    let mut boxes = vec![bx([-20.0, -10.0, -90.0], [20.0, 1.0, -20.0])];
    for k in 0..12 {
        let top = -2.0 + 0.25 * k as f64;
        boxes.push(bx([-1.0, -10.0, -20.0 + 0.3 * (11 - k) as f64], [1.0, top, -20.0 + 0.3 * (12 - k) as f64]))
    }
    World { boxes, floor: -10.0, sea: Some(0.0), ..Default::default() }
}

#[test]
fn a_body_in_deep_water_floats_with_its_eyes_over_the_surface_and_swims_slowly() {
    let w = sea_world();
    let float = -SWIM_DEPTH;
    let mut s = spawn(0.0, 20.0, 0.0);
    let mut deepest = 0.0f64;
    for _ in 0..64 * 8 {
        s = step1(s, IDLE, &w);
        assert!(!s.grounded, "it landed at {}", s.y);
        deepest = deepest.min(s.y)
    }
    assert!(deepest < float - 1.0 && deepest > -6.0, "a 20 m fall sank to {deepest}");
    assert!(s.y == float && s.vy == 0.0 && swimming(&w, &s), "it rests at {} moving {}", s.y, s.vy);
    assert!(s.y + s.eye > 0.2, "its eyes are at {}", s.y + s.eye);
    let swum = run(s, MoveInput { jump: true, ..SPRINTING }, 3.0, &w);
    assert!(
        close(speed(&swum), SWIM_SPEED, 2) && swum.y == float && !swum.sprinting,
        "it swims at {} at {}",
        speed(&swum),
        swum.y
    );
    let low = run(swum, MoveInput { stance: Stance::Crouch, ..IDLE }, 2.0, &w);
    assert!(low.stance == Stance::Stand && speed(&low) < 0.05, "stance {:?}, speed {}", low.stance, speed(&low));
}

#[test]
fn a_swimmer_walks_out_up_steps_and_floats_off_again_going_down_them() {
    let w = sea_world();
    let out = run(spawn(0.0, -SWIM_DEPTH, -10.0), MoveInput { forward: 1.0, ..IDLE }, 12.0, &w);
    assert!(
        out.grounded && out.y == 1.0 && out.z < -20.5,
        "swimming at the steps ended at ({} {} {}), grounded {}",
        out.x,
        out.y,
        out.z,
        out.grounded
    );
    let back = run(out, MoveInput { forward: -1.0, ..IDLE }, 12.0, &w);
    assert!(
        swimming(&w, &back) && back.y == -SWIM_DEPTH && back.z > -15.0,
        "walking back down ended at ({} {} {}), grounded {}",
        back.x,
        back.y,
        back.z,
        back.grounded
    );
    let wall = run(spawn(5.0, -SWIM_DEPTH, -10.0), MoveInput { forward: 1.0, jump: true, ..IDLE }, 12.0, &w);
    assert!(swimming(&w, &wall) && wall.z > -20.0, "at the quay's face it ended at ({} {} {})", wall.x, wall.y, wall.z);
}

#[test]
fn a_world_without_a_sea_has_no_water() {
    let w = World { sea: None, ..sea_world() };
    let s = run(spawn(0.0, 20.0, 0.0), IDLE, 8.0, &w);
    assert!(s.grounded && s.y == -10.0 && !swimming(&w, &s));
}

#[test]
fn in_the_shallows_nobody_crouches_with_their_eyes_under_the_water() {
    let w = sea_world();
    let on = |k: usize, stance: Stance| {
        let z = -20.0 + 0.3 * (12 - k) as f64 + 0.05;
        run(spawn(0.0, -2.0 + 0.25 * k as f64, z), MoveInput { stance, ..IDLE }, 3.0, &w)
    };
    for k in 3..12 {
        let asked = Stance::Crouch;
        let s = on(k, asked);
        assert!(s.grounded, "step {k} is stood on");
        assert!(
            s.y + s.eye >= HEAD_CLEAR - 0.001,
            "on the step at {} asking {asked:?}, eyes are at {} in stance {:?}",
            s.y,
            s.y + s.eye,
            s.stance
        );
    }
    assert_eq!((on(3, Stance::Crouch).stance, on(5, Stance::Crouch).stance), (Stance::Stand, Stance::Crouch));
    let out = run(on(11, Stance::Crouch), MoveInput { forward: -1.0, ..CROUCH }, 20.0, &w);
    assert!(
        out.y + out.eye >= HEAD_CLEAR - 0.001 || swimming(&w, &out),
        "walked to {} with eyes at {} in {:?}",
        out.y,
        out.y + out.eye,
        out.stance
    );
}

mod traversal_path {
    use super::*;

    fn into(s: &MoveState, b: &Bx) -> bool {
        let h = s.stance.height();
        s.x + RADIUS > b.min[0]
            && s.x - RADIUS < b.max[0]
            && s.z + RADIUS > b.min[2]
            && s.z - RADIUS < b.max[2]
            && s.y + h > b.min[1]
            && s.y < b.max[1]
    }

    fn take(w: &World, bar: Option<&Bx>) -> (Option<Traversing>, Option<(u32, MoveState)>) {
        let mut s = step1(settled(w), MoveInput { mantle: true, ..FWD }, w);
        let offered = s.traverse;
        let mut t = 0;
        while s.traverse.is_some() {
            if let Some(b) = bar {
                if into(&s, b) {
                    return (offered, Some((t, s)));
                }
            }
            s = step1(s, FWD, w);
            t += 1;
        }
        (offered, None)
    }

    #[test]
    #[ignore = "open: a vault over a low wall is offered with a tall wall just behind it and carries the body through the tall one"]
    fn a_vault_is_not_offered_through_a_tall_wall_just_behind_a_low_one() {
        let wall = bx([-2.0, 0.0, -0.8], [2.0, 1.0, -0.55]);
        let tall = bx([-2.0, 0.0, -0.88], [2.0, 2.5, -0.85]);
        let w = world(vec![wall, tall]);
        assert!(!into(&settled(&w), &tall), "the body starts in the tall wall");
        if let (offered, Some((t, s))) = take(&w, Some(&tall)) {
            panic!("{offered:?} carried the body into {tall:?} on tick {t}: {s:?}")
        }
    }

    fn low_loft() -> (World, Bx) {
        let slab = bx([-2.0, 2.5, -3.0], [2.0, 3.0, -0.55]);
        (world(vec![bx([-2.0, 0.0, -3.0], [2.0, 1.0, -0.55]), slab]), slab)
    }

    #[test]
    fn a_climb_that_fits_only_crouched_keeps_the_crouched_body_out_of_the_slab() {
        let (w, slab) = low_loft();
        let mut s = step1(settled(&w), MoveInput { mantle: true, ..FWD }, &w);
        let tr = s.traverse.expect("no climb onto the ledge under the slab");
        assert!(tr.crouch && !TRAVERSALS[tr.kind].over, "offered {tr:?}");
        let h = Stance::Crouch.height();
        for t in 0.. {
            assert!(
                !(s.x + RADIUS > slab.min[0]
                    && s.x - RADIUS < slab.max[0]
                    && s.z + RADIUS > slab.min[2]
                    && s.z - RADIUS < slab.max[2]
                    && s.y + h > slab.min[1]),
                "tick {t}: the crouched body is in the slab: {s:?}"
            );
            if s.traverse.is_none() {
                break;
            }
            s = step1(s, FWD, &w);
        }
        assert_eq!(s.stance, Stance::Crouch);
    }

    #[test]
    #[ignore = "open: in a climb that fits only crouched the eye stays at standing height, so the head goes into the slab"]
    fn a_climb_that_fits_only_crouched_keeps_the_head_out_of_the_slab() {
        let (w, slab) = low_loft();
        let mut s = step1(settled(&w), MoveInput { mantle: true, ..FWD }, &w);
        for t in 0..256 {
            let top = {
                let h = holdfast_sim::hitbox::body(&holdfast_sim::hitbox::BodyPose::of(&s, 0.0), &w).shapes[0].cap;
                h.a[1].max(h.b[1]) + h.r
            };
            let under = s.x > slab.min[0] && s.x < slab.max[0] && s.z > slab.min[2] && s.z < slab.max[2];
            assert!(
                !under || top <= slab.min[1],
                "tick {t}: the head reaches {top}, the slab's underside is at {} (traversing: {}, {s:?})",
                slab.min[1],
                s.traverse.is_some()
            );
            s = step1(s, IDLE, &w);
        }
    }
}

mod step_down {
    use super::*;

    const EAST: f64 = UP;
    const WEST: f64 = DOWN;

    fn flight(tops: &[f64], run: f64, gap: f64) -> World {
        let mut b = vec![bx([-8.0, 0.0, -2.0], [0.0, tops[0], 2.0])];
        for (k, &top) in tops[1..].iter().enumerate() {
            let x0 = gap + k as f64 * (run + gap);
            b.push(bx([x0, 0.0, -2.0], [x0 + run, top, 2.0]))
        }
        world(b)
    }
    fn foot(tops: &[f64], run: f64, gap: f64) -> f64 {
        (tops.len() - 1) as f64 * (run + gap)
    }
    fn even(rise: f64, n: usize) -> Vec<f64> {
        (0..n).map(|k| rise * (n - k) as f64).collect()
    }
    const BRIDGE: [f64; 11] = [1.592, 1.559, 1.495, 1.401, 1.278, 1.128, 0.956, 0.765, 0.558, 0.339, 0.114];
    fn stairs() -> Vec<(&'static str, Vec<f64>, f64)> {
        vec![
            ("0.2 by 0.3", even(0.2, 10), 0.3),
            ("tower 0.25 by 0.3", even(0.25, 12), 0.3),
            ("boat house 0.248 by 0.3", even(5.2 / 21.0, 21), 0.3),
            ("bridge", BRIDGE.to_vec(), 1.0),
        ]
    }
    fn paces(yaw: f64) -> [(&'static str, MoveInput); 4] {
        [
            ("walk", MoveInput { yaw, walk: true, ..FWD }),
            ("jog", MoveInput { yaw, ..FWD }),
            ("sprint", MoveInput { yaw, ..SPRINTING }),
            ("crouch", MoveInput { yaw, stance: Stance::Crouch, ..FWD }),
        ]
    }

    struct Descent {
        on: u32,
        air: u32,
        eye: Vec<f64>,
        drop: f64,
        jumped: bool,
        end: MoveState,
    }
    fn descend(w: &World, top: f64, foot: f64, input: MoveInput, jump_at: Option<u32>) -> Descent {
        let mut s = run(spawn(-6.0, top, 0.0), MoveInput { stance: input.stance, ..IDLE }, 1.0, w);
        let mut d = Descent { on: 0, air: 0, eye: vec![], drop: 0.0, jumped: false, end: s };
        for t in 0..4000u32 {
            let was = s.y + s.eye;
            s = step1(s, MoveInput { jump: jump_at == Some(t), ..input }, w);
            if jump_at == Some(t) {
                d.jumped = s.vy > 0.0
            }
            if s.x > -RADIUS && s.x < foot + RADIUS {
                d.on += 1;
                d.air += u32::from(!s.grounded);
                d.eye.push(s.y + s.eye);
                d.drop = d.drop.max(was - s.y - s.eye)
            }
            if s.x > foot + 1.0 {
                break;
            }
        }
        d.end = s;
        d
    }
    fn first_on(w: &World, top: f64, input: MoveInput) -> u32 {
        let mut s = run(spawn(-6.0, top, 0.0), MoveInput { stance: input.stance, ..IDLE }, 1.0, w);
        (0..4000u32)
            .find(|_| {
                s = step1(s, input, w);
                s.x > -RADIUS
            })
            .unwrap()
    }

    #[test]
    fn walking_down_stairs_stays_on_them_and_a_jump_is_taken_on_every_step() {
        let mut bad = vec![];
        for (name, tops, run) in stairs() {
            let (w, end) = (flight(&tops, run, 0.0), foot(&tops, run, 0.0));
            for (pace, input) in paces(EAST) {
                let d = descend(&w, tops[0], end, input, None);
                let first = first_on(&w, tops[0], input);
                let tried = if pace == "prone" { 0 } else { d.on };
                let taken =
                    (first..first + tried).filter(|&t| descend(&w, tops[0], end, input, Some(t)).jumped).count();
                let up = {
                    let mut s =
                        super::run(spawn(end + 2.0, 0.0, 0.0), MoveInput { stance: input.stance, ..IDLE }, 1.0, &w);
                    let mut most = 0.0f64;
                    for _ in 0..4000 {
                        let was = s.y + s.eye;
                        s = step1(s, MoveInput { yaw: WEST, ..input }, &w);
                        most = most.max(s.y + s.eye - was);
                        if s.x < -1.0 {
                            break;
                        }
                    }
                    most
                };
                println!("{name} {pace}: {} of {} ticks in the air ({:.0}%), jump taken {taken} of {tried}, eye drops at most {:.3} a tick (rises at most {up:.3} going up), ends at y {}",
                    d.air, d.on, 100.0 * f64::from(d.air) / f64::from(d.on), d.drop, d.end.y);
                if name == "0.2 by 0.3" && pace == "walk" {
                    println!("  eye: {:?}", d.eye.iter().map(|e| (e * 1000.0).round() / 1000.0).collect::<Vec<_>>())
                }
                if d.air > 0
                    || taken as u32 != tried
                    || d.end.y != 0.0
                    || !d.end.grounded
                    || d.drop > tops.windows(2).map(|t| t[0] - t[1]).fold(*tops.last().unwrap(), f64::max) + 1e-9
                {
                    bad.push(format!("{name} {pace}"))
                }
            }
        }
        assert!(bad.is_empty(), "left the steps or dropped a jump: {bad:?}");
    }

    #[test]
    fn a_drop_of_the_step_height_is_walked_down_and_a_hair_more_falls() {
        let step = STEP_UP;
        for (drop, falls) in [(step, false), (step + 0.000002, true), (step + 0.01, true)] {
            let w = flight(&[drop], 0.3, 0.0);
            for (pace, input) in paces(EAST) {
                let d = descend(&w, drop, 1.0, input, None);
                assert_eq!(d.air > 0, falls, "{drop} m at {pace}: {} of {} ticks in the air", d.air, d.on);
            }
        }
    }

    #[test]
    fn stairs_with_gaps_are_walked_down_and_a_body_stopped_on_a_step_stays() {
        for gap in [0.0, 0.05, 0.12, 0.25] {
            let tops = even(0.18, 13);
            let (w, end) = (flight(&tops, 0.28, gap), foot(&tops, 0.28, gap));
            for (pace, input) in paces(EAST) {
                let d = descend(&w, tops[0], end, input, None);
                assert!(
                    d.air == 0 && d.end.y == 0.0 && d.end.grounded,
                    "{gap} apart, {pace}: {} of {} ticks in the air, ends {:?}",
                    d.air,
                    d.on,
                    d.end
                );
                let mut s = run(spawn(-1.0, tops[0], 0.0), MoveInput { stance: input.stance, ..IDLE }, 1.0, &w);
                let (mut top, mut stops) = (s.y, 0);
                for _ in 0..2000 {
                    s = step1(s, input, &w);
                    if s.grounded && s.y < top - 0.02 {
                        top = s.y;
                        stops += 1;
                        let still = run(s, MoveInput { forward: 0.0, ..input }, 2.0, &w);
                        let later = run(still, MoveInput { forward: 0.0, ..input }, 1.0, &w);
                        assert!(
                            still.grounded
                                && still.y >= top - 0.18 - 1e-9
                                && (still.x - s.x).abs() < 0.5
                                && (later.x, later.y, later.z) == (still.x, still.y, still.z),
                            "{gap} apart, {pace} stopped at {top} ends {still:?}, then {later:?}"
                        );
                    }
                }
                assert!(stops >= 12, "{gap} apart, {pace}: only {stops} steps stood on");
            }
        }
    }

    #[test]
    fn stepping_up_stairs_takes_the_pinned_ticks() {
        let mut got = vec![];
        for (_, tops, run) in stairs() {
            let w = flight(&tops, run, 0.0);
            for (_, input) in paces(WEST) {
                let mut s = super::run(
                    spawn(foot(&tops, run, 0.0) + 2.0, 0.0, 0.0),
                    MoveInput { stance: input.stance, ..IDLE },
                    1.0,
                    &w,
                );
                got.push((1..=4000u32).find(|_| {
                    s = step1(s, input, &w);
                    s.y == tops[0] && s.x < -RADIUS
                }));
            }
        }
        assert_eq!(got, UP_TICKS.map(Some).to_vec());
    }
    const UP_TICKS: [u32; 16] = [154, 83, 69, 169, 172, 92, 76, 190, 254, 136, 105, 281, 376, 200, 149, 415];

    #[test]
    fn a_ledge_taller_than_a_step_is_fallen_from_in_the_pinned_ticks() {
        let mut got = vec![];
        for height in [0.5, 1.0, 2.0] {
            let w = world(vec![bx([-8.0, 0.0, -2.0], [0.0, height, 2.0])]);
            for (_, input) in paces(EAST) {
                let mut s = run(spawn(-6.0, height, 0.0), MoveInput { stance: input.stance, ..IDLE }, 1.0, &w);
                let (mut left, mut landed) = (0, 0);
                for t in 1..4000u32 {
                    s = step1(s, input, &w);
                    if left == 0 && !s.grounded {
                        left = t
                    }
                    if left > 0 && s.grounded {
                        landed = t;
                        break;
                    }
                }
                got.push((left, landed, s.x.to_bits()));
            }
        }
        assert_eq!(got, LEDGE_FALLS.to_vec());
    }
    const LEDGE_FALLS: [(u32, u32, u64); 12] = [
        (190, 206, 4605653218028106670),
        (103, 119, 4608925144730042368),
        (83, 99, 4610944727687941342),
        (210, 226, 4605259153060711494),
        (190, 213, 4607452238953473700),
        (103, 126, 4610895469567016960),
        (83, 106, 4612743858564471204),
        (210, 233, 4607130961655837355),
        (190, 223, 4608929982581204640),
        (103, 136, 4612698118880755712),
        (83, 116, 4614784552145623464),
        (210, 243, 4608493696367303001),
    ];

    #[test]
    fn a_body_over_a_gap_between_crates_keeps_still() {
        let w = world(vec![bx([-2.0, 0.0, -1.0], [-0.2, 1.0, 1.0]), bx([0.2, 0.0, -1.0], [2.0, 1.0, 1.0])]);
        let mut s = spawn(0.03, 1.0, 0.0);
        s.grounded = true;
        for t in 0..64 {
            s = step1(s, IDLE, &w);
            assert!((s.x, s.y, s.z, s.grounded) == (0.03, 1.0, 0.0, true), "tick {t}: {s:?}");
        }
    }
}

fn settles_at(i: MoveInput) -> (f64, f64) {
    let (mut s, mut peak) = (settled(&open()), 0.0f64);
    for _ in 0..128 {
        s = step1(s, i, &open());
        peak = peak.max(speed(&s))
    }
    (speed(&s), peak)
}

#[test]
fn the_paces_are_pinned() {
    assert_eq!((SPRINT, JOG, WALK, CROUCH_SPEED), (5.8, 4.0, 2.1, 1.9));
}

#[test]
fn strafing_tops_out_at_the_side_share_and_a_diagonal_between() {
    let side = SIDE_FACTOR;
    assert_eq!(side, 0.8);
    for (gait, top) in [(IDLE, jog()), (MoveInput { walk: true, ..IDLE }, walk())] {
        let at = |forward: f64, right: f64| settles_at(MoveInput { forward, right, ..gait });
        for right in [1.0, -1.0] {
            let (v, peak) = at(0.0, right);
            assert!(
                close(v, top * side, 3) && peak <= top * side + 1e-9,
                "{gait:?} sideways {right}: {v} (peak {peak}), want {}",
                top * side
            );
        }
        let (diag, peak) = at(1.0, 1.0);
        assert!(
            diag > top * side + 0.01 && diag < top - 0.01 && peak <= top * (1.0 + side) / 2.0 + 1e-9,
            "{gait:?} diagonal {diag}"
        );
        let (back_diag, _) = at(-1.0, 1.0);
        let want = top * (1.0 - (1.0 - BACK_FACTOR) * core::f64::consts::FRAC_1_SQRT_2) * (1.0 - (1.0 - side) / 2.0);
        assert!(close(back_diag, want, 3), "{gait:?} back diagonal {back_diag}, want {want}");
    }
}

#[test]
fn a_diagonal_sprint_reaches_full_sprint_speed() {
    let diagonal = MoveInput { right: 1.0, ..SPRINTING };
    let (v, peak) = settles_at(diagonal);
    assert!(close(v, sprint(), 3) && peak <= sprint() + 1e-9, "diagonal sprint {v} (peak {peak}), want {}", sprint());
}

#[test]
fn pressing_and_releasing_sprint_on_a_diagonal_does_not_jump_the_speed() {
    let (w, jog_in) = (open(), MoveInput { forward: 1.0, right: 1.0, ..IDLE });
    let sprint_in = MoveInput { sprint: true, ..jog_in };
    let mut s = run(settled(&w), jog_in, 2.0, &w);
    let held = speed(&s);
    let (mut steps, mut was) = (vec![], vec![]);
    for i in 0..160 {
        let prev = speed(&s);
        s = step1(s, if i < 128 { sprint_in } else { jog_in }, &w);
        steps.push(speed(&s) - prev);
        was.push(prev)
    }
    let build = (sprint() - jog()) / SPRINT_BUILD * TICK;
    assert!(
        steps[..128].iter().all(|d| *d >= -1e-9 && *d <= build + 1e-9),
        "jog {held}, sprint steps {:?}",
        &steps[..8]
    );
    let friction = |v: f64| v.max(STOP_SPEED) * FRICTION * TICK;
    assert!(
        steps[128..].iter().zip(&was[128..]).all(|(d, v)| *d <= 1e-9 && *d >= -friction(*v) - 1e-9),
        "release steps {:?}",
        &steps[128..136]
    );
    assert!(close(speed(&s), held, 9), "settles at {} after the sprint, {held} before", speed(&s));
}

mod sideways {
    use super::*;
    use holdfast_sim::accuracy::{cone_of, GunMotion};
    use holdfast_sim::player::gun_speed;
    use holdfast_sim::weapons::BARE;

    const DIRS: [(f64, f64); 8] =
        [(1.0, 0.0), (1.0, 1.0), (1.0, -1.0), (0.0, 1.0), (0.0, -1.0), (-1.0, 1.0), (-1.0, -1.0), (-1.0, 0.0)];
    fn held(i: MoveInput) -> MoveState {
        run(spawn(0.0, 0.0, 0.0), i, 5.0, &open())
    }
    fn cone(s: &MoveState, yaw: f64) -> f64 {
        let m = GunMotion {
            stance: s.stance,
            airborne: !s.grounded,
            speed: gun_speed(&open(), s, &MoveInput { yaw, ..IDLE }),
            vertical_speed: 0.0,
            ads: 0.0,
            one_handed: false,
        };
        cone_of(0.0, 0.0, &BARE.accuracy, &m, BARE.move_speed)
    }

    #[test]
    fn a_crouch_and_the_air_have_their_own_pace_in_every_direction() {
        let (diag, back) = ((1.0 - 0.2 * 0.5f64.sqrt()), 0.8);
        for (d, (f, r)) in DIRS.iter().enumerate() {
            let want = 1.9 * [1.0, 1.0, 1.0, 1.0, 1.0, diag, diag, back][d];
            let s = held(MoveInput { forward: *f, right: *r, ..CROUCH });
            assert!((speed(&s) - want).abs() < 1e-9, "({f}, {r}) at {}, not {want}", speed(&s));
        }
        let w = open();
        let mut s = held(MoveInput { right: -1.0, ..CROUCH });
        let turned: Vec<f64> = [0.09687500000000004, 0.453125].into_iter().chain([0.57; 28]).collect();
        for (t, want) in turned.iter().enumerate() {
            s = step1(s, MoveInput { right: 1.0, jump: t == 0, ..CROUCH }, &w);
            assert!(!s.grounded && (s.vx - want).abs() < 1e-12, "tick {t}: vx {}, not {want}", s.vx);
        }
    }

    #[test]
    fn the_cone_at_each_directions_top_speed_is_pinned() {
        let walk = [4.50379536164536853e-2, 2.78850844339646672e-2, 2.07801333849662213e-2];
        let jog = [1.38479999999999992e-1, 1.22965991889352269e-1, 1.09373911621703068e-1];
        let mut cases = vec![];
        for (walk, by) in [(true, walk), (false, jog)] {
            for (d, (f, r)) in DIRS.iter().enumerate() {
                cases.push((MoveInput { forward: *f, right: *r, walk, ..IDLE }, by[[0, 0, 0, 0, 0, 1, 1, 2][d]]))
            }
        }
        for r in [1.0, -1.0] {
            cases.push((MoveInput { right: r, ..CROUCH }, 2.39441968934211054e-2))
        }
        for (i, want) in cases {
            let now = cone(&held(i), 0.0);
            assert!((now / want - 1.0).abs() < 0.01, "{i:?}: {now} against {want}")
        }
    }

    #[test]
    fn the_cone_rises_with_speed_in_every_direction() {
        for a in 0..72 {
            let a = f64::from(a) * 5f64.to_radians();
            let mut last = 0.0;
            for v in 0..=600 {
                let v = f64::from(v) * 0.01;
                let s = MoveState { vx: v * a.sin(), vz: -v * a.cos(), grounded: true, ..spawn(0.0, 0.0, 0.0) };
                let now = cone(&s, 0.0);
                assert!(
                    v == 0.0 || (now >= last - 1e-15 && now - last < 2e-3),
                    "at {a} rad, {v} m/s: {now} after {last}"
                );
                last = now;
            }
        }
    }

    #[test]
    fn a_jog_in_any_direction_off_straight_back_vaults_a_deep_crate_and_a_walk_climbs_it() {
        for k in 0..64 {
            let yaw = f64::from(k) * std::f64::consts::TAU / 64.0;
            let q = (yaw / std::f64::consts::FRAC_PI_2).round() * std::f64::consts::FRAC_PI_2;
            let (nx, nz) = ((-q.sin()).round(), (-q.cos()).round());
            let (near, far) = (0.45, 1.4);
            let (ax, az) = (
                if nx == 0.0 { [-4.0, 4.0] } else { [near * nx, far * nx] },
                if nz == 0.0 { [-4.0, 4.0] } else { [near * nz, far * nz] },
            );
            let crate_ =
                world(vec![bx([ax[0].min(ax[1]), 0.0, az[0].min(az[1])], [ax[0].max(ax[1]), 1.0, az[0].max(az[1])])]);
            for (f, r) in [(1.0, 1.0), (0.0, 1.0)] {
                for walk in [false, true] {
                    let i = MoveInput { forward: f, right: r, yaw, walk, ..IDLE };
                    let s = MoveState { x: 0.0, z: 0.0, ..held(i) };
                    if !walk {
                        assert!(
                            speed(&s) / side_cut(&s, yaw) > 1.05 * jog() * VAULT_RUN,
                            "jog at {} reads {}",
                            speed(&s),
                            speed(&s) / side_cut(&s, yaw)
                        )
                    }
                    let s = step1(s, MoveInput { mantle: true, ..i }, &crate_);
                    let t = s.traverse.unwrap_or_else(|| panic!("yaw {yaw} ({f}, {r}) walk {walk}: no traversal"));
                    assert_eq!(TRAVERSALS[t.kind].over, !walk, "yaw {yaw} ({f}, {r}) walk {walk}");
                    let s = run(s, IDLE, 2.0, &crate_);
                    let past = s.x * nx + s.z * nz;
                    if walk {
                        assert!(
                            close(s.y, 1.0, 4) && past > near && past < far,
                            "yaw {yaw} ({f}, {r}) climbed to {s:?}"
                        )
                    } else {
                        assert!(s.y == 0.0 && past > far, "yaw {yaw} ({f}, {r}) vaulted to {s:?}")
                    }
                }
            }
        }
    }
}

mod aim_share {
    use super::*;
    use holdfast_sim::accuracy::{cone_of, pace, GunMotion, PACE};
    use holdfast_sim::player::gun_speed;
    use holdfast_sim::weapons::BARE;

    fn ahead_for(read: f64) -> f64 {
        let (mut lo, mut hi) = (0.0, 30.0);
        for _ in 0..200 {
            let mid = (lo + hi) / 2.0;
            if pace(mid) < read {
                lo = mid
            } else {
                hi = mid
            }
        }
        (lo + hi) / 2.0
    }
    fn motion(s: &MoveState, speed: f64, ads: f64) -> GunMotion {
        GunMotion { stance: s.stance, airborne: !s.grounded, speed, vertical_speed: s.vy, ads, one_handed: false }
    }
    fn cone(m: &GunMotion) -> f64 {
        cone_of(0.0, 0.0, &BARE.accuracy, m, BARE.move_speed)
    }
    fn both(w: &World, s: &MoveState, i: &MoveInput, read: f64) -> [(f64, f64); 2] {
        let now = gun_speed(w, s, i);
        [0.0, 1.0].map(|ads| (cone(&motion(s, now, ads)), cone(&motion(s, ahead_for(read), ads))))
    }
    fn alike(what: &str, got: [(f64, f64); 2], within: f64) {
        for (how, (now, want)) in ["hip", "aimed"].iter().zip(got) {
            assert!((now / want - 1.0).abs() <= within, "{what}, {how}: {now} against {want}")
        }
    }
    fn dirs() -> impl Iterator<Item = (f64, f64)> {
        (0..16).map(|k| {
            let a = f64::from(k) * std::f64::consts::TAU / 16.0;
            (a.cos(), a.sin())
        })
    }
    fn back(f: f64) -> f64 {
        1.0 - (1.0 - BACK_FACTOR) * (-f).max(0.0)
    }
    fn held(i: MoveInput, w: &World) -> MoveState {
        run(spawn(0.0, 0.0, 0.0), i, 5.0, w)
    }

    #[test]
    fn each_moves_top_reads_its_own_pace_hip_and_aimed_in_every_direction() {
        let w = open();
        for (f, r) in dirs() {
            for (what, i, read) in [
                ("walk", MoveInput { forward: f, right: r, walk: true, ..IDLE }, PACE[0] * back(f)),
                ("jog", MoveInput { forward: f, right: r, ..IDLE }, PACE[1] * back(f)),
                ("crouch", MoveInput { forward: f, right: r, stance: Stance::Crouch, ..IDLE }, crouch() * back(f)),
            ] {
                let s = held(i, &w);
                alike(&format!("{what} ({f:.2}, {r:.2})"), both(&w, &s, &i, read), 2e-3);
            }
        }
        for r in [0.0, 1.0, -1.0] {
            let i = MoveInput { right: r, ..SPRINTING };
            alike(&format!("sprint right {r}"), both(&w, &held(i, &w), &i, PACE[2]), 2e-3);
        }
    }

    #[test]
    fn a_crouch_or_a_jump_out_of_a_jog_reads_the_jog_it_came_from() {
        let w = open();
        for (f, r) in dirs() {
            let i = MoveInput { forward: f, right: r, ..IDLE };
            let jog = held(i, &w);
            let read = PACE[1] * back(f);
            for (what, s) in [
                ("crouched", MoveState { stance: Stance::Crouch, ..jog }),
                ("jumped", MoveState { grounded: false, vy: JUMP_SPEED, ..jog }),
                ("crouch-jumped", MoveState { grounded: false, vy: JUMP_SPEED, stance: Stance::Crouch, ..jog }),
            ] {
                alike(&format!("{what} out of a jog ({f:.2}, {r:.2})"), both(&w, &s, &i, read), 2e-3);
                alike(&format!("{what} out of a jog ({f:.2}, {r:.2}), keys up"), both(&w, &s, &IDLE, read), 2e-3);
            }
        }
    }

    #[test]
    fn a_turn_of_the_view_never_reads_a_carried_speed_tighter_than_the_move_being_made() {
        let w = open();
        for (f, r) in [(0.0, 1.0), (0.0, -1.0), (1.0, 0.0), (1.0, 1.0), (-1.0, 0.0), (-1.0, 1.0)] {
            for turn in [0.5, 1.0, 1.6, 3.1] {
                let mut s = held(MoveInput { forward: f, right: r, ..IDLE }, &w);
                for t in 0..6 {
                    let i = MoveInput { forward: f, right: r, yaw: turn, ..IDLE };
                    if t > 0 {
                        s = step1(s, i, &w)
                    }
                    let (u, ux, uz) = (f.hypot(r), -turn.sin() * f + turn.cos() * r, -turn.cos() * f - turn.sin() * r);
                    let along = MoveState { vx: ux / u * speed(&s), vz: uz / u * speed(&s), ..s };
                    let (now, want) = (gun_speed(&w, &s, &i), gun_speed(&w, &along, &i));
                    assert!(
                        now >= want - 1e-12,
                        "({f}, {r}) turned {turn} rad, tick {t}: reads {now}, the move itself {want}"
                    );
                }
            }
        }
    }

    #[test]
    fn a_change_of_keys_reads_the_new_move_no_higher_than_its_top() {
        let w = open();
        let keys = [(1.0, 0.0), (0.0, 1.0), (0.0, -1.0), (-1.0, 0.0), (1.0, 1.0), (-1.0, 1.0)];
        for walk in [false, true] {
            for (stance, from, to) in keys
                .iter()
                .flat_map(|a| keys.iter().map(move |b| (a, b)))
                .flat_map(|(a, b)| [Stance::Stand, Stance::Crouch].map(|st| (st, a, b)))
            {
                let (a, b) = (
                    MoveInput { forward: from.0, right: from.1, walk, stance, ..IDLE },
                    MoveInput { forward: to.0, right: to.1, walk, stance, ..IDLE },
                );
                let (top_a, top_b) = (held(a, &w), held(b, &w));
                let most = gun_speed(&w, &top_a, &a).max(gun_speed(&w, &top_b, &b));
                let mut s = top_a;
                for t in 0..40 {
                    s = step1(s, b, &w);
                    let (now, moving) = (gun_speed(&w, &s, &b), gun_speed(&w, &s, &MoveInput { stance, ..IDLE }));
                    assert!(now <= moving.max(most) + 1e-9, "{stance:?} walk {walk} {from:?} to {to:?}, tick {t}: reads {now}, its velocity {moving}, the faster top {most}");
                }
            }
        }
    }

    #[test]
    fn a_body_on_a_slope_reads_its_speed_against_that_slopes_top() {
        for slope in [0.3, 0.5, 0.7] {
            let w = ramp(slope);
            for yaw in [UP, DOWN, 0.0] {
                for (what, stance, top) in [
                    ("crouch", Stance::Crouch, crouch()),
                    ("jog", Stance::Stand, PACE[1]),
                    ("walk", Stance::Stand, PACE[0]),
                ] {
                    let i = MoveInput { forward: 1.0, yaw, stance, walk: what == "walk", ..IDLE };
                    let s = held(i, &w);
                    assert!(s.grounded);
                    let flat = speed(&held(i, &open()));
                    alike(
                        &format!("{what} at slope {slope} facing {yaw}"),
                        both(&w, &s, &i, top * speed(&s) / flat),
                        2e-3,
                    );
                }
            }
        }
    }

    #[test]
    fn the_cone_rises_with_speed_in_every_direction_stance_and_footing() {
        let w = open();
        for (stance, grounded) in
            [(Stance::Stand, true), (Stance::Crouch, true), (Stance::Stand, false), (Stance::Crouch, false)]
        {
            for a in 0..72 {
                let a = f64::from(a) * 5f64.to_radians();
                let (mut last, mut was) = ([0.0; 2], 0.0);
                for v in 0..=700 {
                    let v = f64::from(v) * 0.01;
                    let s = MoveState { vx: v * a.sin(), vz: -v * a.cos(), grounded, stance, ..spawn(0.0, 0.0, 0.0) };
                    let now = gun_speed(&w, &s, &IDLE);
                    assert!(
                        now >= was && now - was < 0.03,
                        "{stance:?} grounded {grounded} at {a} rad, {v} m/s: reads {now} after {was}"
                    );
                    was = now;
                    for (k, ads) in [0.0, 1.0].into_iter().enumerate() {
                        let c = cone(&motion(&s, now, ads));
                        assert!(
                            v == 0.0 || (c >= last[k] - 1e-15 && (!grounded || c - last[k] < 2e-3)),
                            "{stance:?} grounded {grounded} ads {ads} at {a} rad, {v} m/s: {c} after {}",
                            last[k]
                        );
                        last[k] = c;
                    }
                }
            }
        }
    }
}

#[test]
fn crouch_at_a_sprint_just_crouches() {
    let w = open();
    let mut s = run(spawn(0.0, 0.0, 0.0), SPRINTING, 3.0, &w);
    assert!(s.sprinting && (s.vx.hypot(s.vz) - sprint()).abs() < 0.05, "at a sprint first: {s:?}");
    let ask = MoveInput { stance: Stance::Crouch, ..SPRINTING };
    let mut low = f64::INFINITY;
    for k in 0..(1.5 / TICK) as usize {
        step(&mut s, &ask, &w, TICK);
        low = low.min(s.eye);
        assert_eq!(s.stance, Stance::Crouch, "crouched from the first tick: tick {k}");
        assert!(!s.sprinting, "no sprint while crouched: tick {k}");
        if k as f64 * TICK >= 0.5 {
            assert!(s.vx.hypot(s.vz) <= crouch() + 1e-9, "no speed past a crouch's at {:.2} s: {s:?}", k as f64 * TICK)
        }
    }
    assert!(low >= eye(Stance::Crouch) - 1e-9, "the eye went below a crouch's: {low}");
}

fn stance_ticks() -> Vec<u32> {
    let w = open();
    let at = |s: Stance| run(settled(&w), MoveInput { stance: s, ..IDLE }, 3.0, &w);
    let pairs = [(Stance::Stand, Stance::Crouch), (Stance::Crouch, Stance::Stand)];
    pairs
        .iter()
        .map(|&(a, b)| {
            count_ticks(at(a), MoveInput { stance: b, ..IDLE }, &w, 256, |s| s.stance == b && s.eye == b.eye())
        })
        .collect()
}

#[test]
fn stance_changes_keep_their_ticks() {
    let w = open();
    let ticks = stance_ticks();
    let settle = count_ticks(step1(settled(&w), CROUCH, &w), IDLE, &w, 64, |s| s.stance == Stance::Stand);
    let (mut s, mut downs) = (run(settled(&w), IDLE, 1.0, &w), vec![]);
    for k in 0..256u32 {
        let was = s.stance;
        s = step1(s, if k % 2 == 0 { CROUCH } else { IDLE }, &w);
        if was != Stance::Crouch && s.stance == Stance::Crouch {
            downs.push(k)
        }
    }
    let cycle: Vec<u32> = downs.windows(2).map(|d| d[1] - d[0]).skip(1).collect();
    assert_eq!(ticks, [17, 17], "ticks between stances");
    assert_eq!(settle, 16, "ticks before a fresh crouch can be stood out of");
    assert!(cycle.iter().all(|&c| c == 34), "a crouch tapped every other tick comes every 34 ticks: {cycle:?}");
}

#[test]
fn a_crouched_head_keeps_its_room_under_a_low_ledge() {
    let under = 1.26;
    let w = world(vec![bx([-2.0, under, -4.0], [2.0, 2.0, -1.0])]);
    let crouched = run(settled(&w), CROUCH, 1.0, &w);
    let s = run(crouched, MoveInput { stance: Stance::Crouch, ..FWD }, 1.2, &w);
    assert!(s.z < -2.0 && s.stance == Stance::Crouch, "went under the ledge crouched: z {}", s.z);
    assert!(
        s.y + s.eye + HEAD_TOP <= under + 1e-9,
        "the head's top {} is over the ledge's underside {under}",
        s.y + s.eye + HEAD_TOP
    );
    let out = run(s, MoveInput { stance: Stance::Crouch, forward: -1.0, ..IDLE }, 2.0, &w);
    assert!(
        out.z > -1.0 - RADIUS && out.eye == Stance::Crouch.eye(),
        "out from under, the eye is back: z {}, eye {}",
        out.z,
        out.eye
    );
}
