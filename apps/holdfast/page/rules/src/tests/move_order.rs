use core::f64::consts::FRAC_PI_2;
use holdfast_sim::movement::*;
use holdfast_sim::movement::{CROUCH_SPEED, SPRINT};

const EDGE_SLIP: f64 = 2.0;
const STAND_RECOVER: f64 = 0.25;
use holdfast_sim::terrain::{Grid, TerrainSpec};
use holdfast_sim::world::{build_world, test_world_spec};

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
const FWD: MoveInput = MoveInput { forward: 1.0, ..IDLE };
const SPRINTING: MoveInput = MoveInput { forward: 1.0, sprint: true, ..IDLE };
const JUMP: MoveInput = MoveInput { jump: true, ..IDLE };
const MANTLE: MoveInput = MoveInput { forward: 1.0, mantle: true, ..IDLE };

fn bx(min: [f64; 3], max: [f64; 3]) -> Bx {
    Bx { min, max }
}
fn world(boxes: Vec<Bx>) -> World {
    World { boxes, floor: 0.0, terrain: None, ..Default::default() }
}
fn both_orders(boxes: Vec<Bx>) -> [World; 2] {
    [world(boxes.clone()), world(boxes.into_iter().rev().collect())]
}
fn tick(s: &mut MoveState, i: MoveInput, w: &World) {
    step(s, &i, w, TICK)
}
fn run(mut s: MoveState, i: MoveInput, seconds: f64, w: &World) -> MoveState {
    for _ in 0..(seconds * 64.0).round() as u32 {
        tick(&mut s, i, w)
    }
    s
}
fn inside(w: &World, s: &MoveState) -> Option<Bx> {
    let h = s.stance.height();
    w.boxes.iter().copied().find(|b| {
        s.x + RADIUS > b.min[0] + 1e-9
            && s.x - RADIUS < b.max[0] - 1e-9
            && s.z + RADIUS > b.min[2] + 1e-9
            && s.z - RADIUS < b.max[2] - 1e-9
            && s.y + h > b.min[1] + 1e-9
            && s.y < b.max[1] - 1e-9
    })
}
fn climb(mut s: MoveState, yaw: f64, w: &World) -> Option<(MoveState, usize)> {
    tick(&mut s, MoveInput { yaw, ..MANTLE }, w);
    let kind = s.traverse?.kind;
    while s.traverse.is_some() {
        tick(&mut s, MoveInput { yaw, ..FWD }, w)
    }
    Some((s, kind))
}

#[test]
fn a_ceiling_of_two_boxes_stops_a_jump_at_the_lower_underside() {
    let a = bx([-1.0, 1.88, -1.0], [1.0, 2.2, 1.0]);
    let b = bx([-1.0, 1.85, -1.0], [1.0, 2.0, 1.0]);
    for w in both_orders(vec![a, b]) {
        let mut s = run(spawn(0.0, 0.0, 0.0), IDLE, 0.3, &w);
        tick(&mut s, JUMP, &w);
        assert!(!s.grounded && s.y + 1.8 <= 1.85 + 1e-9, "{s:?}");
        s = run(s, IDLE, 1.0, &w);
        assert!(s.grounded && s.y == 0.0, "{s:?}");
    }
}

#[test]
fn jumps_under_the_bridge_stay_under_it() {
    let w = build_world(test_world_spec());
    for x in [122.75, 122.8] {
        for k in 0..16 {
            let z = -2.0 + f64::from(k) * 0.05;
            let mut s = run(spawn(x, ground_at(&w, x, z), z), IDLE, 0.3, &w);
            let start = s.y;
            tick(&mut s, JUMP, &w);
            let mut peak = s.y;
            for _ in 0..96 {
                tick(&mut s, IDLE, &w);
                peak = peak.max(s.y)
            }
            assert!(
                peak - start < 1.2 && (s.y - start).abs() < 0.05,
                "jump at {x}, {z} from {start}: peak {peak}, ends {s:?}"
            );
        }
    }
}

#[test]
fn a_box_just_in_front_of_a_wall_stops_a_run_at_its_face() {
    let wall = bx([-3.0, 0.0, -2.0], [3.0, 2.5, -1.05]);
    let pillar = bx([-0.5, 0.0, -1.5], [0.5, 2.5, -1.0]);
    for w in both_orders(vec![wall, pillar]) {
        for k in 0..200 {
            for input in [FWD, SPRINTING] {
                let mut s = spawn(0.0, 0.0, 1.9475 + f64::from(k) * 0.0005);
                for _ in 0..160 {
                    tick(&mut s, input, &w);
                    assert!(s.y == 0.0 && s.z >= -0.7 - 1e-6, "start {k}: {s:?}");
                }
            }
        }
    }
}

#[test]
fn a_run_into_a_t_junction_stops_at_the_nearer_face() {
    let inner = bx([1.05, 0.0, -0.1], [5.0, 3.0, 0.1]);
    let outer = bx([1.0, 0.0, -5.0], [1.2, 3.0, 5.0]);
    for w in both_orders(vec![inner, outer]) {
        for k in 0..40 {
            for input in [FWD, SPRINTING] {
                let mut s = spawn(-1.0 - f64::from(k) * 0.0025, 0.0, 0.0);
                for _ in 0..96 {
                    tick(&mut s, MoveInput { yaw: -FRAC_PI_2 + 0.05, ..input }, &w);
                    assert!(s.y == 0.0 && s.x <= 0.7 + 1e-6 && s.z.abs() < 1.0, "start {k}: {s:?}");
                }
            }
        }
    }
    let inner = bx([-0.1, 0.0, -5.0], [0.1, 3.0, -1.05]);
    let outer = bx([-5.0, 0.0, -1.2], [5.0, 3.0, -1.0]);
    for w in both_orders(vec![inner, outer]) {
        for k in 0..40 {
            for input in [FWD, SPRINTING] {
                let mut s = spawn(0.0, 0.0, 1.0 + f64::from(k) * 0.0025);
                for _ in 0..96 {
                    tick(&mut s, input, &w);
                    assert!(s.y == 0.0 && s.z >= -0.7 - 1e-6 && s.x.abs() < 1e-9, "start {k}: {s:?}");
                }
            }
        }
    }
}

fn ramp(slope: f64, boxes: Vec<Bx>) -> World {
    let grid = Grid::new(
        -1000.0,
        -1000.0,
        2000.0,
        2,
        2,
        vec![-1000.0 * slope, 1000.0 * slope, -1000.0 * slope, 1000.0 * slope],
    );
    World {
        boxes,
        floor: 0.0,
        terrain: Some(TerrainSpec {
            min_x: 0.0,
            max_x: 0.0,
            min_z: 0.0,
            max_z: 0.0,
            base: 0.0,
            fade: 1.0,
            hills: vec![],
            pads: vec![],
            stream: None,
            grid: Some(grid),
        }),
        ..Default::default()
    }
}

fn walk_clear(mut s: MoveState, input: MoveInput, seconds: f64, w: &World, most: f64) -> MoveState {
    for t in 0..(seconds * 64.0) as u32 {
        let (x, z) = (s.x, s.z);
        tick(&mut s, input, w);
        assert!(inside(w, &s).is_none(), "tick {t}: in {:?}: {s:?}", inside(w, &s));
        assert!((s.x - x).hypot(s.z - z) <= most, "tick {t}: moved from {x}, {z} to {s:?}");
    }
    s
}

#[test]
fn walking_uphill_under_a_low_deck_keeps_the_head_out_of_it() {
    let w = ramp(0.5, vec![bx([0.0, 3.0, -5.0], [8.0, 3.5, 5.0])]);
    let s = run(spawn(-2.0, -1.0, 0.0), IDLE, 0.3, &w);
    walk_clear(s, MoveInput { yaw: -FRAC_PI_2, ..FWD }, 4.0, &w, 0.12);
    let w = build_world(test_world_spec());
    for (z, yaw) in [(0.0, FRAC_PI_2), (1.5, FRAC_PI_2), (-1.5, -FRAC_PI_2)] {
        let s = run(spawn(122.0, ground_at(&w, 122.0, z), z), IDLE, 0.3, &w);
        walk_clear(s, MoveInput { yaw, ..FWD }, 3.0, &w, 0.12);
    }
}

#[test]
fn a_vault_into_a_drop_ends_in_the_air() {
    let w = world(vec![bx([-3.0, 0.0, -3.0], [3.0, 5.0, 3.0]), bx([-3.0, 5.0, -3.0], [3.0, 6.0, -2.8])]);
    let s = run(spawn(0.0, 5.0, -1.5), FWD, 0.5, &w);
    let (mut s, kind) = climb(s, 0.0, &w).expect("vaults the parapet");
    assert!(TRAVERSALS[kind].over && s.y == 5.0, "{s:?}");
    tick(&mut s, JUMP, &w);
    assert!(s.vy <= 0.0, "a jump from over the drop: {s:?}");
    let bridge = build_world(test_world_spec());
    let s = run(spawn(122.5, 4.6, -1.0), FWD, 1.0, &bridge);
    let (mut s, kind) = climb(s, 0.0, &bridge).expect("vaults the railing");
    assert!(TRAVERSALS[kind].over, "{s:?}");
    tick(&mut s, JUMP, &bridge);
    assert!(s.vy <= 0.0, "a jump from over the bank: {s:?}");
}

fn on_footing(w: &World, s: &MoveState, reach: f64) -> bool {
    let (feet, r) = (|t: f64| t <= s.y + 1e-9 && t >= s.y - 0.02, RADIUS + reach);
    feet(ground_at(w, s.x, s.z))
        || w.boxes.iter().any(|b| {
            s.x + r > b.min[0] && s.x - r < b.max[0] && s.z + r > b.min[2] && s.z - r < b.max[2] && feet(b.max[1])
        })
}

#[test]
fn a_vault_or_a_catch_ends_on_the_ground_only_over_footing() {
    let mut bad = vec![];
    for slope in [0.05, 0.1, 0.15, 0.2] {
        let w = ramp(slope, vec![bx([-0.2, -5.0, -3.0], [0.0, 0.8, 3.0])]);
        let s = run(spawn(1.5, ground_at(&w, 1.5, 0.0), 0.0), MoveInput { yaw: FRAC_PI_2, ..FWD }, 0.5, &w);
        let Some((mut s, _)) = climb(s, FRAC_PI_2, &w) else {
            bad.push(format!("slope {slope}: no vault"));
            continue;
        };
        if s.grounded && !on_footing(&w, &s, 0.0) {
            bad.push(format!(
                "slope {slope}: vault ends on the ground {} above the land",
                s.y - ground_at(&w, s.x, s.z)
            ))
        }
        tick(&mut s, MoveInput { yaw: FRAC_PI_2, ..JUMP }, &w);
        if s.vy > 0.0 && s.y - s.vy * TICK > ground_at(&w, s.x, s.z) + 0.02 {
            bad.push(format!("slope {slope}: a jump from mid-air: {s:?}"))
        }
    }
    let w = world(vec![bx([-3.0, 0.0, 0.0], [3.0, 1.0, 6.0]), bx([-3.0, 1.0, -0.1], [3.0, 1.9, 0.0])]);
    let mut caught = 0;
    for k in 0..8 {
        for press in 0..12 {
            let mut s = spawn(0.0, 1.6 + 0.1 * f64::from(k), 0.6);
            s.grounded = false;
            s.vz = -3.0;
            for t in 0..256 {
                let was = s.traverse.is_some();
                tick(&mut s, if t == press { MANTLE } else { FWD }, &w);
                caught += u32::from(!was && s.traverse.is_some());
                if s.grounded && !on_footing(&w, &s, EDGE_SLIP * TICK + 1e-9) {
                    bad.push(format!("catch {k} {press} tick {t}: on the ground in the air {s:?}"))
                }
            }
        }
    }
    assert!(caught > 0, "no railing was caught");
    assert!(bad.is_empty(), "{bad:?}");
}

fn crates_around(gap: f64, three: bool) -> Vec<Bx> {
    let h = gap / 2.0;
    let mut v = vec![
        bx([-2.0, 0.0, -2.0], [-h, 1.0, -h]),
        bx([h, 0.0, -2.0], [2.0, 1.0, -h]),
        bx([-2.0, 0.0, h], [-h, 1.0, 2.0]),
    ];
    if !three {
        v.push(bx([h, 0.0, h], [2.0, 1.0, 2.0]))
    }
    v
}

#[test]
fn a_body_at_rest_among_three_or_four_crates_keeps_still() {
    let mut shook = Vec::new();
    for gap in [0.26, 0.3, 0.4, 0.5, 0.59] {
        for three in [false, true] {
            for w in both_orders(crates_around(gap, three)) {
                for i in 0..=8 {
                    for k in 0..=8 {
                        let (x, z) = (-0.4 + 0.1 * f64::from(i), -0.4 + 0.1 * f64::from(k));
                        let mut s = run(spawn(x, 1.0, z), IDLE, 2.0, &w);
                        let mut moves = 0;
                        for _ in 0..64 {
                            let was = s;
                            tick(&mut s, IDLE, &w);
                            moves += u32::from((s.x, s.y, s.z) != (was.x, was.y, was.z))
                        }
                        if moves > 0 {
                            shook.push((gap, three, x, z, moves))
                        }
                    }
                }
            }
        }
    }
    assert!(
        shook.is_empty(),
        "{} bodies still moving after 2 s at rest (gap, three crates, x, z, ticks moved of 64): {:?}",
        shook.len(),
        &shook[..shook.len().min(12)]
    );
}

#[test]
#[ignore = "box steps down are fallen, not followed: following them pops the online view (an open design question)"]
fn walking_down_box_steps_stays_on_them() {
    let w = build_world(test_world_spec());
    for input in [MoveInput { walk: true, ..FWD }, FWD, SPRINTING] {
        let mut s = run(spawn(122.0, 4.6, 0.0), IDLE, 0.5, &w);
        assert!(s.grounded && s.y > 4.0, "{s:?}");
        let mut air = 0;
        while s.x < 132.0 {
            tick(&mut s, MoveInput { yaw: -FRAC_PI_2, ..input }, &w);
            air += u32::from(!s.grounded);
        }
        assert_eq!(air, 0, "ticks off the deck going down it at {input:?}");
    }
    let stairs = world(
        (0..200)
            .map(|k| {
                bx([-2.0, -1.0, -0.3 * (f64::from(k) + 1.0)], [2.0, 6.0 - 0.03 * f64::from(k), -0.3 * f64::from(k)])
            })
            .collect(),
    );
    let mut s = run(spawn(0.0, 6.0, -0.15), IDLE, 0.3, &stairs);
    for t in 0..320 {
        tick(&mut s, SPRINTING, &stairs);
        assert!(s.grounded, "tick {t} going down the stairs: {s:?}");
    }
}

#[test]
fn a_crate_against_a_tall_wall_is_climbed_onto() {
    let w = world(vec![bx([-2.0, 0.0, -2.5], [2.0, 1.0, -1.0]), bx([-2.0, 0.0, -4.0], [2.0, 4.0, -2.5])]);
    let s = run(spawn(0.0, 0.0, 0.0), FWD, 0.6, &w);
    let (s, kind) = climb(s, 0.0, &w).expect("climbs the crate");
    assert!(!TRAVERSALS[kind].over && s.y == 1.0 && s.grounded, "kind {kind}: {s:?}");
}

#[test]
fn a_climb_is_chosen_by_the_ledge_climbed_not_a_taller_box_behind_it() {
    for (depth, low, high) in [(1.0, 0.5, 1.5), (1.5, 0.5, 1.5), (1.0, 1.0, 1.5)] {
        let step = bx([-2.0, 0.0, -1.0 - depth], [2.0, low, -1.0]);
        let alone = world(vec![step]);
        let backed = world(vec![step, bx([-2.0, 0.0, -1.0 - depth - 1.0], [2.0, high, -1.0 - depth])]);
        let s = run(spawn(0.0, 0.0, 0.0), FWD, 0.6, &alone);
        let (a, ka) = climb(s, 0.0, &alone).expect("climbs the step alone");
        let (b, kb) = climb(s, 0.0, &backed).expect("climbs the step backed by a taller box");
        assert!(
            ka == kb && a.y == low && b.y == low,
            "{depth} deep, {low} high: kinds {ka} and {kb}, ends at {} and {}",
            a.y,
            b.y
        );
    }
}

#[test]
fn a_climb_never_takes_its_height_from_a_box_behind_the_ledge() {
    let w = world(vec![bx([-2.0, 0.0, -1.3], [2.0, 1.5, -1.0]), bx([-2.0, 0.0, -3.0], [2.0, 2.41, -1.35])]);
    for k in 0..20 {
        let s = run(spawn(0.0, 0.0, f64::from(k) * 0.013), FWD, 0.8, &w);
        if let Some((s, kind)) = climb(s, 0.0, &w) {
            panic!("start {k}: kind {kind} ends at {s:?}");
        }
    }
}

#[test]
fn a_vault_never_ends_below_the_land() {
    let w = build_world(test_world_spec());
    let mut vaults = 0;
    for x in [107.59, 108.0, 108.5, 109.0, 109.5, 110.0] {
        for z in [-2.08, -2.2, -2.3] {
            let mut s = run(spawn(x, ground_at(&w, x, z), z), FWD, 0.5, &w);
            tick(&mut s, MANTLE, &w);
            vaults += usize::from(s.traverse.is_some_and(|t| TRAVERSALS[t.kind].over));
            for t in 0..128 {
                assert!(
                    s.y >= ground_at(&w, s.x, s.z) - 1e-9,
                    "from {x}, {z}, tick {t}: under the land at {}: {s:?}",
                    ground_at(&w, s.x, s.z)
                );
                tick(&mut s, FWD, &w);
            }
        }
    }
    assert!(vaults > 0, "no vault was tried");
}

fn catches(mut s: MoveState, ticks: u32, w: &World, input: impl Fn(u32) -> MoveInput) -> u32 {
    let mut n = 0;
    for t in 0..ticks {
        let was = s.traverse.is_some();
        tick(&mut s, input(t), w);
        n += u32::from(!was && s.traverse.is_some());
    }
    n
}

#[test]
fn one_climb_press_takes_one_ledge() {
    let (mut once, mut twice) = (0, Vec::new());
    for gap in [0.6, 0.9, 1.2] {
        let w = world(vec![
            bx([-3.0, 0.0, 0.0], [3.0, 1.0, 6.0]),
            bx([-3.0, 1.0, -0.1], [3.0, 1.9, 0.0]),
            bx([-3.0, 0.0, -0.1 - gap - 2.0], [3.0, 1.5, -0.1 - gap]),
        ]);
        for k in 0..8 {
            for press in 0..12 {
                let mut s = spawn(0.0, 1.6 + 0.1 * f64::from(k), 0.6);
                s.grounded = false;
                s.vz = -3.0;
                let n = catches(s, 256, &w, |t| if t == press { MANTLE } else { FWD });
                once += u32::from(n == 1);
                if n > 1 {
                    twice.push((gap, k, press, n))
                }
            }
        }
    }
    assert!(once > 0, "no railing was caught");
    assert!(twice.is_empty(), "one press, more than one catch: {twice:?}");
}

#[test]
fn a_climb_at_a_corner_does_not_depend_on_box_order() {
    let (a, b) = (bx([-3.0, 0.0, -1.3], [0.3, 1.0, -1.0]), bx([0.0, 0.0, -4.0], [0.3, 1.0, -0.8]));
    let [ab, ba] = both_orders(vec![a, b]);
    let press = |w: &World, x: f64, z: f64, yaw: f64| {
        let mut s = spawn(x, 0.0, z);
        tick(&mut s, MoveInput { yaw, ..MANTLE }, w);
        s
    };
    let (p, q) = (press(&ab, -0.6, -0.58, -0.93), press(&ba, -0.6, -0.58, -0.93));
    assert!(p.traverse.is_some(), "no climb at the corner: {p:?}");
    assert_eq!(format!("{p:?}"), format!("{q:?}"));
    let mut started = 0;
    for i in 0..30 {
        for j in 0..20 {
            let (x, z) = (-1.6 + 0.08 * f64::from(i), -0.6 + 0.08 * f64::from(j));
            if inside(&ab, &spawn(x, 0.0, z)).is_some() {
                continue;
            }
            for k in 0..24 {
                let yaw = -core::f64::consts::PI + f64::from(k) * core::f64::consts::PI / 12.0;
                for settle in [0.0, 0.1] {
                    let (p, q) = (
                        climb(run(spawn(x, 0.0, z), IDLE, settle, &ab), yaw, &ab),
                        climb(run(spawn(x, 0.0, z), IDLE, settle, &ba), yaw, &ba),
                    );
                    started += u32::from(p.is_some());
                    assert_eq!(format!("{p:?}"), format!("{q:?}"), "at {x}, {z}, yaw {yaw}, settled {settle} s");
                }
            }
        }
    }
    assert!(started > 0, "no climb was started");
}

fn stood_from_crouch() -> MoveState {
    let w = world(vec![]);
    let s = run(spawn(0.0, 0.0, 0.0), MoveInput { stance: Stance::Crouch, ..IDLE }, 1.0, &w);
    assert!(s.stance == Stance::Crouch && s.recover == 0.0, "{s:?}");
    let mut s = s;
    tick(&mut s, IDLE, &w);
    assert!(s.stance == Stance::Stand && s.recover > 0.0, "{s:?}");
    s
}

#[test]
fn a_climb_from_crouch_owes_standing_up() {
    let stood = stood_from_crouch();
    let w = world(vec![bx([-2.0, 0.0, -2.0], [2.0, 1.0, -0.4])]);
    let crouch = MoveInput { stance: Stance::Crouch, ..IDLE };
    let s = run(spawn(0.0, 0.0, 0.0), crouch, 1.0, &w);
    let mut s = s;
    tick(&mut s, MoveInput { stance: Stance::Crouch, ..MANTLE }, &w);
    assert!(s.traverse.is_some(), "no climb from crouch: {s:?}");
    assert!(s.recover >= stood.recover, "{s:?} against {stood:?}");
    let mut s = spawn(0.0, 0.6, 0.0);
    s.stance = Stance::Crouch;
    s.eye = Stance::Crouch.eye();
    s.grounded = false;
    s.vz = -3.0;
    let mut caught = None;
    for _ in 0..32 {
        tick(&mut s, MoveInput { stance: Stance::Crouch, ..MANTLE }, &w);
        if s.traverse.is_some() {
            caught = Some(s);
            break;
        }
    }
    let s = caught.expect("catches the crate from crouch");
    assert!(s.recover >= stood.recover, "{s:?} against {stood:?}");
}

const CROUCHED: MoveInput = MoveInput { stance: Stance::Crouch, ..IDLE };
fn ledge_world(top: f64, wall: bool, roof: Option<f64>) -> World {
    let mut boxes = vec![bx([-2.0, 0.0, if wall { -0.6 } else { -2.0 }], [2.0, top, -0.4])];
    if let Some(r) = roof {
        boxes.push(bx([-2.0, r, -2.4], [2.0, r + 0.3, -0.9]))
    }
    world(boxes)
}
fn crouched_at_rest(w: &World) -> MoveState {
    run(spawn(0.0, 0.0, 0.0), CROUCHED, 1.0, w)
}
fn crouched_falling(y: f64) -> MoveState {
    let mut s = spawn(0.0, y, 0.0);
    s.stance = Stance::Crouch;
    s.eye = Stance::Crouch.eye();
    s.grounded = false;
    s.vz = -3.0;
    s
}
fn latest_catch(w: &World, top: f64) -> MoveState {
    let mut best: Option<(u32, MoveState)> = None;
    for k in 0..60 {
        let from = crouched_falling(top - 1.2 + 0.025 * f64::from(k));
        let mut s = from;
        for _ in 0..40 {
            tick(&mut s, press(fwd(Stance::Crouch)), w);
            if s.traverse.is_some() || s.grounded {
                break;
            }
        }
        if s.traverse.is_none() {
            continue;
        }
        let mut n = 1;
        while s.traverse.is_some() {
            tick(&mut s, fwd(Stance::Crouch), w);
            n += 1
        }
        if best.is_none_or(|(m, _)| n < m) {
            best = Some((n, from))
        }
    }
    best.expect("no catch").1
}
fn climb_through(mut s: MoveState, w: &World, input: impl Fn(u32) -> MoveInput) -> (MoveState, u32, u32) {
    let (mut t, mut climbed, mut stood) = (0, 0, 0);
    loop {
        let was = s.stance;
        tick(&mut s, input(t), w);
        t += 1;
        if was == Stance::Crouch && s.stance != Stance::Crouch {
            stood = 0
        }
        stood += 1;
        if let Some(_) = s.traverse {
            climbed += 1;
            assert_eq!(s.stance, Stance::Stand, "a climb tick not stood: {s:?}")
        } else if climbed > 0 {
            return (s, climbed, stood);
        }
        assert!(t < 400, "no climb: {s:?}");
    }
}
fn after_arrival(s: MoveState, w: &World) -> (u32, u32) {
    let (mut a, mut full) = (s, 0);
    while a.recover > 0.0 {
        tick(&mut a, IDLE, w);
        full += 1;
        assert!(full < 200)
    }
    let (mut a, mut crouch) = (s, 0);
    while a.stance != Stance::Crouch {
        tick(&mut a, CROUCHED, w);
        crouch += 1;
        assert!(crouch < 200)
    }
    (full, crouch)
}
fn press(i: MoveInput) -> MoveInput {
    MoveInput { mantle: true, ..i }
}
fn fwd(stance: Stance) -> MoveInput {
    MoveInput { stance, ..FWD }
}

#[test]
fn a_climb_from_crouch_is_the_stand_up() {
    for (top, wall) in [(0.4, false), (0.8, false), (1.6, false), (0.8, true)] {
        let w = ledge_world(top, wall, None);
        let (s, climbed, _) = climb_through(crouched_at_rest(&w), &w, |t| {
            if t == 0 {
                press(fwd(Stance::Crouch))
            } else {
                fwd(Stance::Stand)
            }
        });
        assert!(f64::from(climbed) * TICK >= STAND_RECOVER, "{top} m: climb of {climbed} ticks");
        assert_eq!(s.stance, Stance::Stand, "{top} m");
        assert_eq!(after_arrival(s, &w), (0, 1), "{top} m wall {wall}: {s:?}");
        let (s, _, _) = climb_through(crouched_at_rest(&w), &w, |t| {
            if t == 0 {
                press(fwd(Stance::Crouch))
            } else {
                fwd(Stance::Crouch)
            }
        });
        let mut on = s;
        tick(&mut on, fwd(Stance::Crouch), &w);
        assert_eq!(on.stance, Stance::Crouch, "{top} m wall {wall}: {s:?}");
        assert!(inside(&w, &s).is_none() && inside(&w, &on).is_none());
    }
    let flat = world(vec![]);
    let mut up = crouched_at_rest(&flat);
    tick(&mut up, IDLE, &flat);
    let (full_flat, crouch_flat) = after_arrival(up, &flat);
    for top in [0.5, 1.0, 1.6] {
        let w = ledge_world(top, false, None);
        let (s, climbed, stood) = climb_through(latest_catch(&w, top), &w, |_| press(fwd(Stance::Crouch)));
        let (full, crouch) = after_arrival(s, &w);

        assert!(full <= full_flat.saturating_sub(stood) + 2 && crouch <= crouch_flat.saturating_sub(stood) + 2, "{top} m caught: {climbed} ticks of climb; full speed {full}, crouch {crouch} ticks after; on flat {full_flat}, {crouch_flat} after standing");
    }
}

#[test]
fn a_climb_from_crouch_is_no_shortcut_through_the_crouch_wait() {
    let flat = world(vec![]);
    let mut s = crouched_at_rest(&flat);
    tick(&mut s, IDLE, &flat);
    let mut on_flat = 1;
    while s.stance != Stance::Crouch {
        tick(&mut s, CROUCHED, &flat);
        on_flat += 1;
        assert!(on_flat < 200)
    }
    let (slow, fast, span) = (CROUCH_SPEED, SPRINT, STAND_RECOVER);
    let starts = [
        (0.4, false, false),
        (0.8, false, false),
        (1.6, false, false),
        (0.8, true, false),
        (1.6, true, false),
        (0.5, false, true),
        (1.0, false, true),
        (1.6, false, true),
    ];
    for (top, wall, falling) in starts {
        let w = ledge_world(top, wall, None);
        for release in [0u32, 1, 10, 30, 1000] {
            let ask = move |t: u32| {
                if t >= release {
                    Stance::Stand
                } else {
                    Stance::Crouch
                }
            };
            let from = if falling { latest_catch(&w, top) } else { crouched_at_rest(&w) };
            let (mut s, _, mut stood) =
                climb_through(from, &w, |t| if t == 0 { press(fwd(ask(t))) } else { fwd(ask(t)) });
            for n in 0..40 {
                let cap = slow + (fast - slow) * (f64::from(stood) * TICK / span).min(1.0);
                assert!(
                    s.vx.hypot(s.vz) <= cap + 1e-9,
                    "{top} m wall {wall} falling {falling} release {release}: {} at {stood} ticks stood, cap {cap}",
                    s.vx.hypot(s.vz)
                );
                tick(
                    &mut s,
                    MoveInput { stance: if n < 20 { Stance::Stand } else { Stance::Crouch }, ..SPRINTING },
                    &w,
                );
                stood += 1;
                if s.stance == Stance::Crouch {
                    break;
                }
            }
            let (mut s, _, mut stood) =
                climb_through(from, &w, |t| if t == 0 { press(fwd(ask(t))) } else { fwd(ask(t)) });
            while s.stance != Stance::Crouch {
                tick(&mut s, CROUCHED, &w);
                stood += 1;
                assert!(stood < 400)
            }
            assert!(stood >= on_flat, "{top} m wall {wall} falling {falling} release {release}: crouched again {stood} ticks after standing, {on_flat} on flat ground");
        }
    }
}

#[test]
fn a_climb_under_a_low_roof_ends_crouched() {
    let w = ledge_world(0.8, false, Some(0.8 + 1.5));
    for ask in [Stance::Stand, Stance::Crouch] {
        for from in [crouched_at_rest(&w), run(spawn(0.0, 0.0, 0.0), IDLE, 1.0, &w)] {
            let (mut s, _, _) = climb_through(from, &w, |t| if t == 0 { press(fwd(ask)) } else { fwd(ask) });
            assert_eq!(s.stance, Stance::Crouch, "asking {ask:?}: {s:?}");
            for _ in 0..32 {
                assert!(inside(&w, &s).is_none(), "{s:?}");
                tick(&mut s, fwd(ask), &w);
                assert_eq!(s.stance, Stance::Crouch)
            }
        }
    }
}

#[test]
fn a_vault_onto_land_risen_past_a_step_is_refused() {
    let wall = bx([0.4, -1.0, -2.0], [0.5, 0.9, 2.0]);
    let over = |slope: f64| {
        let w = ramp(slope, vec![wall]);
        let mut s = spawn(0.05, 0.0, 0.0);
        s.y = ground_at(&w, s.x, s.z);
        tick(&mut s, MoveInput { yaw: -FRAC_PI_2, ..MANTLE }, &w);
        s.traverse.is_some_and(|t| TRAVERSALS[t.kind].over)
    };
    assert!(over(0.1), "the wall on a gentle rise is not vaulted");
    assert!(!over(0.4), "a vault onto land 0.48 m above the feet");
}

#[test]
fn a_box_met_falling_with_its_top_above_the_feet_is_not_ground() {
    let w = world(vec![bx([-1.0, 0.0, -1.0], [1.0, 3.0, 1.0])]);
    let mut s = spawn(0.0, 0.5, 0.0);
    s.grounded = false;
    tick(&mut s, IDLE, &w);
    assert!(s.y < 0.5, "{s:?}");
}

fn box_stairs(gap: f64) -> World {
    let pitch = 0.28 + gap;
    let mut boxes: Vec<Bx> = (0..12)
        .map(|k| {
            let k = f64::from(k);
            bx([-2.0, 0.0, -1.28 - pitch * k], [2.0, 0.18 * (k + 1.0), -1.0 - pitch * k])
        })
        .collect();
    boxes.push(bx([-2.0, 0.0, stairs_front(gap) - 3.0], [2.0, 2.16, stairs_front(gap)]));
    world(boxes)
}
fn stairs_front(gap: f64) -> f64 {
    -1.0 - (0.28 + gap) * 12.0
}
const GAPS: [f64; 4] = [0.0, 0.05, 0.12, 0.25];
fn ways_up(yaw: f64) -> [(&'static str, MoveInput); 3] {
    [
        ("crouch", MoveInput { yaw, stance: Stance::Crouch, ..FWD }),
        ("walk", MoveInput { yaw, walk: true, ..FWD }),
        ("jog", MoveInput { yaw, ..FWD }),
    ]
}
fn ticks_up(mut s: MoveState, input: MoveInput, w: &World, up: impl Fn(&MoveState) -> bool) -> Option<u32> {
    (1..=3000).find(|_| {
        tick(&mut s, input, w);
        up(&s)
    })
}
fn bridge_up(s: &MoveState) -> bool {
    s.x >= 122.0 && s.y >= 4.49
}
fn stairs_up(gap: f64) -> impl Fn(&MoveState) -> bool {
    move |s| s.z <= stairs_front(gap) - 0.64 && s.y == 2.16
}

#[test]
fn box_stairs_above_the_land_are_climbed_at_every_pace() {
    let want = [[170, 154, 84], [190, 173, 93], [219, 198, 107], [260, 277, 132]];
    let mut got = Vec::new();
    for gap in GAPS {
        let orders: Vec<Vec<Option<u32>>> = both_orders(box_stairs(gap).boxes)
            .into_iter()
            .map(|w| {
                ways_up(0.0)
                    .into_iter()
                    .map(|(_, input)| ticks_up(spawn(0.0, 0.0, 0.0), input, &w, stairs_up(gap)))
                    .collect()
            })
            .collect();
        assert!(
            orders.iter().all(|o| *o == orders[0]),
            "stairs {gap} apart climbed otherwise in the other box order: {orders:?}"
        );
        got.push(orders[0].clone());
    }
    assert_eq!(got, want.map(|t| t.map(Some).to_vec()).to_vec());
}

#[test]
fn the_bridge_planks_are_climbed_at_every_pace() {
    let w = build_world(test_world_spec());
    let most = [473, 1121, 429, 228];
    let got: Vec<Option<u32>> = ways_up(-FRAC_PI_2)
        .into_iter()
        .map(|(_, input)| ticks_up(spawn(108.0, ground_at(&w, 108.0, 0.0), 0.0), input, &w, bridge_up))
        .collect();
    assert!(
        got.iter().zip(most).all(|(t, most)| t.is_some_and(|t| t <= most)),
        "ticks to mid-deck {got:?}, at most {most:?}"
    );
}

#[test]
fn a_body_stopped_on_a_stair_stays_on_it() {
    let bridge = build_world(test_world_spec());
    let deck = spawn(108.0, ground_at(&bridge, 108.0, 0.0), 0.0);
    let mut cases: Vec<_> = GAPS
        .into_iter()
        .map(|gap| (format!("stairs {gap} apart"), box_stairs(gap), 0.0, spawn(0.0, 0.0, 0.0)))
        .collect();
    cases.push(("bridge".into(), bridge, -FRAC_PI_2, deck));
    for (place, w, yaw, start) in &cases {
        for (name, input) in ways_up(*yaw) {
            let (mut s, mut top, mut stops) = (*start, start.y, 0);
            for _ in 0..1200 {
                tick(&mut s, input, w);
                if s.grounded && s.y > top + 0.02 {
                    top = s.y;
                    stops += 1;
                    let still = run(s, MoveInput { forward: 0.0, ..input }, 2.0, w);
                    assert!(
                        still.y >= top,
                        "{place}, {name} stopped at {top} on the way up ends at {}: {still:?}",
                        still.y
                    );
                }
            }
            assert!(stops >= 10, "{place}, {name}: only {stops} stairs stood on");
        }
    }
}

fn crates_apart(gap: f64, right: f64) -> Vec<Bx> {
    vec![bx([-2.0, 0.0, -1.0], [-gap / 2.0, 1.0, 1.0]), bx([gap / 2.0, 0.0, -1.0], [2.0, right, 1.0])]
}

#[test]
fn a_body_at_rest_over_a_gap_between_two_crates_keeps_still() {
    let mut moved = Vec::new();
    for gap in [0.26, 0.3, 0.4, 0.5, 0.59] {
        for w in both_orders(crates_apart(gap, 1.0)) {
            for k in 0..=20 {
                let x = -gap / 2.0 + gap * f64::from(k) / 20.0;
                let mut s = run(spawn(x, 1.0, 0.0), IDLE, 1.0, &w);
                for t in 0..64 {
                    let was = s;
                    tick(&mut s, IDLE, &w);
                    if (s.x, s.y, s.z) != (was.x, was.y, was.z) || !s.grounded {
                        moved.push((gap, x, t, was.x, s.x, s.y));
                        break;
                    }
                }
            }
        }
    }
    assert!(
        moved.is_empty(),
        "bodies at rest that move tick to tick (gap, start x, tick, x before, x after, y): {moved:?}"
    );
}

#[test]
fn a_body_at_rest_past_a_crate_edge_is_not_held_by_a_sliver_of_another_crate_corner() {
    for corner in [0.29, 0.2996] {
        let boxes = vec![bx([-2.0, 0.0, -1.0], [-0.2, 1.0, 1.0]), bx([corner - 0.05, 0.0, corner], [2.0, 1.0, 2.0])];
        for w in both_orders(boxes.clone()) {
            let s = run(spawn(-0.05, 1.0, 0.0), IDLE, 2.0, &w);
            assert!(s.grounded && s.y == 0.0, "corner {corner} in: {s:?}");
        }
    }
}

#[test]
#[ignore = "open: a body at rest past an edge cannot be told from one stopped just after stepping up a stair"]
fn a_body_on_a_crate_edge_over_a_gap_slips_down_to_the_lower_crate_beyond() {
    for gap in [0.25, 0.3, 0.4] {
        let x = -0.05;
        let boxes = vec![bx([-2.0, 0.0, -1.0], [-0.2, 1.0, 1.0]), bx([-0.2 + gap, 0.0, -1.0], [2.0, 0.75, 1.0])];
        for w in both_orders(boxes.clone()) {
            let s = run(spawn(x, 1.0, 0.0), IDLE, 2.0, &w);
            assert!(s.grounded && s.y == 0.75, "gap {gap}, from x {x}: {s:?}");
        }
    }
}
