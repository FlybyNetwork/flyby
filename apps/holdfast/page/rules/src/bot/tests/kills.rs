use super::*;

#[derive(Clone, Copy, PartialEq)]
enum Second {
    No,
    Aside,
    Behind,
    Hits,
}

struct After {
    pulls: Vec<(f64, f64, f64, u32, bool, bool)>,
    steps: Vec<Feet>,
    kept: Option<Feet>,
    first: u32,
    outs: Vec<PlayerInput>,
}

fn pulls_after_kill(seed: u32, gun: &str, far: f64, second: Second, prep: impl FnOnce(&mut Bot)) -> After {
    use crate::nav::NAV;
    use crate::player::player_spawn;
    let wall = matches!(second, Second::Behind | Second::Hits)
        .then_some(crate::movement::Bx { min: [-6.0, 0.0, 2.0], max: [6.0, 3.0, 3.0] });
    let w = World { boxes: wall.into_iter().collect(), floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -20.0, 20.0, -30.0, 10.0, &NAV);
    let body = |id: f64, x: f64, z: f64| player_spawn(id, x, 0.0, z, false);
    let aside = second == Second::Aside;
    let (foes, mut me) = (
        [body(1.0, 0.0, -far), if aside { body(3.0, far * 0.58, -far) } else { body(3.0, 0.0, far) }],
        body(2.0, 0.0, 0.0),
    );
    me.ads = 1.0;
    let mut others: Vec<Option<Body>> = foes
        .iter()
        .take(1 + (second != Second::No) as usize)
        .map(|o| Some(Body { mv: &o.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }))
        .collect();
    others.push(None);
    let me_seat = others.len() - 1;
    let mut b = Bot::steady(seed);
    let mut first_buttons = 0;
    let first = (0..640).find(|&k| {
        first_buttons = b.think(&w, &nav, HOME, &me, me_seat, &others, k, &mut true, &BOT).buttons;
        first_buttons & FIRE != 0
    });
    let first = first.unwrap_or_else(|| panic!("{gun} seed {seed} at {far} m: never fired"));
    let dead = b.target.expect("a target when it fires");
    let point = |eye: [f64; 3], i: usize| {
        let o = &foes[i].mv;
        toward(eye, [o.x, o.y + o.eye * 0.72, o.z])
    };
    others[dead] = None;
    b.killed(dead);
    if wall.is_some() {
        others[1 - dead].as_mut().unwrap().shot = crate::weapons::SHOT_REACH
    }
    if b.side == 0.0 {
        b.side = 1.0
    }
    prep(&mut b);
    let kept = b.firing.map(|f| f.1.feet);
    if second == Second::Hits {
        let o = &foes[1 - dead].mv;
        b.struck([o.x, o.y + o.eye, o.z], 1 - dead)
    }
    let (mut pulls, mut steps, mut outs) = (Vec::new(), Vec::new(), Vec::new());
    for k in 0..256 {
        let out = b.think(&w, &nav, HOME, &me, me_seat, &others, first + 1 + k, &mut true, &BOT);
        outs.push(out);
        let eye = eye_point(&me.mv, out.yaw, &w);
        let (c, s) = (out.yaw.cos(), out.yaw.sin());
        (me.mv.x, me.mv.z) = (
            me.mv.x + (out.right * c - out.forward * s) * 4.0 * TICK,
            me.mv.z + (-out.right * s - out.forward * c) * 4.0 * TICK,
        );
        if out.buttons & FIRE == 0 {
            continue;
        }
        let mut view = Aim::default();
        (view.yaw, view.pitch) = (out.yaw, out.pitch);
        let off_other = if second != Second::No { off_by(&view, point(eye, 1 - dead)) } else { f64::INFINITY };
        pulls.push((
            k as f64 * TICK,
            off_by(&view, point(eye, dead)),
            off_other,
            out.buttons,
            second != Second::No && b.in_view(1 - dead),
            b.target.is_some(),
        ));
        steps.push(Feet::of(&out));
    }
    After { pulls, steps, kept, first: first_buttons, outs }
}

fn strafed(b: &mut Bot) {
    let s = b.side;
    if let Some((_, t)) = b.firing.as_mut() {
        t.feet = Feet::Strafe(s)
    }
}

#[test]
fn a_bot_pulling_on_after_a_kill_pulls_only_at_the_dead_in_its_moment() {
    let most = AIM.react[1] * AIM.slow * 1.5;
    let mut on = 0;
    let gun = "warden";
    for seed in 0..60 {
        let far = [6.0, 9.0, 15.0][seed as usize % 3];
        for &(t, dead, _, _, seen, _) in &pulls_after_kill(seed, gun, far, Second::Behind, |_| {}).pulls {
            on += (t < most) as u32;
            assert!((t < most && dead < 0.1) || seen, "{gun} seed {seed} at {far} m: a pull {t:.3} s after the death, {dead:.3} rad off the dead, the other unseen");
        }
    }
    println!("{on} pulls at the dead with another behind");
    assert!(on > 0, "no pull at the dead: the case is not met");
}

#[test]
fn a_bot_hit_as_its_target_dies_reacts_as_with_no_pull_to_make() {
    let mut hit = 0;
    let gun = "warden";
    for seed in 0..60 {
        let far = [6.0, 9.0, 15.0][seed as usize % 3];
        let (a, z) = (
            pulls_after_kill(seed, gun, far, Second::Hits, |_| {}),
            pulls_after_kill(seed, gun, far, Second::Hits, |b| b.firing = None),
        );
        hit += a.kept.is_some_and(|f| f != Feet::Other) as u32;
        let differs = a.outs.iter().zip(&z.outs).position(|(x, y)| x != y);
        assert!(differs.is_none(), "{gun} seed {seed} at {far} m: hit as its target died, it did otherwise than with no pull to make from tick {differs:?}");
    }
    assert!(hit > 10, "{hit} kills from a hold or a strafe as another hit it: the case is not met");
}

#[test]
fn after_a_kill_a_bot_does_not_turn_its_view_into_a_near_wall() {
    use crate::input::packed;
    use crate::movement::Bx;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let layouts: [&[Bx]; 4] = [
        &[Bx { min: [1.0, 0.0, -3.0], max: [2.0, 3.0, 3.0] }],
        &[Bx { min: [-2.0, 0.0, -3.0], max: [-1.0, 3.0, 3.0] }],
        &[Bx { min: [-6.0, 0.0, 1.5], max: [6.0, 3.0, 2.5] }, Bx { min: [1.0, 0.0, -3.0], max: [2.0, 3.0, 2.5] }],
        &[
            Bx { min: [-1.5, 0.0, -2.0], max: [-0.8, 3.0, 4.0] },
            Bx { min: [0.8, 0.0, -2.0], max: [1.5, 3.0, 4.0] },
            Bx { min: [-1.5, 0.0, 3.0], max: [1.5, 3.0, 4.0] },
        ],
    ];
    let (mut bad, mut cases) = (Vec::new(), 0);
    for (l, boxes) in layouts.iter().enumerate() {
        let (w, nav) = open_ground(boxes.to_vec());
        let m = Match { world: &w, seed: 7 };
        for seed in 0..24u32 {
            let far = [6.0, 9.0, 15.0][seed as usize % 3];
            let foe = player_spawn(1.0, 0.0, 0.0, -far, false);
            let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
            me.mv.grounded = true;
            let mut b = Bot::steady(seed);
            let mut tick = 1;
            let mut alive = true;
            let mut near = f64::INFINITY;
            let mut after = 0;
            while tick < 1200 && after < (1.5 / TICK) as u32 {
                let others = vec![
                    alive.then(|| Body {
                        mv: &foe.mv,
                        yaw: 0.0,
                        pitch: 0.0,
                        facing: 0.0,
                        gait: Default::default(),
                        shot: 0.0,
                    }),
                    None,
                ];
                let out = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
                assert!(player_step(&mut me, &packed(&out), &m, &mut PlayerTick::default()));
                tick += 1;
                if alive {
                    if out.buttons & FIRE != 0 {
                        alive = false;
                        b.killed(0)
                    }
                    continue;
                }
                after += 1;
                let eye = eye_point(&me.mv, out.yaw, &w);
                let d = [-out.yaw.sin() * out.pitch.cos(), out.pitch.sin(), -out.yaw.cos() * out.pitch.cos()];
                let to = [eye[0] + d[0] * 3.0, eye[1] + d[1] * 3.0, eye[2] + d[2] * 3.0];
                if let Some((f, _, _)) = crate::ballistics::trace_world(&w, eye, to) {
                    near = near.min(f * 3.0)
                }
            }
            if alive {
                continue;
            }
            cases += 1;
            if near < 3.0 {
                bad.push((l, seed, (near * 100.0).round() / 100.0))
            }
        }
    }
    println!("{cases} kills, {} into a near wall: {bad:?}", bad.len());
    assert!(cases > 60, "{cases} kills: the case is not met");
    assert!(bad.is_empty(), "(layout, seed, m to the wall the view met) after a kill: {bad:?}");
}

#[test]
fn after_a_close_kill_before_a_wall_a_bot_holds_its_view_on_the_body() {
    use crate::input::packed;
    use crate::movement::Bx;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let (mut bad, mut cases) = (Vec::new(), 0);
    for far in [2.0, 3.0] {
        for back in [0.5, 1.0] {
            let (w, nav) = open_ground(vec![Bx { min: [-4.0, 0.0, -far - back - 0.5], max: [4.0, 3.0, -far - back] }]);
            let m = Match { world: &w, seed: 7 };
            for seed in 0..12u32 {
                let foe = player_spawn(1.0, 0.0, 0.0, -far, false);
                let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
                me.mv.grounded = true;
                let mut b = Bot::steady(seed);
                let (mut alive, mut after, mut worst) = (true, 0, 0.0_f64);
                for tick in 1..1200 {
                    if after >= (2.0 / TICK) as u32 {
                        break;
                    }
                    let others = vec![
                        alive.then(|| Body {
                            mv: &foe.mv,
                            yaw: 0.0,
                            pitch: 0.0,
                            facing: 0.0,
                            gait: Default::default(),
                            shot: 0.0,
                        }),
                        None,
                    ];
                    let out = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
                    assert!(player_step(&mut me, &packed(&out), &m, &mut PlayerTick::default()));
                    if alive {
                        if out.buttons & FIRE != 0 {
                            alive = false;
                            b.killed(0)
                        }
                        continue;
                    }
                    after += 1;
                    let on = toward(
                        eye_point(&me.mv, out.yaw, &w),
                        [foe.mv.x, foe.mv.y + Stance::Stand.eye() * 0.72, foe.mv.z],
                    )
                    .0;
                    if after > 8 && (me.mv.x - foe.mv.x).hypot(me.mv.z - foe.mv.z) < OPEN_VIEW - 0.5 {
                        worst = worst.max(wrap_yaw(out.yaw - on).abs())
                    }
                }
                if alive {
                    continue;
                }
                cases += 1;
                if worst > 0.35 {
                    bad.push((far, back, seed, (worst * 100.0).round() / 100.0))
                }
            }
        }
    }
    assert!(cases > 36, "{cases} kills: the case is not met");
    assert!(bad.is_empty(), "(m off, wall m behind, seed, rad off the body at worst): {bad:?}");
}

#[test]
fn a_bot_holds_its_view_only_on_a_kill_the_match_credits_to_it() {
    use crate::input::packed;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let (w, nav) = open_ground(Vec::new());
    let m = Match { world: &w, seed: 7 };
    for told in [None, Some(0.0), Some(0.65)] {
        for seed in 0..8u32 {
            let foe = player_spawn(1.0, 0.0, 0.0, -12.0, false);
            let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
            me.mv.grounded = true;
            let mut b = Bot::steady(seed);
            let (mut shot, mut held) = (None, false);
            for tick in 1..(4.0 / TICK) as u32 {
                let since = shot.map(|t: u32| tick.saturating_sub(t) as f64 * TICK);
                if let (Some(s), Some(t)) = (since, told) {
                    if (s - t).abs() < TICK / 2.0 {
                        b.killed(0)
                    }
                }
                let alive = since.is_none_or(|s| s < told.unwrap_or(0.0));
                let others = vec![
                    alive.then(|| Body {
                        mv: &foe.mv,
                        yaw: 0.0,
                        pitch: 0.0,
                        facing: 0.0,
                        gait: Default::default(),
                        shot: 0.0,
                    }),
                    None,
                ];
                let out = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
                assert!(player_step(&mut me, &packed(&out), &m, &mut PlayerTick::default()));
                held |= b.holding_kill();
                if shot.is_none() && out.buttons & FIRE != 0 {
                    shot = Some(tick + 1);
                    me.gun.ammo = 0.0
                }
            }
            assert!(shot.is_some(), "seed {seed}: never fired");
            assert_eq!(held, told.is_some(), "seed {seed}, told {told:?}: held its view on the kill {held}");
        }
    }
}

#[test]
fn a_bot_looking_over_a_kill_stands_then_climbs_and_swims_looking_ahead() {
    use crate::input::packed;
    use crate::movement::{float_at, Bx};
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let (w, nav) = open_ground(vec![Bx { min: [-30.0, 0.0, -3.4], max: [30.0, 1.0, -3.0] }]);
    let m = Match { world: &w, seed: 7 };
    let rules = BotRules { roam: 0.0, ..BOT };
    let look = (AFTER_KILL / TICK) as u32;
    let over = |seed: u32, hold: bool| {
        let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
        me.mv.grounded = true;
        let mut b = Bot::steady(seed);
        let end = if hold { look } else { 0 };
        let mut from = None;
        (0..end + (10.0 / TICK) as u32).any(|tick| {
            if hold && tick == 1 {
                b.kill_view = Some(([0.0, 0.0, 8.0], AFTER_KILL))
            }
            let out = b.think(&w, &nav, [0.0, -12.0], &me, 0, &[None], tick, &mut true, &rules);
            let looking = tick >= 1 && tick < end;
            if looking {
                assert!(
                    out.forward == 0.0 && out.right == 0.0 && b.why == "kill:look",
                    "seed {seed}: a step on tick {tick} of the look, why {}",
                    b.why
                )
            }
            assert!(player_step(&mut me, &packed(&out), &m, &mut PlayerTick::default()));
            if looking {
                let f: [f64; 2] = *from.get_or_insert([me.mv.x, me.mv.z]);
                assert!((me.mv.x - f[0]).hypot(me.mv.z - f[1]) < 0.1, "seed {seed}: walked on tick {tick} of the look")
            }
            me.mv.z < -4.0
        })
    };
    let (free, held): (Vec<bool>, Vec<bool>) = (0..8).map(|seed| (over(seed, false), over(seed, true))).unzip();
    assert!(free.iter().filter(|&&o| o).count() >= 6, "with no kill held it does not climb the wall: {free:?}");
    assert_eq!(held, free, "holding a kill, the climbs made differ from those with none");
    let w = quay(&[0.0], &[]);
    let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
    let m = Match { world: &w, seed: 7 };
    let mut me = player_spawn(2.0, 0.0, float_at(&w), 0.0, false);
    (me.mv.grounded, me.yaw) = (false, std::f64::consts::PI);
    let mut b = Bot::steady(5);
    let mut last = (0.0, 0.0);
    for tick in 0..(1.5 / TICK) as u32 {
        b.kill_view = Some(([0.0, 0.0, 8.0], AFTER_KILL));
        let input = b.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], tick, &mut true, &BOT);
        last = (input.forward, input.right);
        assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
    }
    assert!(
        last.0 > 0.8,
        "holding a kill behind, after 1.5 s it swims backwards or sideways: forward {:.2}, right {:.2}",
        last.0,
        last.1
    );
}

#[test]
fn a_bot_s_hold_on_a_kill_ends_in_its_time_through_a_pull_on() {
    use crate::input::packed;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let (w, nav) = open_ground(Vec::new());
    let m = Match { world: &w, seed: 7 };
    let rules = BotRules { roam: 0.0, ..BOT };
    for seed in 0..4 {
        let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
        me.mv.grounded = true;
        let mut b = Bot::steady(seed);
        let (mut pulled, mut yaw) = (0, 0.0);
        for tick in 0..(4.5 / TICK) as u32 {
            if tick == 1 {
                b.kill_view = Some(([0.0, 0.0, 8.0], AFTER_KILL));
                b.trail = Some(Trail {
                    edge: false,
                    left: 0.5,
                    at: [0.0, 1.5, 8.0],
                    who: 1,
                    shots: 99,
                    far: 8.0,
                    feet: Feet::Hold,
                    stance: Stance::Stand,
                    keep: 0,
                });
            }
            let out = b.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], tick, &mut true, &rules);
            if b.why == "view:pull-on" {
                pulled += 1
            }
            let since = tick as f64 * TICK;
            if since > AFTER_KILL + 2.0 * TICK {
                assert!(!b.holding_kill(), "seed {seed}: still holds the kill {since:.2} s on")
            }
            yaw = out.yaw;
            assert!(player_step(&mut me, &packed(&out), &m, &mut PlayerTick::default()));
        }
        assert!(pulled > 0, "seed {seed}: never pulled on");
        assert!(
            wrap_yaw(yaw).abs() < 0.5,
            "seed {seed}: after the hold its view is at {yaw:.2}, not the way it walks home"
        );
    }
}

#[test]
fn a_bot_holding_a_kill_gives_it_up_for_any_swim() {
    use crate::input::packed;
    use crate::movement::float_at;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let w = World { floor: -10.0, sea: Some(0.0), terrain: None, boxes: Vec::new(), ..Default::default() };
    let nav = Nav::build(&w, -10.0, 10.0, -10.0, 10.0, &NAV);
    let m = Match { world: &w, seed: 7 };
    let run = |hold: bool| {
        let mut me = player_spawn(2.0, 0.0, float_at(&w), 0.0, false);
        me.mv.grounded = false;
        let mut b = Bot::steady(3);
        (0..(1.0 / TICK) as u32)
            .map(|tick| {
                if hold && tick > 0 {
                    b.kill_view = Some(([0.0, float_at(&w), 8.0], AFTER_KILL))
                }
                let out = b.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], tick, &mut true, &BOT);
                assert!(
                    b.shore.is_none() && crate::movement::swimming(&w, &me.mv),
                    "the case: afloat with no shore found"
                );
                assert!(player_step(&mut me, &packed(&out), &m, &mut PlayerTick::default()));
                (out.yaw, out.pitch)
            })
            .collect::<Vec<_>>()
    };
    assert_eq!(run(true), run(false), "afloat with no shore found, holding a kill turns its view");
}

#[test]
fn a_bot_looking_over_a_kill_beyond_a_fence_does_not_wobble() {
    use crate::input::packed;
    use crate::movement::Bx;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let posts: Vec<Bx> = (-12..=12)
        .map(|k| {
            let x = k as f64 * 1.2;
            Bx { min: [x - 0.15, 0.0, -3.15], max: [x + 0.15, 3.0, -2.85] }
        })
        .collect();
    let (w, nav) = open_ground(posts);
    let m = Match { world: &w, seed: 7 };
    let flips = |ys: &[f64]| {
        let (mut dir, mut ext, mut n) = (0.0_f64, ys[0], 0);
        for &y in ys {
            let d = wrap_yaw(y - ext);
            if d * dir > 0.0 {
                ext = y
            } else if d.abs() > 0.02 {
                (n, dir, ext) = (n + (dir != 0.0) as u32, d.signum(), y)
            }
        }
        n
    };
    let mut kept = None;
    let ys: Vec<f64> = (0..=120)
        .map(|k| {
            let eye = [k as f64 * 0.03, 1.5, 0.0];
            let y = open_yaw(&w, eye, toward(eye, [-6.0, KILL_LOW, -9.0]).0, kept);
            kept = Some(y);
            y
        })
        .collect();
    println!("the open way along the fence reverses {} times", flips(&ys));
    assert!(flips(&ys) <= 1, "the open way chosen as the eye passes the posts reverses {} times", flips(&ys));
    let mut bad = Vec::new();
    for seed in 0..8u32 {
        for off in [0.0, 0.3, 0.6, 0.9] {
            let mut me = player_spawn(2.0, off, 0.0, 0.0, false);
            (me.mv.grounded, me.mv.vx) = (true, crate::movement::JOG);
            let mut b = Bot::steady(seed);
            let mut ys = Vec::new();
            for tick in 0..=(2.2 / TICK) as u32 {
                if tick == 1 {
                    b.kill_view = Some(([off + 1.0, 0.0, -9.0], AFTER_KILL))
                }
                let out = b.think(&w, &nav, HOME, &me, 0, &[None], tick, &mut true, &BOT);
                if tick == 0 {
                    continue;
                }
                assert!(player_step(&mut me, &packed(&out), &m, &mut PlayerTick::default()));
                ys.push(out.yaw);
            }
            assert!(b.holding_kill(), "the case: seed {seed} off {off} still looking at 2.2 s");
            if flips(&ys) > 1 {
                bad.push((seed, off, flips(&ys)))
            }
        }
    }
    assert!(bad.is_empty(), "(seed, m off, reversals of the view in 2.2 s): {bad:?}");
}

#[test]
fn a_bot_holding_a_close_kill_looks_down_at_the_body_on_the_ground() {
    use crate::input::packed;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let (w, nav) = open_ground(Vec::new());
    let m = Match { world: &w, seed: 7 };
    let rules = BotRules { roam: 0.0, ..BOT };
    let kill = [0.0, 0.0, -2.0];
    for seed in 0..4 {
        let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
        me.mv.grounded = true;
        let mut b = Bot::steady(seed);
        let mut out = None;
        for tick in 0..(1.5 / TICK) as u32 {
            if tick == 1 {
                b.kill_view = Some((kill, AFTER_KILL))
            }
            let o = b.think(&w, &nav, HOME, &me, 0, &[None], tick, &mut true, &rules);
            assert!(player_step(&mut me, &packed(&o), &m, &mut PlayerTick::default()));
            out = Some(o);
        }
        let out = out.unwrap();
        assert!(b.holding_kill(), "seed {seed}: the case: still holding the kill");
        let eye = eye_point(&me.mv, out.yaw, &w);
        let (down, chest) = (
            toward(eye, [kill[0], KILL_LOW, kill[2]]).1,
            toward(eye, [kill[0], Stance::Stand.eye() * 0.72, kill[2]]).1,
        );
        assert!(
            (out.pitch - down).abs() < 0.1,
            "seed {seed}: its view's pitch {:.2}, the body on the ground at {down:.2}, a standing chest at {chest:.2}",
            out.pitch
        );
    }
}

#[test]
fn a_hit_a_heard_enemy_or_a_seen_one_ends_a_bot_s_hold_on_a_kill() {
    use crate::input::packed;
    use crate::movement::JOG;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let (w, nav) = open_ground(Vec::new());
    let m = Match { world: &w, seed: 7 };
    let rules = BotRules { roam: 0.0, ..BOT };
    let ends = |seed: u32, case: &str| {
        let mut foe = player_spawn(
            1.0,
            0.0,
            if case == "seen" { 2.0 } else { 0.0 },
            if case == "seen" { -14.0 } else { 6.0 },
            false,
        );
        (foe.mv.grounded, foe.mv.vx) = (true, if case == "heard" { JOG } else { 0.0 });
        let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
        me.mv.grounded = true;
        let mut b = Bot::steady(seed);
        (0..(2.0 / TICK) as u32).find_map(|tick| {
            if tick == 1 {
                b.kill_view = Some(([0.0, 0.0, -8.0], AFTER_KILL))
            }
            if case == "hit" && tick == 2 {
                b.struck([foe.mv.x, 1.5, foe.mv.z], 0)
            }
            let others = [
                (case != "none").then(|| Body {
                    mv: &foe.mv,
                    yaw: 0.0,
                    pitch: 0.0,
                    facing: 0.0,
                    gait: Default::default(),
                    shot: 0.0,
                }),
                None,
            ];
            let out = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &rules);
            assert!(player_step(&mut me, &packed(&out), &m, &mut PlayerTick::default()));
            (tick > 0 && !b.holding_kill()).then(|| (tick - 1) as f64 * TICK)
        })
    };
    let mut bad = Vec::new();
    for (case, bar) in [("hit", 0.1), ("heard", 1.5), ("seen", 1.0)] {
        let got: Vec<Option<f64>> = (0..8).map(|seed| ends(seed, case)).collect();
        println!("{case}: the hold ends at {got:?}");
        if got.iter().any(|g| g.is_none_or(|g| g > bar)) {
            bad.push((case, got))
        }
    }
    let none: Vec<Option<f64>> = (0..4).map(|seed| ends(seed, "none")).collect();
    assert!(none.iter().all(Option::is_none), "with no danger the hold ended early: {none:?}");
    assert!(bad.is_empty(), "(danger, s into the hold it ended on each seed): {bad:?}");
}

fn pulling_on(
    others: &[Option<Body>],
    set: impl FnOnce(&mut Bot),
    hit: Option<usize>,
) -> (PlayerInput, bool, Option<usize>, Bot) {
    use crate::nav::NAV;
    use crate::player::player_spawn;
    let w = World { floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -20.0, 20.0, -30.0, 20.0, &NAV);
    let me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
    let mut b = Bot::steady(1);
    let none: Vec<Option<Body>> = vec![None; others.len()];
    for k in 0..8 {
        b.think(&w, &nav, HOME, &me, others.len() - 1, &none, k, &mut true, &BOT);
    }
    set(&mut b);
    b.trail = Some(Trail {
        edge: false,
        left: 1.0,
        at: [0.0, 1.2, -6.0],
        who: 0,
        shots: 4,
        far: 6.0,
        feet: Feet::Hold,
        stance: Stance::Stand,
        keep: 0,
    });
    b.pull_in = 0.0;
    if let Some(by) = hit {
        b.struck([0.0, 1.5, -6.0], by)
    }
    let out = b.think(&w, &nav, HOME, &me, others.len() - 1, others, 8, &mut true, &BOT);
    (out, b.trail.is_some(), b.target, b)
}

#[test]
fn a_bot_hit_as_its_target_dies_or_while_pulling_on_pulls_no_more() {
    let mut cases = 0;
    let gun = "warden";
    for seed in 0..120 {
        let far = [6.0, 9.0, 15.0][seed as usize % 3];
        if pulls_after_kill(seed, gun, far, Second::No, |_| {}).pulls.is_empty() {
            continue;
        }
        cases += 1;
        let a = pulls_after_kill(seed, gun, far, Second::No, |b| {
            let t = b.target.unwrap();
            b.struck([0.0, 1.5, -far], t)
        });
        assert!(
            a.pulls.is_empty(),
            "{gun} seed {seed} at {far} m: hit by the dead's last round, {} pulls after",
            a.pulls.len()
        );
    }
    assert!(cases > 10, "{cases} kills followed by pulls: the case is not met");
    let others: Vec<Option<Body>> = vec![None, None];
    let (out, on, ..) = pulling_on(&others, |_| {}, None);
    assert!(on && out.buttons & FIRE != 0, "unhit, no pull on: on {on}");
    let (out, on, ..) = pulling_on(&others, |_| {}, Some(0));
    assert!(!on && out.buttons & FIRE == 0, "hit by the dead while pulling on, it pulled on");
}

#[test]
fn a_bot_pulling_on_stops_for_any_enemy_in_view() {
    use crate::player::player_spawn;
    let (hidden, shown) = (player_spawn(3.0, 0.0, 0.0, 12.0, false), player_spawn(4.0, 2.0, 0.0, -8.0, false));
    fn body(p: &crate::player::Player) -> Option<Body<'_>> {
        Some(Body { mv: &p.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 })
    }
    fn set(b: &mut Bot, shows: bool) {
        (b.seen[1], b.foes[1].hit) = (Seen { known: true, at: [0.0, 0.0, 12.0], age: 0.5, ..Default::default() }, 0.1);
        (b.foes[1].ages[0], b.foes[1].ages[1]) = (0.1, 0.3);
        b.heed = vec![Heed { by: 1, wait: 0.0, sought: false }];
        if shows {
            b.seen[2] = Seen { known: true, notice: 1.0, at: [2.0, 0.0, -8.0], age: 0.0, ..Default::default() }
        }
    }
    let (out, on, ..) = pulling_on(&[None, body(&hidden), None, None], |b| set(b, false), None);
    assert!(on && out.buttons & FIRE != 0, "with only the one behind, no pull on: on {on}");
    let (out, on, target, b) = pulling_on(&[None, body(&hidden), body(&shown), None], |b| set(b, true), None);
    assert!(!on && out.buttons & FIRE == 0, "pulled on with an enemy in view");
    assert!(b.in_view(2) && target == Some(1), "the case is not met: in view {}, target {target:?}", b.in_view(2));
}

#[test]
fn a_pull_on_draws_nothing_from_the_main_stream() {
    let before = std::cell::Cell::new(0);
    let (out, .., b) = pulling_on(&[None, None], |b| before.set(b.rng.0), None);
    assert!(out.buttons & FIRE != 0, "no pull on");
    assert_eq!(b.rng.0, before.get(), "a pull on drew from the main stream");
}

#[test]
fn a_bot_never_pulls_on_at_a_seat_left_mid_burst() {
    let gun = "warden";
    for seed in 0..60 {
        let far = [6.0, 9.0, 15.0][seed as usize % 3];
        let a = pulls_after_kill(seed, gun, far, Second::No, |b| {
            let t = b.target.unwrap();
            b.forget(t)
        });
        assert!(a.pulls.is_empty(), "{gun} seed {seed} at {far} m: {} pulls at a seat left", a.pulls.len());
    }
}

#[test]
fn a_bot_pulls_on_only_at_a_body_it_fired_at() {
    use crate::nav::NAV;
    use crate::player::player_spawn;
    let w = World { floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -20.0, 20.0, -30.0, 10.0, &NAV);
    let body = |id: f64, x: f64, z: f64| player_spawn(id, x, 0.0, z, false);
    let (foe, away, me) = (body(1.0, 0.0, -4.0), body(3.0, 0.0, 9.0), body(2.0, 0.0, 0.0));
    let mut cases = 0;
    for seed in 0..120 {
        let mut others: Vec<Option<Body>> = vec![
            Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
            Some(Body { mv: &away.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
            None,
        ];
        let mut b = Bot::steady(seed);
        let think =
            |b: &mut Bot, others: &[Option<Body>], k: u32| b.think(&w, &nav, HOME, &me, 2, others, k, &mut true, &BOT);
        let Some(k) =
            (0..640).find(|&k| think(&mut b, &others, k).buttons & FIRE == 0 && b.target == Some(0) && b.in_view(0))
        else {
            continue;
        };
        b.firing = Some((
            1,
            Trail {
                edge: false,
                left: 0.0,
                at: [0.0; 3],
                who: 1,
                shots: 3,
                far: 9.0,
                feet: Feet::Hold,
                stance: Stance::Stand,
                keep: 0,
            },
        ));
        (b.since_shot, b.since_shot_feet) = (0.0, Feet::Hold);
        if think(&mut b, &others, k + 1).buttons & FIRE != 0 {
            continue;
        }
        cases += 1;
        if let Some((_, t)) = b.firing.as_mut() {
            t.feet = Feet::Hold
        }
        others[0] = None;
        for j in 0..64 {
            assert!(
                think(&mut b, &others, k + 2 + j).buttons & FIRE == 0,
                "seed {seed}: pulled on at a body it never fired at"
            )
        }
    }
    assert!(cases > 10, "{cases} cases");
}

#[test]
fn a_bot_sometimes_fires_on_a_moment_after_its_target_dies() {
    let most = AIM.react[1] * AIM.slow;
    let (mut kinds, mut sighted) = ([0u32; 2], 0);
    let gun = "warden";

    let (mut on, runs) = (0, 240);
    for seed in 0..runs {
        let far = [6.0, 9.0, 15.0][seed as usize % 3];
        let After { pulls, steps, kept, first, .. } = pulls_after_kill(seed, gun, far, Second::No, |_| {});
        on += !pulls.is_empty() as u32;
        let def = gun_def(false, false).def;
        let rounds = (pulls.len() as f64 * TICK * def.rpm / 60.0).ceil() as u32;
        assert!(rounds <= SPRAY_MOST, "{gun} seed {seed} at {far} m: {rounds} rounds after the death");
        if pulls.is_empty() {
            continue;
        }
        let kept = kept.unwrap_or(Feet::Other);
        assert!(
            kept != Feet::Other,
            "{gun} seed {seed} at {far} m: pulled on after a kill with feet that neither held nor strafed one way"
        );
        assert!(
            steps.iter().all(|&f| f == kept),
            "{gun} seed {seed} at {far} m: feet {steps:?} while pulling on, against {kept:?} before the death"
        );
        kinds[matches!(kept, Feet::Strafe(_)) as usize] += 1;
        let keep = ADS;
        sighted += (first & ADS != 0) as u32;
        assert!(
            pulls.iter().all(|p| p.3 & keep == first & keep),
            "{gun} seed {seed} at {far} m: pulled on with sights {:?}, against {:#b}",
            pulls.iter().map(|p| p.3 & keep).collect::<Vec<_>>(),
            first & keep
        );
        assert!(pulls.iter().all(|p| p.5), "{gun} seed {seed} at {far} m: pulled on with no target");
        for &(t, off, ..) in &pulls {
            assert!(
                t < most * TRAIL_FOR,
                "{gun} seed {seed} at {far} m: a pull {t:.3} s after the death, past {:.3} s",
                most * TRAIL_FOR
            );
            assert!(
                off < 0.11 + WIDE / WIDE_FROM,
                "{gun} seed {seed} at {far} m: a pull {off:.3} rad off where the body was"
            );
        }
    }
    let share = on as f64 / runs as f64;
    println!("kills followed by pulls: {share:.2}; from a hold {}, from a strafe {}", kinds[0], kinds[1]);
    assert!(
        kinds[0] > 0 && sighted > 0,
        "no pull on after a kill from a hold ({}) or in the sights ({sighted})",
        kinds[0]
    );
    assert!(share > 0.05, "{share:.2} of kills followed by pulls");
}

#[test]
fn a_bot_that_moved_otherwise_since_its_last_shot_never_pulls_on_after_a_kill() {
    let (mut seen, mut would, mut strafes) = (0, 0, 0);
    let gun = "warden";
    for seed in 0..120 {
        let far = [6.0, 9.0, 15.0][seed as usize % 3];
        would += !pulls_after_kill(seed, gun, far, Second::No, |_| {}).pulls.is_empty() as u32;
        let After { pulls, kept, .. } = pulls_after_kill(seed, gun, far, Second::No, |b| {
            if let Some((_, t)) = b.firing.as_mut() {
                t.feet = Feet::Other
            }
        });
        seen += kept.is_some() as u32;
        assert!(
            pulls.is_empty(),
            "{gun} seed {seed} at {far} m: pulled on at {:?} s after a kill having moved otherwise",
            pulls.iter().map(|p| p.0).collect::<Vec<_>>()
        );
        let After { pulls, steps, kept, .. } = pulls_after_kill(seed, gun, far, Second::No, strafed);
        strafes += !pulls.is_empty() as u32;
        assert!(
            steps.iter().all(|&f| Some(f) == kept),
            "{gun} seed {seed} at {far} m: feet {steps:?} pulling on after {kept:?}"
        );
        assert!(
            pulls.iter().all(|p| p.1 < 0.11 + WIDE / WIDE_FROM),
            "{gun} seed {seed} at {far} m: strafing pulls {:?} rad off the body",
            pulls.iter().map(|p| p.1).collect::<Vec<_>>()
        );
    }
    assert!(would > 10 && seen > would, "{would} trails and {seen} kills mid-burst: the case is not reached");
    assert!(strafes * 2 > would, "{strafes} trails from a strafe against {would} from the feet it had");
    let step = |forward: f64, right: f64| {
        Feet::of(&PlayerInput { tick: 0, buttons: 0, stance: Stance::Stand, forward, right, yaw: 0.0, pitch: 0.0 })
    };
    assert_eq!(step(0.0, 0.0), Feet::Hold);
    assert_eq!(step(0.0, -1.0), Feet::Strafe(-1.0));
    assert_eq!(step(0.6, 0.8), Feet::Other);
    assert_eq!(step(-1.0, 0.0), Feet::Other);
    assert_eq!(Feet::Strafe(1.0).then(Feet::Strafe(-1.0)), Feet::Other);
    assert_eq!(Feet::Hold.then(Feet::Strafe(1.0)), Feet::Other);
    assert_eq!(Feet::Strafe(1.0).then(Feet::Strafe(1.0)), Feet::Strafe(1.0));
}

#[test]
fn a_bot_pulling_on_after_a_kill_keeps_its_feet_or_stops() {
    use crate::nav::NAV;
    use crate::player::player_spawn;
    let w = World { floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -20.0, 20.0, -30.0, 10.0, &NAV);
    let me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
    let others: Vec<Option<Body>> = vec![None, None];
    let run = |feet: Feet, side: f64| {
        let mut b = Bot::steady(1);
        for k in 0..8 {
            b.think(&w, &nav, HOME, &me, 1, &others, k, &mut true, &BOT);
        }
        b.side = side;
        b.trail = Some(Trail {
            edge: false,
            left: 1.0,
            at: [0.0, 1.2, -6.0],
            who: 0,
            shots: 4,
            far: 9.0,
            feet,
            stance: Stance::Crouch,
            keep: ADS,
        });
        let out = b.think(&w, &nav, HOME, &me, 1, &others, 8, &mut true, &BOT);
        (out, b.trail.is_some())
    };
    let (out, on) = run(Feet::Hold, 1.0);
    assert!(
        on && (out.forward, out.right, out.stance) == (0.0, 0.0, Stance::Crouch),
        "from a hold: on {on}, feet {:?}",
        (out.forward, out.right, out.stance)
    );
    assert_eq!(out.buttons & ADS, ADS, "sights not kept");
    let (out, on) = run(Feet::Strafe(1.0), 1.0);
    assert!(
        on && out.forward == 0.0 && out.right > 0.0,
        "a strafe right kept: on {on}, feet {:?}",
        (out.forward, out.right)
    );
    let (out, on) = run(Feet::Strafe(1.0), -1.0);
    assert!(
        !on && out.buttons & FIRE == 0,
        "a strafe right whose step now goes left pulled on: feet {:?}",
        (out.forward, out.right)
    );
}

#[test]
fn a_bot_pulling_on_after_a_kill_never_fires_at_another_body() {
    let most = AIM.react[1] * AIM.slow * 1.5;
    let (mut on, mut later) = (0, 0);
    let gun = "warden";
    for seed in 0..120 {
        let far = [6.0, 9.0, 15.0][seed as usize % 3];
        let pulls = pulls_after_kill(seed, gun, far, Second::Aside, |_| {}).pulls;
        for &(t, dead, other, ..) in pulls.iter().filter(|p| p.0 < most) {
            on += 1;
            assert!(dead < 0.1 && other > 0.3, "{gun} seed {seed} at {far} m: a pull {t:.3} s after the death {dead:.3} rad off the dead, {other:.3} off the other");
        }
        later += pulls.iter().any(|p| p.0 >= most && p.2 < 0.1) as u32;
    }
    println!("{on} pulls at the dead in the moment after; {later} fights carried on at the other body later");
    assert!(later > 0, "never fired at the other body at all: the case is not met");
}
