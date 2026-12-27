use holdfast_sim::input::{packed, unpack, PlayerInput, FIRE, RELOAD, SINGLE_FIRST};
use holdfast_sim::movement::{Stance, World, TICK};
use holdfast_sim::player::{
    load_player, player_spawn, player_step, sound, store_player, Match, Player, PlayerTick, PLAYER_LEN,
};
use holdfast_sim::weapons::BARE;

fn flat() -> World {
    World { boxes: vec![], floor: 0.0, terrain: None, ..Default::default() }
}
fn input(buttons: u32) -> PlayerInput {
    PlayerInput { tick: 0, buttons, stance: Stance::Stand, forward: 0.0, right: 0.0, yaw: 0.0, pitch: 0.0 }
}
fn step(p: &mut Player, m: &Match, buttons: u32) -> PlayerTick {
    let mut t = PlayerTick::default();
    assert!(player_step(p, &packed(&input(buttons)), m, &mut t));
    t
}
const SECOND: usize = (1.0 / TICK) as usize;
fn armed(m: &Match, buttons: u32) -> Player {
    let mut p = player_spawn(1.0, 0.0, 0.0, 0.0, false);
    for _ in 0..64 {
        step(&mut p, m, buttons);
    }
    p
}
fn held_second(p: &mut Player, m: &Match) -> usize {
    (0..SECOND).map(|_| step(p, m, FIRE).gun.count).sum()
}

#[test]
fn single_shot_fires_one_round_per_press_with_the_trigger_held() {
    let w = flat();
    let m = Match { world: &w, seed: 9 };
    let mut p = armed(&m, SINGLE_FIRST);
    assert_eq!(p.gun.single, Some(true));
    assert_eq!(held_second(&mut p, &m), 1, "a second held fires one round");
    for _ in 0..SECOND {
        step(&mut p, &m, 0);
    }
    let cycle = 60.0 / BARE.rpm;
    let mut shots = 0;
    for _ in 0..16 {
        shots += step(&mut p, &m, FIRE).gun.count;
        for _ in 0..((cycle / TICK).ceil() as usize + 1) {
            step(&mut p, &m, 0);
        }
    }
    assert_eq!(shots, 16, "sixteen spaced presses, sixteen rounds");
    p.gun.ammo = BARE.mag;
    let mut mashed = 0;
    for k in 0..SECOND {
        mashed += step(&mut p, &m, if k % 2 == 0 { FIRE } else { 0 }).gun.count;
    }
    assert!(mashed as f64 <= BARE.rpm / 60.0 + 1.0, "mashing fires no faster than the cycle: {mashed}");
}

#[test]
fn full_auto_fires_at_its_rate() {
    let w = flat();
    let m = Match { world: &w, seed: 9 };
    let mut p = armed(&m, 0);
    assert_eq!(p.gun.single, Some(false), "with no default set the gun starts on full auto");
    let auto = held_second(&mut p, &m);
    assert!(auto as f64 >= BARE.rpm / 60.0 - 1.0, "{auto} rounds in a second");
}

#[test]
fn the_default_counts_only_on_a_lifes_first_tick_and_a_reload_keeps_the_choice() {
    let w = flat();
    let m = Match { world: &w, seed: 9 };
    let mut p = armed(&m, SINGLE_FIRST);
    step(&mut p, &m, 0);
    assert_eq!(p.gun.single, Some(true), "the default let go turns nothing");
    p.gun.ammo = 3.0;
    step(&mut p, &m, RELOAD);
    for _ in 0..4 * SECOND {
        step(&mut p, &m, 0);
    }
    assert_eq!((p.gun.ammo, p.gun.single), (BARE.mag, Some(true)), "reloaded, still on single");
    assert_eq!(held_second(&mut p, &m), 1);
    let mut q = armed(&m, 0);
    step(&mut q, &m, SINGLE_FIRST);
    assert_eq!(q.gun.single, Some(false), "a default set later waits for the next life");
}

#[test]
fn the_choice_rides_the_input_and_the_player_block() {
    let i = input(FIRE | SINGLE_FIRST);
    assert_eq!(unpack(&packed(&i)).unwrap().buttons, i.buttons);
    let mut p = player_spawn(1.0, 0.0, 0.0, 0.0, false);
    let mut a = [0.0; PLAYER_LEN];
    for single in [None, Some(false), Some(true)] {
        p.gun.single = single;
        store_player(&p, &mut a);
        assert!(sound(&a), "{single:?}");
        assert_eq!(load_player(&a).gun.single, single);
    }
}

#[test]
fn a_page_stepping_from_the_block_agrees_with_a_player_kept_whole() {
    let w = flat();
    let m = Match { world: &w, seed: 9 };
    for first in [0, SINGLE_FIRST] {
        let mut whole = armed(&m, first);
        let mut block = [0.0; PLAYER_LEN];
        store_player(&whole, &mut block);
        for k in 0..6 * SECOND as u32 {
            let b = first | if k % 5 < 2 { FIRE } else { 0 };
            let s = step(&mut whole, &m, b);
            let mut page = load_player(&block);
            let c = step(&mut page, &m, b);
            store_player(&page, &mut block);
            assert_eq!(s.gun.count, c.gun.count, "tick {k}");
            assert_eq!(page.gun, whole.gun, "tick {k}");
        }
    }
}
