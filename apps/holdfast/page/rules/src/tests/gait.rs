use holdfast_sim::gait::{Gait, STILL};
use holdfast_sim::hitbox::{body, BodyPose, Shape, SHAPES};
use holdfast_sim::movement::{spawn, step, MoveInput, MoveState, Stance, World, TICK};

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
fn shapes(s: &MoveState, yaw: f64, pitch: f64, gait: Gait) -> [Shape; SHAPES] {
    body(&BodyPose { pitch, gait, ..BodyPose::of(s, yaw) }, &open()).shapes
}
fn mid(s: &Shape) -> [f64; 3] {
    [0, 1, 2].map(|k| (s.cap.a[k] + s.cap.b[k]) / 2.0)
}
fn apart(a: [f64; 3], b: [f64; 3]) -> f64 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}
fn head(s: &MoveState, yaw: f64, pitch: f64, gait: Gait) -> [f64; 3] {
    let m = mid(&shapes(s, yaw, pitch, gait)[0]);
    [m[0] - s.x, m[1] - s.y, m[2] - s.z]
}

fn busy(mut each: impl FnMut(&MoveState, &MoveInput)) {
    let (w, mut s) = (open(), spawn(0.0, 0.0, 0.0));
    for t in 0..2560usize {
        let (k, d) = (t / 23, core::f64::consts::FRAC_1_SQRT_2);
        let (forward, right) = [
            (1.0, 0.0),
            (d, d),
            (0.0, 0.0),
            (0.0, 1.0),
            (-1.0, 0.0),
            (1.0, 0.0),
            (d, -d),
            (0.0, -1.0),
            (0.0, 0.0),
            (-d, d),
            (1.0, 0.0),
        ][k % 11];
        let input = MoveInput {
            forward,
            right,
            sprint: k % 3 != 0,
            walk: k % 7 == 5,
            stance: if (t / 61) % 4 == 3 { Stance::Crouch } else { Stance::Stand },
            ..IDLE
        };
        step(&mut s, &input, &w, TICK);
        each(&s, &input);
    }
}

#[test]
fn a_body_that_starts_stops_and_turns_is_carried_without_a_jump() {
    let (w, mut g, mut last, mut most, mut strides) =
        (open(), Gait::default(), None::<[f64; 3]>, 0.0f64, std::collections::BTreeSet::new());
    let mut far = 0.0f64;
    busy(|s, _| {
        g = g.step(&w, s, 0.0, TICK);
        strides.insert(g.stride());
        let still = head(s, 0.0, 0.0, Gait::default());
        let by = {
            let h = head(s, 0.0, 0.0, g);
            [h[0] - still[0], h[1] - still[1], h[2] - still[2]]
        };
        far = far.max(apart(by, [0.0; 3]));
        if let Some(l) = last {
            most = most.max(apart(by, l))
        }
        last = Some(by);
    });
    println!(
        "the head is carried up to {far:.3} m, at most {most:.3} m more in a tick, over {} strides",
        strides.len()
    );
    assert!(strides.len() > 15 && far > 0.35, "the run covers too little");
    assert!(most < 0.09, "{most}");
}

#[test]
fn a_gait_is_the_same_however_its_time_is_cut() {
    let w = open();
    let (mut whole, mut cut, mut worst) = (Gait::default(), Gait::default(), 0.0f64);
    busy(|s, _| {
        whole = whole.step(&w, s, 0.0, TICK);
        for f in [0.25, 0.6, 0.15] {
            cut = cut.step(&w, s, 0.0, TICK * f)
        }
        worst = worst.max(apart(head(s, 0.0, 0.0, whole), head(s, 0.0, 0.0, cut)));
        assert_eq!(whole.stride(), cut.stride());
        assert_eq!(Gait::unpack(&whole.pack()), whole);
    });
    assert!(worst < 1e-9, "{worst}");
}

#[test]
fn bodies_not_going_on_their_feet_keep_the_still_shapes() {
    let w = open();
    let run = MoveState { vz: -6.3, sprinting: true, grounded: true, ..spawn(0.0, 0.0, 0.0) };
    let settle = |s: &MoveState| (0..64).fold(Gait::default(), |g, _| g.step(&w, s, 0.0, TICK));
    let running = settle(&run);
    assert_ne!(running.stride(), STILL);
    assert_ne!(shapes(&run, 0.0, 0.0, running), shapes(&run, 0.0, 0.0, Gait::default()), "a sprinter's are carried");
    let sea = World { sea: Some(3.0), ..open() };
    for (name, s, w) in [
        ("standing", spawn(0.0, 0.0, 0.0), &w),
        (
            "crouched",
            MoveState { stance: Stance::Crouch, eye: Stance::Crouch.eye(), vx: 0.2, ..spawn(0.0, 0.0, 0.0) },
            &w,
        ),
        ("airborne", MoveState { grounded: false, ..run }, &w),
        ("swimming", MoveState { swim_flat: 1.0, ..run }, &sea),
    ] {
        let g = (0..8).fold(running, |g, _| g.step(w, &s, 0.0, TICK));
        assert_eq!(g.stride(), STILL, "{name}");
        assert_eq!(shapes(&s, 0.0, 0.3, g), shapes(&s, 0.0, 0.3, Gait::default()), "{name}");
    }
    for p in [
        BodyPose { swim: [1.0, 0.0], ..BodyPose::of(&run, 0.0) },
        BodyPose { climb: Some((4, 0.5)), ..BodyPose::of(&run, 0.0) },
    ] {
        assert_eq!(body(&BodyPose { gait: running, ..p }, &w), body(&p, &w), "{p:?}");
    }
}

#[test]
fn a_body_strides_as_soon_as_it_lands() {
    let go = MoveInput { forward: 1.0, sprint: true, ..IDLE };
    let (w, mut s, mut gait) = (open(), spawn(0.0, 0.0, 0.0), Gait::default());
    let mut on = |input: MoveInput| {
        step(&mut s, &input, &w, TICK);
        gait = gait.step(&w, &s, 0.0, TICK);
        (s, gait)
    };
    for _ in 0..100 {
        on(go);
    }
    let mut landed = 0;
    for t in 0..80 {
        let (s, gait) = on(MoveInput { jump: t == 0, ..go });
        landed += (s.grounded && t > 5) as u32;
        if t > 5 {
            assert_eq!(gait.stride() != STILL, s.grounded, "tick {t}, {landed} since landing")
        }
    }
    assert!(landed > 20);
}
