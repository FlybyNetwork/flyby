use super::*;

fn on_open_ground(shot: bool, set: impl Fn(&mut Bot)) -> (Phase, &'static str) {
    let (phase, why, _) = on_ground(Vec::new(), shot, |b, _| set(b));
    (phase, why)
}

#[test]
fn a_bot_shot_from_a_body_just_gone_keeps_its_strafe_side_or_stands_inside_the_burst() {
    let fired = |b: &mut Bot, _: &mut Player| {
        (b.side, b.since_shot, b.seen[0].age, b.foes[0].gone, b.foes[0].hit) = (-1.0, 0.05, TICK, 0.0, 0.3)
    };
    let (_, why, open) = on_ground(Vec::new(), false, fired);
    assert!(why == "out:blink-off-line" && open.right < -0.5, "with room it did not step left: {why} {open:?}");
    let (_, why, walled) =
        on_ground(vec![crate::movement::Bx { min: [-2.0, 0.0, -3.0], max: [-0.6, 3.0, 3.0] }], false, fired);
    assert!(
        why == "out:blink-off-line" && walled.right <= 0.0,
        "walled on its side it stepped the other way: {why} {walled:?}"
    );
}

#[test]
fn a_bot_arriving_where_a_shooter_out_of_view_sees_it_does_not_stop_there_to_fire() {
    let arrive = |b: &mut Bot| {
        (b.phase, b.cover, b.hide, b.phase_for, b.engaged) =
            (Phase::Move, Some([0.0, 0.0, 0.0]), false, TICK / 2.0, true)
    };
    let (shot, quiet) = (on_open_ground(true, arrive), on_open_ground(false, arrive));
    println!("ARRIVING: shot {shot:?}, quiet {quiet:?}");
    assert!(!matches!(shot.0, Phase::Settle | Phase::Burst), "stopped to fire in the shooter's view: {shot:?}");
    assert_eq!(quiet.0, Phase::Settle, "with nobody else about it did not stop to fire: {quiet:?}");
}

#[test]
fn a_bot_whose_target_comes_back_into_view_where_a_shooter_out_of_view_sees_it_does_not_stop_there_to_fire() {
    let pause = |b: &mut Bot| (b.phase, b.phase_for, b.engaged) = (Phase::Pause, 5.0, false);
    let (shot, quiet) = (on_open_ground(true, pause), on_open_ground(false, pause));
    println!("BACK IN VIEW: shot {shot:?}, quiet {quiet:?}");
    assert!(!matches!(shot.0, Phase::Settle | Phase::Burst), "stopped to fire in the shooter's view: {shot:?}");
    assert!(
        matches!(quiet.0, Phase::Settle | Phase::Burst),
        "with nobody else about it did not stop to fire: {quiet:?}"
    );
}

#[test]
fn a_bot_arriving_from_a_step_aside_with_no_cover_stops_to_fire() {
    let stepped =
        |b: &mut Bot| (b.phase, b.cover, b.hide, b.phase_for, b.engaged) = (Phase::Move, None, false, TICK / 2.0, true);
    let shot = on_open_ground(true, stepped);
    assert_eq!(shot.0, Phase::Settle, "stepped about again without firing: {shot:?}");
}

#[test]
fn a_bot_holding_at_its_spot_hit_from_out_of_view_by_another_body_moves() {
    use crate::movement::Bx;
    for bx in [
        vec![Bx { min: [-3.0, 0.0, -6.0], max: [3.0, 3.0, -5.0] }],
        vec![Bx { min: [-3.0, 0.0, -6.0], max: [3.0, 3.0, -5.0] }, Bx { min: [1.0, 0.0, 2.0], max: [4.0, 3.0, 3.0] }],
    ] {
        let held = |b: &mut Bot, _: &mut Player| {
            (b.phase, b.phase_for, b.cover, b.hide, b.engaged) = (Phase::Move, 1.5, Some([0.0, 0.0, 0.0]), false, true);
            (b.seen[0].age, b.foes[0].gone) = (0.2, 0.2);
            b.struck([0.0, Stance::Stand.eye(), 15.0], 1);
        };
        let (phase, why, out) = on_ground(bx.clone(), true, held);
        assert!(
            out.forward != 0.0 || out.right != 0.0,
            "{} boxes: stood in the shooter's line ({phase:?} {why})",
            bx.len()
        );
    }
}

#[test]
fn a_bot_lining_up_at_its_spot_hit_from_behind_by_another_body_moves() {
    let (phase, why, out) = on_ground(vec![], true, |b, _| {
        (b.phase, b.phase_for, b.cover, b.hide, b.engaged) = (Phase::Move, 1.5, Some([0.0, 0.0, 0.0]), false, true);
        b.seen[0].notice = 0.3;
        b.struck([0.0, Stance::Stand.eye(), 15.0], 1);
    });
    assert!(out.forward != 0.0 || out.right != 0.0, "stood in the shooter's line ({phase:?} {why})");
}

#[test]
fn a_bot_lining_up_puts_off_its_targets_hits_for_a_reaction_at_most() {
    use crate::input::packed;
    use crate::nav::NAV;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    use std::f64::consts::PI;
    let w = World { floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -30.0, 30.0, -30.0, 30.0, &NAV);
    let m = Match { world: &w, seed: 7 };
    let foe = player_spawn(1.0, 0.0, 0.0, -20.0, false);
    let threat = eye_point(&foe.mv, PI, &w);
    let mut late = Vec::new();
    for seed in 1..=8u32 {
        let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
        me.mv.grounded = true;
        let mut b = Bot::steady(seed);
        (b.seen, b.heard, b.place_in, b.foes) =
            (vec![Seen::default(); 2], vec![Heard::default(); 2], vec![0.0; 2], vec![NO_FOE; 2]);
        b.seen[0] = Seen { notice: 0.3, known: true, at: [0.0, 0.0, -20.0], age: 0.0, ..Seen::default() };
        (b.fresh, b.target, b.against, b.engaged) = (false, Some(0), Some(0), true);
        (b.phase, b.phase_for, b.cover, b.hide, b.peek) = (Phase::Move, 3.0, Some([0.0, 0.0, 0.0]), false, None);
        (b.aim.yaw, b.aim.pitch) = toward(eye_point(&me.mv, 0.0, &w), threat);
        let mut off = None;
        for tick in 1..=(2.5 / TICK) as u32 {
            b.seen[0].notice = b.seen[0].notice.min(0.3);
            if tick % 8 == 1 {
                b.struck(threat, 0)
            }
            let others = [
                Some(Body { mv: &foe.mv, yaw: PI, pitch: 0.0, facing: PI, gait: Default::default(), shot: 0.0 }),
                None,
            ];
            let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
            assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
            if b.why == "threat:hit-unseen" || me.mv.x.hypot(me.mv.z) > 0.5 {
                off = Some(tick as f64 * TICK);
                break;
            }
        }
        if off.is_none_or(|t| t > REACT_DELAY[1] + 8.0 * TICK + 0.4) {
            late.push((seed, off))
        }
    }
    assert!(
        late.is_empty(),
        "stood under its target's fire past a reaction and its next hit (seed, off at s): {late:?}"
    );
}

#[test]
fn a_bot_coming_out_after_a_peek_hit_answers_its_targets_hits_after_a_reaction() {
    use crate::input::packed;
    use crate::nav::NAV;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    use std::f64::consts::PI;
    let w = World { floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -30.0, 30.0, -30.0, 30.0, &NAV);
    let m = Match { world: &w, seed: 7 };
    let foe = player_spawn(1.0, 0.0, 0.0, -20.0, false);
    let threat = eye_point(&foe.mv, PI, &w);
    let mut late = Vec::new();
    for seed in 1..=8u32 {
        let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
        me.mv.grounded = true;
        let mut b = Bot::steady(seed);
        (b.seen, b.heard, b.place_in, b.foes) =
            (vec![Seen::default(); 2], vec![Heard::default(); 2], vec![0.0; 2], vec![NO_FOE; 2]);
        b.seen[0] = Seen { notice: 0.3, known: true, at: [0.0, 0.0, -20.0], age: 0.0, ..Seen::default() };
        (b.fresh, b.target, b.against, b.engaged, b.peek_hit) = (false, Some(0), Some(0), true, true);
        let spot = Some([12.0, 0.0, 0.0]);
        (b.phase, b.phase_for, b.cover, b.hide, b.peek) = (Phase::Move, 3.0, spot, false, None);
        (b.aim.yaw, b.aim.pitch) = toward(eye_point(&me.mv, 0.0, &w), threat);
        let mut off = None;
        for tick in 1..=(2.0 / TICK) as u32 {
            b.seen[0].notice = b.seen[0].notice.min(0.3);
            if tick % 8 == 1 {
                b.struck(threat, 0)
            }
            let others = [
                Some(Body { mv: &foe.mv, yaw: PI, pitch: 0.0, facing: PI, gait: Default::default(), shot: 0.0 }),
                None,
            ];
            let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
            assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
            if b.why == "threat:hit-unseen" || b.cover != spot {
                off = Some(tick as f64 * TICK);
                break;
            }
        }
        if off.is_none_or(|t| t > REACT_DELAY[1] + 8.0 * TICK + 0.1) {
            late.push((seed, off))
        }
    }
    assert!(
        late.is_empty(),
        "took its target's hits on its way out past a reaction and its next hit (seed, answered at s): {late:?}"
    );
}

#[test]
fn a_bot_hit_at_its_peek_spot_by_its_target_breaks_off() {
    use crate::input::packed;
    use crate::movement::Bx;
    use crate::nav::NAV;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    use std::f64::consts::PI;
    let foe = player_spawn(1.0, 0.0, 0.0, -20.0, false);
    let mut faults = Vec::new();
    for (bx, spot) in [
        (Bx { min: [-4.0, 0.0, -2.0], max: [-0.6, 3.0, -1.0] }, [0.0, 0.0]),
        (Bx { min: [-3.0, 0.0, -7.0], max: [3.0, 3.0, -5.0] }, [3.8, -4.0]),
    ] {
        let w = World { boxes: vec![bx], floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -30.0, 30.0, -30.0, 30.0, &NAV);
        let threat = eye_point(&foe.mv, PI, &w);
        let m = Match { world: &w, seed: 7 };
        for seed in 1..=24u32 {
            let mut me = player_spawn(2.0, spot[0], 0.0, spot[1], false);
            me.mv.grounded = true;
            let mut b = Bot::steady(seed);
            (b.seen, b.heard, b.place_in, b.foes) =
                (vec![Seen::default(); 2], vec![Heard::default(); 2], vec![0.0; 2], vec![NO_FOE; 2]);
            b.seen[0] = Seen { notice: 1.0, known: true, at: [0.0, 0.0, -20.0], age: 0.0, ..Seen::default() };
            (b.fresh, b.target, b.against, b.engaged) = (false, Some(0), Some(0), true);
            (b.phase, b.phase_for, b.cover, b.hide, b.peek) =
                (Phase::Settle, 0.0, Some([spot[0], 0.0, spot[1]]), false, None);
            (b.aim.yaw, b.aim.pitch) = toward(eye_point(&me.mv, 0.0, &w), threat);
            let (mut off_at, mut back_at, mut whys) = (None::<f64>, None::<f64>, Vec::new());
            for tick in 1..=(3.0 / TICK) as u32 {
                if tick == 1 {
                    b.struck(threat, 0)
                }
                let others = [
                    Some(Body { mv: &foe.mv, yaw: PI, pitch: 0.0, facing: PI, gait: Default::default(), shot: 0.0 }),
                    None,
                ];
                let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
                assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
                let t = tick as f64 * TICK;
                if whys.last().is_none_or(|w: &(f64, &str, Phase)| (w.1, w.2) != (b.why, b.phase)) {
                    whys.push((t, b.why, b.phase))
                }
                let (from_spot, hidden) = (
                    (me.mv.x - spot[0]).hypot(me.mv.z - spot[1]),
                    hidden_from(&w, [me.mv.x, me.mv.y, me.mv.z], threat),
                );
                if off_at.is_none() && (from_spot > 0.5 || hidden) {
                    off_at = Some(t)
                }
                if off_at.is_some() && back_at.is_none() && from_spot < 0.3 && !hidden {
                    back_at = Some(t)
                }
            }
            if off_at.is_none_or(|t| t > REACT_DELAY[1] + 0.4) {
                faults.push(format!("{spot:?} seed {seed}: off the line at {off_at:?} s; {whys:?}"))
            } else if back_at.is_some_and(|t| t < 2.0) {
                faults.push(format!(
                    "{spot:?} seed {seed}: off at {off_at:?} s, back out at the spot at {back_at:?} s; {whys:?}"
                ))
            }
        }
    }
    assert!(faults.is_empty(), "{} of 48 stood on the line they were hit on:\n{}", faults.len(), faults.join("\n"));
}

#[test]
fn a_bot_hit_from_out_of_view_mid_burst_moves_when_its_target_goes_from_view() {
    use crate::movement::Bx;
    for bx in [
        vec![Bx { min: [-3.0, 0.0, -6.0], max: [3.0, 3.0, -5.0] }],
        vec![Bx { min: [-3.0, 0.0, -6.0], max: [3.0, 3.0, -5.0] }, Bx { min: [1.0, 0.0, 2.0], max: [4.0, 3.0, 3.0] }],
    ] {
        for spot in [[0.0, 0.0, 0.0], [5.0, 0.0, 0.0]] {
            let firing = |b: &mut Bot, _: &mut Player| {
                (b.phase, b.phase_for, b.left, b.since_shot, b.cover, b.hide, b.engaged) =
                    (Phase::Burst, 1.0, 2, 0.1, Some(spot), false, true);
                (b.seen[0].age, b.foes[0].gone, b.foes[1].hit) = (TICK, 0.0, 0.1);
            };
            let (phase, why, out) = on_ground(bx.clone(), true, firing);
            assert!(
                out.forward != 0.0 || out.right != 0.0,
                "{} boxes, spot {spot:?}: stood in the shooter's line ({phase:?} {why})",
                bx.len()
            );
        }
    }
}

#[test]
fn a_bot_giving_up_its_run_with_its_shooter_out_of_view_does_not_hunt_into_it() {
    use crate::input::packed;
    use crate::movement::Bx;
    use crate::nav::NAV;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let w = World {
        boxes: vec![Bx { min: [-6.0, 0.0, -6.0], max: [6.0, 3.0, -5.0] }],
        floor: 0.0,
        terrain: None,
        ..Default::default()
    };
    let nav = Nav::build(&w, -30.0, 30.0, -30.0, 30.0, &NAV);
    let foe = player_spawn(1.0, 0.0, 0.0, -20.0, false);
    let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
    me.mv.grounded = true;
    let mut b = Bot::steady(7);
    (b.seen, b.heard, b.place_in, b.foes) =
        (vec![Seen::default(); 2], vec![Heard::default(); 2], vec![0.0; 2], vec![NO_FOE; 2]);
    b.seen[0] = Seen { notice: 1.0, known: true, at: [0.0, 0.0, -20.0], age: 0.5, ..Seen::default() };
    (b.foes[0].hit, b.foes[0].ages[0], b.foes[0].gone) = (0.5, 0.5, 0.5);
    (b.fresh, b.target, b.against, b.phase, b.cover, b.hide) =
        (false, Some(0), Some(0), Phase::Move, Some([8.0, 0.0, 4.0]), true);
    b.phase_for = b.time_for(BOT.hide, true);
    b.ran = Some(Run { s: 0.0, cap: Some(TICK / 2.0), there: None });
    let m = Match { world: &w, seed: 7 };
    let (mut gave, mut hunted, mut whys) = (None::<f64>, Vec::new(), Vec::new());
    for tick in 1..=(4.0 / TICK) as u32 {
        let others =
            [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }), None];
        let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
        assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
        let t = tick as f64 * TICK;
        if gave.is_none() && b.reacts.run_capped > 0 {
            gave = Some(t)
        }
        if whys.last().is_none_or(|w: &(f64, &str, Phase)| (w.1, w.2) != (b.why, b.phase)) {
            whys.push((t, b.why, b.phase))
        }
        if gave.is_some_and(|g| t - g + 2.0 * TICK < BOT.hold[0]) && b.why == "out:hunt" {
            hunted.push((t, b.goal))
        }
    }
    assert!(gave.is_some(), "the run was never given up (s, why, phase): {whys:?}");
    assert!(
        hunted.is_empty(),
        "gave its run up at {gave:?} s, then hunted the shooter (s, goal): {hunted:?}; (s, why, phase): {whys:?}"
    );
}

#[test]
fn a_bot_hit_by_its_target_and_a_shooter_out_of_view_with_no_cover_fights_on_where_it_is() {
    let pause = |b: &mut Bot| {
        (b.phase, b.phase_for, b.engaged) = (Phase::Pause, 5.0, false);
        (b.foes[0].hit, b.foes[0].ages[0]) = (0.3, 0.3)
    };
    let shot = on_open_ground(true, pause);
    assert!(matches!(shot.0, Phase::Settle | Phase::Burst), "stepped about while its target hit it: {shot:?}");
}

#[test]
fn a_bot_back_in_view_judges_where_it_stands_not_an_old_spot() {
    use crate::movement::Bx;
    let bx = vec![Bx { min: [8.0, 0.0, 1.0], max: [12.0, 3.0, 2.0] }];
    for spot in [Some([10.0, 0.0, 0.5]), None] {
        let (phase, why, _) = on_ground(bx.clone(), true, |b, _| {
            (b.phase, b.phase_for, b.engaged, b.cover) = (Phase::Pause, 5.0, false, spot)
        });
        assert!(
            !matches!(phase, Phase::Settle | Phase::Burst),
            "old spot {spot:?}: stopped to fire in the shooter's view ({phase:?} {why})"
        );
    }
}

#[test]
fn a_bot_hit_standing_in_the_open_is_never_left_upright_and_still() {
    let mag = gun_def(false, false).def.mag;
    for ammo in [mag, (mag * 0.5 - 2.0).floor()] {
        let mut over = Vec::new();
        for seed in 1..=40 {
            let ticks = duel_with(ammo, seed, 18.0, Some(Style::Stand), &[2], 4.0);
            let (mut run, mut most) = (0, 0);
            for t in &ticks[2..] {
                if !t.2 && t.1 < 0.3 && t.4 != Phase::Move {
                    run += 1;
                    most = most.max(run)
                } else {
                    run = 0
                }
            }
            if most as f64 * TICK > 1.0 {
                over.push((seed, most as f64 * TICK, ticks.last().unwrap().3))
            }
        }
        assert!(
            over.is_empty(),
            "ammo {ammo}: stood upright and still over a second after the hit (seed, s, style): {over:?}"
        );
    }
}

#[test]
fn a_bot_taking_a_new_target_where_a_shooter_out_of_view_sees_it_does_not_stop_there_to_fire() {
    for was in [None, Some(2)] {
        let got =
            on_open_ground(true, |b| (b.target, b.against, b.engaged, b.phase) = (was, was, false, Phase::Settle));
        println!("NEW TARGET from {was:?}: {got:?}");
        assert!(
            !matches!(got.0, Phase::Settle | Phase::Burst),
            "from {was:?}: stopped to fire in the shooter's view: {got:?}"
        );
    }
}
