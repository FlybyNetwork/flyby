//! The free-for-all kit: a full vest each life, and health that heals after a while without damage.
use crate::damage::{MAX_HEALTH, PLATE_HP};
use crate::movement::TICK;
use crate::player::Player;

/// The plates a life starts with.
pub const VEST: f64 = 3.0;
const HEAL_FULL: f64 = 5.0;
/// Five seconds in ticks: how long without damage before health heals.
pub const CALM_MOST: f64 = 320.0;

/// A new life's kit on `p`.
pub fn kit(p: &mut Player) {
    p.carrier = VEST;
    p.armor = VEST * PLATE_HP;
    (p.calm, p.whole) = (0.0, p.health + p.armor);
}

/// One tick's heal: `calm` counted on, or set to 0 by health or armour lost since the last tick; from
/// CALM_MOST on, health climbs from none to full in HEAL_FULL seconds.
pub fn heal(p: &mut Player) {
    if p.calm < 0.0 {
        return;
    }
    if p.health + p.armor < p.whole {
        p.calm = 0.0;
        return;
    }
    p.calm = (p.calm + 1.0).min(CALM_MOST);
    if p.calm == CALM_MOST {
        p.health += (MAX_HEALTH * TICK / HEAL_FULL).min(MAX_HEALTH - p.health).max(0.0);
    }
}
