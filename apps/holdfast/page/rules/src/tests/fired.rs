use holdfast_sim::ballistics::fired_strike;
use holdfast_sim::damage::HitZone::{self, *};
use holdfast_sim::hitbox::{body, first_strike, Body, BodyPose};
use holdfast_sim::movement::{
    Stance::{self, *},
    World,
};
use holdfast_sim::player::shot_direction;

const FAR: f64 = 5.0;

fn open() -> World {
    World { boxes: vec![], floor: 0.0, terrain: None, ..Default::default() }
}
fn other(st: Stance, x: f64, z: f64, yaw: f64, aim: f64) -> Body {
    raised(st, x, 0.0, z, yaw, aim)
}
fn raised(st: Stance, x: f64, y: f64, z: f64, yaw: f64, aim: f64) -> Body {
    body(
        &BodyPose {
            x,
            y,
            z,
            eye: st.eye(),
            yaw: yaw.to_radians(),
            aim,
            pitch: 0.0,
            swim: [0.0; 2],
            climb: None,
            gait: Default::default(),
            hips: holdfast_sim::body_state::BodyState::UNSEEN,
        },
        &open(),
    )
}
fn ahead(eye: [f64; 3], pitch: f64) -> [f64; 3] {
    let d = shot_direction(0.0, pitch, (0.0, 0.0));
    [0, 1, 2].map(|i| eye[i] + d[i] * FAR)
}
fn off(p: [f64; 3], a: [f64; 3], b: [f64; 3]) -> f64 {
    let s = |u: [f64; 3], v: [f64; 3]| [0, 1, 2].map(|i| u[i] - v[i]);
    let dot = |u: [f64; 3], v: [f64; 3]| u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    let (ab, ap) = (s(b, a), s(p, a));
    let l = dot(ab, ab);
    let k = if l > 0.0 { (dot(ap, ab) / l).clamp(0.0, 1.0) } else { 0.0 };
    let q = s(ap, ab.map(|v| v * k));
    dot(q, q).sqrt()
}
fn clear(b: &Body, eye: [f64; 3]) -> f64 {
    b.shapes.iter().map(|s| off(eye, s.cap.a, s.cap.b) - s.cap.r).fold(f64::MAX, f64::min)
}
fn fired(b: Body, st: Stance, pitch: f64) -> Option<(HitZone, f64)> {
    let eye = [0.0, st.eye(), 0.0];
    fired_strike(&[Some(b)], None, &open(), eye, ahead(eye, pitch)).map(|s| (s.zone, s.t * FAR))
}

#[test]
fn a_body_overlapped_from_in_front_takes_no_round_on_its_head_or_the_arms_it_holds_out() {
    for (st, places) in [
        (Stand, [(0.0, 0.15), (0.0, 0.2), (-0.05, 0.15)]),
        (Crouch, [(0.0, 0.12), (-0.03, 0.15), (-0.03, 0.09)]),
        (Crouch, [(0.03, 0.15), (0.03, 0.09), (-0.06, 0.12)]),
    ] {
        for (x, z) in places {
            for down in [0.0, 5.0, 10.0, 20.0, 30.0, 45.0] {
                let b = other(st, x, z, 0.0, 1.0);
                assert!(clear(&b, [0.0, st.eye(), 0.0]) < 0.0, "{st:?} {x} {z} is not overlapped");
                assert_eq!(fired(b, st, -f64::to_radians(down)), None, "{st:?} mate at {x} {z}, {down} degrees down");
            }
        }
    }
}

#[test]
fn an_enemy_overlapped_from_in_front_with_its_feet_just_ahead_is_struck() {
    for z in [-0.05, -0.1, -0.15, -0.2] {
        assert_eq!(fired(other(Stand, 0.0, z, 180.0, 1.0), Stand, 0.0).map(|h| h.0), Some(Head), "feet at {z}")
    }
}

#[test]
fn an_eye_clear_of_a_body_strikes_it_as_any_round_does_and_one_in_it_only_when_it_is_ahead() {
    let (mut arms, mut lost, mut passed, mut struck) = (0, 0, 0, 0);
    let w = open();
    for me in [Stand, Crouch] {
        for st in [Stand, Crouch] {
            let eye = [0.0, me.eye(), 0.0];
            for (i, j, k) in (-10..=10).flat_map(|i| (-10..=10).flat_map(move |j| (0..12).map(move |k| (i, j, k)))) {
                let b = other(st, i as f64 * 0.1, j as f64 * 0.1, k as f64 * 30.0, 1.0);
                let (out, bodies) = (clear(&b, eye), [Some(b)]);
                for pitch in [-0.6, -0.3, -0.15, 0.0, 0.1] {
                    let to = ahead(eye, pitch);
                    let (plain, got) =
                        (first_strike(&bodies, None, &w, eye, to), fired_strike(&bodies, None, &w, eye, to));
                    if out > 0.0 {
                        if plain.is_some_and(|s| s.zone == Arm) {
                            arms += 1
                        }
                        if got != plain {
                            lost += 1
                        }
                        continue;
                    }
                    let z = |n: usize| (b.shapes[n].cap.a[2] + b.shapes[n].cap.b[2]) / 2.0;
                    if (0..4).all(|n| z(n) > 0.0) {
                        passed += 1;
                        assert_eq!(got, None, "{me:?} in {st:?} behind, {i} {j} {k}, {pitch}")
                    }
                    if (0..4).all(|n| z(n) < 0.0) {
                        struck += 1;
                        assert_eq!(got, plain, "{me:?} in {st:?} ahead, {i} {j} {k}, {pitch}")
                    }
                }
            }
        }
    }
    assert_eq!(lost, 0, "of {arms} arms struck from outside");
    assert!(arms > 1000 && passed > 100 && struck > 100, "{arms} {passed} {struck}");
}

fn through(b: &Body, eye: [f64; 3], d: [f64; 3]) -> (f64, f64) {
    let within = |m: f64| {
        let p = [0, 1, 2].map(|i| eye[i] + d[i] * m);
        b.shapes[..4].iter().any(|s| off(p, s.cap.a, s.cap.b) < s.cap.r)
    };
    let steps: Vec<f64> = (0..300).map(|i| (i as f64 + 0.5) * 0.005).filter(|m| within(*m)).collect();
    (steps.len() as f64 * 0.005, steps.last().map_or(0.0, |m| m + 0.0025))
}

#[test]
fn a_round_from_inside_a_body_strikes_it_with_a_torso_ahead_and_passes_it_when_it_is_behind() {
    let (mut struck, mut lost, mut passed, mut caught) = (0, vec![], 0, vec![]);
    let w = open();
    for me in [Stand, Crouch] {
        for st in [Stand, Crouch] {
            for y in [-0.6, -0.3, 0.0, 0.3, 0.6] {
                let eye = [0.0, me.eye(), 0.0];
                for (i, j, k) in (-10..=10).flat_map(|i| (-10..=10).flat_map(move |j| (0..16).map(move |k| (i, j, k))))
                {
                    let b = raised(st, i as f64 * 0.1, y, j as f64 * 0.1, k as f64 * 22.5, 1.0);
                    let inside = clear(&b, eye) <= 0.0;
                    for up in [-80.0, -60.0, -45.0, -30.0, -15.0, -5.0, 0.0, 6.0, 15.0, 30.0, 45.0] {
                        let (to, d) =
                            (ahead(eye, f64::to_radians(up)), shot_direction(0.0, f64::to_radians(up), (0.0, 0.0)));
                        let (plain, got) =
                            (first_strike(&[Some(b)], None, &w, eye, to), fired_strike(&[Some(b)], None, &w, eye, to));
                        let case = || format!("{me:?} in {st:?} at {i} {j}, {y} up, facing {k}, pitch {up}");
                        if !inside {
                            assert_eq!(got, plain, "clear of it: {}", case());
                            continue;
                        }
                        let (torso, leaves) = through(&b, eye, d);
                        let behind = (0..4).all(|n| b.shapes[n].cap.a[2] + b.shapes[n].cap.b[2] > 0.0);
                        if torso > 0.355 {
                            struck += 1;
                            if got != plain {
                                lost.push(case())
                            }
                        } else if behind && leaves < 0.345 {
                            passed += 1;
                            if got.is_some() {
                                caught.push(case())
                            }
                        }
                    }
                }
            }
        }
    }
    assert!(struck > 4_400 && passed > 5_000, "{struck} {passed}");
    assert!(
        lost.is_empty() && caught.is_empty(),
        "{} of {struck} into it lost: {:?}; {} of {passed} out of it struck: {:?}",
        lost.len(),
        &lost[..lost.len().min(5)],
        caught.len(),
        &caught[..caught.len().min(5)]
    );
}
