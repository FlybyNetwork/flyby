//! The dock: the part of the map the computer players keep to.

/// A rectangle of the map, min and max x, z.
pub struct Area {
    pub min: [f64; 2],
    pub max: [f64; 2],
}

pub const DOCK: Area = Area { min: [513.5, 95.5], max: [665.0, 184.5] };
