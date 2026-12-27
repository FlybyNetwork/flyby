use holdfast_sim::ballistics::{trace_capsule, trace_world};
use holdfast_sim::movement::*;
use holdfast_sim::nav::{Nav, NAV};
use holdfast_sim::sense;
use holdfast_sim::world::world_hash;
use holdfast_sim::world::{build_world, test_world_spec};
use holdfast_sim::world_from_flat;

const IDLE: MoveInput = MoveInput {
    forward: 0.0,
    right: 0.0,
    yaw: 0.0,
    jump: false,
    mantle: false,
    sprint: false,
    walk: false,
    stance: Stance::Stand,
};
const PI: f64 = core::f64::consts::PI;

fn world(boxes: Vec<Bx>, sheer: Vec<usize>) -> World {
    World { boxes, floor: 0.0, terrain: None, sheer, ..Default::default() }
}

fn traverses(w: &World, from: [f64; 2], yaw: f64) -> (bool, MoveState) {
    let mut s = spawn(from[0], 0.0, from[1]);
    let mut any = false;
    for i in 0..150 {
        let go = (9..60).contains(&i);
        step(&mut s, &MoveInput { forward: 1.0, yaw, jump: go, mantle: go, ..IDLE }, w, TICK);
        any |= s.traverse.is_some();
    }
    (any, s)
}

fn yaw_to(dx: f64, dz: f64) -> f64 {
    if dx.abs() > dz.abs() {
        if dx > 0.0 {
            -PI / 2.0
        } else {
            PI / 2.0
        }
    } else if dz > 0.0 {
        PI - 1e-9
    } else {
        0.0
    }
}

fn climb_end(w: &World, from: [f64; 3], yaw: f64) -> Option<MoveState> {
    let mut s = spawn(from[0], from[1], from[2]);
    for i in 0..150 {
        let was = s.traverse.is_some();
        step(&mut s, &MoveInput { forward: 1.0, yaw, mantle: (9..60).contains(&i) && i % 2 == 0, ..IDLE }, w, TICK);
        if was && s.traverse.is_none() {
            return Some(s);
        }
    }
    None
}

fn climbs_end_on_their_places(w: &World, what: &str) -> usize {
    let nav = Nav::build(w, -6.0, 6.0, -6.0, 6.0, &NAV);
    let mut n = 0;
    for (a, ups) in nav.climbs.iter().enumerate() {
        for &m in ups {
            let (p, q) = (nav.places[a], nav.places[m as usize]);
            let end = climb_end(w, [p.x, p.y, p.z], yaw_to(q.x - p.x, q.z - p.z));
            assert!(
                end.is_some_and(|e| (e.y - q.y).abs() <= NAV.step),
                "{what}: the map climbs from {p:?} to {q:?}, movement ends at {end:?}"
            );
            n += 1;
        }
    }
    n
}

mod sheer {
    use super::*;

    #[test]
    fn a_sheer_box_is_climbed_from_no_side_where_a_plain_one_is_from_every_side() {
        for h in [1.0, 1.6] {
            let b = Bx { min: [-1.0, 0.0, -1.0], max: [1.0, h, 1.0] };
            for (from, yaw) in
                [([0.0, 2.5], 0.0), ([0.0, -2.5], PI - 1e-9), ([2.5, 0.0], PI / 2.0), ([-2.5, 0.0], -PI / 2.0)]
            {
                let (plain, _) = traverses(&world(vec![b], vec![]), from, yaw);
                assert!(plain, "a plain {h} m box is climbed from {from:?}");
                let (any, s) = traverses(&world(vec![b], vec![0]), from, yaw);
                assert!(!any, "a sheer {h} m box is climbed from {from:?}");
                assert!(
                    s.y < 0.5 && (s.x.abs() > 1.0 || s.z.abs() > 1.0),
                    "a sheer {h} m box stopped the body outside it from {from:?}: {s:?}"
                );
            }
        }
    }

    #[test]
    fn a_low_sheer_wall_is_not_vaulted_and_still_stops_a_body() {
        let wall = Bx { min: [-3.0, 0.0, -1.5], max: [3.0, 1.0, -1.0] };
        let (plain, s) = traverses(&world(vec![wall], vec![]), [0.0, 0.0], 0.0);
        assert!(plain && s.z < -1.5, "a plain 1 m wall is vaulted: {s:?}");
        let sheer = world(vec![wall], vec![0]);
        assert!(!traverses(&sheer, [0.0, 0.0], 0.0).0, "a sheer 1 m wall is vaulted");
        let mut s = spawn(0.0, 0.0, 0.0);
        for _ in 0..128 {
            step(&mut s, &MoveInput { forward: 1.0, mantle: true, ..IDLE }, &sheer, TICK)
        }
        assert!(s.z > -1.0 && s.y < 0.5, "walked through a sheer wall: {s:?}");
    }

    #[test]
    fn a_run_never_vaults_over_a_sheer_box_just_past_a_wall() {
        let wall = Bx { min: [-2.0, 0.0, -1.9], max: [2.0, 1.0, -1.0] };
        let post = Bx { min: [-0.2, 0.0, -2.02], max: [0.2, 1.0, -1.96] };
        let kinds = |w: &World, sprint: bool| {
            let mut s = spawn(0.0, 0.0, 2.0);
            let mut seen = Vec::new();
            for i in 0..150 {
                step(
                    &mut s,
                    &MoveInput {
                        forward: 1.0,
                        sprint,
                        walk: !sprint,
                        mantle: (20..80).contains(&i) && i % 2 == 0,
                        ..IDLE
                    },
                    w,
                    TICK,
                );
                if let Some(t) = s.traverse {
                    if seen.last() != Some(&TRAVERSALS[t.kind].over) {
                        seen.push(TRAVERSALS[t.kind].over)
                    }
                }
            }
            seen
        };
        assert_eq!(kinds(&world(vec![wall, post], vec![]), true), vec![true], "a run vaults the wall and a plain slat");
        assert_eq!(kinds(&world(vec![wall, post], vec![]), false), vec![false], "a walk climbs it");
        for sprint in [false, true] {
            assert!(
                !kinds(&world(vec![wall, post], vec![1]), sprint).contains(&true),
                "sprint {sprint}: vaulted onto the sheer post"
            );
        }
    }

    fn kinds_from(w: &World, from: [f64; 3], sprint: bool) -> Vec<bool> {
        let mut s = spawn(from[0], from[1], from[2]);
        let mut seen = Vec::new();
        for i in 0..150 {
            step(
                &mut s,
                &MoveInput { forward: 1.0, sprint, walk: !sprint, mantle: (20..80).contains(&i) && i % 2 == 0, ..IDLE },
                w,
                TICK,
            );
            if let Some(t) = s.traverse {
                if seen.last() != Some(&TRAVERSALS[t.kind].over) {
                    seen.push(TRAVERSALS[t.kind].over)
                }
            }
        }
        seen
    }

    #[test]
    fn a_vault_is_refused_by_a_sheer_stump_beside_its_line_that_its_footprint_meets() {
        let wall = Bx { min: [-2.0, 0.0, -1.9], max: [2.0, 1.0, -1.0] };
        for off in [0.0, 0.1, 0.2, 0.25, RADIUS + 0.05, RADIUS + 0.2] {
            let stump = Bx { min: [off, 0.0, -2.02], max: [off + 0.4, 0.6, -1.96] };
            let seen = kinds_from(&world(vec![wall, stump], vec![1]), [0.0, 0.0, 2.0], true);
            if off < RADIUS {
                assert!(
                    !seen.contains(&true),
                    "stump at x {off}: vaulted past a sheer stump the body's footprint meets"
                )
            } else {
                assert_eq!(
                    seen,
                    vec![true],
                    "stump at x {off}: a sheer stump clear of the body's footprint spoils the vault"
                )
            }
        }
    }

    #[test]
    fn a_vault_off_a_deck_is_refused_by_a_sheer_stump_on_the_ground_below() {
        let deck = Bx { min: [-2.0, 0.0, -0.9], max: [2.0, 1.0, 3.0] };
        let wall = Bx { min: [-2.0, 1.0, -0.9], max: [2.0, 2.0, -0.7] };
        let stump = Bx { min: [-0.3, 0.0, -2.2], max: [0.3, 0.6, -1.4] };
        assert_eq!(
            kinds_from(&world(vec![deck, wall, stump], vec![]), [0.0, 1.0, 2.0], true),
            vec![true],
            "a plain stump below leaves the vault"
        );
        assert!(
            !kinds_from(&world(vec![deck, wall, stump], vec![2]), [0.0, 1.0, 2.0], true).contains(&true),
            "vaulted over a sheer stump below"
        );
    }

    #[test]
    fn a_sheer_trunk_on_a_deck_refuses_only_the_climb_whose_standing_spot_it_meets() {
        let deck = Bx { min: [-3.0, 0.0, -6.0], max: [3.0, 1.0, -1.0] };
        for back in [0.1, 1.0, 1.5, 2.0] {
            let trunk = Bx { min: [-0.3, 1.0, -1.0 - back - 0.6], max: [0.3, 1.6, -1.0 - back] };
            let w = world(vec![deck, trunk], vec![1]);
            let end = climb_end(&w, [0.0, 0.0, 1.0], 0.0);
            let meets = back < 0.6;
            assert_eq!(end.is_some(), !meets, "trunk {back} m back: climbed {end:?}");
            if let Some(e) = end {
                assert!(
                    (e.y - 1.0).abs() < 1e-9 && e.z - RADIUS > -1.0 - back,
                    "trunk {back} m back: the climb ended at {e:?}"
                )
            }
        }
    }

    #[test]
    fn a_sheer_box_out_of_the_way_spoils_no_climb() {
        let boxes = vec![
            Bx { min: [-1.0, 0.0, -3.0], max: [1.0, 1.0, -1.0] },
            Bx { min: [4.0, 0.0, -3.0], max: [4.5, 6.0, -2.5] },
        ];
        assert!(traverses(&world(boxes, vec![1]), [0.0, 0.5], 0.0).0);
    }

    #[test]
    fn the_bots_map_puts_no_place_on_a_sheer_top() {
        let deck = Bx { min: [-2.0, 0.0, -2.0], max: [2.0, 1.0, 2.0] };
        let nav = |w: &World| Nav::build(w, -6.0, 6.0, -6.0, 6.0, &NAV);
        let on_top = |w: &World| nav(w).places.iter().filter(|p| p.y > 0.5).count();
        assert!(on_top(&world(vec![deck], vec![])) > 0, "a plain deck has places on top");
        assert_eq!(on_top(&world(vec![deck], vec![0])), 0);
        assert!(!nav(&world(vec![deck], vec![0])).places.is_empty(), "the ground around it is still a place");
    }

    fn jump_onto(w: &World, h: f64, from: f64) -> (usize, MoveState) {
        let mut s = spawn(0.0, 0.0, 6.0);
        let (mut on_top, mut jumped, mut landed) = (0, false, false);
        for _ in 0..240 {
            let jump = !jumped && s.z <= from;
            jumped |= jump;
            step(&mut s, &if landed { IDLE } else { MoveInput { forward: 1.0, jump, ..IDLE } }, w, TICK);
            landed |= jumped && s.grounded;
            if s.grounded && (s.y - h).abs() < 1e-9 {
                on_top += 1
            }
        }
        (on_top, s)
    }

    #[test]
    fn a_jump_leaves_a_body_on_a_plain_top_and_never_lands_on_a_sheer_one() {
        for h in [0.6, 0.8, 0.9, 1.0] {
            let b = Bx { min: [-1.0, 0.0, -1.0], max: [1.0, h, 1.0] };
            let froms: Vec<f64> = (0..45).map(|k| 1.0 + 0.05 * k as f64).collect();
            let rests =
                froms.iter().filter(|&&f| (jump_onto(&world(vec![b], vec![]), h, f).1.y - h).abs() < 1e-9).count();
            assert!(rests > 0, "a jump leaves a body on a plain {h} m top");
            for &f in &froms {
                let (ticks, s) = jump_onto(&world(vec![b], vec![0]), h, f);
                assert!(
                    ticks == 0 && s.y == 0.0 && s.grounded,
                    "jumping at z {f}, the body stood {ticks} ticks on a sheer {h} m top: {s:?}"
                );
            }
        }
    }

    #[test]
    fn a_step_onto_a_sheer_box_is_never_taken() {
        let low = Bx { min: [-1.0, 0.0, -6.0], max: [1.0, 0.25, -1.0] };
        for (sheer, up) in [(vec![], true), (vec![0], false)] {
            let w = world(vec![low], sheer.clone());
            let mut s = spawn(0.0, 0.0, 0.0);
            for _ in 0..60 {
                step(&mut s, &MoveInput { forward: 1.0, ..IDLE }, &w, TICK)
            }
            if up {
                assert!(s.y == 0.25 && s.z < -1.0, "a plain 0.25 m box is stepped onto: {s:?}")
            } else {
                assert!(s.y == 0.0 && s.z > -1.0, "a sheer 0.25 m box stops the body at its face: {s:?}")
            }
        }
    }

    #[test]
    fn the_bots_straight_walk_takes_a_sheer_stump_above_the_feet_as_a_wall() {
        let stump = Bx { min: [-6.0, 0.0, -0.2], max: [6.0, 0.4, 0.2] };
        let pad = Bx { min: [-0.3, 0.0, 0.2], max: [0.3, 0.15, 0.75] };
        let back = Bx { min: [-6.0, 0.0, 0.75], max: [6.0, 3.0, 6.0] };
        for (sheer, walks) in [(vec![], true), (vec![0], false)] {
            let nav = Nav::build(&world(vec![stump, pad, back], sheer.clone()), -6.0, 6.0, -6.0, 6.0, &NAV);
            let found = nav.near(0.0, 0.15, 0.45);
            assert_eq!(
                found.is_some(),
                walks,
                "sheer {sheer:?}: near gives {:?}",
                found.map(|m| nav.places[m as usize])
            );
        }
    }

    fn over(b: &Bx, s: &MoveState) -> bool {
        s.x + RADIUS > b.min[0] && s.x - RADIUS < b.max[0] && s.z + RADIUS > b.min[2] && s.z - RADIUS < b.max[2]
    }

    fn sides(d: f64) -> [([f64; 2], f64); 4] {
        [([0.0, d], 0.0), ([0.0, -d], PI - 1e-9), ([d, 0.0], PI / 2.0), ([-d, 0.0], -PI / 2.0)]
    }

    #[test]
    fn a_body_on_a_deck_above_a_sheer_box_is_stopped_by_it_from_every_side() {
        let plate = Bx { min: [-6.0, 1.0, -6.0], max: [6.0, 1.2, 6.0] };
        let stump = Bx { min: [-0.5, 0.0, -0.5], max: [0.5, 0.6, 0.5] };
        for (from, yaw) in sides(3.0) {
            for (sheer, stopped) in [(vec![], false), (vec![1], true)] {
                let w = world(vec![plate, stump], sheer.clone());
                let mut s = spawn(from[0], 1.2, from[1]);
                let mut met = false;
                for _ in 0..120 {
                    step(&mut s, &MoveInput { forward: 1.0, yaw, ..IDLE }, &w, TICK);
                    met |= over(&stump, &s);
                }
                assert_eq!(met, !stopped, "sheer {sheer:?}, from {from:?}: the body passed over the stump: {s:?}");
                assert!(s.grounded && s.y == 1.2, "sheer {sheer:?}, from {from:?}: the body left the plate: {s:?}");
            }
        }
    }

    #[test]
    fn a_body_falling_beside_a_sheer_box_comes_down_along_it_to_the_ground() {
        let trunk = Bx { min: [-0.5, 0.0, -0.5], max: [0.5, 2.0, 0.5] };
        let w = world(vec![trunk], vec![0]);
        for (from, yaw) in sides(0.5 + RADIUS + 0.01) {
            let mut s = spawn(from[0], 4.0, from[1]);
            for i in 0..120 {
                step(&mut s, &MoveInput { forward: 1.0, yaw, mantle: i % 2 == 0, ..IDLE }, &w, TICK);
                assert!(
                    !over(&trunk, &s) && s.traverse.is_none() && (!s.grounded || s.y == 0.0),
                    "from {from:?}, tick {i}: {s:?}"
                );
            }
            assert!(s.grounded && s.y == 0.0, "from {from:?}: never landed: {s:?}");
        }
    }

    #[test]
    fn two_close_sheer_boxes_neither_hold_a_body_nor_bear_it() {
        let (a, b) = (
            Bx { min: [0.0, 0.0, 0.0], max: [0.994, 2.0, 0.994] },
            Bx { min: [1.605, 0.0, -0.551], max: [2.599, 2.0, 0.443] },
        );
        let w = world(vec![a, b], vec![0, 1]);
        let c = [1.2995, 0.2];
        let ring = (0..8).map(|k| {
            let t = k as f64 * PI / 4.0;
            ([c[0] + 2.5 * t.cos(), 0.0, c[1] + 2.5 * t.sin()], false)
        });
        let dropped = [([0.497, 3.0, 0.497], true), ([2.102, 3.0, -0.054], true)];
        for (from, inside) in ring.chain(dropped) {
            for k in 0..8 {
                let yaw = k as f64 * PI / 4.0;
                let mut s = spawn(from[0], from[1], from[2]);
                for i in 0..600 {
                    step(
                        &mut s,
                        &MoveInput { forward: 1.0, yaw, jump: i % 8 == 0, mantle: i % 8 == 4, ..IDLE },
                        &w,
                        TICK,
                    );
                    assert!(
                        s.traverse.is_none() && (!s.grounded || s.y == 0.0),
                        "from {from:?} yaw {yaw}, tick {i}: {s:?}"
                    );
                    assert!(
                        inside || !(over(&a, &s) || over(&b, &s)),
                        "from {from:?} yaw {yaw}, tick {i}: in a box: {s:?}"
                    );
                }
                for _ in 0..64 {
                    step(&mut s, &IDLE, &w, TICK)
                }
                assert!(s.grounded && s.y == 0.0 && !over(&a, &s) && !over(&b, &s), "from {from:?} yaw {yaw}: {s:?}");
                let (dx, dz) = (s.x - c[0], s.z - c[1]);
                let (was, away) = (dx.hypot(dz), (-dx).atan2(-dz));
                for _ in 0..128 {
                    step(&mut s, &MoveInput { forward: 1.0, yaw: away, ..IDLE }, &w, TICK)
                }
                assert!((s.x - c[0]).hypot(s.z - c[1]) > was + 2.0, "from {from:?} yaw {yaw}: held: {s:?}");
            }
        }
    }

    #[test]
    fn jump_and_climb_against_a_sheer_box_from_every_side_never_start_a_traversal() {
        let at = |y0: f64, y1: f64| Bx { min: [-1.0, y0, -1.0], max: [1.0, y1, 1.0] };
        let cases = [
            (vec![at(0.0, 0.5)], vec![0]),
            (vec![at(0.0, 1.0)], vec![0]),
            (vec![at(0.0, 1.6)], vec![0]),
            (vec![at(0.0, 1.0), at(3.0, 4.0)], vec![1]),
        ];
        for (boxes, sheer) in cases {
            for (from, yaw) in sides(2.5) {
                let w = world(boxes.clone(), sheer.clone());
                let mut s = spawn(from[0], 0.0, from[1]);
                for i in 0..200 {
                    step(
                        &mut s,
                        &MoveInput {
                            forward: 1.0,
                            yaw,
                            sprint: i % 50 < 25,
                            jump: i % 8 == 0,
                            mantle: i % 8 != 0,
                            ..IDLE
                        },
                        &w,
                        TICK,
                    );
                    assert!(s.traverse.is_none(), "{boxes:?} from {from:?}, tick {i}: {s:?}");
                }
            }
        }
        assert!(traverses(&world(vec![at(0.0, 1.0)], vec![]), [0.0, 2.5], 0.0).0, "the 1 m wall alone is climbed");
    }

    #[test]
    fn a_bullet_passes_over_a_sheer_box_and_is_stopped_below_its_top() {
        let w = world(vec![Bx { min: [-0.5, 0.0, -0.5], max: [0.5, 2.0, 0.5] }], vec![0]);
        assert!(
            trace_world(&w, [-5.0, 2.1, 0.0], [5.0, 2.1, 0.0]).is_none()
                && sense::clear(&w, [-5.0, 2.1, 0.0], [5.0, 2.1, 0.0]),
            "over the top"
        );
        assert_eq!(trace_world(&w, [-5.0, 1.9, 0.0], [5.0, 1.9, 0.0]).map(|h| h.1), Some(0), "below the top");
        assert!(!sense::clear(&w, [-5.0, 1.9, 0.0], [5.0, 1.9, 0.0]));
    }

    #[test]
    fn the_bots_map_plans_a_climb_past_a_sheer_trunk_and_none_whose_path_the_trunk_meets() {
        let deck = Bx { min: [-3.0, 0.0, -6.0], max: [3.0, 1.0, -1.0] };
        let planned = |trunk_x: f64| {
            let trunk = Bx { min: [trunk_x, 1.0, -1.3], max: [trunk_x + 0.6, 1.6, -1.2] };
            let nav = Nav::build(&world(vec![deck, trunk], vec![1]), -6.0, 6.0, -6.0, 6.0, &NAV);
            nav.climbs
                .iter()
                .enumerate()
                .filter(|(a, _)| {
                    let p = nav.places[*a];
                    p.y < 0.5 && p.x == 0.25 && p.z > -1.0
                })
                .map(|(_, up)| up.len())
                .sum::<usize>()
        };
        assert!(planned(2.0) > 0, "a trunk clear of the path took the climb away");
        assert_eq!(planned(0.0), 0, "a climb planned through a sheer trunk's footprint");
    }

    #[test]
    fn the_test_towns_bots_map_has_its_places_zones_and_climbs() {
        let nav = Nav::build(&build_world(test_world_spec()), -60.0, 230.0, -100.0, 100.0, &NAV);
        let mut zones = nav.zone.to_vec();
        zones.sort_unstable();
        zones.dedup();
        let got = (nav.places.len(), zones.len(), nav.climbs.iter().map(Vec::len).sum::<usize>());
        assert_eq!(got, (227342, 15, 53), "places, zones, climbs and vaults");
    }
}

mod capsules {
    use super::*;

    const R: f64 = 0.5;
    const C: Capsule = Capsule { a: [0.0, 0.0, 0.0], b: [0.0, 4.0, 0.0], r: R };
    const E: f64 = 1e-4;

    fn hits(a: [f64; 3], b: [f64; 3]) -> bool {
        trace_capsule(&C, a, b).is_some()
    }

    type Ray = fn(f64) -> ([f64; 3], [f64; 3]);

    #[test]
    fn grazes_hit_inside_the_radius_and_miss_outside_it() {
        let rays: [(&str, Ray); 5] = [
            ("across, mid-way along", |o| ([-5.0, 2.0, o], [5.0, 2.0, o])),
            ("along, beside the axis, in at the low end", |o| ([o, -5.0, 0.0], [o, 9.0, 0.0])),
            ("along, down, in at the high end", |o| ([0.0, 9.0, o], [0.0, -5.0, o])),
            ("across, under the low end", |o| ([-5.0, -o, 0.0], [5.0, -o, 0.0])),
            ("across, over the high end", |o| ([0.0, 4.0 + o, -5.0], [0.0, 4.0 + o, 5.0])),
        ];
        for (name, ray) in rays {
            let (a, b) = ray(R - E);
            assert!(hits(a, b), "{name}: {} m out hits", R - E);
            let (a, b) = ray(R + E);
            assert!(!hits(a, b), "{name}: {} m out misses", R + E);
        }
    }

    #[test]
    fn a_hit_gives_the_entry_point_and_the_outward_normal() {
        let (t, n) = trace_capsule(&C, [-5.0, 2.0, 0.3], [5.0, 2.0, 0.3]).unwrap();
        let x = -5.0 + 10.0 * t;
        assert!((x + 0.4).abs() < 1e-12, "enters at x {x}");
        assert!((n[0] + 0.8).abs() < 1e-12 && n[1] == 0.0 && (n[2] - 0.6).abs() < 1e-12, "{n:?}");
        let (t, n) = trace_capsule(&C, [0.0, -5.0, 0.0], [0.0, 9.0, 0.0]).unwrap();
        assert!((-5.0 + 14.0 * t + R).abs() < 1e-12 && n == [0.0, -1.0, 0.0], "{t} {n:?}");
        let (t, n) = trace_capsule(&C, [0.0, 9.0, 0.0], [0.0, 2.0, 0.0]).unwrap();
        assert!((9.0 - 7.0 * t - 4.0 - R).abs() < 1e-12 && n == [0.0, 1.0, 0.0], "{t} {n:?}");
    }

    #[test]
    fn a_trace_that_starts_inside_or_on_strikes_at_its_start_facing_back() {
        assert_eq!(trace_capsule(&C, [0.1, 2.0, 0.0], [5.0, 2.0, 0.0]), Some((0.0, [-1.0, 0.0, 0.0])), "from inside");
        assert_eq!(
            trace_capsule(&C, [0.0, 2.0, R], [0.0, 2.0, 5.0]),
            Some((0.0, [0.0, 0.0, -1.0])),
            "from the surface"
        );
        assert_eq!(
            trace_capsule(&C, [0.0, 2.0, 0.0], [0.0, 9.0, 0.0]),
            Some((0.0, [0.0, -1.0, 0.0])),
            "from inside, along the axis"
        );
    }

    #[test]
    fn a_trace_that_stops_short_does_not_strike() {
        assert!(!hits([-5.0, 2.0, 0.0], [-R - E, 2.0, 0.0]), "short");
        assert!(hits([-5.0, 2.0, 0.0], [-R + E, 2.0, 0.0]), "just reaching");
        assert!(!hits([-5.0, 2.0, 0.0], [-5.0, 2.0, 0.0]), "no length");
    }

    #[test]
    fn the_nearer_of_a_box_and_a_capsule_wins_either_way_round() {
        let b = Bx { min: [-1.0, 0.0, -1.0], max: [1.0, 3.0, 1.0] };
        let (left, right) = ([-5.0, 1.0, 0.0], [5.0, 1.0, 0.0]);
        let w = World {
            boxes: vec![b],
            capsules: vec![Capsule { a: [3.0, 0.0, 0.0], b: [3.0, 3.0, 0.0], r: 0.4 }],
            ..Default::default()
        };
        let (t, id, n) = trace_world(&w, left, right).unwrap();
        assert_eq!((id, n), (0, [-1.0, 0.0, 0.0]));
        assert!((t - 0.4).abs() < 1e-12);
        let (t, id, n) = trace_world(&w, right, left).unwrap();
        assert_eq!(id, -3, "capsule 0");
        assert!((5.0 - 10.0 * t - 3.4).abs() < 1e-12 && (n[0] - 1.0).abs() < 1e-12, "{t} {n:?}");
        let w2 = World {
            boxes: vec![Bx { min: [10.0, 0.0, -1.0], max: [11.0, 3.0, 1.0] }, b],
            capsules: w.capsules.clone(),
            ..Default::default()
        };
        assert_eq!(trace_world(&w2, right, left).unwrap().1, -3);
        assert_eq!(trace_world(&w2, left, right).unwrap().1, 1);
    }

    #[test]
    fn movement_never_meets_a_capsule() {
        let w = World {
            capsules: vec![Capsule { a: [0.0, -1.0, -2.0], b: [0.0, 3.0, -2.0], r: 0.6 }],
            ..Default::default()
        };
        let mut s = spawn(0.0, 0.0, 0.0);
        for _ in 0..128 {
            step(&mut s, &MoveInput { forward: 1.0, ..IDLE }, &w, TICK)
        }
        assert!(s.z < -4.0, "walked through: {s:?}");
    }
}

mod callers {
    use super::*;

    #[test]
    fn the_bots_map_plans_no_climb_movement_refuses() {
        let crate_ = Bx { min: [-1.5, 0.0, -3.5], max: [1.5, 1.2, -0.5] };
        let post = Bx { min: [-0.3, 1.2, -1.6], max: [0.3, 2.6, -1.0] };
        let counts: Vec<usize> = [vec![], vec![1]]
            .into_iter()
            .map(|sheer| {
                climbs_end_on_their_places(&world(vec![crate_, post], sheer.clone()), &format!("sheer {sheer:?}"))
            })
            .collect();
        assert!(counts.iter().all(|&n| n > 0), "the crate is still climbed from its other sides: {counts:?}");
    }
}

mod format {
    use super::*;

    fn flat(sheer: &[f64], caps: &[[f64; 7]]) -> Vec<f64> {
        flat_with(sheer, &[], caps)
    }
    fn flat_with(sheer: &[f64], body_only: &[f64], caps: &[[f64; 7]]) -> Vec<f64> {
        let mut a = vec![0.0, 0.0, 2.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 2.0, 0.0, 2.0, 3.0, 1.0, 3.0];
        a.push(sheer.len() as f64);
        a.extend_from_slice(sheer);
        a.push(body_only.len() as f64);
        a.extend_from_slice(body_only);
        a.push(caps.len() as f64);
        for c in caps {
            a.extend_from_slice(c)
        }
        a
    }
    const CAP: [f64; 7] = [5.0, 0.0, 5.0, 5.5, 6.0, 5.0, 0.3];

    #[test]
    fn the_world_carries_its_sheer_marks_and_capsules() {
        let w = world_from_flat(&flat(&[1.0], &[CAP])).unwrap();
        assert_eq!(
            (w.boxes.len(), w.sheer.clone(), w.capsules.clone()),
            (2, vec![1], vec![Capsule { a: [5.0, 0.0, 5.0], b: [5.5, 6.0, 5.0], r: 0.3 }])
        );
        assert!(w.is_sheer(1) && !w.is_sheer(0));
        let plain = world_from_flat(&flat(&[], &[])).unwrap();
        assert!(plain.sheer.is_empty() && plain.capsules.is_empty());
    }

    #[test]
    fn the_world_carries_its_body_only_marks_and_its_hash_reads_them() {
        let w = world_from_flat(&flat_with(&[1.0], &[1.0], &[CAP])).unwrap();
        assert_eq!(w.body_only, vec![1]);
        assert!(!w.stops_lines(1) && w.stops_lines(0));
        assert_ne!(world_hash(&w), world_hash(&world_from_flat(&flat(&[1.0], &[CAP])).unwrap()));
        for bad in [&[2.0][..], &[1.0, 0.0], &[0.0, 0.0], &[0.5], &[-1.0]] {
            assert!(world_from_flat(&flat_with(&[], bad, &[])).is_none(), "body-only marks {bad:?}")
        }
    }

    #[test]
    fn a_world_with_bad_marks_or_capsules_or_without_them_is_refused() {
        let mut short = flat(&[], &[]);
        short.truncate(short.len() - 3);
        assert!(world_from_flat(&short).is_none(), "the layout before marks and capsules");
        for bad in [&[2.0][..], &[1.0, 0.0], &[0.0, 0.0], &[0.5], &[-1.0]] {
            assert!(world_from_flat(&flat(bad, &[])).is_none(), "marks {bad:?}")
        }
        for r in [0.0, -0.1, f64::NAN, f64::INFINITY] {
            let mut c = CAP;
            c[6] = r;
            assert!(world_from_flat(&flat(&[], &[c])).is_none(), "radius {r}");
        }
        let mut c = CAP;
        c[1] = f64::NAN;
        assert!(world_from_flat(&flat(&[], &[c])).is_none());
        for tail in
            [&[0.0][..], &[1.0, 2.0], &[2.0, 0.0, 11.0], &[2.0, 0.0, 0.5], &[2.0, 0.0, -1.0], &[2.0, 0.0, 4.0, 9.0]]
        {
            let mut a = flat(&[1.0], &[CAP]);
            a.extend_from_slice(tail);
            assert!(world_from_flat(&a).is_none(), "numbers after the capsules: {tail:?}");
        }
        let mut a = flat(&[1.0], &[CAP]);
        a.extend_from_slice(&[2.0, 0.0, 4.0]);
        assert_eq!(world_from_flat(&a).unwrap().materials, vec![0, 4]);
    }

    fn flat_shot(body_only: &[f64], tail: &[f64]) -> Vec<f64> {
        let mut a = flat_with(&[], body_only, &[]);
        a.extend_from_slice(&[2.0, 0.0, 0.0, 0.0, 0.0]);
        a.extend_from_slice(tail);
        a
    }

    #[test]
    fn the_world_carries_its_shot_only_marks_and_bodies_never_meet_them() {
        let w = world_from_flat(&flat_shot(&[0.0], &[1.0, 1.0])).unwrap();
        assert_eq!((w.body_only.clone(), w.shot_only.clone()), (vec![0], vec![1]));
        assert!(w.meets_bodies(0) && !w.meets_bodies(1) && w.stops_lines(1));
        assert_eq!(w.near(-10.0, 10.0, -10.0, 10.0).collect::<Vec<_>>(), vec![0]);
        assert_eq!(w.near_lines(-10.0, 10.0, -10.0, 10.0).collect::<Vec<_>>(), vec![0, 1]);
        assert_ne!(world_hash(&w), world_hash(&world_from_flat(&flat_shot(&[0.0], &[])).unwrap()));
    }

    #[test]
    fn shot_only_marks_out_of_order_or_on_a_body_only_box_or_with_numbers_after_them_are_refused() {
        for bad in [&[2.0, 1.0, 0.0][..], &[2.0, 0.0, 0.0], &[1.0, 2.0], &[1.0, 0.5], &[1.0, -1.0], &[2.0, 0.0]] {
            assert!(world_from_flat(&flat_shot(&[], bad)).is_none(), "shot-only marks {bad:?}");
        }
        assert!(world_from_flat(&flat_shot(&[], &[2.0, 0.0, 1.0])).is_some(), "ascending marks");
        assert!(
            world_from_flat(&flat_shot(&[1.0], &[1.0, 1.0])).is_none(),
            "a box both body-only and shot-only meets nothing"
        );
        assert!(world_from_flat(&flat_shot(&[1.0], &[1.0, 0.0])).is_some());
        assert!(world_from_flat(&flat_shot(&[], &[1.0, 1.0, 0.0])).is_none(), "a number after the shot-only marks");
    }

    #[test]
    fn the_world_hash_covers_marks_and_capsules() {
        let hash = |s: &[f64], c: &[[f64; 7]]| world_hash(&world_from_flat(&flat(s, c)).unwrap());
        let all = [
            hash(&[], &[]),
            hash(&[0.0], &[]),
            hash(&[1.0], &[]),
            hash(&[0.0, 1.0], &[]),
            hash(&[], &[CAP]),
            hash(&[1.0], &[CAP]),
            hash(&[], &[[5.0, 0.0, 5.0, 5.5, 6.0, 5.0, 0.31]]),
        ];
        for (i, a) in all.iter().enumerate() {
            for b in &all[i + 1..] {
                assert_ne!(a, b, "{all:x?}")
            }
        }
    }
}
