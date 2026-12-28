//! One way to begin a life, with the only gun there is.
use crate::{deathmatch, player, weapons::BARE, E_RANGE, OK};

/// Begins a life for player `i` facing `yaw`: the Warden with a red dot and a vertical grip, endless magazines with
/// `rounds` in the gun, a full vest. `shots` is the life shot count to go on from.
/// # Safety
/// As every export: one thread, no view kept across the call.
#[no_mangle]
pub unsafe extern "C" fn hf_port_life(
    i: usize,
    id: f64,
    x: f64,
    y: f64,
    z: f64,
    yaw: f64,
    shots: f64,
    rounds: f64,
) -> i32 {
    if (i + 1) * player::PLAYER_LEN > crate::players().len() {
        return E_RANGE;
    }
    let mut p = player::Player { life_shots: shots, yaw, ..player::player_spawn(id, x, y, z, true) };
    (p.gun.grip, p.gun.ammo) = (true, rounds.clamp(0.0, BARE.mag));
    deathmatch::kit(&mut p);
    let block = &mut crate::players()[i * player::PLAYER_LEN..(i + 1) * player::PLAYER_LEN];
    block.fill(0.0);
    player::store_player(&p, block);
    OK
}
