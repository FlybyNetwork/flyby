//! One player's input for one tick, and its 15-byte wire form.
#[cfg(any(feature = "bots", test))]
use crate::fmath::{jmax, jmin};
use crate::movement::{MoveInput, Stance};
use core::f64::consts::PI;

pub const JUMP: u32 = 1;
pub const MANTLE: u32 = 2;
pub const SPRINT: u32 = 4;
pub const WALK: u32 = 8;
pub const FIRE: u32 = 16;
pub const RELOAD: u32 = 32;
pub const ADS: u32 = 64;
// Bits 9 to 12 carry the page's wish for a gun; there is one gun, so nothing here reads them.
/// The page is hidden and its keys are not being read: a stance held is no dive (player::tick).
pub const IDLE: u32 = 1 << 15;
/// Set by a player with auto-reload switched off: a press on an empty magazine only clicks, and no reload
/// starts unless RELOAD is held.
pub const MANUAL_RELOAD: u32 = 1 << 25;
/// Set by a player whose default is single shot: a life's gun takes it on its first tick.
pub const SINGLE_FIRST: u32 = 1 << 27;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct PlayerInput {
    pub tick: u32,
    pub buttons: u32,
    pub stance: Stance,
    pub forward: f64,
    pub right: f64,
    pub yaw: f64,
    pub pitch: f64,
}

impl PlayerInput {
    pub fn held(&self, b: u32) -> bool {
        self.buttons & b != 0
    }
}

pub const INPUT_BYTES: usize = 15;
/// Every byte of a cleared packed input (hf_pl_alloc, hf_match, a world load).
pub const CLEARED: u8 = 0xff;
/// Each field's byte offset and width in the packed input.
pub const TICK_AT: usize = 0;
pub const TICK_WIDTH: usize = 4;
pub const BUTTONS_AT: usize = 4;
pub const BUTTONS_WIDTH: usize = 4;
pub const STANCE_AT: usize = 8;
pub const FORWARD_AT: usize = 9;
pub const RIGHT_AT: usize = 10;
pub const YAW_AT: usize = 11;
pub const YAW_WIDTH: usize = 2;
pub const PITCH_AT: usize = 13;
pub const PITCH_WIDTH: usize = 2;
const TURN: f64 = 2.0 * PI;
const YAW_STEPS: f64 = 65536.0;
const PITCH_RANGE: f64 = PI / 2.0;
const PITCH_STEPS: f64 = 32767.0;
/// A stick's -1..1 is sent in steps of 1/STICK_STEPS.
pub const STICK_STEPS: f64 = 127.0;

/// JavaScript's Math.round: halves go up, and -0.5 <= x < 0 gives -0.
pub fn jround(x: f64) -> f64 {
    if !x.is_finite() || x == x.trunc() {
        return x;
    }
    // x - floor(x) is exact, where x + 0.5 can round up past a half.
    let f = x.floor();
    let r = if x - f >= 0.5 { f + 1.0 } else { f };
    if r == 0.0 && x < 0.0 {
        -0.0
    } else {
        r
    }
}

/// JavaScript's ToInt32 (as `x | 0` or `x & m` see a number).
pub fn to_int32(x: f64) -> i32 {
    if !x.is_finite() {
        return 0;
    }
    x.trunc().rem_euclid(4294967296.0) as u32 as i32
}

#[cfg(any(feature = "bots", test))]
fn axis(v: f64) -> i8 {
    jmax(-STICK_STEPS, jmin(STICK_STEPS, jround(v * STICK_STEPS))) as i8
}
#[cfg(any(feature = "bots", test))]
fn yaw_bits(yaw: f64) -> u16 {
    (to_int32(jround((yaw / TURN) * YAW_STEPS)) & 0xffff) as u16
}
#[cfg(any(feature = "bots", test))]
fn pitch_bits(pitch: f64) -> i16 {
    jmax(-PITCH_STEPS, jmin(PITCH_STEPS, jround((pitch / PITCH_RANGE) * PITCH_STEPS))) as i16
}

#[cfg(any(feature = "bots", test))]
/// Little-endian: tick u32, buttons u32, stance u8, forward i8, right i8, yaw u16, pitch i16.
pub fn pack(i: &PlayerInput, out: &mut [u8]) {
    debug_assert!([i.forward, i.right, i.yaw, i.pitch].iter().all(|v| v.is_finite()), "non-finite input: {i:?}");
    out[TICK_AT..TICK_AT + TICK_WIDTH].copy_from_slice(&i.tick.to_le_bytes());
    out[BUTTONS_AT..BUTTONS_AT + BUTTONS_WIDTH].copy_from_slice(&i.buttons.to_le_bytes());
    out[STANCE_AT] = i.stance as u8;
    out[FORWARD_AT] = axis(i.forward) as u8;
    out[RIGHT_AT] = axis(i.right) as u8;
    out[YAW_AT..YAW_AT + YAW_WIDTH].copy_from_slice(&yaw_bits(i.yaw).to_le_bytes());
    out[PITCH_AT..PITCH_AT + PITCH_WIDTH].copy_from_slice(&pitch_bits(i.pitch).to_le_bytes());
}

#[cfg(test)]
/// The packed form of an input: the only form a player step takes.
pub fn packed(i: &PlayerInput) -> [u8; INPUT_BYTES] {
    let mut b = [0; INPUT_BYTES];
    pack(i, &mut b);
    b
}

/// Yaw comes back in [-π, π).
pub fn unpack(b: &[u8]) -> Option<PlayerInput> {
    if b.len() != INPUT_BYTES {
        return None;
    }
    let stance = match b[STANCE_AT] {
        0 => Stance::Stand,
        1 => Stance::Crouch,
        _ => return None,
    };
    Some(PlayerInput {
        tick: u32::from_le_bytes(b[TICK_AT..TICK_AT + TICK_WIDTH].try_into().unwrap()),
        buttons: packed_buttons(b),
        stance,
        forward: b[FORWARD_AT] as i8 as f64 / STICK_STEPS,
        right: b[RIGHT_AT] as i8 as f64 / STICK_STEPS,
        yaw: (i16::from_le_bytes(b[YAW_AT..YAW_AT + YAW_WIDTH].try_into().unwrap()) as f64 * TURN) / YAW_STEPS,
        pitch: (i16::from_le_bytes(b[PITCH_AT..PITCH_AT + PITCH_WIDTH].try_into().unwrap()) as f64 * PITCH_RANGE)
            / PITCH_STEPS,
    })
}

/// The buttons a packed input carries (read whatever its stance byte holds).
pub fn packed_buttons(b: &[u8]) -> u32 {
    u32::from_le_bytes(b[BUTTONS_AT..BUTTONS_AT + BUTTONS_WIDTH].try_into().unwrap())
}

/// The tick a packed input carries (read whatever its stance byte holds).
pub fn packed_tick(b: &[u8]) -> u32 {
    u32::from_le_bytes(b[TICK_AT..TICK_AT + TICK_WIDTH].try_into().unwrap())
}

/// The part of an input movement reads.
pub fn move_input(i: &PlayerInput) -> MoveInput {
    MoveInput {
        forward: i.forward,
        right: i.right,
        yaw: i.yaw,
        stance: i.stance,
        jump: i.held(JUMP),
        mantle: i.held(MANTLE),
        sprint: i.held(SPRINT),
        walk: i.held(WALK),
    }
}

#[cfg(test)]
/// Exact angles kept, before packing: `extra` is any further buttons (fire, reload, ads).
pub fn from_move_input(tick: u32, m: &MoveInput, pitch: f64, extra: u32) -> PlayerInput {
    let mut buttons = extra;
    for (on, b) in [(m.jump, JUMP), (m.mantle, MANTLE), (m.sprint, SPRINT), (m.walk, WALK)] {
        if on {
            buttons |= b
        }
    }
    PlayerInput { tick, buttons, stance: m.stance, forward: m.forward, right: m.right, yaw: m.yaw, pitch }
}

#[cfg(test)]
mod tests {
    #[test]
    #[cfg(debug_assertions)]
    #[should_panic(expected = "non-finite input")]
    fn a_non_finite_input_panics_in_debug() {
        use super::*;
        packed(&PlayerInput {
            tick: 0,
            buttons: 0,
            stance: crate::movement::Stance::Stand,
            forward: f64::NAN,
            right: 0.0,
            yaw: 0.0,
            pitch: 0.0,
        });
    }
}
