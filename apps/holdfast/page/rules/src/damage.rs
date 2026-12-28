//! Where a hit lands, and what it takes from armour and health.
use crate::fmath::{jmax, jmin};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HitZone {
    Head,
    Chest,
    Stomach,
    Arm,
    Leg,
}
/// A plate's health.
pub const PLATE_HP: f64 = 20.0;
pub const MAX_HEALTH: f64 = 100.0;

/// (health, armour, dead): plates soak first, the rest carries to health, neither below zero.
pub fn apply_damage(health: f64, armor: f64, damage: f64) -> (f64, f64, bool) {
    let d = jmax(0.0, damage);
    let to_armor = jmin(armor, d);
    let h = jmax(0.0, health - (d - to_armor));
    (h, armor - to_armor, h == 0.0)
}
