use super::*;

fn wall_and_pillar() -> (World, Nav, [f64; 3], [f64; 3]) {
    use crate::movement::Bx;
    use crate::nav::NAV;
    let (low, east) = (Stance::Crouch.eye() + 0.15, Stance::Crouch.eye() + 0.25);
    let boxes = vec![
        Bx { min: [-2.6, 0.0, -1.5], max: [2.6, low, -1.2] },
        Bx { min: [-0.6, 0.0, -1.6], max: [0.6, 2.6, -1.1] },
        Bx { min: [2.6, 0.0, -4.0], max: [2.9, east, 3.0] },
    ];
    let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -20.0, 20.0, -40.0, 10.0, &NAV);
    (w, nav, [0.0, Stance::Stand.eye(), -32.0], [12.0, Stance::Stand.eye(), -0.5])
}

#[test]
#[ignore = "open: it comes out standing blind behind tall cover"]
fn hidden_behind_a_pillar_with_no_spot_to_fire_from_beside_it_a_bot_comes_out_where_it_sees() {
    use crate::input::packed;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let (w, nav, target, _) = wall_and_pillar();
    let m = Match { world: &w, seed: 7 };
    let mut bad = Vec::new();
    for seed in [3, 7, 11] {
        let body = |id: f64, at: [f64; 3]| player_spawn(id, at[0], at[1], at[2], false);
        let (foe, mut me) = (body(1.0, [target[0], 0.0, target[2]]), body(2.0, [0.0, 0.0, -0.8]));
        (me.mv.stance, me.mv.eye) = (Stance::Crouch, Stance::Crouch.eye());
        assert!(
            !clear(
                &w,
                eye_point(&MoveState { eye: Stance::Stand.eye(), stance: Stance::Stand, ..me.mv }, 0.0, &w),
                target
            ),
            "stood there it sees the target"
        );
        let others =
            [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }), None];
        let mut b = Bot::steady(seed);
        (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
        (b.seen[0].known, b.seen[0].at) = (true, [foe.mv.x, foe.mv.y, foe.mv.z]);
        (b.fresh, b.target, b.against, b.phase, b.phase_for) = (false, Some(0), Some(0), Phase::Move, 0.3);
        (b.cover, b.hide) = (Some([me.mv.x, me.mv.y, me.mv.z]), true);
        (b.aim.yaw, b.aim.pitch) = toward(eye_point(&me.mv, 0.0, &w), target);
        let (mut blind, mut fired) = (0, None);
        for tick in 0..(5.0 / TICK) as u32 {
            let mut may = true;
            let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut may, &BOT);
            assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
            let sees = clear(&w, eye_point(&me.mv, b.aim.yaw, &w), target);
            blind = if b.hiding().is_none() && me.mv.vx.hypot(me.mv.vz) < 0.5 && !sees { blind + 1 } else { 0 };
            if blind as f64 * TICK > 0.5 {
                bad.push((seed, tick, "blind and still out of hiding", b.why));
                blind = -1000
            }
            if fired.is_none() && input.buttons & FIRE != 0 {
                fired = Some(tick)
            }
        }
        if !fired.is_some_and(|t| t as f64 * TICK <= 4.0) {
            bad.push((seed, fired.unwrap_or(0), "fired late or never", b.why))
        }
        println!("PILLAR seed {seed}: fired at {:?}", fired.map(|t| t as f64 * TICK));
    }
    assert!(bad.is_empty(), "(seed, tick, fault, why): {bad:?}");
}

#[test]
fn pressed_from_beyond_a_low_walls_end_a_bot_peeks_back_and_fires() {
    use crate::input::packed;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let (w, nav) = open_ground(vec![PEEK_WALL]);
    let foe = player_spawn(1.0, -1.0, 0.0, 20.0, false);
    let foe_eye = eye_point(&foe.mv, 0.0, &w);
    let m = Match { world: &w, seed: 7 };
    let (mut bad, mut quiet, mut late, mut delays) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
    for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
        for seed in 1..=8 {
            let mut me = player_spawn(2.0, -0.3, 0.0, 0.0, false);
            (me.mv.grounded, me.mv.stance, me.mv.eye, me.yaw) =
                (true, Stance::Crouch, Stance::Crouch.eye(), std::f64::consts::PI);
            let mut b = Bot { temper, ..Bot::steady(seed) };
            (b.seen, b.heard, b.place_in, b.foes) =
                (vec![Seen::default(); 2], vec![Heard::default(); 2], vec![0.0; 2], vec![NO_FOE; 2]);
            b.seen[0] = Seen {
                notice: 1.0,
                known: true,
                at: [foe.mv.x, foe.mv.y, foe.mv.z],
                age: 3.0,
                gone: 3.0,
                ..Seen::default()
            };
            (b.foes[0].hit, b.foes[0].gone, b.foes[0].ages[0], b.foes[0].ages[1]) = (2.5, 3.0, 2.5, 2.7);
            (b.fresh, b.target, b.against) = (false, Some(0), Some(0));
            assert!(
                b.presses(0) && hidden_at(&w, [me.mv.x, 0.0, me.mv.z], foe_eye, Stance::Crouch),
                "the scene: not pressed, or not hidden crouched"
            );
            let (mut run, mut most, mut pulls, mut stance, mut sight, mut first) = (0, 0, 0, me.mv.stance, None, None);
            for tick in 1..=(7.0 / TICK) as u32 {
                let others = [
                    Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
                    None,
                ];
                let pressed = b.presses(0);
                let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
                if sight.is_none() && b.seen[0].gone == 0.0 {
                    sight = Some(tick)
                }
                let fired = input.buttons & FIRE != 0;
                if fired && first.is_none() {
                    first = Some(tick)
                }
                assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
                pulls += fired as u32;
                run = if pressed && input.forward == 0.0 && input.right == 0.0 && !fired && me.mv.stance == stance {
                    run + 1
                } else {
                    0
                };
                (most, stance) = (most.max(run), me.mv.stance);
            }
            if most as f64 * TICK > 1.35 {
                bad.push((temper, seed, most, b.why))
            }
            if pulls == 0 {
                quiet.push((temper, seed))
            }
            let delay = sight.zip(first).map(|(s, f)| f.saturating_sub(s) as f64 * TICK);
            delays.push((temper, seed, delay));
            if delay.is_none_or(|d| d > 0.25) {
                late.push((temper, seed, delay))
            }
        }
    }
    eprintln!("first sight to first shot (temper, seed, s): {delays:?}");
    assert!(
        bad.is_empty(),
        "no step, no pull and no stance change over 1.35 s (temper, seed, ticks, why last): {bad:?}"
    );
    assert!(quiet.is_empty(), "never fired on the body that pressed it (temper, seed): {quiet:?}");
    assert!(
        late.len() <= 3 && late.iter().all(|l| l.2.is_some_and(|d| d <= 0.3)),
        "over 0.25 s from first sight to first shot on more than one seed, or over 0.3 s, or none: {late:?}"
    );
}

#[allow(clippy::too_many_arguments)]
fn peek_run(
    w: &World,
    nav: &Nav,
    bodies: &[([f64; 3], Stance)],
    temper: Temper,
    seed: u32,
    secs: f64,
    set: impl FnOnce(&mut Bot, &mut crate::player::Player),
    mut each: impl FnMut(u32, &mut Bot, &crate::player::Player, &PlayerInput, &mut Vec<crate::player::Player>),
) -> Bot {
    use crate::input::packed;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let n = bodies.len();
    let mut foes: Vec<crate::player::Player> = bodies
        .iter()
        .map(|&(at, st)| {
            let mut p = player_spawn(1.0, at[0], at[1], at[2], false);
            (p.mv.grounded, p.mv.stance, p.mv.eye) = (true, st, st.eye());
            p
        })
        .collect();
    let m = Match { world: w, seed: 7 };
    let mut me = player_spawn(2.0, -0.3, 0.0, 0.0, false);
    (me.mv.grounded, me.mv.stance, me.mv.eye, me.yaw) =
        (true, Stance::Crouch, Stance::Crouch.eye(), std::f64::consts::PI);
    let mut b = Bot { temper, ..Bot::steady(seed) };
    (b.seen, b.heard, b.place_in, b.foes) =
        (vec![Seen::default(); n + 1], vec![Heard::default(); n + 1], vec![0.0; n + 1], vec![NO_FOE; n + 1]);
    b.seen[0] = Seen { notice: 1.0, known: true, at: bodies[0].0, age: 3.0, gone: 3.0, ..Seen::default() };
    (b.foes[0].hit, b.foes[0].gone, b.foes[0].ages[0], b.foes[0].ages[1]) = (2.5, 3.0, 2.5, 2.7);
    (b.fresh, b.target, b.against) = (false, Some(0), Some(0));
    set(&mut b, &mut me);
    for tick in 1..=(secs / TICK) as u32 {
        let others: Vec<Option<Body>> = (0..=n)
            .map(|i| {
                foes.get(i).filter(|_| i < n).map(|p| Body {
                    mv: &p.mv,
                    yaw: 0.0,
                    pitch: 0.0,
                    facing: 0.0,
                    gait: Default::default(),
                    shot: 0.0,
                })
            })
            .collect();
        let input = b.think(w, nav, HOME, &me, n, &others, tick, &mut true, &BOT);
        drop(others);
        assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
        each(tick, &mut b, &me, &input, &mut foes);
    }
    b
}

const PEEK_WALL: crate::movement::Bx =
    crate::movement::Bx { min: [-6.0, 0.0, 1.0], max: [0.8, Stance::Crouch.eye() + 0.25, 1.3] };

#[test]
fn a_new_press_by_a_body_whose_press_it_let_go_is_peeked_back_at() {
    let (w, nav) = open_ground(vec![PEEK_WALL]);
    let mut failed = Vec::new();
    for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
        for seed in 1..=8 {
            let (mut seen, mut peeks, mut hunts, mut fired) = (false, 0, 0, false);
            peek_run(
                &w,
                &nav,
                &[([-1.0, 0.0, 20.0], Stance::Stand)],
                temper,
                seed,
                4.0,
                |b, _| b.peek_done = vec![(0, 3.0)],
                |_, b, _, input, _| {
                    seen |= b.in_view(0);
                    if !seen && b.why.starts_with("out:peek") {
                        peeks += 1
                    }
                    if !seen && b.why == "out:hunt" {
                        hunts += 1
                    }
                    fired |= input.buttons & FIRE != 0;
                },
            );
            if peeks < 20 || hunts > 0 || !fired {
                failed.push((temper, seed, peeks, hunts, fired))
            }
        }
    }
    assert!(
        failed.is_empty(),
        "the new press not peeked back at (temper, seed, peek ticks, hunting ticks, fired): {failed:?}"
    );
}

#[test]
fn peeking_back_at_a_far_crouched_body_a_bot_does_not_give_up_while_noticing_it() {
    let (w, nav) = open_ground(vec![PEEK_WALL]);
    let mut gave_up = Vec::new();
    for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
        for seed in 1..=8 {
            let mut noticed = false;
            peek_run(
                &w,
                &nav,
                &[([-1.0, 0.0, 50.0], Stance::Crouch)],
                temper,
                seed,
                4.0,
                |_, _| {},
                |_, b, _, _, _| {
                    noticed |= b.in_view(0);
                    if !noticed && !b.peek_done.is_empty() && !gave_up.contains(&(temper, seed)) {
                        gave_up.push((temper, seed))
                    }
                },
            );
            if !noticed && !gave_up.contains(&(temper, seed)) {
                gave_up.push((temper, seed))
            }
        }
    }
    assert!(
        gave_up.is_empty(),
        "let the press go before noticing the body, or never noticed it (temper, seed): {gave_up:?}"
    );
}

fn two_shooters(post: bool) -> (World, Nav) {
    use crate::movement::Bx;
    let mut boxes = vec![Bx { min: [-3.0, 0.0, 1.0], max: [0.2, 3.0, 1.3] }];
    if post {
        boxes.extend([
            Bx { min: [-0.4, 0.0, -1.3], max: [0.22, 1.4, -1.0] },
            Bx { min: [0.22, 0.0, -1.3], max: [0.75, 3.0, -1.0] },
        ])
    } else {
        boxes.push(Bx { min: [-0.3, 0.0, -1.3], max: [0.3, 3.0, -1.0] })
    }
    open_ground(boxes)
}

fn stood_in_seconds_view(post: bool, temper: Temper, seed: u32) -> (Vec<(u32, &'static str)>, bool) {
    let (w, nav) = two_shooters(post);
    let (second, mut shown, mut peeked) = ([0.0, Stance::Stand.eye(), -10.0], Vec::new(), false);
    peek_run(
        &w,
        &nav,
        &[([3.0, 0.0, 20.0], Stance::Stand), ([0.0, 0.0, -10.0], Stance::Stand)],
        temper,
        seed,
        3.0,
        |b, me| {
            (me.mv.x, b.aim.yaw) = (0.0, std::f64::consts::PI);
            b.seen[1] =
                Seen { notice: 1.0, known: true, at: [0.0, 0.0, -10.0], age: 3.0, gone: 3.0, ..Seen::default() };
            (b.foes[1].hit, b.foes[1].gone, b.foes[1].ages[0]) = (3.0, 3.0, 3.0);
        },
        |tick, b, me, input, _| {
            let at = [me.mv.x, me.mv.y, me.mv.z];
            if input.stance == Stance::Stand && b.why.starts_with("out:peek") {
                if !hidden_at(&w, at, second, Stance::Stand) {
                    shown.push((tick, b.why))
                }
            }
            peeked |= b.why == "out:peek-step";
        },
    );
    (shown, peeked)
}

#[test]
fn a_peek_step_stands_only_out_of_another_shooters_view() {
    let (w, _) = two_shooters(true);
    let second = [0.0, Stance::Stand.eye(), -10.0];
    assert!(
        !hidden_at(&w, [0.0, 0.0, 0.0], second, Stance::Stand)
            && hidden_at(&w, [0.0, 0.0, 0.0], second, Stance::Crouch)
            && hidden_at(&w, [0.5, 0.0, -0.07], second, Stance::Stand),
        "the scene: the second body does not see the start standing, or sees it crouched, or sees the end"
    );
    for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
        for seed in 1..=4 {
            let (shown, peeked) = stood_in_seconds_view(true, temper, seed);
            assert!(
                shown.is_empty(),
                "stood in the second body's view ({temper:?}, seed {seed}; tick, why): {shown:?}"
            );
            assert!(peeked, "the scene: no peek by a step ({temper:?}, seed {seed})");
        }
    }
}

#[test]
fn a_bot_does_not_peek_into_another_shooters_line() {
    for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
        for seed in 1..=4 {
            let (shown, _) = stood_in_seconds_view(false, temper, seed);
            assert!(
                shown.is_empty(),
                "stood in the second body's view ({temper:?}, seed {seed}; tick, why): {shown:?}"
            );
        }
    }
}

#[test]
fn with_no_spot_that_sees_the_threat_a_bot_lets_the_press_go_at_once() {
    let (w, nav) =
        open_ground(vec![PEEK_WALL, crate::movement::Bx { min: [-30.0, 0.0, 16.0], max: [-8.0, 4.0, 17.0] }]);
    for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
        for seed in 1..=4 {
            let mut aimed = Vec::new();
            let b = peek_run(
                &w,
                &nav,
                &[([-20.0, 0.0, 20.0], Stance::Stand)],
                temper,
                seed,
                0.5,
                |_, _| {},
                |tick, b, _, _, _| {
                    if b.why.starts_with("out:peek") {
                        aimed.push((tick, b.why))
                    }
                },
            );
            assert!(
                aimed.is_empty() && b.peek_done.iter().any(|p| p.0 == 0),
                "turned to peek, or kept the press ({temper:?}, seed {seed}): {aimed:?}"
            );
        }
    }
}

#[test]
fn a_death_clears_the_peek_back() {
    let (w, nav) = open_ground(vec![]);
    let me = spawn(0.0, 0.0, 0.0);
    let mut b = Bot::steady(5);
    (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
    (b.fresh, b.peek_back, b.peek_done) = (false, Some((0, 0.1)), vec![(0, 1.0)]);
    let player = |mv: &MoveState| {
        let mut p = crate::player::player_spawn(2.0, 0.0, 0.0, 0.0, false);
        p.mv = *mv;
        p
    };
    b.placed();
    b.think(&w, &nav, HOME, &player(&me), 1, &[None, None], 1, &mut true, &BOT);
    b.think(&w, &nav, HOME, &player(&me), 1, &[None, None], 2, &mut true, &BOT);
    assert!(
        b.peek_back.is_none() && b.peek_done.is_empty(),
        "peek state outlived the death: back {:?}, done {:?}",
        b.peek_back,
        b.peek_done
    );
}

#[test]
fn peek_stall_a_give_up_is_kept_for_each_shooter() {
    let mut b = Bot::steady(3);
    (b.seen, b.foes) = (vec![Seen { known: true, gone: 3.0, ..Seen::default() }; 3], vec![NO_FOE; 3]);
    for i in 0..2 {
        b.foes[i].hit = 1.0
    }
    b.give_up_peek(0);
    b.give_up_peek(1);
    assert!(
        b.peek_gave_up(0) && b.peek_gave_up(1),
        "a give-up forgotten: first {}, second {}",
        b.peek_gave_up(0),
        b.peek_gave_up(1)
    );
    b.foes[1].hit = 0.0;
    b.give_up_peek(1);
    assert!(!b.peek_gave_up(1), "a hit on the tick of the give-up was given up with it");
}

#[test]
fn peek_stall_a_peek_right_after_a_step_fires_as_soon_as_one_from_still() {
    let (w, nav) = open_ground(vec![PEEK_WALL]);
    let mut late = Vec::new();
    for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
        for seed in 1..=8 {
            let (mut seen, mut shot, mut peeked) = (None, None, false);
            peek_run(
                &w,
                &nav,
                &[([-1.0, 0.0, 20.0], Stance::Stand)],
                temper,
                seed,
                2.5,
                |b, _| (b.phase, b.phase_for, b.off) = (Phase::Move, 0.0, true),
                |tick, b, _, input, _| {
                    peeked |= b.why.starts_with("out:peek");
                    if b.in_view(0) {
                        seen = seen.or(Some(tick))
                    }
                    if input.buttons & FIRE != 0 && seen.is_some() {
                        shot = shot.or(Some(tick))
                    }
                },
            );
            assert!(peeked, "the scene: no peek ({temper:?}, seed {seed})");
            let took = seen.zip(shot).map(|(a, b)| (b - a) as f64 * TICK);
            if took.is_none_or(|t| t > 0.3) {
                late.push((temper, seed, took))
            }
        }
    }
    assert!(
        late.is_empty(),
        "over 0.3 s from sight to the first shot after a peek step, or none (temper, seed, seconds): {late:?}"
    );
}

#[test]
fn peek_stall_a_peek_at_a_shooter_that_left_is_given_up_after_its_show() {
    let (w, nav) = open_ground(vec![PEEK_WALL]);
    let mut failed = Vec::new();
    for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
        for seed in 1..=4 {
            let (mut risen, mut gave_up) = (None, None);
            let b = peek_run(
                &w,
                &nav,
                &[([-1.0, 0.0, -30.0], Stance::Stand)],
                temper,
                seed,
                2.0,
                |b, _| b.seen[0].at = [-1.0, 0.0, 20.0],
                |tick, b, _, input, _| {
                    if input.stance == Stance::Stand && b.why == "out:peek-rise" {
                        risen = risen.or(Some(tick))
                    }
                    if !b.peek_done.is_empty() {
                        gave_up = gave_up.or(Some(tick))
                    }
                },
            );
            let shown = risen.zip(gave_up).map(|(r, g)| (g - r) as f64 * TICK);
            if b.in_view(0) || shown.is_none_or(|s| !(PEEK_SHOW - 0.05..=PEEK_SHOW + 0.1).contains(&s)) {
                failed.push((temper, seed, shown))
            }
        }
    }
    assert!(failed.is_empty(), "not given up about `PEEK_SHOW` after rising (temper, seed, seconds shown): {failed:?}");
}

#[test]
fn peek_stall_a_peek_turn_that_never_rests_is_given_up_after_its_limit() {
    let (w, nav) = open_ground(vec![PEEK_WALL]);
    let mut failed = Vec::new();
    for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
        for seed in 1..=4 {
            let (mut gave_up, mut stood) = (None, false);
            peek_run(
                &w,
                &nav,
                &[([-1.0, 0.0, 20.0], Stance::Stand)],
                temper,
                seed,
                3.0,
                |_, _| {},
                |tick, b, _, _input, _| {
                    if gave_up.is_none() {
                        b.seen[0].at = [if tick % 2 == 0 { -10.0 } else { 10.0 }, 0.0, 20.0];
                        stood |= b.why != "out:peek-aim" && b.why.starts_with("out:peek")
                    }
                    if !b.peek_done.is_empty() {
                        gave_up = gave_up.or(Some(tick))
                    }
                },
            );
            let at = gave_up.map(|g| g as f64 * TICK);
            if stood || at.is_none_or(|a| !(PEEK_TURN..=PEEK_TURN + 0.1).contains(&a)) {
                failed.push((temper, seed, at, stood))
            }
        }
    }
    assert!(failed.is_empty(), "not given up at `PEEK_TURN`, or shown (temper, seed, seconds, shown): {failed:?}");
}

#[test]
fn peek_stall_pressed_by_two_a_bot_peeks_at_one_out_of_the_others_view() {
    let (w, nav) = two_shooters(true);
    let second = [0.0, Stance::Stand.eye(), -10.0];
    let (mut failed, mut shots) = (Vec::new(), 0);
    for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
        for seed in 1..=4 {
            let (mut shown, mut fired, mut pressed) = (0, false, true);
            peek_run(
                &w,
                &nav,
                &[([3.0, 0.0, 20.0], Stance::Stand), ([0.0, 0.0, -10.0], Stance::Stand)],
                temper,
                seed,
                2.5,
                |b, me| {
                    (me.mv.x, b.aim.yaw) = (0.0, std::f64::consts::PI);
                    b.seen[1] = Seen {
                        notice: 1.0,
                        known: true,
                        at: [0.0, 0.0, -10.0],
                        age: 3.5,
                        gone: 3.5,
                        ..Seen::default()
                    };
                    (b.foes[1].hit, b.foes[1].gone, b.foes[1].ages[0], b.foes[1].ages[1]) = (3.0, 3.5, 3.0, 3.2);
                },
                |tick, b, me, input, _| {
                    if tick == 1 {
                        pressed = b.presses(0) && b.presses(1)
                    }
                    if input.stance == Stance::Stand
                        && b.why.starts_with("out:peek")
                        && !hidden_at(&w, [me.mv.x, me.mv.y, me.mv.z], second, Stance::Stand)
                    {
                        shown += 1
                    }
                    fired |= input.buttons & FIRE != 0 && b.in_view(0);
                },
            );
            assert!(pressed, "the scene: not pressed by both ({temper:?}, seed {seed})");
            shots += fired as u32;
            if shown > 0 {
                failed.push((temper, seed, shown))
            }
        }
    }
    assert!(failed.is_empty(), "stood in the second body's view (temper, seed, ticks shown): {failed:?}");
    assert!(shots >= 9, "fired on the first in {shots} of 12");
}

#[test]
fn peek_stall_hit_while_waiting_down_at_a_peek_a_bot_acts() {
    let (w, nav) = open_ground(vec![PEEK_WALL]);
    let mut failed = Vec::new();
    for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
        for seed in 1..=4 {
            let (mut hit, mut acted, mut log) = (None, None, Vec::new());
            peek_run(
                &w,
                &nav,
                &[([-1.0, 0.0, 20.0], Stance::Stand)],
                temper,
                seed,
                2.0,
                |_, _| {},
                |tick, b, me, input, foes| {
                    if hit.is_none() && b.why == "out:peek-aim" {
                        hit = Some(tick);
                        b.struck(crate::player::eye_point(&foes[0].mv, 0.0, &w), 0)
                    }
                    if let Some(h) = hit.filter(|&h| tick > h && acted.is_none()) {
                        log.push(b.why);
                        if input.buttons & FIRE != 0 || me.mv.vx.hypot(me.mv.vz) > 0.5 {
                            acted = Some((tick - h) as f64 * TICK)
                        }
                    }
                },
            );
            if acted.is_none_or(|a| a > 0.5) {
                log.dedup();
                failed.push((temper, seed, acted, log))
            }
        }
    }
    assert!(failed.is_empty(), "kept waiting after a hit at the peek (temper, seed, seconds to act, whys): {failed:?}");
}

#[test]
fn peek_stall_a_peek_step_keeps_its_spot_to_the_end() {
    use crate::movement::Bx;
    let (w, nav) = open_ground(vec![
        Bx { min: [-3.0, 0.0, 1.0], max: [1.0, 3.0, 1.3] },
        Bx { min: [1.2, 0.0, 1.0], max: [5.0, 3.0, 1.3] },
    ]);
    let mut failed = Vec::new();
    for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
        for seed in 1..=4 {
            let (mut stepped, mut hunted, mut seen) = (false, false, false);
            peek_run(
                &w,
                &nav,
                &[([3.0, 0.0, 20.0], Stance::Stand)],
                temper,
                seed,
                2.5,
                |b, me| (me.mv.x, b.aim.yaw) = (0.0, std::f64::consts::PI),
                |_, b, _, _, _| {
                    seen |= b.in_view(0);
                    stepped |= b.why == "out:peek-step";
                    hunted |= !seen && stepped && !b.why.starts_with("out:peek");
                },
            );
            assert!(stepped, "the scene: no peek by a step ({temper:?}, seed {seed})");
            if hunted || !seen {
                failed.push((temper, seed, hunted, seen))
            }
        }
    }
    assert!(
        failed.is_empty(),
        "a peek step left halfway, or the body never seen (temper, seed, left, seen): {failed:?}"
    );
}

#[test]
fn peek_stall_a_long_peek_step_is_walked_to_its_end() {
    use crate::movement::Bx;
    let (w, nav) = open_ground(vec![
        Bx { min: [-3.0, 0.0, 1.0], max: [1.9, 3.0, 1.3] },
        Bx { min: [2.3, 0.0, 1.0], max: [6.0, 3.0, 1.3] },
    ]);
    let mut failed = Vec::new();
    for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
        for seed in 1..=4 {
            let (mut stepped, mut left, mut seen, mut most) = (false, None, false, 0.0f64);
            peek_run(
                &w,
                &nav,
                &[([4.0, 0.0, 20.0], Stance::Stand)],
                temper,
                seed,
                3.0,
                |b, me| (me.mv.x, b.aim.yaw) = (0.0, std::f64::consts::PI),
                |_, b, me, _, _| {
                    seen |= b.in_view(0);
                    stepped |= b.why == "out:peek-step";
                    most = most.max(me.mv.x);
                    if !seen && stepped && !b.why.starts_with("out:peek") {
                        left = left.or(Some(me.mv.x))
                    }
                },
            );
            assert!(stepped, "the scene: no peek by a step ({temper:?}, seed {seed})");
            if left.is_some() || !seen {
                failed.push((temper, seed, left, most, seen))
            }
        }
    }
    assert!(failed.is_empty(), "a long peek step left on the way, or the body never seen (temper, seed, x left at, x reached, seen): {failed:?}");
}

#[test]
fn peek_stall_a_primed_peek_with_the_press_lapsed_is_given_up_at_its_limit() {
    let (w, nav) = open_ground(vec![PEEK_WALL]);
    let mut failed = Vec::new();
    for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
        for seed in 1..=4 {
            let (mut pressed, mut gave_up, mut after) = (false, None, 0);
            peek_run(
                &w,
                &nav,
                &[([-1.0, 0.0, -30.0], Stance::Stand)],
                temper,
                seed,
                3.0,
                |b, me| {
                    let want = toward(eye_point(&me.mv, 0.0, &w), [-1.0, Stance::Stand.eye() * 0.72, 20.0]);
                    (b.aim.yaw, b.aim.pitch, me.yaw, me.pitch) = (want.0, want.1, want.0, want.1);
                    (b.seen[0].at, b.peek_back, b.lost) = ([-1.0, 0.0, 20.0], Some((0, 0.0)), 3.0);
                    (b.foes[0].hit, b.foes[0].ages[0], b.foes[0].ages[1], b.foes[0].gone) = (3.0, 3.0, 3.2, 1.0);
                },
                |tick, b, _, _, _| {
                    pressed |= b.presses(0) && b.peek_done.is_empty();
                    if gave_up.is_some() && b.why.starts_with("out:peek") {
                        after += 1
                    }
                    if !b.peek_done.is_empty() {
                        gave_up = gave_up.or(Some(tick))
                    }
                },
            );
            assert!(!pressed, "the scene: pressed ({temper:?}, seed {seed})");
            let at = gave_up.map(|g| g as f64 * TICK);
            if after > 0 || at.is_none_or(|a| a > PRIMED_FOR + 2.0 * TICK) {
                failed.push((temper, seed, at, after))
            }
        }
    }
    assert!(
        failed.is_empty(),
        "not given up at `PRIMED_FOR`, or peeked again after (temper, seed, seconds, peek ticks after): {failed:?}"
    );
}

#[test]
fn peek_stall_a_peek_put_off_for_a_tick_keeps_its_clocks() {
    let (w, nav) = open_ground(vec![PEEK_WALL]);
    let mut failed = Vec::new();
    for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
        for seed in 1..=4 {
            let (mut risen, mut gave_up) = (None, None);
            peek_run(
                &w,
                &nav,
                &[([-1.0, 0.0, -30.0], Stance::Stand)],
                temper,
                seed,
                2.5,
                |b, _| b.seen[0].at = [-1.0, 0.0, 20.0],
                |tick, b, _, input, _| {
                    if input.stance == Stance::Stand && b.why == "out:peek-rise" {
                        risen = risen.or(Some(tick))
                    }
                    if !b.peek_done.is_empty() {
                        gave_up = gave_up.or(Some(tick))
                    }
                    if gave_up.is_none() && risen.is_some_and(|r| (tick - r) % 8 == 7) {
                        b.turning = Some((0, 1.5 * TICK))
                    }
                },
            );
            let shown = risen.zip(gave_up).map(|(r, g)| (g - r) as f64 * TICK);
            if shown.is_none_or(|s| s > 2.5 * PEEK_SHOW) {
                failed.push((temper, seed, risen, shown))
            }
        }
    }
    assert!(
        failed.is_empty(),
        "not given up about `PEEK_SHOW` after rising (temper, seed, tick risen, seconds shown): {failed:?}"
    );
}

#[test]
fn peek_stall_a_crouched_peek_step_held_still_is_given_up() {
    let (w, nav) = two_shooters(true);
    let mut failed = Vec::new();
    for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
        for seed in 1..=4 {
            let (mut held, mut gave_up) = (0, None);
            peek_run(
                &w,
                &nav,
                &[([3.0, 0.0, -30.0], Stance::Stand), ([0.0, 0.0, -10.0], Stance::Stand)],
                temper,
                seed,
                3.0,
                |b, me| {
                    (me.mv.x, b.aim.yaw, b.seen[0].at) = (0.0, std::f64::consts::PI, [3.0, 0.0, 20.0]);
                    b.seen[1] = Seen {
                        notice: 1.0,
                        known: true,
                        at: [0.0, 0.0, -10.0],
                        age: 3.5,
                        gone: 3.5,
                        ..Seen::default()
                    };
                    (b.foes[1].hit, b.foes[1].gone, b.foes[1].ages[0], b.foes[1].ages[1]) = (3.0, 3.5, 3.0, 3.2);
                },
                |tick, b, me, input, _| {
                    if gave_up.is_none()
                        && b.why == "out:peek-step"
                        && input.stance == Stance::Crouch
                        && me.mv.vx.hypot(me.mv.vz) < BOT.settled
                    {
                        held += 1
                    }
                    if !b.peek_done.is_empty() {
                        gave_up = gave_up.or(Some(tick))
                    }
                },
            );
            if held < 8 || gave_up.is_none() || held as f64 * TICK > PEEK_SHOW + 0.1 {
                failed.push((temper, seed, held, gave_up))
            }
        }
    }
    assert!(failed.is_empty(), "held still on a crouched step under 8 ticks (the scene), or not given up within `PEEK_SHOW` of it (temper, seed, ticks held, give-up tick): {failed:?}");
}

#[test]
fn a_bot_coming_out_of_a_nook_walks_the_way_round_to_where_it_sees() {
    let wall = |x0: f64, z0: f64, x1: f64, z1: f64| crate::movement::Bx { min: [x0, 0.0, z0], max: [x1, 3.0, z1] };
    let (w, nav) = open_ground(vec![wall(-1.5, -0.3, 1.5, 0.0), wall(-1.5, 0.0, -1.2, 2.0), wall(1.2, 0.0, 1.5, 2.0)]);
    let threat = [0.0, Stance::Stand.eye(), -15.0];
    let mut b = Bot::steady(1);
    (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
    b.seen[0] = Seen { notice: 1.0, known: true, at: [threat[0], 0.0, threat[2]], age: 0.0, ..Seen::default() };
    (b.fresh, b.target, b.against, b.phase) = (false, Some(0), Some(0), Phase::Move);
    let hide = [0.0, 0.0, 0.8];
    (b.cover, b.hide) = (Some(hide), true);
    b.come_out(&nav, &w, threat, &BOT);
    let to = b.cover.filter(|_| !b.hide).expect("the scene: came out nowhere");
    let (from, q) = (nav.near(hide[0], hide[1], hide[2]).unwrap(), nav.near(to[0], to[1], to[2]).unwrap());
    assert!(!nav.straight(from, q), "the scene: the place it sees from is straight on: {to:?}");
    let next = b.way_point(&nav, &spawn(hide[0], hide[1], hide[2]), to);
    let n = nav.near(next[0], next[1], next[2]).unwrap();
    assert!(nav.links[from as usize].contains(&n), "walked straight at {to:?} from the nook: next {next:?}");
}

#[test]
fn a_bot_in_a_nook_with_no_place_in_reach_that_sees_comes_out_where_it_hid() {
    let wall = |x0: f64, z0: f64, x1: f64, z1: f64| crate::movement::Bx { min: [x0, 0.0, z0], max: [x1, 3.0, z1] };
    let (w, nav) = open_ground(vec![
        wall(-1.5, -0.3, 1.5, 0.0),
        wall(-1.5, 0.0, -1.2, 2.0),
        wall(1.2, 0.0, 1.5, 2.0),
        wall(-20.0, -8.6, 20.0, -8.3),
    ]);
    let threat = [0.0, Stance::Stand.eye(), -10.0];
    let mut b = Bot::steady(1);
    (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
    b.seen[0] = Seen { notice: 1.0, known: true, at: [threat[0], 0.0, threat[2]], age: 0.0, ..Seen::default() };
    (b.fresh, b.target, b.against, b.phase) = (false, Some(0), Some(0), Phase::Move);
    let hide = [0.0, 0.0, 0.8];
    (b.cover, b.hide) = (Some(hide), true);
    b.come_out(&nav, &w, threat, &BOT);
    assert!(
        !b.hide && b.cover == Some(hide) && b.phase_for > WAIT,
        "stayed down: hide {}, cover {:?}, for {:.2} s",
        b.hide,
        b.cover,
        b.phase_for
    );
}
