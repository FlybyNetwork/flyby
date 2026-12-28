use holdfast_sim::ballistics::{
    advance_through, shoot, Bullet, BulletSpec, Hit, Passes, BULLET_LIFE, EDGE_CHORD, MAX_PASSES, ROUND,
};
use holdfast_sim::material::{ENTRY, MATERIALS, RESIST, SKIN};
use holdfast_sim::movement::{Bx, Capsule, World};

/// Enough power to come out of two entries of steel, which a ROUND does not, so what each cost can be read.
const STRONG: BulletSpec = BulletSpec { power: 240.0, ..ROUND };

fn mat(name: &str) -> u8 {
    MATERIALS.iter().position(|m| *m == name).unwrap() as u8
}

fn slabs(s: &[(f64, f64, &str)]) -> World {
    World {
        boxes: s.iter().map(|&(x, t, _)| Bx { min: [x, 0.0, -2.0], max: [x + t, 3.0, 2.0] }).collect(),
        materials: s.iter().map(|&(_, _, m)| mat(m)).collect(),
        floor: 0.0,
        ..Default::default()
    }
}

fn fly(w: &World, spec: BulletSpec, dir: [f64; 3]) -> (Option<Hit>, Vec<holdfast_sim::ballistics::Pass>, Bullet) {
    let mut b = shoot(0.0, 1.5, 0.0, dir[0], dir[1], dir[2], spec);
    let (mut all, mut p) = (Vec::new(), Passes::default());
    for _ in 0..400 {
        let hit = advance_through(&mut b, 1.0 / 64.0, w, &mut p);
        all.extend_from_slice(&p.at[..p.n]);
        if hit.is_some() || b.age > BULLET_LIFE {
            return (hit, all, b);
        }
    }
    panic!("the bullet never stopped")
}
const ALONG: [f64; 3] = [1.0, 0.0, 0.0];

#[test]
fn each_material_passes_or_stops_as_its_table_says() {
    for (i, name) in MATERIALS.iter().enumerate() {
        let w = slabs(&[(10.0, 0.05, name), (20.0, 1.0, "concrete")]);
        let (hit, passes, _) = fly(&w, ROUND, ALONG);
        let hit = hit.expect("the backstop or the slab stops it");
        if RESIST[i].is_finite() {
            assert_eq!((passes.len(), hit.box_), (1, 1), "{name}: a round passes 5 cm of it");
            assert!(
                (passes[0].entry[0] - 10.0).abs() < 1e-9
                    && (passes[0].exit[0] - 10.05).abs() < 1e-9
                    && passes[0].material == i as u8,
                "{name}: {:?}",
                passes[0]
            );
        } else {
            assert_eq!((passes.len(), hit.box_), (0, 0), "{name}: nothing passes it");
            assert!((hit.x - 10.0).abs() < 1e-9, "{name}: stopped at its face");
        }
    }
    let passable: Vec<&str> =
        MATERIALS.iter().enumerate().filter(|(i, _)| RESIST[*i].is_finite()).map(|(_, m)| *m).collect();
    assert_eq!(passable, ["plaster", "wood", "sheet_metal", "glass", "foliage", "fabric"]);
}

#[test]
fn concrete_stone_and_the_ground_stop_even_the_strongest_round() {
    for name in ["concrete", "stone", "brick", "plate_metal", "earth"] {
        let (hit, passes, _) = fly(&slabs(&[(10.0, 0.01, name)]), STRONG, ALONG);
        assert!(passes.is_empty() && hit.is_some_and(|h| h.box_ == 0), "{name}");
    }
    let (hit, passes, _) = fly(&slabs(&[]), STRONG, [1.0, -0.3, 0.0]);
    assert!(passes.is_empty() && hit.is_some_and(|h| h.box_ == -1), "the ground");
}

fn kept(spec: BulletSpec, s: &[(f64, f64, &str)]) -> Option<f64> {
    kept_in(&slabs(s), spec)
}
fn kept_in(w: &World, spec: BulletSpec) -> Option<f64> {
    let (_, passes, b) = fly(w, spec, ALONG);
    (passes.len() == w.boxes.len()).then(|| b.kept())
}

fn within(got: Option<f64>, want: Option<(f64, f64)>, what: &str) {
    let ok = match (got, want) {
        (None, None) => true,
        (Some(g), Some((lo, hi))) => g >= lo && g <= hi,
        _ => false,
    };
    assert!(ok, "{what}: {got:?} against {want:?}");
}

#[test]
fn a_door_takes_its_share_and_too_much_wood_stops_the_round() {
    let got = kept(ROUND, &[(10.0, 0.05, "wood")]);
    assert!(got.is_some_and(|g| (g - 0.7).abs() < 1e-9), "a door: {got:?}");
    assert_eq!(kept(ROUND, &[(10.0, 0.17, "wood")]), None);
    assert!(kept(STRONG, &[(10.0, 0.37, "wood")]).is_some());
    assert_eq!(kept(STRONG, &[(10.0, 0.4, "wood")]), None);
    assert_eq!(kept(STRONG, &[(10.0, 0.2, "wood"), (12.0, 0.21, "wood")]), None);
}

#[test]
fn the_dock_s_sheet_metal_costs_what_its_walls_and_containers_should() {
    for (long, what) in [(2.438, "a container across"), (12.19, "a container lengthways")] {
        let mut w = slabs(&[(10.0, long, "sheet_metal")]);
        w.hollow = vec![0];
        within(kept_in(&w, ROUND), None, what);
    }
    within(kept(ROUND, &[(10.0, 0.3, "sheet_metal")]), Some((0.35, 0.4)), "one warehouse wall");
    within(kept(ROUND, &[(10.0, 0.2, "sheet_metal")]), Some((0.35, 0.4)), "a bulwark");
    within(kept(ROUND, &[(10.0, 2.438, "sheet_metal")]), None, "a solid steel block");
    within(kept(ROUND, &[(10.0, 0.3, "sheet_metal"), (27.1, 0.3, "sheet_metal")]), None, "through the warehouse");
    assert!(
        kept(STRONG, &[(10.0, 8.0, "sheet_metal")]).is_some_and(|k| (k - (240.0 - 140.0) / 240.0).abs() < 1e-9),
        "8 m of solid steel"
    );
}

#[test]
fn plaster_and_thin_things_cost_what_they_should() {
    within(kept(ROUND, &[(10.0, 6.0, "plaster")]), None, "a house");
    within(kept(ROUND, &[(10.0, 1.4, "plaster")]), None, "an arch");
    within(kept(ROUND, &[(10.0, 0.12, "plaster")]), Some((0.68, 0.72)), "a canopy");
    for (t, m) in [(0.01, "glass"), (1.0, "foliage"), (0.01, "fabric")] {
        let k = kept(ROUND, &[(10.0, t, m)]);
        assert!(k.is_some_and(|k| k > 0.8), "{m}: {k:?}");
    }
}

#[test]
fn a_pass_slows_the_bullet_by_the_share_it_keeps() {
    let w = slabs(&[(60.0, 0.05, "wood")]);
    let mut b = shoot(0.0, 1.5, 0.0, 1.0, 0.0, 0.0, ROUND);
    let mut p = Passes::default();
    let mut ticks = 1;
    advance_through(&mut b, 1.0 / 64.0, &w, &mut p);
    while p.n == 0 {
        advance_through(&mut b, 1.0 / 64.0, &w, &mut p);
        ticks += 1
    }
    let mut twin = shoot(0.0, 1.5, 0.0, 1.0, 0.0, 0.0, ROUND);
    let mut q = Passes::default();
    for _ in 0..ticks {
        advance_through(&mut twin, 1.0 / 64.0, &slabs(&[]), &mut q);
    }
    assert!(
        (b.vx / twin.vx - 0.7).abs() < 1e-6 && (b.vx / twin.vx - b.kept()).abs() < 1e-12,
        "{} against {}",
        b.vx,
        twin.vx
    );
}

#[test]
fn no_bullet_passes_more_than_the_limit() {
    let panes: Vec<(f64, f64, &str)> = (0..8).map(|k| (5.0 + k as f64, 0.01, "glass")).collect();
    let (hit, passes, b) = fly(&slabs(&panes), STRONG, ALONG);
    assert_eq!((passes.len(), b.passes), (MAX_PASSES, MAX_PASSES));
    assert_eq!(hit.map(|h| h.box_), Some(MAX_PASSES as isize), "the pane after the last pass stops it");
}

#[test]
fn a_trunk_is_passed_only_at_a_graze() {
    let tree = |off: f64| {
        let w = World {
            capsules: vec![Capsule { a: [10.0, 0.0, off], b: [10.0, 4.0, off], r: 0.3 }],
            floor: 0.0,
            ..Default::default()
        };
        fly(&w, STRONG, ALONG)
    };
    let (hit, passes, _) = tree(0.0);
    assert!(passes.is_empty() && hit.is_some_and(|h| h.box_ == -3), "through the middle it stops");
    let (hit, passes, b) = tree(0.28);
    assert!(hit.is_none_or(|h| h.box_ != -3) && passes.len() == 1, "a graze passes");
    let chord = passes[0].exit[0] - passes[0].entry[0];
    assert!((chord - 2.0 * (0.3f64 * 0.3 - 0.28 * 0.28).sqrt()).abs() < 1e-9, "{chord}");
    assert!((b.kept() - (1.0 - chord * 600.0 / 240.0)).abs() < 1e-9);
}

#[test]
fn a_spray_through_cover_comes_out_the_same_twice() {
    let w =
        slabs(&[(8.0, 0.05, "wood"), (12.0, 0.1, "plaster"), (15.0, 2.438, "sheet_metal"), (25.0, 1.0, "concrete")]);
    let run = || {
        (0..30)
            .map(|k| {
                let a = k as f64 * 0.003 - 0.04;
                fly(&w, ROUND, [1.0, a * 0.5, a])
            })
            .map(|(h, p, b)| format!("{h:?}{p:?}{b:?}"))
            .collect::<Vec<_>>()
    };
    let (one, two) = (run(), run());
    assert_eq!(one, two);
    assert!(one.iter().any(|s| s.contains("material: 4")), "some shots pass the door");
}

fn graze(spec: BulletSpec, at: f64, off: f64) -> (usize, f64) {
    let w = World {
        capsules: vec![Capsule { a: [at, 0.0, off], b: [at, 4.0, off], r: 0.3 }],
        floor: 0.0,
        ..Default::default()
    };
    let (_, passes, b) = fly(&w, spec, ALONG);
    (passes.len(), b.kept())
}

#[test]
fn a_trunk_costs_the_same_wherever_a_tick_ends() {
    for spec in [STRONG, ROUND] {
        let (n, kept) = graze(spec, 10.0, 0.295);
        assert!(n == 1 && kept > 0.2, "{spec:?} passes the graze at 10 m: {n} {kept}");
        for at in [50.0, 50.1] {
            let (m, k) = graze(spec, at, 0.295);
            assert!(
                m == 1 && (k - kept).abs() < 1e-6,
                "{spec:?} at {at} m: {m} passes keeping {k}, against one keeping {kept}"
            );
        }
    }
}

#[test]
fn a_slab_costs_the_same_wherever_a_tick_ends() {
    for (thick, name, spec) in [(0.05, "wood", ROUND), (0.3, "sheet_metal", STRONG), (0.12, "plaster", ROUND)] {
        let near = kept(spec, &[(10.0, thick, name)]).expect("it passes at 10 m");
        let i = spec.instant;
        for at in [i - 0.03, i - 0.01, i - 0.001, i, i + 12.0] {
            let (_, passes, b) = fly(&slabs(&[(at, thick, name)]), spec, ALONG);
            assert!(
                passes.len() == 1 && (b.kept() - near).abs() < 1e-6,
                "{name} at {at} m: {} passes keeping {}, against one keeping {near}",
                passes.len(),
                b.kept()
            );
        }
    }
}

#[test]
fn a_shot_fired_from_inside_a_trunk_passes_out_of_it_free_and_is_stopped_by_the_next() {
    let (inside, next) = (
        Capsule { a: [0.1, 0.0, 0.2], b: [0.1, 4.0, 0.2], r: 0.3 },
        Capsule { a: [5.0, 0.0, 0.0], b: [5.0, 4.0, 0.0], r: 0.3 },
    );
    let w = World { capsules: vec![inside], floor: 0.0, ..Default::default() };
    let (hit, passes, b) = fly(&w, STRONG, ALONG);
    assert!(passes.is_empty() && hit.is_none_or(|h| h.box_ != -3) && b.kept() == 1.0, "{hit:?} {passes:?}");
    let w = World { capsules: vec![inside, next], floor: 0.0, ..Default::default() };
    let (hit, passes, _) = fly(&w, STRONG, ALONG);
    let entered = passes.first().map(|p| p.entry[0]).or(hit.filter(|h| h.box_ == -4).map(|h| h.x));
    assert!(
        passes.len() <= 1 && entered.is_some_and(|x| (x - 4.7).abs() < 1e-9) && hit.is_none_or(|h| h.box_ != -3),
        "{hit:?} {passes:?}"
    );
}

#[test]
fn a_round_whose_tick_ends_inside_a_trunk_passes_out_on_the_next_and_the_next_trunk_stops_it() {
    let spec = STRONG;
    let (mut ended_inside, steps) = (0, (spec.speed / 64.0 / 0.005).ceil() as usize);
    for k in 0..=steps {
        let d = spec.instant + k as f64 * 0.005;
        let first = Capsule { a: [d + 0.15, 0.0, 0.0], b: [d + 0.15, 4.0, 0.0], r: 0.15 };
        let w = World {
            capsules: vec![first, Capsule { a: [d + 5.3, 0.0, 0.0], b: [d + 5.3, 4.0, 0.0], r: 0.3 }],
            floor: 0.0,
            ..Default::default()
        };
        let mut b = shoot(0.0, 1.5, 0.0, 1.0, 0.0, 0.0, spec);
        let (mut all, mut p) = (Vec::new(), Passes::default());
        let hit = loop {
            let hit = advance_through(&mut b, 1.0 / 64.0, &w, &mut p);
            all.extend_from_slice(&p.at[..p.n]);
            if hit.is_some() || b.age > BULLET_LIFE {
                break hit;
            }
            if first.holds([b.x, b.y, b.z]) {
                ended_inside += 1
            }
        };
        assert!(
            all.len() == 1 && (all[0].entry[0] - d).abs() < 1e-9 && (all[0].kept - 0.25).abs() < 1e-6,
            "d {d}: {all:?}"
        );
        assert!(hit.is_some_and(|h| h.box_ == -4 && (h.x - (d + 5.0)).abs() < 1e-6), "d {d}: {hit:?}");
    }
    assert!(ended_inside > 0, "no tick ended inside the first trunk");
}

#[test]
fn a_line_from_a_trunks_surface_or_from_inside_overlapping_trunks_passes_them_and_meets_the_next() {
    use holdfast_sim::ballistics::trace_world;
    let at = |x: f64, r: f64| Capsule { a: [x, 0.0, 0.0], b: [x, 4.0, 0.0], r };
    let w = World { capsules: vec![at(0.0, 0.25)], ..Default::default() };
    let on = [0.25, 1.5, 0.0];
    assert!(w.capsules[0].holds(on));
    assert_eq!(trace_world(&w, on, [5.0, 1.5, 0.0]), None, "outward");
    assert_eq!(trace_world(&w, on, [-5.0, 1.5, 0.0]), None, "across");
    let w = World { capsules: vec![at(0.0, 0.25), at(0.3, 0.25)], ..Default::default() };
    assert_eq!(trace_world(&w, [0.15, 1.5, 0.0], [5.0, 1.5, 0.0]), None, "inside both");
    let h = trace_world(&w, [-0.2, 1.5, 0.0], [4.8, 1.5, 0.0]).expect("inside the first only");
    assert!(h.1 == -4 && (h.0 * 5.0 - 0.25).abs() < 1e-12, "{h:?}");
    let mut b = shoot(0.15, 1.5, 0.0, 1.0, 0.0, 0.0, STRONG);
    let mut p = Passes::default();
    let hit = advance_through(&mut b, 1.0 / 64.0, &w, &mut p);
    assert!(hit.is_none() && p.n == 0, "{hit:?}");
    let mut b = shoot(-0.2, 1.5, 0.0, 1.0, 0.0, 0.0, STRONG);
    let hit = advance_through(&mut b, 1.0 / 64.0, &w, &mut p);
    assert!(hit.is_some_and(|h| h.box_ == -4 && (h.x - 0.05).abs() < 1e-12) && p.n == 0, "{hit:?}");
}

#[test]
fn a_body_only_box_is_flown_through_where_the_same_box_stops_the_round() {
    let wall = Bx { min: [3.0, -5.0, -5.0], max: [6.0, 5.0, 5.0] };
    let concrete = MATERIALS.iter().position(|m| *m == "concrete").unwrap() as u8;
    let plain = World { boxes: vec![wall], materials: vec![concrete], floor: -10.0, ..Default::default() };
    let (hit, _, _) = fly(&plain, ROUND, ALONG);
    assert!(hit.is_some_and(|h| h.box_ == 0 && (h.x - 3.0).abs() < 1e-9), "a plain wall: {hit:?}");
    let ghost = World { body_only: vec![0], sheer: vec![0], ..plain };
    let (hit, passes, b) = fly(&ghost, ROUND, ALONG);
    assert!(
        passes.is_empty() && hit.is_none_or(|h| h.box_ != 0) && b.kept() == 1.0,
        "a body-only wall: {hit:?} {passes:?}"
    );
}

#[test]
fn a_pass_that_would_leave_under_a_twentieth_of_the_power_stops_the_bullet() {
    assert!(kept(ROUND, &[(10.0, 0.15, "wood")]).is_some_and(|k| (k - 0.1).abs() < 1e-9));
    let (hit, passes, _) = fly(&slabs(&[(10.0, 0.16, "wood")]), ROUND, ALONG);
    assert!(passes.is_empty() && hit.is_some_and(|h| h.box_ == 0 && (h.x - 10.0).abs() < 1e-9), "{hit:?} {passes:?}");
}

fn piece(boxes: Vec<Bx>, materials: Vec<u8>, floor: f64) -> World {
    let (mut bs, mut ms) = (boxes.clone(), materials.clone());
    let mut seen: Vec<u8> = materials.clone();
    seen.sort();
    seen.dedup();
    let n = bs.len();
    for &m in &seen {
        let of: Vec<&Bx> = boxes.iter().zip(&materials).filter(|(_, &k)| k == m).map(|(b, _)| b).collect();
        let hull = of.iter().fold(*of[0], |h, b| Bx {
            min: [0, 1, 2].map(|k| h.min[k].min(b.min[k])),
            max: [0, 1, 2].map(|k| h.max[k].max(b.max[k])),
        });
        bs.push(hull);
        ms.push(m);
    }
    World { boxes: bs, materials: ms, body_only: (n..n + seen.len()).collect(), floor, ..Default::default() }
}

#[test]
fn overlapping_boxes_of_one_material_cost_as_one_solid_and_touching_ones_as_two() {
    let box_at = |x0: f64, x1: f64| Bx { min: [x0, 0.0, -2.0], max: [x1, 3.0, 2.0] };
    let world = |b: &[(f64, f64, &str)]| {
        piece(b.iter().map(|&(a, z, _)| box_at(a, z)).collect(), b.iter().map(|&(_, _, m)| mat(m)).collect(), 0.0)
    };
    let (e, r) = (ENTRY[mat("fabric") as usize], RESIST[mat("fabric") as usize]);
    let (_, passes, b) = fly(&world(&[(10.0, 10.3, "fabric"), (10.1, 10.4, "fabric")]), STRONG, ALONG);
    assert!(
        passes.len() == 1
            && (b.left - (240.0 - e - 0.4 * r)).abs() < 1e-9
            && (passes[0].entry[0] - 10.0).abs() < 1e-9
            && (passes[0].exit[0] - 10.4).abs() < 1e-9,
        "{passes:?} {}",
        b.left
    );
    let (_, passes, b) = fly(&world(&[(10.0, 10.4, "fabric"), (10.1, 10.2, "fabric")]), STRONG, ALONG);
    assert!(passes.len() == 1 && (b.left - (240.0 - e - 0.4 * r)).abs() < 1e-9, "{passes:?} {}", b.left);
    let (_, passes, b) = fly(&world(&[(10.0, 10.2, "fabric"), (10.2, 10.4, "fabric")]), STRONG, ALONG);
    assert!(passes.len() == 2 && (b.left - (240.0 - 2.0 * (e + 0.2 * r))).abs() < 1e-9, "{passes:?} {}", b.left);
    let (_, passes, b) = fly(&world(&[(10.0, 10.3, "fabric"), (10.2, 10.25, "wood")]), STRONG, ALONG);
    assert!(passes.len() == 2 && (b.left - (240.0 - (e + 0.3 * r) - 30.0)).abs() < 1e-9, "{passes:?} {}", b.left);
    let panes: Vec<(f64, f64, &str)> =
        (0..2 * MAX_PASSES).map(|k| (5.0 + k as f64 * 0.005, 5.01 + k as f64 * 0.005, "glass")).collect();
    let (_, passes, _) = fly(&world(&panes), STRONG, ALONG);
    assert_eq!(passes.len(), 1, "{passes:?}");
}

#[test]
fn overlapping_boxes_cost_the_same_wherever_a_tick_ends() {
    let spec = ROUND;
    for k in 0..=40 {
        let d = spec.instant - 3.0 + k as f64 * 0.1;
        let w = piece(
            vec![
                Bx { min: [d, 0.0, -2.0], max: [d + 2.0, 3.0, 2.0] },
                Bx { min: [d + 0.5, 0.0, -2.0], max: [d + 2.5, 3.0, 2.0] },
            ],
            vec![mat("fabric"); 2],
            0.0,
        );
        let (_, passes, b) = fly(&w, ROUND, ALONG);
        assert!(passes.len() == 1 && (b.left - 49.0).abs() < 0.01, "d {d}: {passes:?} {}", b.left);
    }
}

#[test]
fn a_tick_ending_in_the_air_between_one_solid_s_boxes_pays_no_second_entry() {
    let l = vec![Bx { min: [0.0, 0.0, 0.0], max: [1.0, 3.0, 0.2] }, Bx { min: [0.0, 0.0, 0.0], max: [0.2, 3.0, 1.0] }];
    let w = piece(l.clone(), vec![mat("fabric"); 2], -50.0);
    let s = 1.0 / 2f64.sqrt();
    let (u, p) = ([s, 0.0, -s], [0.25, 1.5, 0.25]);
    let spec = ROUND;
    let i = spec.instant;
    let mut seen: Option<(usize, f64)> = None;
    for k in -60..=60 {
        let back = i + k as f64 * 0.01;
        let mut b = shoot(p[0] - back * u[0], p[1], p[2] - back * u[2], u[0], u[1], u[2], spec);
        let (mut n, mut pp) = (0, Passes::default());
        for _ in 0..400 {
            let h = advance_through(&mut b, 1.0 / 64.0, &w, &mut pp);
            n += pp.n;
            if h.is_some() || b.age > BULLET_LIFE {
                break;
            }
        }
        match seen {
            None => seen = Some((n, b.left)),
            Some((n0, l0)) => assert!(
                n == n0 && (b.left - l0).abs() < 1e-6,
                "{spec:?} back {back}: {n} passes, {} left; elsewhere {n0}, {l0}",
                b.left
            ),
        }
    }
    assert_eq!(seen.unwrap().0, 1, "{spec:?}: the L is one solid");

    let walls = World { boxes: l, materials: vec![mat("fabric"); 2], floor: -50.0, ..Default::default() };
    let mut b = shoot(p[0] - 5.0 * u[0], p[1], p[2] - 5.0 * u[2], u[0], u[1], u[2], ROUND);
    let (mut n, mut pp) = (0, Passes::default());
    for _ in 0..400 {
        let h = advance_through(&mut b, 1.0 / 64.0, &walls, &mut pp);
        n += pp.n;
        if h.is_some() || b.age > BULLET_LIFE {
            break;
        }
    }
    assert_eq!(n, 2, "walls at a corner are two solids");
}

fn shot(w: &World, spec: BulletSpec, o: [f64; 3], u: [f64; 3]) -> (usize, f64) {
    let mut b = shoot(o[0], o[1], o[2], u[0], u[1], u[2], spec);
    let (mut n, mut pp) = (0, Passes::default());
    for _ in 0..400 {
        let h = advance_through(&mut b, 1.0 / 64.0, w, &mut pp);
        n += pp.n;
        if h.is_some() || b.age > BULLET_LIFE {
            break;
        }
    }
    (n, b.left)
}

#[test]
fn a_piece_s_boxes_join_across_air_up_to_join_and_no_further() {
    let l = vec![Bx { min: [0.0, 0.0, 0.0], max: [1.0, 3.0, 0.2] }, Bx { min: [0.0, 0.0, 0.0], max: [0.2, 3.0, 1.0] }];
    let w = piece(l, vec![mat("fabric"); 2], -50.0);
    let s = 1.0 / 2f64.sqrt();
    let u = [s, 0.0, -s];
    for (air, want) in [(0.24, 1), (0.26, 2)] {
        let c = (air / 2f64.sqrt() + 0.4) / 2.0;
        let i = ROUND.instant;
        for k in -30..=30 {
            let back = i + k as f64 * 0.02;
            let (n, _) = shot(&w, ROUND, [c - back * u[0], 1.5, c - back * u[2]], u);
            assert_eq!(n, want, "air {air}, back {back}");
        }
    }
}

#[test]
fn a_round_fired_from_the_air_beside_a_piece_s_box_pays_for_the_next_it_enters() {
    let (a, b) = (Bx { min: [0.0, 0.0, 0.0], max: [1.0, 3.0, 0.2] }, Bx { min: [0.0, 0.0, 0.0], max: [0.2, 3.0, 1.0] });
    let both = piece(vec![a, b], vec![mat("fabric"); 2], -50.0);
    let alone = piece(vec![a], vec![mat("fabric")], -50.0);
    let s = 1.0 / 2f64.sqrt();
    let z = 2.0 * (0.2 / 2f64.sqrt() + 0.4) / 2.0 - 0.2;
    let (o, u) = ([0.2 + 0.05 * s, 1.5, z - 0.05 * s], [s, 0.0, -s]);
    let spec = ROUND;
    let (got, want) = (shot(&both, spec, o, u), shot(&alone, spec, o, u));
    assert!(
        got.0 == want.0 && (got.1 - want.1).abs() < 1e-9,
        "{spec:?}: {got:?} with the arm behind, {want:?} without"
    );
}

fn chord(o: [f64; 3], d: [f64; 3], b: &Bx) -> Option<(f64, f64)> {
    let (mut lo, mut hi) = (f64::NEG_INFINITY, f64::INFINITY);
    for k in 0..3 {
        if d[k].abs() < 1e-12 {
            if o[k] < b.min[k] || o[k] > b.max[k] {
                return None;
            }
            continue;
        }
        let (a, z) = ((b.min[k] - o[k]) / d[k], (b.max[k] - o[k]) / d[k]);
        lo = lo.max(a.min(z));
        hi = hi.min(a.max(z));
    }
    (lo < hi).then_some((lo, hi))
}
fn through(
    bs: &[Bx],
    m: &str,
    hollow: bool,
    spec: BulletSpec,
    o: [f64; 3],
    d: [f64; 3],
) -> (Vec<holdfast_sim::ballistics::Pass>, f64) {
    let mut w = piece(bs.to_vec(), vec![mat(m); bs.len()], -50.0);
    if hollow {
        w.hollow = (0..bs.len()).collect()
    }
    let mut b = shoot(o[0], o[1], o[2], d[0], d[1], d[2], spec);
    let (mut all, mut p) = (Vec::new(), Passes::default());
    for _ in 0..8 {
        let hit = advance_through(&mut b, 1.0 / 64.0, &w, &mut p);
        all.extend_from_slice(&p.at[..p.n]);
        if hit.is_some() || b.age > BULLET_LIFE {
            break;
        }
    }
    (all, b.left)
}

#[test]
fn a_plate_turned_off_a_right_angle_is_one_plate() {
    let sm = mat("sheet_metal");
    let (e, r) = (ENTRY[sm as usize], RESIST[sm as usize]);
    for deg in [30f64, 45.0] {
        let (s, c) = (deg.to_radians().sin(), deg.to_radians().cos());
        let cell = 0.05 / s;
        let (nx, nz) = ((3.0 / cell).ceil() as usize, (0.2 / cell).ceil() as usize);
        let mut bs = Vec::new();
        for i in 0..nx {
            for k in 0..nz {
                let (x0, x1) = (-1.5 + 3.0 * i as f64 / nx as f64, -1.5 + 3.0 * (i + 1) as f64 / nx as f64);
                let (z0, z1) = (-0.1 + 0.2 * k as f64 / nz as f64, -0.1 + 0.2 * (k + 1) as f64 / nz as f64);
                let p = [(x0, z0), (x1, z0), (x0, z1), (x1, z1)].map(|(x, z)| (x * c - z * s, x * s + z * c));
                let (lx, hx) = (
                    p.iter().map(|q| q.0).fold(f64::INFINITY, f64::min),
                    p.iter().map(|q| q.0).fold(f64::NEG_INFINITY, f64::max),
                );
                let (lz, hz) = (
                    p.iter().map(|q| q.1).fold(f64::INFINITY, f64::min),
                    p.iter().map(|q| q.1).fold(f64::NEG_INFINITY, f64::max),
                );
                bs.push(Bx { min: [lx, 0.0, lz], max: [hx, 2.0, hz] });
            }
        }
        let n = bs.len();
        let w = piece(bs, vec![sm; n], -50.0);
        for off in [0f64, 60.0, 75.0] {
            let (so, co) = (off.to_radians().sin(), off.to_radians().cos());
            let d = [-s * co + c * so, 0.0, c * co + s * so];
            let (passes, hit, left) = flown(&w, ROUND, [-5.0 * d[0], 1.0, -5.0 * d[2]], d);
            assert!(
                passes.len() == 1 && hit.is_none_or(|h| h.box_ < 0) && 100.0 - left < e + (0.2 / co + 0.3) * r,
                "turned {deg}, {off} off square: {passes:?} left {left}"
            );
        }
    }
}

#[test]
fn a_hollow_box_costs_its_two_skins_wherever_a_tick_ends_in_it() {
    let spec = STRONG;
    let want = spec.power - 2.0 * ENTRY[5] - 2.0 * SKIN[5] * RESIST[5];
    let mut ended_inside = 0;
    for k in 0..=80 {
        let d = spec.instant - 3.0 + k as f64 * 0.05;
        let mut w = slabs(&[(d, 2.438, "sheet_metal")]);
        w.hollow = vec![0];
        let (_, passes, b) = fly(&w, STRONG, ALONG);
        assert!(
            passes.len() == 1 && (b.left - want).abs() < 1e-9,
            "at {d}: {passes:?} leaving {}, want {want}",
            b.left
        );
        if spec.instant > d && spec.instant < d + 2.438 {
            ended_inside += 1
        }
    }
    assert!(ended_inside > 40, "{ended_inside}");
}

#[test]
fn a_world_file_s_hollow_marks_are_read_and_checked() {
    use holdfast_sim::world_from_flat;
    let file = |named: bool, tail: &[f64]| {
        let mut f = vec![0.0, 0.0, 2.0, 0.0, 0.0, 0.0, 1.0, 1.0, 1.0, 2.0, 0.0, 0.0, 3.0, 1.0, 1.0, 0.0, 0.0, 0.0];
        if named {
            f.extend([2.0, 4.0, 5.0])
        }
        f.extend_from_slice(tail);
        world_from_flat(&f)
    };
    let none: Vec<usize> = Vec::new();
    assert_eq!(file(true, &[]).unwrap().hollow, none, "no list");
    assert_eq!(file(true, &[0.0]).unwrap().hollow, none, "a list of none");
    assert_eq!(file(true, &[1.0, 1.0]).unwrap().hollow, vec![1]);
    assert_eq!(file(true, &[2.0, 0.0, 1.0]).unwrap().hollow, vec![0, 1]);
    for bad in
        [&[1.0, 2.0][..], &[1.0, -1.0], &[1.0, 0.5], &[2.0, 1.0, 0.0], &[2.0, 1.0, 1.0], &[2.0, 1.0], &[1.0, 1.0, 7.0]]
    {
        assert!(file(true, bad).is_none(), "{bad:?} is refused");
    }
    let bare = file(false, &[]).unwrap();
    assert!(bare.materials.is_empty() && bare.hollow.is_empty());
    assert!(file(false, &[1.0, 1.0]).is_none());
}

#[test]
fn the_world_hash_changes_when_only_the_hollow_marks_do() {
    use holdfast_sim::world::world_hash;
    let with = |hollow: Vec<usize>| {
        let mut w = slabs(&[(10.0, 1.0, "sheet_metal"), (20.0, 1.0, "sheet_metal")]);
        w.hollow = hollow;
        world_hash(&w)
    };
    let all = [with(vec![]), with(vec![0]), with(vec![1]), with(vec![0, 1])];
    for i in 0..all.len() {
        for j in 0..i {
            assert_ne!(all[i], all[j], "marks {i} and {j} hash alike")
        }
    }
    assert_eq!(with(vec![1]), with(vec![1]));
}

fn flown(
    w: &World,
    spec: BulletSpec,
    o: [f64; 3],
    d: [f64; 3],
) -> (Vec<holdfast_sim::ballistics::Pass>, Option<Hit>, f64) {
    let mut b = shoot(o[0], o[1], o[2], d[0], d[1], d[2], spec);
    let (mut all, mut p) = (Vec::new(), Passes::default());
    for _ in 0..400 {
        let hit = advance_through(&mut b, 1.0 / 64.0, w, &mut p);
        all.extend_from_slice(&p.at[..p.n]);
        if hit.is_some() || b.age > BULLET_LIFE {
            return (all, hit, b.left);
        }
    }
    panic!("the bullet never stopped")
}
fn boxes(bs: &[([f64; 3], [f64; 3], &str, bool)]) -> World {
    World {
        boxes: bs.iter().map(|b| Bx { min: b.0, max: b.1 }).collect(),
        materials: bs.iter().map(|b| mat(b.2)).collect(),
        hollow: (0..bs.len()).filter(|&i| bs[i].3).collect(),
        floor: -100.0,
        ..Default::default()
    }
}
const SQUARE: [f64; 3] = [1.0, 0.0, 0.0];
fn off_square(deg: f64) -> [f64; 3] {
    let r = deg.to_radians();
    [r.cos(), 0.0, r.sin()]
}
fn steel_wall(t: f64) -> ([f64; 3], [f64; 3], &'static str, bool) {
    ([10.0, -50.0, -50.0], [10.0 + t, 50.0, 50.0], "sheet_metal", false)
}

#[test]
fn an_unmarked_plate_costs_one_entry_and_its_metres_at_any_slant() {
    let (e, r) = (ENTRY[mat("sheet_metal") as usize], RESIST[mat("sheet_metal") as usize]);
    for (deg, t) in [(0.0, 0.3), (60.0, 0.3), (75.0, 0.3), (60.0, 0.2), (70.0, 0.56)] {
        let (passes, hit, left) = flown(&boxes(&[steel_wall(t)]), ROUND, [0.0, 1.5, 0.0], off_square(deg));
        let crossed = t / deg.to_radians().cos();
        assert!(
            passes.len() == 1 && hit.is_none_or(|h| h.box_ < 0) && (left - (100.0 - e - crossed * r)).abs() < 1e-6,
            "{t} m at {deg}°: {passes:?} left {left}"
        );
    }
    let deck = boxes(&[([-50.0, 2.0, -50.0], [50.0, 2.15, 50.0], "sheet_metal", false)]);
    let r12 = 12f64.to_radians();
    let (passes, _, left) = flown(&deck, ROUND, [0.0, 1.5, 0.0], [r12.cos(), r12.sin(), 0.0]);
    assert!(
        passes.len() == 1 && (left - (100.0 - e - 0.15 / r12.sin() * r)).abs() < 0.05,
        "the deck at 12°: {passes:?} left {left}"
    );
    for deg in [0.0, 30.0, 60.0] {
        let (_, _, left) = flown(&boxes(&[steel_wall(0.7)]), STRONG, [0.0, 1.5, 0.0], off_square(deg));
        assert!(240.0 - left >= 2.0 * e - 1e-9, "0.7 m at {deg}°: cost {}", 240.0 - left);
    }
}

#[test]
fn touching_or_overlapping_boxes_of_plain_steel_are_one_wall_wherever_a_tick_ends() {
    let (e, r) = (ENTRY[mat("sheet_metal") as usize], RESIST[mat("sheet_metal") as usize]);
    let i = STRONG.instant;
    for at in [10.0, i - 0.05, i - 0.1, i - 0.15, i - 0.1 - 1e-9] {
        let w = boxes(&[
            ([at, -2.0, -2.0], [at + 0.1, 3.0, 2.0], "sheet_metal", false),
            ([at + 0.1, -2.0, -2.0], [at + 0.2, 3.0, 2.0], "sheet_metal", false),
        ]);
        let (passes, _, left) = flown(&w, STRONG, [0.0, 1.5, 0.0], SQUARE);
        assert!(
            passes.len() == 1 && (left - (240.0 - e - 0.2 * r)).abs() < 1e-6,
            "cells at {at}: {passes:?} left {left}"
        );
    }
}

#[test]
fn a_seam_a_tick_ends_in_is_one_wall_and_one_pass() {
    let (e, r) = (ENTRY[mat("sheet_metal") as usize], RESIST[mat("sheet_metal") as usize]);
    let i = STRONG.instant;
    for at in [i - 0.1 - 0.0015, i - 0.05, i - 0.15] {
        let w = boxes(&[
            ([at, -2.0, -2.0], [at + 0.1, 3.0, 2.0], "sheet_metal", false),
            ([at + 0.103, -2.0, -2.0], [at + 0.203, 3.0, 2.0], "sheet_metal", false),
        ]);
        let (passes, _, left) = flown(&w, STRONG, [0.0, 1.5, 0.0], SQUARE);
        assert!(
            passes.len() == 1
                && (passes[0].exit[0] - (at + 0.203)).abs() < 1e-6
                && (left - (240.0 - e - 0.2 * r)).abs() < 1e-6,
            "gapped cells at {at}: {passes:?} left {left}"
        );
    }
    for gap in [0.0, 0.003] {
        let z = 10.1 * 60f64.to_radians().tan();
        let w = boxes(
            &[([10.0, -2.0, -50.0], [10.2, 3.0, z]), ([10.0, -2.0, z + gap], [10.2, 3.0, 50.0])]
                .map(|(a, b)| (a, b, "sheet_metal", false)),
        );
        let (passes, _, left) = flown(&w, ROUND, [0.0, 1.5, 0.0], off_square(60.0));
        assert!(
            passes.len() == 1 && (left - (100.0 - e - 0.4 * r)).abs() < 0.05,
            "the seam, {gap} m: {passes:?} left {left}"
        );
    }
    let w = boxes(&[
        ([10.0, 1.47, -0.03], [11.2, 1.52, 0.03], "sheet_metal", false),
        ([11.14, 1.47, -1.2], [11.2, 1.52, 0.03], "sheet_metal", false),
    ]);
    let (passes, _, left) = flown(&w, STRONG, [0.0, 1.5, 0.0], SQUARE);
    assert!(
        passes.len() == 1 && (left - (240.0 - e - 1.2 * r)).abs() < 1e-6,
        "the pipes' corner: {passes:?} left {left}"
    );
}

#[test]
fn a_railing_corner_in_its_body_only_box_pays_its_entry() {
    let (e, r) = (ENTRY[mat("sheet_metal") as usize], RESIST[mat("sheet_metal") as usize]);
    let pipes = vec![
        Bx { min: [10.0, 1.47, -0.03], max: [11.2, 1.52, 0.03] },
        Bx { min: [11.14, 1.47, -1.2], max: [11.2, 1.52, 0.03] },
    ];
    let w = piece(pipes, vec![mat("sheet_metal"); 2], -100.0);
    let (passes, _, left) = flown(&w, STRONG, [11.17, 1.5, 5.0], [0.0, 0.0, -1.0]);
    assert!(
        passes.len() == 1 && (left - (240.0 - e - 1.23 * r)).abs() < 1e-6,
        "into the railing's corner: {passes:?} left {left}"
    );
}

#[test]
fn a_box_inside_a_plate_leaves_the_pass_at_the_plate_s_far_side() {
    let (e, r) = (ENTRY[mat("sheet_metal") as usize], RESIST[mat("sheet_metal") as usize]);
    let w = boxes(&[
        ([10.0, 1.4, -1.0], [11.0, 1.6, 1.0], "sheet_metal", false),
        ([10.2, 1.45, -0.5], [10.5, 1.55, 0.5], "sheet_metal", false),
    ]);
    let (passes, _, left) = flown(&w, STRONG, [0.0, 1.5, 0.0], SQUARE);
    assert!(
        passes.len() == 1 && (passes[0].exit[0] - 11.0).abs() < 1e-6 && (left - (240.0 - e - 1.0 * r)).abs() < 1e-6,
        "a box inside a plate: {passes:?} left {left}"
    );
}

#[test]
fn a_plate_then_a_piece_further_on_are_two_passes() {
    let (e, r) = (ENTRY[mat("sheet_metal") as usize], RESIST[mat("sheet_metal") as usize]);
    let sm = mat("sheet_metal");
    let w = World {
        boxes: vec![
            Bx { min: [5.0, -2.0, -2.0], max: [5.1, 3.0, 2.0] },
            Bx { min: [10.0, 1.0, -0.5], max: [10.3, 2.0, 0.5] },
            Bx { min: [10.0, 1.2, -0.3], max: [10.2, 1.8, 0.3] },
            Bx { min: [10.0, 1.0, -0.5], max: [10.3, 2.0, 0.5] },
        ],
        materials: vec![sm; 4],
        body_only: vec![3],
        floor: -100.0,
        ..Default::default()
    };
    let (passes, _, left) = flown(&w, STRONG, [0.0, 1.5, 0.0], SQUARE);
    assert!(
        passes.len() == 2
            && (passes[0].exit[0] - 5.1).abs() < 1e-6
            && (passes[1].entry[0] - 10.0).abs() < 1e-6
            && (left - (240.0 - 2.0 * e - 0.4 * r)).abs() < 1e-6,
        "a plate then a piece: {passes:?} left {left}"
    );
}

#[test]
fn steel_a_gap_away_and_touching_containers_stay_two() {
    let e = ENTRY[mat("sheet_metal") as usize];
    let w = boxes(&[
        ([10.0, -2.0, -2.0], [10.1, 3.0, 2.0], "sheet_metal", false),
        ([10.11, -2.0, -2.0], [10.21, 3.0, 2.0], "sheet_metal", false),
    ]);
    assert_eq!(flown(&w, STRONG, [0.0, 1.5, 0.0], SQUARE).0.len(), 2, "a centimetre apart");
    let w = boxes(&[
        ([10.0, -2.0, -2.0], [12.438, 3.0, 2.0], "sheet_metal", true),
        ([12.438, -2.0, -2.0], [14.876, 3.0, 2.0], "sheet_metal", true),
    ]);
    let (passes, _, left) = flown(&w, STRONG, [0.0, 1.5, 0.0], SQUARE);
    assert!(passes.len() < 2 || 240.0 - left >= 4.0 * e - 1e-9, "two containers: {passes:?} left {left}");
}

#[test]
fn a_tick_ending_in_a_piece_s_first_box_pays_a_box_touching_its_far_side_once() {
    for m in ["sheet_metal", "wood"] {
        let at = |x0: f64| {
            let b = |a: f64, z: f64| Bx { min: [x0 + a, -2.0, -2.0], max: [x0 + z, 3.0, 2.0] };
            World {
                boxes: vec![b(0.0, 0.10), b(0.05, 0.15), b(0.15, 0.20), b(0.0, 0.15)],
                materials: vec![mat(m); 4],
                body_only: vec![3],
                floor: -100.0,
                ..Default::default()
            }
        };
        for spec in [STRONG, ROUND] {
            let (p0, _, l0) = flown(&at(10.0), spec, [0.0, 1.5, 0.0], SQUARE);
            let n = if spec.power < 240.0 && m == "wood" { 0 } else { 1 };
            assert_eq!(p0.len(), n, "{m} {spec:?} in one tick: {p0:?}");
            for k in 0..20 {
                let off = k as f64 * 0.005;
                let (p, _, l) = flown(&at(spec.instant - off), spec, [0.0, 1.5, 0.0], SQUARE);
                assert!(
                    p.len() == n && (l - l0).abs() < 1e-6,
                    "{m} {spec:?}, the tick ending {off} m into B1: {p:?} left {l}; in one tick {l0}"
                );
            }
        }
    }
}

fn passes_all(w: &World, d: [f64; 3]) -> bool {
    let l = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
    let (_, hit, _) = flown(w, ROUND, [-20.0 * d[0] / l, -20.0 * d[1] / l, -20.0 * d[2] / l], d);
    hit.is_none_or(|h| h.box_ < 0)
}

#[test]
fn one_steel_wall_passes_the_round_and_a_container_a_drum_or_a_skip_stops_it() {
    let st = |a: [f64; 3], b: [f64; 3]| (a, b, "sheet_metal", false);
    let skip = vec![([-0.98, -0.69, -0.58], [0.98, 0.69, 0.58], "sheet_metal", true)];
    let down = |deg: f64| -> [f64; 3] {
        let r = deg.to_radians();
        [r.sin(), -r.cos(), 0.0]
    };
    let flat = |deg: f64| -> [f64; 3] {
        let r = deg.to_radians();
        [r.cos(), 0.0, r.sin()]
    };
    let rows: Vec<(&str, Vec<([f64; 3], [f64; 3], &str, bool)>, [f64; 3], bool)> = vec![
        ("container square", vec![([-1.219, -1.3, -50.0], [1.219, 1.3, 50.0], "sheet_metal", true)], flat(0.0), false),
        ("container 60°", vec![([-1.219, -1.3, -50.0], [1.219, 1.3, 50.0], "sheet_metal", true)], flat(60.0), false),
        ("warehouse wall square", vec![st([-0.15, -50.0, -50.0], [0.15, 50.0, 50.0])], flat(0.0), true),
        ("warehouse wall 60°", vec![st([-0.15, -50.0, -50.0], [0.15, 50.0, 50.0])], flat(60.0), true),
        ("bulwark square", vec![st([-0.1, -50.0, -50.0], [0.1, 50.0, 50.0])], flat(0.0), true),
        ("bulwark 60°", vec![st([-0.1, -50.0, -50.0], [0.1, 50.0, 50.0])], flat(60.0), true),
        (
            "bulwark seam square",
            vec![st([-0.1, -50.0, -50.0], [0.1, 50.0, 0.0]), st([-0.1, -50.0, 0.0], [0.1, 50.0, 50.0])],
            flat(0.0),
            true,
        ),
        (
            "bulwark seam 60°",
            vec![st([-0.1, -50.0, -50.0], [0.1, 50.0, 0.0]), st([-0.1, -50.0, 0.0], [0.1, 50.0, 50.0])],
            flat(60.0),
            true,
        ),
        ("tower deck from below square", vec![st([-50.0, -0.075, -50.0], [50.0, 0.075, 50.0])], [0.0, 1.0, 0.0], true),
        (
            "tower deck from below 12°",
            vec![st([-50.0, -0.075, -50.0], [50.0, 0.075, 50.0])],
            [12f64.to_radians().cos(), 12f64.to_radians().sin(), 0.0],
            true,
        ),
        ("crate square", vec![([-0.45, -0.5, -0.55], [0.45, 0.5, 0.55], "wood", true)], flat(0.0), true),
        ("crate 60°", vec![([-0.45, -0.5, -0.55], [0.45, 0.5, 0.55], "wood", true)], flat(60.0), true),
        ("reel square", vec![([-0.65, -0.65, -0.4], [0.65, 0.65, 0.4], "wood", false)], flat(0.0), false),
        ("reel 60°", vec![([-0.65, -0.65, -0.4], [0.65, 0.65, 0.4], "wood", false)], flat(60.0), false),
        ("drum square", vec![([-0.3, -0.45, -0.3], [0.3, 0.45, 0.3], "sheet_metal", true)], flat(0.0), false),
        ("drum 60°", vec![([-0.3, -0.45, -0.3], [0.3, 0.45, 0.3], "sheet_metal", true)], flat(60.0), false),
        ("skip from the side square", skip.clone(), flat(0.0), false),
        ("skip from the side 60°", skip.clone(), flat(60.0), false),
        ("skip from above square", skip.clone(), down(0.0), false),
        ("skip from above 30°", skip.clone(), down(30.0), false),
        ("skip from above 60°", skip, down(60.0), false),
        ("railing pipe square", vec![st([-0.03, -0.022, -50.0], [0.03, 0.022, 50.0])], flat(0.0), true),
        ("railing pipe 60°", vec![st([-0.03, -0.022, -50.0], [0.03, 0.022, 50.0])], flat(60.0), true),
    ];
    let mut rows: Vec<(&str, World, [f64; 3], bool)> =
        rows.into_iter().map(|(what, bs, d, want)| (what, boxes(&bs), d, want)).collect();
    let corner = vec![
        Bx { min: [-1.2, -0.025, -0.03], max: [0.03, 0.025, 0.03] },
        Bx { min: [-0.03, -0.025, -0.03], max: [0.03, 0.025, 1.2] },
    ];
    rows.push(("railing corner", piece(corner, vec![mat("sheet_metal"); 2], -100.0), [0.0, 0.0, 1.0], true));
    let mut bad = Vec::new();
    for (what, w, d, want) in rows {
        let got = passes_all(&w, d);
        if got != want {
            bad.push(format!("{what}: passes {got}"))
        }
    }
    assert!(bad.is_empty(), "{bad:#?}");
}

fn at_edge(bs: &[Bx], m: &str, p: [f64; 3], d: [f64; 3]) -> (Option<f64>, f64) {
    let l = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
    let d = d.map(|v| v / l);
    let o = [0, 1, 2].map(|k| p[k] - 20.0 * d[k]);
    let mut spans: Vec<(f64, f64)> = bs.iter().filter_map(|b| chord(o, d, b)).collect();
    spans.sort_by(|a, b| a.0.total_cmp(&b.0));
    let inside =
        spans.iter().fold((0.0, f64::NEG_INFINITY), |(n, e), &(a, z)| (n + (z - a.max(e)).max(0.0), e.max(z))).0;
    let (passes, _) = through(bs, m, true, ROUND, o, d);
    assert!(passes.len() <= 1, "{passes:?}");
    (passes.first().map(|q| q.kept), inside)
}
fn near_kept(got: Option<f64>, cost: f64, what: &str) {
    let p = ROUND.power;
    let want = (p - cost >= 0.05 * p).then(|| 1.0 - cost / p);
    let ok = match (got, want) {
        (None, None) => true,
        (Some(g), Some(w)) => (g - w).abs() < 1e-3,
        _ => false,
    };
    assert!(ok, "{what}: kept {got:?}, wanted {want:?}");
}
const FORTY: Bx = Bx { min: [0.0, 0.0, 0.0], max: [12.19, 2.59, 2.438] };
const ONE_SKIN: f64 = 60.04;
const TWO_SKINS: f64 = 120.04;

#[test]
fn a_container_s_corners_and_lips_pass_a_rifle_and_its_middle_stops_it() {
    let s = std::f64::consts::FRAC_1_SQRT_2;
    let cases = [
        ("the middle, square", [6.0, 1.3, 0.0], [0.0, 0.0, 1.0], TWO_SKINS),
        ("the upright corner at 45 deg", [12.19 - 0.15, 1.3, 0.0], [s, 0.0, s], ONE_SKIN),
        ("the far top lip from above", [6.0, 2.59, 2.438 - 0.2], [0.0, -0.05, 1.0], ONE_SKIN),
        ("the far bottom edge from below", [6.0, 0.0, 2.438 - 0.2], [0.0, 0.05, 1.0], ONE_SKIN),
    ];
    for (what, p, d, want) in cases {
        let (got, _) = at_edge(&[FORTY], "sheet_metal", p, d);
        near_kept(got, want, what);
    }
}

#[test]
fn a_container_corner_passes_a_rifle_only_while_the_line_crosses_less_than_the_edge_chord() {
    let s = std::f64::consts::FRAC_1_SQRT_2;
    let (mut short, mut long) = (0, 0);
    for k in 1..60 {
        let a = k as f64 * 0.01;
        let (got, inside) = at_edge(&[FORTY], "sheet_metal", [12.19 - a, 1.3, 0.0], [s, 0.0, s]);
        if (inside - EDGE_CHORD).abs() < 1e-6 {
            continue;
        }
        let want = if inside < EDGE_CHORD {
            short += 1;
            ONE_SKIN
        } else {
            long += 1;
            TWO_SKINS
        };
        near_kept(got, want, &format!("{a} m in from the corner, {inside:.3} m inside"));
    }
    assert!(short >= 15 && long >= 30, "{short} short, {long} long");
}
