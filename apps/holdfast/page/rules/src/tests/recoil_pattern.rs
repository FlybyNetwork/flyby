use holdfast_sim::accuracy::GunMotion;
use holdfast_sim::gun::{gun_spawn, gun_step, GunTick};
use holdfast_sim::movement::{Stance, TICK};
use holdfast_sim::recoil::{fire_recoil, step_recoil, RecoilData, KICK_RAMP_SHOTS, PATTERN_LENGTH, RESTING};
use holdfast_sim::rng::Rng;
use holdfast_sim::weapons::gun_def;

const STILL: GunMotion =
    GunMotion { stance: Stance::Stand, airborne: false, speed: 0.0, vertical_speed: 0.0, ads: 0.0, one_handed: false };
const FITTINGS: [(bool, bool); 4] = [(false, false), (true, false), (false, true), (true, true)];
const RAMP: usize = KICK_RAMP_SHOTS as usize;

#[test]
fn a_held_trigger_walks_a_full_magazine_without_the_index_slipping_back() {
    for (dot, grip) in FITTINGS {
        let mag = gun_def(dot, grip).def.mag;
        let mut g = gun_spawn(dot, grip);
        let (mut rng, mut out, mut fired) = (Rng::new(3), GunTick::default(), 0.0);
        let mut last = g.recoil.index;
        for t in 0..10_000 {
            gun_step(&mut g, TICK, true, false, true, true, &STILL, &mut rng, &mut out);
            fired += out.count.min(1) as f64;
            assert!(
                g.recoil.index >= last,
                "dot {dot} grip {grip} tick {t}: index fell from {last} to {}",
                g.recoil.index
            );
            assert_eq!(g.recoil.index, fired, "dot {dot} grip {grip} tick {t}: the index left the shot count");
            last = g.recoil.index;
            if g.ammo == 0.0 {
                break;
            }
        }
        assert_eq!(fired, mag, "dot {dot} grip {grip} emptied its magazine");
    }
}

#[test]
fn every_shot_a_whole_tick_late_still_holds_the_index() {
    for (dot, grip) in FITTINGS {
        let gd = gun_def(dot, grip);
        let cycle = 60.0 / gd.def.rpm;
        let gap = (cycle / TICK).floor() as usize + 1;
        assert!(gap as f64 * TICK <= cycle + TICK + 1e-12);
        let mut r = RESTING;
        for shot in 0..gd.def.mag as usize {
            fire_recoil(&mut r, &gd.pattern);
            for _ in 0..gap {
                step_recoil(&mut r, TICK, cycle)
            }
            assert_eq!(
                r.index,
                (shot + 1) as f64,
                "dot {dot} grip {grip} after shot {shot}: the index decayed between held shots"
            );
        }
    }
}

fn kick(pattern: &[holdfast_sim::recoil::Kick; PATTERN_LENGTH], i: usize) -> (f64, f64) {
    let mut r = RecoilData { index: i as f64, ..RESTING };
    fire_recoil(&mut r, pattern);
    (r.vel_x, r.vel_y)
}

#[test]
fn a_spray_past_the_pattern_stays_on_its_held_stretch() {
    for (dot, grip) in FITTINGS {
        let gd = gun_def(dot, grip);
        let ramp: Vec<_> = (0..RAMP).map(|j| kick(&gd.pattern, j)).collect();
        let held: Vec<_> = (RAMP..PATTERN_LENGTH).map(|j| kick(&gd.pattern, j)).collect();
        for i in PATTERN_LENGTH..PATTERN_LENGTH * 4 {
            let k = kick(&gd.pattern, i);
            assert!(!ramp.contains(&k), "dot {dot} grip {grip} shot {i} takes a first-shot ramp kick again");
            assert!(held.contains(&k), "dot {dot} grip {grip} shot {i} is not a kick of the pattern's held stretch");
        }
        let n = gd.steps.len();
        assert!(n >= gd.def.mag as usize && n >= PATTERN_LENGTH);
        for i in n..n + PATTERN_LENGTH * 3 {
            let st = gd.step(i);
            assert!(
                !(0..RAMP).any(|j| gd.step(j) == st),
                "dot {dot} grip {grip} shot {i} turns the view by a first shot's step again"
            );
            assert!(
                (RAMP..n).any(|j| gd.step(j) == st),
                "dot {dot} grip {grip} shot {i} turns the view by no step of the spray"
            );
        }
    }
}
