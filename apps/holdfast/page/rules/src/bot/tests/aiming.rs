use super::*;

fn looks_at(boxes: Vec<crate::movement::Bx>, yaw: f64) -> (bool, Vec<usize>) {
    let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
    let eye = eye_point(&spawn(0.0, 0.0, 0.0), 0.0, &w);
    let pose = BodyPose::of(&spawn(0.0, 0.0, -12.0), yaw);
    let body = shape(&pose, &w);
    let mut b = Bot::steady(1);
    let first = b.aim_at(&w, eye, 0, &pose, &body);
    b.part = None;
    let looks = (0..64)
        .map(|_| {
            LOOKS.with(|n| n.set(0));
            assert_eq!(b.aim_at(&w, eye, 0, &pose, &body), first, "its aim hops");
            LOOKS.with(|n| n.get())
        })
        .collect();
    (clear(&w, eye, first), looks)
}
fn wall_end(x: f64) -> Vec<crate::movement::Bx> {
    vec![crate::movement::Bx { min: [-9.0, 0.0, -11.4], max: [x, 3.0, -11.0] }]
}

#[test]
fn a_bots_choice_of_what_to_aim_at_costs_a_bounded_number_of_looks() {
    let (mut most, mut sum, mut ticks) = (0, 0, 0);
    for yaw in [0.0, 0.5, 1.0, -0.5].map(|t| t * core::f64::consts::PI) {
        let (_, open) = looks_at(Vec::new(), yaw);
        assert!(open.iter().sum::<usize>() <= 80 && open.iter().all(|&n| n <= 5), "in the open: {open:?}");
        let low =
            (5..36).map(|k| vec![crate::movement::Bx { min: [-9.0, 0.0, -11.4], max: [9.0, k as f64 * 0.05, -11.0] }]);
        for wall in low.chain((-10..11).map(|k| wall_end(k as f64 * 0.05))) {
            let (_, looks) = looks_at(wall, yaw);
            (most, sum, ticks) =
                (most.max(*looks.iter().max().unwrap()), sum + looks.iter().sum::<usize>(), ticks + looks.len());
        }
    }
    println!("LOOKS behind a wall: mean {:.2}, worst {most}", sum as f64 / ticks as f64);
    assert!(most <= 60, "{most} looks in a tick");
}

#[test]
fn a_bot_aims_at_a_forearm_out_past_a_walls_end() {
    for x in [0.25, 0.27, 0.29] {
        assert!(looks_at(wall_end(x), -core::f64::consts::FRAC_PI_2).0, "wall to {x}: aimed behind it")
    }
}

#[test]
fn flight_is_the_rules() {
    use crate::ballistics::{advance, shoot};
    {
        let s = ROUND;
        let mut b = shoot(0.0, 100.0, 0.0, 1.0, 0.0, 0.0, s);
        for d in [30.0, 100.0, 200.0, 300.0] {
            let mut was = b;
            while b.x < d {
                was = b;
                assert!(advance(&mut b, TICK, &World::default()).is_none())
            }
            let f = if b.x > was.x { (d - was.x) / (b.x - was.x) } else { 1.0 };
            let (age, fell) = (was.age + (b.age - was.age) * f, 100.0 - (was.y + (b.y - was.y) * f));
            let (t, drop) = flight(s, d);
            assert!(
                (t - age).abs() <= 0.01 && (drop - fell).abs() <= 0.02 + 0.03 * drop,
                "{d} m: {t:.3} s {drop:.3} m, the rules {age:.3} s {fell:.3} m"
            );
        }
    }
}
