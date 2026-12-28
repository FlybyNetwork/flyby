use holdfast_sim::accuracy::{cone_of, pace, sample_cone, step_penalty, GunMotion};
use holdfast_sim::attachments::GRIP;
use holdfast_sim::damage::*;
use holdfast_sim::movement::Stance;
use holdfast_sim::recoil::{fire_recoil, shot_index_of, step_recoil, RESTING};
use holdfast_sim::rng::Rng;
use holdfast_sim::weapons::*;

const DT: f64 = 1.0 / 64.0;
const STILL: GunMotion =
    GunMotion { stance: Stance::Stand, airborne: false, speed: 0.0, vertical_speed: 0.0, ads: 0.0, one_handed: false };

mod spray_patterns {
    use super::*;

    #[test]
    fn start_on_target_the_second_bullet_lands_within_three_quarters_of_a_degree_of_the_first() {
        for (dot, grip) in [(false, false), (true, false), (false, true), (true, true)] {
            let p = spray_pattern(gun_def(dot, grip), 2);
            assert_eq!(p[0], (0.0, 0.0), "dot {dot} grip {grip}");
            assert!(p[1].0.hypot(p[1].1) < 0.75, "dot {dot} grip {grip}: second bullet {:?}", p[1]);
        }
    }

    #[test]
    fn reset_after_a_pause_half_a_second_off_the_trigger_drops_the_pattern_back_near_its_start() {
        let g = gun_def(false, false);
        let cycle = 60.0 / g.def.rpm;
        let mut r = RESTING;
        for _ in 0..10 {
            fire_recoil(&mut r, &g.pattern);
            let mut t = 0.0;
            while t < cycle {
                step_recoil(&mut r, DT, cycle);
                t += DT
            }
        }
        assert!(shot_index_of(&r) >= 9.0, "shot index {}", shot_index_of(&r));
        let mut t = 0.0;
        while t < 0.7 {
            step_recoil(&mut r, DT, cycle);
            t += DT
        }
        assert!(shot_index_of(&r) <= 1.0, "shot index after the pause {}", shot_index_of(&r));
        assert!(r.punch_x.hypot(r.punch_y) < 0.3);
    }
}

mod accuracy {
    use super::*;

    fn settled(m: &GunMotion) -> f64 {
        step_penalty(0.0, DT, &BARE.accuracy, m, 0.0)
    }
    fn cone(m: &GunMotion) -> f64 {
        let w = BARE;
        cone_of(settled(m), 0.0, &w.accuracy, m, w.move_speed)
    }

    #[test]
    fn gives_no_movement_penalty_below_34_percent_speed_then_rises_in_a_line_on_the_ground_and_steeply_in_the_air() {
        let w = BARE;
        let p = settled(&STILL);
        let at = |share: f64, airborne: bool| {
            cone_of(p, 0.0, &w.accuracy, &GunMotion { speed: w.move_speed * share, airborne, ..STILL }, w.move_speed)
        };
        let base = cone_of(p, 0.0, &w.accuracy, &STILL, w.move_speed);
        assert!((at(0.33, false) - base).abs() < 5e-7, "a third of full speed adds {}", at(0.33, false) - base);
        let line = (pace(0.5 * w.move_speed) / w.move_speed - 0.34) / (0.95 - 0.34);
        assert!(
            ((at(0.5, false) - base) - (at(1.0, false) - base) * line).abs() < 1e-12,
            "half speed on the ground adds {}",
            at(0.5, false) - base
        );
        assert!(at(0.5, true) - base > (at(1.0, true) - base) * 0.6);
    }

    #[test]
    fn is_tighter_crouched_tighter_again_aimed_and_far_worse_in_the_air() {
        let stand = cone(&STILL);
        assert!(cone(&GunMotion { stance: Stance::Crouch, ..STILL }) < stand);
        assert!(cone(&GunMotion { ads: 1.0, ..STILL }) < stand);
        assert!(cone(&GunMotion { airborne: true, vertical_speed: 5.0, ..STILL }) > stand * 10.0);
    }

    #[test]
    fn recovers_90_percent_of_firing_inaccuracy_within_the_recovery_time() {
        let spec = BARE.accuracy;
        let rest = settled(&STILL);
        let mut p = rest + spec.fire;
        for _ in 0..(spec.recovery_stand * 64.0).round() as usize {
            p = step_penalty(p, DT, &spec, &STILL, 0.0)
        }
        assert!(p - rest < spec.fire * 0.12, "left {} of {}", p - rest, spec.fire);
        assert!(p - rest > 0.0);
    }

    #[test]
    fn keeps_every_sampled_shot_inside_the_cone() {
        let mut rng = Rng::new(7);
        for _ in 0..2000 {
            let (x, y) = sample_cone(0.01, &mut rng);
            assert!(x.hypot(y) <= 0.01);
        }
    }
}

mod damage_and_plates {
    use super::*;

    #[test]
    fn takes_armour_first_and_carries_the_rest_into_health() {
        assert_eq!(apply_damage(100.0, 50.0, 30.0), (100.0, 20.0, false));
        assert_eq!(apply_damage(100.0, 20.0, 36.0), (84.0, 0.0, false));
        let (h, a, dead) = apply_damage(10.0, 0.0, 500.0);
        assert_eq!((h, a, dead), (0.0, 0.0, true));
    }

    #[test]
    fn never_loses_or_invents_damage_health_plus_armour_drops_by_exactly_the_damage_dealt_floored_at_zero() {
        let mut rng = Rng::new(11);
        for _ in 0..2000 {
            let (h, a) = (1.0 + (rng.next() * 100.0).floor(), (rng.next() * 151.0).floor());
            let d = rng.next() * 300.0;
            let (h2, a2, _) = apply_damage(h, a, d);
            assert!((h2 + a2 - (h + a - d).max(0.0)).abs() < 5e-10, "{h}+{a} hit for {d} gives {h2}+{a2}");
            assert!(h2 >= 0.0 && a2 >= 0.0);
        }
        let (h, a, _) = apply_damage(50.0, 50.0, -20.0);
        assert_eq!((h, a), (50.0, 50.0), "negative damage heals nothing");
    }
}

mod fittings {
    use super::*;

    #[test]
    fn a_red_dot_is_quicker_into_the_sights_and_a_grip_slower() {
        let time = |dot: bool, grip: bool| gun_def(dot, grip).def.ads_time;
        assert_eq!(gun_def(false, false).def, BARE);
        assert!(time(true, false) < time(false, false) && time(false, true) > time(false, false));
    }

    #[test]
    fn a_grip_shrinks_the_spray_by_one_share_and_a_red_dot_leaves_it() {
        let spray = |dot: bool, grip: bool| spray_pattern(gun_def(dot, grip), 30);
        let bare = spray(false, false);
        assert_eq!(spray(true, false), bare);
        for (g, b) in spray(false, true).iter().zip(&bare) {
            assert!((g.0 - b.0 * GRIP.recoil).abs() < 1e-12 && (g.1 - b.1 * GRIP.recoil).abs() < 1e-12, "{g:?} {b:?}");
        }
    }
}

mod player {
    use super::super::common::yard;
    use holdfast_sim::fmath::{cos, sin};
    use holdfast_sim::input::{packed, PlayerInput, FIRE};
    use holdfast_sim::movement::{Stance, TICK};
    use holdfast_sim::player::*;

    #[test]
    fn sends_a_shot_along_the_view_turned_by_its_offset() {
        let turned = |yaw: f64, pitch: f64, (x, y): (f64, f64)| {
            let (up, round) = (pitch + y, yaw - x);
            [-sin(round) * cos(up), sin(up), -cos(round) * cos(up)]
        };
        for (yaw, pitch, x, y) in
            [(0.0, 0.0, 0.0, 0.0), (1.3, 0.0, 0.01, 0.0), (-7.0, 0.0, 0.0, 0.005), (0.4, 1.2, 0.0, 0.0)]
        {
            let (a, b) = (shot_direction(yaw, pitch, (x, y)), turned(yaw, pitch, (x, y)));
            assert!((0..3).all(|i| (a[i] - b[i]).abs() < 1e-15), "{a:?} against {b:?}");
        }
        let d = shot_direction(0.0, 0.0, (0.0, 0.0));
        assert_eq!(d, [-0.0, 0.0, -1.0], "yaw 0 looks down -z");
    }

    #[test]
    fn a_hit_takes_plates_then_health_and_kills_at_zero() {
        let p = Player { armor: 50.0, ..player_spawn(1.0, 0.0, 0.0, 0.0, false) };
        for (dmg, armor, health, dead) in
            [(30.0, 20.0, 100.0, false), (149.0, 0.0, 1.0, false), (150.0, 0.0, 0.0, true)]
        {
            let mut q = p;
            assert!(apply_hit(&mut q, dmg));
            assert_eq!((q.armor, q.health, q.dead), (armor, health, dead), "hit for {dmg}");
        }
    }

    #[test]
    fn a_dead_player_does_not_move_under_input_or_shoot() {
        let w = yard();
        let p = Player { dead: true, ..player_spawn(1.0, 0.0, 0.1, 9.0, false) };
        let mut q = p;
        q.must_release = false;
        let mut out = PlayerTick::default();
        player_step(
            &mut q,
            &packed(&PlayerInput {
                tick: 0,
                buttons: FIRE,
                stance: Stance::Stand,
                forward: 1.0,
                right: 0.0,
                yaw: 0.0,
                pitch: 0.0,
            }),
            &Match { world: &w, seed: 1 },
            &mut out,
        );
        assert_eq!(out.gun.count, 0);
        assert_eq!(q.gun, p.gun);
        assert_eq!(q.mv.vz, 0.0);
    }

    #[test]
    fn aim_eases_in_as_fast_by_the_tick_as_by_the_frame() {
        let ms = |v: f64| (v * 10.0).round() / 10.0;
        let time = holdfast_sim::weapons::gun_def(false, false).def.ads_time;
        let eased = |dt: f64, share: f64| {
            let (mut a, mut n) = (0.0, 0.0);
            while a < share {
                a = ease_aim(a, true, dt, time);
                n += 1.0
            }
            ms(n * dt * 1000.0)
        };
        let rows: Vec<[f64; 4]> = [0.5, 0.9, 0.95, 0.99]
            .iter()
            .map(|&s| [s, eased(1.0 / 60.0, s), eased(1.0 / 144.0, s), eased(TICK, s)])
            .collect();
        assert_eq!(
            rows,
            vec![
                [0.5, 66.7, 62.5, 62.5],
                [0.9, 200.0, 201.4, 203.1],
                [0.95, 266.7, 263.9, 265.6],
                [0.99, 400.0, 402.8, 406.3]
            ]
        );
    }
}
