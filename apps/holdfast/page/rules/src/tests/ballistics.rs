use holdfast_sim::accuracy::GunMotion;
use holdfast_sim::ballistics::*;
use holdfast_sim::gun::{gun_spawn, gun_step, GunData, GunTick};
use holdfast_sim::movement::{Bx, Stance, World, TICK};
use holdfast_sim::rng::Rng;
use holdfast_sim::weapons::*;

fn wall(z: f64, thick: f64) -> Bx {
    Bx { min: [-5.0, 0.0, z - thick], max: [5.0, 5.0, z] }
}
fn fly(boxes: Vec<Bx>, dy: f64) -> (Option<Hit>, usize) {
    let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
    let mut b = shoot(0.0, 1.6, 0.0, 0.0, dy, -1.0, ROUND);
    for ticks in 1..400 {
        let hit = advance(&mut b, TICK, &w);
        if hit.is_some() || b.age > BULLET_LIFE {
            return (hit, ticks);
        }
    }
    (None, 400)
}
fn rifle_at(z: f64) -> Hit {
    fly(vec![wall(z, 0.2)], 0.0).0.unwrap_or_else(|| panic!("nothing struck at {z}"))
}

mod bullets {
    use super::*;

    #[test]
    fn stop_at_a_hill_of_the_formula_between_the_ends_of_one_step() {
        use holdfast_sim::terrain::{terrain_height, test_hills};
        let land = test_hills();
        let k = land.hills.iter().fold(&land.hills[0], |a, b| if b.height > a.height { b } else { a });
        let k = (k.x, k.z);
        let top =
            (0..=500).map(|i| terrain_height(&land, k.0 - 25.0 + f64::from(i) * 0.1, k.1)).fold(f64::MIN, f64::max);
        let y = top - 0.3;
        assert!(
            terrain_height(&land, k.0 - 25.0, k.1) < y && terrain_height(&land, k.0 + 25.0, k.1) < y,
            "the test needs both ends above the ground"
        );
        let w = World { boxes: Vec::new(), floor: 0.0, terrain: Some(land), ..Default::default() };
        let mut b = shoot(k.0 - 25.0, y, k.1, 1.0, 0.0, 0.0, ROUND);
        let hit = advance(&mut b, TICK, &w).expect("the hill stops it");
        assert!(hit.box_ == -1 && hit.x > k.0 - 25.0 && hit.x < k.0 + 25.0);
        let mut spec = ROUND;
        spec.instant = 400.0;
        let mut long = shoot(k.0 - 25.0, top - 1.0, k.1, 1.0, 0.0, 0.0, spec);
        assert!(advance(&mut long, TICK, &w).is_some_and(|h| h.box_ == -1 && h.x < k.0 + 25.0));
    }

    #[test]
    fn check_the_far_end_of_a_step_that_outruns_its_checks() {
        use holdfast_sim::terrain::{test_hills, Grid};
        let (nx, nz) = (3, 2001);
        let land = holdfast_sim::terrain::TerrainSpec {
            grid: Some(Grid::new(-2000.0, -3990.0, 2.0, nx, nz, vec![0.0; nx * nz])),
            ..test_hills()
        };
        let w = World { boxes: Vec::new(), floor: 0.0, terrain: Some(land), ..Default::default() };
        let mut spec = ROUND;
        spec.instant = 3900.0;
        let mut b = shoot(-1999.0, 1.9, 0.0, 0.0, -2.0 / 3900.0, -1.0, spec);
        let hit = advance(&mut b, TICK, &w).expect("the ground at the far end stops it");
        assert!(hit.box_ == -1 && hit.z < -3600.0, "struck at z {}", hit.z);
    }

    #[test]
    fn strike_ground_that_a_check_lands_on_exactly() {
        use holdfast_sim::terrain::{test_hills, Grid};
        let land = holdfast_sim::terrain::TerrainSpec {
            grid: Some(Grid::new(-600.0, -100.0, 5.0, 41, 41, vec![0.0; 41 * 41])),
            ..test_hills()
        };
        let w = World { boxes: Vec::new(), floor: 0.0, terrain: Some(land), ..Default::default() };
        for from in [4.0, 2.0, 6.0, 1.3] {
            let mut b = shoot(-500.5, from, 0.5, 0.0, -1.0, 0.0, ROUND);
            let hit =
                advance(&mut b, TICK, &w).unwrap_or_else(|| panic!("a shot down from {from} m went into the ground"));
            assert!(hit.box_ == -1 && hit.y.abs() < 1e-9, "from {from} m it struck at y {}", hit.y);
        }
    }

    #[test]
    fn stop_at_a_ridge_that_stands_between_the_ends_of_one_step() {
        use holdfast_sim::terrain::{test_hills, Grid};
        let (nx, nz) = (41, 41);
        let mut h = vec![0.0; nx * nz];
        for i in 0..nx {
            h[15 * nx + i] = 3.0
        }
        let land = holdfast_sim::terrain::TerrainSpec {
            grid: Some(Grid::new(-600.0, -100.0, 5.0, nx, nz, h)),
            ..test_hills()
        };
        let w = World { boxes: Vec::new(), floor: 0.0, terrain: Some(land), ..Default::default() };
        let mut b = shoot(-500.0, 1.6, 0.0, 0.0, 0.0, -1.0, ROUND);
        let hit = advance(&mut b, TICK, &w).expect("the ridge stops it");
        assert_eq!(hit.box_, -1);
        assert!(hit.z < -22.0 && hit.z > -23.5 && (hit.y - 1.6).abs() < 1e-9, "struck at z {} y {}", hit.z, hit.y);
        for y in [2.0, 2.5, 2.9, 2.999] {
            let mut skim = shoot(-500.0, y, 0.0, 0.0, 0.0, -1.0, ROUND);
            let hit =
                advance(&mut skim, TICK, &w).unwrap_or_else(|| panic!("a shot at {y} m went through the 3 m crest"));
            assert!(hit.z < -20.0 && hit.z >= -25.0 && hit.box_ == -1, "a shot at {y} m struck at z {}", hit.z);
        }
        let mut slant = shoot(-503.0, 2.9, 0.0, 0.31, 0.0, -1.0, ROUND);
        assert!(advance(&mut slant, TICK, &w).is_some_and(|h| h.box_ == -1 && h.z >= -25.0));
        let mut over = shoot(-500.0, 3.1, 0.0, 0.0, 0.0, -1.0, ROUND);
        assert!(advance(&mut over, TICK, &w).is_none());
    }

    #[test]
    fn land_at_once_inside_the_instant_stretch() {
        let (hit, ticks) = fly(vec![wall(-20.0, 0.2)], 0.0);
        let h = hit.expect("strikes the wall");
        assert_eq!(ticks, 1);
        assert!((h.distance - 20.0).abs() < 5e-4, "distance {}", h.distance);
        assert_eq!((h.time, h.nz), (0.0, 1.0));
    }

    #[test]
    fn take_their_flight_time_past_it() {
        let h = rifle_at(-130.0);
        let v = ROUND.speed;
        assert!(h.time > 80.0 / v && h.time < 1.1 * 80.0 / v, "time {}", h.time);
        assert!(h.distance > 129.9, "distance {}", h.distance);
    }

    #[test]
    fn fall_on_the_way_lower_at_200_m_than_at_60() {
        let (near, far) = (rifle_at(-60.0), rifle_at(-200.0));
        assert!(near.y > 1.59, "near {}", near.y);
        let fallen = 1.6 - far.y;
        let free = BULLET_GRAVITY * far.time * far.time;
        assert!(fallen > 0.3 * free && fallen < 0.7 * free, "fell {fallen} in {} s", far.time);
    }

    #[test]
    fn never_pass_through_a_thin_wall_however_fast() {
        for z in [-51.0, -77.7, -143.3, -260.0] {
            assert_eq!(fly(vec![wall(z, 0.02)], 0.0).0.map(|h| h.box_), Some(0), "a 2 cm wall at {z}");
        }
    }

    #[test]
    fn strike_the_nearer_of_two_boxes_and_the_ground_when_aimed_down() {
        assert_eq!(fly(vec![wall(-90.0, 0.2), wall(-40.0, 0.2)], 0.0).0.map(|h| h.box_), Some(1));
        let ground = fly(vec![], -0.1).0.expect("strikes the ground");
        assert_eq!(ground.box_, -1);
        assert!(ground.y.abs() < 5e-6, "ground y {}", ground.y);
    }
}

mod gun {
    use super::*;

    const STILL: GunMotion = GunMotion {
        stance: Stance::Stand,
        airborne: false,
        speed: 0.0,
        vertical_speed: 0.0,
        ads: 0.0,
        one_handed: false,
    };
    fn run(seconds: f64, trigger: impl Fn(f64) -> bool) -> (GunData, usize, usize) {
        let (mut g, mut rng, mut out) = (gun_spawn(false, false), Rng::new(1), GunTick::default());
        let (mut shots, mut reloads, mut t) = (0, 0, 0.0);
        while t < seconds {
            gun_step(&mut g, TICK, trigger(t), false, true, true, &STILL, &mut rng, &mut out);
            shots += out.count;
            if out.finished_reload {
                reloads += 1
            }
            t += TICK;
        }
        (g, shots, reloads)
    }
    fn pulsed(t: f64) -> bool {
        (t * 8.0).floor() as i64 % 2 == 0
    }

    #[test]
    fn fires_an_automatic_at_its_rate_while_held() {
        let shots = run(1.0, |_| true).1;
        assert!((11..=12).contains(&shots), "{shots} shots in a second");
    }

    #[test]
    fn empties_the_magazine_reloads_on_the_next_pull_and_is_full_again_after_the_reload_time() {
        let w = BARE;
        let (g, shots, reloads) = run(w.mag / 8.0 + w.reload_empty + 1.0, pulsed);
        assert_eq!(reloads, 1);
        assert!(shots as f64 > w.mag, "{shots} shots");
        assert!(g.ammo < w.mag);
    }

    #[test]
    fn does_not_fire_while_told_it_cannot() {
        let (mut g, mut rng, mut out) = (gun_spawn(false, false), Rng::new(1), GunTick::default());
        gun_step(&mut g, TICK, true, false, true, false, &STILL, &mut rng, &mut out);
        assert_eq!(out.count, 0);
    }
}
