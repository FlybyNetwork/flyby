use holdfast_sim::movement::World;
use holdfast_sim::terrain::{terrain_height, test_hills};
use holdfast_sim::world::block_box;

fn block(w: f64, h: f64, d: f64, x: f64, y: f64, z: f64) -> holdfast_sim::movement::Bx {
    block_box(&[w, h, d, x, y, z])
}

/// Walls, crates, a slab and a low wall on flat ground, with hills to the east.
pub fn yard() -> World {
    let t = test_hills();
    let on = |w, h, d, x, z| block(w, h, d, x, terrain_height(&t, x, z), z);
    let boxes = vec![
        block(80.0, 1.0, 80.0, 0.0, -1.0, 0.0),
        block(14.0, 1.0, 165.0, 0.0, -1.0, -122.5),
        block(6.0, 0.04, 80.0, 0.0, 0.0, 0.0),
        block(10.0, 6.0, 8.0, -10.0, 0.0, -6.0),
        block(8.0, 4.0, 8.0, -9.0, 0.0, 6.0),
        block(9.0, 7.0, 10.0, 11.0, 0.0, -8.0),
        block(0.4, 2.4, 12.0, 6.2, 0.0, 6.0),
        block(6.0, 0.25, 6.0, 10.0, 0.0, 7.0),
        block(2.4, 2.6, 6.0, 10.0, 0.25, 7.0),
        block(2.4, 2.6, 6.0, 3.6, 0.0, -16.0),
        block(1.0, 1.0, 1.0, -3.4, 0.0, 2.0),
        block(1.0, 1.0, 1.0, -3.3, 1.0, 2.1),
        block(1.2, 1.2, 1.2, -4.6, 0.0, 2.3),
        block(3.0, 1.1, 0.5, 0.5, 0.0, 12.0),
        on(1.2, 1.1, 1.2, 100.0, -14.0),
        on(3.0, 1.0, 0.5, 88.0, -25.0),
    ];
    World { boxes, floor: 0.0, terrain: Some(t), ..Default::default() }
}

/// The hf_* calls share one world and one buffer: a test that makes them holds this to its end.
pub fn turn() -> std::sync::MutexGuard<'static, ()> {
    static TURN: std::sync::Mutex<()> = std::sync::Mutex::new(());
    TURN.lock().unwrap_or_else(|e| e.into_inner())
}
