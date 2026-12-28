use holdfast_sim::movement::{spawn, step, Bx, MoveInput, MoveState, Stance, World, TICK, TRAVERSALS};

const FACE: f64 = -4.0;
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

struct Climb {
    kind: usize,
    ticks: usize,
    /// How far past the wall's face it ends, and how high.
    way: f64,
    high: f64,
    /// How far under a vaulted wall's top the feet were while over it.
    sunk: f64,
    s: MoveState,
    w: World,
}

/// Forward and up against a wall `top` high and `deep` through, begun `from` metres over the ground and `away` from it.
fn climb(top: f64, deep: f64, from: f64, away: f64) -> Option<Climb> {
    let w = World {
        boxes: vec![Bx { min: [-3.0, 0.0, FACE - deep], max: [3.0, top, FACE] }],
        floor: 0.0,
        terrain: None,
        ..Default::default()
    };
    let mut s = spawn(0.0, from, FACE + away);
    let ahead = MoveInput { forward: 1.0, ..IDLE };
    step(&mut s, &MoveInput { jump: true, mantle: true, ..ahead }, &w, TICK);
    let kind = s.traverse?.kind;
    let (mut ticks, mut sunk) = (1, 0.0f64);
    while s.traverse.is_some() {
        if s.z < FACE && s.z > FACE - deep && TRAVERSALS[kind].over {
            sunk = sunk.max(top - s.y);
        }
        step(&mut s, &ahead, &w, TICK);
        ticks += 1;
    }
    Some(Climb { kind, ticks, way: FACE - s.z, high: s.y, sunk, s, w })
}

/// Wall's top and depth, the height it is begun at, then the kind, ticks, way and height of its end.
const CLIMBS: &[(f64, f64, f64, usize, usize, f64, f64)] = &[
    (0.5, 0.1, 0.0, 3, 44, 0.750, 0.000),
    (0.5, 0.1, 0.2, 3, 35, 0.750, 0.000),
    (0.81, 0.1, 0.0, 4, 44, 0.750, 0.000),
    (0.81, 0.1, 0.2, 4, 36, 0.750, 0.000),
    (0.81, 0.1, 0.4, 4, 34, 0.750, 0.000),
    (0.81, 0.1, 0.6, 4, 30, 0.750, 0.000),
    (1.1, 0.1, 0.0, 4, 44, 0.750, 0.000),
    (1.1, 0.1, 0.2, 4, 38, 0.750, 0.000),
    (1.1, 0.1, 0.4, 4, 35, 0.750, 0.000),
    (1.1, 0.1, 0.6, 4, 32, 0.750, 0.000),
    (1.1, 0.1, 0.8, 4, 30, 0.750, 0.000),
    (1.1, 0.1, 1.0, 4, 26, 0.750, 0.000),
    (1.3, 0.1, 0.0, 5, 108, 0.750, 0.000),
    (1.3, 0.1, 0.2, 5, 98, 0.750, 0.000),
    (1.3, 0.1, 0.4, 5, 92, 0.750, 0.000),
    (1.3, 0.1, 0.6, 5, 88, 0.750, 0.000),
    (1.3, 0.1, 0.8, 5, 85, 0.750, 0.000),
    (1.3, 0.1, 1.0, 5, 78, 0.750, 0.000),
    (1.5, 0.1, 0.0, 5, 108, 0.750, 0.000),
    (1.5, 0.1, 0.2, 5, 98, 0.750, 0.000),
    (1.5, 0.1, 0.4, 5, 92, 0.750, 0.000),
    (1.5, 0.1, 0.6, 5, 88, 0.750, 0.000),
    (1.5, 0.1, 0.8, 5, 85, 0.750, 0.000),
    (1.5, 0.1, 1.0, 5, 82, 0.750, 0.000),
    (0.5, 0.3, 0.0, 3, 44, 0.750, 0.000),
    (0.5, 0.3, 0.2, 3, 35, 0.750, 0.000),
    (0.81, 0.3, 0.0, 4, 44, 0.750, 0.000),
    (0.81, 0.3, 0.2, 4, 36, 0.750, 0.000),
    (0.81, 0.3, 0.4, 4, 34, 0.750, 0.000),
    (0.81, 0.3, 0.6, 4, 30, 0.750, 0.000),
    (1.1, 0.3, 0.0, 4, 44, 0.750, 0.000),
    (1.1, 0.3, 0.2, 4, 38, 0.750, 0.000),
    (1.1, 0.3, 0.4, 4, 35, 0.750, 0.000),
    (1.1, 0.3, 0.6, 4, 32, 0.750, 0.000),
    (1.1, 0.3, 0.8, 4, 30, 0.750, 0.000),
    (1.1, 0.3, 1.0, 4, 26, 0.750, 0.000),
    (1.3, 0.3, 0.0, 5, 108, 0.750, 0.000),
    (1.3, 0.3, 0.2, 5, 98, 0.750, 0.000),
    (1.3, 0.3, 0.4, 5, 92, 0.750, 0.000),
    (1.3, 0.3, 0.6, 5, 88, 0.750, 0.000),
    (1.3, 0.3, 0.8, 5, 85, 0.750, 0.000),
    (1.3, 0.3, 1.0, 5, 78, 0.750, 0.000),
    (1.5, 0.3, 0.0, 5, 108, 0.750, 0.000),
    (1.5, 0.3, 0.2, 5, 98, 0.750, 0.000),
    (1.5, 0.3, 0.4, 5, 92, 0.750, 0.000),
    (1.5, 0.3, 0.6, 5, 88, 0.750, 0.000),
    (1.5, 0.3, 0.8, 5, 85, 0.750, 0.000),
    (1.5, 0.3, 1.0, 5, 82, 0.750, 0.000),
    (0.5, 3.0, 0.0, 0, 21, 0.300, 0.500),
    (0.5, 3.0, 0.2, 0, 16, 0.300, 0.500),
    (0.81, 3.0, 0.0, 1, 44, 0.300, 0.810),
    (0.81, 3.0, 0.2, 1, 35, 0.300, 0.810),
    (0.81, 3.0, 0.4, 1, 31, 0.300, 0.810),
    (0.81, 3.0, 0.6, 1, 26, 0.300, 0.810),
    (1.1, 3.0, 0.0, 1, 44, 0.300, 1.100),
    (1.1, 3.0, 0.2, 1, 44, 0.300, 1.100),
    (1.1, 3.0, 0.4, 1, 38, 0.300, 1.100),
    (1.1, 3.0, 0.6, 1, 32, 0.300, 1.100),
    (1.1, 3.0, 0.8, 1, 28, 0.300, 1.100),
    (1.1, 3.0, 1.0, 1, 23, 0.300, 1.100),
    (1.3, 3.0, 0.0, 2, 44, 0.300, 1.300),
    (1.3, 3.0, 0.2, 2, 38, 0.300, 1.300),
    (1.3, 3.0, 0.4, 2, 34, 0.300, 1.300),
    (1.3, 3.0, 0.6, 2, 31, 0.300, 1.300),
    (1.3, 3.0, 0.8, 2, 28, 0.300, 1.300),
    (1.3, 3.0, 1.0, 2, 26, 0.300, 1.300),
    (1.5, 3.0, 0.0, 2, 44, 0.300, 1.500),
    (1.5, 3.0, 0.2, 2, 38, 0.300, 1.500),
    (1.5, 3.0, 0.4, 2, 35, 0.300, 1.500),
    (1.5, 3.0, 0.6, 2, 32, 0.300, 1.500),
    (1.5, 3.0, 0.8, 2, 30, 0.300, 1.500),
    (1.5, 3.0, 1.0, 2, 27, 0.300, 1.500),
];

#[test]
fn climbs_take_as_long_and_end_where_they_are_known_to() {
    let mut got = vec![];
    for deep in [0.1, 0.3, 3.0] {
        for top in [0.5, 0.81, 1.1, 1.3, 1.5] {
            for from in [0.0, 0.2, 0.4, 0.6, 0.8, 1.0] {
                if let Some(c) = climb(top, deep, from, 0.45) {
                    got.push((top, deep, from, c.kind, c.ticks, c.way, c.high));
                }
            }
        }
    }
    let near = |a: f64, b: f64| (a - b).abs() < 0.002;
    let same = got.len() == CLIMBS.len()
        && got
            .iter()
            .zip(CLIMBS)
            .all(|(g, w)| (g.0, g.1, g.2, g.3, g.4) == (w.0, w.1, w.2, w.3, w.4) && near(g.5, w.5) && near(g.6, w.6));
    let rows: String = got
        .iter()
        .map(|g| format!("    ({:?}, {:?}, {:?}, {}, {}, {:.3}, {:.3}),\n", g.0, g.1, g.2, g.3, g.4, g.5, g.6))
        .collect();
    assert!(same, "they are:\n{rows}");
    assert!((0..6).all(|kind| got.iter().any(|g| g.3 == kind)), "every kind");
}

#[test]
fn feet_go_no_deeper_into_a_vaulted_wall_than_thirty_centimetres() {
    let mut deepest = [0.0f64; 6];
    // A body at the wall stands its radius from it.
    for away in [0.3 + 1e-6, 0.35, 0.45, 0.6] {
        for top in 8..36 {
            for deep in 1..11 {
                for from in 0..8 {
                    let (top, deep, from) = (top as f64 * 0.05, deep as f64 * 0.1, from as f64 * 0.15);
                    if let Some(c) = climb(top, deep, from, away) {
                        deepest[c.kind] = deepest[c.kind].max(c.sunk);
                    }
                }
            }
        }
    }
    assert!(deepest[3..].iter().all(|&d| d > 0.0 && d < 0.3), "by kind {deepest:.3?}");
}

/// What is asked for after a waist-high vault, then how far past the wall, how fast and how high the eye is a
/// quarter of a second on.
const AFTER: [(&str, MoveInput, f64, f64, f64); 6] = [
    ("nothing", IDLE, 0.872, 0.0, 1.62),
    ("forward", MoveInput { forward: 1.0, ..IDLE }, 1.684, 4.0, 1.62),
    ("a sprint", MoveInput { forward: 1.0, sprint: true, ..IDLE }, 1.73, 4.394, 1.62),
    ("sideways", MoveInput { right: 1.0, ..IDLE }, 0.95, 3.2, 1.62),
    ("a jump", MoveInput { forward: 1.0, jump: true, ..IDLE }, 1.628, 3.747, 2.521),
    ("a crouch", MoveInput { stance: Stance::Crouch, ..IDLE }, 0.872, 0.0, 1.249),
];

#[test]
fn whoever_lands_from_a_vault_goes_on_as_known() {
    let mut rows = String::new();
    let mut same = true;
    for (what, asked, way, speed, eye) in AFTER {
        let Climb { mut s, w, .. } = climb(0.9, 0.3, 0.0, 0.45).unwrap();
        for _ in 0..15 {
            step(&mut s, &asked, &w, TICK);
        }
        let is = [FACE - s.z, s.vx.hypot(s.vz), s.y + s.eye];
        same &= is.iter().zip([way, speed, eye]).all(|(a, b)| (a - b).abs() < 0.002);
        rows += &format!("{what}: {is:.3?}\n");
    }
    assert!(same, "it is:\n{rows}");
}

#[test]
fn a_body_kept_in_memory_and_one_stored_each_tick_are_the_same() {
    use holdfast_sim::movement::{load, store, STATE_LEN};
    let mut seed = 0x9e37_79b9_7f4a_7c15u64;
    let mut r = move || {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed >> 11) as f64 / (1u64 << 53) as f64
    };
    let (mut then, mut owed) = ([0; 3], 0);
    for run in 0..6000 {
        let (mut boxes, mut z) = (vec![], -1.0);
        for _ in 0..5 {
            let (top, deep) = (0.35 + r() * 1.4, if r() < 0.6 { 0.1 + r() * 0.4 } else { 1.0 + r() });
            boxes.push(Bx { min: [-3.0, 0.0, z - deep], max: [3.0, top, z] });
            if r() < 0.2 {
                let u = 1.3 + r();
                boxes.push(Bx { min: [-3.0, u, z - deep - 1.5], max: [3.0, u + 0.2, z - deep * r()] })
            }
            z -= deep + 0.7 + r() * 1.5;
        }
        boxes.push(Bx { min: [-3.0, 0.0, z - 3.0], max: [3.0, 3.0, z] });
        let w = World { boxes, floor: 0.0, sea: (run % 4 == 3).then(|| r() * 2.5), ..Default::default() };
        let mut s = spawn(0.0, if r() < 0.3 { 1.5 } else { 0.0 }, -0.3);
        let (mut stored, mut input, mut left) = (s, IDLE, 0);
        let mut before = None;
        for tick in 0..500 {
            if left == 0 {
                left = 1 + (r() * 24.0) as i32;
                let low = r();
                input = MoveInput {
                    forward: if r() < 0.85 { 1.0 } else { -1.0 },
                    sprint: r() < 0.4,
                    yaw: (r() - 0.5) * 0.6,
                    stance: if low < 0.5 { Stance::Stand } else { Stance::Crouch },
                    ..IDLE
                };
            }
            left -= 1;
            (input.jump, input.mantle) = (r() < 0.3, r() < 0.4);
            let was = s.traverse;
            step(&mut s, &input, &w, TICK);
            step(&mut stored, &input, &w, TICK);
            let (mut a, mut b) = ([0.0; STATE_LEN], [0.0; STATE_LEN]);
            store(&s, &mut a);
            store(&stored, &mut b);
            assert!(
                a.iter().zip(&b).all(|(p, q)| p.to_bits() == q.to_bits()) && s.stood() == stored.stood(),
                "run {run} tick {tick}: kept {s:?}\nstored {stored:?}"
            );
            owed += u32::from(s.risen.is_some());
            let side = stored;
            stored = load(&b);
            (stored.step_ease, stored.step_ease_rate, stored.swim_flat, stored.swim_pitch) =
                (side.step_ease, side.step_ease_rate, side.swim_flat, side.swim_pitch);
            if let (None, Some(t)) = (was, s.traverse) {
                if before == Some(1) {
                    then[TRAVERSALS[t.kind].over as usize] += 1
                }
                before = Some(TRAVERSALS[t.kind].over as usize);
            }
            if before == Some(1) && s.traverse.is_none() && w.sea.is_some_and(|sea| s.y < sea - 1.0) {
                then[2] += 1;
                before = None
            }
        }
    }
    assert!(owed > 0, "no eye was still rising after a vault");
    assert!(then.iter().all(|&n| n > 20), "{then:?}");
}

#[test]
fn a_climb_after_a_vault_owes_no_wait() {
    let w = World {
        boxes: vec![
            Bx { min: [-3.0, 0.0, FACE - 0.2], max: [3.0, 0.8, FACE] },
            Bx { min: [-3.0, 0.0, FACE - 5.0], max: [3.0, 0.5, FACE - 1.4] },
        ],
        floor: 0.0,
        terrain: None,
        ..Default::default()
    };
    let mut s = spawn(0.0, 0.0, FACE + 0.3);
    for _ in 0..70 {
        step(&mut s, &MoveInput { stance: Stance::Crouch, ..IDLE }, &w, TICK)
    }
    for _ in 0..4 {
        step(&mut s, &IDLE, &w, TICK)
    }
    let go = |s: &mut MoveState, over: bool| {
        for i in 0..200 {
            let was = s.traverse;
            step(s, &MoveInput { forward: 1.0, jump: i % 2 == 0, mantle: i % 2 == 0, ..IDLE }, &w, TICK);
            if let (Some(t), None) = (was, s.traverse) {
                assert_eq!(TRAVERSALS[t.kind].over, over);
                return;
            }
        }
        panic!("no climb");
    };
    go(&mut s, true);
    for _ in 0..20 {
        step(&mut s, &MoveInput { stance: Stance::Crouch, ..IDLE }, &w, TICK)
    }
    go(&mut s, false);
    let waits = (1..40).find(|_| {
        step(&mut s, &MoveInput { stance: Stance::Crouch, ..IDLE }, &w, TICK);
        s.stance == Stance::Crouch
    });
    assert_eq!(waits, Some(1));
}
