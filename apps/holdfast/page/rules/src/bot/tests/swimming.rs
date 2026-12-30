use super::*;

fn duel_at_sea(seed: u32, under: f64) -> (bool, bool) {
    use crate::input::packed;
    use crate::movement::{float_at, Bx};
    use crate::nav::NAV;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let w = World {
        floor: -10.0,
        sea: Some(0.0),
        terrain: None,
        boxes: vec![Bx { min: [-3.0, -10.0, -3.0], max: [3.0, 0.5, 3.0] }],
        ..Default::default()
    };
    let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
    let far = 15.0;
    let m = Match { world: &w, seed: 7 };
    let mut foe = player_spawn(1.0, 0.0, float_at(&w) - under, -far, false);
    foe.mv.grounded = false;
    let mut me = player_spawn(2.0, 0.0, 0.5, 0.0, false);
    me.mv.grounded = true;
    let others =
        [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }), None];
    let mut b = Bot::steady(seed);
    (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
    b.seen[0] = Seen { notice: 1.0, known: true, at: [foe.mv.x, foe.mv.y, foe.mv.z], age: 0.0, ..Seen::default() };
    (b.fresh, b.target, b.against) = (false, Some(0), Some(0));
    (b.aim.yaw, b.aim.pitch) = toward(eye_point(&me.mv, 0.0, &w), [0.0, foe.mv.y + foe.mv.eye * 0.72, -far]);
    let mut fired = false;
    for tick in 0..128 {
        let shots = me.life_shots;
        let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
        assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
        fired |= me.life_shots > shots;
    }
    (fired, b.in_view(0))
}

fn swim_out(flights: &[f64], more: &[crate::movement::Bx], from: &[[f64; 2]]) -> Vec<(Option<f64>, [f64; 3])> {
    swim_out_for(20.0, flights, more, from)
}

fn swim_out_for(
    secs: f64,
    flights: &[f64],
    more: &[crate::movement::Bx],
    from: &[[f64; 2]],
) -> Vec<(Option<f64>, [f64; 3])> {
    use crate::input::packed;
    use crate::movement::float_at;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let w = quay(flights, more);
    let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
    let m = Match { world: &w, seed: 7 };
    from.iter()
        .map(|at| {
            let mut me = player_spawn(2.0, at[0], float_at(&w), at[1], false);
            me.mv.grounded = false;
            let mut b = Bot::steady(5);
            let mut out = None;
            for tick in 0..(secs / TICK) as u32 {
                let input = b.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], tick, &mut true, &BOT);
                assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
                let dry = !swimming(&w, &me.mv) && me.mv.y >= -0.01;
                match out {
                    None if dry => out = Some(tick),
                    Some(_) => assert!(
                        !swimming(&w, &me.mv),
                        "from {at:?} back in the water at {:.2?}",
                        [me.mv.x, me.mv.y, me.mv.z]
                    ),
                    None => {}
                }
            }
            (out.map(|t| t as f64 * TICK), [me.mv.x, me.mv.y, me.mv.z])
        })
        .collect()
}

#[test]
fn a_bot_in_the_water_swims_to_the_nearest_steps_and_up_them_from_under_the_water() {
    let from = [[8.0, -6.0], [-6.0, 0.0], [2.5, -18.5], [-3.5, -17.0]];
    for (at, (out, feet)) in from.iter().zip(swim_out(&[0.0, 10.0], &[], &from)) {
        println!("swim out up the steps from {at:?}: {out:?} s, feet {feet:.2?}");
        assert!(out.is_some(), "from {at:?} still in the water after twenty seconds, feet at {feet:.2?}");
    }
}

#[test]
fn a_bot_out_on_a_ledge_under_a_wall_walks_round_it_and_is_not_held_against_it() {
    use crate::movement::Bx;
    let more = [
        Bx { min: [-3.0, 1.0, -22.0], max: [3.0, 4.0, -21.5] },
        Bx { min: [-20.0, 1.0, -90.0], max: [20.0, 1.25, -22.0] },
    ];
    let w = quay(&[0.0], &more);
    let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
    let me = crate::player::player_spawn(2.0, 0.0, float_at(&w), -8.0, false);
    let s = shore(&w, &nav, &me.mv, &[]).expect("no shore");
    assert!(
        s.rise[2] > -21.5 && s.land[2] > -21.5 && s.land[1] < 1.1,
        "the way up runs to {:.2?} and lands at {:.2?}, through the wall",
        s.rise,
        s.land
    );
    let from = [[0.0, -8.0], [1.5, -12.0]];
    for (at, (out, feet)) in from.iter().zip(swim_out(&[0.0], &more, &from)) {
        println!("swim out to a ledge under a wall from {at:?}: {out:?} s, feet {feet:.2?}");
        assert!(
            out.is_some() && feet[1] > 1.2,
            "from {at:?} not up on the quay behind the wall after twenty seconds, feet at {feet:.2?}"
        );
    }
}

#[test]
fn a_bot_steering_out_into_a_wall_gives_it_up() {
    use crate::input::packed;
    use crate::movement::Bx;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let w = quay(
        &[0.0],
        &[
            Bx { min: [-3.0, 1.0, -22.0], max: [3.0, 4.0, -21.5] },
            Bx { min: [-20.0, 1.0, -90.0], max: [20.0, 1.25, -22.0] },
        ],
    );
    let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
    let m = Match { world: &w, seed: 7 };
    let mut me = player_spawn(2.0, 0.0, 1.0, -21.0, false);
    let mut b = Bot::steady(5);
    let behind = [0.25, 1.25, -23.25];
    b.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], 0, &mut true, &BOT);
    b.shore = Some(Shore {
        foot: [0.0, -1.25, -17.0],
        out: [0.0, 1.0],
        rise: [0.0, 1.0, -20.5],
        land: behind,
        line: [0.0, -15.0],
        via: None,
        risen: true,
    });
    let mut held = 0;
    for tick in 1..(10.0 / TICK) as u32 {
        let input = b.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], tick, &mut true, &BOT);
        assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
        if b.shore.is_some() {
            held = tick
        }
    }
    println!(
        "steering for the place behind the wall let go after {:.2} s, feet {:.2?}",
        held as f64 * TICK,
        [me.mv.x, me.mv.y, me.mv.z]
    );
    assert!((held as f64 * TICK) < 5.0, "still steering into the wall after {:.2} s", held as f64 * TICK);
    assert!(
        b.shore_off.iter().any(|o| o[..2] == [0.0, -17.0]),
        "the way out given up on land is not remembered: {:?}",
        b.shore_off
    );
}

#[test]
fn a_bot_in_the_water_with_no_way_out_heads_for_home() {
    use crate::input::packed;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let w = World { floor: -10.0, sea: Some(0.0), terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
    let m = Match { world: &w, seed: 7 };
    let mut me = player_spawn(2.0, 0.0, float_at(&w), 0.0, false);
    me.mv.grounded = false;
    let mut b = Bot::steady(5);
    for tick in 0..(4.0 / TICK) as u32 {
        let input = b.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], tick, &mut true, &BOT);
        assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
    }
    assert!(
        b.shore.is_none() && me.mv.z < -3.0,
        "with no way out it did not swim for home: feet {:.2?}",
        [me.mv.x, me.mv.y, me.mv.z]
    );
}

#[test]
fn a_bot_moved_drops_its_shore_and_bots_repick_on_their_own_ticks() {
    let w = quay(&[0.0], &[]);
    let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
    let mut me = crate::player::player_spawn(2.0, 0.0, float_at(&w), -8.0, false);
    me.mv.grounded = false;
    let mut b = Bot::steady(5);
    b.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], 0, &mut true, &BOT);
    assert!(b.shore.is_some(), "a swimmer picks a shore");
    b.shore_off.push([0.0; 4]);
    b.shore_still.1 = 2.0;
    b.placed();
    assert!(
        b.shore.is_none() && b.shore_off.is_empty() && b.shore_still.1 == 0.0,
        "placed elsewhere, the shore it picked and gave up are not kept"
    );
    let (mut c, mut may) = (Bot::steady(6), false);
    c.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], 0, &mut may, &BOT);
    assert!(c.shore.is_none(), "picked a shore with the tick's planning spent");
    may = true;
    c.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], 1, &mut may, &BOT);
    assert!(c.shore.is_some() && !may, "a shore was picked without spending the tick's planning");
    b.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], 1, &mut true, &BOT);

    let ticks: std::collections::HashSet<u32> = (0..64).map(|s| Bot::steady(s).shore_phase).collect();
    assert!(ticks.len() > SHORE_AGAIN as usize / 2, "bots re-pick on only {} ticks of {SHORE_AGAIN}", ticks.len());
}

#[test]
fn a_bot_far_out_past_the_swim_grid_swims_round_a_hull_to_the_steps() {
    use crate::movement::Bx;
    let hull = Bx { min: [-8.0, -3.0, -14.0], max: [8.0, 1.5, -12.0] };
    let (out, feet) = swim_out_for(150.0, &[0.0], &[hull], &[[0.0, 80.0]])[0];
    println!("swim out from 100 m: {out:?} s, feet {feet:.2?}");
    assert!(out.is_some(), "100 m out, still in the water after 150 s, feet at {feet:.2?}");
}

#[test]
fn a_bot_in_the_water_facing_away_turns_to_swim_forwards() {
    use crate::input::packed;
    use crate::movement::float_at;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let w = quay(&[0.0], &[]);
    let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
    let m = Match { world: &w, seed: 7 };
    let mut me = player_spawn(2.0, 0.0, float_at(&w), 0.0, false);
    (me.mv.grounded, me.yaw) = (false, std::f64::consts::PI);
    let mut b = Bot::steady(5);
    let mut last = (0.0, 0.0);
    for tick in 0..(1.5 / TICK) as u32 {
        let input = b.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], tick, &mut true, &BOT);
        last = (input.forward, input.right);
        assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
    }
    assert!(
        last.0 > 0.8,
        "after 1.5 s still swimming backwards or sideways: forward {:.2}, right {:.2}",
        last.0,
        last.1
    );
}

#[test]
fn a_bot_in_the_water_swims_round_a_hull_to_the_steps_behind_it() {
    use crate::movement::Bx;
    let hull = Bx { min: [-8.0, -3.0, -14.0], max: [8.0, 1.5, -12.0] };
    let from = [[0.0, -8.0], [-5.0, -11.4], [7.0, -10.0]];
    for (at, (out, feet)) in from.iter().zip(swim_out(&[0.0], &[hull], &from)) {
        println!("swim out round a hull from {at:?}: {out:?} s, feet {feet:.2?}");
        assert!(out.is_some(), "from {at:?} still in the water after twenty seconds, feet at {feet:.2?}");
    }
}

#[test]
fn a_bot_beside_a_low_float_it_cannot_climb_swims_on_to_the_steps() {
    use crate::movement::Bx;
    for top in [0.1, 0.25] {
        let float = Bx { min: [6.0, -3.0, -10.0], max: [12.0, top, -4.0] };
        let (out, feet) = swim_out_for(90.0, &[0.0], &[float], &[[9.0, -2.0]])[0];
        println!("swim out past a float {top} m over the sea: {out:?} s, feet {feet:.2?}");
        assert!(
            out.is_some_and(|t| t < 30.0) && feet[1] > 0.9,
            "beside a float {top} m over the sea: out after {out:?} s, feet at {feet:.2?}"
        );
    }
}

fn beach() -> World {
    use crate::movement::Bx;
    let boxes = (0..90)
        .map(|k| Bx { min: [-20.0, -10.0, -0.5 * (k + 1) as f64], max: [20.0, -2.0 + 0.1 * k as f64, -0.5 * k as f64] })
        .collect();
    World { floor: -10.0, sea: Some(0.0), terrain: None, boxes, ..Default::default() }
}

fn beach_landing(foe: Option<[f64; 3]>) -> Vec<(bool, bool, Stance, &'static str, [f64; 3])> {
    use crate::input::packed;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let w = beach();
    let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
    let m = Match { world: &w, seed: 7 };
    let mut me = player_spawn(2.0, 0.0, float_at(&w), 10.0, false);
    me.mv.grounded = false;
    let them = foe.map(|at| {
        let mut p = player_spawn(1.0, at[0], at[1], at[2], false);
        p.mv.grounded = true;
        p
    });
    let mut b = Bot::steady(5);
    if let Some(p) = &them {
        (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
        b.seen[0] = Seen { notice: 1.0, known: true, at: [p.mv.x, p.mv.y, p.mv.z], age: 0.0, ..Seen::default() };
        (b.fresh, b.target, b.against) = (false, Some(0), Some(0));
    }
    let mut out = None;
    (0..(30.0 / TICK) as u32)
        .map(|tick| {
            let others: Vec<_> = them
                .iter()
                .map(|p| {
                    Some(Body { mv: &p.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 })
                })
                .chain([None])
                .collect();
            if let (Some(p), Some(t)) = (&them, out) {
                if tick > t && (tick - t).is_multiple_of(8) {
                    b.struck(eye_point(&p.mv, 0.0, &w), 0)
                }
            }
            let input = b.think(&w, &nav, [0.0, -30.0], &me, others.len() - 1, &others, tick, &mut true, &BOT);
            assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
            let dry = me.mv.grounded && me.mv.y >= 0.0 && !swimming(&w, &me.mv);
            if dry && out.is_none() {
                out = Some(tick)
            }
            (dry, b.shore.is_some(), input.stance, b.why, [me.mv.x, me.mv.y, me.mv.z])
        })
        .collect()
}

#[test]
fn a_bot_out_of_the_water_on_a_gentle_beach_is_back_to_its_own_walking_within_a_second() {
    let ticks = beach_landing(None);
    let out = ticks.iter().position(|t| t.0).expect("never out of the water");
    let free = ticks.iter().skip(out).position(|t| !t.1).map(|k| out + k);
    println!(
        "out of the water at {:.2} s, {:.2?}; steered on to {:?} s, {:.2?}",
        out as f64 * TICK,
        ticks[out].4,
        free.map(|k| k as f64 * TICK),
        free.map(|k| ticks[k].4)
    );
    assert!(
        free.is_some_and(|k| (k - out) as f64 * TICK <= 1.0),
        "still steered {:?} ticks after it was out",
        free.map(|k| k - out)
    );
    assert!(ticks[out..].iter().all(|t| t.4[1] > -0.5), "back in the water after it got out");
}

#[test]
fn a_bot_shot_at_as_it_lands_crouches_or_makes_for_cover() {
    let ticks = beach_landing(Some([4.0, 2.0, -20.0]));
    let out = ticks.iter().position(|t| t.0).expect("never out of the water");
    let fought = ticks
        .iter()
        .skip(out)
        .take((2.0 / TICK) as usize)
        .position(|t| !t.1 && (t.2 == Stance::Crouch || t.3.contains("hide") || t.3.contains("hidden")));
    println!(
        "out at {:.2} s; reasons over 2 s: {:?}",
        out as f64 * TICK,
        ticks[out..].iter().take((2.0 / TICK) as usize).step_by(8).map(|t| (t.1, t.2, t.3)).collect::<Vec<_>>()
    );
    assert!(fought.is_some(), "shot at for 2 s out of the water, it neither crouched nor made for cover");
}

fn sea_fight(
    seed: u32,
    me_at: ([f64; 3], bool),
    foes: &[([f64; 3], bool)],
) -> Vec<(Option<usize>, Stance, bool, f64, bool)> {
    use crate::input::packed;
    use crate::movement::Bx;
    use crate::nav::NAV;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let w = World {
        floor: -10.0,
        sea: Some(0.0),
        terrain: None,
        boxes: vec![
            Bx { min: [-3.0, -10.0, -3.0], max: [3.0, 0.5, 3.0] },
            Bx { min: [-13.0, -10.0, -18.0], max: [-7.0, 0.5, -12.0] },
        ],
        ..Default::default()
    };
    let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
    let m = Match { world: &w, seed: 7 };
    let mut bodies: Vec<_> = foes
        .iter()
        .enumerate()
        .map(|(i, &(at, grounded))| {
            let mut p = player_spawn(1.0 + i as f64, 0.0, at[1], at[2], false);
            (p.mv.x, p.mv.grounded) = (at[0], grounded);
            p
        })
        .collect();
    let mut me = player_spawn(9.0, me_at.0[0], me_at.0[1], me_at.0[2], false);
    me.mv.grounded = me_at.1;
    let mut b = Bot::steady(seed);
    let n = foes.len() + 1;
    (b.seen, b.foes) = (vec![Seen::default(); n], vec![NO_FOE; n]);
    for (i, p) in bodies.iter().enumerate() {
        b.seen[i] = Seen { notice: 1.0, known: true, at: [p.mv.x, p.mv.y, p.mv.z], age: 0.0, ..Seen::default() }
    }
    (b.fresh, b.target, b.against) = (false, Some(0), Some(0));
    (b.aim.yaw, b.aim.pitch) =
        toward(eye_point(&me.mv, 0.0, &w), [bodies[0].mv.x, bodies[0].mv.y + bodies[0].mv.eye * 0.72, bodies[0].mv.z]);
    let mut ticks = Vec::new();
    for tick in 0..128 {
        let others: Vec<_> = bodies
            .iter()
            .map(|p| Some(Body { mv: &p.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }))
            .chain([None])
            .collect();
        let shots = me.life_shots;
        let input = b.think(&w, &nav, HOME, &me, n - 1, &others, tick, &mut true, &BOT);
        assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
        ticks.push((b.target, input.stance, me.life_shots > shots, me.mv.y, n > 2 && b.in_view(1)));
        for p in bodies.iter_mut() {
            player_step(
                p,
                &packed(&PlayerInput {
                    tick,
                    buttons: 0,
                    stance: Stance::Stand,
                    forward: 0.0,
                    right: 0.0,
                    yaw: 0.0,
                    pitch: 0.0,
                }),
                &m,
                &mut PlayerTick::default(),
            );
        }
    }
    ticks
}

#[test]
fn a_diver_the_water_shields_does_not_keep_a_bot_from_a_foe_it_can_shoot() {
    use crate::movement::float_at;
    let w = World { sea: Some(0.0), ..Default::default() };
    let diver = ([0.0, float_at(&w) - 2.0, -15.0], false);
    for seed in 1..=4 {
        let t = sea_fight(seed, ([0.0, 0.5, 0.0], true), &[diver, ([-10.0, 0.5, -15.0], true)]);
        let kept = t.windows(2).all(|p| !(p[0].4 && p[1].4) || p[1].0 == Some(1));
        assert!(
            t[..8].iter().any(|k| k.0 == Some(1)) && kept,
            "seed {seed}: (target, foe in view) {:?}",
            t.iter().map(|k| (k.0, k.4)).collect::<Vec<_>>()
        );
        assert!(t.iter().any(|k| k.2), "seed {seed}: it never fired at the foe in view");
        assert!(
            sea_fight(seed, ([0.0, 0.5, 0.0], true), &[diver]).iter().all(|k| k.0 == Some(0)),
            "seed {seed}: alone the diver is still watched"
        );
    }
}

#[test]
fn a_bot_in_the_sea_never_dives() {
    use crate::movement::float_at;
    let w = World { sea: Some(0.0), ..Default::default() };
    for seed in 1..=8 {
        let t = sea_fight(seed, ([0.0, float_at(&w), -15.0], false), &[([0.0, 0.5, 0.0], true)]);
        assert!(
            t.iter().all(|k| k.1 == Stance::Stand && k.3 >= float_at(&w) - 0.01),
            "seed {seed}: {:?}",
            t.iter().map(|k| (k.1, k.3)).collect::<Vec<_>>()
        );
    }
}

#[test]
fn a_bot_holds_fire_at_a_diver_the_water_would_spend_its_rounds_on_and_fires_at_a_swimmer_on_top() {
    for seed in 1..=4 {
        assert_eq!(duel_at_sea(seed, 2.0), (false, true), "seed {seed}: at a diver");
        assert_eq!(duel_at_sea(seed, 0.0), (true, true), "seed {seed}: at a swimmer on the surface");
    }
}
