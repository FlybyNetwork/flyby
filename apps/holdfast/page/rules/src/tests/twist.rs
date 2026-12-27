use holdfast_sim::body_state::{BodyState, QUARTER, STEP_TICKS};
use holdfast_sim::gait::Gait;
use holdfast_sim::hitbox::{body, BodyPose, Shape, MAX_TWIST, SHAPES};
use holdfast_sim::movement::{spawn, step, MoveInput, MoveState, Stance, World, TICK};
use holdfast_sim::twist::angle;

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
fn open() -> World {
    World { floor: 0.0, ..Default::default() }
}
fn stood() -> MoveState {
    MoveState { grounded: true, ..spawn(0.0, 0.0, 0.0) }
}
fn shapes(p: &BodyPose) -> [Shape; SHAPES] {
    body(p, &open()).shapes
}
fn mid(s: &Shape) -> [f64; 3] {
    [0, 1, 2].map(|k| (s.cap.a[k] + s.cap.b[k]) / 2.0)
}
fn apart(a: [f64; 3], b: [f64; 3]) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}
fn planted(facing: f64) -> BodyState {
    BodyState { facing, step: 0, ticks: 0.0 }
}

#[test]
fn only_a_body_standing_still_with_its_hips_off_its_view_is_moved() {
    let (w, run) = (open(), MoveState { vz: -4.0, ..stood() });
    let running = (0..32).fold(Gait::default(), |g, _| g.step(&w, &run, 0.0, TICK));
    for yaw in [0.0, 2.0, -3.1] {
        for pitch in [-1.2, 0.0, 0.7] {
            let p = BodyPose { pitch, ..BodyPose::of(&stood(), yaw) };
            assert_eq!(shapes(&BodyPose { hips: BodyState::square(yaw), ..p }), shapes(&p), "square at {yaw}");
            for hips in
                [planted(holdfast_sim::player::wrap_yaw(yaw + 1.0)), BodyState { facing: yaw, step: 1, ticks: 12.0 }]
            {
                assert_ne!(shapes(&BodyPose { hips, ..p }), shapes(&p), "standing");
                for q in [
                    BodyPose { eye: Stance::Crouch.eye(), ..p },
                    BodyPose { swim: [1.0, 0.0], ..p },
                    BodyPose { climb: Some((4, 0.5)), ..p },
                    BodyPose { gait: running, ..p },
                ] {
                    assert_eq!(shapes(&BodyPose { hips, ..q }), shapes(&q), "{q:?}");
                }
            }
        }
    }
}

#[test]
fn the_legs_turn_with_the_hips_and_the_head_goes_with_the_back() {
    for a in [-1.0, -0.4, 0.5, 1.0f64] {
        let p = BodyPose { ..BodyPose::of(&stood(), 0.0) };
        let (was, now) = (shapes(&p), shapes(&BodyPose { hips: planted(a), ..p }));
        let turned = shapes(&BodyPose { yaw: a, ..p });
        for i in 8..SHAPES {
            assert!(apart(mid(&now[i]), mid(&turned[i])) < 1e-9, "leg {i} at {a}")
        }
        let head = apart(mid(&now[0]), mid(&was[0]));
        assert!(if a.abs() == 1.0 { head > 0.13 && head < 0.21 } else { head < 0.09 }, "head {head} at {a}");
        for i in 0..SHAPES {
            assert_eq!(now[i].cap.r, was[i].cap.r)
        }
    }
}

#[test]
fn a_twist_and_a_turn_step_move_the_body_without_a_jump() {
    let far = |a: &[Shape; SHAPES], b: &[Shape; SHAPES]| {
        (0..SHAPES).map(|i| apart(a[i].cap.a, b[i].cap.a).max(apart(a[i].cap.b, b[i].cap.b))).fold(0.0, f64::max)
    };

    for pitch in [-1.4, -0.4, 0.0, 0.9] {
        let p = BodyPose { pitch, ..BodyPose::of(&stood(), 0.0) };
        let at = |hips: BodyState| shapes(&BodyPose { hips, ..p });
        let mut last = at(planted(-MAX_TWIST));
        for k in 1..=460 {
            let now = at(planted(-MAX_TWIST + k as f64 * 0.005));
            assert!(far(&last, &now) < 0.01, "angle {k}");
            last = now
        }
        for way in [1, -1] {
            let from = -way as f64;
            let step = |t: f64| BodyState { facing: from, step: way, ticks: t };
            let (a, b) = (at(planted(from)), at(step(0.0)));
            assert!(
                apart(mid(&a[0]), mid(&b[0])) < 0.03 && far(&a, &b) < 0.06,
                "{way} pitch {pitch} as it begins: head {}, most {}",
                apart(mid(&a[0]), mid(&b[0])),
                far(&a, &b)
            );
            let mut last = at(step(0.0));
            for k in 1..=116 {
                let now = at(step(k as f64 / 4.0));
                assert!(
                    far(&last, &now) < 0.05,
                    "{way} pitch {pitch} at {} ticks: {}",
                    k as f64 / 4.0,
                    far(&last, &now)
                );
                last = now;
            }
            let after = at(planted(from + way as f64 * QUARTER));
            assert!(
                apart(mid(&last[0]), mid(&after[0])) < 0.04,
                "the head as it ends: {}",
                apart(mid(&last[0]), mid(&after[0]))
            );
            assert!((angle(&step(STEP_TICKS), 0.0) - (from + way as f64 * QUARTER)).abs() < 0.05);
        }
    }
}

#[test]
fn starting_and_stopping_with_planted_hips_is_no_jump() {
    let (w, mut s, mut hips, mut gait) = (open(), stood(), BodyState::square(0.0), Gait::default());
    let (mut last, mut most, mut steps, mut twisted) = (None::<[f64; 3]>, [(0.0f64, 0); 2], 0, 0.0f64);
    for t in 0..4000usize {
        let k = t / 37;
        let yaw = holdfast_sim::player::wrap_yaw((t as f64 / 64.0 * 1.3).sin() * 2.2);
        let (forward, right) =
            [(0.0, 0.0), (0.0, 0.0), (1.0, 0.0), (0.0, 0.0), (0.0, 1.0), (0.0, 0.0), (0.0, 0.0), (-1.0, 0.0)][k % 8];
        step(&mut s, &MoveInput { forward, right, yaw, ..IDLE }, &w, TICK);
        let stepping = hips.step != 0;
        hips = hips.next(yaw, &s, TICK);
        let broken = stepping && hips.step == 0 && s.vx.hypot(s.vz) > 0.3;
        gait = gait.step(&w, &s, yaw, TICK);
        steps += (hips.step != 0) as usize;
        twisted = twisted.max(hips.hips(yaw).abs());
        let m = mid(&shapes(&BodyPose { hips, gait, ..BodyPose::of(&s, yaw) })[0]);
        let (x, z, sy, cy) = (m[0] - s.x, m[2] - s.z, yaw.sin(), yaw.cos());
        let head = [cy * x - sy * z, m[1] - s.y, -sy * x - cy * z];
        if let Some(l) = last {
            let (d, m) = (apart(l, head), &mut most[broken as usize]);
            if d > m.0 {
                *m = (d, t)
            }
        }
        last = Some(head);
    }
    println!("the head goes at most {most:?} m in a tick (whole, as a step is broken off); {steps} ticks of turn steps, hips up to {twisted:.2} rad off");
    assert!(steps > 200 && twisted > 1.0, "the run turns too little");
    assert!(most[0].0 < 0.09 && most[1].0 < 0.13, "{most:?}");
}
