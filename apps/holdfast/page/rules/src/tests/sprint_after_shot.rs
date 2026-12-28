use holdfast_sim::input::{from_move_input, packed, ADS, FIRE, RELOAD};
use holdfast_sim::movement::{MoveInput, Stance, World};
use holdfast_sim::player::{player_spawn, player_step, Match, Player, PlayerTick, SPRINT_AFTER_SHOT};

const SPRINT: MoveInput = MoveInput {
    forward: 1.0,
    right: 0.0,
    yaw: 0.0,
    jump: false,
    mantle: false,
    sprint: true,
    walk: false,
    stance: Stance::Stand,
};
const WAIT_TICKS: u32 = 20;

fn world() -> World {
    World { boxes: vec![], floor: 0.0, terrain: None, ..Default::default() }
}
fn step(p: &mut Player, w: &World, t: u32, mi: &MoveInput, extra: u32) -> PlayerTick {
    let m = Match { world: w, seed: 3 };
    let mut out = PlayerTick::default();
    assert!(player_step(p, &packed(&from_move_input(t, mi, 0.0, extra)), &m, &mut out));
    out
}
fn spawn() -> Player {
    player_spawn(1.0, 0.0, 0.0, 0.0, false)
}
fn shot_from_sprint(w: &World) -> (Player, u32) {
    let mut p = spawn();
    for t in 0..192 {
        step(&mut p, w, t, &SPRINT, 0);
    }
    assert!(p.mv.sprinting && p.lowered == 1.0);
    for t in 192..256 {
        if step(&mut p, w, t, &SPRINT, if t == 192 { FIRE } else { 0 }).gun.count > 0 {
            return (p, t + 1);
        }
    }
    panic!("no shot out of the sprint")
}

#[test]
fn the_wait_is_three_tenths_of_a_second_and_whole_ticks_round_it_up() {
    assert_eq!(SPRINT_AFTER_SHOT, 0.30);
    assert_eq!(WAIT_TICKS, (SPRINT_AFTER_SHOT * 64.0).ceil() as u32);
}

#[test]
fn tapping_fire_with_sprint_held_never_sprints_and_never_lowers_the_gun_between_shots() {
    let w = world();
    let (mut p, mut t) = (spawn(), 0);
    for _ in 0..192 {
        step(&mut p, &w, t, &SPRINT, 0);
        t += 1
    }
    assert!(p.mv.sprinting && p.lowered == 1.0);
    let mut first = t;
    while step(&mut p, &w, first, &SPRINT, if first == t { FIRE } else { 0 }).gun.count == 0 {
        first += 1;
        assert!(first < t + 64)
    }
    let presses: Vec<u32> = (0..8).map(|i| first + (i as f64 * 0.15 * 64.0).round() as u32).collect();
    let (mut shots, mut last) = (vec![first], first);
    let mut seen = vec![];
    for k in first + 1..presses[7] + 64 {
        let out = step(&mut p, &w, k, &SPRINT, if presses.iter().any(|&q| k >= q && k < q + 4) { FIRE } else { 0 });
        if out.gun.count > 0 {
            assert!(!p.mv.sprinting && p.lowered == 0.0, "a shot at tick {k} while sprinting or lowered");
            shots.push(k);
            last = k;
        }
        seen.push((k, p.mv.sprinting, p.lowered));
    }
    assert_eq!(shots.len(), 8, "every tap fires: {shots:?}, pressed {presses:?}");
    for (i, s) in shots.iter().enumerate().skip(1) {
        assert!(*s >= presses[i] && *s <= presses[i] + 1, "tap {i} pressed at {} fired at {s}", presses[i])
    }
    for &(k, sprinting, lowered) in &seen {
        if k > first && k <= last {
            assert!(!sprinting && lowered == 0.0, "tick {k} between shots: sprinting {sprinting}, lowered {lowered}")
        }
    }
    let back = seen.iter().find(|s| s.0 > last && s.1).map(|s| s.0);
    assert_eq!(back, Some(last + WAIT_TICKS), "the sprint came back at {back:?}, the last shot was at {last}");
}

fn same_as_sprint_up(
    name: &str,
    p: Player,
    from: u32,
    w: &World,
    script: &dyn Fn(u32) -> (MoveInput, u32),
) -> Option<u32> {
    let (mut a, mut b) = (p, p);
    let (mut last_a, mut back) = (0, None);
    for k in 1..=80 {
        let (mi, extra) = script(k);
        let out_a = step(&mut a, w, from + k - 1, &mi, extra);
        let up = MoveInput { sprint: mi.sprint && k >= last_a + WAIT_TICKS, ..mi };
        let out_b = step(&mut b, w, from + k - 1, &up, extra);
        assert_eq!(
            format!("{a:?}"),
            format!("{b:?}"),
            "{name}: tick {k} after the shot differs from the same with sprint up"
        );
        assert_eq!(out_a.gun.count, out_b.gun.count);
        if out_a.gun.count > 0 {
            assert!(!a.mv.sprinting && a.lowered == 0.0, "{name}: a shot while sprinting or lowered at {k}");
            last_a = k;
        }
        if a.mv.sprinting && back.is_none() {
            back = Some(k)
        }
        if a.mv.sprinting {
            assert!(
                k >= last_a + WAIT_TICKS,
                "{name}: sprinting {k} ticks after the shot, {} after the last",
                k - last_a
            )
        }
    }
    back
}

#[test]
fn nothing_the_player_does_brings_the_sprint_back_inside_the_wait() {
    let w = world();
    let (p, from) = shot_from_sprint(&w);
    let held = |extra: u32| move |_k: u32| (SPRINT, extra);
    assert_eq!(same_as_sprint_up("nothing", p, from, &w, &held(0)), Some(WAIT_TICKS));
    let back = same_as_sprint_up("second tap", p, from, &w, &|k| (SPRINT, if k == 10 { FIRE } else { 0 }));
    assert_eq!(back, Some(10 + WAIT_TICKS));
    same_as_sprint_up("release and press", p, from, &w, &|k| {
        (MoveInput { sprint: !(1..=2).contains(&k), ..SPRINT }, 0)
    });
    same_as_sprint_up("release and press late", p, from, &w, &|k| (MoveInput { sprint: k != 18, ..SPRINT }, 0));
    same_as_sprint_up("reload", p, from, &w, &|k| (SPRINT, if k == 1 { RELOAD } else { 0 }));
    same_as_sprint_up("aim", p, from, &w, &|k| (SPRINT, if k <= 5 { ADS } else { 0 }));
    same_as_sprint_up("crouch", p, from, &w, &|k| {
        (MoveInput { stance: if k <= 4 { Stance::Crouch } else { Stance::Stand }, ..SPRINT }, 0)
    });
    same_as_sprint_up("jump", p, from, &w, &|k| (MoveInput { jump: k <= 2, ..SPRINT }, 0));
}

#[test]
fn a_shot_at_a_jog_holds_off_a_sprint_pressed_after_it_for_the_rest_of_the_wait() {
    let w = world();
    let jog = MoveInput { sprint: false, ..SPRINT };

    let mut p = spawn();
    for t in 0..128 {
        step(&mut p, &w, t, &jog, 0);
    }
    assert_eq!(p.lowered, 0.0);
    assert_eq!(step(&mut p, &w, 128, &jog, FIRE).gun.count.min(1), 1, "a shot at a jog is at once");
    let mut back = None;
    for k in 1..64 {
        step(&mut p, &w, 128 + k, &MoveInput { sprint: k >= 6, ..SPRINT }, 0);
        if p.mv.sprinting {
            back = Some(k);
            break;
        }
    }
    assert_eq!(back, Some(WAIT_TICKS), "the sprint came back {back:?} ticks after the shot");
}
