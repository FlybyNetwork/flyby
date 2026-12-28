use holdfast_sim::movement::{spawn, step, Bx, MoveInput, MoveState, Stance, World, RADIUS, TICK, TRAVERSALS};
use holdfast_sim::player::{eye_point, EYE_MARGIN};

const FACE: f64 = -4.0;

#[test]
fn a_move_that_changes_kind_does_not_throw_the_eye() {
    const MOST: f64 = 5.0;
    let w = World {
        boxes: vec![Bx { min: [-3.0, 0.0, FACE - 0.3], max: [3.0, 1.1, FACE] }],
        floor: 0.0,
        terrain: None,
        ..Default::default()
    };
    let still = MoveInput {
        forward: 0.0,
        right: 0.0,
        yaw: 0.0,
        jump: false,
        mantle: false,
        sprint: false,
        walk: false,
        stance: Stance::Stand,
    };
    for (from, to) in (0..3).flat_map(|up| (3..6).flat_map(move |over| [(up, over), (over, up)])) {
        for at in 1..40 {
            let mut s = spawn(0.0, 0.0, FACE + 0.3);
            step(&mut s, &still, &w, TICK);
            step(&mut s, &MoveInput { jump: true, mantle: true, ..still }, &w, TICK);
            let begun = s.traverse.expect("a vault over the wall");
            s.traverse = Some(holdfast_sim::movement::Traversing { kind: from, t: 0.0, ..begun });
            let (mut path, mut feet) = (vec![eye_point(&s, 0.0, &w)], vec![[s.x, s.y, s.z]]);
            for i in 0..240 {
                if let Some(t) = s.traverse.as_mut().filter(|_| i == at) {
                    let u = t.progress();
                    (t.kind, t.t) = (to, u * TRAVERSALS[to].seconds);
                }
                step(&mut s, &still, &w, TICK);
                path.push(eye_point(&s, 0.0, &w));
                feet.push([s.x, s.y, s.z]);
            }
            for (i, (e, b)) in path.windows(2).zip(feet.windows(2)).enumerate() {
                let went = |q: &[[f64; 3]]| (0..3).map(|k| (q[1][k] - q[0][k]).powi(2)).sum::<f64>().sqrt();
                assert!(
                    went(e) <= went(b) + MOST * TICK,
                    "kind {from} to {to} at tick {at}: the eye goes {:.3} m on tick {i}, its feet {:.3}",
                    went(e),
                    went(b)
                );
            }
            assert_eq!(s.eye, Stance::Stand.eye(), "kind {from} to {to} at tick {at}");
        }
    }
}

const EYE_STEP: f64 = 0.12;

struct Vault {
    kind: usize,
    most: f64,
    inside: bool,
    over_feet: f64,
    in_first: bool,
    through: bool,
}

fn vault(w: &World, s: MoveState, press: &MoveInput, after: &MoveInput) -> Option<Vault> {
    let (mut s, mut out) = (s, None);
    for i in 0..400 {
        let was = s;
        step(&mut s, if out.is_none() { press } else { after }, w, TICK);
        if out.is_none() {
            let Some(t) = s.traverse else {
                if i > 200 {
                    return None;
                } else {
                    continue;
                }
            };
            if !TRAVERSALS[t.kind].over {
                return None;
            }
            out = Some(Vault {
                kind: t.kind,
                most: 0.0,
                inside: false,
                over_feet: f64::MAX,
                in_first: false,
                through: false,
            });
        }
        let o = out.as_mut()?;
        let (a, b) = (eye_point(&was, press.yaw, w), eye_point(&s, press.yaw, w));
        let went = |p: [f64; 3], q: [f64; 3]| (0..3).map(|k| (q[k] - p[k]).powi(2)).sum::<f64>().sqrt();
        o.most = o.most.max(went(a, b) - went([was.x, was.y, was.z], [s.x, s.y, s.z]));
        o.inside |= w
            .near(b[0], b[0], b[2], b[2])
            .into_iter()
            .any(|i| (0..3).all(|k| b[k] > w.boxes[i].min[k] && b[k] < w.boxes[i].max[k]));
        o.over_feet = o.over_feet.min(b[1] - s.y);
        o.through |= w.near(s.x, s.x, s.z, s.z).into_iter().map(|i| &w.boxes[i]).any(|b| {
            s.x > b.min[0]
                && s.x < b.max[0]
                && s.z > b.min[2]
                && s.z < b.max[2]
                && b.min[1] < s.y + 2.0 * EYE_MARGIN
                && b.max[1] > s.y + Stance::Stand.eye()
        });
        o.in_first |= w.boxes.first().is_some_and(|x| (0..3).all(|k| x.min[k] < b[k] && b[k] < x.max[k]));
        if s.traverse.is_none() && s.eye == Stance::Stand.eye() {
            break;
        }
    }
    out
}

const PRESS: MoveInput = MoveInput {
    forward: 0.0,
    right: 0.0,
    yaw: 0.0,
    jump: true,
    mantle: true,
    sprint: false,
    walk: false,
    stance: Stance::Stand,
};

#[test]
fn a_vaulters_eye_eases_under_what_hangs_over_it() {
    let (mut bad, mut kinds, mut open, mut n) = (vec![], [0; 6], 0.0f64, 0);
    for top in [0.5, 0.81, 1.1, 1.3, 1.5, 1.7] {
        for (solid, deep) in [("rail", 0.1), ("wall", 0.2), ("wall", 0.9)] {
            for under in [None, Some(1.8), Some(1.9), Some(2.1), Some(2.4), Some(2.8)] {
                for (ahead, thick) in [(0.0, 0.3), (0.5, 0.3), (-0.6, 0.3), (0.5, 2.0)] {
                    if under.is_none() && ahead != 0.0 {
                        continue;
                    }
                    let bottom = if solid == "rail" { top - 0.11 } else { 0.0 };
                    let mut boxes = vec![Bx { min: [-3.0, bottom, FACE - deep], max: [3.0, top, FACE] }];
                    if let Some(u) = under {
                        boxes.push(Bx { min: [-3.0, u, FACE + ahead - thick], max: [3.0, u + 0.3, FACE + ahead] })
                    }
                    let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
                    for from in [0.0, 0.4, 3.0] {
                        let mut s = spawn(0.0, 0.0, FACE + 0.3 + from);
                        let run = MoveInput { forward: 1.0, sprint: true, jump: false, mantle: false, ..PRESS };
                        let still = MoveInput { jump: false, mantle: false, ..PRESS };
                        for _ in 0..if from > 1.0 { 200 } else { 5 } {
                            if from > 1.0 && s.z - FACE < 1.2 {
                                break;
                            }
                            step(&mut s, if from > 1.0 { &run } else { &still }, &w, TICK)
                        }
                        let press = if from > 1.0 { MoveInput { jump: true, mantle: true, ..run } } else { PRESS };
                        let Some(v) = vault(&w, s, &press, &still) else {
                            continue;
                        };
                        n += 1;
                        kinds[v.kind] += 1;
                        if under.is_none() {
                            open = open.max(v.most)
                        }
                        if v.most > EYE_STEP || v.inside {
                            bad.push(format!("{solid} {top} by {deep}, over it {under:?} at {ahead} by {thick}, from {from}: kind {} {:.3} m{}", v.kind, v.most, if v.inside { ", in a solid" } else { "" }))
                        }
                    }
                }
            }
        }
    }
    println!("{n} vaults, by kind {kinds:?}, in the open at most {open:.3} m");
    assert!(bad.is_empty(), "{} of {n}: {:#?}", bad.len(), &bad[..bad.len().min(12)]);
    assert!(kinds[3..].iter().all(|&k| k > 20), "by kind {kinds:?}");
}

#[test]
fn a_vaulters_eye_stays_over_the_wall_and_the_feet_before_a_low_slab() {
    let (mut bad, mut n) = (vec![], 0);
    for (top, under) in [(1.7, 1.3), (1.5, 1.3), (1.3, 1.25), (1.1, 1.05)] {
        for deep in [0.1, 0.3, 0.6] {
            for gap in [0.25, 0.5] {
                let boxes = vec![
                    Bx { min: [-3.0, 0.0, FACE - deep], max: [3.0, top, FACE] },
                    Bx { min: [-3.0, under, FACE - deep - 1.6], max: [3.0, under + 0.2, FACE - deep - gap] },
                ];
                let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
                let mut s = spawn(0.0, 0.0, FACE + 0.3);
                for _ in 0..5 {
                    step(&mut s, &MoveInput { jump: false, mantle: false, ..PRESS }, &w, TICK)
                }
                let Some(v) = vault(&w, s, &PRESS, &MoveInput { jump: false, mantle: false, ..PRESS }) else {
                    continue;
                };
                n += 1;
                println!("{top} by {deep}, a slab {under} up {gap} past it: kind {}, {:.3} m a tick, {:.2} over the feet, in the wall {}", v.kind, v.most, v.over_feet, v.in_first);
                if v.in_first || v.over_feet < 0.0 || v.most > EYE_STEP {
                    bad.push((top, deep, under, gap))
                }
            }
        }
    }
    assert!(bad.is_empty() && n > 5, "{} of {n}: {bad:?}", bad.len());
}

#[test]
fn a_vaulters_eye_does_not_duck_beside_a_post_on_the_wall() {
    let still = MoveInput { jump: false, mantle: false, ..PRESS };
    for top in [0.6, 1.1, 1.5] {
        for side in [-0.35, -0.31, -0.2, -0.1, 0.02] {
            let sill = Bx { min: [-3.0, 0.0, FACE - 0.3], max: [3.0, top, FACE] };
            let post = Bx { min: [side - 0.3, top, FACE - 0.3], max: [side, 7.0, FACE] };
            let eye = |boxes: Vec<Bx>| {
                let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
                let mut s = spawn(0.03, 0.0, FACE + 0.3);
                for _ in 0..5 {
                    step(&mut s, &still, &w, TICK)
                }
                vault(&w, s, &PRESS, &still).expect("a vault")
            };
            let (open, beside) = (eye(vec![sill]), eye(vec![sill, post]));
            println!(
                "{top} wall, a post to {side}: {:.2} over the feet, {:.2} without it",
                beside.over_feet, open.over_feet
            );
            assert!(
                beside.over_feet == open.over_feet && beside.most == open.most,
                "{top} wall, a post to {side}: {:.2} over the feet, {:.2} without it",
                beside.over_feet,
                open.over_feet
            );
        }
    }
}

#[test]
fn a_vault_caught_under_an_overhang_does_not_throw_the_eye() {
    let (mut bad, mut n, mut inside) = (vec![], 0, 0);
    let still = MoveInput { jump: false, mantle: false, ..PRESS };
    let press = MoveInput { forward: 1.0, jump: false, ..PRESS };
    for top in [0.9, 1.1, 1.5, 1.72, 2.0] {
        for gap in [0.35, 0.5, 0.8, 1.2] {
            for deep in [0.1, 0.6] {
                for (edge, side) in [(0.0, 3.0), (0.1, 3.0), (2.0, 3.0), (0.0, -0.1), (0.1, -0.1)] {
                    let slab =
                        Bx { min: [-6.0, top + gap, FACE - deep - 1.0], max: [side, top + gap + 0.2, FACE + edge] };
                    let w = World {
                        boxes: vec![Bx { min: [-3.0, 0.0, FACE - deep], max: [3.0, top, FACE] }, slab],
                        floor: 0.0,
                        terrain: None,
                        ..Default::default()
                    };
                    for (up, back, vy) in (0..26).flat_map(|i| {
                        [(0.31, 0.0), (0.31, -3.0), (0.5, 0.0), (0.5, -3.0)]
                            .map(|(back, vy)| (i as f64 * 0.1, back, vy))
                    }) {
                        let in_slab = back - RADIUS < edge
                            && side > -RADIUS
                            && up + Stance::Stand.height() > slab.min[1]
                            && up < slab.max[1];
                        if in_slab {
                            continue;
                        }
                        let mut s = spawn(0.0, up, FACE + back);
                        (s.vy, s.grounded) = (vy, false);
                        let caught = (0..60).find_map(|i| {
                            let was = s;
                            step(&mut s, &MoveInput { mantle: i % 2 == 0, ..press }, &w, TICK);
                            s.traverse.map(|_| was)
                        });
                        let Some(v) = caught.filter(|c| !c.grounded).and_then(|c| vault(&w, c, &press, &still)) else {
                            continue;
                        };
                        n += 1;
                        inside += v.inside as u32;
                        if v.most > EYE_STEP {
                            bad.push(format!("wall {top} by {deep}, slab {gap} over it to {edge}, {side}, from {up} and {back} at {vy}: kind {} {:.3} m", v.kind, v.most))
                        }
                    }
                }
            }
        }
    }
    println!("{n} catches, {} over {EYE_STEP} m, {inside} with the eye in a solid on the way", bad.len());
    assert!(bad.is_empty() && n > 1000, "{} of {n}: {:#?}", bad.len(), &bad[..bad.len().min(6)]);
}
