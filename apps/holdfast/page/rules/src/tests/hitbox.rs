use holdfast_sim::ballistics::trace_capsule;
use holdfast_sim::damage::HitZone;
use holdfast_sim::hitbox::*;
use holdfast_sim::movement::{ground_at, spawn, step, Bx, Capsule, MoveInput, MoveState, Stance, World, RADIUS, TICK};
use holdfast_sim::player::{eye_point, LEAN_PIVOT};
use holdfast_sim::terrain::{Grid, TerrainSpec};

const PI: f64 = core::f64::consts::PI;

fn open() -> World {
    World { boxes: vec![], floor: 0.0, terrain: None, ..Default::default() }
}
fn walled(boxes: Vec<Bx>) -> World {
    World { boxes, floor: 0.0, terrain: None, ..Default::default() }
}
fn pose(x: f64, z: f64, stance: Stance, yaw: f64) -> BodyPose {
    BodyPose {
        x,
        y: 0.0,
        z,
        eye: stance.eye(),
        yaw,
        aim: 0.0,
        pitch: 0.0,
        swim: [0.0; 2],
        climb: None,
        gait: Default::default(),
        hips: holdfast_sim::body_state::BodyState::UNSEEN,
    }
}
fn at(p: BodyPose) -> Vec<Option<Body>> {
    vec![Some(body(&p, &open()))]
}
fn zone(bodies: &[Option<Body>], a: [f64; 3], b: [f64; 3]) -> Option<HitZone> {
    first_strike(bodies, None, &open(), a, b).map(|s| s.zone)
}
fn front(b: &[Option<Body>], y: f64, off: f64) -> Option<HitZone> {
    zone(b, [off, y, -5.0], [off, y, 5.0])
}
fn side(b: &[Option<Body>], y: f64, off: f64) -> Option<HitZone> {
    zone(b, [-5.0, y, off], [5.0, y, off])
}
fn top_of(b: &[Option<Body>], i: usize) -> f64 {
    let h = b[0].unwrap().shapes[i].cap;
    h.a[1].max(h.b[1]) + h.r
}
fn head_top(b: &[Option<Body>]) -> f64 {
    top_of(b, 0)
}
fn mid(c: Capsule) -> [f64; 3] {
    [(c.a[0] + c.b[0]) / 2.0, (c.a[1] + c.b[1]) / 2.0, (c.a[2] + c.b[2]) / 2.0]
}
use HitZone::*;

fn zones_seen(b: &[Option<Body>], along: usize) -> Vec<HitZone> {
    let mut seen = vec![];
    for i in -60..=60 {
        for j in 0..=100 {
            let (u, v) = (i as f64 * 0.02, j as f64 * 0.02);
            let (a, c) = match along {
                0 => ([-5.0, v, u], [5.0, v, u]),
                _ => ([u, v, -5.0], [u, v, 5.0]),
            };
            if let Some(z) = zone(b, a, c) {
                if !seen.contains(&z) {
                    seen.push(z)
                }
            }
        }
    }
    seen
}

#[test]
fn every_stance_is_hit_in_each_zone_from_the_front_and_the_side() {
    for stance in [Stance::Stand, Stance::Crouch] {
        let b = at(pose(0.0, 0.0, stance, 0.0));
        for along in [2, 0] {
            let seen = zones_seen(&b, along);
            for z in [Head, Chest, Stomach, Arm, Leg] {
                assert!(seen.contains(&z), "{stance:?} along axis {along}: {z:?} never struck ({seen:?})")
            }
        }
    }
}

#[test]
fn no_shot_scores_head_but_through_the_drawn_head() {
    for stance in [Stance::Stand, Stance::Crouch] {
        for (aim, pitch) in [(0.0, 0.0), (1.0, 0.0), (0.0, 1.2), (1.0, -1.2), (1.0, 1.5)] {
            let b = at(BodyPose { aim, pitch, ..pose(0.0, 0.0, stance, 0.0) });
            let head = b[0].unwrap().shapes[0].cap;
            let mut bad = vec![];
            for i in -40..=40 {
                for j in 0..=200 {
                    let (u, y) = (i as f64 * 0.02, j as f64 * 0.01);
                    for (a, c) in [([u, y, -5.0], [u, y, 5.0]), ([-5.0, y, u], [5.0, y, u])] {
                        if zone(&b, a, c) == Some(Head) && trace_capsule(&head, a, c).is_none() {
                            bad.push((a, c))
                        }
                    }
                }
            }
            assert!(
                bad.is_empty(),
                "{stance:?} aim {aim} pitch {pitch}: {} lines score Head outside the drawn head, first {:?}",
                bad.len(),
                bad.first()
            );
        }
    }
}

const DRAWN_HEADS: [(Stance, f64, f64, [f64; 3]); 28] = [
    (Stance::Stand, 0.0, 0.0, [-0.006, 1.576, -0.043]),
    (Stance::Crouch, 0.0, 0.0, [-0.019, 1.169, 0.089]),
    (Stance::Stand, 0.0, 30.0, [-0.011, 1.615, -0.181]),
    (Stance::Stand, 0.0, 60.0, [-0.014, 1.625, -0.208]),
    (Stance::Stand, 0.0, 85.0, [-0.013, 1.576, -0.235]),
    (Stance::Stand, 0.0, -30.0, [-0.006, 1.562, -0.011]),
    (Stance::Stand, 0.0, -60.0, [-0.010, 1.492, 0.093]),
    (Stance::Stand, 0.0, -85.0, [-0.005, 1.422, 0.158]),
    (Stance::Crouch, 0.0, 30.0, [-0.012, 1.197, -0.017]),
    (Stance::Crouch, 0.0, 60.0, [-0.013, 1.258, -0.327]),
    (Stance::Crouch, 0.0, 85.0, [-0.015, 1.244, -0.512]),
    (Stance::Crouch, 0.0, -30.0, [-0.018, 1.149, 0.113]),
    (Stance::Crouch, 0.0, -60.0, [-0.024, 1.156, 0.022]),
    (Stance::Crouch, 0.0, -85.0, [-0.024, 1.123, 0.006]),
    (Stance::Stand, 1.0, 0.0, [0.001, 1.524, 0.065]),
    (Stance::Stand, 1.0, 30.0, [-0.007, 1.587, -0.102]),
    (Stance::Stand, 1.0, 60.0, [-0.012, 1.593, -0.191]),
    (Stance::Stand, 1.0, 85.0, [-0.011, 1.552, -0.247]),
    (Stance::Stand, 1.0, -30.0, [0.003, 1.508, 0.093]),
    (Stance::Stand, 1.0, -60.0, [-0.006, 1.462, 0.136]),
    (Stance::Stand, 1.0, -85.0, [-0.005, 1.422, 0.158]),
    (Stance::Crouch, 1.0, 0.0, [-0.011, 1.152, 0.112]),
    (Stance::Crouch, 1.0, 30.0, [-0.012, 1.197, -0.017]),
    (Stance::Crouch, 1.0, 60.0, [-0.013, 1.258, -0.327]),
    (Stance::Crouch, 1.0, 85.0, [-0.015, 1.244, -0.512]),
    (Stance::Crouch, 1.0, -30.0, [-0.018, 1.149, 0.113]),
    (Stance::Crouch, 1.0, -60.0, [-0.024, 1.156, 0.022]),
    (Stance::Crouch, 1.0, -85.0, [-0.024, 1.123, 0.006]),
];

#[test]
fn the_head_follows_the_view_pitch_to_within_3_cm_of_the_drawn_head_and_the_body_tops_the_eye() {
    for (stance, aim, deg, [x, y, z]) in DRAWN_HEADS {
        let c =
            mid(body(&BodyPose { aim, pitch: deg * PI / 180.0, ..pose(0.0, 0.0, stance, 0.0) }, &open()).shapes[0].cap);
        let off = ((c[0] - x).powi(2) + (c[1] - y).powi(2) + (-c[2] - z).powi(2)).sqrt();
        assert!(off < 0.03, "{stance:?} aim {aim} at {deg}°: the hit head is {off} m off the drawn head");
    }
    for stance in [Stance::Stand, Stance::Crouch] {
        for aim in [0.0, 1.0] {
            for d in -90..=90 {
                let shapes =
                    body(&BodyPose { aim, pitch: d as f64 * PI / 180.0, ..pose(0.0, 0.0, stance, 0.0) }, &open())
                        .shapes;
                let top = shapes.iter().fold(f64::MIN, |m, h| m.max(h.cap.a[1].max(h.cap.b[1]) + h.cap.r));
                assert!(
                    top >= stance.eye() - 0.01,
                    "{stance:?} aim {aim} at {d}°: the body tops out at {top}, under the eye"
                );
            }
        }
    }
}

#[test]
fn no_part_shrinks_half_way_between_two_neighbouring_sets_of_shapes() {
    const PITCH: [f64; 7] = [-85.0, -60.0, -30.0, 0.0, 30.0, 60.0, 85.0];
    let long = |c: Capsule| (0..3).map(|i| (c.a[i] - c.b[i]).powi(2)).sum::<f64>().sqrt();
    let mut pairs = vec![];

    for stance in [Stance::Stand, Stance::Crouch] {
        for aim in [0.0, 1.0] {
            for (n, deg) in PITCH.into_iter().enumerate() {
                let p = BodyPose { aim, pitch: deg * PI / 180.0, ..pose(0.0, 0.0, stance, 0.0) };
                if let Some(next) = PITCH.get(n + 1) {
                    pairs.push((p, BodyPose { pitch: next * PI / 180.0, ..p }))
                }
                if aim == 0.0 {
                    pairs.push((p, BodyPose { aim: 1.0, ..p }))
                }
                if stance == Stance::Stand {
                    pairs.push((p, BodyPose { eye: Stance::Crouch.eye(), ..p }))
                }
                if deg == 0.0 {
                    pairs.push((p, BodyPose { swim: [1.0, 0.0], ..p }))
                }
            }
        }
    }

    for (kind, n) in [(3, 15), (4, 15), (5, 30)] {
        for k in 0..n {
            let at =
                |k: usize| BodyPose { climb: Some((kind, k as f64 / n as f64)), ..pose(0.0, 0.0, Stance::Stand, 0.0) };
            pairs.push((at(k), at(k + 1)));
        }
    }
    let mut holes = vec![];
    for (p, q) in &pairs {
        let m = |a: f64, b: f64| (a + b) / 2.0;
        let half = BodyPose {
            eye: m(p.eye, q.eye),
            aim: m(p.aim, q.aim),
            pitch: m(p.pitch, q.pitch),
            swim: [m(p.swim[0], q.swim[0]), 0.0],
            climb: p.climb.zip(q.climb).map(|(a, b)| (a.0, m(a.1, b.1))),
            ..*p
        };
        let [a, b, c] = [p, q, &half].map(|p| body(p, &open()).shapes);
        for i in 0..SHAPES {
            let (least, now) = (long(a[i].cap).min(long(b[i].cap)), long(c[i].cap));
            if now < least * 0.5 {
                holes.push(format!("shape {i} is {now:.3} m long between two of {least:.3} m or more: {p:?} to {q:?}"))
            }
        }
    }
    assert!(
        holes.is_empty(),
        "{} of {} blends lose a part: {:#?}",
        holes.len(),
        pairs.len() * SHAPES,
        &holes[..holes.len().min(12)]
    );
}

#[test]
fn a_shot_between_the_legs_and_one_over_a_crouched_head_miss() {
    let stand = at(pose(0.0, 0.0, Stance::Stand, 0.0));
    let crouch = at(pose(0.0, 0.0, Stance::Crouch, 0.0));
    for y in [0.1, 0.25, 0.4, 0.6] {
        assert_eq!(front(&stand, y, 0.03), None, "standing, between the legs at {y}")
    }
    let (top, head) = (top_of(&crouch, 0), crouch[0].unwrap().shapes[0].cap.a);
    assert!((top - 1.375).abs() < 0.005, "the crouched drawn head tops out at {top}");
    assert_eq!(front(&crouch, head[1], head[0]), Some(Head), "through the drawn head's middle, well over the eye");
    assert_eq!(front(&crouch, top - 0.01, head[0]), Some(Head));
    assert_eq!(front(&crouch, top + 0.01, head[0]), None);
    assert_eq!(side(&crouch, top + 0.01, head[2]), None);
    assert_eq!(front(&stand, Stance::Stand.height() + 0.001, 0.0), None);
    assert!(head_top(&stand) <= Stance::Stand.height());
    assert_eq!(front(&stand, head_top(&stand) - 0.01, stand[0].unwrap().shapes[0].cap.a[0]), Some(Head));
}

#[test]
fn from_the_side_no_height_of_an_upright_body_passes_through_it() {
    for stance in [Stance::Stand, Stance::Crouch] {
        let b = at(pose(0.0, 0.0, stance, 0.0));
        let top = head_top(&b);
        let mut y = 0.005;
        while y < top - 0.005 {
            assert!(
                (-60..=90).any(|k| side(&b, y, f64::from(k) * 0.01).is_some()),
                "{stance:?}: a side shot at {y} passes through at every depth"
            );
            y += 0.01
        }
    }
}

#[test]
fn a_standing_body_stands_behind_its_feet() {
    let b = at(pose(0.0, 0.0, Stance::Stand, 0.0));
    let z = b[0].unwrap().shapes[3].cap.a[2];
    assert!((z - 0.28).abs() < 0.005, "the stomach's middle is {z} m behind the feet");
    for y in [0.75, 0.8, 0.85, 0.88] {
        assert_eq!(side(&b, y, 0.0), None, "through the feet's spot at {y}");
        assert!(side(&b, y, z).is_some(), "through the stomach's depth at {y}");
    }
}

fn aimed() -> BodyPose {
    BodyPose { aim: 1.0, ..pose(0.0, 0.0, Stance::Stand, 0.0) }
}
/// The arm an aiming body holds out farthest, and a thin wall it reaches past.
fn wall_past_the_hand() -> (Capsule, f64, f64) {
    let shapes = body(&aimed(), &open()).shapes;
    let reach = |c: &Capsule| c.b[2] - c.r;
    let hand = shapes[4..8].iter().map(|s| s.cap).min_by(|a, b| reach(a).total_cmp(&reach(b))).unwrap();
    (hand, (reach(&hand) - 0.3) / 2.0, -0.3)
}

fn standing_at_thin_wall() -> (Vec<Option<Body>>, World, f64, f64) {
    let (hand, far, near) = wall_past_the_hand();
    let w = walled(vec![Bx { min: [-3.0, 0.0, far], max: [3.0, 3.0, near] }]);
    (vec![Some(body(&aimed(), &w))], w, hand.b[1], (far + hand.b[2] - hand.r) / 2.0)
}

#[test]
fn a_standing_players_hands_through_a_thin_wall_are_struck_only_from_their_own_side() {
    let (bodies, w, y, z) = standing_at_thin_wall();
    assert_eq!(zone(&bodies, [-5.0, y, z], [5.0, y, z]), Some(Arm), "the hands do reach past the wall");
    assert_eq!(first_strike(&bodies, None, &w, [-5.0, y, z], [5.0, y, z]), None, "struck from beyond the wall");
    assert_eq!(
        first_strike(&bodies, None, &w, [-5.0, y, -0.2], [5.0, y, -0.2]).map(|s| s.zone),
        Some(Arm),
        "from their own side"
    );
}

#[test]
fn a_refused_part_does_not_hide_one_further_along() {
    let (bodies, w, y, _) = standing_at_thin_wall();
    let struck = |world: &World, a, b| first_strike(&bodies, None, world, a, b).map(|s| s.zone);
    let (a, b) = (-30..=30)
        .flat_map(|i| (-10..=20).map(move |j| (i as f64 * 0.01, y + j as f64 * 0.01)))
        .map(|(x, y)| ([x, y, -3.0], [x, y, 3.0]))
        .find(|&(a, b)| struck(&open(), a, b) == Some(Arm) && struck(&w, a, b) == Some(Chest))
        .expect("no shot through a refused arm reaches the chest");
    let s = first_strike(&bodies, None, &w, a, b).unwrap();
    assert_eq!((s.body, s.zone), (0, Chest));
}

#[test]
fn a_segment_of_no_length_strikes_nothing_even_inside_a_body() {
    let b = at(pose(0.0, 0.0, Stance::Stand, 0.0));
    let p = mid(b[0].unwrap().shapes[1].cap);
    assert!(zone(&b, p, [p[0], p[1], p[2] - 1.0]).is_some());
    assert_eq!(zone(&b, p, p), None);
}

#[test]
fn a_tie_at_the_start_goes_to_the_earlier_body_then_the_earlier_shape() {
    let p = pose(0.0, 0.0, Stance::Stand, 0.0);
    let bodies = vec![Some(body(&p, &open())), Some(body(&p, &open()))];
    let a = mid(bodies[0].unwrap().shapes[1].cap);
    let s = first_strike(&bodies, None, &open(), a, [5.0, a[1], a[2]]).unwrap();
    assert_eq!((s.t, s.body, s.zone), (0.0, 0, Chest));
}

#[test]
fn of_two_bodies_in_line_the_nearer_is_struck_whatever_their_order() {
    let (near, far) = (
        Some(body(&pose(0.0, -3.0, Stance::Stand, 0.0), &open())),
        Some(body(&pose(0.0, -6.0, Stance::Stand, PI), &open())),
    );
    let c = near.unwrap().shapes[3].cap.a;
    let (a, b) = ([c[0], c[1], 0.0], [c[0], c[1], -10.0]);
    assert_eq!(first_strike(&[near, far], None, &open(), a, b).unwrap().body, 0);
    assert_eq!(first_strike(&[far, near], None, &open(), a, b).unwrap().body, 1);
    let s = first_strike(&[far, near], None, &open(), a, b).unwrap();
    assert!(s.point[2] > -3.0 && s.point[2] < -2.3 && (s.t - s.point[2] / -10.0).abs() < 1e-12, "{s:?}");
    assert!(s.normal[2] > 0.99, "the normal faces back at the shooter");
    assert_eq!(first_strike(&[far, None], None, &open(), a, b).unwrap().body, 0);
    assert_eq!(first_strike(&[far, near], Some(1), &open(), a, b).unwrap().body, 0);
}

#[test]
fn a_body_behind_the_start_of_the_segment_is_not_struck() {
    let b = at(pose(0.0, 3.0, Stance::Stand, 0.0));
    assert_eq!(zone(&b, [0.0, 1.3, 0.0], [0.0, 1.3, -10.0]), None, "behind the shooter");
    let b = at(pose(0.0, -3.0, Stance::Stand, 0.0));
    assert_eq!(zone(&b, [0.0, 1.3, -5.0], [0.0, 1.3, -15.0]), None, "passed before the segment starts");
    let front = first_strike(&b, None, &open(), [0.0, 1.3, -1.0], [0.0, 1.3, -10.0]).unwrap().point[2];
    assert_eq!(zone(&b, [0.0, 1.3, -1.0], [0.0, 1.3, front + 0.01]), None, "short of it");
}

#[test]
fn the_shooters_own_body_is_left_out_and_a_shot_from_inside_one_strikes_it_at_once() {
    let p = pose(0.0, 0.0, Stance::Stand, 0.0);
    let bodies = [Some(body(&p, &open())), Some(body(&pose(0.0, -8.0, Stance::Stand, PI), &open()))];
    let e = bodies[0].unwrap().shapes[0].cap.a;
    let s = first_strike(&bodies, None, &open(), e, [0.0, e[1], -20.0]).unwrap();
    assert_eq!((s.body, s.t, s.zone), (0, 0.0, Head));
    assert_eq!(
        first_strike(&bodies, Some(0), &open(), e, [0.0, e[1], -20.0]).map(|s| (s.body, s.zone)),
        Some((1, Head))
    );
}

#[test]
fn a_fast_bullet_does_not_pass_through_a_body_between_ticks() {
    let b = at(pose(0.0, -23.0, Stance::Stand, 0.0));
    let step = holdfast_sim::ballistics::ROUND.speed * TICK;
    let mut z = 0.0;
    let mut struck = 0;
    while z > -40.0 {
        if zone(&b, [0.0, 1.3, z], [0.0, 1.3, z - step]).is_some() {
            struck += 1
        }
        z -= step
    }
    assert_eq!(struck, 1);
}

#[test]
fn the_shapes_move_smoothly_as_the_eye_drops_through_every_stance() {
    let mut last: Option<[Shape; SHAPES]> = None;
    let mut eye = Stance::Stand.eye();
    let mut most: f64 = 0.0;
    while eye >= Stance::Crouch.eye() {
        let s = body(
            &BodyPose {
                x: 0.0,
                y: 0.0,
                z: 0.0,
                eye,
                yaw: 0.7,
                aim: 0.0,
                pitch: 0.0,
                swim: [0.0; 2],
                climb: None,
                gait: Default::default(),
                hips: holdfast_sim::body_state::BodyState::UNSEEN,
            },
            &open(),
        )
        .shapes;
        if let Some(l) = last {
            for (a, b) in l.iter().zip(&s) {
                for (p, q) in [(a.cap.a, b.cap.a), (a.cap.b, b.cap.b)] {
                    most = most.max(((p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2) + (p[2] - q[2]).powi(2)).sqrt())
                }
            }
        }
        last = Some(s);
        eye -= 0.01;
    }
    assert!(most < 0.03, "a point jumped {most} m for 1 cm of eye");
}

fn sloped(gx: f64, gz: f64, boxes: Vec<Bx>) -> World {
    let (lo, span) = (-500.0, 1000.0);
    let a = (gx + gz) * lo;
    let grid = Grid::new(lo, lo, span, 2, 2, vec![a, a + gx * span, a + gz * span, a + (gx + gz) * span]);
    let terrain = TerrainSpec {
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
    };
    World { boxes, floor: 0.0, terrain: Some(terrain), ..Default::default() }
}

fn largest_jump(w: &World, x: f64, z: f64) -> f64 {
    let (mut last, mut most, mut eye): (Option<[Shape; SHAPES]>, f64, f64) = (None, 0.0, Stance::Stand.eye());
    while eye >= Stance::Crouch.eye() {
        let s = body(
            &BodyPose {
                x,
                y: ground_at(w, x, z),
                z,
                eye,
                yaw: 0.7,
                aim: 0.0,
                pitch: 0.0,
                swim: [0.0; 2],
                climb: None,
                gait: Default::default(),
                hips: holdfast_sim::body_state::BodyState::UNSEEN,
            },
            w,
        )
        .shapes;
        if let Some(l) = last {
            for (a, b) in l.iter().zip(&s) {
                for (p, q) in [(a.cap.a, b.cap.a), (a.cap.b, b.cap.b)] {
                    most = most.max(((p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2) + (p[2] - q[2]).powi(2)).sqrt())
                }
            }
        }
        last = Some(s);
        eye -= 0.01;
    }
    most
}

#[test]
fn on_a_slope_the_shapes_move_smoothly_as_the_eye_drops() {
    let w = sloped(0.3, -0.2, vec![]);
    assert!(land_up(
        &BodyPose {
            x: 2.0,
            y: ground_at(&w, 2.0, 3.0),
            z: 3.0,
            eye: 0.3,
            yaw: 0.0,
            aim: 0.0,
            pitch: 0.0,
            swim: [0.0; 2],
            climb: None,
            gait: Default::default(),
            hips: holdfast_sim::body_state::BodyState::UNSEEN
        },
        &w
    )
    .is_some());
    let most = largest_jump(&w, 2.0, 3.0);
    assert!(most < 0.03, "a point jumped {most} m for 1 cm of eye");
}

#[test]
fn the_core_runs_from_the_feet_by_the_pivot_to_the_eye_with_a_branch_to_the_chest_cut_short_by_a_wall() {
    for stance in [Stance::Stand, Stance::Crouch] {
        let b = body(&pose(0.0, 0.0, stance, 0.0), &open());
        assert_eq!(b.core[0], [0.0, 0.0, 0.0], "{stance:?}: from the feet");
        assert_eq!(b.core[1], [0.0, (stance.eye() - LEAN_PIVOT).max(0.0), 0.0], "{stance:?}: by the pivot");
        assert_eq!(
            b.core[2],
            eye_point(&MoveState { eye: stance.eye(), ..spawn(0.0, 0.0, 0.0) }, 0.0, &open()),
            "{stance:?}: to the eye"
        );
        assert_eq!(b.core[3], chest_centre(&b), "{stance:?}: in the open the branch reaches the chest's middle");
        let (s, (a, c)) = (mid(b.shapes[3].cap), (b.core[0], b.core[3]));
        let (ac, asv) = ([c[0] - a[0], c[1] - a[1], c[2] - a[2]], [s[0] - a[0], s[1] - a[1], s[2] - a[2]]);
        let t = ((ac[0] * asv[0] + ac[1] * asv[1] + ac[2] * asv[2]) / (ac[0] * ac[0] + ac[1] * ac[1] + ac[2] * ac[2]))
            .clamp(0.0, 1.0);
        let off = ((0..3).map(|k| (asv[k] - ac[k] * t).powi(2)).sum::<f64>()).sqrt();
        assert!(off < b.shapes[3].cap.r, "{stance:?}: the stomach is {off} m off the core");
    }
    let w = walled(vec![Bx { min: [-3.0, 0.0, 0.1], max: [3.0, 3.0, 0.5] }]);
    let b = body(&pose(0.0, 0.0, Stance::Crouch, 0.0), &w);
    assert!(chest_centre(&b)[2] > 0.1, "the drawn chest's middle is in the wall: {:?}", chest_centre(&b));
    assert!(b.core[3][2] < 0.1 && b.core[3][2] > 0.08, "the branch ends before the wall: {:?}", b.core[3]);
}

#[test]
fn a_forearm_straddling_a_window_jamb_is_struck_through_the_opening() {
    let (arm, far, near) = wall_past_the_hand();
    let u = ((far + near) / 2.0 - arm.a[2]) / (arm.b[2] - arm.a[2]);
    let (x, y) = (arm.a[0] + (arm.b[0] - arm.a[0]) * u + 0.02, arm.a[1] + (arm.b[1] - arm.a[1]) * u);
    let w = walled(vec![
        Bx { min: [-3.0, 0.0, far], max: [-0.6, 3.0, near] },
        Bx { min: [x - 0.055, 0.0, far], max: [x - 0.005, 3.0, near] },
        Bx { min: [0.7, 0.0, far], max: [3.0, 3.0, near] },
    ]);
    let bodies = vec![Some(body(&aimed(), &w))];
    let (a, b) = ([x, y, -5.0], [x, y, 5.0]);
    let open_strike = first_strike(&bodies, None, &open(), a, b).unwrap();
    assert_eq!(open_strike.zone, Arm);
    assert!(open_strike.point[2] < far, "entered beyond the wall: {:?}", open_strike.point);
    assert_eq!(first_strike(&bodies, None, &w, a, b).map(|s| (s.zone, s.t)), Some((Arm, open_strike.t)));
}

#[test]
fn a_pose_with_a_value_that_is_not_finite_is_no_body() {
    let far = Some(body(&pose(0.0, -8.0, Stance::Stand, 0.0), &open()));
    let p = pose(0.0, -3.0, Stance::Stand, 0.0);
    let (nan, inf) = (f64::NAN, f64::INFINITY);
    for bad in [
        BodyPose { x: nan, ..p },
        BodyPose { y: inf, ..p },
        BodyPose { z: -inf, ..p },
        BodyPose { eye: nan, ..p },
        BodyPose { yaw: inf, ..p },
    ] {
        let list = [Some(body(&bad, &open())), far];
        assert_eq!(
            first_strike(&list, None, &open(), [0.0, 1.3, 0.0], [0.0, 1.3, -10.0]).map(|s| s.body),
            Some(1),
            "{bad:?}"
        );
        assert_eq!(first_strike(&list[..1], None, &open(), [0.0, 1.3, -3.0], [1.0, 1.3, -3.0]), None, "{bad:?}");
    }
}

fn into_box(c: [f64; 3], r: f64, b: &Bx) -> f64 {
    let d: f64 = (0..3)
        .map(|i| {
            let q = c[i].clamp(b.min[i], b.max[i]);
            (c[i] - q).powi(2)
        })
        .sum::<f64>()
        .sqrt();
    r - d
}

fn pose_holds(name: &str, mut s: MoveState, input: MoveInput, ticks: usize, w: &World) -> MoveState {
    for t in 0..ticks {
        step(&mut s, &input, w, TICK);
        let e = eye_point(&s, input.yaw, w);
        let shapes = body(&BodyPose::of(&s, input.yaw), w).shapes;
        let top = shapes.iter().fold(f64::MIN, |m, h| m.max(h.cap.a[1].max(h.cap.b[1]) + h.cap.r));
        assert!(top >= e[1], "{name}, tick {t}: the body tops out at {top}, under the shot origin at {} ({s:?})", e[1]);
        for b in &w.boxes {
            for head in [shapes[0].cap] {
                let deep = into_box(head.a, head.r, b).max(into_box(head.b, head.r, b));
                assert!(
                    deep < 1e-6,
                    "{name}, tick {t}: the hit head is {deep} m into {b:?}, eye at {}, feet at {} {} ({:?})",
                    s.eye,
                    s.y,
                    s.z,
                    s.stance
                );
            }
        }
    }
    s
}

const WATCH_SPEED: f64 = 14.0;
const WATCH_JOLT: f64 = 9.0;

fn still(stance: Stance) -> MoveInput {
    MoveInput { forward: 0.0, right: 0.0, yaw: 0.0, jump: false, mantle: false, sprint: false, walk: false, stance }
}

#[test]
fn the_shot_origin_stays_in_the_hit_head_through_every_stance_change() {
    let w = open();
    for from in [Stance::Stand, Stance::Crouch] {
        for to in [Stance::Stand, Stance::Crouch] {
            if from == to {
                continue;
            }
            let s = pose_holds("settling", spawn(0.0, 0.0, 0.0), still(from), 128, &w);
            let s = pose_holds(&format!("{from:?} to {to:?}"), s, MoveInput { forward: 1.0, ..still(to) }, 128, &w);
            assert_eq!(s.stance, to, "{from:?} to {to:?}");
        }
    }
}

#[test]
fn dropping_stance_toward_a_low_ceiling_keeps_the_eye_under_it() {
    for (from, to, under) in [(Stance::Stand, Stance::Crouch, 1.3), (Stance::Stand, Stance::Crouch, 1.26)] {
        let w = walled(vec![Bx { min: [-3.0, under, -20.0], max: [3.0, 3.0, -0.31] }]);
        let mut s = pose_holds("settling", spawn(0.0, 0.0, 0.0), still(from), 128, &w);
        let input = MoveInput { forward: 1.0, ..still(to) };
        for t in 0..256 {
            step(&mut s, &input, &w, TICK);
            let e = eye_point(&s, input.yaw, &w);
            if s.z - RADIUS < -0.31 {
                assert!(
                    e[1] + to.height() - to.eye() <= under + 1e-9,
                    "{from:?} to {to:?} under {under}, tick {t}: eye at {} ({s:?})",
                    e[1]
                )
            }
        }
        assert!(s.z < -1.0 && s.stance == to, "{from:?} to {to:?}: went under the slab only to {} ({s:?})", s.z);
    }
}

#[test]
#[ignore = "open: the crouched hit head reaches 1.444 m, above the solid body (1.25), so under a ceiling the crouched solid clears, the hit head is in it"]
fn dropping_stance_toward_a_low_ceiling_does_not_carry_the_head_into_it() {
    for (from, to, under) in [(Stance::Stand, Stance::Crouch, 1.3)] {
        let w = walled(vec![Bx { min: [-3.0, under, -20.0], max: [3.0, 3.0, -0.31] }]);
        let s = pose_holds("settling", spawn(0.0, 0.0, 0.0), still(from), 128, &w);
        let s = pose_holds(
            &format!("{from:?} to {to:?} under {under}"),
            s,
            MoveInput { forward: 1.0, ..still(to) },
            256,
            &w,
        );
        assert!(s.z < -1.0, "{from:?} to {to:?}: went under the slab only to {}", s.z);
        let up = pose_holds(&format!("standing up under {under}"), s, still(Stance::Stand), 128, &w);
        assert_eq!(up.stance, to, "stood up under a slab at {under}");
    }
}

#[test]
fn a_level_shot_from_behind_at_the_drawn_head_is_a_head_shot() {
    for (stance, [x, y]) in [(Stance::Stand, [-0.005, 1.486]), (Stance::Crouch, [-0.006, 1.143])] {
        for aim in [0.0, 1.0] {
            let b = at(BodyPose { aim, ..pose(0.0, 0.0, stance, 0.0) });
            let spots = [
                (-0.08, 0.10),
                (-0.04, 0.10),
                (0.0, 0.10),
                (0.04, 0.10),
                (0.08, 0.10),
                (0.04, 0.08),
                (0.08, 0.08),
                (0.08, 0.05),
                (0.08, 0.03),
            ];
            let off: Vec<_> = spots
                .iter()
                .filter_map(|&(r, u)| {
                    let z = zone(&b, [x + r, y + u, 5.0], [x + r, y + u, -5.0]);
                    (z != Some(Head)).then_some((r, u, z))
                })
                .collect();
            assert!(off.is_empty(), "{stance:?} aim {aim}: not Head at {off:?}");
        }
    }
}

#[test]
fn an_aimed_body_is_struck_through_its_drawn_forearm_and_not_beside_it() {
    let (stance, f) = (Stance::Stand, [-0.030, 1.309, 0.357]);

    let aimed = at(BodyPose { aim: 1.0, ..pose(0.0, 0.0, stance, 0.0) });
    let (y, z) = (f[1], -f[2]);
    assert_eq!(side(&aimed, y, z), Some(Arm), "{stance:?}: through the drawn forearm");
    assert_eq!(side(&aimed, y + 0.2, z), None, "{stance:?}: 20 cm above the drawn forearm");
}

fn inside(c: Capsule, p: [f64; 3]) -> bool {
    let (ab, ap) = ([c.b[0] - c.a[0], c.b[1] - c.a[1], c.b[2] - c.a[2]], [p[0] - c.a[0], p[1] - c.a[1], p[2] - c.a[2]]);
    let l = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
    let t = if l > 0.0 { ((ab[0] * ap[0] + ab[1] * ap[1] + ab[2] * ap[2]) / l).clamp(0.0, 1.0) } else { 0.0 };
    (0..3).map(|k| (ap[k] - ab[k] * t).powi(2)).sum::<f64>().sqrt() < c.r
}

#[test]
fn a_bots_aim_point_is_inside_the_torso_and_out_of_the_head_in_every_stance() {
    let (w, flat) = (sloped(0.3, -0.2, vec![]), open());
    let mut poses = vec![];
    for i in 0..=132 {
        let eye = Stance::Crouch.eye() + (Stance::Stand.eye() - Stance::Crouch.eye()) * i as f64 / 132.0;

        for yaw in [0.0, 2.0] {
            poses.push((false, BodyPose { eye, yaw, ..pose(0.0, 0.0, Stance::Stand, 0.0) }))
        }

        let (x, z) = (2.0, 3.0);
        poses.push((true, BodyPose { x, y: ground_at(&w, x, z), z, eye, ..pose(0.0, 0.0, Stance::Stand, 0.0) }));
    }
    for (on_slope, p) in poses {
        let b = body(&p, if on_slope { &w } else { &flat });
        let at = aim_point(&p, &b, if on_slope { &w } else { &flat });
        assert!([1, 2, 3].iter().any(|&i| inside(b.shapes[i].cap, at)), "{p:?}: {at:?} is in no torso shape");
        assert!(!inside(b.shapes[0].cap, at), "{p:?}: {at:?} is in the head");
    }
}

fn backed_to_wall(p: BodyPose, depth: f64) -> (usize, Vec<HitZone>) {
    let w = walled(vec![Bx { min: [-3.0, 0.0, 0.3], max: [3.0, 3.0, 0.3 + depth] }]);
    let bodies = vec![Some(body(&p, &w))];
    let (mut far, mut near) = (0, vec![]);
    for i in 0..=40 {
        for j in 0..=36 {
            let (x, y) = (-1.0 + i as f64 * 0.05, j as f64 * 0.05);
            if first_strike(&bodies, None, &w, [x, y, 5.0], [x, y, 0.3 + depth]).is_some() {
                far += 1
            }
            if let Some(s) = first_strike(&bodies, None, &w, [x, y, -5.0], [x, y, 0.3]) {
                near.push(s.zone)
            }
            let z = 0.3 + depth + 0.01 + i as f64 * 0.04;
            if first_strike(&bodies, None, &w, [-5.0, y, z], [5.0, y, z]).is_some() {
                far += 1
            }
        }
    }
    (far, near)
}

#[test]
fn a_body_backed_against_a_wall_is_not_struck_from_beyond_it_in_any_stance() {
    let cases = [
        ("crouched", pose(0.0, 0.0, Stance::Crouch, 0.0)),
        ("crouched aimed", BodyPose { aim: 1.0, ..pose(0.0, 0.0, Stance::Crouch, 0.0) }),
        ("standing", pose(0.0, 0.0, Stance::Stand, 0.0)),
    ];
    for (name, p) in cases {
        for depth in [0.04, 0.2, 0.3] {
            let (far, near) = backed_to_wall(p, depth);
            assert_eq!(far, 0, "{name}, wall {depth} m: struck from beyond the wall");
            assert!(
                near.len() > 50 && near.contains(&Chest) && near.contains(&Stomach),
                "{name}, wall {depth} m: from its own side {} strikes, {near:?}",
                near.len()
            );
        }
    }
}

/// The climbs and vaults that have shapes of their own, each at 41 moments of its clip.
fn climbs() -> impl Iterator<Item = (usize, f64)> {
    (3..6).flat_map(|kind| (0..=40).map(move |k| (kind, k as f64 / 40.0)))
}
fn climber(kind: usize, u: f64) -> BodyPose {
    BodyPose { climb: Some((kind, u)), ..pose(0.0, 0.0, Stance::Stand, 0.0) }
}

#[test]
fn a_climbing_body_keeps_its_size_stays_by_its_feet_and_moves_steadily() {
    let caps = |kind, u| body(&climber(kind, u), &open()).shapes.map(|s| s.cap);
    let apart = |a: [f64; 3], b: [f64; 3]| (0..3).map(|k| (a[k] - b[k]).powi(2)).sum::<f64>().sqrt();
    let first = caps(3, 0.0);
    for (kind, u) in climbs() {
        let next = caps(kind, (u + 0.025).min(1.0));
        for (i, c) in caps(kind, u).iter().enumerate() {
            let at = format!("kind {kind} at {u}, shape {i}");
            assert_eq!(c.r, first[i].r, "{at}: its width");
            assert!((apart(c.a, c.b) - apart(first[i].a, first[i].b)).abs() < 0.015, "{at}: its length");
            for (now, then) in [(c.a, next[i].a), (c.b, next[i].b)] {
                assert!(now[0].hypot(now[2]) < 0.9 && now[1] > -0.5 && now[1] < 1.85, "{at}: {now:?} from its feet");
                assert!(apart(now, then) < 0.15, "{at}: {:.3} m in a fortieth of the climb", apart(now, then));
            }
        }
    }
}

#[test]
fn a_climb_of_no_kind_has_no_body() {
    let p = BodyPose { climb: Some((6, 0.5)), ..pose(0.0, 0.0, Stance::Stand, 0.0) };
    assert!(body(&p, &open()).shapes.iter().all(|s| s.cap.a[0].is_nan()));
    assert!(body(&BodyPose { climb: Some((4, f64::NAN)), ..p }, &open()).centre[0].is_nan());
}

#[test]
fn a_shot_at_where_a_bot_aims_strikes_a_climbing_body() {
    let (feet, yaw) = ([3.0, 1.0, -2.0], 2.0f64);
    let (mut shots, mut missed) = (0, Vec::new());
    for (kind, u) in climbs() {
        let pose = BodyPose {
            x: feet[0],
            y: feet[1],
            z: feet[2],
            eye: Stance::Stand.eye(),
            yaw,
            aim: 0.0,
            pitch: 0.0,
            swim: [0.0; 2],
            climb: Some((kind, u)),
            gait: Default::default(),
            hips: holdfast_sim::body_state::BodyState::UNSEEN,
        };
        let b = body(&pose, &open());
        let at = aim_point(&pose, &b, &open());
        for k in 0..16 {
            for eye in [1.0, 2.6] {
                let a = (k as f64 / 16.0) * 2.0 * PI;
                let from = [feet[0] + 10.0 * a.sin(), eye, feet[2] + 10.0 * a.cos()];
                let past = [0, 1, 2].map(|i| from[i] + (at[i] - from[i]) * 1.2);
                shots += 1;
                if first_strike(&[Some(b)], None, &open(), from, past).is_none() {
                    missed.push((kind, u, k))
                }
            }
        }
    }
    assert!(missed.is_empty(), "{} of {shots} missed: {:?}", missed.len(), &missed[..missed.len().min(12)]);
}

fn buried(w: &World, p: [f64; 3]) -> Option<Bx> {
    w.boxes.iter().copied().find(|b| (0..3).all(|k| p[k] > b.min[k] && p[k] < b.max[k]))
}
fn eye_motion(path: &[[f64; 3]]) -> (f64, f64) {
    let v: Vec<[f64; 3]> = path.windows(2).map(|e| [0, 1, 2].map(|k| (e[1][k] - e[0][k]) / TICK)).collect();
    let len = |a: [f64; 3]| a.iter().map(|q| q * q).sum::<f64>().sqrt();
    (
        v.iter().map(|&a| len(a)).fold(0.0, f64::max),
        v.windows(2).map(|q| len([0, 1, 2].map(|k| q[1][k] - q[0][k]))).fold(0.0, f64::max),
    )
}
const VAULTED: [(usize, f64, f64); 3] = [(3, 0.5, 0.2), (4, 0.8, 0.2), (5, 1.4, 0.2)];

#[test]
fn a_vaulters_eye_stops_short_of_the_wall_behind_the_ledge_and_the_ceiling_over_it() {
    let go = MoveInput { forward: 1.0, ..still(Stance::Stand) };
    let (mut faults, mut climbs) = (Vec::new(), [[0; 2]; 6]);
    for (_, top, deep) in VAULTED {
        for back in [0.55, 0.62, 0.65, 0.7, 0.8, 1.0, 1.3, 1.6] {
            for thick in [0.2, 1.0] {
                for ceiling in [None, Some(1.27), Some(1.4), Some(1.82)] {
                    for porch in [false, true] {
                        if ceiling.is_none() && porch {
                            continue;
                        }
                        let face = -1.0 - back;
                        let mut boxes = vec![
                            Bx { min: [-3.0, 0.0, (-1.0 - deep).max(face)], max: [3.0, top, -1.0] },
                            Bx { min: [-3.0, 0.0, face - thick], max: [3.0, 6.0, face] },
                        ];
                        if let Some(c) = ceiling {
                            boxes.push(Bx {
                                min: [-3.0, top + c, face],
                                max: [3.0, top + c + 0.3, if porch { 4.0 } else { -1.0 }],
                            })
                        }
                        let w = walled(boxes);
                        let (mut s, mut seen, mut bad, mut path) = (spawn(0.0, 0.0, 0.0), None, None, Vec::new());
                        for i in 0..192 {
                            let press = i > 10 && i % 4 < 2 && seen.is_none();
                            step(&mut s, &MoveInput { jump: press, mantle: press, ..go }, &w, TICK);
                            let e = eye_point(&s, go.yaw, &w);
                            path.push(e);
                            let Some(t) = s.traverse.filter(|t| t.followed().is_some()) else {
                                if seen.is_some() && s.grounded {
                                    break;
                                }
                                continue;
                            };
                            seen = Some(t.kind);
                            let short = e[2] - face;
                            if let Some(b) = buried(&w, e) {
                                bad.get_or_insert(format!(
                                    "in {b:?} at {:.3}, eye {e:?}, feet {:.3} {:.3}",
                                    t.progress(),
                                    s.y,
                                    s.z
                                ));
                            } else if short < 0.15 - 1e-9 {
                                bad.get_or_insert(format!("{short:.3} m off the wall at {:.3}", t.progress()));
                            }
                        }
                        let Some(k) = seen else { continue };
                        climbs[k][ceiling.is_some() as usize] += 1;
                        if let Some(b) = bad {
                            faults.push(format!("kind {k}, ledge {top} m, wall {back} m behind and {thick} m thick, ceiling {ceiling:?} {porch}: {b}"))
                        }
                    }
                }
            }
        }
    }
    println!("climbs without and with a ceiling, by kind: {climbs:?}; {} with a fault", faults.len());
    for f in faults.iter().take(12) {
        println!("{f}")
    }
    assert!(
        VAULTED.iter().all(|v| climbs[v.0].iter().all(|&n| n > 0)),
        "every vault is climbed against a wall and under a ceiling: {climbs:?}"
    );
    assert!(faults.is_empty(), "{} climbs put the eye in or against a solid", faults.len());
}

#[test]
fn a_ledge_caught_in_the_air_does_not_throw_the_eye() {
    let (mut worst, mut own, mut caught) = ([(0.0f64, 0.0f64); 6], [0.0f64; 6], [0; 6]);
    let jumps = (0..12).flat_map(|gap| [false, true].map(|hold| (0.0, -1.0 - gap as f64 * 0.2, 8, hold)));
    let drops = (1..32).flat_map(|up| [0.35, 0.5, 0.7].map(|off| (up as f64 * 0.07, off - 4.0, 0, true)));
    let starts: Vec<(f64, f64, usize, bool)> = jumps.chain(drops).collect();
    let mut over = Vec::new();
    for deep in [0.2, 2.0] {
        for h in 6..=56 {
            for &(up, z, from, hold) in &starts {
                let top = h as f64 * 0.05;
                let w = walled(vec![Bx { min: [-3.0, 0.0, -4.0 - deep], max: [3.0, top, -4.0] }]);
                let (mut s, mut kind, mut path, mut feet) = (spawn(0.0, up, z), None, Vec::new(), Vec::new());
                for i in 0..192 {
                    let was = s;
                    step(
                        &mut s,
                        &MoveInput {
                            forward: 1.0,
                            jump: from > 0 && i == from,
                            mantle: i > from && if hold { i % 4 < 2 } else { i == 24 },
                            ..still(Stance::Stand)
                        },
                        &w,
                        TICK,
                    );
                    if let (Some(t), None) = (s.traverse, kind) {
                        if was.grounded || t.t <= 0.0 {
                            break;
                        }
                        kind = Some(t.kind);
                        path = vec![eye_point(&was, 0.0, &w)];
                        feet = vec![[was.x, was.y, was.z]];
                    }
                    if kind.is_some() {
                        path.push(eye_point(&s, 0.0, &w));
                        feet.push([s.x, s.y, s.z]);
                        if s.traverse.is_none() && s.grounded {
                            break;
                        }
                    }
                }
                let Some(k) = kind else { continue };
                let (v, j) = eye_motion(&path);
                let body = eye_motion(&feet).1;
                own[k] = own[k].max(body);
                if j > WATCH_JOLT.max(body) + 1e-9 {
                    over.push((k, top, up, z, j, body))
                }
                caught[k] += 1;
                worst[k] = (worst[k].0.max(v), worst[k].1.max(j));
            }
        }
    }
    for k in 0..6 {
        println!(
            "kind {k}: {} caught in the air; eye at most {:.2} m/s, jolting {:.2} m/s a tick, its body {:.2}",
            caught[k], worst[k].0, worst[k].1, own[k]
        )
    }
    assert!(caught.iter().all(|&n| n > 0), "every kind is caught in the air: {caught:?}");
    assert!(worst.iter().all(|w| w.0 <= WATCH_SPEED), "{worst:?}");
    assert!(
        over.is_empty(),
        "{} jolt harder than their body and the limit (kind, ledge, from, z, eye, body): {:?}",
        over.len(),
        &over[..over.len().min(8)]
    );
}

const DRAWN_CROUCH: ([f64; 3], f64, [f64; 3], [f64; 3]) =
    ([-0.019, 1.168, 0.089], 0.170, [-0.018, 0.672, -0.173], [0.002, 1.029, 0.001]);
fn crouched() -> Body {
    body(&pose(0.0, 0.0, Stance::Crouch, 0.0), &open())
}
fn rules(q: [f64; 3]) -> [f64; 3] {
    [q[0], q[1], -q[2]]
}
fn past(c: Capsule, p: [f64; 3]) -> f64 {
    let (ab, ap) = ([c.b[0] - c.a[0], c.b[1] - c.a[1], c.b[2] - c.a[2]], [p[0] - c.a[0], p[1] - c.a[1], p[2] - c.a[2]]);
    let l = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
    let t = if l > 0.0 { ((ab[0] * ap[0] + ab[1] * ap[1] + ab[2] * ap[2]) / l).clamp(0.0, 1.0) } else { 0.0 };
    ((ap[0] - ab[0] * t).powi(2) + (ap[1] - ab[1] * t).powi(2) + (ap[2] - ab[2] * t).powi(2)).sqrt() - c.r
}

#[test]
fn the_drawn_still_crouch_lies_in_its_shapes() {
    let (head, r, s3, n1) = DRAWN_CROUCH;
    let b = crouched();
    let over = past(b.shapes[0].cap, rules(head)) + r;
    assert!(over < 0.04, "the drawn head reaches {over} m past the hit head");
    for (what, q) in [
        ("neck", [(n1[0] + head[0]) / 2.0, (n1[1] + head[1]) / 2.0, (n1[2] + head[2]) / 2.0]),
        ("back's top", n1),
        ("back", [(s3[0] + n1[0]) / 2.0, (s3[1] + n1[1]) / 2.0, (s3[2] + n1[2]) / 2.0]),
    ] {
        let out = b.shapes.iter().map(|h| past(h.cap, rules(q))).fold(f64::MAX, f64::min);
        assert!(out < 0.03, "the drawn {what} lies {out} m outside every shape");
    }
}

#[test]
fn a_shot_just_outside_the_drawn_crouched_head_is_no_head_shot() {
    let (head, ..) = DRAWN_CROUCH;
    let (b, [x, y, z]) = (vec![Some(crouched())], rules(head));
    let d = 0.195 + 0.03;
    assert_eq!(zone(&b, [-5.0, y + d, z], [5.0, y + d, z]), None, "over the drawn head");
    assert_ne!(zone(&b, [-5.0, y, z + d], [5.0, y, z + d]), Some(Head), "behind the drawn head");
    assert_ne!(zone(&b, [x + d, y + 0.08, -5.0], [x + d, y + 0.08, 5.0]), Some(Head), "beside the drawn head");
    assert_eq!(zone(&b, [-5.0, y, z], [5.0, y, z]), Some(Head), "through the drawn head's middle");
}
