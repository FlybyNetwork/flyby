use super::*;

fn finishing(seed: u32, gun: &str, far: f64, b_seen: bool, a_hits: bool) -> (usize, usize, bool, Option<usize>) {
    use crate::nav::NAV;
    use crate::player::player_spawn;
    let wall = (!b_seen).then_some(crate::movement::Bx { min: [-6.0, 0.0, 2.0], max: [6.0, 3.0, 3.0] });
    let w = World { boxes: wall.into_iter().collect(), floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -20.0, 20.0, -30.0, 20.0, &NAV);
    let body = |id: f64, x: f64, z: f64| player_spawn(id, x, 0.0, z, false);
    let (a, sb, me) =
        (body(1.0, 0.0, -far), if b_seen { body(3.0, 9.0, -12.0) } else { body(3.0, 0.0, 15.0) }, body(2.0, 0.0, 0.0));
    let mut me = me;
    me.ads = 1.0;
    let mut others: Vec<Option<Body>> = [&a, &sb]
        .iter()
        .map(|o| Some(Body { mv: &o.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }))
        .collect();
    others.push(None);
    let mut b = Bot::steady(seed);
    let first = (0..640).find(|&k| b.think(&w, &nav, HOME, &me, 2, &others, k, &mut true, &BOT).buttons & FIRE != 0);
    if !b_seen {
        others[1].as_mut().unwrap().shot = crate::weapons::SHOT_REACH
    }
    let first = first.unwrap_or_else(|| {
        panic!(
            "{gun} seed {seed} at {far} m, B seen {b_seen}: never fired; target {:?}, why {}, phase {:?}",
            b.target, b.why, b.phase
        )
    });
    assert_eq!(b.target, Some(0), "{gun} seed {seed}: fired first at another than A");
    let point = |eye: [f64; 3], o: &crate::player::Player| toward(eye, [o.mv.x, o.mv.y + o.mv.eye * 0.72, o.mv.z]);
    let (mut on_a, mut pulls, mut kept, mut to_b) = (0, 0, true, None);
    for k in 0..(6.0 / TICK) as u32 {
        let gone = k >= (3.0 / TICK) as u32;
        if gone {
            others[0] = None
        }
        if k % 16 == 0 {
            b.struck([sb.mv.x, sb.mv.y + sb.mv.eye, sb.mv.z], 1)
        }
        if a_hits && !gone && k % 32 == 8 {
            b.struck([a.mv.x, a.mv.y + a.mv.eye, a.mv.z], 0)
        }
        let out = b.think(&w, &nav, HOME, &me, 2, &others, first + 1 + k, &mut true, &BOT);
        if gone {
            if to_b.is_none() && b.target == Some(1) {
                to_b = Some(k as usize - (3.0 / TICK) as usize)
            }
            continue;
        }
        kept &= b.target == Some(0);
        if out.buttons & FIRE == 0 {
            continue;
        }
        let eye = eye_point(&me.mv, out.yaw, &w);
        let mut view = Aim::default();
        (view.yaw, view.pitch) = (out.yaw, out.pitch);
        pulls += 1;
        on_a += (off_by(&view, point(eye, &a)) < off_by(&view, point(eye, &sb))) as usize;
    }
    (on_a, pulls, kept, to_b)
}

#[test]
fn a_bot_finishes_a_near_fight_before_turning_to_another_that_hits_it() {
    let mut fails = Vec::new();
    let gun = "warden";
    for seed in 0..24 {
        let far = [3.0, 5.0, 7.0][seed as usize % 3];
        for (b_seen, a_hits) in [(true, false), (false, false), (true, true), (false, true)] {
            let (on_a, pulls, kept, to_b) = finishing(seed, gun, far, b_seen, a_hits);
            if !kept || on_a < pulls || pulls < 4 || to_b.is_none_or(|t| t as f64 * TICK > 2.0) {
                fails.push(format!("{gun} seed {seed} at {far} m, A hits {a_hits}, B {}: kept {kept}, {on_a} of {pulls} pulls on A, to B {to_b:?} ticks", if b_seen { "seen" } else { "unseen" }));
            }
        }
    }
    assert!(fails.is_empty(), "{} of 192 left A or never took B:\n{}", fails.len(), fails.join("\n"));
}

fn turned_to_sound(seed: u32, sound: &str, far: f64) -> Option<f64> {
    use crate::movement::{JOG, WALK};
    use crate::player::player_spawn;
    let (w, nav) = open_ground(Vec::new());
    let mut foe = player_spawn(1.0, 0.0, 0.0, far, false);
    (foe.mv.grounded, foe.mv.vx) = (
        true,
        match sound {
            "jog" => JOG,
            "walk" => WALK,
            _ => 0.0,
        },
    );
    let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
    me.mv.grounded = true;
    let mut b = Bot::steady(seed);
    (0..(6.0 / TICK) as u32).find_map(|k| {
        let shot = if sound == "shot" && k == 0 { crate::weapons::SHOT_REACH } else { 0.0 };
        let others =
            [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot }), None];
        let out = b.think(&w, &nav, HOME, &me, 1, &others, k + 1, &mut false, &BOT);
        let eye = eye_point(&me.mv, out.yaw, &w);
        (wrap_yaw(toward(eye, [foe.mv.x, foe.mv.y + 1.2, foe.mv.z]).0 - out.yaw).abs() < 0.35)
            .then_some(k as f64 * TICK)
    })
}

#[test]
fn a_sound_next_to_a_bot_is_turned_to_soon() {
    let mut bad = Vec::new();
    for (sound, mean_bar, bar) in [("jog", 0.9, 1.4), ("shot", 0.9, 1.4), ("walk", 2.1, 2.1)] {
        for far in [4.0, 7.0, 9.5, 15.0] {
            let times: Vec<Option<f64>> = (0..16).map(|seed| turned_to_sound(seed, sound, far)).collect();
            let got: Vec<f64> = times.iter().flatten().copied().collect();
            let mean = got.iter().sum::<f64>() / got.len().max(1) as f64;
            let worst = got.iter().copied().fold(0.0, f64::max);
            println!("{sound:6} {far:4} m: turned on {} of 16, mean {mean:.2} s, worst {worst:.2} s", got.len());
            if far < 10.0 && (got.len() < 16 || mean > mean_bar || worst > bar) {
                bad.push((sound, far, got.len(), (worst * 100.0).round() / 100.0))
            }
        }
    }
    assert!(bad.is_empty(), "(sound, m, seeds turned of 16, worst s): {bad:?}");
}

#[test]
fn a_press_lapses_once_its_shooter_is_seen_or_its_hits_are_old() {
    let pressing = |ages: (f64, f64), gone: f64| {
        let mut b = Bot::steady(5);
        b.seen.resize(2, Seen::default());
        b.foes.resize(2, NO_FOE);
        b.seen[1] = Seen { known: true, at: [0.0, 0.0, 12.0], age: gone, ..Default::default() };
        (b.foes[1].ages[0], b.foes[1].ages[1], b.foes[1].gone) = (ages.0, ages.1, gone);
        !b.pressing_eyes().is_empty()
    };
    assert!(pressing((0.1, 0.3), 5.0), "two fresh hits from a body unseen since: no press");
    assert!(
        pressing((PRESS_KEEP - 1.0, PRESS_KEEP - 0.8), PRESS_KEEP + 5.0),
        "unseen since, within PRESS_KEEP: no press"
    );
    assert!(!pressing((60.1, 60.3), 70.0), "two hits a minute ago still press");
    assert!(!pressing((3.1, 3.3), 1.0), "two hits from a body seen since still press");
    assert!(!pressing((0.1, 2.5), 5.0), "two hits further apart than SHOT_BY press");
}

fn hiding_picks(s: [f64; 2], p: [f64; 2], seen: usize, ticks: usize) -> Vec<Option<usize>> {
    threats(&[p, s], ticks, |k, b| {
        (b.phase, b.hide, b.due) = (Phase::Move, true, false);
        if k == 0 {
            show(b, 2, s, false)
        }
        if k % 60 == 1 || k % 60 == 2 {
            hit_by(b, 2, s)
        }
        if (10..10 + seen).contains(&k) {
            show(b, 1, p, true)
        } else if k >= 10 {
            show(b, 1, p, false)
        }
    })
}

#[test]
fn hiding_from_a_flanker_a_bot_keeps_it_past_the_dwell_against_a_far_body_one_behind_or_a_glimpse() {
    let s = [0.0, 15.0];
    for (p, seen) in [([20.0, 96.0], 200), ([2.0, -6.0], 200), ([2.0, 6.0], 1)] {
        let picks = hiding_picks(s, p, seen, 200);
        assert!(picks[3..].iter().all(|&t| t == Some(2)), "body at {p:?} seen {seen} ticks took the target: {picks:?}");
    }
}

#[test]
fn hit_twice_from_behind_a_bot_keeps_the_shooter_when_a_far_quiet_body_comes_into_view() {
    let (a, s) = ([0.0, -60.0], [0.0, 15.0]);
    let picks = threats(&[a, s], 120, |k, b| {
        if k == 0 {
            show(b, 2, s, false)
        }
        if k == 1 || k == 2 {
            hit_by(b, 2, s)
        }
        if k >= 10 {
            show(b, 1, a, true)
        }
    });
    assert!(picks[3..].iter().all(|&p| p == Some(2)), "left the shooter for the quiet body: {picks:?}");
}

#[test]
fn a_second_flanker_is_turned_to_while_the_first_is_noticed() {
    let (t, a, s) = ([0.0, -20.0], [15.0, 15.0], [-15.0, 15.0]);
    let picks = threats(&[t, a, s], 120, |k, b| {
        show(b, 1, t, true);
        if k == 0 {
            (show(b, 2, a, false), show(b, 3, s, false), b.force_notice(Some(true)));
        }
        if k == 1 {
            hit_by(b, 2, a)
        }
        if k == 10 || k == 20 {
            hit_by(b, 3, s)
        }
    });
    assert!(
        picks[20..=20 + (1.0 / TICK) as usize].contains(&Some(3)),
        "not turned to the second flanker within 1 s of its second hit: {picks:?}"
    );
}

#[test]
fn a_targets_blink_hit_does_not_stop_a_flanker_being_noticed() {
    let (t, a) = ([0.0, -20.0], [15.0, 15.0]);
    let (mut drawn, mut before, mut after) = (0, 0, 0);
    threats(&[t, a], 40, |k, b| {
        show(b, 1, t, !(10..15).contains(&k));
        if k == 0 {
            (show(b, 2, a, false), b.force_notice(Some(true)));
        }
        if k == 1 {
            hit_by(b, 1, t)
        }
        if k == 12 {
            hit_by(b, 1, t)
        }
        if k == 30 {
            (drawn, before) = (b.reacts.unseen, b.reacts.noticed);
            hit_by(b, 2, a)
        }
        if k == 31 {
            after = b.reacts.noticed
        }
    });
    assert_eq!(drawn, 0, "the target's blink hit was drawn as a flanker's");
    assert_eq!(after, before + 1, "the flanker's hit after the blink was not noticed");
}

#[test]
fn the_keep_down_holds_when_a_far_body_comes_into_view_to_the_side() {
    let w = World { boxes: vec![LOW_WALL], floor: 0.0, terrain: None, ..Default::default() };
    let (a, s) = ([98.0, 0.0], [0.0, -15.0]);
    let bodies = [None, Some(spawn(a[0], 0.0, a[1])), Some(spawn(s[0], 0.0, s[1]))];
    let (me, eye) = (spawn(0.0, 0.0, 0.0), [0.0, Stance::Stand.eye(), 0.0]);
    let mut b = Bot::steady(3);
    b.force_notice(Some(false));
    (b.seen, b.foes) = (vec![Seen::default(); 3], vec![NO_FOE; 3]);
    let ducked: Vec<bool> = (0..60)
        .map(|k| {
            if k == 0 {
                show(&mut b, 2, s, false)
            }
            if k >= 10 {
                show(&mut b, 1, a, true)
            }
            if k == 5 || k == 6 {
                hit_by(&mut b, 2, s)
            }
            let others: Vec<Option<Body>> = bodies
                .iter()
                .map(|m| {
                    m.as_ref().map(|mv| Body {
                        mv,
                        yaw: 0.0,
                        pitch: 0.0,
                        facing: 0.0,
                        gait: Default::default(),
                        shot: 0.0,
                    })
                })
                .collect();
            b.target = b.threat(&w, &others, &me, &Default::default(), eye);
            b.ducks(&w, [0.0, 0.0, 0.0])
        })
        .collect();
    assert!(ducked[8], "the scene: not kept down after the hits");
    assert!(ducked[8..].iter().all(|&d| d), "the keep-down ended (ticks 8 on): {:?}", &ducked[8..]);
}

#[test]
fn hiding_from_a_flanker_a_bot_takes_only_a_near_body_come_into_view_in_front_and_not_on_a_glimpse() {
    let s = [0.0, 15.0];
    let far = hiding_picks(s, [20.0, 96.0], 50, 60);
    assert!(far[3..40].iter().all(|&p| p == Some(2)), "a far quiet body took the target: {far:?}");
    let glimpse = hiding_picks(s, [2.0, 6.0], 1, 60);
    assert!(glimpse[3..].iter().all(|&p| p == Some(2)), "a one-tick sight took the target: {glimpse:?}");
    let near = hiding_picks(s, [2.0, 6.0], 50, 60);
    let to = near.iter().position(|&p| p == Some(1));
    assert!(
        to.is_some_and(|k| k <= 11 + (GLANCE / TICK).ceil() as usize),
        "a near body in front not taken in time: {near:?}"
    );
}

#[test]
fn the_keep_down_holds_through_a_blink_of_the_body_in_front() {
    let w = World { boxes: vec![LOW_WALL], floor: 0.0, terrain: None, ..Default::default() };
    let (a, s) = ([0.0, 20.0], [0.0, -15.0]);
    let bodies = [None, Some(spawn(a[0], 0.0, a[1])), Some(spawn(s[0], 0.0, s[1]))];
    let (me, eye) = (spawn(0.0, 0.0, 0.0), [0.0, Stance::Stand.eye(), 0.0]);
    let mut b = Bot::steady(3);
    b.force_notice(Some(false));
    (b.seen, b.foes) = (vec![Seen::default(); 3], vec![NO_FOE; 3]);
    let ducked: Vec<bool> = (0..40)
        .map(|k| {
            show(&mut b, 1, a, !(20..22).contains(&k));
            if k == 0 {
                show(&mut b, 2, s, false)
            }
            if k == 5 || k == 6 {
                hit_by(&mut b, 2, s)
            }
            let others: Vec<Option<Body>> = bodies
                .iter()
                .map(|m| {
                    m.as_ref().map(|mv| Body {
                        mv,
                        yaw: 0.0,
                        pitch: 0.0,
                        facing: 0.0,
                        gait: Default::default(),
                        shot: 0.0,
                    })
                })
                .collect();
            b.target = b.threat(&w, &others, &me, &Default::default(), eye);
            b.ducks(&w, [0.0, 0.0, 0.0])
        })
        .collect();
    assert!(ducked[8], "the scene: not kept down after the hits");
    assert!(ducked[8..].iter().all(|&d| d), "the keep-down ended (ticks 8 on): {:?}", &ducked[8..]);
}

fn switches(picks: &[Option<usize>]) -> usize {
    picks.windows(2).filter(|p| p[0] != p[1]).count()
}

#[test]
fn a_quiet_body_drifting_about_the_much_nearer_line_is_not_swung_to_and_from() {
    let hitter = [0.0, -15.0];
    for by in [0.3, 0.6, 1.0] {
        let (a, n) = (1.0f64, (12.0 / TICK) as usize);
        let picks = threats(&[hitter, [9.0 * a.sin(), -9.0 * a.cos()]], n, |k, b| {
            let r = 9.0 + by * (std::f64::consts::TAU * k as f64 * TICK / 1.6).sin();
            show(b, 1, hitter, true);
            show(b, 2, [r * a.sin(), -r * a.cos()], true);
            if k % 16 == 0 {
                hit_by(b, 1, hitter)
            }
        });
        println!("DRIFT {by} m: {} switches", switches(&picks));
        assert!(switches(&picks) <= 2, "drifting {by} m about 9 m: {} switches in 12 s", switches(&picks));
    }
}

#[test]
fn a_quiet_body_stepping_across_ten_metres_is_not_swung_to_and_from() {
    let (hitter, a) = ([0.0, -20.0], 1.0f64);
    let picks = threats(&[hitter, [0.0, 0.0]], (8.0 / TICK) as usize, |k, b| {
        let r = if (k as f64 * TICK / 0.8) as usize % 2 == 0 { 10.5 } else { 9.5 };
        show(b, 1, hitter, true);
        show(b, 2, [r * a.sin(), -r * a.cos()], true);
        if k % 16 == 0 {
            hit_by(b, 1, hitter)
        }
    });
    println!("TEN METRES: {} switches", switches(&picks));
    assert!(switches(&picks) <= 2, "{} switches in 8 s: {picks:?}", switches(&picks));
}

fn threats(at: &[[f64; 2]], ticks: usize, mut script: impl FnMut(usize, &mut Bot)) -> Vec<Option<usize>> {
    let w = World { floor: 0.0, terrain: None, ..Default::default() };
    let mut bodies: Vec<Option<MoveState>> =
        std::iter::once(None).chain(at.iter().map(|p| Some(spawn(p[0], 0.0, p[1])))).collect();
    let (me, eye) = (spawn(0.0, 0.0, 0.0), [0.0, Stance::Stand.eye(), 0.0]);
    let mut b = Bot::steady(3);
    b.force_notice(Some(false));
    (b.seen, b.foes) = (vec![Seen::default(); bodies.len()], vec![NO_FOE; bodies.len()]);
    (0..ticks)
        .map(|k| {
            script(k, &mut b);
            for (i, m) in bodies.iter_mut().enumerate() {
                if let Some(m) = m.as_mut().filter(|_| b.in_view(i)) {
                    (m.x, m.z) = (b.seen[i].at[0], b.seen[i].at[2])
                }
            }
            let others: Vec<Option<Body>> = bodies
                .iter()
                .map(|m| {
                    m.as_ref().map(|mv| Body {
                        mv,
                        yaw: 0.0,
                        pitch: 0.0,
                        facing: 0.0,
                        gait: Default::default(),
                        shot: 0.0,
                    })
                })
                .collect();
            b.target = b.threat(&w, &others, &me, &Default::default(), eye);
            b.target
        })
        .collect()
}
fn first_noticed(hits: usize, ticks: usize) -> Vec<(Option<(usize, f64)>, bool)> {
    let (a, sh) = ([0.0, -20.0], [3.0, 20.0]);
    let w = World { floor: 0.0, terrain: None, ..Default::default() };
    let bodies = [None, Some(spawn(a[0], 0.0, a[1])), Some(spawn(sh[0], 0.0, sh[1]))];
    let (me, eye) = (spawn(0.0, 0.0, 0.0), [0.0, Stance::Stand.eye(), 0.0]);
    (0..2000u32)
        .map(|seed| {
            let mut b = Bot::steady(seed);
            (b.seen, b.foes) = (vec![Seen::default(); 3], vec![NO_FOE; 3]);
            let (mut got, mut kept) = (None, true);
            for k in 0..ticks {
                show(&mut b, 1, a, true);
                if k % 32 == 0 && k < hits * 32 {
                    hit_by(&mut b, 2, sh)
                }
                let others: Vec<Option<Body>> = bodies
                    .iter()
                    .map(|m| {
                        m.as_ref().map(|mv| Body {
                            mv,
                            yaw: 0.0,
                            pitch: 0.0,
                            facing: 0.0,
                            gait: Default::default(),
                            shot: 0.0,
                        })
                    })
                    .collect();
                b.target = b.threat(&w, &others, &me, &Default::default(), eye);
                if got.is_none() && b.reacts.noticed > 0 {
                    got = Some((k / 32 + 1, b.heed.first().map_or(f64::NAN, |h| h.wait + OWN_TURN)))
                }
                kept &= b.target == Some(1);
            }
            (got, kept)
        })
        .collect()
}

#[test]
fn each_hit_from_out_of_view_in_a_fight_is_noticed_about_half_the_time_after_peoples_delays() {
    let runs = first_noticed(2, 128);
    let n = runs.len() as f64;
    let at = |h: usize| runs.iter().filter(|r| r.0.is_some_and(|g| g.0 == h)).count() as f64;
    let (first, second) = (at(1) / n, at(2) / (n - at(1)));
    let mut waits: Vec<f64> = runs.iter().filter_map(|r| r.0.map(|g| g.1)).collect();
    waits.sort_by(f64::total_cmp);
    let q = |p: f64| waits[(p * waits.len() as f64) as usize];
    let (neither, strayed) =
        (runs.iter().filter(|r| r.0.is_none()).count(), runs.iter().filter(|r| r.0.is_none() && !r.1).count());
    println!("NOTICED of {n}: first hit {first:.3}, the second given the first not {second:.3}; delays and own turn median {:.2} p75 {:.2} p90 {:.2} s (people 0.58 / 0.94 / 1.31); unnoticed off the body ahead {strayed}", q(0.5), q(0.75), q(0.9));
    assert!((0.46..=0.54).contains(&first), "first hit noticed {first:.3}");
    assert!((0.45..=0.55).contains(&second), "the second hit noticed {second:.3} after the first was not");
    for (p, people) in [(0.5, 0.58f64), (0.75, 0.94), (0.9, 1.31)] {
        assert!(
            (q(p) - people.max(OWN_TURN)).abs() <= 0.08,
            "delay and turn p{} {:.2} s, people {people} s",
            p * 100.0,
            q(p)
        )
    }
    assert_eq!(strayed, neither, "seeds that noticed neither hit and kept on the body in view");
}

fn show(b: &mut Bot, i: usize, p: [f64; 2], view: bool) {
    b.seen[i] = Seen {
        notice: if view { 1.0 } else { 0.0 },
        known: true,
        at: [p[0], 0.0, p[1]],
        age: if view { 0.0 } else { 0.1 },
        ..Seen::default()
    }
}
fn hit_by(b: &mut Bot, i: usize, p: [f64; 2]) {
    b.struck([p[0], Stance::Stand.eye(), p[1]], i)
}

#[test]
fn a_flanker_held_is_kept_while_its_hit_is_fresh_against_another_out_of_view() {
    let (a, sh) = ([0.0, -15.0], [0.0, 20.0]);
    let picks = threats(&[a, sh], 400, |k, b| {
        if k == 0 {
            show(b, 1, a, false);
            show(b, 2, sh, false)
        }
        if k == 0 || k == 10 {
            hit_by(b, 2, sh)
        }
        if k == 150 {
            hit_by(b, 1, a);
            hit_by(b, 2, sh)
        }
        if k == 166 {
            hit_by(b, 1, a)
        }
    });
    assert_eq!(picks[149], Some(2), "the scene: the flanker was not held");
    let kept = (150..150 + 127).all(|k| picks[k] == Some(2));
    assert!(kept, "left the flanker within SHOT_BY of its hit: {:?}", &picks[150..280]);
    assert_eq!(picks[399], Some(1), "the body that hit it twice never took over");
}

#[test]
fn a_better_class_takes_over_only_once_the_threat_has_been_held_its_dwell() {
    let (a, s) = ([0.0, -20.0], [15.0, 15.0]);
    for notice in [true, false] {
        let picks = threats(&[a, s], 80, |k, b| {
            show(b, 1, a, true);
            if k == 0 {
                (show(b, 2, s, false), b.force_notice(Some(notice)));
            }
            if k == 1 || k == 2 {
                hit_by(b, 2, s)
            }
        });
        let at = (DWELL / TICK) as usize;
        assert_eq!(
            (picks[0], picks[at - 1], picks[at]),
            (Some(1), Some(1), Some(2)),
            "noticed {notice}: picks about the dwell: {picks:?}"
        );
    }
}

#[test]
fn a_same_class_challenger_takes_over_with_two_more_hits_and_not_with_one() {
    let (a, s) = ([0.0, -20.0], [10.0, -20.0]);
    for (more, wins) in [(2, false), (3, true)] {
        let picks = threats(&[a, s], 100, |k, b| {
            show(b, 1, a, true);
            show(b, 2, s, true);
            if k == 1 {
                hit_by(b, 1, a)
            }
            if (2..2 + more).contains(&k) {
                hit_by(b, 2, s)
            }
        });
        let to = picks.iter().position(|&p| p == Some(2));
        assert_eq!(to.is_some(), wins, "{more} hits against one: picks {picks:?}");
        if wins {
            assert_eq!(to, Some((DWELL / TICK) as usize), "took over before or long after the dwell")
        }
    }
}

#[test]
fn a_first_hit_from_out_of_view_starts_no_turn_while_the_target_hitting_it_blinks_out_of_view() {
    let (a, s) = ([0.0, -20.0], [0.0, 20.0]);
    let picks = threats(&[a, s], 40, |k, b| {
        show(b, 1, a, !(10..25).contains(&k));
        if k == 1 {
            hit_by(b, 1, a)
        }
        if k == 12 {
            hit_by(b, 2, s)
        }
        assert!(b.turning.is_none() || k <= 12, "turned on tick {k}");
    });
    assert!(picks[1..].iter().all(|&p| p == Some(1)), "left its target: {picks:?}");
}

#[test]
fn a_body_hitting_it_in_view_is_taken_while_a_much_nearer_threat_is_held() {
    let a = 1.0f64;
    let (hitter, quiet, third) = ([0.0, -15.0], [8.0 * a.sin(), -8.0 * a.cos()], [-3.0 * a.sin(), -3.0 * a.cos()]);
    let mut bad = Vec::new();
    for after in [1usize, 10, 30, 50] {
        let mut took = None;
        let picks = threats(&[hitter, quiet, third], (5.0 / TICK) as usize, |k, b| {
            show(b, 1, hitter, true);
            show(b, 2, quiet, true);
            if k % 16 == 0 {
                hit_by(b, 1, hitter)
            }
            if took.is_none() && b.target == Some(2) {
                took = Some(k)
            }
            if let Some(k0) = took.filter(|&k0| k >= k0 + after) {
                show(b, 3, third, true);
                if (k - k0 - after) % 8 == 0 {
                    hit_by(b, 3, third)
                }
            }
        });
        let Some(k0) = took else {
            bad.push((after, None));
            continue;
        };
        let first = k0 + after;
        let to = picks[first..].iter().position(|&p| p == Some(3));
        println!("THIRD {after} ticks into the hold: taken {to:?} ticks after its first hit");
        if to.is_none_or(|t| t > 8) {
            bad.push((after, to))
        }
    }
    assert!(bad.is_empty(), "(ticks into the hold, ticks to take the third after its first hit): {bad:?}");
}

#[test]
fn a_much_nearer_threat_out_of_view_for_a_blink_is_not_swung_from() {
    let a = 1.0f64;
    let (hitter, quiet) = ([0.0, -15.0], [8.0 * a.sin(), -8.0 * a.cos()]);
    let every = (2.0 / TICK) as usize;
    let mut bad = Vec::new();
    for phase in [0usize, 37, 70, 101] {
        let picks = threats(&[hitter, quiet], (12.0 / TICK) as usize, |k, b| {
            show(b, 1, hitter, true);
            show(b, 2, quiet, (k + phase) % every >= 4);
            if k % 16 == 0 {
                hit_by(b, 1, hitter)
            }
        });
        println!("POST at {phase}: {} switches", switches(&picks));
        if switches(&picks) > 2 {
            bad.push((phase, switches(&picks)))
        }
    }
    assert!(bad.is_empty(), "(phase of the post, switches in 12 s): {bad:?}");
}

#[test]
fn a_much_nearer_threat_gone_from_view_for_good_is_let_go_at_once() {
    let a = 1.0f64;
    let (hitter, quiet, at) = ([0.0, -15.0], [8.0 * a.sin(), -8.0 * a.cos()], 200usize);
    let picks = threats(&[hitter, quiet], at + 60, |k, b| {
        show(b, 1, hitter, true);
        show(b, 2, quiet, k < at);
        if k % 16 == 0 {
            hit_by(b, 1, hitter)
        }
    });
    assert_eq!(picks[at - 1], Some(2), "the quiet body was not its threat: {picks:?}");
    let back = picks[at..].iter().position(|&p| p == Some(1));
    assert!(
        back.is_some_and(|t| t <= (REGAIN / TICK) as usize + 1),
        "let go {back:?} ticks after it dropped from view"
    );
}

#[test]
fn a_much_nearer_threat_gone_from_view_inside_the_hold_gives_back_the_body_it_left() {
    let a = 1.0f64;
    let (hitter, quiet) = ([0.0, -15.0], [8.0 * a.sin(), -8.0 * a.cos()]);
    let mut bad = Vec::new();
    for after in [2usize, 10, 30] {
        let mut took = None;
        let picks = threats(&[hitter, quiet], (5.0 / TICK) as usize, |k, b| {
            if took.is_none() && b.target == Some(2) {
                took = Some(k)
            }
            show(b, 1, hitter, true);
            show(b, 2, quiet, took.is_none_or(|k0| k < k0 + after));
            if k % 16 == 0 {
                hit_by(b, 1, hitter)
            }
        });
        let Some(k0) = took else {
            bad.push((after, None));
            continue;
        };
        let back = picks[k0 + after..].iter().position(|&p| p == Some(1));
        println!("DROPPED {after} ticks into the hold: hitter taken back {back:?} ticks after");
        if back.is_none_or(|t| t > (REGAIN / TICK) as usize + 2) {
            bad.push((after, back))
        }
    }
    assert!(bad.is_empty(), "(ticks into the hold, ticks to take the hitter back): {bad:?}");
}

#[test]
fn a_shooter_out_of_view_hitting_again_and_again_takes_over_from_a_much_nearer_quiet_body() {
    let shooter = [0.0, 15.0];
    let mut bad = Vec::new();
    for (quiet, heard) in [(4.0, None), (6.0, None), (8.0, None), (5.0, Some(9.0))] {
        for notice in [true, false] {
            let s = heard.map_or(shooter, |d| [0.0, d]);
            let picks = threats(&[[0.0, -quiet], s], 100, |k, b| {
                show(b, 1, [0.0, -quiet], true);
                if k == 0 {
                    b.force_notice(Some(notice))
                }
                if k == 0 && heard.is_some() {
                    show(b, 2, s, false)
                }
                if k % 16 == 1 {
                    hit_by(b, 2, s)
                }
            });
            let to = picks.iter().position(|&p| p == Some(2));
            println!("QUIET {quiet} m, shooter {heard:?}, noticed {notice}: taken at {to:?}");
            if picks[0] != Some(1) || to != Some((DWELL / TICK) as usize) {
                bad.push((quiet, heard, picks[0], to))
            }
        }
    }
    assert!(bad.is_empty(), "(quiet body m, heard shooter m, first pick, shooter taken at): {bad:?}");
}

#[test]
fn a_new_holder_of_a_seat_inherits_no_much_nearer_block() {
    let mut b = Bot::steady(3);
    (b.seen, b.heard, b.place_in, b.foes, b.won_near) =
        (vec![Seen::default(); 3], vec![Heard::default(); 3], vec![0.0; 3], vec![NO_FOE; 3], Some(1));
    b.forget(2);
    assert_eq!(b.won_near, Some(1), "forgetting another seat cleared the block");
    b.forget(1);
    assert_eq!(b.won_near, None, "the new holder of the seat inherited the block");
}

#[test]
fn a_shooter_let_go_long_ago_does_not_take_over_a_burst_when_another_is_let_go() {
    use crate::player::player_spawn;
    let w = World { floor: 0.0, terrain: None, ..Default::default() };
    let body = |id: f64, x: f64, z: f64| player_spawn(id, x, 0.0, z, false);
    let (a, b1, c, me) = (body(1.0, 0.0, -20.0), body(2.0, 5.0, -20.0), body(3.0, 0.0, 20.0), body(4.0, 0.0, 0.0));
    let eye = eye_point(&me.mv, 0.0, &w);
    let mut b = Bot::steady(7);
    (b.seen, b.foes) = (vec![Seen::default(); 3], vec![NO_FOE; 3]);
    let show = |b: &mut Bot, i: usize, p: [f64; 3], view: bool| {
        b.seen[i] = Seen {
            notice: if view { 1.0 } else { 0.0 },
            known: true,
            at: p,
            age: if view { 0.0 } else { 0.1 },
            ..Seen::default()
        }
    };
    show(&mut b, 0, [0.0, 0.0, -20.0], true);
    show(&mut b, 1, [5.0, 0.0, -20.0], false);
    show(&mut b, 2, [0.0, 0.0, 20.0], false);
    let all = [
        Some(Body { mv: &a.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
        Some(Body { mv: &b1.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
        Some(Body { mv: &c.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
    ];
    (b.target, b.phase, b.held, b.heed, b.foes[1].hit) =
        (Some(0), Phase::Burst, 10.0, vec![Heed { by: 1, wait: -1.0, sought: true }], 5.0);
    b.target = b.threat(&w, &all, &me.mv, &Default::default(), eye);
    (b.foes[1].calm, b.held, b.heed, b.foes[2].hit) = (60.0, 10.0, vec![Heed { by: 2, wait: -1.0, sought: true }], 0.5);
    show(&mut b, 2, [0.0, 0.0, 20.0], true);
    b.target = b.threat(&w, &all, &me.mv, &Default::default(), eye);
    let gone = [
        Some(Body { mv: &a.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
        Some(Body { mv: &b1.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
        None,
    ];
    (b.target, b.held, b.phase) = (Some(0), 10.0, Phase::Burst);
    b.target = b.threat(&w, &gone, &me.mv, &Default::default(), eye);
    show(&mut b, 1, [5.0, 0.0, -20.0], true);
    b.phase = Phase::Burst;
    assert_eq!(
        b.threat(&w, &gone, &me.mv, &Default::default(), eye),
        Some(0),
        "a shooter quiet for a minute pulled it off its burst"
    );
}

#[test]
fn a_flanker_let_go_keeps_its_mark_when_another_noticed_flanker_dies() {
    use crate::player::player_spawn;
    let w = World { floor: 0.0, terrain: None, ..Default::default() };
    let body = |id: f64, x: f64, z: f64| player_spawn(id, x, 0.0, z, false);
    let (a, b1, c, me) = (body(1.0, 0.0, -20.0), body(2.0, 15.0, 0.0), body(3.0, 0.0, 20.0), body(4.0, 0.0, 0.0));
    let eye = eye_point(&me.mv, 0.0, &w);
    let mut b = Bot::steady(7);
    (b.seen, b.foes) = (vec![Seen::default(); 3], vec![NO_FOE; 3]);
    let show = |b: &mut Bot, i: usize, p: [f64; 3], view: bool| {
        b.seen[i] = Seen {
            notice: if view { 1.0 } else { 0.0 },
            known: true,
            at: p,
            age: if view { 0.0 } else { 0.1 },
            ..Seen::default()
        }
    };
    show(&mut b, 0, [0.0, 0.0, -20.0], true);
    show(&mut b, 1, [15.0, 0.0, 0.0], false);
    show(&mut b, 2, [0.0, 0.0, 20.0], false);
    let all = [
        Some(Body { mv: &a.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
        Some(Body { mv: &b1.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
        Some(Body { mv: &c.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
    ];
    let heed = |by: usize| Heed { by, wait: -1.0, sought: true };
    (b.target, b.phase, b.held, b.heed, b.foes[1].hit, b.foes[2].hit) =
        (Some(0), Phase::Burst, 10.0, vec![heed(1), heed(2)], 5.0, 0.5);
    b.target = b.threat(&w, &all, &me.mv, &Default::default(), eye);
    assert!(b.heeding(1).is_none() && b.heeding(2).is_some(), "seat 1 was not let go alone");
    let gone = [
        Some(Body { mv: &a.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
        Some(Body { mv: &b1.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
        None,
    ];
    b.target = b.threat(&w, &gone, &me.mv, &Default::default(), eye);
    for _ in 0..9 {
        b.phase = Phase::Burst;
        b.target = b.threat(&w, &gone, &me.mv, &Default::default(), eye)
    }
    show(&mut b, 1, [15.0, 0.0, 0.0], true);
    b.phase = Phase::Burst;
    assert_eq!(
        b.threat(&w, &gone, &me.mv, &Default::default(), eye),
        Some(1),
        "the flanker let go 10 ticks before was left at its side"
    );
}

#[test]
fn a_new_holder_of_a_noticed_seat_is_noticed_at_once() {
    use crate::player::player_spawn;
    let w = World { floor: 0.0, terrain: None, ..Default::default() };
    let body = |id: f64, x: f64, z: f64| player_spawn(id, x, 0.0, z, false);
    let (a, b1, me) = (body(1.0, 0.0, -20.0), body(2.0, 15.0, 0.0), body(4.0, 0.0, 0.0));
    let eye = eye_point(&me.mv, 0.0, &w);
    let mut b = Bot::steady(7);
    b.force_notice(Some(true));
    (b.seen, b.heard, b.place_in, b.foes) =
        (vec![Seen::default(); 2], vec![Heard::default(); 2], vec![0.0; 2], vec![NO_FOE; 2]);
    b.seen[0] = Seen { notice: 1.0, known: true, at: [0.0, 0.0, -20.0], age: 0.0, ..Seen::default() };
    b.seen[1] = Seen { notice: 0.0, known: true, at: [15.0, 0.0, 0.0], age: 0.1, ..Seen::default() };
    let all = [
        Some(Body { mv: &a.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
        Some(Body { mv: &b1.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
    ];
    (b.target, b.phase, b.held, b.heed, b.foes[1].hit) =
        (Some(0), Phase::Burst, 10.0, vec![Heed { by: 1, wait: -1.0, sought: true }], 0.5);
    b.forget(1);
    b.seen[1] = Seen { notice: 0.0, known: true, at: [15.0, 0.0, 0.0], age: 0.1, ..Seen::default() };
    b.struck([15.0, Stance::Stand.eye(), 0.0], 1);
    b.target = b.threat(&w, &all, &me.mv, &Default::default(), eye);
    assert!(b.heeding(1).is_some(), "the new holder's hit was put off for the last holder's rest");
}

#[test]
fn a_guessed_shooters_half_way_eye_is_the_middle_of_the_hits_line() {
    let mut b = Bot::steady(3);
    (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
    let hit_eye = [0.0, Stance::Stand.eye(), 0.0];
    for feet in [-6.0, 8.0] {
        b.seen[1] = Seen { known: true, at: [4.0, feet, 20.0], ..Seen::default() };
        (b.foes[1].guessed, b.foes[1].hit_eye) = (true, hit_eye);
        let far = b.believed_eye(1);
        let eyes: Vec<[f64; 3]> = b.believed_eyes(1).collect();
        let mid = [(hit_eye[0] + far[0]) / 2.0, (hit_eye[1] + far[1]) / 2.0, (hit_eye[2] + far[2]) / 2.0];
        assert!(
            eyes.len() == 2 && eyes[0] == far && (0..3).all(|k| (eyes[1][k] - mid[k]).abs() < 1e-9),
            "feet at {feet}: {eyes:?}, the middle {mid:?}"
        );
    }
}
