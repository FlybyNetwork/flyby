use super::*;

#[test]
fn a_hold_runs_on_the_walk_back_and_a_time_hidden_once_there_and_down() {
    let mut b = Bot::steady(5);
    let ticks = |b: &mut Bot, n: u32, run: Option<(f64, bool)>| {
        let t = b.phase_for;
        for _ in 0..n {
            assert!(!b.tick_time(run, || (0.0, 0.0)))
        }
        t - b.phase_for
    };
    b.phase_for = b.time_for(BOT.hold, false);
    assert!(
        (ticks(&mut b, 60, Some((3.0, false))) - 60.0 * TICK).abs() < 1e-9,
        "the walk back to its old spot does not use up its hold"
    );
    b.phase_for = b.time_for(BOT.hide, true);
    assert_eq!(ticks(&mut b, 40, Some((3.0, false))), 0.0, "its time hidden ran before it got there");
    assert_eq!(ticks(&mut b, 10, Some((0.2, false))), 0.0, "its time hidden ran before it was down");

    assert!(
        (ticks(&mut b, 1, Some((0.2, true))) + ticks(&mut b, 5, Some((1.0, false))) - 6.0 * TICK).abs() < 1e-9,
        "once there and down, its time runs, pushed off or not"
    );
}

#[test]
fn a_body_sliding_along_a_wall_short_of_its_spot_is_held_up() {
    use crate::player::player_spawn;
    let spot = [0.15, 0.0, 0.83];
    let steps = |vx: f64, vz: f64| {
        let mut me = player_spawn(1.0, 0.0, 0.0, 0.0, false).mv;
        (me.vx, me.vz) = (vx, vz);
        let mut b = Bot::steady(3);
        b.cover = Some(spot);
        (0..8).for_each(|_| {
            b.step_to(
                &me,
                spot,
                &mut PlayerInput {
                    tick: 0,
                    buttons: 0,
                    stance: Stance::Stand,
                    forward: 0.0,
                    right: 0.0,
                    yaw: 0.0,
                    pitch: 0.0,
                },
            )
        });
        b.cover
    };
    assert_eq!(
        steps(0.45, 0.0),
        Some([0.0, 0.0, 0.0]),
        "a slide along the wall at 0.45 m/s, 0.08 m/s nearer, kept on for its spot"
    );
    assert_eq!(steps(-4.0, 0.0), Some(spot), "a body turning from a run gave up its spot");
    assert_eq!(steps(0.0, 0.5), Some(spot), "a body walking slowly straight for its spot gave it up");
}

#[test]
fn a_run_to_a_hiding_spot_is_given_up_at_its_cap_counted_from_its_last_choice() {
    let mut b = Bot::steady(5);
    let gives_up = |b: &mut Bot, off: f64| {
        let mut n = 0;
        while !b.tick_time(Some((off, false)), || (0.0, 0.0)) {
            n += 1;
            assert!(n < 1000)
        }
        (n + 1) as f64 * TICK
    };
    b.phase_for = b.time_for(BOT.hide, true);
    let t = gives_up(&mut b, 4.0);
    assert!((t - run_cap(4.0, 0.0)).abs() <= TICK && b.ran.is_none(), "given up after {t:.2} s");
    assert!((run_cap(4.0, 0.0) - 1.53).abs() < 0.01 && (run_cap(2.0 * COVER, 0.0) - 2.87).abs() < 0.01);
    b.phase_for = b.time_for(BOT.hide, true);
    for _ in 0..60 {
        b.tick_time(Some((4.0, false)), || (0.0, 0.0));
    }
    b.phase_for = b.time_for(BOT.hide, true);
    let t = gives_up(&mut b, 2.0);
    assert!((t - run_cap(2.0, 0.0)).abs() <= TICK, "given up {t:.2} s after the new choice");
    let left = b.time_for(BOT.hide, true);
    b.phase_for = left;
    let mut n = 0;
    while b.phase_for == left {
        assert!(!b.tick_time(Some((0.1, false)), || (0.0, 0.0)));
        n += 1
    }
    assert!(
        (n as f64 * TICK - GET_DOWN).abs() <= 2.0 * TICK,
        "there and never down, its time ran after {:.2} s",
        n as f64 * TICK
    );
}

#[test]
fn a_bot_sent_to_hide_is_there_and_down_for_its_time_hidden_before_it_comes_out_to_fire() {
    let mut bad = Vec::new();
    for seed in 1..=30 {
        let ticks = hide_scene(vec![LOW_WALL], [-2.5, 0.0, 0.0], SPOT, seed, 4.0, run_to_hide, |_| {});
        let there = ticks.iter().position(|t| t.1 <= AT_SPOT);
        let out = ticks.iter().position(|t| !t.3 || t.4 != Phase::Move);
        let down = |a: usize, z: usize| ticks[a..z].iter().filter(|t| t.2 && t.1 <= AT_SPOT).count() as f64 * TICK;
        let fired = out.and_then(|o| ticks[o..].iter().position(|t| t.0));
        match (there, out) {
            (Some(a), Some(o)) if o > a && down(a, o) >= BOT.hide[0] - TICK && fired.is_some() => {}
            _ => bad.push((
                seed,
                there.map(|a| a as f64 * TICK),
                out.map(|o| o as f64 * TICK),
                there.zip(out).map(|(a, o)| down(a, o.max(a))),
                fired.is_some(),
            )),
        }
    }
    assert!(bad.is_empty(), "(seed, there at, out at, down there, fired after): {bad:?}");
}

#[test]
fn a_bot_that_cannot_reach_its_hiding_spot_gives_it_up_and_fires_within_the_runs_cap() {
    let (mut bad, mut blocked, most) = (Vec::new(), 0, run_cap(4.0, 0.0) + 0.6);
    for seed in 1..=20 {
        let ticks = hide_scene(vec![LOW_WALL], [-2.5, 0.0, 0.0], SPOT, seed, most + 1.0, run_to_hide, |mv| {
            mv.x = mv.x.min(-1.0)
        });
        let fired = ticks.iter().position(|t| t.0).map(|f| f as f64 * TICK);
        if ticks.iter().any(|t| t.1 <= AT_SPOT) {
            continue;
        }
        blocked += 1;
        if fired.is_none_or(|f| f > most) {
            bad.push((seed, fired))
        }
    }
    assert!(blocked > 0, "every run got to its spot");
    assert!(bad.is_empty(), "first shot later than {most:.2} s (seed, s): {bad:?}");
}

#[test]
fn a_run_to_a_hiding_spot_down_a_drop_is_allowed_the_fall() {
    let given_up = |drop: f64| {
        let mut b = Bot::steady(1);
        b.time_for(BOT.hide, true);
        (1..200).find(|_| b.tick_time(Some((0.83, false)), || (0.0, drop))).unwrap() as f64 * TICK
    };
    let fall = (2.0 * 1.04 / crate::movement::GRAVITY).sqrt();
    assert!(
        (given_up(1.04) - given_up(0.0) - fall).abs() <= TICK,
        "given up {:.2} s off the drop, {:.2} s on the flat",
        given_up(1.04),
        given_up(0.0)
    );
}

#[test]
fn a_hide_chosen_between_bursts_waits_on_the_run() {
    let (b, _, _) = hides_from(vec![CRATE_LEFT], [0.0; 3], ENEMY, true);
    assert!(b.hide && b.ran.is_some(), "hide {} run {:?}", b.hide, b.ran.is_some());
}

fn shows_or_blind(w: &World, at: [f64; 3], st: Stance, shooter: [f64; 3], target: [f64; 3]) -> bool {
    let yaw = toward(at, target).0;
    let body = |st: Stance| MoveState { eye: st.eye(), stance: st, ..spawn(at[0], at[1], at[2]) };
    exposed(w, shooter, &body(Stance::Stand), yaw) > 0.25 || !clear(w, eye_point(&body(st), yaw, w), target)
}

#[test]
fn a_bot_whose_eye_a_vault_left_low_picks_cover_as_one_standing() {
    let (w, nav, standing) = low_wall_lane();
    let threat = [0.0, Stance::Stand.eye(), -22.0];
    let mut low = [0; 3];
    for i in 0..35 {
        for k in 0..12 {
            let up = spawn(-3.5 + i as f64 * 0.2, 0.0, -3.9 + k as f64 * 0.2);
            let picks = |me: &MoveState| {
                (
                    shot_from_past_the_wall(standing).fight_cover(&nav, &w, me, threat),
                    shot_from_past_the_wall(standing).back_cover(&nav, &w, me, standing),
                    format!(
                        "{:?}",
                        shot_from_past_the_wall(standing).cover_spot(&nav, &w, me, threat, false, false, None)
                    ),
                )
            };
            let (stood, vaulted, crouched) = (
                picks(&up),
                picks(&MoveState { eye: Stance::Crouch.eye(), risen: Some(Stance::Stand.eye()), ..up }),
                picks(&MoveState { eye: Stance::Crouch.eye(), ..up }),
            );
            assert_eq!(vaulted, stood, "at {:.1} {:.1}", up.x, up.z);
            for (n, differs) in
                [stood.0 != crouched.0, stood.1 != crouched.1, stood.2 != crouched.2].into_iter().enumerate()
            {
                low[n] += differs as u32
            }
        }
    }
    println!("a low body picks otherwise at {low:?} of 420 places");
    assert!(low[0] > 0 && low[2] > 0, "{low:?}");
}

#[test]
fn crouched_a_bot_is_not_sent_to_cover_it_already_counts_as_at() {
    let (w, nav, standing) = low_wall_lane();
    let at = |q: u32| {
        let q = nav.places[q as usize];
        [q.x, q.y, q.z]
    };
    let threat = [0.0, Stance::Stand.eye(), -22.0];
    let (mut taken, mut bad) = (0, Vec::new());
    for i in 0..70 {
        for k in 0..24 {
            let (x, z) = (-3.5 + i as f64 * 0.1, -3.9 + k as f64 * 0.1);
            let me = MoveState { eye: Stance::Crouch.eye(), stance: Stance::Crouch, ..spawn(x, 0.0, z) };
            if let Some((c, _)) = shot_from_past_the_wall(standing).fight_cover(&nav, &w, &me, threat) {
                taken += 1;
                let h = at(c.hide);
                if (h[0] - x).hypot(h[2] - z) <= AT_SPOT {
                    bad.push((x, z))
                }
            }
        }
    }
    assert!(taken > 0, "no cover found anywhere");
    assert!(
        bad.is_empty(),
        "of {taken} covers, {} sent it to a spot it was already at: {:?}",
        bad.len(),
        &bad[..bad.len().min(6)]
    );
}

#[test]
fn with_a_shooter_out_of_view_no_place_it_fires_from_shows_it_a_standing_body_or_is_blind_to_the_target() {
    let (w, nav, standing) = low_wall_lane();
    let at = |q: u32| {
        let q = nav.places[q as usize];
        [q.x, q.y, q.z]
    };
    for far in [22.0, 30.0, 60.0] {
        for eye in [standing, [5.0, 0.9, standing[2]]] {
            let threat = [0.0, Stance::Stand.eye(), -far];
            let (mut taken, mut bad) = (0, Vec::new());
            for i in 0..70 {
                for k in 0..24 {
                    let (x, z) = (-3.5 + i as f64 * 0.1, -3.9 + k as f64 * 0.1);
                    let me = spawn(x, 0.0, z);
                    let b = shot_from_past_the_wall(eye);
                    let mut check = |p: [f64; 3], st: Stance, how: &'static str| {
                        taken += 1;
                        if shows_or_blind(&w, p, st, eye, threat) {
                            bad.push(((x, z), how))
                        }
                    };
                    if let Some((c, true)) = b.fight_cover(&nav, &w, &me, threat) {
                        check(at(c.peek), Stance::Stand, "beside cover while fighting")
                    }
                    for reload in [false, true] {
                        let mut b = shot_from_past_the_wall(eye);
                        b.take_cover(&nav, &w, &me, threat, reload, &BOT);
                        match b.cover {
                            Some(c) if !b.hide => check(c, Stance::Stand, "between bursts"),
                            Some(_) => {
                                b.come_out(&nav, &w, threat, &BOT);
                                let st = if b.crouch { Stance::Crouch } else { Stance::Stand };
                                if let Some(c) = b.cover.filter(|_| !b.hide) {
                                    check(c, st, "out of hiding")
                                }
                            }
                            None => {}
                        }
                    }
                }
            }
            println!("LOW WALL {far} m, shooter at {eye:?}: {taken} places to fire from taken, {} show a standing body to the shooter or are blind", bad.len());
            assert!(eye == standing || taken > 0, "{far} m: no place to fire from taken");
            assert!(bad.is_empty(), "{far} m, shooter at {eye:?}: of {taken} places to fire from, these show a standing body to the shooter or are blind to the target: {bad:?}");
        }
    }
}

#[test]
fn a_bot_at_its_cover_hit_by_a_target_that_ducked_holds_its_cover() {
    let ducked = |b: &mut Bot, _: &mut Player| {
        (b.phase, b.phase_for, b.cover, b.since_shot, b.seen[0].age, b.foes[0].gone, b.foes[0].hit) =
            (Phase::Move, 0.0, Some([0.0, 0.0, 0.0]), SPELL + 0.1, 0.5, 0.5, 0.3)
    };
    let (_, why, _) = on_ground(Vec::new(), false, ducked);
    assert_eq!(why, "out:blink-hold");
}

#[test]
fn a_move_to_a_spot_ends_the_step_under_way() {
    let mut b = Bot::steady(1);
    b.step_for = 0.3;
    b.take_spot((None, false), None, &BOT);
    assert_eq!(b.step_for, 0.0);
}

fn low_wall_lane() -> (World, Nav, [f64; 3]) {
    use crate::movement::Bx;
    use crate::nav::NAV;
    let rows = [(-60.0, -14.0), (-11.5, -4.0), (-1.5, 10.0)];
    let mut boxes: Vec<Bx> = rows
        .iter()
        .flat_map(|&(z0, z1)| {
            [Bx { min: [-3.75, 0.0, z0], max: [-1.25, 2.6, z1] }, Bx { min: [1.25, 0.0, z0], max: [3.75, 2.6, z1] }]
        })
        .collect();
    let (eye, head) = (Stance::Stand.eye(), Stance::Crouch.eye() + 0.12);
    boxes.push(Bx { min: [4.0, 0.0, -4.0], max: [4.3, head + (eye - head) * (4.0 - 0.6) / (12.0 - 0.6), -1.5] });
    let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -20.0, 20.0, -70.0, 10.0, &NAV);
    (w, nav, [12.0, Stance::Stand.eye(), -2.75])
}

#[test]
fn a_bot_short_of_its_hiding_spot_is_judged_where_it_stands() {
    let (w, _, eye) = low_wall_lane();
    let mut b = shot_from_past_the_wall(eye);
    b.hide = true;
    let crouched = |at: [f64; 3]| hidden_at(&w, at, eye, Stance::Crouch);
    let spot = (0..40)
        .map(|k| [3.9, 0.0, -3.5 + k as f64 * 0.05])
        .find(|&c| crouched(c) && !crouched([c[0], c[1], c[2] + 0.38]));
    let Some(c) = spot else { panic!("no hiding spot at the wall's end with a place a stop short of it shown") };
    let short = [c[0], c[1], c[2] + 0.38];
    assert!(!b.shown_short(&w, &spawn(c[0], c[1], c[2]), c, 0), "at its spot, hidden there, it was judged shown");
    assert!(
        b.shown_short(&w, &spawn(short[0], short[1], short[2]), c, 0),
        "0.38 m short of its spot, where it shows, it was judged hidden"
    );
    assert!(
        !b.shown_short(&w, &spawn(c[0], c[1], c[2]), short, 0),
        "short of a spot that shows, it was judged shown short of it"
    );
}

fn hiding_from_past_the_wall(
    at: [f64; 3],
    spot: [f64; 3],
    secs: f64,
) -> Vec<([f64; 2], u32, f64, Stance, &'static str)> {
    hiding_in(Stance::Crouch, at, spot, secs)
}

fn hiding_in(
    stance: Stance,
    at: [f64; 3],
    spot: [f64; 3],
    secs: f64,
) -> Vec<([f64; 2], u32, f64, Stance, &'static str)> {
    use crate::input::packed;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let (w, nav, eye) = low_wall_lane();
    let m = Match { world: &w, seed: 7 };
    let body = |id: f64, p: [f64; 3]| player_spawn(id, p[0], p[1], p[2], false);
    let (foe, shooter, mut me) = (body(1.0, [20.0, 0.0, 0.0]), body(2.0, [eye[0], 0.0, eye[2]]), body(3.0, at));
    (me.mv.stance, me.mv.eye) = (stance, stance.eye());
    let others = [
        Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
        Some(Body { mv: &shooter.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
        None,
    ];
    let mut b = Bot::steady(7);
    (b.seen, b.foes) = (vec![Seen::default(); 3], vec![NO_FOE; 3]);
    b.seen[0] = Seen { notice: 1.0, known: true, at: [20.0, 0.0, 0.0], age: 0.5, ..Seen::default() };
    (b.seen[1].known, b.seen[1].at, b.foes[1].hit, b.foes[1].ages[0]) = (true, [eye[0], 0.0, eye[2]], 0.0, 0.0);
    (b.fresh, b.target, b.against, b.engaged, b.shooters) = (false, Some(0), Some(0), true, vec![eye]);
    (b.phase, b.phase_for, b.hide, b.cover) = (Phase::Move, 2.0, true, Some(spot));
    (b.aim.yaw, b.aim.pitch) = toward(eye_point(&me.mv, 0.0, &w), [20.0, Stance::Stand.eye(), 0.0]);
    (1..=(secs / TICK) as u32)
        .map(|tick| {
            let input = b.think(&w, &nav, HOME, &me, 2, &others, tick, &mut true, &BOT);
            assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
            ([me.mv.x, me.mv.z], b.reacts.chosen, b.phase_for, me.mv.stance, b.why)
        })
        .collect()
}

#[test]
fn a_bot_shown_short_of_its_hiding_spot_walks_onto_it_and_holds() {
    let spot = [0.75, 0.0, -2.75];
    let ticks = hiding_from_past_the_wall([0.37, 0.0, -2.75], spot, 1.0);
    let (end, chosen, left, _, _) = *ticks.last().unwrap();
    let (w, _, eye) = low_wall_lane();
    let way: Vec<Stance> = ticks.iter().filter(|t| t.4 == "out:to-hide").map(|t| t.3).collect();
    assert!(!way.is_empty() && !way.contains(&Stance::Stand), "it stood up on its way onto its spot: {way:?}");
    assert!(
        (end[0] - spot[0]).hypot(end[1] - spot[2]) <= AT_SPOT
            && hidden_at(&w, [end[0], 0.0, end[1]], eye, Stance::Crouch),
        "it did not close onto its spot, hidden: {end:?}"
    );
    assert_eq!(chosen, 0, "it chose its hiding spot again {chosen} times");
    assert!(left < 1.0 + TICK, "its time to hide did not run down: {left:.3} s left of 2 s after 1 s");
    let stood: Vec<Stance> = hiding_in(Stance::Stand, [0.37, 0.0, -2.75], spot, 1.0)
        .iter()
        .filter(|t| t.4 == "out:to-hide")
        .map(|t| t.3)
        .collect();
    assert!(
        stood.last().is_some_and(|&s| s != Stance::Stand),
        "arriving on its feet, it stayed standing onto its spot: {stood:?}"
    );
}

#[test]
fn a_bot_whose_hiding_spot_shows_chooses_again_once() {
    let ticks = hiding_from_past_the_wall([0.37, 0.0, -2.75], [0.37, 0.0, -2.75], 1.0);
    let chosen: Vec<u32> = ticks.iter().map(|t| t.1).collect();
    assert_eq!(chosen[0], 1, "it did not choose again at once: {chosen:?}");
    assert_eq!(*chosen.last().unwrap(), 1, "it chose again more than once in 1 s: {chosen:?}");
}

fn shot_from_past_the_wall(eye: [f64; 3]) -> Bot {
    let mut b = Bot::steady(7);
    (b.seen, b.foes, b.target, b.shooters) = (vec![Seen::default(); 2], vec![NO_FOE; 2], Some(0), vec![eye]);
    (b.seen[1].known, b.seen[1].at, b.foes[1].hit, b.foes[1].low) =
        (true, [eye[0], 0.0, eye[2]], 0.0, Stance::Stand.eye() - eye[1]);
    b
}
#[test]
fn a_hiding_spot_given_up_is_not_chosen_again_against_the_same_body() {
    let (mut b, w, nav) = hides_from(vec![CRATE_LEFT], [0.0; 3], ENEMY, true);
    let mv = spawn(0.0, 0.0, 0.0);
    let first = b.cover.filter(|_| b.hide).expect("no hiding spot behind the crate");
    b.give_up_run();
    b.take_cover(&nav, &w, &mv, ENEMY, true, &BOT);
    let again = b.cover.filter(|_| b.hide).is_some_and(|c| (c[0] - first[0]).hypot(c[2] - first[2]) < 0.5);
    assert!(!again, "the spot given up at {first:?} was chosen again: {:?}", b.cover);
    b.target = Some(1);
    b.take_cover(&nav, &w, &mv, ENEMY, true, &BOT);
    assert_eq!(b.cover, Some(first), "against another body the spot was not chosen");
}

#[test]
fn a_hiding_spot_given_up_is_kept_from_the_body_it_hid_from_until_the_bot_has_been_away() {
    let (mut b, w, nav) = hides_from(vec![CRATE_LEFT], [0.0; 3], ENEMY, true);
    let mv = spawn(0.0, 0.0, 0.0);
    let first = b.cover.filter(|_| b.hide).expect("no hiding spot behind the crate");
    let chose = |b: &mut Bot, from: usize| {
        b.take_cover_from(&nav, &w, &mv, ENEMY, true, false, Some(from), &BOT);
        b.cover.filter(|_| b.hide).is_some_and(|c| (c[0] - first[0]).hypot(c[2] - first[2]) < 0.5)
    };
    assert!(chose(&mut b, 1), "the spot was not chosen against body 1");
    b.give_up_run();
    assert!(!chose(&mut b, 1), "the spot given up hiding from body 1 was chosen again against it");
    assert!(chose(&mut b, 0), "the spot given up hiding from body 1 was not chosen against its target");
    let (away, near) = (spawn(first[0] + GIVEN_UP_AWAY + 1.0, 0.0, first[2]), spawn(first[0] + 1.0, 0.0, first[2]));
    for _ in 0..(GIVEN_UP_LAPSE / TICK) as u32 - 1 {
        b.lapse_given_up(&away, &[])
    }
    b.lapse_given_up(&near, &[]);
    for _ in 0..(GIVEN_UP_LAPSE / TICK) as u32 - 1 {
        b.lapse_given_up(&away, &[])
    }
    assert!(!chose(&mut b, 1), "the ban lapsed though it came back near the spot");
    b.lapse_given_up(&away, &[]);
    assert!(chose(&mut b, 1), "the ban did not lapse after {GIVEN_UP_LAPSE} s away");
}

#[test]
fn the_spots_about_a_hiding_spot_given_up_are_given_up_with_it() {
    let (mut b, w, _) = hides_from(vec![CRATE_LEFT], [0.0; 3], ENEMY, true);
    let first = b.cover.filter(|_| b.hide).expect("no hiding spot behind the crate");
    let from = b.hid_from.or(b.target);
    b.give_up_run();
    for d in [0.6, 0.9] {
        assert!(
            !b.may_take(&w, [first[0] + d, first[1], first[2]], false, false, from),
            "a spot {d} m from the one given up was taken"
        )
    }
    assert!(
        b.may_take(&w, [first[0] + 1.5, first[1], first[2]], false, false, from),
        "a spot 1.5 m off was given up too"
    );
}

#[test]
fn a_run_given_up_keeps_the_spot_it_last_hid_at() {
    let (mut b, _, _) = hides_from(vec![CRATE_LEFT], [0.0; 3], ENEMY, true);
    b.den = Some([3.0, 0.0, 3.0]);
    b.give_up_run();
    assert_eq!((b.den, b.cover), (Some([3.0, 0.0, 3.0]), None));
}

#[test]
fn a_hiding_spot_given_up_against_a_body_is_free_once_it_dies_or_its_seat_changes_hands() {
    let mv = spawn(0.0, 0.0, 0.0);
    let mut b = Bot::steady(5);
    b.given_up = vec![(Some(0), [1.0, 0.0, 0.0], 0.0), (Some(1), [2.0, 0.0, 0.0], 0.0), (None, [3.0, 0.0, 0.0], 0.0)];
    b.lapse_given_up(
        &mv,
        &[None, Some(Body { mv: &mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 })],
    );
    assert_eq!(
        b.given_up.iter().map(|g| g.0).collect::<Vec<_>>(),
        vec![Some(1), None],
        "the ban against the dead body 0 was kept"
    );
    b.forget(1);
    assert_eq!(b.given_up.iter().map(|g| g.0).collect::<Vec<_>>(), vec![None]);
}

#[test]
fn a_run_up_a_slope_gets_there_within_its_cap() {
    use crate::input::packed;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    use crate::terrain::{Grid, TerrainSpec};
    let (grade, n) = (0.84, 61);
    let h = (0..n * n).map(|k| -((k % n + k / n) as f64 - 60.0) * grade / 2f64.sqrt()).collect();
    let grid = Grid::new(-30.0, -30.0, 1.0, n, n, h);
    let terrain = TerrainSpec {
        min_x: 1e3,
        max_x: 1e3,
        min_z: 1e3,
        max_z: 1e3,
        base: 0.0,
        fade: 0.0,
        hills: vec![],
        pads: vec![],
        stream: None,
        grid: Some(grid),
    };
    let w = World { floor: -100.0, terrain: Some(terrain), ..Default::default() };
    let m = Match { world: &w, seed: 7 };
    let d = 7.5 / 2f64.sqrt();
    let spot = [-d, terrain_height(w.terrain.as_ref().unwrap(), -d, -d), -d];
    let cap = run_cap(7.5, steepest(&w, [0.0; 3], spot));
    let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
    let go = 1f64.atan2(1.0);
    let yaw = go - 0.75 * core::f64::consts::PI;
    let mut t = 0.0;
    while (me.mv.x - spot[0]).hypot(me.mv.z - spot[2]) > AT_SPOT {
        let input = PlayerInput {
            tick: (t / TICK) as u32,
            buttons: 0,
            stance: Stance::Stand,
            forward: (go - yaw).cos(),
            right: (yaw - go).sin(),
            yaw,
            pitch: 0.0,
        };
        assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
        t += TICK;
        assert!(t < 10.0, "never got there: at {:?}", [me.mv.x, me.mv.y, me.mv.z]);
    }
    assert!(t <= cap, "7.5 m up a slope of {grade} took {t:.2} s, its cap {cap:.2} s");
}

#[test]
fn a_bot_that_gives_up_its_run_with_a_fresh_hit_steps_off_the_line() {
    let tall = crate::movement::Bx { min: [-8.0, 0.0, -6.0], max: [8.0, 4.0, -5.5] };
    let mut stood = Vec::new();
    for seed in 1..=6 {
        let ticks = hide_scene(
            vec![tall],
            [-2.5, 0.0, 0.0],
            SPOT,
            seed,
            run_cap(4.0, 0.0) + 1.0,
            |b, me| {
                run_to_hide(b, me);
                b.seen[0].age = 1.0;
                b.foes[0].hit = 0.0
            },
            |mv| mv.x = mv.x.min(-1.0),
        );
        let Some(after) = ticks.iter().position(|t| !t.3) else {
            stood.push((seed, "never gave up"));
            continue;
        };
        if !ticks[after..].iter().any(|t| t.5 == "out:run-off-line") {
            stood.push((seed, ticks[after].5))
        }
    }
    assert!(stood.is_empty(), "no step off the line after the run was given up (seed, what it did): {stood:?}");
}
const CRATE_AHEAD: crate::movement::Bx =
    crate::movement::Bx { min: [1.0, 0.0, -2.5], max: [2.5, Stance::Crouch.eye() + 0.65, -1.5] };

#[test]
fn reloading_in_view_a_bot_kept_off_its_nearest_cover_goes_to_the_next() {
    let (b, w, nav) = hides_from(vec![CRATE_AHEAD, CRATE_LEFT], [0.0; 3], ENEMY, true);
    let p = nav.near(0.0, 0.0, 0.0).unwrap();
    let near = cover(&nav, &w, p, ENEMY, COVER).map(|c| {
        let q = nav.places[c.hide as usize];
        [q.x, q.z]
    });
    println!("KEPT OFF NEAREST: nearest {near:?}, chose {:?} shied {}", b.cover, b.shied);
    assert!(near.is_some_and(|q| q[0] > 0.0), "the crate ahead is not the nearest cover: {near:?}");
    assert!(
        b.cover.is_some_and(|c| c[0] < -2.0 && hidden_from(&w, c, ENEMY)),
        "did not go to the crate on its left: {:?}",
        b.cover
    );
    assert!(!b.shied, "marked as keeping off with cover found");
    let (b, ..) = hides_from(vec![CRATE_AHEAD], [0.0; 3], ENEMY, true);
    assert!(b.cover.is_none() && b.shied, "walked at the enemy in its view to the crate ahead: {:?}", b.cover);
}

#[test]
fn a_walk_hidden_from_its_first_step_is_not_seen_on_the_way() {
    use crate::movement::Bx;
    let w = World {
        boxes: vec![Bx { min: [-3.0, 0.0, -3.0], max: [1.4, 2.5, -2.0] }],
        floor: 0.0,
        terrain: None,
        ..Default::default()
    };
    let (me, to) = (spawn(2.0, 0.0, 0.0), [-1.5, 0.0, -1.6]);
    let eye = [0.0, Stance::Stand.eye(), -20.0];
    let seen = |f: f64| !hidden_at(&w, [me.x + (to[0] - me.x) * f, 0.0, me.z + (to[2] - me.z) * f], eye, Stance::Stand);
    println!("FIRST STEP: seen at 0 {}, 1/4 {}, 1/2 {}, 3/4 {}", seen(0.0), seen(0.25), seen(0.5), seen(0.75));
    assert!(seen(0.0), "the walk does not start in view");
    assert!(!walk_shown(&w, &me, to, eye), "a walk out of view from its first step counted as seen");
}

#[test]
fn a_loaded_bot_hiding_from_a_shot_is_not_kept_off_cover_toward_the_shooter() {
    let (b, w, _) = hides_from(vec![CRATE_AHEAD], [0.0; 3], ENEMY, false);
    println!("LOADED: chose {:?} shied {}", b.cover, b.shied);
    assert!(b.cover.is_some_and(|c| hidden_from(&w, c, ENEMY)) && !b.shied, "stepped aside in the open: {:?}", b.cover);
}

#[test]
fn reloading_in_a_nook_open_only_toward_the_enemy_a_bot_walks_to_cover() {
    use crate::movement::Bx;
    let nook = vec![
        Bx { min: [-1.3, 0.0, 0.0], max: [-0.3, 2.5, 1.6] },
        Bx { min: [1.0, 0.0, 0.0], max: [1.8, 2.5, 1.6] },
        Bx { min: [-1.3, 0.0, 0.8], max: [1.8, 2.5, 1.6] },
        Bx { min: [0.4, 0.0, -3.0], max: [2.0, 1.7, -2.2] },
    ];
    let (phase, why, out) = on_ground(nook, false, |b, me| {
        (me.mv.x, me.mv.z, me.gun.ammo) = (0.25, 0.25, 3.0);
        (b.phase, b.phase_for, b.cover, b.engaged, b.side) = (Phase::Move, 1.0, None, true, 1.0);
    });
    println!("NOOK: {phase:?} {why} forward {} right {}", out.forward, out.right);
    assert_eq!(why, "view:walk-hide", "stepped about in the enemy's view instead of walking to cover");
}

#[test]
fn a_bot_hit_crouched_at_its_cover_that_takes_to_firing_on_the_move_does_not_stand_still() {
    let mag = gun_def(false, false).def.mag;
    let (mut over, mut runs) = (Vec::new(), 0);
    for seed in 1..=40 {
        let (ticks, _, _) = duel_set(mag, seed, 18.0, Some(Style::Crouch), &[40], 4.0, |b| {
            (b.crouch, b.cover) = (true, Some([0.0; 3]))
        });
        let Some(from) = ticks.iter().skip(40).position(|t| t.3 == Style::Run).map(|i| i + 40) else {
            continue;
        };
        runs += 1;
        let (mut run, mut most) = (0, 0);
        for t in &ticks[from..] {
            if !t.2 && t.1 < 0.3 && t.4 != Phase::Move {
                run += 1;
                most = most.max(run)
            } else {
                run = 0
            }
        }
        if most as f64 * TICK > 0.25 {
            over.push((seed, most as f64 * TICK))
        }
    }
    println!("RUN AT COVER: {runs} switched, upright and still over 0.25 s {over:?}");
    assert!(runs > 0, "no seed switched to firing on the move");
    assert!(over.is_empty(), "stood upright and still after taking to firing on the move (seed, s): {over:?}");
}

#[test]
fn a_bot_finding_no_cover_from_a_noticed_flanker_looks_again_only_each_wait() {
    use crate::nav::NAV;
    use crate::player::player_spawn;
    let w = World { floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -30.0, 30.0, -30.0, 30.0, &NAV);
    let foe = player_spawn(1.0, 0.0, 0.0, -20.0, false);
    let me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
    let flanker = player_spawn(3.0, 0.0, 0.0, 20.0, false);
    let others = [
        Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
        None,
        Some(Body {
            mv: &flanker.mv,
            yaw: std::f64::consts::PI,
            pitch: 0.0,
            facing: std::f64::consts::PI,
            gait: Default::default(),
            shot: 0.0,
        }),
    ];
    let mut b = Bot::steady(3);
    (b.seen, b.foes) = (vec![Seen::default(); 3], vec![NO_FOE; 3]);
    b.seen[0] = Seen { notice: 1.0, known: true, at: [0.0, 0.0, -20.0], age: 0.0, ..Seen::default() };
    b.seen[2] = Seen { notice: 1.0, known: true, at: [0.0, 0.0, 20.0], age: 0.1, ..Seen::default() };
    (b.fresh, b.target, b.against, b.engaged) = (false, Some(0), Some(0), true);
    (b.foes[0].hit, b.foes[2].hit) = (0.5, 0.5);
    b.heed.push(Heed { by: 2, wait: 0.0, sought: false });
    let looks = (0..(0.5 / TICK) as u32)
        .filter(|&tick| {
            b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
            b.seek_in > WAIT - 1.5 * TICK
        })
        .count();
    assert!(b.heed.iter().any(|h| h.by == 2 && !h.sought), "the scene: the flanker's notice was sought or dropped");
    let most = (0.5 / WAIT).ceil() as usize + 1;
    assert!((2..=most).contains(&looks), "looked for cover from the flanker {looks} times in 0.5 s (from 2 to {most})");
}

#[test]
fn a_bot_whose_shoulder_alone_shows_at_its_spot_fights_standing() {
    use crate::input::packed;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let w = World {
        boxes: vec![crate::movement::Bx { min: [0.8, 0.0, -3.2], max: [2.2, 1.4, -2.4] }],
        floor: 0.0,
        terrain: None,
        ..Default::default()
    };
    let nav = Nav::build(&w, -20.0, 20.0, -30.0, 20.0, &crate::nav::NAV);
    let m = Match { world: &w, seed: 7 };
    let body = |id: f64, x: f64, z: f64| player_spawn(id, x, 0.0, z, false);
    let spot = [1.0, 0.0, -1.9];
    for seed in 1..=8 {
        let (foe, mut me, mut b) = (body(1.0, 1.5, -21.0), body(2.0, spot[0], spot[2]), Bot::steady(seed));
        let (eye, chest) = (eye_point(&foe.mv, 0.0, &w), [1.5, foe.mv.eye * 0.72, -21.0]);
        let low = MoveState { eye: Stance::Crouch.eye(), stance: Stance::Crouch, ..me.mv };
        assert!(
            !hidden_from(&w, spot, eye)
                && !clear(&w, eye_point(&low, 0.0, &w), chest)
                && clear(&w, eye_point(&me.mv, 0.0, &w), chest),
            "the case tests nothing"
        );
        (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
        b.seen[0] = Seen {
            notice: 1.0,
            known: true,
            at: [1.5, 0.0, -21.0],
            glimpse: [1.5, -21.0],
            age: 0.0,
            ..Seen::default()
        };
        (b.fresh, b.target, b.against, b.engaged) = (false, Some(0), Some(0), true);
        (b.phase, b.phase_for, b.cover, b.hide) = (Phase::Move, 2.0, Some(spot), true);
        (b.aim.yaw, b.aim.pitch) = toward(eye_point(&me.mv, 0.0, &w), chest);
        let others =
            [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }), None];
        for tick in 0..(1.0 / TICK) as u32 {
            let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
            assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
            assert!(
                clear(&w, eye_point(&me.mv, b.aim.yaw, &w), chest),
                "seed {seed}: blind {:.2} s on, eye at {:.2}, {}",
                tick as f64 * TICK,
                me.mv.eye,
                b.why
            );
        }
        assert!(me.life_shots > 0.0, "seed {seed}: not a round in a second, {}", b.why);
    }
}

#[test]
fn a_bot_that_lets_its_target_go_makes_for_no_cover_chosen_against_it() {
    use crate::player::player_spawn;
    let w = World {
        boxes: vec![crate::movement::Bx { min: [-12.0, 0.0, -9.0], max: [12.0, 4.0, -8.0] }],
        floor: 0.0,
        terrain: None,
        ..Default::default()
    };
    let nav = Nav::build(&w, -20.0, 20.0, -30.0, 15.0, &crate::nav::NAV);
    let me = player_spawn(1.0, 0.0, 0.0, 0.0, false);
    let foe = player_spawn(2.0, 0.0, 0.0, -20.0, false);
    let others =
        [None, Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 })];
    let mut b = Bot::steady(5);
    (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
    b.seen[1] = Seen { notice: 1.0, known: true, at: [0.5, 0.0, -1.0], age: 2.0, ..Seen::default() };
    (b.fresh, b.target, b.against) = (false, Some(1), Some(1));
    (b.phase, b.phase_for, b.cover, b.hide) = (Phase::Move, 0.0, Some([8.0, 0.0, 8.0]), false);
    b.think(&w, &nav, HOME, &me, 0, &others, 1, &mut true, &BOT);
    assert_eq!(b.target, None, "did not let the body go ({})", b.why);
    assert_eq!(b.moving_to().flatten(), None, "still makes for cover chosen against the body it let go ({})", b.why);
}
