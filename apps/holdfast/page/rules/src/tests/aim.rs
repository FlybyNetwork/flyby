use holdfast_sim::aim::{aim, off_by, react_seen, toward, Aim, AIM};
use holdfast_sim::movement::TICK;
use holdfast_sim::player::PITCH_LIMIT;
use holdfast_sim::rng::Rng;

const DEG: f64 = std::f64::consts::PI / 180.0;

fn flick(turn: f64, skill: f64, seed: u32) -> (f64, f64, f64, f64, u32) {
    let (mut a, mut rng) = (Aim::default(), Rng::new(seed));
    let (mut on, mut past, mut fastest, mut still) = (None, 0.0f64, 0.0f64, 0);
    for t in 0..128 {
        let before = a.yaw;
        aim(&mut a, Some((turn, 0.0)), 1, &AIM, skill, &mut rng, TICK);
        if a.yaw == before && still == t {
            still += 1
        }
        fastest = fastest.max((a.yaw - before).abs() / TICK);
        past = past.max(a.yaw - turn);
        if off_by(&a, (turn, 0.0)) > 2.0 * DEG {
            on = None
        } else if on.is_none() {
            on = Some(f64::from(t + 1) * TICK)
        }
    }
    (on.expect("settles on the target"), past, fastest, off_by(&a, (turn, 0.0)), still)
}

#[test]
fn a_turn_waits_a_moment_then_lands_near_and_is_put_right() {
    for seed in 1..=20 {
        for (skill, lo, hi, rest) in [(1.0, 0.35, 1.0, 0.1), (0.5, 0.4, 1.2, 0.3), (0.0, 0.45, 1.6, 1.0)] {
            let (on, past, fastest, end, still) = flick(90.0 * DEG, skill, seed);
            assert!(on > lo && on < hi, "skill {skill} seed {seed}: on target after {on} s");
            assert!(past < 20.0 * DEG && fastest <= AIM.turn + 1e-9, "skill {skill}: {past} rad past, {fastest} rad/s");
            assert!(end < rest * DEG, "skill {skill}: still {end} rad off after two seconds");
            assert!(
                f64::from(still) * TICK >= AIM.react[0] - TICK,
                "skill {skill} seed {seed}: moved after {still} ticks"
            );
        }
    }
    assert!((1..=20).any(|seed| flick(90.0 * DEG, 1.0, seed).1 > 0.5 * DEG));
    assert!((1..=20).any(|seed| flick(90.0 * DEG, 1.0, seed).1 <= 0.0));
    let mut waits: Vec<u32> = (1..=20).map(|seed| flick(90.0 * DEG, 0.5, seed).4).collect();
    waits.sort();
    waits.dedup();
    assert!(waits.len() >= 4, "reaction ticks {waits:?}");
    let mean = |turn: f64, skill: f64| (1..=20).map(|seed| flick(turn, skill, seed).0).sum::<f64>() / 20.0;
    assert!(mean(10.0 * DEG, 1.0) < mean(120.0 * DEG, 1.0) && mean(90.0 * DEG, 1.0) < mean(90.0 * DEG, 0.0));
}

#[test]
fn nothing_is_on_target_at_once() {
    let (mut a, mut rng) = (Aim::default(), Rng::new(3));
    aim(&mut a, Some((1.0, 0.3)), 1, &AIM, 1.0, &mut rng, TICK);
    assert!(off_by(&a, (1.0, 0.3)) > 0.9 && a.yaw.abs() <= AIM.turn * TICK, "{a:?}");
}

fn following(speed: f64, skill: f64) -> f64 {
    let mut sum = 0.0;
    for seed in 1..=20 {
        let (mut a, mut rng) = (Aim::default(), Rng::new(seed));
        for t in 0..320 {
            let want = (speed * f64::from(t) * TICK, 0.0);
            aim(&mut a, Some(want), 1, &AIM, skill, &mut rng, TICK);
            if t >= 64 {
                sum += off_by(&a, want) / (256.0 * 20.0)
            }
        }
    }
    sum
}

#[test]
fn a_moving_target_is_harder_than_a_still_one_and_skill_helps() {
    let (still, slow, fast) = (following(0.0, 0.5), following(0.3, 0.5), following(1.2, 0.5));
    assert!(still < 0.15 * DEG && slow > still && fast > slow * 2.0, "{still} {slow} {fast}");
    let (good, poor) = (following(1.2, 1.0), following(1.2, 0.0));
    assert!(good > 0.1 * DEG && good < poor && poor < 30.0 * DEG, "skill 1 {good}, skill 0 {poor}");
}

#[test]
fn a_followed_target_is_kept_up_with_in_steps_never_on_a_locked_line() {
    assert!(
        following(1.2, 1.0) < 4.0 * DEG && following(1.2, 0.0) < 8.0 * DEG,
        "{} {}",
        following(1.2, 1.0),
        following(1.2, 0.0)
    );
    let (mut a, mut rng, mut ups, mut behind) = (Aim::default(), Rng::new(5), 0, false);
    for t in 0..320 {
        let before = a.yaw;
        aim(&mut a, Some((0.3 * f64::from(t) * TICK, 0.0)), 1, &AIM, 0.5, &mut rng, TICK);
        let v = (a.yaw - before) / TICK;
        if t < 64 {
            continue;
        }
        if v < 0.8 * 0.3 {
            behind = true
        } else if v > 1.25 * 0.3 && behind {
            (ups, behind) = (ups + 1, false)
        }
    }
    assert!(ups >= 6, "{ups} catch-ups in four seconds");
    let (mut a, mut rng, mut sides) = (Aim::default(), Rng::new(4), [false; 2]);
    for t in 0..256 {
        aim(&mut a, Some((1.2 * f64::from(t) * TICK, 0.0)), 1, &AIM, 0.0, &mut rng, TICK);
        if t > 32 {
            sides[usize::from(a.off[0] > 0.0)] = true
        }
    }
    assert!(sides == [true, true]);
    let (mut a, mut rng, mut past) = (Aim::default(), Rng::new(4), 0.0f64);
    for _ in 0..64 {
        aim(&mut a, Some((0.0, 0.0)), 1, &AIM, 1.0, &mut rng, TICK)
    }
    for _ in 0..128 {
        aim(&mut a, Some((1.5, 0.0)), 1, &AIM, 1.0, &mut rng, TICK);
        past = past.max(a.yaw - 1.5)
    }
    assert!(past < 12.0 * DEG && off_by(&a, (1.5, 0.0)) < 0.3 * DEG, "{past} rad past, {} off", off_by(&a, (1.5, 0.0)));
    let before = a;
    aim(&mut a, Some((1.0, 0.0)), 1, &AIM, 1.0, &mut rng, 0.0);
    assert!(a.yaw == before.yaw && a.vel == before.vel && a.yaw.is_finite());
}

fn wobble(hold: f64, rush: bool) -> f64 {
    let mut sum = 0.0;
    for seed in 1..=10 {
        let (mut a, mut rng) = (Aim::default(), Rng::new(seed));
        a.hold = hold;
        for _ in 0..128 {
            aim(&mut a, Some((0.3, 0.0)), 1, &AIM, 0.5, &mut rng, TICK)
        }
        for _ in 0..128 {
            if rush {
                a.rush = 1.0
            }
            let was = a;
            aim(&mut a, Some((0.3, 0.0)), 1, &AIM, 0.5, &mut rng, TICK);
            sum += off_by(&a, (was.yaw, was.pitch)) / (1280.0 * TICK);
        }
    }
    sum
}

#[test]
fn the_hand_wobbles_at_rest_less_crouched_or_in_the_sights_and_more_after_a_sprint() {
    let (none, steady, stood, sprinted) =
        (wobble(0.0, false), wobble(0.33, false), wobble(1.0, false), wobble(1.0, true));
    assert!(
        none < steady && steady < stood && stood < sprinted,
        "no wobble {none}, crouched in the sights {steady}, standing {stood}, after a sprint {sprinted}"
    );
    assert!(stood < 2.0 * DEG && sprinted < 6.0 * DEG, "standing {stood} rad/s, after a sprint {sprinted}");
}

#[test]
fn the_view_turns_the_short_way_and_stays_inside_its_limits() {
    let (mut a, mut rng) = (Aim::default(), Rng::new(1));
    a.yaw = 3.0;
    let mut swept = 0.0;
    for _ in 0..128 {
        let before = a.yaw;
        aim(&mut a, Some((-3.0, 0.0)), 1, &AIM, 1.0, &mut rng, TICK);
        let step = a.yaw - before;
        swept += if step < -3.0 {
            step + std::f64::consts::TAU
        } else if step > 3.0 {
            step - std::f64::consts::TAU
        } else {
            step
        };
        assert!((-std::f64::consts::PI..std::f64::consts::PI).contains(&a.yaw));
    }
    assert!(swept > 0.2 && swept < 0.4 && off_by(&a, (-3.0, 0.0)) < DEG, "swept {swept}: {a:?}");
    for _ in 0..128 {
        aim(&mut a, Some((-3.0, 5.0)), 1, &AIM, 1.0, &mut rng, TICK);
        assert!(a.pitch.abs() <= PITCH_LIMIT)
    }
    assert!(a.pitch > PITCH_LIMIT - 0.1);
}

#[test]
fn the_same_seed_turns_the_same_way_and_with_nothing_to_look_at_the_view_comes_to_rest() {
    let run = |seed: u32| {
        let (mut a, mut rng) = (Aim::default(), Rng::new(seed));
        for t in 0..64 {
            aim(&mut a, Some((0.02 * f64::from(t), 0.2)), 1, &AIM, 0.3, &mut rng, TICK)
        }
        a
    };
    let (a, b, c) = (run(7), run(7), run(8));
    assert!(a.yaw == b.yaw && a.pitch == b.pitch && (a.yaw != c.yaw || a.pitch != c.pitch));
    let (mut a, mut rng) = (a, Rng::new(7));
    for _ in 0..64 {
        aim(&mut a, None, 1, &AIM, 0.3, &mut rng, TICK)
    }
    let rest = a;
    for _ in 0..64 {
        aim(&mut a, None, 1, &AIM, 0.3, &mut rng, TICK)
    }
    assert!(a.vel[0].abs() < 1e-3 && (a.yaw - rest.yaw).abs() < 1e-3 && a.off == [0.0, 0.0], "{a:?}");
}

#[test]
fn looking_at_a_point_uses_the_games_own_angles() {
    let eye = [0.0, 1.6, 0.0];
    let near = |a: (f64, f64), b: (f64, f64)| (a.0 - b.0).abs() < 1e-9 && (a.1 - b.1).abs() < 1e-9;
    assert!(near(toward(eye, [0.0, 1.6, -10.0]), (0.0, 0.0)));
    assert!(near(toward(eye, [-10.0, 1.6, 0.0]), (90.0 * DEG, 0.0)));
    assert!(near(toward(eye, [0.0, 11.6, -10.0]), (0.0, 45.0 * DEG)));
    let d = holdfast_sim::player::shot_direction(0.7, -0.3, (0.0, 0.0));
    assert!(near(toward(eye, [eye[0] + d[0] * 5.0, eye[1] + d[1] * 5.0, eye[2] + d[2] * 5.0]), (0.7, -0.3)));
}

fn switch(skill: f64, who: u32, rest: bool) -> (f64, f64) {
    let (mut time, mut past) = (0.0, 0.0);
    for seed in 1..=20 {
        let (mut a, mut rng) = (Aim::default(), Rng::new(seed));
        for t in 0..128 {
            aim(&mut a, Some((f64::from(t) * TICK, 0.0)), 1, &AIM, skill, &mut rng, TICK)
        }
        if rest {
            aim(&mut a, None, 1, &AIM, skill, &mut rng, TICK)
        }
        let (to, mut on, mut over) = (3.0, None, 0.0f64);
        for t in 0..128 {
            aim(&mut a, Some((to, 0.0)), who, &AIM, skill, &mut rng, TICK);
            over = over.max(a.yaw - to);
            if off_by(&a, (to, 0.0)) > 2.0 * DEG {
                on = None
            } else if on.is_none() {
                on = Some(f64::from(t + 1) * TICK)
            }
        }
        time += on.expect("settles") / 20.0;
        past += over / 20.0;
    }
    (time, past)
}

#[test]
fn another_target_is_a_new_turn_taken_after_a_moment_with_nothing_carried_over() {
    for skill in [0.0, 0.5, 1.0] {
        let (straight, rested) = (switch(skill, 2, false), switch(skill, 2, true));
        assert!(
            straight.0 < rested.0 + 0.1 && straight.1 < rested.1 + 1.5 * DEG,
            "skill {skill}: straight to it {straight:?}, after a rest {rested:?}"
        );
    }
}

#[test]
fn a_new_target_starts_with_its_own_miss_and_a_target_overhead_is_little_harder() {
    let mut brought = 0;
    for seed in 1..=20 {
        let (mut a, mut rng) = (Aim::default(), Rng::new(seed));
        for t in 0..128 {
            aim(&mut a, Some((3.0 * f64::from(t) * TICK, 0.0)), 1, &AIM, 0.0, &mut rng, TICK)
        }
        brought += usize::from(a.off[0].hypot(a.off[1]) > DEG);
        let at = (a.yaw, a.pitch);
        aim(&mut a, Some(at), 2, &AIM, 0.0, &mut rng, TICK);
        assert!(a.off[0].hypot(a.off[1]) < 0.01 * DEG, "seed {seed}: {:?}", a.off);
    }
    assert!(brought >= 10, "only {brought} of 20 had a miss to bring");
    let crossing = |up: bool, skill: f64| {
        let mut worst = 0.0f64;
        for seed in 1..=20 {
            let (mut a, mut rng) = (Aim::default(), Rng::new(seed));
            for t in 0..256 {
                let x = -10.0 + 5.0 * f64::from(t) * TICK;
                let want = toward([0.0; 3], if up { [x, 10.0, -0.5] } else { [x, 0.0, -10.0] });
                aim(&mut a, Some(want), 1, &AIM, skill, &mut rng, TICK);
                if t > 64 {
                    worst += off_by(&a, want) / (191.0 * 20.0)
                }
            }
        }
        worst
    };
    for skill in [0.0, 1.0] {
        let (over, level) = (crossing(true, skill), crossing(false, skill));
        assert!(over < level * 6.0 && over > level * 0.5, "skill {skill}: {over} rad off overhead, {level} rad level");
    }
}

#[test]
fn a_long_tick_settles_as_short_ones_do() {
    for (dt, ticks) in [(TICK, 128), (1.0 / 30.0, 60), (1.0 / 15.0, 30), (0.1, 20), (0.25, 8)] {
        let (mut a, mut rng) = (Aim::default(), Rng::new(2));
        for _ in 0..ticks {
            aim(&mut a, Some((1.5, 0.3)), 1, &AIM, 1.0, &mut rng, dt)
        }
        assert!(off_by(&a, (1.5, 0.3)) < 0.5 * DEG && a.vel[0].abs() < 0.2, "dt {dt}: {a:?}");
    }
}

#[test]
fn skill_outside_its_range_and_numbers_that_are_not_numbers_do_no_harm() {
    let run = |skill: f64| {
        let (mut a, mut rng) = (Aim::default(), Rng::new(9));
        for t in 0..96 {
            aim(&mut a, Some((0.01 * f64::from(t), 0.1)), 1, &AIM, skill, &mut rng, TICK)
        }
        (a.yaw, a.pitch)
    };
    assert!(run(1.5) == run(1.0) && run(-2.0) == run(0.0) && run(1.0) != run(0.0));
    let (mut a, mut rng) = (Aim::default(), Rng::new(9));
    for _ in 0..32 {
        aim(&mut a, Some((0.5, 0.1)), 1, &AIM, 1.0, &mut rng, TICK)
    }
    let before = (a.yaw, a.pitch);
    aim(&mut a, Some((0.5, 0.1)), 1, &AIM, f64::NAN, &mut rng, TICK);
    aim(&mut a, Some((0.5, 0.1)), 1, &AIM, 1.0, &mut rng, f64::INFINITY);
    aim(&mut a, Some((0.5, 0.1)), 1, &AIM, 1.0, &mut rng, f64::NAN);
    assert!((a.yaw, a.pitch) == before);
    aim(&mut a, Some((f64::NAN, 0.1)), 1, &AIM, 1.0, &mut rng, TICK);
    for _ in 0..64 {
        aim(&mut a, Some((0.5, 0.1)), 1, &AIM, 1.0, &mut rng, TICK)
    }
    assert!(a.yaw.is_finite() && off_by(&a, (0.5, 0.1)) < DEG);
}

#[test]
fn through_the_reaction_the_view_does_not_follow_a_moving_target() {
    for seed in 1..=8 {
        let (mut a, mut rng) = (Aim::default(), Rng::new(seed));
        let (mut t, mut most) = (0u32, 0.0f64);
        loop {
            aim(&mut a, Some((0.05 + 1.0 * f64::from(t) * TICK, 0.0)), 0, &AIM, 1.0, &mut rng, TICK);
            t += 1;
            if !a.reacting() {
                break;
            }
            most = most.max(a.yaw.abs());
        }
        assert!(f64::from(t) * TICK >= 0.15, "seed {seed}: reacted in {:.3} s", f64::from(t) * TICK);
        assert!(most < 0.01, "seed {seed}: the view went {most:.3} rad while it was still reacting");
        for _ in 0..32 {
            aim(&mut a, Some((0.05 + 1.0 * f64::from(t) * TICK, 0.0)), 0, &AIM, 1.0, &mut rng, TICK);
            t += 1
        }
        assert!(a.yaw > 0.05, "seed {seed}: never turned after reacting");
    }
}

fn seen_mid_turn(at: f64, seed: u32) -> f64 {
    let (mut a, mut rng) = (Aim::default(), Rng::new(seed));
    let mut moving = 0;
    while moving < 2 {
        let before = a.yaw;
        aim(&mut a, Some((1.6, 0.0)), 1, &AIM, 1.0, &mut rng, TICK);
        if a.yaw != before {
            moving += 1
        }
    }
    react_seen(&mut a, 2, (at, 0.0), 0.96, &AIM, 1.0, &mut rng);
    let from = a.yaw;
    while a.reacting() {
        aim(&mut a, Some((at, 0.0)), 2, &AIM, 1.0, &mut rng, TICK)
    }
    a.yaw - from
}

#[test]
fn a_body_seen_mid_turn_is_not_turned_away_from_while_reacting() {
    for seed in 1..=20 {
        let away = seen_mid_turn(-0.5, seed);
        assert!(away.abs() < 0.01, "seed {seed}: the view went {away:.3} rad on, off the body it saw");
        let toward_it = seen_mid_turn(2.0, seed);
        assert!(toward_it > 0.5, "seed {seed}: a move toward the body seen went only {toward_it:.3} rad");
    }
}
