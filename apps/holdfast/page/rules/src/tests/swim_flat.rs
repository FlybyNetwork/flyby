use holdfast_sim::damage::HitZone;
use holdfast_sim::hitbox::{body, first_strike, Body, BodyPose};
use holdfast_sim::movement::{float_at, spawn, step, swimming, under_water, MoveInput, MoveState, Stance, World, TICK};
use holdfast_sim::player::eye_point;

const SEA: f64 = -12.0;

fn sea() -> World {
    World { floor: -200.0, sea: Some(SEA), ..Default::default() }
}
fn input(forward: f64, right: f64, stance: Stance) -> MoveInput {
    MoveInput { forward, right, yaw: 0.0, jump: false, mantle: false, sprint: false, walk: false, stance }
}
fn floating(w: &World) -> MoveState {
    let mut s = spawn(0.0, float_at(w), 0.0);
    s.grounded = false;
    for _ in 0..64 {
        step(&mut s, &input(0.0, 0.0, Stance::Stand), w, TICK)
    }
    assert!(swimming(w, &s) && !under_water(w, &s));
    s
}
fn run(s: &mut MoveState, w: &World, i: MoveInput, ticks: usize) -> Vec<(MoveState, Body, [f64; 3])> {
    (0..ticks)
        .map(|_| {
            step(s, &i, w, TICK);
            (*s, body(&BodyPose::of(s, 0.0), w), eye_point(s, 0.0, w))
        })
        .collect()
}
fn mid(b: &Body, i: usize) -> [f64; 3] {
    let c = b.shapes[i].cap;
    [(c.a[0] + c.b[0]) / 2.0, (c.a[1] + c.b[1]) / 2.0, (c.a[2] + c.b[2]) / 2.0]
}
fn avg(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0, (a[2] + b[2]) / 2.0]
}
fn torso_rise(b: &Body) -> f64 {
    let (chest, shins) = (avg(mid(b, 1), mid(b, 2)), avg(mid(b, 9), mid(b, 11)));
    (chest[1] - shins[1]).atan2((chest[0] - shins[0]).hypot(chest[2] - shins[2])).to_degrees()
}

#[test]
fn a_swimmer_stroking_forward_at_the_surface_lies_face_down_with_its_eye_up_and_ahead_and_out_of_the_water() {
    let w = sea();
    let mut s = floating(&w);
    let (st, b, e) = *run(&mut s, &w, input(1.0, 0.0, Stance::Stand), 64).last().unwrap();
    assert!(swimming(&w, &st) && !under_water(&w, &st), "still at the surface, breathing");
    assert!(torso_rise(&b).abs() < 15.0, "the torso lies flat: {:.1} degrees", torso_rise(&b));
    assert!(
        mid(&b, 9)[2] - st.z > 0.8 && mid(&b, 0)[2] < st.z,
        "legs behind, head ahead: shin {:?} head {:?}",
        mid(&b, 9),
        mid(&b, 0)
    );
    assert!(
        st.z - e[2] > 0.05 && (e[0] - st.x).abs() < 1e-9,
        "the eye comes forward over the head: {e:?} feet {:?}",
        [st.x, st.z]
    );
    assert!(e[1] - SEA > 0.1, "the eye stays over the water: {:.3}", e[1] - SEA);
    let chest = avg(mid(&b, 1), mid(&b, 2));
    assert!((chest[1] - SEA).abs() < 0.2, "chest at the surface: {:.3}", chest[1] - SEA);
}

const DRAWN_EYE: [(&str, f64, f64, f64, f64); 4] = [
    ("level crawl", 1.0, 0.0, 1.476, 0.325),
    ("dive at -0.65", 1.0, -0.65, 1.355, 0.44),
    ("dive at -0.7", 1.0, -0.7, 1.342, 0.45),
    ("dive at -0.78", 1.0, -0.78, 1.349, 0.45),
];

#[test]
fn the_rules_eye_is_where_the_drawn_eye_is_level_and_diving_and_treading_keeps_the_standing_eye() {
    let w = sea();
    let feet = floating(&w);
    let rel = |b: &Body, e: [f64; 3]| {
        let h = mid(b, 0);
        [h[0] - e[0], h[1] - e[1], h[2] - e[2]]
    };
    let upright = rel(&body(&BodyPose { ..BodyPose::of(&feet, 0.0) }, &w), eye_point(&feet, 0.0, &w));
    for (case, flat, pitch, up, ahead) in DRAWN_EYE {
        let s = MoveState { swim_flat: flat, swim_pitch: pitch, ..feet };
        let e = eye_point(&s, 0.0, &w);
        let (eu, ea) = (e[1] - s.y, s.z - e[2]);
        assert!(
            (eu - up).abs() < 0.04 && (ea - ahead).abs() < 0.04,
            "{case}: rules eye {eu:.3} up {ea:.3} ahead, drawn {up} up {ahead} ahead"
        );
        assert_eq!(under_water(&w, &s), e[1] < SEA, "{case}: breath goes by the same eye");
        let head = rel(&body(&BodyPose::of(&s, 0.0), &w), e);
        assert!(
            (0..3).all(|i| (head[i] - upright[i]).abs() < 1e-9),
            "{case}: the head shape carried with the eye: {head:?}, upright {upright:?}"
        );
    }
    let e = eye_point(&feet, 0.0, &w);
    assert_eq!(e, [feet.x, feet.y + Stance::Stand.eye(), feet.z], "treading: the standing eye, as before");
}

#[test]
fn a_flat_swimmers_eye_stops_short_of_a_wall_it_swims_into() {
    let w = sea();
    let mut s = MoveState { swim_flat: 1.0, swim_pitch: -0.7, ..floating(&w) };
    let wall = World {
        boxes: vec![holdfast_sim::movement::Bx {
            min: [-5.0, SEA - 5.0, s.z - 2.0],
            max: [5.0, SEA + 5.0, s.z - 0.31],
        }],
        ..sea()
    };
    s.y = float_at(&wall);
    let e = eye_point(&s, 0.0, &wall);
    assert!(e[2] > s.z - 0.31 + 0.1, "the eye stays out of the wall: eye z {:.3}, wall face {:.3}", e[2], s.z - 0.31);
}

#[test]
fn a_swimmer_treading_water_stays_upright_and_one_that_stops_stroking_comes_back_upright() {
    let w = sea();
    for strokes in [0, 64] {
        let mut s = floating(&w);
        run(&mut s, &w, input(1.0, 0.0, Stance::Stand), strokes);
        for i in [input(0.0, 0.0, Stance::Stand), input(0.0, 1.0, Stance::Stand), input(-1.0, 0.0, Stance::Stand)] {
            let (st, b, e) = *run(&mut s, &w, i, 40).last().unwrap();
            assert!(
                torso_rise(&b) > 75.0,
                "after {strokes} strokes, input {i:?}: upright, {:.1} degrees",
                torso_rise(&b)
            );
            assert_eq!(e, [st.x, st.y + Stance::Stand.eye(), st.z], "the eye over the feet at standing height");
        }
    }
}

#[test]
fn the_body_and_eye_blend_between_treading_and_flat_over_a_fixed_time_with_no_jump() {
    let w = sea();
    let mut s = floating(&w);
    let start = (s, body(&BodyPose::of(&s, 0.0), &w), eye_point(&s, 0.0, &w));
    let mut ticks = vec![start];
    ticks.extend(run(&mut s, &w, input(1.0, 0.0, Stance::Stand), 64));
    let flat_at = ticks.iter().position(|t| torso_rise(&t.1).abs() < 15.0).expect("never lay flat");
    ticks.extend(run(&mut s, &w, input(0.0, 0.0, Stance::Stand), 64));
    let up_at = ticks.iter().skip(65).position(|t| torso_rise(&t.1) > 75.0).expect("never came back upright");
    for (way, n) in [("to flat", flat_at), ("to upright", up_at)] {
        assert!(n as f64 * TICK >= 0.25 && n as f64 * TICK <= 0.5, "{way} took {n} ticks");
    }
    let rel = |t: &(MoveState, Body, [f64; 3]), q: [f64; 3]| [q[0] - t.0.x, q[1] - t.0.y, q[2] - t.0.z];
    let gap = |a: [f64; 3], b: [f64; 3]| ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt();
    for k in 1..ticks.len() {
        let (a, b) = (&ticks[k - 1], &ticks[k]);
        for i in 0..a.1.shapes.len() {
            for (p, q) in [(a.1.shapes[i].cap.a, b.1.shapes[i].cap.a), (a.1.shapes[i].cap.b, b.1.shapes[i].cap.b)] {
                assert!(
                    gap(rel(a, p), rel(b, q)) < 0.1,
                    "tick {k} shape {i} jumped {:.3} m",
                    gap(rel(a, p), rel(b, q))
                );
            }
        }
        assert!(
            gap(rel(a, a.2), rel(b, b.2)) < 0.02,
            "tick {k}: the eye jumped {:.3} m",
            gap(rel(a, a.2), rel(b, b.2))
        );
    }
}

#[test]
fn a_diver_stroking_forward_lies_along_its_way_down_and_levels_as_it_surfaces() {
    let w = sea();
    let mut s = floating(&w);
    let down = run(&mut s, &w, input(1.0, 0.0, Stance::Crouch), 96);
    let (st, b, e) = *down.last().unwrap();
    assert!(under_water(&w, &st) && e[1] < SEA, "under: eye {:.2}", e[1] - SEA);
    assert!(torso_rise(&b) < -20.0 && torso_rise(&b) > -75.0, "head first and down: {:.1} degrees", torso_rise(&b));
    let up = run(&mut s, &w, MoveInput { jump: true, ..input(1.0, 0.0, Stance::Stand) }, 192);
    assert!(up.iter().any(|t| torso_rise(&t.1) > 10.0), "it climbed head up on the way");
    let (st, b, _) = *up.last().unwrap();
    assert!(
        !under_water(&w, &st) && torso_rise(&b).abs() < 15.0,
        "level at the surface: {:.1} degrees",
        torso_rise(&b)
    );
}

#[test]
fn a_divers_eye_is_under_the_water_exactly_when_the_rules_spend_its_breath() {
    let w = sea();
    let mut s = floating(&w);
    let mut ticks = run(&mut s, &w, input(1.0, 0.0, Stance::Stand), 64);
    ticks.extend(run(&mut s, &w, input(1.0, 0.0, Stance::Crouch), 48));
    ticks.extend(run(&mut s, &w, MoveInput { jump: true, ..input(1.0, 0.0, Stance::Stand) }, 160));
    let (mut under, mut near) = (0, 0);
    for (k, (st, _, e)) in ticks.iter().enumerate() {
        assert_eq!(
            e[1] < SEA,
            under_water(&w, st),
            "tick {k}: eye {:.3} over the sea, feet + eye {:.3}, pitch {:.2}",
            e[1] - SEA,
            st.y + st.eye - SEA,
            st.swim_pitch
        );
        under += (e[1] < SEA) as usize;
        near += ((e[1] - SEA).abs() < 0.1 && st.swim_pitch < -0.1) as usize;
    }
    assert!(under > 10 && near > 0, "under {under}, diving near the surface {near}");
}

#[test]
fn a_flat_swimmers_shapes_stay_where_the_drawn_body_lies_whatever_its_view_pitch() {
    let w = sea();
    let mut s = floating(&w);
    let (st, _, _) = *run(&mut s, &w, input(1.0, 0.0, Stance::Stand), 64).last().unwrap();
    assert_eq!(st.swim_flat, 1.0, "flat");
    let level = body(&BodyPose { pitch: 0.0, ..BodyPose::of(&st, 0.0) }, &w);
    for pitch in [1.2, -1.2, 0.5] {
        let b = body(&BodyPose { pitch, ..BodyPose::of(&st, 0.0) }, &w);
        for i in 0..b.shapes.len() {
            let (p, q) = (b.shapes[i].cap, level.shapes[i].cap);
            let gap = [p.a, p.b]
                .iter()
                .zip([q.a, q.b])
                .map(|(u, v)| ((u[0] - v[0]).powi(2) + (u[1] - v[1]).powi(2) + (u[2] - v[2]).powi(2)).sqrt())
                .fold(0.0, f64::max);
            assert!(gap < 1e-9, "view pitch {pitch}: shape {i} moved {gap:.3} m");
        }
    }
}

#[test]
fn a_flat_swimmer_that_comes_ashore_is_upright_with_its_eye_over_its_feet_on_the_tick_it_stops_swimming() {
    let w = sea();
    let mut s = floating(&w);
    let (st, _, _) = *run(&mut s, &w, input(1.0, 0.0, Stance::Crouch), 40).last().unwrap();
    assert!(st.swim_flat > 0.9 && st.swim_pitch < -0.1, "flat and diving first: {} {}", st.swim_flat, st.swim_pitch);
    let shore = World { floor: SEA - 0.2, ..w };
    (s.y, s.vy, s.grounded) = (SEA - 0.2, 0.0, true);
    let (st, b, e) = run(&mut s, &shore, input(1.0, 0.0, Stance::Stand), 1)[0];
    assert!(!swimming(&shore, &st), "ashore");
    assert_eq!((st.swim_flat, st.swim_pitch), (0.0, 0.0), "no posture left");
    assert_eq!(b, body(&BodyPose { swim: [0.0, 0.0], ..BodyPose::of(&st, 0.0) }, &shore), "the upright body");
    assert_eq!([e[0], e[2]], [st.x, st.z], "the eye over the feet");
}

#[test]
fn a_shot_strikes_the_flat_swimmer_where_its_body_lies_behind_the_feet() {
    let w = sea();
    let mut s = floating(&w);
    let (st, b, _) = *run(&mut s, &w, input(1.0, 0.0, Stance::Stand), 64).last().unwrap();
    let (x, z) = (st.x + 0.22, st.z + 0.62);
    let hit = first_strike(&[Some(b)], None, &w, [x, SEA + 3.0, z], [x, SEA - 3.0, z])
        .expect("the shot passed the lying body");
    assert!(matches!(hit.zone, HitZone::Stomach | HitZone::Leg | HitZone::Chest), "struck {:?}", hit.zone);
}

#[test]
fn a_treading_swimmers_hips_are_its_views() {
    let w = sea();
    let mut p = holdfast_sim::player::player_spawn(1.0, 0.0, float_at(&w), 0.0, false);
    p.mv = floating(&w);
    for t in 0..64 {
        p.yaw = holdfast_sim::player::wrap_yaw(4.0 * t as f64 * TICK);
        step(&mut p.mv, &MoveInput { yaw: p.yaw, ..input(0.0, 0.0, Stance::Stand) }, &w, TICK);
        holdfast_sim::player::step_shown(&mut p, &w);
        assert_eq!((p.mv.swim_flat, p.hips), (0.0, holdfast_sim::body_state::BodyState::square(p.yaw)), "tick {t}");
    }
}
