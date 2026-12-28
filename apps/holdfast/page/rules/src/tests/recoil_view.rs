use holdfast_sim::accuracy::{GunMotion, ONE_HAND_KICK};
use holdfast_sim::attachments::GRIP;
use holdfast_sim::gun::{gun_spawn, gun_step, view_turn, GunTick};
use holdfast_sim::input::{from_move_input, packed, ADS, FIRE};
use holdfast_sim::movement::TICK;
use holdfast_sim::movement::{MoveInput, Stance, World};
use holdfast_sim::player::{apply_hit, player_spawn, player_step, Match, Player, PlayerTick};
use holdfast_sim::recoil::{recoil_pattern, shot_index_of};
use holdfast_sim::rng::Rng;
use holdfast_sim::weapons::{gun_def, spray_pattern, GunDef, BARE};

const STILL: MoveInput = MoveInput {
    forward: 0.0,
    right: 0.0,
    yaw: 0.0,
    jump: false,
    mantle: false,
    sprint: false,
    walk: false,
    stance: Stance::Stand,
};

struct Host {
    p: Player,
    out: PlayerTick,
    t: u32,
    yaw: f64,
    pitch: f64,
}
impl Host {
    fn new() -> Host {
        Host { p: player_spawn(1.0, 0.0, 0.0, 0.0, false), out: PlayerTick::default(), t: 0, yaw: 0.0, pitch: 0.0 }
    }
    fn tick(&mut self, w: &World, buttons: u32) {
        let m = Match { world: w, seed: 7 };
        player_step(
            &mut self.p,
            &packed(&from_move_input(self.t, &MoveInput { yaw: self.yaw, ..STILL }, self.pitch, buttons)),
            &m,
            &mut self.out,
        );
        self.t += 1;
        self.yaw -= self.out.turn.0;
        self.pitch += self.out.turn.1;
    }
}
fn world() -> World {
    World { floor: 0.0, terrain: None, ..Default::default() }
}

fn burst(h: &mut Host, w: &World, aimed: bool, rounds: usize) -> Vec<(f64, f64)> {
    let hold = if aimed { ADS } else { 0 };
    for _ in 0..40 {
        h.tick(w, hold)
    }
    let mut shots = Vec::new();
    while shots.len() < rounds {
        h.tick(w, hold | FIRE);
        if h.out.gun.count > 0 {
            shots.push(h.out.gun.shots[0])
        }
    }
    shots
}

#[test]
fn aimed_each_shot_turns_the_view_up_and_sideways_and_the_bullets_go_along_it() {
    let w = world();
    let mut h = Host::new();
    let shots = burst(&mut h, &w, true, 10);
    assert!(h.p.ads > 0.99);
    assert!(h.pitch * DEG > 1.0, "ten aimed rounds climbed the view {:.2} degrees", h.pitch * DEG);
    assert!(h.yaw.abs() * DEG > 0.05, "ten aimed rounds turned the view {:.3} degrees sideways", h.yaw * DEG);
    let up = shots.iter().map(|s| s.1).sum::<f64>() / shots.len() as f64;
    assert!(up.abs() < h.pitch * 0.2, "the shots left {up} rad above the view on average; it climbed {}", h.pitch);
}

#[test]
fn from_the_hip_only_the_climb_turns_the_view_and_the_sideways_kick_moves_the_bullets() {
    let w = world();
    let (mut hip, mut aimed) = (Host::new(), Host::new());
    let (from_hip, sighted) = (burst(&mut hip, &w, false, 10), burst(&mut aimed, &w, true, 10));
    assert_eq!(hip.yaw, 0.0, "the hip turned the view sideways");
    assert!(hip.pitch > 0.0);
    let side = |s: &[(f64, f64)]| s[4..].iter().map(|s| s.0.abs()).sum::<f64>() / 6.0;
    assert!(
        side(&from_hip) > 2.0 * side(&sighted) && side(&from_hip) > 0.002,
        "hip {} rad sideways, aimed {}",
        side(&from_hip),
        side(&sighted)
    );
}

#[test]
fn the_view_stays_where_the_recoil_left_it_and_the_next_burst_starts_the_pattern_again() {
    let w = world();
    let mut h = Host::new();
    burst(&mut h, &w, true, 12);
    let after_burst = h.pitch;
    for _ in 0..8 {
        h.tick(&w, ADS)
    }
    let (yaw, pitch) = (h.yaw, h.pitch);
    for _ in 0..120 {
        h.tick(&w, ADS);
        assert_eq!(h.out.turn, (0.0, 0.0), "the view moved in the pause")
    }
    assert!(pitch > after_burst && (h.yaw, h.pitch) == (yaw, pitch));
    assert_eq!(shot_index_of(&h.p.gun.recoil), 0.0, "the pattern did not start again");
    let first = |h: &mut Host| {
        let at = (h.yaw, h.pitch);
        h.tick(&w, ADS | FIRE);
        assert!(h.out.gun.count > 0);
        for _ in 0..8 {
            h.tick(&w, ADS)
        }
        (h.yaw - at.0, h.pitch - at.1)
    };
    let mut fresh = Host::new();
    for _ in 0..40 {
        fresh.tick(&w, ADS)
    }
    let (again, new) = (first(&mut h), first(&mut fresh));
    let step = gun_def(false, false).step(0);
    assert!(
        (again.0 - new.0).abs() < 1e-3 * new.0.abs() && (again.1 - new.1).abs() < 1e-12,
        "the second burst opened {again:?}, a fresh gun {new:?}"
    );
    assert!(
        (new.1 * DEG - step.1).abs() < 1e-9 && (new.0 * DEG + step.0).abs() < 1e-3 * step.0.abs(),
        "a single shot turned {new:?} rad, the first step is {step:?} degrees"
    );
}

#[test]
fn a_burst_resumed_part_way_through_recovery_carries_on_the_pattern_from_where_the_index_has_come_back_to() {
    let w = world();
    let mut h = Host::new();
    burst(&mut h, &w, true, 12);
    for _ in 0..24 {
        h.tick(&w, ADS)
    }
    let i = shot_index_of(&h.p.gun.recoil) as usize;
    assert!(i > 0 && i < 12, "index {i}");
    let at = h.pitch;
    h.tick(&w, ADS | FIRE);
    assert!(h.out.gun.count > 0);
    for _ in 0..8 {
        h.tick(&w, ADS)
    }
    let step = gun_def(false, false).step(i);
    assert!(
        ((h.pitch - at) * DEG - step.1).abs() < 1e-9,
        "turned {} degrees, step {i} is {}",
        (h.pitch - at) * DEG,
        step.1
    );
}

const DEG: f64 = 180.0 / std::f64::consts::PI;

fn held_spray(aimed: bool, grip: bool) -> Vec<(f64, f64)> {
    let w = world();
    let mut h = Host::new();
    h.p.gun.grip = grip;
    let hold = if aimed { ADS } else { 0 };
    for _ in 0..40 {
        h.tick(&w, hold)
    }
    let n = BARE.mag as usize;
    let mut views = Vec::new();
    while views.len() < n {
        let at = (-h.yaw * DEG, h.pitch * DEG);
        let press = h.p.gun.cooldown <= TICK && !h.p.gun.held;
        h.tick(&w, hold | if press { FIRE } else { 0 });
        if h.out.gun.count > 0 {
            views.push(at)
        }
    }
    for _ in 0..8 {
        h.tick(&w, hold)
    }
    views.push((-h.yaw * DEG, h.pitch * DEG));
    views
}

#[test]
fn the_wardens_aimed_spray_wanders_sideways_less_than_twice_as_far_as_it_climbs() {
    let v = held_spray(true, false);
    let (side, climb) = (v.windows(2).map(|w| (w[1].0 - w[0].0).abs()).sum::<f64>(), v[v.len() - 1].1 - v[0].1);
    assert!(side < 2.0 * climb, "wandered {side:.2} degrees sideways for {climb:.2} of climb");
}

const WARDEN_CLIMB: [f64; 30] = [
    0.299743, 0.720254, 1.760205, 3.348829, 4.495381, 5.181612, 5.147535, 5.779466, 6.686396, 7.197331, 7.637103,
    7.932021, 8.198360, 8.224553, 8.357757, 8.344891, 8.691448, 8.814302, 8.774588, 8.673276, 8.771785, 8.766681,
    8.130490, 7.065598, 7.374887, 7.878636, 8.202668, 8.410926, 8.399008, 8.639243,
];

#[test]
fn the_climb_after_every_burst_of_1_to_30_rounds_is_the_recorded_one_and_the_grip_takes_its_share() {
    for (grip, share) in [(false, 1.0), (true, GRIP.recoil)] {
        let v = held_spray(true, grip);
        for n in 1..=30 {
            let (up, was) = (v[n].1 - v[0].1, share * WARDEN_CLIMB[n - 1]);
            assert!((up - was).abs() < 1e-5, "grip {grip}: climb after {n} rounds {up:.6}, recorded {was}");
        }
    }
}

#[test]
fn the_sideways_factor_narrows_the_wander_and_leaves_the_climb() {
    assert_ne!(BARE.recoil.side, 1.0);
    for (dot, grip) in [(false, false), (true, false), (false, true), (true, true)] {
        let now = gun_def(dot, grip);
        let mut def = now.def;
        def.recoil.side = 1.0;
        let wide = GunDef { def, pattern: recoil_pattern(&def.recoil), steps: Vec::new() };
        let (a, b) = (spray_pattern(now, 31), spray_pattern(&wide, 31));
        assert!(a.iter().zip(&b).all(|(p, q)| p.1 == q.1), "dot {dot} grip {grip}: the climb changed");
        let wander = |v: &[(f64, f64)]| v.windows(2).map(|w| (w[1].0 - w[0].0).abs()).sum::<f64>();
        let (narrow, full) = (wander(&a), wander(&b));
        assert!(narrow < 0.8 * full, "dot {dot} grip {grip}: wandered {narrow:.3}, without the factor {full:.3}");
    }
}

#[test]
fn a_held_spray_turns_the_view_through_the_pattern_shot_by_shot() {
    let pattern = spray_pattern(gun_def(false, false), BARE.mag as usize + 1);
    let (aimed, hip) = (held_spray(true, false), held_spray(false, false));
    let mut wide = 0.0f64;
    for (k, &(x, y)) in pattern.iter().enumerate() {
        let ((ax, ay), (hx, hy)) = (aimed[k], hip[k]);
        wide = wide.max(x.abs());
        assert!(
            (ax - x).abs() < 1e-6 + 1e-3 * wide && (ay - y).abs() < 1e-6,
            "aimed shot {k}: view ({ax}, {ay}), the pattern ({x}, {y})"
        );
        assert!(hx == 0.0 && (hy - y).abs() < 1e-6, "hip shot {k}: view ({hx}, {hy}), the pattern's climb {y}");
    }
}

#[test]
fn held_one_handed_the_gun_turns_the_view_as_much_further_as_it_kicks() {
    let turn = |one_handed: bool| {
        let (mut g, mut rng, mut out) = (gun_spawn(false, false), Rng::new(1), GunTick::default());
        let m =
            GunMotion { stance: Stance::Stand, airborne: false, speed: 0.0, vertical_speed: 0.0, ads: 0.0, one_handed };
        gun_step(&mut g, TICK, true, false, true, true, &m, &mut rng, &mut out);
        assert!(out.count > 0);
        (0..8).map(|_| view_turn(&g, 0.0, one_handed, TICK).1).sum::<f64>()
    };
    assert!((turn(true) / turn(false) - ONE_HAND_KICK).abs() < 1e-12);
}

#[test]
fn a_player_killed_mid_burst_is_turned_no_further_while_dead() {
    let w = world();

    let mut h = Host::new();
    burst(&mut h, &w, true, 3);
    apply_hit(&mut h.p, 1000.0);
    assert!(h.p.dead);
    let at = (h.yaw, h.pitch);
    for _ in 0..200 {
        h.tick(&w, 0);
        assert_eq!(h.out.turn, (0.0, 0.0), "a dead player's view was turned")
    }
    assert_eq!(at, (h.yaw, h.pitch));
}
