use holdfast_sim::input::{from_move_input, packed, ADS};
use holdfast_sim::movement::{MoveInput, Stance, World, TICK};
use holdfast_sim::player::{player_spawn, player_step, Match, Player, PlayerTick, AIM_LEFT};
use holdfast_sim::weapons::gun_def;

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

fn hold(p: &mut Player, t: &mut u32, buttons: u32, m: &Match, done: impl Fn(f64, u32) -> bool) -> u32 {
    let (from, mut out) = (*t, PlayerTick::default());
    while !done(p.ads, *t - from) {
        assert!(player_step(p, &packed(&from_move_input(*t, &STILL, 0.0, buttons)), m, &mut out));
        *t += 1;
        assert!(*t < from + 256, "never got there");
    }
    *t - from
}

fn aim_in_out(dot: bool, grip: bool) -> (f64, f64) {
    let w = World { boxes: vec![], floor: 0.0, terrain: None, ..Default::default() };
    let m = Match { world: &w, seed: 3 };
    let (mut p, mut t) = (player_spawn(1.0, 0.0, 0.0, 0.0, dot), 0);
    p.gun.grip = grip;
    hold(&mut p, &mut t, 0, &m, |_, n| n >= 64);
    let up = hold(&mut p, &mut t, ADS, &m, |a, _| a >= 1.0 - AIM_LEFT);
    hold(&mut p, &mut t, ADS, &m, |_, n| n >= 64);
    (f64::from(up) * TICK, f64::from(hold(&mut p, &mut t, 0, &m, |a, _| a <= AIM_LEFT)) * TICK)
}

#[test]
fn the_gun_reaches_full_aim_in_its_fitted_time() {
    for (dot, grip) in [(false, false), (true, false), (false, true), (true, true)] {
        let want = gun_def(dot, grip).def.ads_time;
        let (up, down) = aim_in_out(dot, grip);
        assert!(up >= want - 1e-9 && up < want + TICK, "dot {dot} grip {grip}: full aim after {up} s, table {want} s");
        assert_eq!(up, down, "dot {dot} grip {grip}: out of the sights as fast as into them");
    }
}
