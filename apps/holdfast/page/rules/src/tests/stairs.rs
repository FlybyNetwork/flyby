use holdfast_sim::movement::{spawn, step, Bx, MoveInput, MoveState, Stance, World, TICK};
use holdfast_sim::player::eye_point;

fn camera(s: &MoveState, yaw: f64, w: &World) -> [f64; 3] {
    let e = eye_point(s, yaw, w);
    [e[0], e[1] + s.step_ease, e[2]]
}
fn inside(w: &World, p: [f64; 3]) -> Option<Bx> {
    w.boxes.iter().copied().find(|b| (0..3).all(|i| p[i] > b.min[i] && p[i] < b.max[i]))
}

fn tread_and_beam(near: f64, over: f64) -> World {
    World {
        boxes: vec![
            Bx { min: [-2.0, 0.0, -1.0], max: [2.0, 0.25, 1.0] },
            Bx { min: [-2.0, over, -4.0], max: [2.0, over + 0.3, near] },
        ],
        floor: 0.0,
        terrain: None,
        ..Default::default()
    }
}

#[test]
fn stepping_down_under_a_beam_just_over_head_height_keeps_the_camera_out_of_it() {
    let mut most = 0.0f64;
    for k in 0..12 {
        let near = -1.0 - 2.0 * 0.3 - 0.005 - 0.02 * k as f64;
        for (over, stance, sprint) in
            [(1.82, Stance::Stand, false), (1.82, Stance::Stand, true), (1.27, Stance::Crouch, false)]
        {
            let w = tread_and_beam(near, over);
            let mut s = spawn(0.0, 0.25, 0.5);
            for t in 0..120 {
                let input = MoveInput {
                    forward: if t >= 30 { 1.0 } else { 0.0 },
                    right: 0.0,
                    yaw: 0.0,
                    jump: false,
                    mantle: false,
                    sprint,
                    walk: false,
                    stance,
                };
                step(&mut s, &input, &w, TICK);
                let c = camera(&s, 0.0, &w);
                if let Some(b) = inside(&w, c) {
                    panic!("near {near:.3} {stance:?} tick {t}: the camera at {c:?} is inside {b:?}")
                }
                most = most.max(s.step_ease);
            }
            assert!(s.z < near - 0.3 && s.y == 0.0, "the body did not walk off the tread under the beam: {s:?}");
        }
    }
    assert!(most > 0.15, "no step down eased the camera ({most:.3} m)");
}
