use holdfast_sim::ballistics::{
    advance_through, dry, load_bullet, shoot, store_bullet, Bullet, Passes, BULLET_LEN, BULLET_LIFE, MIN_KEPT, ROUND,
    WATER_STOP,
};
use holdfast_sim::hitbox::{aim_point, body, first_strike, BodyPose};
use holdfast_sim::movement::{float_at, spawn, Bx, MoveState, World};

const DT: f64 = 1.0 / 64.0;
const SEA: f64 = -12.0;
const FLOOR: f64 = WATER_STOP * (1.0 - MIN_KEPT);

fn sea(floor: f64) -> World {
    World { floor, sea: Some(SEA), ..Default::default() }
}

fn ticks(w: &World, mut b: Bullet) -> Vec<(Bullet, bool, Passes)> {
    let mut out = Vec::new();
    let mut p = Passes::default();
    while b.age <= BULLET_LIFE {
        let hit = advance_through(&mut b, DT, w, &mut p);
        out.push((b, hit.is_some(), p));
    }
    out
}

fn kept_along(p: &Passes, s: f64) -> f64 {
    p.share * dry(p.wet_at(s))
}

#[derive(Debug)]
struct Flight {
    reached: bool,
    spent: bool,
    kept: f64,
    distance: f64,
    time: f64,
    at: [f64; 3],
}
/// A round fired from `o` along `d`, up to `reach` metres of its flight.
fn fly(o: [f64; 3], d: [f64; 3], w: &World, reach: f64) -> Flight {
    let mut b = shoot(o[0], o[1], o[2], d[0], d[1], d[2], ROUND);
    let (mut p, mut distance, mut time) = (Passes::default(), 0.0, 0.0);
    while b.age <= BULLET_LIFE {
        let hit = advance_through(&mut b, DT, w, &mut p);
        let line = [0, 1, 2].map(|k| p.to[k] - p.from[k]);
        let long = (line[0] * line[0] + line[1] * line[1] + line[2] * line[2]).sqrt();
        if distance + long >= reach {
            let s = (reach - distance) / long;
            let at = [0, 1, 2].map(|k| p.from[k] + line[k] * s);
            let kept = kept_along(&p, s);
            return Flight { reached: true, spent: false, kept, distance: reach, time: time + s * p.seconds, at };
        }
        distance += long;
        time += p.seconds;
        if hit.is_some() || b.kept() == 0.0 {
            return Flight { reached: false, spent: hit.is_none(), kept: b.kept(), distance, time, at: p.to };
        }
    }
    panic!("the round flew its whole life")
}

#[test]
fn damage_is_whole_at_the_surface_and_falls_in_a_straight_line_to_the_floor_where_the_round_ends() {
    let w = sea(-200.0);

    let at = |reach: f64| fly([0.0, SEA + 2.0, 0.0], [0.0, -1.0, 0.0], &w, reach);
    assert!((at(2.0).kept - 1.0).abs() < 1e-12, "at the surface");
    assert_eq!(at(1.99).kept, 1.0, "over the surface");
    for (into, kept) in [(0.25, 0.75), (0.5, 0.5), (0.9, 0.1)] {
        let l = at(2.0 + into);
        assert!((l.kept - kept).abs() < 1e-12 && l.reached, "{into} m in: {l:?}");
    }
    let end = at(f64::INFINITY);
    assert!(
        end.spent
            && end.kept == 0.0
            && (end.distance - 2.0 - FLOOR).abs() < 1e-9
            && (end.at[1] - (SEA - FLOOR)).abs() < 1e-9,
        "{end:?}"
    );
    let last = at(2.0 + FLOOR - 1e-6);
    assert!(
        last.reached && last.kept >= MIN_KEPT && (last.kept - (1.0 - (FLOOR - 1e-6) / WATER_STOP)).abs() < 1e-12,
        "{last:?}"
    );
}

#[test]
fn a_round_spent_in_the_water_strikes_nothing_on_the_bed_and_none_past_the_floor_does_damage() {
    let w = sea(SEA - 1.5);

    let run = ticks(&w, shoot(0.0, SEA + 1.0, 0.0, 0.0, -1.0, 0.0, ROUND));
    assert!(run.iter().all(|t| !t.1), "struck something");
    for (b, _, _) in &run {
        assert!(b.wet <= WATER_STOP && (b.wet < WATER_STOP || b.kept() == 0.0), "{b:?}")
    }
    assert!(run.last().unwrap().0.kept() == 0.0);

    let w = sea(-200.0);
    let run = ticks(&w, shoot(0.0, SEA + 0.5, 0.0, 1.0, -0.05, 0.0, ROUND));
    let last = run.last().unwrap().0;
    assert!(last.kept() == 0.0 && last.wet == WATER_STOP && run.iter().all(|t| !t.1), "{last:?}");
    assert!((last.x - 10.0 - FLOOR * 20.0 / 401f64.sqrt()).abs() < 1e-6, "{}", last.x);
}

#[test]
fn a_round_that_never_meets_the_sea_flies_as_if_there_were_none() {
    let walled = |sea| World {
        floor: -50.0,
        boxes: vec![Bx { min: [300.0, -50.0, -5.0], max: [301.0, 50.0, 5.0] }],
        sea,
        ..Default::default()
    };
    let (dry, deep) = (walled(None), walled(Some(-60.0)));

    for dir in [[1.0, 0.0, 0.0], [1.0, -0.1, 0.2], [1.0, 0.05, 0.0]] {
        let b = shoot(0.0, 1.5, 0.0, dir[0], dir[1], dir[2], ROUND);
        let (a, c) = (ticks(&dry, b), ticks(&deep, b));
        assert_eq!(a.len(), c.len());
        for (x, y) in a.iter().zip(&c) {
            assert!(x.0 == y.0 && x.1 == y.1 && x.0.wet == 0.0 && y.2.surface.is_none(), "{dir:?}")
        }
    }
}

#[test]
fn leaving_the_water_and_going_in_again_keeps_what_was_lost() {
    let w = sea(-200.0);
    let mut b = shoot(0.0, SEA - 0.4, 0.0, 0.0, 1.0, 0.0, ROUND);
    let mut p = Passes::default();
    assert!(advance_through(&mut b, DT, &w, &mut p).is_none());
    assert!((b.wet - 0.4).abs() < 1e-12 && (b.kept() - 0.6).abs() < 1e-12, "{b:?}");
    assert!(p.surface.is_some_and(|s| (s[1] - SEA).abs() < 1e-9 && s[0] == 0.0), "{p:?}");
    let mut block = [0.0; BULLET_LEN];
    store_bullet(&b, &mut block);
    assert_eq!(load_bullet(&block), b);
    b.vy = -b.vy;
    let run = ticks(&w, b);
    let last = run.last().unwrap().0;
    assert!(
        last.kept() == 0.0 && (last.y - (SEA - (FLOOR - 0.4))).abs() < 1e-9 && run.iter().all(|t| !t.1),
        "{last:?}"
    );
    assert!(run.iter().all(|t| t.0.kept() <= 0.6 + 1e-12));
}

#[test]
fn the_tick_that_meets_the_surface_tells_where_and_none_else_does() {
    let w = sea(-200.0);
    let run = ticks(&w, shoot(0.0, SEA + 30.0, 0.0, 1.0, -0.4, 0.0, ROUND));
    let met: Vec<_> = run.iter().filter_map(|t| t.2.surface).collect();
    assert_eq!(met.len(), 1, "{met:?}");
    assert!((met[0][1] - SEA).abs() < 1e-9 && met[0][0] > 70.0 && met[0][0] < 75.0, "{met:?}");
    let walled = World { boxes: vec![Bx { min: [40.0, -200.0, -5.0], max: [41.0, 100.0, 5.0] }], ..sea(-200.0) };
    let run = ticks(&walled, shoot(0.0, SEA + 30.0, 0.0, 1.0, -0.4, 0.0, ROUND));
    assert!(run.last().unwrap().1 && run.iter().all(|t| t.2.surface.is_none()));
    let sunk = World { boxes: vec![Bx { min: [-5.0, SEA - 3.0, -5.0], max: [5.0, SEA - 0.25, 5.0] }], ..w };
    let run = ticks(&sunk, shoot(0.0, SEA + 1.0, 0.0, 0.0, -1.0, 0.0, ROUND));
    let (b, hit, p) = run.last().unwrap();
    assert!(*hit && (b.kept() - 0.75).abs() < 1e-12 && p.surface.is_some(), "{b:?}");
}

#[test]
fn a_point_under_the_water_on_a_later_tick_keeps_the_straight_line_share_of_the_water_carried_to_it() {
    let w = sea(-200.0);
    let deep = SEA - 0.5;
    let mut later = 0;

    for k in 0..1000 {
        let h = 1.0 + k as f64 * 0.074;
        let run = ticks(&w, shoot(0.0, SEA + h, 0.0, 0.0, -1.0, 0.0, ROUND));
        let met = run.iter().position(|t| t.2.surface.is_some()).unwrap();
        let at = run.iter().position(|t| t.2.from[1] > deep && t.2.to[1] <= deep).unwrap();
        if at <= met {
            continue;
        }
        later += 1;
        let p = &run[at].2;
        assert!(p.wet > 0.0 && p.surface.is_none(), "from {h} m: {p:?}");
        assert!((kept_along(p, (p.from[1] - deep) / (p.from[1] - p.to[1])) - 0.5).abs() < 1e-12, "from {h} m: {p:?}");
        let l = fly([0.0, SEA + h, 0.0], [0.0, -1.0, 0.0], &w, h + 0.5);
        assert!(l.reached && (l.kept - 0.5).abs() < 1e-12, "from {h} m: {l:?}");
    }

    assert!(later >= 20, "only {later} cases had the point on a later tick");
}

#[test]
fn a_round_spent_in_the_water_reports_the_time_it_flew_not_the_whole_tick() {
    let (p, d) = ([0.0, SEA + 6.0, 0.0], [40.0, -3.0, 0.0]);
    let wet = fly(p, d, &sea(-200.0), f64::INFINITY);
    assert!(wet.spent && wet.time > 0.0 && (wet.time / DT).fract() > 1e-6, "{wet:?}");
    let dry = fly(p, d, &World { floor: -200.0, ..Default::default() }, wet.distance);
    assert!(dry.reached && (dry.time - wet.time).abs() < 1e-12, "{wet:?} against {dry:?}");
    let part = fly(p, d, &sea(-200.0), wet.distance - 0.5);
    let dry = fly(p, d, &World { floor: -200.0, ..Default::default() }, wet.distance - 0.5);
    assert!(
        part.reached
            && (dry.time - part.time).abs() < 1e-12
            && (part.kept - (1.0 - (FLOOR - 0.5) / WATER_STOP)).abs() < 1e-9,
        "{part:?} against {dry:?}"
    );
}

#[test]
fn a_round_that_passed_cover_is_spent_in_less_water_where_it_keeps_the_floor() {
    let w = World {
        boxes: vec![Bx { min: [-1.0, SEA + 1.0, -1.0], max: [1.0, SEA + 1.1, 1.0] }],
        materials: vec![holdfast_sim::material::WOOD],
        ..sea(-200.0)
    };
    let mut b = shoot(0.0, SEA + 3.0, 0.0, 0.0, -1.0, 0.0, ROUND);
    let mut p = Passes::default();
    let mut share = 1.0;
    while b.age <= BULLET_LIFE {
        assert!(advance_through(&mut b, DT, &w, &mut p).is_none());
        if p.n > 0 {
            share = p.at[0].kept
        }
    }
    assert!(share < 1.0 && share > MIN_KEPT, "{share}");
    let spent = WATER_STOP * (1.0 - MIN_KEPT / share);
    assert!((b.y - (SEA - spent)).abs() < 1e-9 && b.kept() == 0.0, "{} against {}", b.y, SEA - spent);
    let w = World {
        boxes: vec![Bx { min: [-1.0, SEA - 0.1, -1.0], max: [1.0, SEA + 0.05, 1.0] }],
        materials: vec![holdfast_sim::material::WOOD],
        ..sea(-200.0)
    };
    let mut b = shoot(0.0, SEA + 3.0, 0.0, 0.0, -1.0, 0.0, ROUND);
    let mut last = Passes::default();
    while b.age <= BULLET_LIFE {
        assert!(advance_through(&mut b, DT, &w, &mut p).is_none());
        if p.n > 0 {
            last = p
        }
    }
    let share = last.at[0].kept;
    assert!(share < 1.0 && (b.y - (SEA - WATER_STOP * (1.0 - MIN_KEPT / share))).abs() < 1e-9, "{b:?}");
}

#[test]
fn a_bots_aim_point_on_a_swimmer_is_its_head_over_the_water_and_a_round_from_shore_keeps_all_its_damage_to_it() {
    let w = sea(SEA - 30.0);
    for far in [5.0, 10.0, 20.0, 40.0, 80.0] {
        let mv = MoveState { grounded: false, ..spawn(0.0, float_at(&w), -far) };
        let pose = BodyPose::of(&mv, 0.0);
        let b = body(&pose, &w);
        let at = aim_point(&pose, &b, &w);
        assert!(at[1] > SEA, "{far} m: aimed under the water at {at:?}");
        let eye = [0.0, SEA + 1.7, 0.0];
        let s = first_strike(
            &[Some(b.clone())],
            None,
            &w,
            eye,
            [at[0] * 2.0 - eye[0], at[1] * 2.0 - eye[1], at[2] * 2.0 - eye[2]],
        )
        .expect("the line misses the swimmer");
        let d = [at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]];
        let reach = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt() * s.t * 2.0;
        let l = fly(eye, d, &w, reach);
        assert!(l.reached && l.kept == 1.0, "{far} m: {l:?}");
    }
    let shallow = sea(SEA - 0.5);
    let mv = spawn(0.0, SEA - 0.5, -20.0);
    let pose = BodyPose::of(&mv, 0.0);
    let b = body(&pose, &shallow);
    let c = holdfast_sim::hitbox::chest_centre(&b);
    assert_eq!(aim_point(&pose, &b, &shallow), [c[0], pose.y + pose.eye * 0.72, c[2]]);
    assert_eq!(aim_point(&pose, &b, &shallow), aim_point(&pose, &b, &World { floor: SEA - 0.5, ..Default::default() }));
}

#[test]
fn a_diver_keeps_its_hitbox_under_the_water_and_the_water_spends_rounds_on_the_way_to_it() {
    let w = sea(SEA - 30.0);
    let eye = [0.0, SEA + 1.7, 0.0];
    let at_diver = |depth: f64, far: f64| {
        let mv = MoveState { grounded: false, ..spawn(0.0, float_at(&w) - depth, -far) };
        let pose = BodyPose::of(&mv, 0.0);
        let b = body(&pose, &w);
        (aim_point(&pose, &b, &w), b)
    };
    let (at, b) = at_diver(0.5, 0.0);
    let top = [at[0], SEA + 5.0, at[2]];
    let d = [at[0] - top[0], at[1] - top[1], at[2] - top[2]];
    assert!(
        first_strike(&[Some(b)], None, &w, top, [at[0] + d[0], at[1] + d[1], at[2] + d[2]]).is_some(),
        "no hitbox under the water"
    );
    let l = fly(top, d, &w, (d[1] * d[1]).sqrt());
    assert!(l.reached && l.kept > MIN_KEPT && l.kept < 1.0, "{l:?}");
    for far in [5.0, 20.0, 80.0] {
        let (at, _) = at_diver(2.0, far);
        assert!(at[1] < SEA, "{far} m: aimed at {at:?}");
        let d = [at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]];
        let l = fly(eye, d, &w, (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt());
        assert!(l.spent, "{far} m: {l:?}");
        assert!(holdfast_sim::ballistics::spent_before(&w, eye, at), "{far} m: the straight line keeps it");
    }
    let (at, _) = at_diver(0.5, 20.0);
    let d = [at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]];
    let l = fly(eye, d, &w, (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt());
    assert_eq!(l.spent, holdfast_sim::ballistics::spent_before(&w, eye, at), "{l:?}");
}
