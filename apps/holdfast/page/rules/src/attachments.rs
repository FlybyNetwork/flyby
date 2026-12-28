//! What the two attachments of the gun change: the red dot and the vertical grip.

/// The factors on the gun's kick and on the seconds it takes to aim.
pub struct Attachment {
    pub recoil: f64,
    pub ads_time: f64,
}
pub const RED_DOT: Attachment = Attachment { recoil: 1.0, ads_time: 0.9 };
pub const GRIP: Attachment = Attachment { recoil: 0.85, ads_time: 1.05 };
/// The grip's name on the page, and its bit in a block's fittings.
pub const GRIP_KEY: &str = "grip-vertical";
pub const GRIP_BIT: u32 = 1 << 8;
