use holdfast_sim::body_state::{BodyState, HIP_LIMIT};
use holdfast_sim::hitbox::MAX_TWIST;
use holdfast_sim::movement::{spawn, MoveState, Stance, TICK};
use holdfast_sim::player::wrap_yaw;

fn stood(stance: Stance, speed: f64) -> MoveState {
    MoveState { stance, eye: stance.eye(), grounded: true, vz: speed, ..spawn(0.0, 0.0, 0.0) }
}

fn follows(table: &str) -> usize {
    let mut cases = 0;
    for case in table.split("# ").skip(1) {
        let (name, rows) = case.split_once('\n').unwrap();
        let mut b = BodyState::square(0.0);
        for (t, row) in rows.lines().enumerate() {
            let v: Vec<f64> = row.split(' ').map(|x| x.parse().unwrap()).collect();
            let s = stood(Stance::from_index(v[1]), v[2]);
            b = b.next(v[0], &s, TICK);
            assert!(
                wrap_yaw(b.hips(v[0]) - v[3]).abs() < 1e-3,
                "{name}, tick {t}: hips {} from the view, drawn {}",
                b.hips(v[0]),
                v[3]
            );
            assert_eq!(b.step as f64, v[4], "{name}, tick {t}: the turn step");
        }
        cases += 1;
    }
    cases
}

#[test]
fn the_hips_turn_as_they_are_drawn() {
    assert_eq!(follows(include_str!("../../fixtures/hips.txt")), 11)
}

#[test]
fn no_spin_leaves_the_hips_past_the_limit() {
    let mut r = 0x9e37_79b9_u32;
    let mut unit = move || {
        r ^= r << 13;
        r ^= r >> 17;
        r ^= r << 5;
        r as f64 / u32::MAX as f64
    };
    let (mut b, mut yaw, mut rate, mut steps) = (BodyState::square(0.0), 0.0, 0.0, 0);
    let mut s = stood(Stance::Stand, 0.0);
    for t in 0..200_000 {
        if t % 24 == 0 {
            rate = (unit() - 0.5) * if unit() < 0.3 { 400.0 } else { 12.0 }
        }
        if t % 97 == 0 {
            s = MoveState {
                grounded: unit() < 0.9,
                ..stood(Stance::from_index((unit() * 1.999).floor()), if unit() < 0.3 { 3.0 } else { 0.0 })
            }
        }
        yaw = wrap_yaw(yaw + rate * TICK);
        b = b.next(yaw, &s, TICK);
        steps += (b.step != 0) as u32;
        assert!(b.hips(yaw).abs() <= MAX_TWIST + 1e-9, "tick {t}: {}", b.hips(yaw));
        assert!(b.step == 0 || s.stance == Stance::Stand, "tick {t}: a step while not standing");
        if b.step == 0 && s.stance == Stance::Stand && s.grounded && s.vz == 0.0 {
            assert!(b.hips(yaw).abs() <= HIP_LIMIT + 1e-9, "tick {t}: planted {} behind", b.hips(yaw))
        }
    }
    assert!(steps > 1000, "{steps}");
}

#[test]
fn a_placed_body_stands_square_to_its_first_view() {
    for yaw in [0.0, 2.5, -3.0] {
        assert_eq!(BodyState::UNSEEN.next(yaw, &stood(Stance::Stand, 0.0), TICK), BodyState::square(yaw));
        assert_eq!(BodyState::UNSEEN.hips(yaw), 0.0);
    }
}
