use holdfast_sim::material::MATERIALS;
use holdfast_sim::{hf_advance, hf_bullets, hf_io, hf_shoot, load_world, world_from_flat};

#[test]
fn a_bullet_reports_the_material_of_the_box_it_strikes() {
    let _turn = crate::tests::common::turn();
    let id = |name: &str| MATERIALS.iter().position(|m| *m == name).unwrap() as f64;
    let walls = [("wood", 10.0, 0.0, 0.5), ("sheet_metal", 20.0, 5.0, 3.0), ("concrete", 30.0, 10.0, 0.5)];
    let mut flat = vec![0.0, 0.0, walls.len() as f64];
    for &(_, x, z, deep) in &walls {
        flat.extend([x, 0.0, z - 1.0, x + deep, 3.0, z + 1.0])
    }
    flat.extend([0.0, 0.0, 0.0, walls.len() as f64]);
    flat.extend(walls.iter().map(|w| id(w.0)));
    unsafe {
        assert_eq!(load_world(world_from_flat(&flat).expect("the world")), 3);
        assert!(!hf_bullets(1).is_null());
        for (want, z, dy) in
            [("wood", 0.0, 0.0), ("sheet_metal", 5.0, 0.0), ("concrete", 10.0, 0.0), ("earth", 2.5, -1.0)]
        {
            assert_eq!(hf_shoot(0, 0.0, 1.5, z, 1.0, dy, 0.0, holdfast_sim::weapons::CLASS), 0);
            let hit = (0..120).any(|_| hf_advance(0, 1.0 / 60.0) == 1);
            let io = std::slice::from_raw_parts(hf_io(), 10);
            assert!(hit, "the shot down z {z} hits");
            assert_eq!(io[9], id(want), "the shot down z {z} struck box {} and reports {}", io[8], io[9]);
        }
    }
}
