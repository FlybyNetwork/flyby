use super::*;

fn pit() -> (World, Nav) {
    let deck = |x0: f64, x1: f64, z0: f64, z1: f64| crate::movement::Bx { min: [x0, 0.0, z0], max: [x1, 1.8, z1] };
    let w = World {
        boxes: vec![
            deck(-11.0, -2.0, -11.0, 11.0),
            deck(2.0, 11.0, -11.0, 11.0),
            deck(-2.0, 2.0, -11.0, -2.0),
            deck(-2.0, 2.0, 2.0, 11.0),
        ],
        floor: 0.0,
        terrain: None,
        ..Default::default()
    };
    let nav = Nav::build(&w, -10.0, 10.0, -10.0, 10.0, &crate::nav::NavRules { cell: 2.0, ..crate::nav::NAV });
    (w, nav)
}

#[test]
fn a_pit_dropped_into_and_left_by_no_way_is_not_main_ground_and_the_walk_home_steps_round_it() {
    let (_, nav) = pit();
    let (deck, down) = (nav.near(5.0, 1.8, 0.0).unwrap(), nav.near(0.0, 0.0, 0.0).unwrap());
    assert_eq!(nav.zone[deck as usize], nav.zone[down as usize], "a link joins them one way");
    assert!(nav.on_main(deck) && !nav.on_main(down), "the deck is main ground, the pit is not");
    let mv = crate::movement::spawn(3.0, 1.8, 0.0);
    let step = |g: f64| nav.near(mv.x - HOME_AHEAD * g.sin(), mv.y, mv.z - HOME_AHEAD * g.cos());
    let go = std::f64::consts::FRAC_PI_2;
    assert!(step(go).is_some_and(|p| !nav.on_main(p)), "the straight step lands in the pit");
    let turned = home_step(&nav, &mv, go).expect("a way round");
    assert!(
        wrap_yaw(turned - go).abs() > 0.1 && step(turned).is_some_and(|p| nav.on_main(p)),
        "turned onto the deck: {turned:.2}"
    );
}

#[test]
fn a_bot_stopping_to_fire_keeps_the_way_it_still_slides() {
    let (w, nav) = open_ground(vec![]);
    let start = |id: f64, z: f64| crate::player::player_spawn(id, 0.0, 0.0, z, false);
    let foe = start(1.0, -20.0);
    let others =
        [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }), None];
    for phase in [Phase::Settle, Phase::Pause] {
        for vx in [-2.0, 2.0] {
            let mut me = start(2.0, 0.0);
            (me.mv.vx, me.mv.grounded) = (vx, true);
            let mut b = Bot::steady(3);
            (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
            b.seen[0] = Seen { notice: 1.0, known: true, at: [0.0, 0.0, -20.0], age: 0.0, ..Seen::default() };
            (b.fresh, b.target, b.against, b.engaged) = (false, Some(0), Some(0), true);
            (b.style, b.phase, b.phase_for, b.steady) = (Style::Stand, phase, 1.0, 1.0);
            b.think(&w, &nav, HOME, &me, 1, &others, 0, &mut true, &BOT);
            assert_eq!((b.phase, b.strafed), (phase, vx.signum()), "sliding at {vx} m/s, {}", b.why);
        }
    }
}

#[test]
fn its_mark_of_being_inside_close_range_goes_with_a_new_target() {
    use crate::nav::NAV;
    use crate::player::player_spawn;
    let w = World { floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -30.0, 30.0, -30.0, 30.0, &NAV);
    let foe = player_spawn(1.0, 0.0, 0.0, -20.0, false);
    let me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
    let others =
        [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }), None];
    let mut b = Bot::steady(3);
    (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
    b.seen[0] = Seen { notice: 1.0, known: true, at: [0.0, 0.0, -20.0], age: 0.0, ..Seen::default() };
    (b.fresh, b.target, b.inside, b.phase, b.phase_for) = (false, None, true, Phase::Settle, 10.0);
    b.think(&w, &nav, HOME, &me, 1, &others, 0, &mut true, &BOT);
    assert!(b.target == Some(0) && !b.inside, "target {:?}, inside {}", b.target, b.inside);
}

#[test]
fn a_bot_stepping_back_out_of_its_close_range_in_a_lane_moves_rather_than_rocks_on_the_line() {
    let lane = |x: f64| crate::movement::Bx { min: [x - 0.2, 0.0, 5.0], max: [x + 0.2, 3.0, 25.0] };
    let from = [0.0, 0.0, BOT.close - 20.0 - 0.05];
    let mut bad = Vec::new();
    for seed in 1..=8 {
        let ticks = hide_scene(
            vec![lane(-1.1), lane(1.1)],
            from,
            from,
            seed,
            1.5,
            |b, _| {
                (b.phase, b.cover, b.hide) = (Phase::Move, None, false);
                b.phase_for = b.time_for(BOT.side, false)
            },
            |_| {},
        );
        let first = ticks.iter().position(|t| t.4 != Phase::Move).unwrap_or(ticks.len());
        let rocks = ticks[..first]
            .windows(2)
            .filter(|p| {
                (p[0].5 == "view:aside") != (p[1].5 == "view:aside")
                    && [p[0].5, p[1].5].iter().any(|w| w.starts_with("view:close"))
            })
            .count();
        if rocks > 2 {
            bad.push((seed, rocks))
        }
    }
    assert!(
        bad.is_empty(),
        "moves that turned between a step aside and closing in more than twice (seed, turns): {bad:?}"
    );
}

#[test]
fn a_bot_that_gives_up_its_run_to_reload_does_not_close_in_on_the_enemy_in_view() {
    let off = |p: [f64; 3]| [p[0], p[1], p[2] + 25.0];
    let wall = crate::movement::Bx { min: off(LOW_WALL.min), max: off(LOW_WALL.max) };
    let (mut bad, mut gave_up) = (Vec::new(), 0);
    for seed in 1..=6 {
        let ticks = hide_scene(
            vec![wall],
            off([-2.5, 0.0, 0.0]),
            off(SPOT),
            seed,
            run_cap(4.0, 0.0) + 1.5,
            |b, me| {
                run_to_hide(b, me);
                b.cover = Some(off(SPOT));
                me.gun.ammo = 3.0
            },
            |mv| mv.x = mv.x.min(-1.0),
        );
        let Some(after) = ticks.iter().position(|t| !t.3) else {
            continue;
        };
        gave_up += 1;
        let close = ticks[after..].iter().filter(|t| t.6 && t.5 == "view:close-in").count();
        if close > 0 {
            bad.push((seed, after as f64 * TICK, close))
        }
    }
    assert!(gave_up > 0, "no run was given up");
    assert!(bad.is_empty(), "closed in while reloading after the give-up (seed, given up at s, ticks): {bad:?}");
}

#[test]
fn a_careful_bot_closes_in_only_from_farther_and_an_aggressive_one_from_nearer() {
    let [careful, steady, aggressive] = [Temper::Careful, Temper::Steady, Temper::Aggressive]
        .map(|temper| Bot { temper, ..Bot::steady(3) }.close(&BOT));
    assert!(aggressive < steady && steady == BOT.close && careful > steady, "{careful} {steady} {aggressive}");
}

fn corner_moves(far: f64, stance: Stance, eye: f64) -> Vec<((f64, f64), f64, f64, Option<(bool, f64)>)> {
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
    let threat = [0.0, Stance::Stand.eye(), -far];
    let mut out = Vec::new();
    for i in 0..70 {
        for k in 0..24 {
            let (x, z) = (-3.5 + i as f64 * 0.1, -3.9 + k as f64 * 0.1);
            let me = MoveState { stance, eye, ..spawn(x, 0.0, z) };
            let Some(c) = nav.near(x, 0.0, z).and_then(|p| cover(&nav, &w, p, threat, COVER)) else {
                continue;
            };
            let off = |q: u32| (nav.places[q as usize].x - x).hypot(nav.places[q as usize].z - z);
            let mut b = Bot::steady(7);
            b.take_cover(&nav, &w, &me, threat, false, &BOT);
            out.push(((x, z), off(c.hide), off(c.peek), b.cover.map(|q| (b.hide, (q[0] - x).hypot(q[2] - z)))));
        }
    }
    out
}

#[test]
fn at_a_corner_a_move_between_bursts_is_not_a_step_to_a_spot_it_reaches_before_half_a_metre() {
    for (far, stance, eye) in [
        (22.0, Stance::Stand, Stance::Stand.eye()),
        (40.0, Stance::Crouch, Stance::Crouch.eye()),
        (40.0, Stance::Stand, Stance::Crouch.eye() + 0.17),
    ] {
        let moves = corner_moves(far, stance, eye);
        let cases = moves.iter().filter(|m| m.1 > 0.4 && m.2 > 0.4 && m.2 < 0.9).count();
        let short: Vec<_> = moves.iter().filter(|m| m.3.is_some_and(|(hide, d)| !hide && d < 0.9)).collect();
        assert!(cases > 0, "no spot at the corner with a short step out to fire from, {far} m off");
        assert!(short.is_empty(), "{far} m off, {stance:?} with the eye at {eye}: of {cases} spots, these made for a spot to fire from under 0.9 m off: {short:?}");
    }
}

#[test]
fn low_at_its_hiding_spot_a_move_between_bursts_is_not_a_duck_where_it_is() {
    for (stance, eye) in [(Stance::Crouch, Stance::Crouch.eye()), (Stance::Stand, Stance::Crouch.eye() + 0.07)] {
        let moves = corner_moves(40.0, stance, eye);
        let cases = moves.iter().filter(|m| m.1 <= 0.4).count();
        let at: Vec<_> = moves.iter().filter(|m| m.3.is_some_and(|(hide, d)| hide && d <= 0.4)).collect();
        assert!(cases > 0, "no place at its hiding spot at the corner");
        assert!(at.is_empty(), "{stance:?} with the eye at {eye}: of {cases} places at a hiding spot, these made for one they were at: {at:?}");
    }
}

#[test]
fn a_bot_hunts_from_its_own_side_only_where_it_can_walk_there() {
    use crate::movement::Bx;
    let mut b = Bot::steady(1);
    b.hunt_side = 1.0;
    let (me, at) = (spawn(0.0, 0.0, 0.0), [0.0, 0.0, -20.0]);
    let off = (20.0 * HUNT_WIDE).min(HUNT_OFF);
    let (w, nav) = open_ground(vec![]);
    assert_eq!(b.hunt_to(&nav, &w, &me, at), [off, 0.0, -20.0]);

    let (x, z) = (off, -20.0);
    let yard = vec![
        Bx { min: [x - 2.3, 0.0, z - 2.3], max: [x + 2.3, 3.0, z - 2.0] },
        Bx { min: [x - 2.3, 0.0, z + 2.0], max: [x + 2.3, 3.0, z + 2.3] },
        Bx { min: [x - 2.3, 0.0, z - 2.3], max: [x - 2.0, 3.0, z + 2.3] },
        Bx { min: [x + 2.0, 0.0, z - 2.3], max: [x + 2.3, 3.0, z + 2.3] },
    ];
    let (w, nav) = open_ground(yard);
    assert!(nav.at(x, 0.0, z).is_some(), "the yard has no place on the walking map");
    assert_eq!(b.hunt_to(&nav, &w, &me, at), at);
}

#[test]
fn a_bot_whose_side_point_is_round_a_wall_the_long_way_hunts_the_body_at_its_own_place() {
    use crate::input::packed;
    use crate::player::{player_step, Match, PlayerTick};
    let (w, nav, mut me, foe, mut b) = hunting_by_a_wall(true);
    let (m, at) = (Match { world: &w, seed: 7 }, [0.0, 0.0, -20.0]);
    let side = b.hunt_to(&nav, &w, &me.mv, at);
    assert!(side[0] > 3.7, "the side point is not past the wall: {side:?}");
    let (mut back, mut near) = (0.0_f64, f64::MAX);
    for tick in 1..=(10.0 / TICK) as u32 {
        let others =
            [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }), None];
        let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
        assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
        (back, near) = (back.max(me.mv.z), near.min((me.mv.x - at[0]).hypot(me.mv.z - at[2])));
        if near <= BOT.checked {
            break;
        }
    }
    assert!(back < 1.0, "walked {back:.1} m away from the body, round the wall");
    assert!(near <= BOT.checked, "came no nearer than {near:.1} m to the body's place in 10 s");
}

fn hunting_by_a_wall(wall: bool) -> (World, Nav, crate::player::Player, crate::player::Player, Bot) {
    use crate::movement::Bx;
    use crate::player::player_spawn;
    let (w, nav) = open_ground(if wall { vec![Bx { min: [3.4, 0.0, -41.0], max: [3.7, 3.0, 8.0] }] } else { vec![] });
    let mut me = player_spawn(3.0, 0.0, 0.0, 0.0, false);
    me.mv.grounded = true;
    let foe = player_spawn(1.0, 30.0, 0.0, -38.0, false);
    let mut b = Bot::steady(7);
    b.hunt_side = 1.0;
    (b.seen, b.heard, b.place_in, b.foes) =
        (vec![Seen::default(); 2], vec![Heard::default(); 2], vec![0.0; 2], vec![NO_FOE; 2]);
    b.seen[0] = Seen { notice: 1.0, known: true, at: [0.0, 0.0, -20.0], age: 1.0, ..Seen::default() };
    (b.fresh, b.target, b.against) = (false, Some(0), Some(0));
    (w, nav, me, foe, b)
}

#[test]
fn a_bot_keeps_a_side_walk_a_little_longer() {
    use crate::input::packed;
    use crate::player::{player_step, Match, PlayerTick};
    let (w, nav, mut me, foe, mut b) = hunting_by_a_wall(false);
    for tick in 1..=(1.0 / TICK) as u32 {
        let others =
            [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }), None];
        let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
        assert!(player_step(&mut me, &packed(&input), &Match { world: &w, seed: 7 }, &mut PlayerTick::default()));
    }
    assert!(
        b.hunt_flat.is_none() && b.goal[0] > 6.0,
        "on open ground it gave up its side point: {:?}, walking to {:?}",
        b.hunt_flat,
        b.goal
    );
}

#[test]
fn ways_aside_that_gained_nothing_are_let_go_once_the_view_turns_or_the_body_moves() {
    use crate::nav::NAV;
    let w = World { floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -10.0, 10.0, -10.0, 10.0, &NAV);
    let me = spawn(0.0, 0.0, 0.0);
    let spent = || {
        let mut b = Bot::steady(3);
        b.side = 1.0;
        let ways = (0..400)
            .take_while(|_| {
                b.new_tick();
                b.aside(&nav, &w, &me, 1.0, 0.0).is_some()
            })
            .count();
        assert!(ways < 400, "never ran out of ways");
        b
    };
    let turned = |deg: f64| {
        let y: f64 = deg.to_radians();
        let mut b = spent();
        b.new_tick();
        b.aside(&nav, &w, &me, y.cos(), y.sin())
    };
    assert_eq!(turned(0.0), None, "a way again at the same view");
    assert_eq!(turned(30.0), None, "a way again turned 30 degrees");
    assert!(turned(60.0).is_some(), "no way turned 60 degrees");
    assert!(turned(90.0).is_some(), "no way turned 90 degrees");
    let mut b = spent();
    b.new_tick();
    assert!(b.aside(&nav, &w, &spawn(1.2, 0.0, 0.0), 1.0, 0.0).is_some(), "no way 1.2 m on");
}

#[test]
fn a_bot_moving_to_reload_takes_a_way_struck_off_for_hiding_its_target() {
    use crate::nav::NAV;
    let w = World { floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -10.0, 10.0, -10.0, 10.0, &NAV);
    let me = spawn(0.0, 0.0, 0.0);
    let way = |due: bool| {
        let mut b = Bot::steady(3);
        (b.side, b.phase, b.due, b.failed_from) = (1.0, Phase::Move, due, [0.0, 0.0, 1.0, 0.0]);
        b.failed = vec![([1.0, 0.0], true), ([-1.0, 0.0], true), ([0.0, -1.0], true), ([0.0, 1.0], false)];
        b.new_tick();
        b.aside(&nav, &w, &me, 1.0, 0.0)
    };
    assert_eq!(way(false), None, "a way struck off for hiding the target taken with no reload due");
    let (a, _) = way(true).expect("moving to reload with open ground about, it had no way to step");
    assert!(a >= 0.0, "it stepped back into the way that gained nothing");
}

#[test]
fn a_step_aside_is_not_marked_failed_for_a_move_made_between_its_ticks() {
    use crate::nav::NAV;
    let w = World { floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -10.0, 10.0, -10.0, 10.0, &NAV);
    let mut b = Bot::steady(3);
    b.side = 1.0;
    let mut me = spawn(0.0, 0.0, 0.0);
    let mut way = None;
    for _ in 0..30 {
        b.new_tick();
        way = b.aside(&nav, &w, &me, 1.0, 0.0);
        let (a, r) = way.unwrap();
        (me.x, me.z) = (me.x + r * 0.05, me.z - a * 0.05);
    }
    b.new_tick();
    let (a, r) = way.unwrap();
    (me.x, me.z) = (me.x - r * 0.3, me.z + a * 0.3);
    b.new_tick();
    assert_eq!(b.aside(&nav, &w, &me, 1.0, 0.0), way, "the way under way was dropped");
    assert!(b.failed.is_empty(), "a way was marked as gaining nothing: {:?}", b.failed);
}

#[test]
fn a_lane_one_place_wide_at_a_slant_to_the_view_is_stepped_along() {
    use crate::{movement::Bx, nav::NAV};
    let w = World {
        boxes: vec![
            Bx { min: [-6.0, 0.0, -3.0], max: [6.0, 2.5, -0.5] },
            Bx { min: [-6.0, 0.0, 1.0], max: [6.0, 2.5, 3.0] },
        ],
        floor: 0.0,
        terrain: None,
        ..Default::default()
    };
    let nav = Nav::build(&w, -10.0, 10.0, -10.0, 10.0, &NAV);
    let me = spawn(0.25, 0.0, 0.25);
    let (c, s) = (0.6, 0.8);
    let row = |z: f64| (-8..8).filter(|&i| nav.at(i as f64 * 0.5 + 0.25, 0.0, z).is_some()).count();
    assert!(
        row(0.75) == 0 && row(-0.25) == 0 && row(0.25) > 10,
        "the lane is not one place wide: {} {} {}",
        row(-0.25),
        row(0.25),
        row(0.75)
    );
    let mut b = Bot::steady(3);
    b.side = -1.0;
    b.new_tick();
    let (a, r) = b.aside(&nav, &w, &me, c, s).expect("no way along the lane");
    let (dx, dz) = (r * c - a * s, -r * s - a * c);
    assert!(dz.abs() < 0.1 * dx.abs(), "the way ({dx:.2}, {dz:.2}) is not along the lane");
    assert!(a <= 0.0, "the way leads toward the view: ahead {a:.2}");
}

fn walk_lane(end: Option<f64>, n: usize, free: impl Fn(f64) -> bool) -> (Bot, Vec<i8>, Vec<f64>) {
    use crate::{movement::Bx, nav::NAV};
    let mut boxes =
        vec![Bx { min: [-6.0, 0.0, -3.0], max: [6.0, 2.5, -0.5] }, Bx { min: [-6.0, 0.0, 1.0], max: [6.0, 2.5, 3.0] }];
    if let Some(x) = end {
        boxes.push(Bx { min: [x, 0.0, -0.5], max: [x + 1.0, 2.5, 1.0] })
    }
    let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -10.0, 10.0, -10.0, 10.0, &NAV);
    let (mut me, (c, s)) = (spawn(0.25, 0.0, 0.25), (0.6, 0.8));
    let (mut b, mut ways, mut xs) = (Bot::steady(3), Vec::new(), Vec::new());
    b.side = -1.0;
    for _ in 0..n {
        b.new_tick();
        let way = b.aside(&nav, &w, &me, c, s);
        let (dx, dz) = way.map_or((0.0, 0.0), |(a, r)| (r * c - a * s, -r * s - a * c));
        ways.push(if dx > 0.01 {
            1
        } else if dx < -0.01 {
            -1
        } else {
            0
        });
        if free(me.x + 0.06 * dx) {
            (me.x, me.z) = (me.x + 0.06 * dx, me.z + 0.06 * dz)
        }
        xs.push(me.x);
    }
    (b, ways, xs)
}

#[test]
fn out_of_a_slanted_lane_onto_open_ground_the_lane_step_is_dropped() {
    use crate::{movement::Bx, nav::NAV};
    let w = World {
        boxes: vec![
            Bx { min: [-6.0, 0.0, -3.0], max: [6.0, 2.5, -0.5] },
            Bx { min: [-6.0, 0.0, 1.0], max: [6.0, 2.5, 3.0] },
        ],
        floor: 0.0,
        terrain: None,
        ..Default::default()
    };
    let nav = Nav::build(&w, -12.0, 12.0, -12.0, 12.0, &NAV);
    let (mut me, (c, s)) = (spawn(4.75, 0.0, 0.25), (0.6, 0.8));
    let mut b = Bot::steady(3);
    b.side = -1.0;
    let (mut out, mut swapped) = (Vec::new(), Vec::new());
    for _ in 0..120 {
        b.new_tick();
        if me.x > 8.0 {
            b.side = 1.0
        }
        let Some((a, r)) = b.aside(&nav, &w, &me, c, s) else {
            break;
        };
        if me.x > 8.0 {
            swapped.push((a, r))
        } else if me.x > 7.2 {
            out.push((a, r, b.way_lane))
        }
        let (dx, dz) = (r * c - a * s, -r * s - a * c);
        (me.x, me.z) = (me.x + 0.06 * dx, me.z + 0.06 * dz);
    }
    assert!(
        !out.is_empty() && out.iter().all(|&(_, r, lane)| !lane && (r == 0.0 || r.abs() == 1.0)),
        "still on the lane step in the open: {:?}",
        &out[..out.len().min(8)]
    );
    assert!(
        swapped.len() > 2 && swapped[1..].iter().all(|&(a, r)| (a, r) == (0.0, 1.0) || (a, r) == (-1.0, 0.0)),
        "kept the old side in the open: {:?}",
        &swapped[..swapped.len().min(8)]
    );
}

#[test]
fn a_lane_step_follows_the_lane_as_the_view_turns() {
    use crate::{movement::Bx, nav::NAV};
    let w = World {
        boxes: vec![
            Bx { min: [-6.0, 0.0, -3.0], max: [6.0, 2.5, -0.5] },
            Bx { min: [-6.0, 0.0, 1.0], max: [6.0, 2.5, 3.0] },
        ],
        floor: 0.0,
        terrain: None,
        ..Default::default()
    };
    let nav = Nav::build(&w, -10.0, 10.0, -10.0, 10.0, &NAV);
    for blocked in [false, true] {
        let (mut me, mut b, mut yaw) = (spawn(0.25, 0.0, 0.25), Bot::steady(3), 0.8f64.atan2(0.6));
        b.side = -1.0;
        for _ in 0..40 {
            b.new_tick();
            yaw += 0.3f64.to_radians();
            let (c, s) = (yaw.cos(), yaw.sin());
            let Some((a, r)) = b.aside(&nav, &w, &me, c, s) else {
                break;
            };
            let (dx, dz) = (r * c - a * s, -r * s - a * c);
            assert!(
                !b.way_lane || dz.abs() < 0.1 * dx.abs(),
                "the lane step ({dx:.2}, {dz:.2}) leaves the lane's line"
            );
            if !blocked || me.x + 0.06 * dx < 0.6 {
                (me.x, me.z) = (me.x + 0.06 * dx, me.z + 0.06 * dz)
            }
        }
        assert!(!blocked || !b.failed.is_empty(), "a turning view kept the blocked lane step's clock from running");
    }
}

#[test]
fn at_the_dead_end_of_a_slanted_lane_it_stops_rather_than_rocking() {
    let (_, ways, xs) = walk_lane(Some(1.5), 160, |_| true);
    let turns = ways.windows(2).filter(|p| p[0] != 0 && p[1] != 0 && p[0] != p[1]).count();
    let last = &xs[80..];
    let span = last.iter().fold(f64::MIN, |a, &b| a.max(b)) - last.iter().fold(f64::MAX, |a, &b| a.min(b));
    assert!(
        turns <= 1 && span < 0.07,
        "rocked: {turns} turns, the last 80 ticks over {span:.2} m; ways {:?}",
        &ways[..40]
    );
    assert!(ways[80..].iter().all(|&w| w == 0), "still stepping at the dead end: {:?}", &ways[80..120]);
}

#[test]
fn a_lane_step_into_a_wall_the_grid_misses_is_marked_failed() {
    let (b, ways, _) = walk_lane(None, 40, |x| x < 0.6);
    assert!(!b.failed.is_empty(), "the blocked lane step was never marked failed: {:?}", &ways);
    assert!(b.way_for < 0.25 || ways[ways.len() - 1] != 1, "still pushing at the wall");
}

#[test]
fn reloading_in_a_slanted_lane_with_cover_past_its_end_a_bot_walks_to_cover() {
    use crate::movement::Bx;
    let lane = vec![
        Bx { min: [9.0, 0.0, -3.0], max: [21.0, 1.0, -0.5] },
        Bx { min: [9.0, 0.0, 1.0], max: [21.0, 1.0, 3.0] },
        Bx { min: [21.0, 0.0, -3.0], max: [24.0, 2.5, -0.5] },
    ];
    let (phase, why, out) = on_ground(lane, false, |b, me| {
        (me.mv.x, me.mv.z, me.gun.ammo) = (19.25, 0.25, 3.0);
        (b.phase, b.phase_for, b.cover, b.engaged, b.side) = (Phase::Move, 1.0, None, true, 1.0);
        (b.aim.yaw, b.aim.pitch) = toward([19.25, Stance::Stand.eye(), 0.25], [0.0, Stance::Stand.eye(), -20.0]);
    });
    println!("LANE: {phase:?} {why} forward {} right {}", out.forward, out.right);
    assert_eq!(why, "view:walk-hide", "stepped along the lane in the enemy's view instead of walking to cover");
}

fn pressed_from(b: &mut Bot, at: [f64; 3]) {
    b.seen.resize(2, Seen::default());
    b.foes.resize(2, NO_FOE);
    b.seen[1] = Seen { known: true, at, age: 1.0, ..Default::default() };
    (b.foes[1].ages[0], b.foes[1].ages[1]) = (0.1, 0.3);
}

#[test]
fn ambushed_with_hidden_ground_to_one_side_a_bot_steps_that_way() {
    let (w, nav) = open_ground(vec![crate::movement::Bx { min: [1.2, 0.0, 0.6], max: [1.6, 3.0, 4.0] }]);
    let me = spawn(0.0, 0.0, 0.0);
    let mut b = Bot::steady(5);
    (b.side, b.shooters) = (-1.0, vec![[-18.0, Stance::Stand.eye(), 0.0]]);
    assert!(b.meet_ambush(&nav, &w, &me, [18.0, Stance::Stand.eye(), 0.0], &BOT), "stood");
    assert!(b.cover.is_none() && b.off, "the scene: not a step aside (cover {:?})", b.cover);
    assert_eq!(b.side, 1.0, "stepped away from the hidden ground");
}

#[test]
fn a_walk_home_or_away_is_never_held_for_a_body_that_presses_it() {
    let w = World { boxes: vec![LOW_WALL], floor: 0.0, terrain: None, ..Default::default() };
    let me = spawn(-1.5, 0.0, 0.0);
    let mut b = Bot::steady(5);
    pressed_from(&mut b, [0.0, 0.0, -15.0]);
    let out =
        PlayerInput { tick: 0, buttons: 0, stance: Stance::Stand, forward: 0.0, right: -1.0, yaw: 0.0, pitch: 0.0 };
    assert!(b.holds_move(&w, &me, &out), "the scene: a step out of the wall's shelter was not held");
    b.homeward = 1.0;
    assert!(!b.holds_move(&w, &me, &out), "a walk home was held");
    (b.homeward, b.flee) = (0.0, true);
    assert!(!b.holds_move(&w, &me, &out), "a walk away was held");
}

#[test]
fn a_step_is_not_held_where_another_body_that_hit_it_sees_it() {
    let w = World { boxes: vec![LOW_WALL], floor: 0.0, terrain: None, ..Default::default() };
    let me = spawn(-1.5, 0.0, 0.0);
    let mut b = Bot::steady(5);
    pressed_from(&mut b, [0.0, 0.0, -15.0]);
    let out =
        PlayerInput { tick: 0, buttons: 0, stance: Stance::Stand, forward: 0.0, right: -1.0, yaw: 0.0, pitch: 0.0 };
    assert!(b.holds_move(&w, &me, &out), "the scene: a step out of the wall's shelter was not held");
    b.seen.resize(3, Seen::default());
    b.foes.resize(3, NO_FOE);
    b.seen[2] = Seen { known: true, at: [0.0, 0.0, 15.0], age: 1.0, ..Default::default() };
    b.foes[2].hit = 0.1;
    assert!(!b.presses(2), "the scene: the second body presses it");
    assert!(!b.holds_move(&w, &me, &out), "held where a body that hit it from out of view sees it");
}

#[test]
fn a_standing_step_is_not_held_where_another_body_sees_it_standing() {
    let tall = crate::movement::Bx { max: [6.0, 3.0, -1.0], ..LOW_WALL };
    let low = crate::movement::Bx { min: [-2.0, 0.0, 1.0], max: [6.0, 1.4, 1.6] };
    let w = World { boxes: vec![tall, low], floor: 0.0, terrain: None, ..Default::default() };
    let me = spawn(-1.5, 0.0, 0.0);
    let mut b = Bot::steady(5);
    pressed_from(&mut b, [0.0, 0.0, -15.0]);
    b.seen.resize(3, Seen::default());
    b.foes.resize(3, NO_FOE);
    b.seen[2] = Seen { known: true, at: [0.0, 0.0, 15.0], age: 1.0, ..Default::default() };
    b.foes[2].hit = 0.1;
    let out =
        PlayerInput { tick: 0, buttons: 0, stance: Stance::Stand, forward: 0.0, right: -1.0, yaw: 0.0, pitch: 0.0 };
    let at = [me.x, me.y, me.z];
    assert!(
        !b.presses(2)
            && b.unseen_by_others(&w, at, None, Stance::Crouch)
            && !b.unseen_by_others(&w, at, None, Stance::Stand),
        "the scene: the second body presses it, or sees it crouched, or not standing"
    );
    assert!(!b.holds_move(&w, &me, &out), "held standing where a body that hit it from out of view sees it");
}

#[test]
fn with_no_hidden_step_a_bot_walks_to_the_nearest_hidden_ground_as_no_lane_step() {
    let (w, nav) = open_ground(vec![crate::movement::Bx { min: [-3.2, 0.0, -6.0], max: [-2.8, 3.0, -2.5] }]);
    let me = spawn(0.0, 0.0, 0.0);
    let mut b = Bot::steady(5);
    pressed_from(&mut b, [-20.0, 0.0, 0.0]);
    b.side = 1.0;
    b.new_tick();
    let (a, r) = b.aside(&nav, &w, &me, 1.0, 0.0).expect("no way");
    assert!(-a < -0.5 * r.abs(), "the way (ahead {a:.2}, right {r:.2}) does not lead to the ground behind the wall");
    assert!(!b.way_lane, "a walk to hidden ground taken as a lane step");
}

#[test]
fn stepping_off_a_noticed_flankers_line_a_bot_makes_for_ground_hidden_from_it() {
    let (w, nav) = open_ground(vec![crate::movement::Bx { min: [1.2, 0.0, 0.6], max: [1.6, 3.0, 4.0] }]);
    let me = spawn(0.0, 0.0, 0.0);
    let eyes = [[18.0, Stance::Stand.eye(), 0.0]];
    let mut b = Bot::steady(5);
    b.step_off(&nav, &w, &me, [0.0, Stance::Stand.eye(), -50.0], &eyes, &BOT);
    assert!(
        b.phase == Phase::Move && b.off && b.cover.is_none(),
        "no step off the line, or one that may close in (cover {:?})",
        b.cover
    );
}

#[test]
fn ambushed_in_the_open_a_bot_steps_off_the_shooters_line() {
    let (w, nav) = open_ground(vec![]);
    let me = spawn(0.0, 0.0, 0.0);
    let mut b = Bot::steady(5);
    assert!(b.meet_ambush(&nav, &w, &me, [18.0, Stance::Stand.eye(), 0.0], &BOT), "stood");
    assert!(b.phase == Phase::Move && b.off && !b.hide && b.cover.is_none(), "not a step aside (cover {:?})", b.cover);
}

#[test]
fn a_way_aside_refused_inside_the_hold_is_not_marked_failed() {
    let (_, b, _) = duel_set(gun_def(false, false).def.mag, 1, 18.0, Some(Style::Run), &[], 0.5, |b| {
        (b.strafed, b.side, b.since_shot, b.steady) = (-1.0, 1.0, -0.2, 0.0)
    });
    println!(
        "REFUSED: way {:?} side {} strafed {} since {} why {} failed {:?}",
        b.way, b.side, b.strafed, b.since_shot, b.why, b.failed
    );
    assert!(b.failed.is_empty(), "a refused way was marked failed: {:?}", b.failed);
}

#[test]
fn a_walk_to_cover_by_the_navs_way_follows_one_route() {
    let (mut b, w, nav) = hides_from(vec![CRATE_LEFT], [0.0; 3], ENEMY, true);
    let (mut at, mut routes) = ([0.0; 3], Vec::new());
    for _ in 0..40 {
        if hidden_from(&w, at, ENEMY) {
            break;
        }
        let Some(next) = b.way_to_cover(&nav, &w, &spawn(at[0], at[1], at[2]), ENEMY) else {
            break;
        };
        routes.push(b.hide_way.clone());
        at = next;
    }
    assert!(hidden_from(&w, at, ENEMY), "did not reach a hidden spot: {at:?}");
    assert!(
        !routes[0].is_empty() && routes.windows(2).all(|r| r[0] == r[1]),
        "the route was found again on the way: {} routes",
        routes.len()
    );
}

#[test]
fn a_bot_off_its_kept_way_finds_the_way_again() {
    let (_, nav) = open_ground(vec![crate::movement::Bx { min: [-0.9, 0.0, -2.0], max: [-0.6, 3.0, 2.0] }]);
    let at = |q: u32| {
        let q = nav.places[q as usize];
        [q.x, q.y, q.z]
    };
    let (from, end, off) =
        (nav.near(0.0, 0.0, 0.0).unwrap(), nav.near(-1.5, 0.0, 0.0).unwrap(), nav.near(1.0, 0.0, 0.0).unwrap());
    let mut b = Bot::steady(1);
    b.hide_way = nav.route_with(from, end, 0, false).unwrap();
    assert!(
        !nav.straight(from, end) && !b.hide_way.contains(&off),
        "the scene: the spot is straight on, or a metre east is on the way"
    );
    let next = b.way_point(&nav, &spawn(1.0, 0.0, 0.0), at(end));
    let n = nav.near(next[0], next[1], next[2]).unwrap();
    assert!(
        next != at(end) && (n == off || nav.straight(off, n)),
        "walked straight at the spot from off its way: next {next:?}"
    );
}

#[test]
fn a_run_begun_off_its_kept_way_is_measured_by_the_way() {
    let (_, nav) = open_ground(vec![crate::movement::Bx { min: [-0.9, 0.0, -2.0], max: [-0.6, 3.0, 2.0] }]);
    let at = |q: u32| {
        let q = nav.places[q as usize];
        [q.x, q.y, q.z]
    };
    let (from, end) = (nav.near(0.0, 0.0, 0.0).unwrap(), nav.near(-1.5, 0.0, 0.0).unwrap());
    let mut b = Bot::steady(1);
    b.hide_way = nav.route_with(from, end, 0, false).unwrap();
    let flat = |a: [f64; 3], c: [f64; 3]| (a[0] - c[0]).hypot(a[2] - c[2]);
    let me = [1.0, 0.0, 0.0];
    let by_way = flat(me, at(b.hide_way[0])) + b.hide_way.windows(2).map(|s| flat(at(s[0]), at(s[1]))).sum::<f64>();
    let left = b.walk_left(&nav, me, at(end));
    assert!(
        !b.hide_way.contains(&nav.near(me[0], me[1], me[2]).unwrap()) && by_way > flat(me, at(end)) + 1.0,
        "the scene: on the way, or the way is not round the wall"
    );
    assert!(
        (left - by_way).abs() < 1e-9,
        "measured {left:.2} m, the way there is {by_way:.2} m, straight {:.2} m",
        flat(me, at(end))
    );
}

#[test]
fn a_body_inside_hunt_straight_is_hunted_at_its_own_place_and_one_past_it_from_the_side() {
    let mut b = Bot::steady(1);
    b.hunt_side = 1.0;
    let (w, nav) = open_ground(vec![]);
    let me = spawn(0.0, 0.0, 0.0);
    let (inside, past) = ([0.0, 0.0, -(HUNT_STRAIGHT - 0.05)], [0.0, 0.0, -(HUNT_STRAIGHT + 0.05)]);
    assert_eq!(b.hunt_to(&nav, &w, &me, inside), inside);
    assert!(b.hunt_to(&nav, &w, &me, past)[0] > 2.0, "hunted a body past {HUNT_STRAIGHT} m head on");
}

#[test]
fn with_no_way_to_its_side_point_a_bot_hunts_the_body_at_its_own_place_and_lets_both_go_with_the_body() {
    use crate::player::player_spawn;
    let (w, nav) = open_ground(vec![]);
    let mut me = player_spawn(3.0, 0.0, 0.0, 0.0, false);
    me.mv.grounded = true;
    let foe = player_spawn(1.0, 0.0, 0.0, 25.0, false);
    let others =
        [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }), None];
    let at = [0.0, -3.0, -20.0];
    let set = |b: &mut Bot| {
        b.hunt_side = 1.0;
        (b.seen, b.heard, b.place_in, b.foes) =
            (vec![Seen::default(); 2], vec![Heard::default(); 2], vec![0.0; 2], vec![NO_FOE; 2]);
        b.seen[0] = Seen { notice: 1.0, known: true, at, age: 5.0, ..Seen::default() };
        (b.fresh, b.target, b.against) = (false, Some(0), Some(0));
    };
    let mut b = Bot::steady(7);
    set(&mut b);
    assert_ne!(b.hunt_to(&nav, &w, &me.mv, at), at, "the side point is not taken");
    b.think(&w, &nav, HOME, &me, 1, &others, 1, &mut true, &BOT);
    assert!(
        b.why == "out:hunt" && b.hunt_flat == Some(0),
        "no way to the side point did not turn it to the body's own place: {} {:?}",
        b.why,
        b.hunt_flat
    );
    for tick in 2..=64 {
        b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
    }
    assert!(
        !b.seen[0].known && b.hunt_flat.is_none(),
        "kept the side point it gave up after letting the body go: {:?}",
        b.hunt_flat
    );
    let mut b = Bot::steady(7);
    set(&mut b);
    b.hunt_flat = Some(0);
    b.forget(0);
    assert_eq!(b.hunt_flat, None, "kept hunting a seat's new holder head on");
    b.hunt_flat = Some(0);
    b.placed();
    b.think(&w, &nav, HOME, &me, 1, &others, 2, &mut true, &BOT);
    assert_eq!(b.hunt_flat, None, "a new life kept the last one's side point given up");
}
