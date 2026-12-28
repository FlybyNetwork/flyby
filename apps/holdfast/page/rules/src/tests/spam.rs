use holdfast_sim::movement::{spawn, step, MoveInput, MoveState, Stance, World, TICK};

const SECONDS: f64 = 20.0;

fn open_ground() -> World {
    World { boxes: Vec::new(), floor: 0.0, terrain: None, ..Default::default() }
}

struct Run {
    distance: f64,
    flips: u32,
    top: f64,
    turns: u32,
}

fn run(sprint: bool, period: u32, down: u32) -> Run {
    let w = open_ground();
    let mut s: MoveState = spawn(0.0, 0.0, 0.0);
    let ticks = (SECONDS / TICK) as u32;
    let (mut flips, mut top, mut turns, mut heading) = (0, 0.0f64, 0, 0.0f64);
    for t in 0..ticks {
        let crouch = period > 0 && t % period < down;
        let input = MoveInput {
            forward: 1.0,
            right: 0.0,
            yaw: 0.0,
            jump: false,
            mantle: false,
            sprint,
            walk: false,
            stance: if crouch { Stance::Crouch } else { Stance::Stand },
        };
        let (was, eye) = (s.stance, s.eye);
        step(&mut s, &input, &w, TICK);
        let way = (s.eye - eye).signum();
        if s.eye != eye {
            if way != heading && heading != 0.0 {
                turns += 1
            }
            heading = way
        }
        if s.stance != was {
            flips += 1
        }
        top = top.max((s.vx * s.vx + s.vz * s.vz).sqrt());
    }
    Run { distance: (s.x * s.x + s.z * s.z).sqrt(), flips, top, turns }
}

#[test]
fn crouch_tapped_while_running_and_walking() {
    let plain = run(true, 0, 0);
    println!("running {SECONDS} s, plain sprint: {:.1} m ({:.2} m/s)", plain.distance, plain.distance / SECONDS);
    println!("period(ticks) held  distance  vs sprint  top m/s  stance flips");
    let (mut best, mut bobs) = (plain.distance, 0);
    for &(period, down) in
        &[(2, 1), (4, 2), (8, 4), (16, 8), (32, 4), (48, 4), (64, 4), (80, 4), (96, 4), (112, 4), (128, 4), (192, 4)]
    {
        let r = run(true, period, down);
        best = best.max(r.distance);
        bobs = bobs.max(r.turns);
        println!(
            "{period:>13} {down:>4} {:>8.1}m {:>+9.1}% {:>8.2} {:>13}",
            r.distance,
            (r.distance / plain.distance - 1.0) * 100.0,
            r.top,
            r.flips
        );
    }
    let walk = run(false, 0, 0);
    println!("walking {SECONDS} s, no crouch: {:.1} m", walk.distance);
    let mut flips = 0;
    for &(period, down) in &[(2, 1), (4, 2), (8, 4), (12, 6), (16, 8), (32, 16)] {
        let r = run(false, period, down);
        flips = flips.max(r.flips);
        bobs = bobs.max(r.turns);
        println!(
            "{period:>13} {down:>4} {:>8.1}m {:>+9.1}% {:>8.2} {:>13}",
            r.distance,
            (r.distance / walk.distance - 1.0) * 100.0,
            r.top,
            r.flips
        );
    }
    assert!(
        best <= plain.distance * 1.02,
        "tapping crouch while running covers {:.1} m against {:.1} m for a plain sprint",
        best,
        plain.distance
    );
    println!("most turns of the head: {bobs} in {SECONDS} s");
    assert!(f64::from(bobs) <= SECONDS * 4.0, "tapping crouch turns the head round {bobs} times in {SECONDS} s");
    assert!(
        f64::from(flips) <= SECONDS * 4.0,
        "tapping crouch while walking flips the stance {flips} times in {SECONDS} s"
    );
}

#[test]
fn crouch_and_jump_tapped_under_a_low_ceiling() {
    for ceiling in [1.85, 2.0, 2.2, 2.4, 50.0] {
        let w = World {
            boxes: vec![holdfast_sim::movement::Bx { min: [-50.0, ceiling, -50.0], max: [50.0, ceiling + 1.0, 50.0] }],
            floor: 0.0,
            terrain: None,
            ..Default::default()
        };
        let mut s = spawn(0.0, 0.0, 0.0);
        let (mut turns, mut heading) = (0, 0.0f64);
        for t in 0..(SECONDS / TICK) as u32 {
            let crouched = s.stance == Stance::Crouch;
            let input = MoveInput {
                forward: 0.0,
                right: 0.0,
                yaw: 0.0,
                jump: crouched && t % 2 == 0,
                mantle: false,
                sprint: false,
                walk: false,
                stance: if crouched { Stance::Stand } else { Stance::Crouch },
            };
            let eye = s.eye;
            step(&mut s, &input, &w, TICK);
            let way = (s.eye - eye).signum();
            if s.eye != eye {
                if way != heading && heading != 0.0 {
                    turns += 1
                }
                heading = way
            }
        }
        assert!(
            f64::from(turns) <= SECONDS * 4.0,
            "under a {ceiling} m ceiling the head turned round {turns} times in {SECONDS} s"
        );
    }
}
