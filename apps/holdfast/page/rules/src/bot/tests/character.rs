use super::*;

#[test]
fn a_bot_of_the_middle_character_plays_the_shared_rules() {
    assert_eq!(Character::MIDDLE.rules(&BOT), BOT);
}

fn crate_aside() -> World {
    World {
        boxes: vec![crate::movement::Bx { min: [1.0, 0.0, -2.5], max: [2.5, 2.5, -1.0] }],
        floor: 0.0,
        terrain: None,
        ..Default::default()
    }
}

#[test]
fn a_defensive_bot_hurt_ends_its_series_after_one_burst() {
    use crate::nav::NAV;
    let w = crate_aside();
    let nav = Nav::build(&w, -10.0, 10.0, -30.0, 10.0, &NAV);
    let after = |defence: f64, health: f64| {
        ticks_set(
            &w,
            &nav,
            [0.0, 0.0, 0.0],
            15.0,
            15.0,
            false,
            Phase::Burst,
            TICK / 2.0,
            7,
            1,
            |b, me| {
                (b.character, b.bursts) = (Character { aggression: 0.5, defence }, 2);
                me.health = health
            },
            |_, _| true,
        )
        .phase
    };
    let line = HURT * MAX_HEALTH;
    assert_eq!(after(1.0, line - 0.1), Phase::Move, "under its hurt share with cover in reach, it fired on");
    assert_eq!(after(1.0, line + 0.1), Phase::Pause, "over its hurt share, it ended the series");
    assert_eq!(after(0.5, 1.0), Phase::Pause, "a bot of middle defence ended its series hurt");
}

#[test]
fn a_defensive_bot_hurt_in_the_pause_takes_cover_instead_of_the_next_burst() {
    use crate::nav::NAV;
    let w = crate_aside();
    let nav = Nav::build(&w, -10.0, 10.0, -30.0, 10.0, &NAV);
    let after = |hit: bool| {
        ticks_set(
            &w,
            &nav,
            [0.0, 0.0, 0.0],
            15.0,
            15.0,
            false,
            Phase::Pause,
            0.3,
            7,
            60,
            |b, _| b.character = Character { aggression: 0.5, defence: 1.0 },
            |b, me| {
                if hit && b.phase_for < 0.15 {
                    me.health = 30.0
                }
                b.phase != Phase::Pause
            },
        )
        .phase
    };
    assert_eq!(after(false), Phase::Burst, "unhurt, it did not open the next burst");
    assert_eq!(after(true), Phase::Move, "hurt in the pause, it opened the next burst");
}

#[test]
fn a_defensive_bot_hurt_with_nowhere_to_hide_fires_on() {
    use crate::nav::NAV;
    use std::cell::RefCell;
    let w = World { floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -10.0, 10.0, -50.0, 10.0, &NAV);
    let ch = Character { aggression: 0.5, defence: 1.0 };
    let most = ch.rules(&BOT).pause[1];
    for far in [40.0, 15.0] {
        for seed in 1..=8 {
            let seen = RefCell::new(Vec::new());
            let b = ticks_set(
                &w,
                &nav,
                [0.0, 0.0, 0.0],
                far,
                15.0,
                false,
                Phase::Burst,
                TICK / 2.0,
                seed,
                (most / TICK).ceil() as u32 + 2,
                |b, me| {
                    (b.character, b.bursts) = (ch, 2);
                    me.health = 50.0
                },
                |b, _| {
                    seen.borrow_mut().push((b.phase, b.why));
                    seen.borrow().len() > 1 && b.phase == Phase::Burst
                },
            );
            let seen = seen.into_inner();
            assert_eq!(
                b.phase,
                Phase::Burst,
                "{far} m, seed {seed}: no next burst within its longest pause, {most} s: {seen:?}"
            );
            assert!(
                seen.iter().all(|&(p, why)| p != Phase::Move && !why.contains("close")),
                "{far} m, seed {seed}: it moved off or closed in: {seen:?}"
            );
        }
    }
}

#[test]
fn a_hurt_bot_taking_cover_hides_and_does_not_fire_from_beside_it() {
    let (w, nav) = corner_lane();
    let (mut cases, mut bad) = (0, Vec::new());
    for i in 0..70 {
        for k in 0..24 {
            let at = [-3.5 + i as f64 * 0.1, 0.0, -3.9 + k as f64 * 0.1];
            let threat = eye_point(&spawn(at[0], 0.0, at[2] - 40.0), 0.0, &w);
            let mut b = Bot::steady(7);
            b.take_cover(&nav, &w, &spawn(at[0], 0.0, at[2]), threat, false, &BOT);
            if b.cover.is_none() || b.hide {
                continue;
            }
            cases += 1;
            let hurt = ticks_set(
                &w,
                &nav,
                at,
                40.0,
                15.0,
                false,
                Phase::Burst,
                TICK / 2.0,
                7,
                1,
                |b, me| {
                    (b.character, b.bursts) = (Character { aggression: 0.5, defence: 1.0 }, 2);
                    me.health = 20.0
                },
                |_, _| true,
            );
            if hurt.phase != Phase::Move || (hurt.cover.is_some() && !hurt.hide) {
                bad.push(((at[0], at[2]), hurt.phase, hurt.cover, hurt.hide))
            }
        }
    }
    assert!(cases > 0, "no place where a bot between bursts fires from beside cover");
    assert!(
        bad.is_empty(),
        "of {cases} places, hurt it made for a spot to fire from (place, phase, cover, hid): {bad:?}"
    );
}

#[test]
fn the_most_aggressive_bot_still_steps_aside_between_bursts() {
    use crate::nav::NAV;
    let w = World { floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -10.0, 10.0, -30.0, 10.0, &NAV);
    let steps = |aggression: f64| {
        (1..=32)
            .filter(|&seed| {
                ticks_set(
                    &w,
                    &nav,
                    [0.0, 0.0, 0.0],
                    15.0,
                    15.0,
                    false,
                    Phase::Pause,
                    0.2,
                    seed,
                    1,
                    |b, _| (b.character, b.bursts, b.flip_in) = (Character { aggression, defence: 0.5 }, 1, 0.0),
                    |_, _| true,
                )
                .step_for
                    > 0.0
            })
            .count()
    };
    let (quick, middle) = (steps(1.0), steps(0.5));
    assert!(
        quick >= 8 && middle == 0,
        "of 32 seeds, {quick} of the most aggressive and {middle} of the middle stepped aside"
    );
}

fn corner_lane() -> (World, Nav) {
    use crate::movement::Bx;
    use crate::nav::NAV;
    let rows = [(-60.0, -14.0), (-11.5, -4.0), (-1.5, 10.0)];
    let boxes = rows
        .iter()
        .flat_map(|&(z0, z1)| {
            [Bx { min: [-3.75, 0.0, z0], max: [-1.25, 2.6, z1] }, Bx { min: [1.25, 0.0, z0], max: [3.75, 2.6, z1] }]
        })
        .collect();
    let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -20.0, 20.0, -50.0, 10.0, &NAV);
    (w, nav)
}

#[test]
fn an_aggressive_bot_fires_longer_bursts_and_a_careful_one_a_steady_ones() {
    for far in [BOT.long + 0.1, BOT.long - 0.1, BOT.held + 0.1] {
        assert_eq!(sizes_as(Temper::Careful, far, 30.0), sizes(far, 30.0), "careful at {far} m");
        let (steady, bold) = (sizes(far, 30.0), sizes_as(Temper::Aggressive, far, 30.0));
        assert_eq!(bold[0], steady[0] + 1, "aggressive at {far} m: {bold:?} against {steady:?}");
        assert!(bold.last() > steady.last(), "aggressive at {far} m: {bold:?} against {steady:?}");
    }
    assert_eq!(sizes_as(Temper::Aggressive, 3.0, 3.0), vec![3], "more than the magazine holds");
}

#[test]
fn bots_draw_a_mix_of_tempers_from_their_seeds_and_the_draw_moves_no_other() {
    let n = |t: Temper| (1..=600u32).filter(|&s| Bot::new(s).temper == t).count();
    for t in [Temper::Careful, Temper::Steady, Temper::Aggressive] {
        assert!((160..=240).contains(&n(t)), "{t:?}: {} of 600", n(t))
    }

    for seed in 1..=50 {
        let (a, b) = (Bot::new(seed), Bot::steady(seed));
        assert_eq!(
            (a.skill, a.quick, a.habits.hold, a.hunt_side),
            (b.skill, b.quick, b.habits.hold, b.hunt_side),
            "seed {seed}"
        );
    }
}
