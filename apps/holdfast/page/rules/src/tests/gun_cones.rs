use holdfast_sim::accuracy::GunMotion;
use holdfast_sim::fmath::hypot;
use holdfast_sim::gun::{gun_spawn, gun_step, GunTick};
use holdfast_sim::movement::{Stance, CROUCH_SPEED, JOG, TICK, WALK};
use holdfast_sim::rng::Rng;
use holdfast_sim::weapons::BARE;
const STILL: GunMotion =
    GunMotion { stance: Stance::Stand, airborne: false, speed: 0.0, vertical_speed: 0.0, ads: 0.0, one_handed: false };
fn cone(m: GunMotion) -> f64 {
    (0..400u32)
        .map(|seed| {
            let (mut g, mut out) = (gun_spawn(false, false), GunTick::default());
            gun_step(&mut g, TICK, true, false, true, true, &m, &mut Rng::new(seed + 1), &mut out);
            assert_eq!(out.count, 1);
            hypot(out.shots[0].0, out.shots[0].1)
        })
        .fold(0.0, f64::max)
}
fn first_cone(m: GunMotion) -> Option<f64> {
    let (mut g, mut out) = (gun_spawn(false, false), GunTick::default());
    gun_step(&mut g, TICK, true, false, true, true, &m, &mut Rng::new(1), &mut out);
    (out.count > 0).then(|| hypot(out.shots[0].0, out.shots[0].1))
}
const fn moving(stance: Stance, speed: f64, ads: f64) -> GunMotion {
    GunMotion { stance, speed, ads, ..STILL }
}

#[test]
fn walking_and_crouch_walking_are_far_more_accurate_than_running() {
    let mut faults = Vec::new();
    let (walk_bar, crouch_bar) = (0.4, 0.25);

    let still = cone(STILL);
    let walk = cone(moving(Stance::Stand, WALK, 0.0));
    let crouched = cone(moving(Stance::Crouch, 0.0, 0.0));
    let crouch_walk = cone(moving(Stance::Crouch, CROUCH_SPEED, 0.0));
    let run = cone(moving(Stance::Stand, JOG, 0.0));
    if walk - still > walk_bar * (run - still) {
        faults.push(format!("walking {walk:.4} against running {run:.4}"))
    }
    if crouch_walk - crouched > crouch_bar * (run - still) {
        faults.push(format!("crouch-walking {crouch_walk:.4} against running {run:.4}"))
    }

    assert!(faults.is_empty(), "{faults:#?}");
}

#[test]
fn the_moving_penalty_is_the_ground_speed_alone_whatever_the_walk_key_or_stance() {
    let mut faults = Vec::new();
    let term = |stance: Stance, speed: f64| {
        first_cone(moving(stance, speed, 0.0)).unwrap() - first_cone(moving(stance, 0.0, 0.0)).unwrap()
    };
    for speed in [1.5, 1.8, 2.0, 2.3, 2.5, 3.0, 3.5, 4.0] {
        let run = term(Stance::Stand, speed);
        let (how, stance) = ("crouched", Stance::Crouch);
        let t = term(stance, speed);
        if (t - run).abs() > 1e-9 * run.abs().max(1e-6) {
            faults.push(format!("at {speed} m/s: {how} {t:.4} against {run:.4} rad"))
        }
    }
    let mut last = 0.0;
    for i in 0..=60 {
        let speed = i as f64 * 0.1;
        let t = term(Stance::Stand, speed);
        if t < last - 1e-12 {
            faults.push(format!("at {speed:.1} m/s: {t:.4} tighter than {last:.4} just slower"))
        }
        last = t;
    }

    assert!(faults.is_empty(), "{} faults: {:#?}", faults.len(), &faults[..faults.len().min(12)]);
}

const fn aimed(stance: Stance, speed: f64) -> GunMotion {
    GunMotion { stance, speed, ads: 1.0, ..STILL }
}
const fn in_air(ads: f64) -> GunMotion {
    GunMotion { airborne: true, vertical_speed: 3.0, ads, ..STILL }
}

fn spray(m: GunMotion, seed: u32) -> Vec<f64> {
    let def = &BARE;
    let (mut g, mut r, mut shots) = (gun_spawn(false, false), Rng::new(seed), Vec::new());
    for _ in 0..64 * 60 {
        if shots.len() == def.mag as usize {
            break;
        }
        let mut out = GunTick::default();
        gun_step(&mut g, TICK, true, false, true, true, &m, &mut r, &mut out);
        if out.count > 0 {
            shots.push(hypot(out.shots[0].0, out.shots[0].1))
        }
    }
    assert_eq!(shots.len(), def.mag as usize, "did not empty its magazine");
    shots
}

const PINNED: (f64, f64, f64) = (7.10011426643068e-1, 5.499480475058014e-3, 1.5868183783071832e-1);
fn near(a: f64, b: f64) -> bool {
    (a - b).abs() <= 1e-12 * b.abs()
}

#[test]
fn fully_aimed_on_the_ground_and_still_every_shot_of_a_magazine_leaves_along_the_view() {
    let mut faults = Vec::new();

    for stance in [Stance::Stand, Stance::Crouch] {
        for seed in 1..=20 {
            let off = spray(aimed(stance, 0.0), seed).into_iter().fold(0.0, f64::max);
            if off != 0.0 {
                faults.push(format!("{stance:?} seed {seed}: a shot {off:e} rad off the view"))
            }
        }
    }

    for stance in [Stance::Stand, Stance::Crouch] {
        for speed in [1.0, CROUCH_SPEED] {
            for seed in 1..=20 {
                if spray(aimed(stance, speed), seed).iter().any(|&o| o == 0.0) {
                    faults.push(format!("{stance:?} at {speed} m/s seed {seed}: a shot exact"))
                }
            }
        }
    }

    assert!(faults.is_empty(), "{} faults: {:#?}", faults.len(), &faults[..faults.len().min(12)]);
}

#[test]
fn aimed_from_rest_to_the_jog_the_cone_grows_smoothly() {
    let mut faults = Vec::new();
    let bound = 2.0;
    let steps: Vec<f64> =
        (0..=100).map(|i| first_cone(aimed(Stance::Stand, JOG * i as f64 / 100.0)).unwrap()).collect();
    if steps[0] != 0.0 || steps[100] == 0.0 {
        faults.push(format!("from {:e} to {:e}", steps[0], steps[100]))
    }
    if let Some(p) = steps.windows(2).find(|p| p[1] < p[0] || p[1] - p[0] > bound * steps[100] / 100.0) {
        faults.push(format!("steps {:e} to {:e}", p[0], p[1]))
    }

    assert!(faults.is_empty(), "{faults:#?}");
}

#[test]
fn the_cone_aimed_in_the_air_and_the_hips_cone_and_spray_are_the_recorded_ones() {
    let mut faults = Vec::new();
    let (hip_sum, hip_cone, air) = PINNED;
    let hip: f64 = spray(STILL, 7).iter().sum();
    if !near(hip, hip_sum) {
        faults.push(format!("hip spray {hip:e} against {hip_sum:e}"))
    }
    if !near(cone(STILL), hip_cone) {
        faults.push(format!("hip cone {:e} against {hip_cone:e}", cone(STILL)))
    }
    if !near(cone(in_air(1.0)), air) {
        faults.push(format!("aimed in the air {:e} against {air:e}", cone(in_air(1.0))))
    }
    if spray(aimed(Stance::Stand, WALK), 7).iter().any(|&o| o == 0.0) {
        faults.push(format!("aimed walking fired a shot along the view"))
    }

    assert!(faults.is_empty(), "{faults:#?}");
}

#[test]
fn partly_aimed_and_still_the_cone_is_between_the_hip_and_none() {
    let mut faults = Vec::new();

    let at = |ads: f64| first_cone(GunMotion { ads, ..STILL }).unwrap();
    let steps: Vec<f64> = [0.0, 0.25, 0.5, 0.75, 1.0].iter().map(|&a| at(a)).collect();
    if !(steps[2] > 0.0 && steps[2] < steps[0]) {
        faults.push(format!("half aimed {:e} not between none and the hip's {:e}", steps[2], steps[0]))
    }
    if steps.windows(2).any(|p| p[1] >= p[0]) || steps[4] != 0.0 {
        faults.push(format!("not narrowing to none as the aim comes in: {steps:?}"))
    }

    assert!(faults.is_empty(), "{faults:#?}");
}

#[test]
fn a_body_that_walked_and_stopped_on_flat_ground_comes_to_rest_and_fires_exactly_once_fully_aimed() {
    use holdfast_sim::input::{packed, PlayerInput, ADS, FIRE};
    use holdfast_sim::player::{player_spawn, player_step, Match, PlayerTick};
    let w = holdfast_sim::movement::World { boxes: vec![], floor: 0.0, terrain: None, ..Default::default() };
    let m = Match { world: &w, seed: 9 };

    let mut p = player_spawn(1.0, 0.0, 0.0, 0.0, false);
    let mut fired = 0;
    for i in 0..64 * 14 {
        let aimed = p.ads >= 1.0 - 8.0 * f64::EPSILON;
        let buttons = if i < 60 { 0 } else { ADS | if i >= 64 * 6 && i % 2 == 0 && aimed { FIRE } else { 0 } };
        let mut t = PlayerTick::default();
        assert!(player_step(
            &mut p,
            &packed(&PlayerInput {
                tick: i,
                buttons,
                stance: Stance::Stand,
                forward: if i < 60 { 1.0 } else { 0.0 },
                right: 0.0,
                yaw: 0.0,
                pitch: 0.0
            }),
            &m,
            &mut t
        ));
        if t.gun.count > 0 {
            fired += 1;
            assert!(
                hypot(p.mv.vx, p.mv.vz) == 0.0 && p.ads >= 1.0 - 8.0 * f64::EPSILON,
                "not at rest and fully aimed at tick {i}: speed {:e} aim {}",
                hypot(p.mv.vx, p.mv.vz),
                p.ads
            );
            let off = hypot(t.gun.shots[0].0, t.gun.shots[0].1);
            assert!(off <= 8.0 * f64::EPSILON, "tick {i}'s shot {off:e} rad off the view");
        }
    }
    assert!(fired >= 2, "fired {fired} shots");
}

fn landing(drop: bool, fire: Option<u32>) -> (u32, Vec<f64>, Vec<f64>, Option<f64>) {
    use holdfast_sim::accuracy::cone_of;
    use holdfast_sim::input::{packed, PlayerInput, ADS, FIRE, JUMP};
    use holdfast_sim::movement::{Bx, World};
    use holdfast_sim::player::{player_spawn, player_step, Match, PlayerTick};
    let boxes = if drop { vec![Bx { min: [-2.0, -1.0, -2.0], max: [2.0, 1.0, 2.0] }] } else { vec![] };
    let world = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
    let m = Match { world: &world, seed: 9 };
    let mut p = player_spawn(1.0, 0.0, if drop { 1.0 } else { 0.0 }, 0.0, false);
    let (mut event, mut pens, mut cones, mut off, mut was_air, mut landed) =
        (None, Vec::new(), Vec::new(), None, false, false);
    for i in 0..64 * 12u32 {
        let buttons = ADS | if !drop && i == 128 { JUMP } else { 0 } | if fire == Some(i) { FIRE } else { 0 };
        let mut t = PlayerTick::default();
        let forward = if drop && !landed && i >= 64 { 1.0 } else { 0.0 };
        assert!(player_step(
            &mut p,
            &packed(&PlayerInput {
                tick: i,
                buttons,
                stance: Stance::Stand,
                forward,
                right: 0.0,
                yaw: 0.0,
                pitch: 0.0
            }),
            &m,
            &mut t
        ));
        let speed = hypot(p.mv.vx, p.mv.vz);
        pens.push(p.gun.penalty);
        cones.push(cone_of(
            p.gun.penalty,
            p.gun.air,
            &BARE.accuracy,
            &GunMotion { airborne: !p.mv.grounded, speed, ads: p.ads, ..STILL },
            BARE.move_speed,
        ));
        if t.gun.count > 0 {
            off = Some(hypot(t.gun.shots[0].0, t.gun.shots[0].1))
        }
        if was_air && p.mv.grounded && i > 64 {
            landed = true;
            if !drop && event.is_none() {
                event = Some(i)
            }
        }
        if drop && landed && event.is_none() && speed == 0.0 {
            event = Some(i)
        }
        was_air = !p.mv.grounded;
    }
    (event.expect("no landing"), pens, cones, off)
}

const LANDINGS: [(bool, u32, f64, f64, f64); 2] = [
    (false, 175, 8.918827612798855e-2, 2.4500000000000303e-3, 1.9660642072273134e-2),
    (true, 133, 0.039558997593442724, 2.450000000000003e-3, 8.79348297704906e-3),
];

#[test]
fn a_landings_leftover_fades_at_the_guns_recovery_pace_and_then_the_shot_is_exact() {
    let mut faults = Vec::new();
    for (drop, tick, ..) in LANDINGS {
        let spec = BARE.accuracy;
        let rec = spec.recovery_stand / TICK;
        let (_, pens, cones, _) = landing(drop, None);
        let down = landed_at(drop) as usize;
        let settle = pens[pens.len() - 1];
        let mut exact = None;
        for (k, &c) in cones[down..].iter().enumerate().skip(tick as usize - down) {
            let left = spec.jump * 10f64.powf(-((k + 1) as f64) / rec);
            if exact.is_none() && c <= 8.0 * f64::EPSILON {
                exact = Some(k)
            }
            if exact.is_some() {
                if c > 8.0 * f64::EPSILON {
                    faults.push(format!("drop {drop}: {c:e} {k} ticks after landing, after it was exact"));
                    break;
                }
                continue;
            }
            if (c - left).abs() > 1e-8 * left {
                faults.push(format!("drop {drop}: {c:e} {k} ticks after landing, not the leftover {left:e}"));
                break;
            }
            if c > pens[down + k] - settle + 1e-15 {
                faults.push(format!("drop {drop}: {c:e} {k} ticks after landing, above the penalty's leftover"));
                break;
            }
        }
        let k = exact.map(|k| k as f64);
        let due = rec * (spec.jump / 1e-6).log10();
        if k.is_none_or(|k| k < due - 1.0 || k > due + 1.0) {
            faults.push(format!("drop {drop}: exact {k:?} ticks after landing, not about {due:.1}"))
        }
        if (tick as usize) < down {
            faults.push(format!("drop {drop}: the event tick {tick} is before the landing {down}"))
        }
    }
    assert!(faults.is_empty(), "{faults:#?}");
}

fn switch(a: GunMotion, first: usize, b: GunMotion, n: usize) -> Vec<f64> {
    let (mut g, mut r, mut fired, mut after) = (gun_spawn(false, false), Rng::new(7), 0, Vec::new());
    for _ in 0..64 * 60 {
        if after.len() == n {
            break;
        }
        let mut out = GunTick::default();
        gun_step(&mut g, TICK, true, false, true, true, if fired < first { &a } else { &b }, &mut r, &mut out);
        if out.count > 0 {
            if fired >= first {
                after.push(hypot(out.shots[0].0, out.shots[0].1))
            }
            fired += 1
        }
    }
    assert_eq!(after.len(), n, "ran dry");
    after
}

const AFTER_AIMED: (f64, f64, f64) = (5.251478670694769e-2, 3.3288220549563676e0, 6.845836799302416e-1);

#[test]
fn a_spray_aimed_at_rest_leaves_its_whole_growth_for_the_hip_or_a_move_after_it() {
    let mut faults = Vec::new();
    let (hip, ..) = AFTER_AIMED;
    let now = switch(aimed(Stance::Stand, 0.0), 10, STILL, 1)[0];
    if now != hip {
        faults.push(format!("after ten aimed at rest, hip {now:e}, not {hip:e}"))
    }

    assert!(faults.is_empty(), "{faults:#?}");
}

#[test]
fn air_and_crouched_hip_sprays_are_the_recorded_ones() {
    let mut faults = Vec::new();
    let (_, air, crouched) = AFTER_AIMED;
    let sum = |m: GunMotion| -> f64 { spray(m, 7).iter().sum() };
    let now = (sum(in_air(1.0)), sum(GunMotion { stance: Stance::Crouch, ..STILL }));
    if now != (air, crouched) {
        faults.push(format!("air and crouched hip {now:?}, not {:?}", (air, crouched)))
    }

    assert!(faults.is_empty(), "{faults:#?}");
}

#[test]
fn crouching_while_aimed_at_rest_stays_exact() {
    let mut faults = Vec::new();

    let to = Stance::Crouch;
    let after = switch(aimed(Stance::Stand, 0.0), 3, aimed(to, 0.0), 8);
    if after.iter().any(|&o| o != 0.0) {
        faults.push(format!("to {to:?}: {after:?}"))
    }

    assert!(faults.is_empty(), "{faults:#?}");
}

#[test]
fn aimed_at_rest_after_a_hip_burst_every_shot_left_in_the_magazine_is_exact() {
    let mut faults = Vec::new();

    let left = BARE.mag as usize - 4;
    let after = switch(STILL, 4, aimed(Stance::Stand, 0.0), left);
    if after.iter().any(|&o| o != 0.0) {
        faults.push(format!("{after:?}"))
    }

    assert!(faults.is_empty(), "{faults:#?}");
}

fn landing_shot_is_the_air_leftover(drop: bool) {
    let mut faults = Vec::new();
    for (_, tick, pen, _, was) in LANDINGS.into_iter().filter(|l| l.0 == drop) {
        let spec = BARE.accuracy;
        let (event, pens, _, _) = landing(drop, None);
        let down = landed_at(drop);
        if event != tick || pens[tick as usize] != pen {
            faults.push(format!("tick {event} penalty {:e}, not tick {tick} {pen:e}", pens[event as usize]));
            continue;
        }
        let left = spec.jump * 10f64.powf(-((tick - down + 1) as f64) / (spec.recovery_stand / TICK));
        let (off, want) = (landing(drop, Some(tick)).3.unwrap(), was * left / (pen + spec.spread));
        if (off - want).abs() > 1e-8 * want {
            faults.push(format!("the shot on tick {tick} {off:e} rad off, not {want:e} (before {was:e})"))
        }
    }
    assert!(faults.is_empty(), "{faults:#?}");
}
fn landed_at(drop: bool) -> u32 {
    let pens = landing(drop, None).1;
    let spec = BARE.accuracy;
    let air = spec.stand + spec.jump;
    (65..pens.len()).find(|&i| pens[i - 1] == air && pens[i] < air).unwrap() as u32
}

#[test]
fn aim_held_through_a_jump_a_shot_on_landing_is_off_by_the_air_leftover_alone() {
    landing_shot_is_the_air_leftover(false)
}

#[test]
fn aim_held_off_a_ledge_a_shot_when_the_body_stops_is_off_by_the_air_leftover_alone() {
    landing_shot_is_the_air_leftover(true)
}

fn hit_share(m: GunMotion, d: f64, n: u32) -> f64 {
    use holdfast_sim::ballistics::{advance_through, fired_strike, shoot, Passes, BULLET_LIFE};
    use holdfast_sim::hitbox::{body, chest_centre, first_strike, BodyPose};
    use holdfast_sim::player::shot_direction;
    let world = holdfast_sim::movement::World { boxes: vec![], floor: 0.0, terrain: None, ..Default::default() };
    let target = body(
        &BodyPose {
            x: 0.0,
            y: 0.0,
            z: -d,
            eye: Stance::Stand.eye(),
            yaw: core::f64::consts::PI,
            aim: 0.0,
            pitch: 0.0,
            swim: [0.0; 2],
            climb: None,
            gait: Default::default(),
            hips: holdfast_sim::body_state::BodyState::UNSEEN,
        },
        &world,
    );
    let chest = chest_centre(&target);
    let eye = [0.0, Stance::Stand.eye(), 0.0];
    let pitch = (chest[1] - eye[1]).atan2(eye[2] - chest[2]);
    let yaw = (eye[0] - chest[0]).atan2(eye[2] - chest[2]);
    let bodies = vec![Some(target)];
    let struck = (1..=n)
        .filter(|&seed| {
            let (mut g, mut out) = (gun_spawn(false, false), GunTick::default());
            gun_step(&mut g, TICK, true, false, true, true, &m, &mut Rng::new(seed), &mut out);
            assert_eq!(out.count, 1);
            let dir = shot_direction(yaw, pitch, out.shots[0]);
            let mut b = shoot(eye[0], eye[1], eye[2], dir[0], dir[1], dir[2], holdfast_sim::ballistics::ROUND);
            while b.age <= BULLET_LIFE && b.travelled < d + 5.0 {
                let from = [b.x, b.y, b.z];
                let strike = if b.fresh { fired_strike } else { first_strike };
                let hit = advance_through(&mut b, TICK, &world, &mut Passes::default());
                let to = hit.map_or([b.x, b.y, b.z], |h| [h.x, h.y, h.z]);
                if strike(&bodies, None, &world, from, to).is_some() {
                    return true;
                }
                if hit.is_some() {
                    return false;
                }
            }
            false
        })
        .count();
    struck as f64 / n as f64
}

const fn part_aimed(speed: f64, ads: f64) -> GunMotion {
    GunMotion { speed, ads, ..STILL }
}
#[test]
fn aimed_moving_on_the_ground_hits_a_standing_body() {
    let mut faults = Vec::new();
    let share = |m: GunMotion, d: f64| hit_share(m, d, 400);
    if cone(aimed(Stance::Stand, 0.0)) != 0.0 {
        faults.push("aimed still not exact".into())
    }
    for stance in [Stance::Stand, Stance::Crouch] {
        for i in 1..=10 {
            let m = aimed(stance, WALK * i as f64 / 10.0);
            let (near, far) = (share(m, 25.0), share(m, 50.0));
            if near < 1.0 || far < 1.0 {
                faults.push(format!("{stance:?} aimed at {:.2} m/s: {near} at 25 m, {far} at 50 m", m.speed))
            }
        }
    }
    let (walking, jogging) = (aimed(Stance::Stand, WALK), aimed(Stance::Stand, JOG));
    let (near, far) = (share(jogging, 25.0), share(jogging, 50.0));
    if near < 0.9 || far < 0.6 {
        faults.push(format!("aimed jog: {near} at 25 m, {far} at 50 m"))
    }
    if cone(jogging) < 1.5 * cone(walking) {
        faults.push(format!("aimed jog cone {:e} not half again the walk's {:e}", cone(jogging), cone(walking)))
    }

    assert!(faults.is_empty(), "{faults:#?}");
}

const UNMOVED: [f64; 3] = [2.0856535542909402e-1, 3.954486690491789e-2, 1.25668844924922e-1];
#[test]
fn one_hand_the_hip_and_half_aimed_in_the_air_are_the_recorded_ones() {
    let mut faults = Vec::new();
    let was = UNMOVED;
    let now = [
        GunMotion { one_handed: true, speed: 4.3, ..STILL },
        part_aimed(WALK, 0.0),
        GunMotion { ads: 0.5, ..in_air(0.5) },
    ]
    .map(|m| first_cone(m).unwrap());
    if now != was {
        faults.push(format!("{now:?}, not {was:?}"))
    }

    assert!(faults.is_empty(), "{faults:#?}");
}

#[test]
fn on_the_ground_the_cone_never_narrows_as_the_speed_rises() {
    let mut faults = Vec::new();

    for stance in [Stance::Stand, Stance::Crouch] {
        for ads in [0.0, 0.25, 0.5, 0.75, 1.0] {
            let steps: Vec<f64> = (0..=800)
                .map(|i| first_cone(GunMotion { stance, speed: i as f64 * 0.01, ads, ..STILL }).unwrap())
                .collect();
            if let Some(i) = steps.windows(2).position(|p| p[1] < p[0]) {
                faults.push(format!("{stance:?} aim {ads}: narrower at {:.2} m/s", (i + 1) as f64 * 0.01))
            }
        }
    }

    assert!(faults.is_empty(), "{} faults: {:#?}", faults.len(), &faults[..faults.len().min(12)]);
}

fn after_letting_go() -> Vec<f64> {
    use holdfast_sim::accuracy::cone_of;
    use holdfast_sim::input::{packed, PlayerInput, ADS};
    use holdfast_sim::player::{player_spawn, player_step, Match, PlayerTick};
    let w = holdfast_sim::movement::World { boxes: vec![], floor: 0.0, terrain: None, ..Default::default() };
    let m = Match { world: &w, seed: 9 };
    let def = &BARE;
    let mut p = player_spawn(1.0, 0.0, 0.0, 0.0, false);
    let mut cones = Vec::new();
    for i in 0..64 * 3 {
        let right = if i < 128 { 1.0 } else { 0.0 };
        assert!(player_step(
            &mut p,
            &packed(&PlayerInput {
                tick: i,
                buttons: ADS,
                stance: Stance::Stand,
                forward: 0.0,
                right,
                yaw: 0.0,
                pitch: 0.0
            }),
            &m,
            &mut PlayerTick::default()
        ));
        let motion = GunMotion { speed: hypot(p.mv.vx, p.mv.vz), ads: p.ads, ..STILL };
        if i >= 127 {
            cones.push(cone_of(p.gun.penalty, p.gun.air, &def.accuracy, &motion, def.move_speed).to_degrees())
        }
    }
    cones
}

#[test]
fn letting_go_of_an_aimed_strafe_the_cone_is_small_at_once_and_none_within_eight_ticks() {
    let mut faults = Vec::new();

    let c = after_letting_go();
    if c[8] > 1e-9 {
        faults.push(format!("not exact 8 ticks after letting go: {:e} deg", c[8]))
    }
    if c[1..].windows(2).any(|p| p[1] > p[0]) {
        faults.push(format!("the cone grew after letting go"))
    }
    if c[0] > 0.5 {
        faults.push(format!("strafing aimed {:.3} deg", c[0]))
    }

    assert!(faults.is_empty(), "{faults:#?}");
}

fn sprint_then_aim(ticks: u32) -> Vec<(f64, Option<f64>)> {
    use holdfast_sim::input::{packed, PlayerInput, ADS, FIRE, SPRINT};
    use holdfast_sim::player::{player_spawn, player_step, Match, PlayerTick};
    let world = holdfast_sim::movement::World { boxes: vec![], floor: 0.0, terrain: None, ..Default::default() };
    let m = Match { world: &world, seed: 9 };
    let mut p = player_spawn(1.0, 0.0, 0.0, 0.0, false);
    let mut out = Vec::new();
    for i in 0..192 + ticks {
        let after = i >= 192;
        let pull = after;
        let buttons = SPRINT | if after { ADS } else { 0 } | if pull { FIRE } else { 0 };
        let mut t = PlayerTick::default();
        assert!(player_step(
            &mut p,
            &packed(&PlayerInput {
                tick: i,
                buttons,
                stance: Stance::Stand,
                forward: 1.0,
                right: 0.0,
                yaw: 0.0,
                pitch: 0.0
            }),
            &m,
            &mut t
        ));
        if !after {
            continue;
        }
        out.push((hypot(p.mv.vx, p.mv.vz), (t.gun.count > 0).then(|| hypot(t.gun.shots[0].0, t.gun.shots[0].1))));
    }
    out
}

#[test]
fn aim_pressed_in_a_sprint_fires_nothing_faster_than_the_jog() {
    let mut faults = Vec::new();

    let run = sprint_then_aim(64);
    let first = run.iter().position(|r| r.1.is_some());
    if first.is_none() {
        faults.push(format!("fired nothing in a second"))
    }
    if let Some(r) = run.iter().find(|r| r.1.is_some() && r.0 > JOG) {
        faults.push(format!("fired at {:.2} m/s", r.0))
    }

    assert!(faults.is_empty(), "{faults:#?}");
}
