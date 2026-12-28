use crate::movement::World;

pub const MATERIALS: [&str; 11] = [
    "concrete",
    "stone",
    "brick",
    "plaster",
    "wood",
    "sheet_metal",
    "plate_metal",
    "glass",
    "earth",
    "foliage",
    "fabric",
];
pub const WOOD: u8 = 4;
pub const EARTH: u8 = 8;
/// A capsule is a trunk or a thick limb (movement::Capsule).
pub const CAPSULE: u8 = WOOD;
/// What passing through a box or trunk of each material costs a bullet (ballistics::BulletSpec::power):
/// ENTRY for going in, RESIST for each metre crossed, in MATERIALS order.
pub const ENTRY: [f64; 11] = [
    0.0,  // concrete
    0.0,  // stone
    0.0,  // brick
    0.0,  // plaster
    0.0,  // wood
    60.0, // sheet_metal: a container's 2 mm steel
    0.0,  // plate_metal
    2.0,  // glass
    0.0,  // earth
    0.0,  // foliage
    1.0,  // fabric
];
pub const RESIST: [f64; 11] = [
    f64::INFINITY, // concrete
    f64::INFINITY, // stone
    f64::INFINITY, // brick
    250.0,         // plaster: a 12 cm slab costs what a door does; a house's solid box stops everything
    600.0, // wood: a 5 cm door, or a crate's two 2.5 cm boards, costs a rifle 30 of 100; 0.4 m solid stops the strongest round
    10.0, // sheet_metal: a container's two skins cost 120, and so does any unmarked steel thicker than a plate crossed under 6 m
    f64::INFINITY, // plate_metal
    100.0, // glass: a 1 cm pane costs 3
    f64::INFINITY, // earth
    4.0,  // foliage
    20.0, // fabric
];
/// The skin of a material that hollow things are made of (a container's steel, a crate's boards).
pub const SKIN: [f64; 11] = [0.0, 0.0, 0.0, 0.0, 0.025, 0.002, 0.0, 0.0, 0.0, 0.0, 0.0];
/// The thickest unmarked box (its least extent) that is one plate, paid as one entry however slant the
/// shot: a fitted bulwark box stands up to BULWARK_T + 2 FIT thick.
pub const PLATE: f64 = 0.6;

/// The material of what a hit struck, by its id as ballistics::Hit::box_ gives it: a box's own (none for a
/// box the world names none for), the ground's earth, a capsule's wood; none for a player.
pub fn struck(w: &World, id: isize) -> Option<u8> {
    match id {
        0.. => w.materials.get(id as usize).copied(),
        -1 => Some(EARTH),
        ..=-3 => Some(CAPSULE),
        _ => None,
    }
}
