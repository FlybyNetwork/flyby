use super::*;

#[test]
fn a_bot_hit_lately_fires_without_its_view_at_rest_after_the_hurried_wait() {
    let at = |on: f64, since: f64, hit: bool| hurried(on, since, hit);
    assert!(
        !at(HURRIED - TICK, SPELL, true) && at(HURRIED, SPELL, true),
        "a burst not begun fires unrested at {HURRIED} s, not before"
    );
    assert!(
        at(1.0, HURRIED, true) && !at(1.0, HURRIED - TICK, true),
        "mid-burst, unrested only {HURRIED} s after the last shot"
    );
    assert!(!at(BURST_FOR, SPELL, false), "not hit lately, it waits for its view to rest");
}

fn shares(far: f64, hit: bool) -> [f64; 4] {
    let n = 1000;
    let mut k = [0usize; 4];
    for i in 0..n {
        k[style_for(far, hit, (i as f64 + 0.5) / n as f64, 1.0, &BOT) as usize] += 1
    }
    k.map(|x| x as f64 / n as f64)
}

#[test]
fn the_mix_of_ways_to_take_a_shot_follows_the_range_and_being_hit() {
    let (stand, crouch, cover, run) =
        (Style::Stand as usize, Style::Crouch as usize, Style::Cover as usize, Style::Run as usize);
    let (close, mid, long) = (shares(6.0, false), shares(18.0, false), shares(40.0, false));
    assert!(mid[run] <= 0.1 && mid[crouch] + mid[cover] >= 0.75, "does not stop or take cover enough: {mid:?}");
    assert!(long[run] <= mid[run] && mid[run] <= close[run], "run share by range: {close:?} {mid:?} {long:?}");
    let hit = shares(18.0, true);
    assert!(hit[stand] == 0.0 && hit[cover] >= mid[cover], "hit {hit:?} against {mid:?}");
}

fn duel_on_open_ground(
    seed: u32,
    far: f64,
    style: Option<Style>,
    hits: &[u32],
    secs: f64,
) -> Vec<(bool, f64, bool, Style, Phase, &'static str)> {
    duel_with(gun_def(false, false).def.mag, seed, far, style, hits, secs)
}

#[test]
fn a_bot_fires_on_the_move_or_still_and_crouched_as_its_style_says() {
    for seed in 1..=5 {
        let fired = |st: Style| -> Vec<(f64, bool)> {
            duel_on_open_ground(seed, 18.0, Some(st), &[], 3.0)
                .into_iter()
                .filter(|t| t.0)
                .map(|t| (t.1, t.2))
                .collect()
        };
        let (run, crouch, stand) = (fired(Style::Run), fired(Style::Crouch), fired(Style::Stand));
        assert!(run.iter().any(|&(v, _)| v > 1.5), "seed {seed}: no shot on the move: {run:?}");
        assert!(
            !crouch.is_empty() && crouch.iter().all(|&(v, low)| v < BOT.settled && low),
            "seed {seed}: crouched shots {crouch:?}"
        );
        assert!(
            !stand.is_empty() && stand.iter().all(|&(v, low)| v < BOT.settled && !low),
            "seed {seed}: standing shots {stand:?}"
        );
    }
}

#[test]
fn a_style_is_chosen_once_an_engagement_and_not_again_each_tick() {
    let mut used = Vec::new();
    for seed in 1..=40 {
        let ticks = duel_on_open_ground(seed, 18.0, None, &[], 3.0);
        assert!(ticks.iter().all(|t| t.3 == ticks[0].3), "seed {seed}: the style changed with no hit");
        if !used.contains(&ticks[0].3) {
            used.push(ticks[0].3)
        }
    }
    assert!(used.len() >= 3, "only {used:?} over 40 seeds");
}

#[test]
fn a_bot_hit_while_stopped_standing_gets_down_or_moves_within_a_reaction() {
    for seed in 1..=12 {
        let ticks = duel_on_open_ground(seed, 18.0, Some(Style::Stand), &[2], 2.0);
        let react = 2 + (0.2 / TICK) as usize;
        assert!(
            ticks[..react].iter().all(|t| t.3 == Style::Stand && !t.2),
            "seed {seed}: reacted before a person could"
        );
        let by = 2 + (0.6 / TICK) as usize + 10;
        assert!(
            ticks[react..by].iter().any(|t| t.2 || t.1 > 1.0 || t.4 == Phase::Move || t.3 == Style::Run),
            "seed {seed}: stood still and up after the hit"
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn one_tick(
    w: &World,
    nav: &Nav,
    at: [f64; 3],
    far: f64,
    ammo: f64,
    ending: bool,
    phase: Phase,
    phase_for: f64,
    seed: u32,
) -> Bot {
    ticks_until(w, nav, at, far, ammo, ending, phase, phase_for, seed, 1, |_| true)
}

#[allow(clippy::too_many_arguments)]
fn ticks_until(
    w: &World,
    nav: &Nav,
    at: [f64; 3],
    far: f64,
    ammo: f64,
    ending: bool,
    phase: Phase,
    phase_for: f64,
    seed: u32,
    n: u32,
    stop: impl Fn(&Bot) -> bool,
) -> Bot {
    ticks_set(w, nav, at, far, ammo, ending, phase, phase_for, seed, n, |_, _| {}, |b, _| stop(b))
}

#[test]
fn a_burst_that_times_out_waiting_on_its_next_tap_is_not_followed_by_a_pause() {
    use crate::nav::NAV;
    use crate::player::player_spawn;
    let w = World { floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -10.0, 10.0, -40.0, 10.0, &NAV);
    let body = |id: f64, z: f64| player_spawn(id, 0.0, 0.0, z, false);
    let (foe, mut me) = (body(1.0, -30.0), body(2.0, 0.0));
    me.ads = 1.0;
    let others =
        [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }), None];
    for seed in [3, 7, 11, 13] {
        let mut b = Bot::steady(seed);
        (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
        b.seen[0] = Seen { notice: 1.0, known: true, at: [foe.mv.x, foe.mv.y, foe.mv.z], age: 0.0, ..Seen::default() };
        (b.fresh, b.target, b.against, b.engaged, b.phase, b.phase_for, b.left, b.bursts) =
            (false, Some(0), Some(0), true, Phase::Burst, TICK / 2.0, 1, 2);
        (b.since_shot, b.pull_in) = (1.0, 1.5 * TICK);
        (b.aim.yaw, b.aim.pitch) =
            toward(eye_point(&me.mv, 0.0, &w), [foe.mv.x, foe.mv.y + foe.mv.eye * 0.72, foe.mv.z]);
        for tick in 1..=2 {
            b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
        }
        assert_eq!(
            b.phase,
            Phase::Burst,
            "seed {seed}: paused {:.2} s more, {:.2} s after its last shot",
            b.phase_for,
            b.since_shot
        );
    }
}

fn mid_burst(seed: u32, phase_for: f64, pull_in: f64, ticks: u32) -> (Bot, Option<u32>) {
    use crate::nav::NAV;
    use crate::player::player_spawn;
    let w = World { floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -10.0, 10.0, -40.0, 10.0, &NAV);
    let body = |id: f64, z: f64| player_spawn(id, 0.0, 0.0, z, false);
    let (foe, mut me) = (body(1.0, -38.0), body(2.0, 0.0));
    me.ads = 1.0;
    let others =
        [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }), None];
    let mut b = Bot::steady(seed);
    (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
    b.seen[0] = Seen { notice: 1.0, known: true, at: [foe.mv.x, foe.mv.y, foe.mv.z], age: 0.0, ..Seen::default() };
    (b.fresh, b.target, b.against, b.engaged) = (false, Some(0), Some(0), true);
    (b.aim.yaw, b.aim.pitch) = toward(eye_point(&me.mv, 0.0, &w), [foe.mv.x, foe.mv.y + foe.mv.eye * 0.72, foe.mv.z]);
    for tick in 0..64 {
        b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
    }
    (b.phase, b.phase_for, b.left, b.bursts, b.since_shot, b.pull_in) = (Phase::Burst, phase_for, 2, 2, TICK, pull_in);
    let fired =
        (1..=ticks).find(|&k| b.think(&w, &nav, HOME, &me, 1, &others, 63 + k, &mut true, &BOT).buttons & FIRE != 0);
    (b, fired)
}

#[test]
fn a_burst_whose_next_pull_cannot_come_in_it_ends_at_once() {
    for seed in [3, 7, 11, 13] {
        let (b, fired) = mid_burst(seed, 0.3, 1.0, 1);
        assert!(
            b.phase != Phase::Burst && fired.is_none(),
            "seed {seed}: still in its burst ({:?}, {:.2} s left) or fired ({fired:?})",
            b.phase,
            b.phase_for
        );
    }
}

#[test]
fn a_pull_due_on_the_last_tick_of_a_burst_still_fires() {
    for seed in [3, 7, 11, 13] {
        let (b, fired) = mid_burst(seed, 2.2 * TICK, 2.6 * TICK, 3);
        assert_eq!(fired, Some(3), "seed {seed}: pull on tick {fired:?}, then {:?} {}", b.phase, b.why);
    }
}

#[test]
fn an_automatics_burst_is_its_magazine_near_and_shorter_with_the_range() {
    assert_eq!(sizes(BOT.held - 0.1, 23.0), vec![23]);
    let (mid, far) = (sizes(BOT.held + 0.1, 30.0), sizes(BOT.long + 0.1, 30.0));
    assert!(mid[0] >= 6 && *far.last().unwrap() <= 4, "{mid:?} then {far:?}");
}

#[test]
fn a_far_stop_is_one_burst_only_for_a_bot_on_its_way_in() {
    let mag = gun_def(false, false).def.mag;
    let twos = |set: fn(&mut Bot)| -> (usize, usize) {
        let stops: Vec<_> = (1..=40)
            .map(|seed| {
                duel_set(mag, seed, 50.0, Some(Style::Cover), &[], TICK, |b| {
                    (b.phase, b.phase_for) = (Phase::Move, 0.0);
                    set(b)
                })
                .1
            })
            .filter(|b| b.phase == Phase::Settle)
            .collect();
        (stops.len(), stops.iter().filter(|b| b.bursts == 2).count())
    };
    let (open, cover, den) = (twos(|_| {}), twos(|b| b.cover = Some([0.0; 3])), twos(|b| b.den = Some([0.0; 3])));
    println!("FAR STOPS (stops, of them two bursts): open {open:?} cover {cover:?} den {den:?}");
    assert!(open.0 == 40 && open.1 == 0, "in the open: {open:?}");
    for (at, (n, two)) in [("cover", cover), ("den", den)] {
        assert!(n == 40 && (10..=30).contains(&two), "at its {at}: {two} of {n} stops two bursts")
    }
}

#[test]
fn firing_on_the_move_a_bot_strafes_and_does_not_back_off() {
    let mag = gun_def(false, false).def.mag;
    for seed in 1..=8 {
        let (ticks, _, end) = duel_set(mag, seed, 18.0, Some(Style::Run), &[], 3.0, |_| {});
        let (far, shots) = (end[0].hypot(end[1] + 18.0), ticks.iter().filter(|t| t.0).count());
        assert!(far <= 19.0 && shots > 0, "seed {seed}: ended {far:.1} m off after {shots} shots, at {end:?}");
    }
}

#[test]
fn a_burst_begun_on_the_tick_a_reload_ends_is_sized_from_the_rounds_loaded() {
    use crate::nav::NAV;
    let w = World { floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -10.0, 10.0, -30.0, 10.0, &NAV);
    for seed in [3, 7, 11, 13] {
        let b = one_tick(&w, &nav, [0.0, 0.0, 0.0], 15.0, 0.0, true, Phase::Pause, 0.0, seed);
        assert_eq!(b.phase, Phase::Burst, "seed {seed}: no burst begun");
        assert!(b.left >= 2, "seed {seed}: a burst of {} at 15 m", b.left);
    }
}

#[test]
fn a_burst_is_sized_by_the_range_either_side_of_each_threshold() {
    let (held, long, taps, spray) = (BOT.held, BOT.long, BOT.taps, BOT.spray);
    println!("held {held} long {long} taps {taps} spray {spray}");
    for (far, most) in [(taps + 0.1, 3), (taps - 0.1, 4), (spray + 0.1, 4), (spray - 0.1, 8)] {
        let (few, more) = (if far < spray { 4 } else { 2 }, if far <= long { 1 } else { 0 });
        let want: Vec<u32> = if far <= held { vec![30] } else { (few + 4 * more..=most + 5 * more).collect() };
        assert_eq!(sizes(far, 30.0), want, "at {far} m");
    }
    assert_eq!(sizes(3.0, 3.0), vec![3], "more than the magazine holds");
}

#[test]
fn a_burst_on_the_move_fires_no_shot_on_the_tick_the_strafe_turns_back() {
    let burst = |side: f64| {
        on_ground(Vec::new(), false, |b, me| {
            (b.phase, b.phase_for, b.left, b.bursts, b.engaged, b.style, b.side, b.since_shot) =
                (Phase::Burst, 1.5, 3, 2, true, Style::Run, side, SPELL);
            (me.mv.vx, me.ads) = (3.0, 1.0);
            let want = toward(eye_point(&me.mv, 0.0, &World::default()), [0.0, Stance::Stand.eye() * 0.72, -20.0]);
            for _ in 0..128 {
                aim(&mut b.aim, Some(want), 0, &AIM, b.skill, &mut b.rng, TICK)
            }
        })
    };
    let (on, back) = (burst(1.0), burst(-1.0));
    assert!(on.2.buttons & FIRE != 0, "kept its strafe and fired nothing: {:?}", (on.0, on.1));
    assert!(back.2.buttons & FIRE == 0, "fired on the tick its strafe turned back: {:?}", (back.0, back.1));
}

#[test]
fn a_held_burst_fires_every_round_it_drew() {
    use crate::input::packed;
    use crate::player::{player_spawn, player_step, Match, PlayerTick};
    let w = World { floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -30.0, 30.0, -50.0, 30.0, &crate::nav::NAV);
    let m = Match { world: &w, seed: 7 };
    let body = |id: f64, z: f64| player_spawn(id, 0.0, 0.0, z, false);
    let mut bursts = Vec::new();
    for (seed, far) in (1..=8).flat_map(|s| [22.0, 28.0, 34.0].map(|far| (s, far))) {
        let (mut foe, mut me, mut b) = (body(1.0, -far), body(2.0, 0.0), Bot::steady(seed));
        let (mut drawn, mut fired) = (0, 0);
        for tick in 0..(10.0 / TICK) as u32 {
            foe.mv.z = me.mv.z - far;
            let others = [
                Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
                None,
            ];
            let (was, shots) = (b.phase, me.life_shots);
            let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
            assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
            if b.phase == Phase::Burst && was != Phase::Burst {
                (drawn, fired) = (b.left, 0)
            }
            fired += (me.life_shots - shots) as u32;
            if was == Phase::Burst && b.phase != Phase::Burst && b.left == 0 {
                bursts.push((far, drawn, fired))
            }
        }
    }
    println!("BURSTS (metres, drawn, fired): {bursts:?}");
    assert!(bursts.len() >= 60, "only {} bursts", bursts.len());
    let short = bursts.iter().filter(|b| b.1 != b.2).collect::<Vec<_>>();
    assert!(short.is_empty(), "{} of {} bursts fired another count than drawn: {short:?}", short.len(), bursts.len());
}
