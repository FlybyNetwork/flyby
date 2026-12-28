use holdfast_sim::input::*;
use holdfast_sim::movement::Stance;
use holdfast_sim::rng::Rng;

#[test]
fn rng_is_mulberry32() {
    let mut r = Rng::new(1);
    let a = [r.next(), r.next(), r.next()];
    assert_eq!(a, [0.6270739405881613, 0.002735721180215478, 0.5274470399599522]);
    let mut r = Rng::new(9);
    let v = r.range(-2.0, 3.0);
    assert!((-2.0..3.0).contains(&v));
}

#[test]
fn input_packs_to_15_bytes_and_back() {
    let i = PlayerInput {
        tick: 123456,
        buttons: FIRE | ADS | RELOAD,
        stance: Stance::Crouch,
        forward: 1.0,
        right: -0.5,
        yaw: 1.25,
        pitch: -0.4,
    };
    let mut b = [0u8; INPUT_BYTES];
    pack(&i, &mut b);
    let o = unpack(&b).unwrap();
    assert_eq!((o.tick, o.buttons, o.stance, o.forward), (123456, FIRE | ADS | RELOAD, Stance::Crouch, 1.0));
    assert_eq!(o.right, -63.0 / 127.0);
    assert!((o.yaw - 1.25).abs() <= core::f64::consts::PI / 65536.0 && (o.pitch + 0.4).abs() <= 1e-4);
    let mut again = [0u8; INPUT_BYTES];
    pack(&o, &mut again);
    assert_eq!(b, again, "a packed input packs to the same bytes after a round trip");
    let far = PlayerInput { yaw: 1.25 + 2.0 * core::f64::consts::PI * 1000.0, ..i };
    pack(&far, &mut again);
    assert_eq!(b, again);
    for stance in 2..=255 {
        b[STANCE_AT] = stance;
        assert!(unpack(&b).is_none(), "stance byte {stance}");
    }
}

#[test]
fn input_keeps_analogue_sticks_to_1_127_and_every_button() {
    let i = unpack(&packed(&PlayerInput {
        tick: 9,
        buttons: 511,
        stance: Stance::Crouch,
        forward: 0.5,
        right: -0.25,
        yaw: 0.0,
        pitch: 0.0,
    }))
    .unwrap();
    assert_eq!((i.forward, i.right), (64.0 / 127.0, -32.0 / 127.0));
    assert_eq!(i.buttons, 511);
    for b in [JUMP, MANTLE, SPRINT, WALK, FIRE, RELOAD, ADS] {
        assert!(i.held(b) && unpack(&packed(&PlayerInput { buttons: b, ..i })).unwrap().buttons == b, "button {b}");
    }
}

#[test]
fn shot_seeds_differ_between_players_and_shots_and_repeat_for_the_same_pair() {
    use holdfast_sim::gun::shot_seed;
    let draw = |player: f64, shot: f64| Rng::new(shot_seed(77, player, shot)).next();
    assert_eq!(draw(3.0, 5.0), draw(3.0, 5.0));
    assert_ne!(draw(3.0, 5.0), draw(4.0, 5.0), "two players with the same gun and shot count draw the same spread");
    assert_ne!(draw(3.0, 5.0), draw(3.0, 6.0));
    let mut all: Vec<u64> = (0..40).flat_map(|p| (0..40).map(move |n| draw(p as f64, n as f64).to_bits())).collect();
    all.sort_unstable();
    all.dedup();
    assert_eq!(all.len(), 1600, "40 players by 40 shots give 1600 different draws");
}

#[test]
fn pow_follows_javascript_where_c_does_not() {
    use holdfast_sim::pow::pow;
    for (x, y) in [
        (1.0, f64::NAN),
        (1.0, f64::INFINITY),
        (1.0, f64::NEG_INFINITY),
        (-1.0, f64::INFINITY),
        (-1.0, f64::NEG_INFINITY),
        (2.0, f64::NAN),
    ] {
        assert!(pow(x, y).is_nan(), "pow({x}, {y}) = {}, JavaScript gives NaN", pow(x, y));
    }
    assert_eq!(
        (pow(f64::NAN, 0.0), pow(1.0, 3.5), pow(-1.0, 2.0), pow(0.5, f64::INFINITY), pow(2.0, f64::NEG_INFINITY)),
        (1.0, 1.0, 1.0, 0.0, 0.0)
    );
}

#[test]
fn round_matches_javascript() {
    for (x, want) in [
        (0.5, 1.0),
        (-0.5, -0.0),
        (1.5, 2.0),
        (-1.5, -1.0),
        (2.4999999999999996, 2.0),
        (0.49999999999999994, 0.0),
        (-0.2, -0.0),
        (4503599627370497.0, 4503599627370497.0),
    ] {
        let got = jround(x);
        assert!(got == want && got.is_sign_negative() == want.is_sign_negative(), "round({x}) = {got}, want {want}");
    }
    assert_eq!(to_int32(4294967296.0 + 5.0), 5);
    assert_eq!(to_int32(-1.0), -1);
}

mod gun {
    use holdfast_sim::accuracy::GunMotion;

    use holdfast_sim::gun::*;
    use holdfast_sim::movement::Stance;
    use holdfast_sim::rng::Rng;
    use holdfast_sim::weapons::BARE;

    #[test]
    fn the_spare_magazines_never_run_out_and_a_stored_gun_is_whole() {
        let mut g = gun_spawn(true, true);
        let m = GunMotion {
            stance: Stance::Stand,
            airborne: false,
            speed: 0.0,
            vertical_speed: 0.0,
            ads: 0.0,
            one_handed: false,
        };
        let (mut rng, mut t, mut fired) = (Rng::new(1), GunTick::default(), 0);
        for _ in 0..64 * 60 {
            let empty = g.ammo == 0.0;
            gun_step(&mut g, 1.0 / 64.0, true, empty, true, true, &m, &mut rng, &mut t);
            fired += t.count;
        }
        let magazine = BARE.mag * 60.0 / BARE.rpm + BARE.reload_empty;
        assert!(fired as f64 >= (60.0 / magazine).floor() * BARE.mag, "{fired} rounds in a minute held");
        let mut a = [0.0; GUN_LEN];
        store_gun(&g, &mut a);
        assert!(a.iter().all(|v| v.is_finite()), "the stored gun has nothing infinite");
        assert_eq!(load_gun(&a), g);
    }
}

mod player {
    use super::super::common::yard;
    use holdfast_sim::input::{packed, PlayerInput, FIRE, JUMP};
    use holdfast_sim::movement::{spawn, Stance, TICK};
    use holdfast_sim::player::*;
    use holdfast_sim::weapons::BARE;

    #[test]
    fn a_non_finite_hit_is_refused_and_changes_nothing() {
        let mut p = player_spawn(1.0, 0.0, 0.0, 0.0, false);
        let before = format!("{p:?}");
        for d in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert!(!apply_hit(&mut p, d));
        }
        assert_eq!(format!("{p:?}"), before);
        assert!(apply_hit(&mut p, 40.0) && (p.armor, p.health) == (0.0, 60.0));
    }

    fn idle(yaw: f64, buttons: u32) -> PlayerInput {
        PlayerInput { tick: 0, buttons, stance: Stance::Stand, forward: 0.0, right: 0.0, yaw, pitch: 0.0 }
    }

    #[test]
    fn look_glides_a_stored_view_in() {
        let (low, glide, (down, up)) = (holdfast_sim::movement::LOW_EYE, 3.0 * TICK, (-0.3, 0.6));
        assert_eq!(look(1.4, low, 1.4), 1.4 - glide);
        assert_eq!(look(1.4, low, core::f64::consts::FRAC_PI_2), 1.4 - glide, "sending farther out moves it no less");
        assert_eq!(look(-1.5, low, -1.5), -1.5 + glide);
        assert_eq!(look(1.4, low, 1.0), 1.0, "a sent pitch inside the glide is taken");
        assert_eq!(look(0.2, low, 1.4), up, "inside the limits, held to them");
        assert!((look(0.2, low, -1.4) - down).abs() < 1e-12);
        assert_eq!(look(0.2, low + 0.31, 1.4), 1.4, "above the band, as sent");
    }

    #[test]
    fn a_dead_player_loses_no_armour() {
        let mut p = player_spawn(3.0, 0.0, 0.0, 0.0, false);
        p.armor = 100.0;
        apply_hit(&mut p, 250.0);
        assert!(p.dead && p.health == 0.0 && p.armor == 0.0);
        p.armor = 40.0;
        apply_hit(&mut p, 30.0);
        assert_eq!(p.armor, 40.0);
    }

    #[test]
    fn a_fall_from_any_height_costs_nothing() {
        let w = yard();
        let m = Match { world: &w, seed: 1 };
        let mut p = player_spawn(3.0, 0.0, 30.0, 30.0, false);
        p.armor = 60.0;
        for _ in 0..300 {
            player_step(&mut p, &packed(&idle(0.0, 0)), &m, &mut PlayerTick::default());
        }
        assert!(p.mv.grounded);
        assert_eq!((p.health, p.armor), (100.0, 60.0));
    }

    #[test]
    fn a_new_life_does_not_repeat_the_first_shots() {
        let w = yard();
        let m = Match { world: &w, seed: 0x5eed };
        let first = |p: &mut Player| {
            let mut t = PlayerTick::default();
            for _ in 0..20 {
                player_step(p, &packed(&idle(0.0, 0)), &m, &mut t);
            }
            player_step(p, &packed(&idle(0.0, FIRE)), &m, &mut t);
            assert_eq!(t.gun.count, 1);
            t.gun.shots[0]
        };
        let spawn = || player_spawn(5.0, 0.0, 0.1, 9.0, false);
        let mut p = spawn();
        let a = first(&mut p);
        p = Player { life_shots: p.life_shots, ..spawn() };
        assert_ne!(a, first(&mut p), "a new life draws new spread");
        assert_eq!((p.gun.shots, p.life_shots), (1.0, 2.0));
        assert_eq!(first(&mut spawn()), a);
    }

    #[test]
    fn a_trigger_held_through_a_spawn_must_be_released_first() {
        use holdfast_sim::input::SINGLE_FIRST;
        let w = yard();
        let m = Match { world: &w, seed: 1 };
        for mode in [0, SINGLE_FIRST] {
            let mut p = player_spawn(1.0, 0.0, 0.1, 9.0, false);
            let shots = [true, true, true, false, true].map(|fire| {
                let mut t = PlayerTick::default();
                player_step(&mut p, &packed(&idle(0.0, mode | if fire { FIRE } else { 0 })), &m, &mut t);
                t.gun.count > 0
            });
            assert_eq!(shots, [false, false, false, false, true]);
        }
    }

    #[test]
    fn a_far_turned_yaw_and_a_pitch_past_the_limit_are_taken_in_range() {
        use core::f64::consts::{PI, TAU};
        let w = yard();
        let m = Match { world: &w, seed: 1 };
        let far = 1.0 + 4e6 * TAU;
        assert!(holdfast_sim::fmath::sin(far).is_nan(), "the sine gives up this far out");
        let (mut p, mut t) = (player_spawn(1.0, 0.0, 0.1, 9.0, false), PlayerTick::default());
        for k in 0..30 {
            let fire = if k == 29 { FIRE } else { 0 };
            player_step(&mut p, &packed(&PlayerInput { forward: 1.0, pitch: 1e9, ..idle(far, fire) }), &m, &mut t);
        }
        assert!(p.mv.x.is_finite() && t.eye[0].is_finite() && t.gun.count == 1);
        assert!(t.dirs[0].iter().all(|v| v.is_finite()) && (p.yaw - 1.0).abs() <= PI / 65536.0, "yaw {}", p.yaw);
        assert_eq!(p.pitch, PITCH_LIMIT);
    }

    #[test]
    fn breath_runs_to_its_end_hurts_nobody_and_comes_back_on_land() {
        use holdfast_sim::movement::{Bx, World, SWIM_DEPTH};
        let w = World {
            boxes: vec![Bx { min: [100.0, -10.0, -50.0], max: [200.0, 1.0, 50.0] }],
            floor: -10.0,
            sea: Some(0.0),
            ..Default::default()
        };
        let m = Match { world: &w, seed: 1 };
        let (mut p, still) = (player_spawn(1.0, 0.0, -SWIM_DEPTH, 0.0, false), packed(&idle(0.0, 0)));
        let down = packed(&PlayerInput { stance: Stance::Crouch, ..idle(0.0, 0) });
        p.armor = 60.0;
        let mut under = 0.0;
        for _ in 0..BREATH as u32 + 400 {
            player_step(&mut p, &down, &m, &mut PlayerTick::default());
            if p.mv.y + p.mv.eye < 0.0 {
                under += 1.0
            }
            let count_ok =
                if under <= BREATH { p.breath == under } else { (BREATH..BREATH + 32.0).contains(&p.breath) };
            assert!(count_ok, "breath {} after {under} ticks under", p.breath);
        }
        assert!(under > BREATH + 300.0);
        assert_eq!((p.health, p.armor, p.dead), (100.0, 60.0, false));
        p.armor = 0.0;
        let mut block = [0.0; PLAYER_LEN];
        store_player(&p, &mut block);
        for (count, ok) in [
            (BREATH, true),
            (BREATH + 31.0, true),
            (BREATH + 32.0, false),
            (-1.0, false),
            (0.5, false),
            (f64::NAN, false),
        ] {
            block[BREATH_AT] = count;
            assert_eq!(sound(&block), ok, "a count of {count}");
        }
        p.mv = spawn(150.0, 1.0, 0.0);
        p.breath = BREATH;
        for _ in 0..8 {
            player_step(&mut p, &still, &m, &mut PlayerTick::default());
        }
        assert_eq!(p.breath, BREATH - 8.0 * BREATH_BACK);
        for _ in 0..400 {
            player_step(&mut p, &still, &m, &mut PlayerTick::default());
        }
        assert_eq!(p.breath, 0.0);
    }

    fn deep() -> holdfast_sim::movement::World {
        holdfast_sim::movement::World { floor: -10.0, sea: Some(0.0), ..Default::default() }
    }
    fn swimmer() -> Player {
        player_spawn(1.0, 0.0, -holdfast_sim::movement::SWIM_DEPTH, 0.0, false)
    }
    fn surfaces(mut p: Player, input: &[u8], m: &Match) -> u32 {
        let float = holdfast_sim::movement::float_at(m.world);
        (1..640)
            .find(|_| {
                player_step(&mut p, input, m, &mut PlayerTick::default());
                p.mv.y == float
            })
            .expect("never came up")
    }

    #[test]
    fn on_the_surface_no_breath_is_spent_however_long_a_swimmer_floats_or_swims() {
        let w = deep();
        let m = Match { world: &w, seed: 1 };
        let mut p = swimmer();
        for k in 0..(3.0 * BREATH) as u32 {
            let input = packed(&PlayerInput { forward: if k % 200 < 100 { 1.0 } else { 0.0 }, ..idle(0.0, 0) });
            player_step(&mut p, &input, &m, &mut PlayerTick::default());
            assert!(
                p.mv.y + p.mv.eye > 0.0 && p.breath == 0.0,
                "tick {k}: head {} breath {}",
                p.mv.y + p.mv.eye,
                p.breath
            );
        }
        assert_eq!(p.health, 100.0);
    }

    #[test]
    fn a_held_crouch_dives_breath_counts_only_while_the_head_is_under_a_jump_rises_faster_than_floating_and_breath_comes_back_on_top(
    ) {
        use holdfast_sim::movement::float_at;
        let w = deep();
        let m = Match { world: &w, seed: 1 };
        let (mut p, down) = (swimmer(), packed(&PlayerInput { stance: Stance::Crouch, ..idle(0.0, 0) }));
        let mut under = 0.0;
        for k in 0..128 {
            player_step(&mut p, &down, &m, &mut PlayerTick::default());
            if p.mv.y + p.mv.eye < 0.0 {
                under += 1.0
            }
            assert!(
                p.breath == under && p.mv.vy <= 0.0,
                "tick {k}: breath {} after {under} ticks under, vy {}",
                p.breath,
                p.mv.vy
            );
        }
        assert!(p.mv.y < float_at(&w) - 3.0 && p.mv.y > w.floor, "two seconds down reached {}", p.mv.y);
        let (float, jump) = (surfaces(p, &packed(&idle(0.0, 0)), &m), surfaces(p, &packed(&idle(0.0, JUMP)), &m));
        assert!(jump < float, "jump {jump} ticks, floating {float}");
        let mut q = p;
        for _ in 0..jump {
            player_step(&mut q, &packed(&idle(0.0, JUMP)), &m, &mut PlayerTick::default());
        }
        assert!(q.mv.y == float_at(&w) && q.mv.y + q.mv.eye > 0.0);
        let held = q.breath;
        assert!(held > p.breath && held < p.breath + jump as f64, "{} then {held}", p.breath);
        for _ in 0..4 {
            player_step(&mut q, &packed(&idle(0.0, JUMP)), &m, &mut PlayerTick::default());
        }
        assert_eq!((q.breath, q.mv.y), (held - 4.0 * BREATH_BACK, float_at(&w)));
    }

    #[test]
    fn a_diver_floats_up_once_its_page_is_hidden() {
        use holdfast_sim::input::IDLE;
        let w = deep();
        let m = Match { world: &w, seed: 1 };
        let crouched = |b: u32| packed(&PlayerInput { stance: Stance::Crouch, ..idle(0.0, b) });
        let mut p = swimmer();
        for _ in 0..64 {
            player_step(&mut p, &crouched(0), &m, &mut PlayerTick::default());
        }
        let deep_at = p.mv.y;
        for _ in 0..64 {
            player_step(&mut p, &crouched(IDLE), &m, &mut PlayerTick::default());
        }
        assert!(p.mv.vy > 0.0 && p.mv.y > deep_at, "idle at {deep_at}, now {} going {}", p.mv.y, p.mv.vy);
    }

    #[test]
    fn a_diver_on_the_bed_keeps_its_gun_down_fires_nothing_reloads_nothing_and_swims_at_the_surfaces_speed() {
        use holdfast_sim::input::ADS;
        let w = holdfast_sim::movement::World { floor: -4.0, ..deep() };
        let m = Match { world: &w, seed: 1 };
        let mut p = swimmer();
        let rounds = p.gun.ammo;
        let mut on_bed = 0;
        for k in 0..256 {
            let input = packed(&PlayerInput {
                stance: Stance::Crouch,
                forward: 1.0,
                ..idle(0.0, if k % 2 == 0 { FIRE | ADS } else { ADS })
            });
            player_step(&mut p, &input, &m, &mut PlayerTick::default());
            if p.mv.y == w.floor {
                on_bed += 1
            }
            assert!(p.lowered > 0.0 || k < 2, "tick {k}: the gun came up at {}", p.mv.y);
            assert_eq!(p.ads, 0.0, "tick {k}");
        }
        assert!(
            on_bed > 64 && p.lowered == 1.0 && p.gun.ammo == rounds && p.life_shots == 0.0,
            "on the bed {on_bed} ticks, lowered {}, shots {}",
            p.lowered,
            p.life_shots
        );
        p.gun.ammo = 0.0;
        let reload = packed(&PlayerInput { stance: Stance::Crouch, ..idle(0.0, holdfast_sim::input::RELOAD | FIRE) });
        for k in 0..256 {
            let mut t = PlayerTick::default();
            player_step(&mut p, &reload, &m, &mut t);
            assert!(!t.gun.started_reload && p.gun.reloading == 0.0, "tick {k}: a reload started in the water");
        }
        assert!(
            p.mv.y == w.floor && p.mv.y + p.mv.eye < 0.0 && p.gun.ammo == 0.0,
            "on the bed at {}, {} rounds",
            p.mv.y,
            p.gun.ammo
        );
        let speed = |stance: Stance| {
            let mut q = swimmer();
            for _ in 0..192 {
                player_step(
                    &mut q,
                    &packed(&PlayerInput { stance, forward: 1.0, ..idle(0.0, 0) }),
                    &Match { world: &deep(), seed: 1 },
                    &mut PlayerTick::default(),
                );
            }
            q.mv.vx.hypot(q.mv.vz)
        };
        assert_eq!(speed(Stance::Crouch), speed(Stance::Stand));
    }

    #[test]
    fn a_reload_under_way_stops_on_the_tick_the_body_starts_swimming_with_no_magazine_swapped_and_no_round_lost() {
        use holdfast_sim::input::RELOAD;
        use holdfast_sim::movement::swimming;
        let w = holdfast_sim::movement::World { floor: -10.0, sea: Some(0.0), ..Default::default() };
        let m = Match { world: &w, seed: 1 };
        let mut p = player_spawn(1.0, 0.0, 0.0, 0.0, false);
        p.mv.grounded = false;
        p.mv.y = 1.5;
        p.gun.ammo = 3.0;
        let mut t = PlayerTick::default();
        player_step(&mut p, &packed(&idle(0.0, RELOAD)), &m, &mut t);
        assert!(t.gun.started_reload && p.gun.reloading > 0.0 && !swimming(&w, &p.mv), "the reload starts in the air");
        let mut entered = None;
        for k in 0..128 {
            let was = p.gun.reloading;
            let mut t = PlayerTick::default();
            player_step(&mut p, &packed(&idle(0.0, 0)), &m, &mut t);
            assert!(!t.gun.finished_reload, "tick {k}: the reload finished");
            if swimming(&w, &p.mv) {
                entered.get_or_insert(k);
                assert_eq!(p.gun.reloading, 0.0, "tick {k}: still reloading in the water")
            } else {
                assert!(p.gun.reloading < was, "tick {k}: the reload stopped before the water")
            }
        }
        assert!(entered.is_some(), "never reached the water");
        assert_eq!(p.gun.ammo, 3.0);
    }

    #[test]
    fn reload_held_out_of_the_water_starts_on_the_first_dry_tick() {
        use holdfast_sim::input::RELOAD;
        use holdfast_sim::movement::World;
        let (dry, wet) = (World { floor: 0.0, sea: None, ..Default::default() }, deep());
        let mut p = swimmer();
        p.gun.ammo = 2.0;
        let r = packed(&idle(0.0, RELOAD));
        for k in 0..64 {
            let mut t = PlayerTick::default();
            player_step(&mut p, &r, &Match { world: &wet, seed: 1 }, &mut t);
            assert!(!t.gun.started_reload && p.gun.reloading == 0.0 && p.gun.ammo == 2.0, "tick {k}");
        }
        p.mv = spawn(0.0, 0.0, 0.0);
        let mut t = PlayerTick::default();
        player_step(&mut p, &r, &Match { world: &dry, seed: 1 }, &mut t);
        assert!(t.gun.started_reload && p.gun.reloading > 0.0 && p.gun.ammo == 2.0);
    }

    #[test]
    fn the_aim_eases_onto_exactly_aimed_and_exactly_down_and_never_snaps_away_from_where_it_eases() {
        use holdfast_sim::player::{ease_aim, AIM_SETTLED};
        let (dt, time) = (1.0 / 60.0, 0.2);
        let (mut up, mut down, mut k) = (0.0, 1.0, 0);
        while up != 1.0 || down != 0.0 {
            k += 1;
            assert!(k < 200, "after {k} ticks: up {up}, down {down}");
            up = ease_aim(up, true, dt, time);
            down = ease_aim(down, false, dt, time);
        }
        assert!(k > 30, "settled in {k} ticks, not the ease");
        assert!(ease_aim(1.0, false, 1e-9, time) < 1.0 && ease_aim(0.0, true, 1e-9, time) > 0.0);
        assert_eq!(
            (ease_aim(AIM_SETTLED * 1.01, false, dt, time), ease_aim(1.0 - AIM_SETTLED * 1.01, true, dt, time)),
            (0.0, 1.0)
        );
    }

    #[test]
    fn players_share_nothing() {
        fn plain_data<T: Copy + 'static>() {}
        plain_data::<Player>();
        let w = yard();
        let m = Match { world: &w, seed: 1 };
        let (mut a, mut t) = (player_spawn(1.0, 0.0, 0.1, 9.0, true), PlayerTick::default());
        let mut b = a;
        b.id = 2.0;
        for _ in 0..64 {
            player_step(&mut b, &packed(&idle(0.3, FIRE)), &m, &mut t);
        }
        assert!(a.gun.dot && a.gun.ammo == BARE.mag && a.mv.x == 0.0, "stepping a copy leaves the original alone");
        player_step(&mut a, &packed(&idle(0.0, 0)), &m, &mut t);
        a.breath = 7.0;
        let mut block = [7.0; PLAYER_LEN];
        store_player(&a, &mut block);
        assert_eq!(block[VERSION_AT], LAYOUT_VERSION as f64, "the block carries its layout version");
        let back = load_player(&block);
        assert_eq!(
            (
                back.gun,
                back.id,
                back.life_shots,
                back.must_release,
                back.lowered,
                back.queued,
                back.sprint_wait,
                back.breath
            ),
            (a.gun, a.id, a.life_shots, a.must_release, a.lowered, a.queued, a.sprint_wait, a.breath)
        );
    }
}

mod ballistics {
    use holdfast_sim::ballistics::*;
    use holdfast_sim::movement::{Bx, World};

    fn flat(boxes: Vec<Bx>) -> World {
        World { boxes, floor: 0.0, terrain: None, ..Default::default() }
    }

    #[test]
    fn lands_at_once_inside_the_instant_stretch_and_flies_past_it() {
        let w = flat(vec![
            Bx { min: [-1.0, 0.0, -21.0], max: [1.0, 3.0, -20.0] },
            Bx { min: [-1.0, 0.0, -101.0], max: [1.0, 3.0, -100.0] },
        ]);
        let mut b = shoot(0.0, 1.5, 0.0, 0.0, 0.0, -1.0, ROUND);
        let h = advance(&mut b, 1.0 / 64.0, &w).unwrap();
        assert_eq!((h.box_, h.z, h.time, h.nz), (0, -20.0, 0.0, 1.0));
        let w = flat(vec![w.boxes[1]]);
        let mut b = shoot(0.0, 1.5, 0.0, 0.0, 0.0, -1.0, ROUND);
        let mut ticks = 0;
        let h = loop {
            ticks += 1;
            if let Some(h) = advance(&mut b, 1.0 / 64.0, &w) {
                break h;
            }
        };
        assert!(ticks > 1 && h.time > 0.0 && h.box_ == 0 && h.y < 1.5, "flew {ticks} ticks, dropping on the way");
    }
}

mod world {
    use holdfast_sim::world::*;

    #[test]
    fn the_test_world_is_built_in_the_fixed_order() {
        let w = build_world(test_world_spec());
        let kit_boxes: usize = town().iter().map(|p| KIT[p.piece].len()).sum();
        assert_eq!(w.boxes.len(), YARD.len() + kit_boxes);
        assert_eq!(w.boxes[6].min[0], -0.20000000298023224 + 6.2, "the yard's thin wall, its half width through f32");
        assert!(w.boxes.iter().all(|b| (0..3).all(|k| b.min[k] < b.max[k])));
    }
}

mod world_hash {
    use holdfast_sim::movement::{Bx, World};
    use holdfast_sim::terrain::test_hills;
    use holdfast_sim::world::world_hash;

    #[test]
    fn the_world_hash_holds_the_terrains_stream() {
        let w = |t: holdfast_sim::terrain::TerrainSpec| {
            world_hash(&World { boxes: vec![], floor: 0.0, terrain: Some(t), ..Default::default() })
        };
        let base = w(test_hills());
        let mut none = test_hills();
        none.stream = None;
        assert_ne!(w(none), base, "dropping the stream left the world hash as it was");
        let edits: [(&str, fn(&mut holdfast_sim::terrain::Stream)); 5] = [
            ("x", |s| s.x += 1.0),
            ("wander", |s| s.wander += 1.0),
            ("wavelength", |s| s.wavelength += 1.0),
            ("width", |s| s.width += 0.1),
            ("depth", |s| s.depth += 0.1),
        ];
        for (name, edit) in edits {
            let mut t = test_hills();
            edit(t.stream.as_mut().unwrap());
            assert_ne!(w(t), base, "changing the stream's {name} left the world hash as it was");
        }
    }

    #[test]
    fn the_world_hash_covers_boxes_in_order_the_floor_and_the_terrain() {
        let bx = |x: f64| Bx { min: [x, 0.0, 0.0], max: [x + 1.0, 1.0, 1.0] };
        let w = |boxes: Vec<Bx>, floor: f64, hills: bool| World {
            boxes,
            floor,
            terrain: if hills { Some(test_hills()) } else { None },
            ..Default::default()
        };
        let base = world_hash(&w(vec![bx(0.0), bx(2.0)], 0.0, true));
        assert_eq!(world_hash(&w(vec![bx(0.0), bx(2.0)], 0.0, true)), base);
        let mut fewer = test_hills();
        fewer.hills.pop();
        for other in [
            w(vec![bx(2.0), bx(0.0)], 0.0, true),
            w(vec![bx(0.0), bx(2.5)], 0.0, true),
            w(vec![bx(0.0), bx(2.0)], 0.5, true),
            w(vec![bx(0.0), bx(2.0)], 0.0, false),
            World { boxes: vec![bx(0.0), bx(2.0)], floor: 0.0, terrain: Some(fewer), ..Default::default() },
        ] {
            assert_ne!(world_hash(&other), base);
        }
    }
}

#[test]
fn wrap_yaw_lands_in_range_and_is_unchanged_when_wrapped_again_for_every_finite_yaw() {
    use core::f64::consts::PI;
    use holdfast_sim::player::wrap_yaw;
    let mut ys = vec![
        0.0,
        1.0,
        16383.40568847077,
        -1256640.2030285709,
        3.0 * PI,
        -3.0 * PI,
        f64::MAX,
        -f64::MAX,
        2f64.powi(53) + 2.0,
        -(2f64.powi(60)),
        PI,
        -PI - 1e-15,
    ];
    for k in 0..=300 {
        for m in [1.0, 1.7, 3.3, 7.9] {
            let v = m * 10f64.powi(k);
            ys.push(v);
            ys.push(-v);
        }
    }
    let bad: Vec<(f64, f64)> = ys
        .iter()
        .map(|&y| (y, wrap_yaw(y)))
        .filter(|&(_, w)| !(-PI..PI).contains(&w) || wrap_yaw(w).to_bits() != w.to_bits())
        .collect();
    assert!(bad.is_empty(), "{} yaws wrap out of range or move when wrapped again, first {:?}", bad.len(), bad.first());
}
