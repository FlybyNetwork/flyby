use holdfast_sim::hitbox::{body, first_strike, Body, BodyPose};
use holdfast_sim::movement::{ground_at, Bx, Stance, World, TICK};
use holdfast_sim::terrain::{Grid, TerrainSpec};
use std::time::Instant;

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (self.0 >> 11) as f64 / (1u64 << 53) as f64
    }
    fn range(&mut self, a: f64, b: f64) -> f64 {
        a + (b - a) * self.next()
    }
}

fn town() -> World {
    let boxes = (0..11)
        .flat_map(|i| {
            (0..11).map(move |j| {
                let (x, z) = (-20.0 + 4.0 * i as f64, -20.0 + 4.0 * j as f64);
                if (i + j) % 2 == 0 {
                    Bx { min: [x, 0.0, z], max: [x + 3.0, 3.0, z + 0.44] }
                } else {
                    Bx { min: [x, 0.0, z], max: [x + 0.44, 3.0, z + 3.0] }
                }
            })
        })
        .collect();
    World { boxes, floor: 0.0, terrain: None, ..Default::default() }
}

fn slope() -> World {
    let (lo, span, gx, gz) = (-100.0, 200.0, 0.3, -0.2);
    let a = (gx + gz) * lo;
    let grid = Grid::new(lo, lo, span, 2, 2, vec![a, a + gx * span, a + gz * span, a + (gx + gz) * span]);
    World {
        boxes: vec![],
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

fn bodies(n: usize, w: &World, rng: &mut Rng) -> Vec<Option<Body>> {
    (0..n)
        .map(|i| {
            let stance = [Stance::Stand, Stance::Crouch][i % 2];
            let (x, z) = (rng.range(-20.0, 20.0), rng.range(-20.0, 20.0));
            let p = BodyPose {
                x,
                y: ground_at(w, x, z),
                z,
                eye: stance.eye(),
                yaw: rng.range(-3.1, 3.1),
                aim: 0.0,
                pitch: 0.0,
                swim: [0.0; 2],
                climb: None,
                gait: Default::default(),
                hips: holdfast_sim::body_state::BodyState::UNSEEN,
            };
            Some(body(&p, w))
        })
        .collect()
}

fn cost(list: &[Option<Body>], w: &World, rng: &mut Rng) -> (f64, usize) {
    let step = holdfast_sim::ballistics::ROUND.speed * TICK;
    let segs: Vec<([f64; 3], [f64; 3])> = (0..20_000)
        .map(|_| {
            let (x, z) = (rng.range(-22.0, 22.0), rng.range(-22.0, 22.0));
            let a = [x, ground_at(w, x, z) + rng.range(0.1, 1.9), z];
            let (th, ph) = (rng.range(-3.2, 3.2), rng.range(-0.2, 0.2));
            (a, [a[0] + th.cos() * ph.cos() * step, a[1] + ph.sin() * step, a[2] + th.sin() * ph.cos() * step])
        })
        .collect();
    let mut runs = vec![];
    let mut struck = 0;
    for _ in 0..9 {
        struck = 0;
        let clock = Instant::now();
        for &(a, b) in &segs {
            if std::hint::black_box(first_strike(std::hint::black_box(list), Some(0), w, a, b)).is_some() {
                struck += 1
            }
        }
        runs.push(clock.elapsed().as_nanos() as f64 / segs.len() as f64);
    }
    runs.sort_by(|a, b| a.partial_cmp(b).unwrap());
    (runs[4], struck)
}

#[test]
fn one_bullet_tick_against_12_and_64_bodies() {
    for (name, w) in [
        ("open", World { boxes: vec![], floor: 0.0, terrain: None, ..Default::default() }),
        ("town", town()),
        ("slope", slope()),
    ] {
        let mut rng = Rng(0xb0d1);
        for n in [12, 64] {
            let list = bodies(n, &w, &mut rng);
            let (ns, struck) = cost(&list, &w, &mut rng);
            println!("first_strike against {n} bodies ({name}): {ns:.0} ns per bullet tick ({struck} of 20000 segments struck)");
            assert!(struck > 0, "the segments never reach a body: the measure measures nothing");
            assert!(ns < 50_000.0, "{n} bodies: {ns} ns per bullet tick");
        }
    }
}

#[test]
fn a_hundred_moving_bodies_are_made_for_little_more_than_a_hundred_still() {
    use holdfast_sim::gait::Gait;
    use holdfast_sim::movement::{spawn, MoveState};
    let (w, mut rng) = (town(), Rng(0x6a17));
    let still: Vec<BodyPose> = (0..100)
        .map(|i| {
            let stance = [Stance::Stand, Stance::Crouch][i % 2];
            BodyPose {
                eye: stance.eye(),
                pitch: rng.range(-1.4, 1.4),
                ..BodyPose::of(&spawn(rng.range(-20.0, 20.0), 0.0, rng.range(-20.0, 20.0)), rng.range(-3.1, 3.1))
            }
        })
        .collect();
    let moving: Vec<BodyPose> = still
        .iter()
        .map(|p| {
            let gait = [(0.0, 5.0), (4.0, 0.0), (0.0, -4.0)].iter().fold(Gait::default(), |g, &(vx, vz)| {
                g.step(&w, &MoveState { vx, vz, grounded: true, ..spawn(p.x, p.y, p.z) }, p.yaw, 0.03)
            });
            BodyPose { gait, ..*p }
        })
        .collect();
    let time = |poses: &[BodyPose]| {
        let mut runs: Vec<f64> = (0..201)
            .map(|_| {
                let clock = Instant::now();
                for p in poses {
                    std::hint::black_box(body(std::hint::black_box(p), &w));
                }
                clock.elapsed().as_nanos() as f64 / 1000.0
            })
            .collect();
        runs.sort_by(|a, b| a.partial_cmp(b).unwrap());
        runs[100]
    };
    let (a, b) = (time(&still), time(&moving));
    let on = |n: u32, stance: Stance, vz: f64, g: Gait, p: &BodyPose| {
        (0..n)
            .fold(g, |g, _| g.step(&w, &MoveState { stance, vz, grounded: true, ..spawn(p.x, p.y, p.z) }, p.yaw, TICK))
    };
    let down: Vec<BodyPose> = still
        .iter()
        .enumerate()
        .map(|(i, p)| {
            let upright = on(1, Stance::Stand, 0.0, Gait::default(), p);
            BodyPose {
                eye: if i % 2 == 0 { 1.4 } else { Stance::Crouch.eye() },
                gait: on(if i % 2 == 0 { 20 } else { 80 }, Stance::Crouch, 0.8, upright, p),
                ..*p
            }
        })
        .collect();
    let c = time(&down);
    let clock = Instant::now();
    for _ in 0..200 {
        for p in &down {
            std::hint::black_box(on(1, Stance::Crouch, 0.8, std::hint::black_box(p.gait), p));
        }
    }
    println!("100 bodies made: still {a:.1} us, moving {b:.1} us, going down or crawling {c:.1} us; 100 gaits stepped {:.1} us", clock.elapsed().as_nanos() as f64 / 200e3);
    assert!(b < 2.0 * a, "still {a} us, moving {b} us");
    assert!(c < 2.0 * a, "still {a} us, going down or crawling {c} us");
}
