use holdfast_sim::hear::{steps, STEPS, STEPS_SOFT};
use holdfast_sim::movement::{spawn, step, MoveInput, Stance, World, TICK};
use holdfast_sim::terrain::{Grid, TerrainSpec};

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
const CLIP_CUT: f64 = (2.1 + 4.0) / 2.0;

fn ramp(grade: f64) -> World {
    let grid = Grid::new(
        -1000.0,
        -1000.0,
        2000.0,
        2,
        2,
        vec![-1000.0 * grade, 1000.0 * grade, -1000.0 * grade, 1000.0 * grade],
    );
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

fn heard(w: &World, s: &holdfast_sim::movement::MoveState, yaw: f64) -> (f64, f64) {
    (steps(w, s, yaw), holdfast_sim::movement::gait(w, s, yaw))
}

fn run(grade: f64, f: f64, r: f64, walk: bool) -> (f64, f64, f64) {
    let (w, yaw) = (ramp(grade), (-f).atan2(r));
    let input = MoveInput { forward: f, right: r, yaw, walk, ..IDLE };
    let mut s = spawn(0.0, 0.0, 0.0);
    for _ in 0..128 {
        step(&mut s, &input, &w, TICK)
    }
    assert!(s.grounded && s.vx > 0.0 && s.vz.abs() < 1e-6 * s.vx, "{s:?}");
    let (reach, clip) = heard(&w, &s, yaw);
    (s.vx.hypot(s.vz), reach, clip)
}

const D: f64 = core::f64::consts::FRAC_1_SQRT_2;
const WAYS: [(&str, f64, f64); 8] = [
    ("ahead", 1.0, 0.0),
    ("ahead-right", D, D),
    ("right", 0.0, 1.0),
    ("back-right", -D, D),
    ("back", -1.0, 0.0),
    ("back-left", -D, -D),
    ("left", 0.0, -1.0),
    ("ahead-left", D, -D),
];

#[test]
fn a_jog_and_a_walk_any_way_on_any_slope_sound_and_look_as_they_do_straight_ahead_on_the_flat() {
    let (_, jog_reach, jog_clip) = run(0.0, 1.0, 0.0, false);
    let (_, walk_reach, walk_clip) = run(0.0, 1.0, 0.0, true);
    assert_eq!((jog_reach, walk_reach), (STEPS, STEPS_SOFT));
    assert!(jog_clip > CLIP_CUT && walk_clip < CLIP_CUT);
    let mut wrong = Vec::new();
    for grade in [0.0, 0.3, -0.3, 0.6, -0.6] {
        for (name, f, r) in WAYS {
            for (walk, reach0, clip0) in [(false, jog_reach, jog_clip), (true, walk_reach, walk_clip)] {
                let (speed, reach, clip) = run(grade, f, r, walk);
                let gait = if walk { "walk" } else { "jog" };
                eprintln!("{gait:4} {name:11} grade {grade:+.1}: {speed:.3} m/s, heard {reach:.0} m, clip reads {clip:.3} ({})", if clip > CLIP_CUT { "jog clip" } else { "walk clip" });
                if reach != reach0 || (clip > CLIP_CUT) != (clip0 > CLIP_CUT) || (clip / clip0 - 1.0).abs() > 0.02 {
                    wrong.push(format!("{gait} {name} {grade:+.1}"))
                }
            }
        }
    }
    assert!(wrong.is_empty(), "heard or drawn unlike straight ahead on the flat: {wrong:?}");
}
