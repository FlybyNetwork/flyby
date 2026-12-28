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

const HOW: [&str; 2] = ["from a crouch", "caught"];
const ASKS: [&str; 8] = ["still", "forward", "sprint", "sideways", "jumping", "jump tapped", "crouch", "crouch tapped"];

fn asked(ask: usize, since: usize) -> MoveInput {
    let ahead = MoveInput { forward: 1.0, ..IDLE };
    match ask {
        0 => IDLE,
        1 => ahead,
        2 => MoveInput { sprint: true, ..ahead },
        3 => MoveInput { right: 1.0, ..IDLE },
        4 => MoveInput { jump: true, ..ahead },
        5 => MoveInput { jump: since % 2 == 1, ..ahead },
        6 => MoveInput { stance: Stance::Crouch, ..ahead },
        _ => {
            MoveInput { stance: if since / 6 % 2 == 0 { Stance::Crouch } else { Stance::Stand }, sprint: true, ..ahead }
        }
    }
}

fn run(w: &World, how: usize, off: f64, press: usize, ask: usize) -> Option<(usize, Vec<[f64; 13]>)> {
    let mut s: MoveState = spawn(0.0, if how == 1 { 1.0 } else { 0.0 }, FACE + 0.3 + off);
    if how == 0 {
        for _ in 0..70 {
            step(&mut s, &MoveInput { stance: Stance::Crouch, ..IDLE }, w, TICK)
        }
    }
    let (mut kind, mut landed, mut out) = (None, None, vec![]);
    for i in 0..press + 220 {
        let input = match landed {
            Some(at) => asked(ask, i - at),
            None => MoveInput {
                forward: if i < press { 0.0 } else { 1.0 },
                sprint: ask == 2,
                jump: i >= press && how == 0,
                mantle: i >= press,
                ..IDLE
            },
        };
        step(&mut s, &input, w, TICK);
        kind = kind.or(s.traverse.map(|t| t.kind));
        if kind.is_some() && s.traverse.is_none() && landed.is_none() {
            landed = Some(i + 1)
        }
        if i < press {
            continue;
        }
        let f = |b: bool| if b { 1.0 } else { 0.0 };
        out.push([
            s.x,
            s.y,
            s.z,
            s.vx,
            s.vy,
            s.vz,
            s.stance as usize as f64,
            f(s.grounded),
            f(s.sprinting),
            0.0,
            s.recover,
            0.0,
            f(s.traverse.is_some()),
        ]);
        if kind.is_none() && i > press + 60 {
            return None;
        }
    }
    kind.filter(|&k| TRAVERSALS[k].over).map(|k| (k, out))
}

const RECORD: &str = include_str!("../../fixtures/climb-pace.txt");

#[test]
fn vaults_move_a_player_as_recorded() {
    let (mut got, mut kinds) = (vec![], [0; 6]);
    for (over, slab) in [
        ("open", None),
        ("a slab over the landing", Some((1.9, -0.6, 2.0))),
        ("a low slab over the landing", Some((1.45, -0.6, 2.0))),
    ] {
        for top in [0.5, 0.81, 1.1, 1.5] {
            for deep in [0.1, 0.3] {
                let mut boxes = vec![Bx { min: [-3.0, 0.0, FACE - deep], max: [3.0, top, FACE] }];
                if let Some((under, from, long)) = slab {
                    boxes.push(Bx { min: [-3.0, under, FACE + from - long], max: [3.0, under + 0.3, FACE + from] })
                }
                let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
                for (how, begun) in HOW.iter().enumerate() {
                    for (ask, what) in ASKS.iter().enumerate() {
                        let (mut h, mut runs) = (0xcbf2_9ce4_8422_2325u64, 0);
                        for off in [0.0, 0.3] {
                            for press in (4..if how == 1 { 5 } else { 41 }).step_by(4) {
                                let Some((kind, ticks)) = run(&w, how, off, press, ask) else {
                                    continue;
                                };
                                runs += 1;
                                kinds[kind] += 1;
                                for v in ticks.iter().flatten() {
                                    for b in (v + 0.0).to_bits().to_le_bytes() {
                                        h = (h ^ b as u64).wrapping_mul(0x100_0000_01b3)
                                    }
                                }
                            }
                        }
                        if runs > 0 {
                            got.push(format!("{over}, {top} by {deep}, {begun}, {what}: {runs} vaults {h:016x}"))
                        }
                    }
                }
            }
        }
    }
    let want: Vec<&str> = RECORD.lines().collect();
    let bad: Vec<_> = got.iter().zip(&want).filter(|(g, r)| g != *r).map(|(g, _)| g).collect();
    assert!(
        bad.is_empty() && got.len() == want.len(),
        "{} of {} are not as recorded ({}): {:#?}",
        bad.len(),
        got.len(),
        want.len(),
        &bad[..bad.len().min(12)]
    );
    assert!(kinds[3..].iter().all(|&k| k > 100), "by kind {kinds:?}");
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
