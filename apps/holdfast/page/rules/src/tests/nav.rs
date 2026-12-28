use holdfast_sim::movement::*;
use holdfast_sim::nav::*;
use holdfast_sim::world::{build_world, test_world_spec};

fn lcg(seed: &mut u32) -> f64 {
    *seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
    *seed as f64 / 4294967296.0
}
fn town() -> (World, Nav) {
    let w = build_world(test_world_spec());
    let nav = Nav::build(&w, -60.0, 230.0, -100.0, 100.0, &NAV);
    (w, nav)
}

fn walk(w: &World, nav: &Nav, from: u32, to: u32, sprint: bool) -> Result<f64, String> {
    let mut walk = Walk::new(nav, from, to).ok_or("no route")?;
    let route = nav.route(from, to).unwrap();
    let climbs = route.windows(2).filter(|p| nav.climbs[p[0] as usize].contains(&p[1])).count();
    let length: f64 = walk
        .corners
        .windows(2)
        .map(|p| {
            let (a, b) = (nav.places[p[0] as usize], nav.places[p[1] as usize]);
            (b.x - a.x).hypot(b.z - a.z)
        })
        .sum();
    let (a, b) = (nav.places[from as usize], nav.places[to as usize]);
    let mut s = spawn(a.x, a.y, a.z);
    let mut facing = 0.0f64;
    let limit = ((length / 3.0 + 6.0 + 4.0 * climbs as f64) / TICK) as u32;
    for t in 0..limit {
        match walk.input(nav, &s, facing, sprint) {
            Some(i) => {
                let turned = (i.yaw - facing).abs();
                assert!(turned <= TURN_RATE * TICK + 1e-9, "the view turned {turned} rad in a tick");
                facing = i.yaw;
                step(&mut s, &i, w, TICK)
            }
            None if (s.x - b.x).hypot(s.z - b.z) < TURN_AT + 0.05 && (s.y - b.y).abs() < 0.5 => {
                return Ok(f64::from(t) * TICK)
            }
            None => break,
        }
    }
    Err(format!("{climbs} climbs, {} plans, from ({:.1} {:.1} {:.1}) to ({:.1} {:.1} {:.1}), {length:.0} m: stopped at ({:.1} {:.1} {:.1})", walk.plans, a.x, a.y, a.z, b.x, b.y, b.z, s.x, s.y, s.z))
}

#[test]
fn a_body_stands_still_on_every_place_sampled() {
    let (w, nav) = town();
    let mut seed = 7;
    for _ in 0..2000 {
        let p = nav.places[(lcg(&mut seed) * nav.places.len() as f64) as usize];
        let mut s = spawn(p.x, p.y, p.z);
        for _ in 0..64 {
            step(
                &mut s,
                &MoveInput {
                    forward: 0.0,
                    right: 0.0,
                    yaw: 0.0,
                    jump: false,
                    mantle: false,
                    sprint: false,
                    walk: false,
                    stance: Stance::Stand,
                },
                &w,
                TICK,
            )
        }
        assert!(
            (s.x - p.x).hypot(s.z - p.z) < 0.05 && (s.y - p.y).abs() < 0.05 && s.grounded,
            "placed at {p:?}, came to rest at ({} {} {})",
            s.x,
            s.y,
            s.z
        );
    }
}

#[test]
fn the_town_is_mostly_one_piece() {
    let (_, nav) = town();
    let mut group = vec![u32::MAX; nav.places.len()];
    let mut sizes = Vec::new();
    for start in 0..nav.places.len() {
        if group[start] != u32::MAX {
            continue;
        }
        let (mut stack, mut n) = (vec![start as u32], 0usize);
        group[start] = sizes.len() as u32;
        while let Some(a) = stack.pop() {
            n += 1;
            for &b in nav.links[a as usize].iter().chain(&nav.climbs[a as usize]) {
                if b != NONE && group[b as usize] == u32::MAX {
                    group[b as usize] = sizes.len() as u32;
                    stack.push(b)
                }
            }
        }
        sizes.push(n);
    }
    sizes.sort_unstable_by(|a, b| b.cmp(a));
    println!(
        "{} places, {} groups reachable one way, largest {:?}",
        nav.places.len(),
        sizes.len(),
        &sizes[..sizes.len().min(6)]
    );
    println!("{} climbs", nav.climbs.iter().map(Vec::len).sum::<usize>());
    assert!(
        sizes[0] * 10 > nav.places.len() * 8,
        "the largest walkable piece is {} of {} places",
        sizes[0],
        nav.places.len()
    );
    assert!(nav.climbs.iter().map(Vec::len).sum::<usize>() > 0);
    for a in 0..nav.places.len() {
        for &b in nav.links[a].iter().chain(&nav.climbs[a]) {
            assert!(b == NONE || nav.zone[a] == nav.zone[b as usize], "{a} to {b}")
        }
    }
    let mut zones: Vec<u32> = nav.zone.to_vec();
    zones.sort_unstable();
    zones.dedup();
    assert!(zones.len() <= sizes.len(), "{} groups, {} reachable one way", zones.len(), sizes.len());
}

#[test]
fn a_body_following_a_route_arrives() {
    let (w, nav) = town();
    let (mut seed, mut tried, mut failed) = (11, 0, Vec::new());
    while tried < 300 {
        let (from, to) =
            ((lcg(&mut seed) * nav.places.len() as f64) as u32, (lcg(&mut seed) * nav.places.len() as f64) as u32);
        if nav.route(from, to).is_none() {
            continue;
        }
        tried += 1;
        if let Err(e) = walk(&w, &nav, from, to, tried % 2 == 0) {
            failed.push(e)
        }
    }
    for f in failed.iter().take(12) {
        println!("{f}")
    }
    assert!(failed.is_empty(), "{} of {tried} walks did not arrive", failed.len());
}

#[test]
fn a_body_arrives_on_decks_and_beside_walls() {
    let (w, nav) = town();
    let tight: Vec<u32> = (0..nav.places.len() as u32)
        .filter(|&n| nav.places[n as usize].deck || nav.links[n as usize].iter().filter(|&&l| l == NONE).count() >= 3)
        .collect();
    let decks = tight.iter().filter(|&&n| nav.places[n as usize].deck).count();
    let (mut seed, mut tried, mut failed, mut misses) = (23, 0, Vec::new(), 0);
    while tried < 400 && misses < 100_000 {
        let (from, to) = (
            tight[(lcg(&mut seed) * tight.len() as f64) as usize],
            tight[(lcg(&mut seed) * tight.len() as f64) as usize],
        );
        if nav.route(from, to).is_none() {
            misses += 1;
            continue;
        }
        tried += 1;
        if let Err(e) = walk(&w, &nav, from, to, tried % 2 == 0) {
            failed.push(e)
        }
    }
    println!("{} tight places, {decks} on decks; {tried} walks, {misses} pairs with no route", tight.len());
    for f in failed.iter().take(12) {
        println!("{f}")
    }
    assert!(tried == 400 && failed.is_empty(), "{} of {tried} walks did not arrive", failed.len());
}

#[test]
fn low_steps_are_walked_not_walled_and_a_body_in_a_nook_gets_out() {
    let (w, nav) = town();
    let on = |x: f64, z: f64| {
        let mut s = spawn(x, ground_at(&w, x, z) + 3.0, z);
        for _ in 0..128 {
            step(
                &mut s,
                &MoveInput {
                    forward: 0.0,
                    right: 0.0,
                    yaw: 0.0,
                    jump: false,
                    mantle: false,
                    sprint: false,
                    walk: false,
                    stance: Stance::Stand,
                },
                &w,
                TICK,
            )
        }
        s
    };
    let strip = on(0.0, 0.25);
    assert!(nav.at(strip.x, strip.y, strip.z).is_some(), "no place on the strip at {:?}", (strip.x, strip.y, strip.z));
    let (a, b) = (nav.at(-4.75, 0.0, 0.25).unwrap(), nav.at(5.25, 0.0, 0.25).unwrap());
    assert!(nav.route(a, b).unwrap().len() < 30, "across the strip takes {} places", nav.route(a, b).unwrap().len());
    let (west, east) = (on(109.0, 0.25), on(135.0, 0.25));
    let (a, b) = (nav.near(west.x, west.y, west.z).unwrap(), nav.near(east.x, east.y, east.z).unwrap());
    let route = nav.route(a, b).expect("a route over the bridge");
    let top = route.iter().map(|&p| nav.places[p as usize].y).fold(f64::MIN, f64::max);
    assert!(route.len() < 80 && top > west.y + 1.0, "{} places, highest {top}", route.len());
    walk(&w, &nav, a, b, true).expect("a body crosses the bridge");
    let land = Nav::build(&w, -60.0, 230.0, -100.0, 100.0, &NavRules { cell: 2.0, ..NAV });
    let mut s = on(-4.37, 3.86);
    let to = land.at(-41.0, ground_at(&w, -41.0, -41.0), -41.0).expect("a far place");
    let from = land.near(s.x, s.y, s.z).expect("a place to plan from");
    let (mut walker, mut facing, mut done) = (Walk::new(&land, from, to).expect("a route"), 0.0, None);
    for t in 0..64 * 60 {
        match walker.input(&land, &s, facing, true) {
            Some(i) => {
                facing = i.yaw;
                step(&mut s, &i, &w, TICK)
            }
            None => {
                done = Some(t);
                break;
            }
        }
    }
    let end = land.places[to as usize];
    assert!(done.is_some(), "still planning after a minute at ({:.1} {:.1}), {} plans", s.x, s.z, walker.plans);
    assert!(
        (s.x - end.x).hypot(s.z - end.z) < 2.5 || walker.lost,
        "stopped at ({:.1} {:.1}) neither there nor lost",
        s.x,
        s.z
    );
    assert!(walker.input(&land, &s, facing, true).is_none(), "done stays done");
}

#[test]
fn zones_answer_no_way_between_groups_that_nothing_joins() {
    let flat = |boxes: Vec<Bx>| World { boxes, floor: 0.0, terrain: None, ..Default::default() };
    let bx = |min: [f64; 3], max: [f64; 3]| Bx { min, max };
    let wall = vec![
        bx([-20.0, 0.0, -0.5], [0.0, 3.0, 0.5]),
        bx([2.0, 0.0, -0.5], [16.0, 3.0, 0.5]),
        bx([18.0, 0.0, -0.5], [20.0, 3.0, 0.5]),
        bx([-15.0, 0.0, 8.0], [-12.0, 4.0, 11.0]),
    ];
    let planned = flat(wall.clone());
    let nav = Nav::build(&planned, -20.0, 20.0, -15.0, 15.0, &NAV);
    let (a, b) = (nav.at(1.0, 0.0, 8.0).unwrap(), nav.at(1.0, 0.0, -8.0).unwrap());
    let top = nav.at(-13.5, 4.0, 9.5).expect("a place on the platform");
    assert!(nav.zone[a as usize] == nav.zone[b as usize] && nav.zone[a as usize] != nav.zone[top as usize]);
    assert!(nav.route(a, top).is_none());
    assert!(nav.route(a, b).unwrap().len() < 40);
}

#[test]
fn a_stuck_walk_plans_again_only_on_a_tick_that_allows_it_and_spends_the_allowance() {
    let flat = |boxes: Vec<Bx>| World { boxes, floor: 0.0, terrain: None, ..Default::default() };
    let bx = |min: [f64; 3], max: [f64; 3]| Bx { min, max };
    let wall = vec![bx([-20.0, 0.0, -0.5], [0.0, 3.0, 0.5]), bx([2.0, 0.0, -0.5], [20.0, 3.0, 0.5])];
    let nav = Nav::build(&flat(wall.clone()), -20.0, 20.0, -15.5, 15.5, &NavRules { cell: 2.0, ..NAV });
    let mut real = wall;
    real.push(bx([0.0, 0.0, -0.4], [2.0, 2.5, 0.4]));
    let real = flat(real);
    let mut walk =
        Walk::new(&nav, nav.near(1.0, 0.0, -9.0).unwrap(), nav.near(1.0, 0.0, 1.0).unwrap()).expect("a way on the map");
    let (mut s, mut facing, first) = (spawn(1.0, 0.0, -9.0), 0.0, walk.plans);
    for _ in 0..64 * 20 {
        let i = walk.input_if(&nav, &s, facing, true, &mut false).expect("still walking");
        facing = i.yaw;
        step(&mut s, &i, &real, TICK);
    }
    assert_eq!((walk.plans, walk.lost), (first, false), "at ({:.1} {:.1})", s.x, s.z);
    assert!(s.z < -0.5, "through the crate to ({:.1} {:.1})", s.x, s.z);
    let mut may = true;
    let i = walk.input_if(&nav, &s, facing, true, &mut may).expect("still walking");
    step(&mut s, &i, &real, TICK);
    assert_eq!((walk.plans, may), (first + 1, false));
    let mut may = true;
    walk.input_if(&nav, &s, i.yaw, true, &mut may);
    assert!(may);

    let open = flat(vec![bx([-20.0, 0.0, -0.5], [0.0, 3.0, 0.5]), bx([2.0, 0.0, -0.5], [20.0, 3.0, 0.5])]);
    let mut walk =
        Walk::new(&nav, nav.near(1.0, 0.0, -9.0).unwrap(), nav.near(1.0, 0.0, 1.0).unwrap()).expect("a way on the map");
    let (mut s, mut facing, first) = (spawn(1.0, 0.0, -9.0), 0.0, walk.plans);
    for k in 0..64 * 20 + 16 {
        let i = walk.input_if(&nav, &s, facing, true, &mut false).expect("still walking");
        facing = i.yaw;
        step(&mut s, &i, if k < 64 * 20 { &real } else { &open }, TICK);
    }
    let mut may = true;
    walk.input_if(&nav, &s, facing, true, &mut may);
    assert_eq!((walk.plans, may), (first, true), "at ({:.1} {:.1})", s.x, s.z);
}

#[test]
fn a_body_walking_round_a_corner_does_not_cut_it_into_the_wall() {
    for (fx, fz) in [(1.0f64, 1.0f64), (-1.0, 1.0), (1.0, -1.0), (-1.0, -1.0)] {
        let b = |x0: f64, x1: f64, z0: f64, z1: f64| Bx {
            min: [(x0 * fx).min(x1 * fx), 0.0, (z0 * fz).min(z1 * fz)],
            max: [(x0 * fx).max(x1 * fx), 2.5, (z0 * fz).max(z1 * fz)],
        };
        let w = World { boxes: vec![b(0.0, 10.0, -10.0, 0.0)], floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -15.0, 15.0, -15.0, 15.0, &NAV);
        for (from, to) in [((-2.0, -6.0), (6.0, 2.0)), ((6.0, 2.0), (-2.0, -6.0)), ((-1.0, -8.0), (8.0, 1.0))] {
            for sprint in [false, true] {
                let (a, z) =
                    (nav.near(from.0 * fx, 0.0, from.1 * fz).unwrap(), nav.near(to.0 * fx, 0.0, to.1 * fz).unwrap());
                let mut walk = Walk::new(&nav, a, z).unwrap();
                let p = nav.places[a as usize];
                let (mut s, mut facing) = (spawn(p.x, p.y, p.z), 0.0);
                for _ in 0..64 * 20 {
                    let Some(i) = walk.input(&nav, &s, facing, sprint) else {
                        break;
                    };
                    facing = i.yaw;
                    step(&mut s, &i, &w, TICK);
                    let bx = &w.boxes[0];
                    let gap = (s.x - s.x.clamp(bx.min[0], bx.max[0])).hypot(s.z - s.z.clamp(bx.min[2], bx.max[2]));
                    assert!(gap > RADIUS + 0.01 || nav.at(s.x, s.y, s.z).is_none(), "mirror ({fx} {fz}) {from:?} to {to:?} sprint {sprint}: touched the block at ({:.2} {:.2}), {gap:.3} m off", s.x, s.z);
                }
            }
        }
    }
}

#[test]
fn a_body_walking_along_a_wall_from_off_its_line_comes_back_onto_it() {
    for (fx, fz) in [(1.0f64, 1.0f64), (-1.0, 1.0), (1.0, -1.0), (-1.0, -1.0)] {
        let w = World {
            boxes: vec![Bx {
                min: [(0.2 * fx).min(3.0 * fx), 0.0, (-12.0 * fz).min(12.0 * fz)],
                max: [(0.2 * fx).max(3.0 * fx), 2.5, (-12.0 * fz).max(12.0 * fz)],
            }],
            floor: 0.0,
            terrain: None,
            ..Default::default()
        };
        let nav = Nav::build(&w, -15.0, 15.0, -15.0, 15.0, &NAV);
        for sprint in [false, true] {
            let (x0, z0, z1) = (-0.1 * fx, -9.0 * fz, 9.0 * fz);
            let (a, z) = (nav.near(x0, 0.0, z0).unwrap(), nav.near(-0.25 * fx, 0.0, z1).unwrap());
            let mut walk = Walk::new(&nav, a, z).unwrap();
            let (mut s, mut facing) = (spawn(x0, 0.0, z0), 0.0);
            let mut touched = 0;
            for k in 0..64 * 20 {
                let Some(i) = walk.input(&nav, &s, facing, sprint) else {
                    break;
                };
                facing = i.yaw;
                step(&mut s, &i, &w, TICK);
                let bx = &w.boxes[0];
                let gap = (s.x - s.x.clamp(bx.min[0], bx.max[0])).hypot(s.z - s.z.clamp(bx.min[2], bx.max[2]));
                touched += (k >= 32 && gap <= RADIUS + 0.01 && nav.at(s.x, s.y, s.z).is_some()) as u32;
            }
            assert!(
                touched == 0 && (s.z - z1).abs() < 1.0,
                "mirror ({fx} {fz}) sprint {sprint}: {touched} ticks touching the wall, ended at ({:.2} {:.2})",
                s.x,
                s.z
            );
        }
    }
}

#[test]
fn a_body_beside_a_line_of_corners_passes_them_and_takes_the_turn() {
    let w = World { floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&w, -10.0, 10.0, -10.0, 10.0, &NAV);
    let along = (-8..=8).map(|i| (i as f64 * 0.5, 0.0)).chain((1..=6).map(|i| (4.0, i as f64 * 0.5)));
    let corners: Vec<u32> = along.map(|(x, z)| nav.at(x, 0.0, z).unwrap()).collect();
    let p = nav.places[corners[2] as usize];
    let mut s = spawn(p.x, 0.0, p.z - 0.45);
    let (mut next, mut most, mut back) = (2, s.x, 0.0f64);
    for _ in 0..600 {
        let Some(mi) = follow(&nav, &corners, &mut next, &s, false) else {
            break;
        };
        (s.x, s.z) = (s.x - mi.yaw.sin() * 0.05, s.z - mi.yaw.cos() * 0.05);
        if s.z < p.z + 0.3 {
            most = most.max(s.x);
            back = back.max(most - s.x)
        }
    }
    let end = nav.places[*corners.last().unwrap() as usize];
    assert!(back < 0.1, "walked {back:.2} m back along the line before the turn");
    assert!(
        next >= corners.len() || (s.x - end.x).hypot(s.z - end.z) < 0.5,
        "stopped at corner {next} of {} at ({:.2}, {:.2})",
        corners.len(),
        s.x,
        s.z
    );
}

mod mantle {
    use super::*;

    fn flat(boxes: Vec<Bx>, sheer: Vec<usize>) -> World {
        World { boxes, sheer, floor: 0.0, terrain: None, ..Default::default() }
    }
    fn bx(min: [f64; 3], max: [f64; 3]) -> Bx {
        Bx { min, max }
    }
    fn in_box(s: &MoveState, w: &World) -> Option<Bx> {
        let e = 1e-6;
        w.boxes.iter().copied().find(|b| {
            s.x + RADIUS > b.min[0] + e
                && s.x - RADIUS < b.max[0] - e
                && s.z + RADIUS > b.min[2] + e
                && s.z - RADIUS < b.max[2] - e
                && s.y + s.stance.height() > b.min[1] + e
                && s.y < b.max[1] - e
        })
    }

    fn take(w: &World, nav: &Nav, corners: &[u32]) -> Result<Option<bool>, String> {
        let a = nav.places[corners[0] as usize];
        let mut s = spawn(a.x, a.y, a.z);
        for _ in 0..8 {
            step(
                &mut s,
                &MoveInput {
                    forward: 0.0,
                    right: 0.0,
                    yaw: 0.0,
                    jump: false,
                    mantle: false,
                    sprint: false,
                    walk: false,
                    stance: Stance::Stand,
                },
                w,
                TICK,
            )
        }
        let b = nav.places[corners[1] as usize];
        let (mut next, mut facing, mut over) = (1, (a.x - b.x).atan2(a.z - b.z), None);
        for t in 0..64 * 6 {
            let Some(mut i) = follow(nav, corners, &mut next, &s, false) else {
                return Ok(over);
            };
            let off = (i.yaw - facing + std::f64::consts::PI).rem_euclid(std::f64::consts::TAU) - std::f64::consts::PI;
            facing += off.clamp(-TURN_RATE * TICK, TURN_RATE * TICK);
            i.yaw = facing;
            step(&mut s, &i, w, TICK);
            if let Some(tr) = s.traverse {
                over.get_or_insert(TRAVERSALS[tr.kind].over);
            }
            if let Some(b) = in_box(&s, w).filter(|_| s.traverse.is_none()) {
                return Err(format!("tick {t}: inside {b:?} at {s:?}"));
            }
        }
        Err(format!("not there after 6 s: at ({:.2} {:.2} {:.2})", s.x, s.y, s.z))
    }

    fn every_link_is_taken(w: &World, nav: &Nav, what: &str) -> (usize, usize, usize) {
        let (mut climbs, mut vaults, mut walked) = (0, 0, 0);
        for (a, ends) in nav.climbs.iter().enumerate() {
            for &m in ends {
                match take(w, nav, &[a as u32, m]) {
                    Ok(Some(true)) => vaults += 1,
                    Ok(Some(false)) => climbs += 1,
                    Ok(None) => walked += 1,
                    Err(e) => panic!("{what}: from {:?} to {:?}: {e}", nav.places[a], nav.places[m as usize]),
                }
            }
        }
        (climbs, vaults, walked)
    }

    #[test]
    fn a_low_wall_is_vaulted_a_tall_or_sheer_one_has_no_way_over() {
        let wall = |h: f64| vec![bx([-20.0, 0.0, -0.1], [20.0, h, 0.1])];
        let way = |w: &World| {
            let nav = Nav::build(w, -10.0, 10.0, -6.0, 6.0, &NAV);
            let r = nav.route(nav.at(0.25, 0.0, -4.75).unwrap(), nav.at(0.25, 0.0, 4.75).unwrap());
            (nav, r)
        };
        for h in [0.5, 0.9, 1.2] {
            let w = flat(wall(h), vec![]);
            let (nav, route) = way(&w);
            let route = route.unwrap_or_else(|| panic!("{h} m wall: no way over"));
            assert_eq!(take(&w, &nav, &nav.corners(&route)), Ok(Some(true)), "{h} m wall");
        }
        for (h, sheer) in [(2.0, vec![]), (0.9, vec![0])] {
            let (nav, route) = way(&flat(wall(h), sheer.clone()));
            assert!(route.is_none(), "{h} m wall, sheer {sheer:?}: a way over");
            assert!(nav.climbs.iter().all(Vec::is_empty), "{h} m wall, sheer {sheer:?}: a link the rules refuse");
        }
    }

    #[test]
    fn a_ledge_is_climbed_to_reach_a_goal_on_it() {
        let w = flat(vec![bx([-20.0, 0.0, 0.0], [20.0, 1.4, 10.0])], vec![]);
        let nav = Nav::build(&w, -10.0, 10.0, -6.0, 6.0, &NAV);
        let route = nav.route(nav.at(0.25, 0.0, -4.75).unwrap(), nav.at(0.25, 1.4, 3.25).unwrap()).expect("a way up");
        assert_eq!(take(&w, &nav, &nav.corners(&route)), Ok(Some(false)));
    }

    #[test]
    fn a_walk_stuck_on_a_low_wall_the_map_does_not_know_vaults_it() {
        let nav = Nav::build(&flat(vec![], vec![]), -10.0, 10.0, -6.0, 6.0, &NAV);
        let w = flat(vec![bx([-20.0, 0.0, -0.1], [20.0, 0.9, 0.1])], vec![]);
        let mut walk = Walk::new(&nav, nav.at(0.25, 0.0, -4.75).unwrap(), nav.at(0.25, 0.0, 4.75).unwrap()).unwrap();
        let (mut s, mut facing, mut over) = (spawn(0.25, 0.0, -4.75), 0.0, false);
        for t in 0..64 * 10 {
            let Some(mut i) = walk.input(&nav, &s, facing, false) else {
                break;
            };
            i.mantle |= walk.unstick(&nav, &w, &s, i.yaw);
            facing = i.yaw;
            step(&mut s, &i, &w, TICK);
            over |= s.traverse.is_some_and(|tr| TRAVERSALS[tr.kind].over);
            assert!(s.traverse.is_some() || in_box(&s, &w).is_none(), "tick {t}: inside the wall at {s:?}");
        }
        assert!(over && s.z > 4.0, "not over: at ({:.2} {:.2} {:.2})", s.x, s.y, s.z);
    }

    #[test]
    fn every_climb_and_vault_on_the_test_town_is_taken_onto_its_place() {
        let (w, nav) = town();
        let (climbs, vaults, walked) = every_link_is_taken(&w, &nav, "test town");
        println!("test town: {climbs} climbs, {vaults} vaults, {walked} walked");
        assert!(climbs > 0 && walked * 10 < climbs + vaults, "{climbs} climbs, {vaults} vaults, {walked} walked");
    }

    fn rules_vault(w: &World, z0: f64) -> bool {
        (0..40).any(|j| {
            let mut s = spawn(0.25, 0.0, z0 - RADIUS - 0.8 + 0.02 * j as f64);
            s.grounded = true;
            mantle_end(w, &s, 0.0, 1.0, false).is_some_and(|(_, over)| over)
        })
    }

    #[test]
    fn a_low_wall_the_rules_vault_has_a_way_over_wherever_it_sits_on_the_grid() {
        let (mut vaulted, mut missing) = (0, Vec::new());
        for depth in [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8] {
            for k in 0..10 {
                let z0 = 0.05 * k as f64;
                let w = flat(vec![bx([-20.0, 0.0, z0], [20.0, 0.9, z0 + depth])], vec![]);
                if !rules_vault(&w, z0) {
                    continue;
                }
                vaulted += 1;
                let nav = Nav::build(&w, -4.0, 4.0, -6.0, 6.0, &NAV);
                let route = nav.route(nav.at(0.25, 0.0, -4.75).unwrap(), nav.at(0.25, 0.0, 4.75).unwrap());
                match route.map(|r| take(&w, &nav, &nav.corners(&r))) {
                    Some(Ok(Some(true))) => {}
                    got => missing.push(format!("depth {depth} at z {z0:.2}: {got:?}")),
                }
            }
        }
        println!("GRID VAULTS: {vaulted} vaulted by the rules, without a way over {missing:?}");
        assert!(vaulted >= 60 && missing.is_empty(), "{} of {vaulted} with no way over: {missing:?}", missing.len());
    }

    #[test]
    fn a_deep_box_is_mapped_as_a_climb_and_a_vault() {
        for depth in [0.9, 0.95] {
            for k in 0..10 {
                let z0 = 0.05 * k as f64;
                let w = flat(vec![bx([-20.0, 0.0, z0], [20.0, 0.9, z0 + depth])], vec![]);
                let nav = Nav::build(&w, -4.0, 4.0, -6.0, 6.0, &NAV);
                let ends = |a: usize| nav.climbs[a].iter().map(|&m| nav.places[m as usize]).collect::<Vec<_>>();
                let all: Vec<_> = (0..nav.places.len()).filter(|&a| nav.places[a].z < z0).flat_map(ends).collect();
                let top = nav.places.iter().any(|q| q.y > 0.5);
                assert!(!top || all.iter().any(|q| q.y > 0.5), "depth {depth} at z {z0:.2}: no climb onto the top");
                assert!(all.iter().any(|q| q.y < 0.1 && q.z > z0 + depth), "depth {depth} at z {z0:.2}: no vault over");
                let route =
                    nav.route(nav.at(0.25, 0.0, -4.75).unwrap(), nav.at(0.25, 0.0, 4.75).unwrap()).expect("a way over");
                assert!(
                    take(&w, &nav, &nav.corners(&route)).is_ok(),
                    "depth {depth} at z {z0:.2}: the way over not taken"
                );
            }
        }
    }

    #[test]
    fn a_walk_over_a_box_vaulted_only_at_a_run_comes_at_it_at_a_run_and_vaults() {
        for depth in [0.9, 0.95] {
            for k in 0..10 {
                let z0 = 0.05 * k as f64;
                let w = flat(vec![bx([-20.0, 0.0, z0], [20.0, 0.9, z0 + depth])], vec![]);
                let nav = Nav::build(&w, -4.0, 4.0, -6.0, 6.0, &NAV);
                let mut walk =
                    Walk::new(&nav, nav.at(0.25, 0.0, -4.75).unwrap(), nav.at(0.25, 0.0, 4.75).unwrap()).unwrap();
                let (mut s, mut facing, mut over) = (spawn(0.25, 0.0, -4.75), std::f64::consts::PI, false);
                for t in 0..64 * 10 {
                    let Some(i) = walk.input(&nav, &s, facing, false) else {
                        break;
                    };
                    facing = i.yaw;
                    step(&mut s, &i, &w, TICK);
                    over |= s.traverse.is_some_and(|tr| TRAVERSALS[tr.kind].over);
                    assert!(
                        s.traverse.is_some() || !s.grounded || s.y < 0.5,
                        "depth {depth} at z {z0:.2}, tick {t}: on top at ({:.2} {:.2} {:.2})",
                        s.x,
                        s.y,
                        s.z
                    );
                }
                assert!(
                    over && s.z > 4.0,
                    "depth {depth} at z {z0:.2}: not over, at ({:.2} {:.2} {:.2})",
                    s.x,
                    s.y,
                    s.z
                );
            }
        }
    }

    #[test]
    fn a_walk_past_a_crate_beside_its_line_does_not_climb_it() {
        let w = flat(vec![bx([0.75, 0.0, -2.0], [2.95, 0.6, 3.0])], vec![]);
        let nav = Nav::build(&w, -6.0, 6.0, -6.0, 6.0, &NAV);
        let mut walk = Walk::new(&nav, nav.at(0.25, 0.0, -4.75).unwrap(), nav.at(0.25, 0.0, 4.75).unwrap()).unwrap();
        let (mut s, mut heading, view) = (spawn(0.25, 0.0, -4.75), std::f64::consts::PI, -0.75 * std::f64::consts::PI);
        for t in 0..64 * 10 {
            let Some(i) = walk.input(&nav, &s, heading, false) else {
                break;
            };
            heading = i.yaw;
            let pressed = walk.unstick(&nav, &w, &s, view);
            assert!(!pressed, "tick {t}: pressed to climb at ({:.2} {:.2})", s.x, s.z);
            let mi = MoveInput {
                forward: (heading - view).cos(),
                right: (view - heading).sin(),
                yaw: view,
                mantle: i.mantle,
                ..i
            };
            step(&mut s, &mi, &w, TICK);
            assert!(s.traverse.is_none(), "tick {t}: climbing at ({:.2} {:.2})", s.x, s.z);
        }
        assert!(s.z > 4.0, "not there: at ({:.2} {:.2} {:.2})", s.x, s.y, s.z);
    }
}

#[test]
fn a_walk_stalled_short_of_a_corner_plans_a_way_by_another_corner_and_arrives() {
    let wall = Bx { min: [-0.3, 0.0, -3.2], max: [0.3, 3.0, 3.2] };
    let known = World { boxes: vec![wall], floor: 0.0, terrain: None, ..Default::default() };
    let nav = Nav::build(&known, -6.0, 6.0, -6.0, 6.0, &NavRules { cell: 2.0, ..NAV });
    let (a, b) = (nav.at(-3.0, 0.0, 1.0).unwrap(), nav.at(3.0, 0.0, 1.0).unwrap());
    let first = Walk::new(&nav, a, b).expect("a way round the wall");
    let side = first.corners.iter().map(|&c| nav.places[c as usize].z).sum::<f64>().signum();
    let shut = if side > 0.0 {
        Bx { min: [-0.3, 0.0, 3.2], max: [0.3, 3.0, 6.0] }
    } else {
        Bx { min: [-0.3, 0.0, -6.0], max: [0.3, 3.0, -3.2] }
    };
    let w = World { boxes: vec![wall, shut], floor: 0.0, terrain: None, ..Default::default() };
    walk(&w, &nav, a, b, false).expect("round the other end");
}

#[test]
fn a_walk_stalled_twice_short_of_its_end_is_given_up() {
    let w = World { floor: 0.0, ..Default::default() };
    let nav = Nav::build(&w, -20.0, 20.0, -20.0, 20.0, &NAV);
    let (from, to) = (nav.near(0.0, 0.0, 0.0).unwrap(), nav.near(8.0, 0.0, 0.0).unwrap());
    let mut walk = Walk::new(&nav, from, to).unwrap();
    let end = nav.places[to as usize];
    let s = MoveState { grounded: true, ..spawn(end.x - 2.0, end.y, end.z) };
    let given_up = (0..64 * 10).find(|_| walk.input(&nav, &s, 0.0, true).is_none());
    assert!(given_up.is_some() && walk.plans == 2, "given up at tick {given_up:?} after {} plans", walk.plans);
}
