use holdfast_sim::hear::{
    bang, din, hear, heard, loudness, own, shot_loudness, steps, Heard, HEAR, STEPS, STEPS_SOFT, STEPS_SPRINT,
};
use holdfast_sim::movement::{spawn, step, Bx, MoveInput, Stance, World, TICK};
use holdfast_sim::sense::{look, Seen, SENSE};
use holdfast_sim::weapons::{BARE, SHOT_REACH};

const EAR: [f64; 3] = [0.0, 1.6, 0.0];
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
fn rifle() -> f64 {
    SHOT_REACH
}
fn gap() -> u32 {
    (60.0 / BARE.rpm / TICK).ceil() as u32
}
fn placed_by(far: f64, ticks: u32) -> Option<u32> {
    let (mut h, reach, gap) = (Heard::default(), SHOT_REACH, gap());
    (0..ticks)
        .find(|t| {
            let shot = t % gap == 0 && bang(&mut h, EAR, [far, 1.6, 0.0], reach, 0.0, &HEAR);
            hear(&mut h, EAR, [far, 1.6, 0.0], 0.0, 0.0, &HEAR);
            shot
        })
        .map(|t| t / gap + 1)
}
fn open() -> World {
    World { boxes: vec![], floor: 0.0, terrain: None, ..Default::default() }
}

fn after(far: f64, reach: f64) -> Option<u32> {
    let mut h = Heard::default();
    (1..=640).find(|_| hear(&mut h, EAR, [far, 1.6, 0.0], reach, 0.0, &HEAR))
}

#[test]
fn loud_is_heard_at_once_plain_after_half_a_second_faint_after_three_and_past_its_reach_never() {
    assert_eq!(after(4.0, STEPS), Some(1));
    assert_eq!(after(15.0, STEPS), Some(32));
    assert_eq!(after(30.0, STEPS), Some(192));
    assert_eq!(after(41.0, STEPS), None);
    assert_eq!(
        (after(5.0, STEPS), after(5.1, STEPS), after(20.0, STEPS), after(20.1, STEPS)),
        (Some(1), Some(11), Some(32), Some(192))
    );
    assert_eq!((after(9.9, STEPS_SOFT), after(10.1, STEPS_SOFT), after(9.9, STEPS)), (Some(64), Some(192), Some(11)));
    assert_eq!(after(1.0, 0.0), None);
}

#[test]
fn a_sound_has_to_go_on_and_quiet_loses_what_was_part_heard() {
    let listen = |h: &mut Heard, ticks: u32, reach: f64, far: f64| {
        (0..ticks).any(|_| hear(h, EAR, [far, 1.6, 0.0], reach, 0.0, &HEAR))
    };
    let mut h = Heard::default();
    assert!(!listen(&mut h, 20, STEPS, 15.0) && !listen(&mut h, 70, 0.0, 15.0) && !listen(&mut h, 20, STEPS, 15.0));
    let mut h = Heard::default();
    assert!(!listen(&mut h, 20, STEPS, 15.0) && !listen(&mut h, 4, 0.0, 15.0) && listen(&mut h, 20, STEPS, 15.0));
    let mut h = Heard::default();
    assert!(!listen(&mut h, 128, STEPS, 30.0) && !listen(&mut h, 64, STEPS, 45.0) && h.charge == 0.0);
    let mut h = Heard::default();
    assert!(
        listen(&mut h, 40, STEPS, 15.0)
            && !listen(&mut h, 70, 0.0, 15.0)
            && !listen(&mut h, 31, STEPS, 15.0)
            && listen(&mut h, 1, STEPS, 15.0)
    );
    let mut h = Heard::default();
    assert!(!listen(&mut h, 96, STEPS, 30.0) && !listen(&mut h, 12, STEPS, 15.0) && listen(&mut h, 6, STEPS, 15.0));
}

#[test]
fn a_body_makes_the_steps_of_how_it_moves() {
    let w = open();
    let moving = |input: MoveInput, ticks: u32| {
        let mut s = spawn(0.0, 0.0, 0.0);
        for _ in 0..ticks {
            step(&mut s, &input, &w, TICK)
        }
        s
    };
    let fwd = MoveInput { forward: 1.0, ..IDLE };
    assert_eq!(steps(&w, &moving(IDLE, 64), 0.0), 0.0);
    assert_eq!(steps(&w, &moving(fwd, 128), 0.0), STEPS);
    assert_eq!(steps(&w, &moving(MoveInput { sprint: true, ..fwd }, 192), 0.0), STEPS_SPRINT);
    assert_eq!(steps(&w, &moving(MoveInput { walk: true, ..fwd }, 128), 0.0), STEPS_SOFT);
    assert_eq!(steps(&w, &moving(MoveInput { stance: Stance::Crouch, ..fwd }, 128), 0.0), STEPS_SOFT);

    let mut s = moving(fwd, 128);
    for _ in 0..128 {
        step(&mut s, &IDLE, &w, TICK)
    }
    assert!(s.grounded && steps(&w, &s, 0.0) == 0.0);
}

#[test]
fn a_swimmer_is_heard_soft_diving_rising_or_on_the_bed() {
    let w = World { floor: -10.0, sea: Some(0.0), ..Default::default() };
    for (stance, jump) in [(Stance::Stand, false), (Stance::Crouch, false), (Stance::Stand, true)] {
        let mut s = spawn(0.0, -holdfast_sim::movement::SWIM_DEPTH - 4.0, 0.0);
        let input = MoveInput { forward: 1.0, stance, jump, ..IDLE };
        for k in 0..256 {
            step(&mut s, &input, &w, TICK);
            if k > 16 {
                assert_eq!(steps(&w, &s, 0.0), STEPS_SOFT, "{stance:?} jump {jump}, tick {k}: {s:?}")
            }
        }
    }
}

#[test]
fn a_plunge_into_the_sea_is_heard_as_a_fall_is() {
    let w = World { floor: -10.0, sea: Some(0.0), ..Default::default() };
    let mut s = spawn(0.0, 3.0, 0.0);
    let (mut wet, mut loud) = (0, 0);
    for _ in 0..128 {
        step(&mut s, &IDLE, &w, TICK);
        if holdfast_sim::movement::swimming(&w, &s) {
            wet += 1;
            if steps(&w, &s, 0.0) >= STEPS {
                loud += 1
            }
        }
    }
    assert!(wet > 0 && loud >= 4, "{loud} loud ticks of {wet} in the water");
}

fn heard_for(input: MoveInput, hop: bool) -> (u32, u32, u32) {
    let w = open();
    let (mut s, mut near, mut far, mut n) = (spawn(0.0, 0.0, 0.0), Heard::default(), Heard::default(), (0, 0, 0));
    let mut edge = Heard::default();
    for _ in 0..192 {
        step(&mut s, &input, &w, TICK)
    }
    for _ in 0..640 {
        let jump = hop && s.grounded;
        step(&mut s, &MoveInput { jump, ..input }, &w, TICK);
        let reach = steps(&w, &s, input.yaw);
        n.0 += u32::from(hear(&mut near, [s.x + 8.0, 1.6, s.z], [s.x, s.y, s.z], reach, 0.0, &HEAR));
        n.1 += u32::from(hear(&mut far, [s.x + 30.0, 1.6, s.z], [s.x, s.y, s.z], reach, 0.0, &HEAR));
        n.2 += u32::from(hear(&mut edge, [s.x + 44.0, 1.6, s.z], [s.x, s.y, s.z], reach, 0.0, &HEAR));
    }
    n
}

#[test]
fn hopping_is_no_quieter_than_running() {
    let sprint = MoveInput { forward: 1.0, sprint: true, ..IDLE };
    let (run, hop) = (heard_for(sprint, false), heard_for(sprint, true));
    assert!(
        run.0 > 560 && run.1 > 400 && run.2 > 400 && hop.0 + 40 >= run.0 && hop.1 + 40 >= run.1 && hop.2 + 40 >= run.2,
        "running {run:?}, hopping {hop:?}"
    );
    let soft = heard_for(MoveInput { forward: 1.0, stance: Stance::Crouch, ..IDLE }, false);
    assert!(soft.0 > 0 && soft.0 < hop.0 && soft.1 == 0, "crouched {soft:?}");
}

#[test]
fn a_shot_is_heard_as_shots_are_fired() {
    let fire = |far: f64, reach: f64, gap: u32| {
        let mut h = Heard::default();
        (0..640u32).find(|t| {
            let shot = t % gap == 0 && bang(&mut h, EAR, [far, 1.6, 0.0], reach, 0.0, &HEAR);
            hear(&mut h, EAR, [far, 1.6, 0.0], 0.0, 0.0, &HEAR);
            shot
        })
    };
    let rifle = rifle();
    assert_eq!((fire(40.0, rifle, 640), fire(87.0, rifle, 640), fire(330.0, rifle, 640)), (Some(0), Some(0), Some(0)));
    assert_eq!((fire(335.0, rifle, 640), fire(400.0, rifle, 128)), (None, None));
    assert_eq!((fire(400.0, rifle, 6), fire(400.0, rifle, 30), fire(699.0, rifle, 20)), (Some(6), Some(30), Some(20)));
    assert_eq!(fire(701.0, rifle, 6), None);
    let mut h = Heard::default();
    assert!(bang(&mut h, EAR, [30.0, 1.6, 0.0], rifle, 0.0, &HEAR));
    assert!((0..64).all(|_| hear(&mut h, EAR, [30.0, 1.6, 0.0], STEPS, 0.0, &HEAR)));
    assert!(!(0..65).any(|_| hear(&mut h, EAR, [30.0, 1.6, 0.0], 0.0, 0.0, &HEAR)) && h.charge == 0.0);
    assert!(!hear(&mut h, EAR, [30.0, 1.6, 0.0], STEPS, 0.0, &HEAR));
}

#[test]
fn a_bot_hears_the_rifle_to_its_range_eased_as_a_player_hears_it() {
    let heard = |far: f64| placed_by(far, 3 * gap()).is_some();
    assert_eq!(rifle(), 700.0);
    assert!(heard(665.0) && !heard(707.0));
    let at = |far: f64| [far, 1.6, 0.0];
    for far in [5.0, 100.0, 350.0, 650.0] {
        let eased = shot_loudness(EAR, at(far), 700.0) / loudness(EAR, at(far), 700.0);
        assert!((eased - (1.0 - (far / 700.0_f64).powi(4))).abs() < 1e-12, "{far} m");
    }
    assert_eq!((shot_loudness(EAR, at(700.0), 700.0), shot_loudness(EAR, at(5.0), 0.0)), (0.0, 0.0));
}

#[test]
fn the_rifle_fired_at_its_rate_is_placed_by_its_third_shot_near_the_edge_of_its_range_and_never_past_it() {
    let reach = rifle();
    let by = placed_by(0.95 * reach, 640);
    assert!(matches!(by, Some(2 | 3)), "placed by shot {by:?} at 95% of {reach} m, a shot every {} ticks", gap());
    assert_eq!(placed_by(reach + 0.5, 640), None);
}

#[test]
fn a_heard_body_is_expected_where_the_sound_came_from_and_still_has_to_be_seen() {
    let w = open();
    let finds = |s: &mut Seen, x: f64| {
        (1..640)
            .find(|_| {
                look(s, &w, EAR, 0.0, 0.0, &spawn(x, 0.0, -30.0), 0.0, &Default::default(), &SENSE, 1.0, TICK);
                s.notice >= 1.0
            })
            .unwrap()
    };
    let stranger = finds(&mut Seen::default(), 0.0);
    let mut s = Seen::default();
    heard(&mut s, [1.0, 0.0, -30.0]);
    assert!(s.known && s.notice == 0.0 && s.at == [1.0, 0.0, -30.0]);
    let expected = finds(&mut s, 0.0);
    assert!(expected > 1 && expected * 2 < stranger, "{expected} ticks expected, {stranger} a stranger");
    let (mut s, mut fresh) = (Seen::default(), Seen::default());
    heard(&mut s, [1.0, 0.0, -30.0]);
    assert_eq!(finds(&mut s, 12.0), finds(&mut fresh, 12.0));
    let mut s = Seen::default();
    heard(&mut s, [1.0, 0.0, -30.0]);
    for _ in 0..(64.0 * SENSE.forget) as usize + 1 {
        look(&mut s, &w, EAR, 3.0, 0.0, &spawn(0.0, 0.0, -30.0), 0.0, &Default::default(), &SENSE, 1.0, TICK)
    }
    assert!(!s.known);
}

#[test]
fn a_sound_is_lost_in_a_din_of_others() {
    let (at, rifle) = (|far: f64| [far, 1.6, 0.0], rifle());
    assert_eq!(
        (loudness(EAR, at(4.0), STEPS), loudness(EAR, at(7.0), 700.0), loudness(EAR, at(41.0), STEPS)),
        (10.0, 100.0, 0.0)
    );
    let through = |far: f64, din: f64| {
        let mut h = Heard::default();
        (0..640).any(|_| hear(&mut h, EAR, at(far), STEPS, din, &HEAR))
    };
    let steps_at = |far: f64| loudness(EAR, at(far), STEPS);
    assert!(
        through(4.0, 0.0)
            && through(4.0, steps_at(4.0))
            && through(4.0, 2.0 * steps_at(4.0))
            && !through(4.0, 3.0 * steps_at(4.0))
    );
    let four = [steps_at(4.0); 4];
    assert_eq!((0..4).map(|i| through(4.0, din(&four, i, 0.0))).collect::<Vec<_>>(), [true, false, false, false]);
    assert!((0..3).all(|i| through(4.0, din(&four[..3], i, 0.0))));
    let fight = [steps_at(4.0), shot_loudness(EAR, at(2.0), rifle), steps_at(15.0)];
    assert_eq!(
        (din(&fight, 1, 0.0), through(4.0, din(&fight, 0, 0.0)), through(15.0, din(&fight, 2, 0.0))),
        (0.0, false, false)
    );
    assert_eq!(
        (din(&[], 0, 0.0), din(&[3.0], 0, 0.0), din(&[3.0], 0, 2.0), din(&[3.0, 1.0], 1, 2.0)),
        (0.0, 0.0, 2.0, 5.0)
    );

    let (mine, squad) = (own(STEPS_SPRINT, &HEAR), [steps_at(3.0), steps_at(3.0), steps_at(4.0), steps_at(10.0)]);
    assert!(!through(10.0, din(&squad, 3, mine)) && through(10.0, din(&[steps_at(10.0)], 0, 0.0)));
    let alone = |far: f64, reach: f64| through(far, din(&[steps_at(far)], 0, own(reach, &HEAR)));
    assert!(
        alone(6.0, STEPS)
            && !alone(12.0, STEPS)
            && alone(12.0, STEPS_SOFT)
            && alone(39.0, 0.0)
            && !alone(7.0, STEPS_SPRINT)
    );
    assert_eq!((own(0.0, &HEAR), own(STEPS, &HEAR)), (0.0, 10.0));
    let mut h = Heard::default();
    assert!(bang(&mut h, EAR, at(150.0), rifle, din(&[shot_loudness(EAR, at(150.0), rifle)], 0, 0.0), &HEAR));
    let mut h = Heard::default();
    assert!(!bang(
        &mut h,
        EAR,
        at(150.0),
        rifle,
        din(&[shot_loudness(EAR, at(150.0), rifle)], 0, own(rifle, &HEAR)),
        &HEAR
    ));
    let mut h = Heard::default();
    assert!(!bang(&mut h, EAR, at(60.0), rifle, shot_loudness(EAR, at(2.0), rifle), &HEAR) && h.charge == 0.0);
    assert!(bang(&mut h, EAR, at(60.0), rifle, steps_at(4.0), &HEAR));
    let mut h = Heard::default();
    assert!((0..64).any(|_| hear(&mut h, EAR, at(15.0), STEPS, 0.0, &HEAR)));
    assert!(!(0..65).any(|_| hear(&mut h, EAR, at(15.0), STEPS, 100.0, &HEAR)) && h.charge == 0.0);
}

#[test]
fn a_climb_a_vault_and_a_fall_are_heard() {
    let w = World {
        boxes: vec![Bx { min: [-1.0, 0.0, -6.0], max: [1.0, 1.0, -5.5] }],
        floor: 0.0,
        terrain: None,
        ..Default::default()
    };
    let fwd = MoveInput { forward: 1.0, ..IDLE };
    let (mut s, mut h, mut over, mut lost) = (spawn(0.0, 0.0, 0.0), Heard::default(), 0, 0);
    for t in 0..256 {
        let key = MoveInput { mantle: t > 96 && s.z < -4.9, ..fwd };
        step(&mut s, &key, &w, TICK);
        let on = hear(&mut h, [s.x + 15.0, 1.6, s.z], [s.x, s.y, s.z], steps(&w, &s, 0.0), 0.0, &HEAR);
        if s.traverse.is_some() {
            over += 1;
            assert_eq!(steps(&w, &s, 0.0), STEPS_SPRINT);
            if h.charge >= 1.0 && !on {
                lost += 1
            }
        }
    }
    assert!(over > 10 && lost == 0 && s.z < -5.5, "{over} ticks over the crate, at z {:.1}", s.z);
    let mut s = spawn(40.0, 8.0, 0.0);
    let mut fell = 0;
    for _ in 0..96 {
        step(&mut s, &IDLE, &w, TICK);
        if !s.grounded && s.vx.hypot(s.vz) < 0.5 && s.vy < -3.0 {
            fell += 1;
            assert!(steps(&w, &s, 0.0) >= STEPS)
        }
    }
    assert!(fell > 0 && s.y < 1.0, "fell for {fell} ticks to {:.1}", s.y);
}

fn keys() -> impl Iterator<Item = (f64, f64)> {
    [-1.0, 0.0, 1.0].into_iter().flat_map(|f| [-1.0, 0.0, 1.0].map(|r| (f, r)))
}

#[test]
fn a_part_way_move_goes_no_faster_than_a_walk_unless_it_is_heard() {
    let (w, step_of) = (open(), |n: i32| n as f64 / holdfast_sim::input::STICK_STEPS);
    let mut fast = Vec::new();
    for f in -127..=127 {
        for r in [0, 20, 60, 90, 127] {
            for sprint in [false, true] {
                let input = MoveInput { forward: step_of(f), right: step_of(r), sprint, ..IDLE };
                let mut s = spawn(0.0, 0.0, 0.0);
                for _ in 0..256 {
                    step(&mut s, &input, &w, TICK)
                }
                let pace = holdfast_sim::movement::gait(&w, &s, 0.0);
                if pace > 2.1 + 1e-9 && steps(&w, &s, 0.0) < STEPS {
                    fast.push((f, r, sprint, (pace * 100.0).round() / 100.0))
                }
            }
        }
    }
    assert!(
        fast.is_empty(),
        "{} faster than a walk and as quiet, such as {:?}",
        fast.len(),
        &fast[..fast.len().min(6)]
    );
}

#[test]
fn the_keys_move_and_sound_as_pinned() {
    use holdfast_sim::movement::{store, MoveState, STATE_LEN};
    let hash_move = |s: &MoveState| {
        let mut a = [0.0; STATE_LEN];
        store(s, &mut a);
        let mut h = holdfast_sim::world::MixHasher::new();
        for v in a[..if a[17] != 0.0 { 30 } else { 18 }].iter().chain(&a[30..]) {
            h.num(*v);
        }
        h.0
    };
    let w = open();
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    let mut n = 0u64;
    let mut s = spawn(0.0, 0.0, 0.0);
    for (f, r) in keys() {
        for (sprint, walk, stance) in [
            (false, false, Stance::Stand),
            (true, false, Stance::Stand),
            (false, true, Stance::Stand),
            (true, true, Stance::Stand),
            (false, false, Stance::Crouch),
        ] {
            for t in 0..192 {
                let on = !(96..128).contains(&t) || t % 3 == 0;
                let input = MoveInput {
                    forward: if on { f } else { 0.0 },
                    right: if on { r } else { 0.0 },
                    yaw: n as f64 * 1e-3 % 3.0,
                    sprint,
                    walk,
                    stance,
                    jump: t == 150,
                    ..IDLE
                };
                step(&mut s, &input, &w, TICK);
                for v in [hash_move(&s) as u64, steps(&w, &s, input.yaw).to_bits()] {
                    h = (h ^ v).wrapping_mul(0x100_0000_01b3)
                }
                n += 1;
            }
        }
    }
    assert_eq!((n, h), (8640, 15048408145731840616), "ticks, and every one's body and steps");
}
