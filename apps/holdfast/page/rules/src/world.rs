//! The test world, built from town_kit.rs's tables, and the hash that tells one loaded world from another.
use crate::fmath::{cos, jmax, jmin, sin};
use crate::input::jround;
use crate::movement::{Bx, World};
use crate::terrain::{terrain_height, test_hills, TerrainSpec, TERRAIN_RULES};
pub use crate::town_kit::{KIT, KIT_NAMES, TOWN, YARD};
use core::f64::consts::PI;

/// width, height, depth, centre x, base y, centre z.
pub type Block = [f64; 6];
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Placed {
    pub piece: usize,
    pub x: f64,
    pub z: f64,
    pub turns: f64,
    pub lift: f64,
}
pub struct WorldSpec {
    pub floor: f64,
    pub terrain: Option<TerrainSpec>,
    pub blocks: Vec<Block>,
    pub kit: Vec<Vec<([f64; 3], [f64; 3])>>,
    pub placed: Vec<Placed>,
}

pub fn town() -> Vec<Placed> {
    let hills = test_hills();
    TOWN.iter()
        .enumerate()
        .map(|(i, &(name, x, z, turns, lift))| Placed {
            piece: KIT_NAMES.iter().position(|n| *n == name).unwrap(),
            x,
            z,
            turns,
            lift: if i == 0 { 2.9 - terrain_height(&hills, 122.0, 0.0) } else { lift },
        })
        .collect()
}

pub fn test_world_spec() -> WorldSpec {
    WorldSpec {
        floor: 0.0,
        terrain: Some(test_hills()),
        blocks: YARD.to_vec(),
        kit: KIT.iter().map(|k| k.to_vec()).collect(),
        placed: town(),
    }
}

/// A block's box, its half sizes passed through 32-bit floats as a drawn mesh has them.
pub fn block_box(&[w, h, d, x, y, z]: &Block) -> Bx {
    let (hw, hh, hd, cy) = ((w / 2.0) as f32 as f64, (h / 2.0) as f32 as f64, (d / 2.0) as f32 as f64, y + h / 2.0);
    Bx { min: [-hw + x, -hh + cy, -hd + z], max: [hw + x, hh + cy, hd + z] }
}

/// A placed piece's boxes: the kit's x right, y forward, z up become the game's x right, y up, z back,
/// then the turns.
pub fn piece_boxes(kit: &[([f64; 3], [f64; 3])], p: &Placed, ground: f64, out: &mut Vec<Bx>) {
    let y = ground + p.lift;
    let (c, s) = (jround(cos((p.turns * PI) / 2.0)), jround(sin((p.turns * PI) / 2.0)));
    let turn = |px: f64, pz: f64| (px * c + pz * s, -px * s + pz * c);
    for (lo, hi) in kit {
        let (a, b) = (turn(lo[0], -lo[1]), turn(hi[0], -hi[1]));
        out.push(Bx {
            min: [p.x + jmin(a.0, b.0), y + lo[2], p.z + jmin(a.1, b.1)],
            max: [p.x + jmax(a.0, b.0), y + hi[2], p.z + jmax(a.1, b.1)],
        });
    }
}

pub fn build_world(spec: WorldSpec) -> World {
    let mut boxes: Vec<Bx> = spec.blocks.iter().map(block_box).collect();
    for p in &spec.placed {
        let ground = match &spec.terrain {
            Some(t) => terrain_height(t, p.x, p.z),
            None => spec.floor,
        };
        piece_boxes(spec.kit.get(p.piece).map_or(&[][..], |k| &k[..]), p, ground, &mut boxes);
    }
    World { boxes, floor: spec.floor, terrain: spec.terrain, ..Default::default() }
}

/// The hasher of every stored hash (each tick of a record, the rules data, the input layout, the world,
/// the slot table): each 32-bit word, low then high, xored in and the state avalanched (murmur3's fmix32).
pub struct MixHasher(pub u32);
impl MixHasher {
    pub fn new() -> MixHasher {
        MixHasher(0x811c9dc5)
    }
    pub fn num(&mut self, v: f64) -> &mut Self {
        let bits = v.to_bits();
        self.0 = fmix32(self.0 ^ bits as u32);
        self.0 = fmix32(self.0 ^ (bits >> 32) as u32);
        self
    }
}

/// Over everything collision reads, in one fixed order: the page and a match compare it.
pub fn world_hash(w: &World) -> u32 {
    let mut h = MixHasher::new();
    for (_, v) in TERRAIN_RULES {
        h.num(*v);
    }
    h.num(w.floor).num(w.terrain.is_some() as u8 as f64);
    if let Some(t) = &w.terrain {
        for v in [t.min_x, t.max_x, t.min_z, t.max_z, t.base, t.fade, t.hills.len() as f64] {
            h.num(v);
        }
        for k in &t.hills {
            h.num(k.x).num(k.z).num(k.radius).num(k.height);
        }
        h.num(t.pads.len() as f64);
        for p in &t.pads {
            h.num(p.x).num(p.z).num(p.radius).num(p.height).num(p.blend);
        }
        h.num(t.stream.is_some() as u8 as f64);
        if let Some(s) = &t.stream {
            h.num(s.x).num(s.wander).num(s.wavelength).num(s.width).num(s.depth);
        }
        if let Some(g) = &t.grid {
            h.num(1.0).num(g.min_x).num(g.min_z).num(g.cell).num(g.nx() as f64).num(g.nz() as f64);
            for v in g.h() {
                h.num(*v);
            }
        }
    }
    h.num(w.boxes.len() as f64);
    for b in &w.boxes {
        for v in b.min.iter().chain(&b.max) {
            h.num(*v);
        }
    }
    if !w.sheer.is_empty() || !w.capsules.is_empty() {
        h.num(w.sheer.len() as f64);
        for &i in &w.sheer {
            h.num(i as f64);
        }
        h.num(w.capsules.len() as f64);
        for c in &w.capsules {
            for v in c.a.iter().chain(&c.b).chain([&c.r]) {
                h.num(*v);
            }
        }
    }
    if !w.body_only.is_empty() {
        h.num(-1.0).num(w.body_only.len() as f64);
        for &i in &w.body_only {
            h.num(i as f64);
        }
    }
    if !w.materials.is_empty() {
        h.num(w.materials.len() as f64);
        for &m in &w.materials {
            h.num(f64::from(m));
        }
    }
    if !w.hollow.is_empty() {
        h.num(-2.0).num(w.hollow.len() as f64);
        for &i in &w.hollow {
            h.num(i as f64);
        }
    }
    if !w.ladders.is_empty() {
        h.num(-3.0).num(w.ladders.len() as f64);
        for l in &w.ladders {
            for v in l {
                h.num(*v);
            }
        }
    }
    if !w.shot_only.is_empty() {
        h.num(-4.0).num(w.shot_only.len() as f64);
        for &i in &w.shot_only {
            h.num(i as f64);
        }
    }
    h.0
}

fn fmix32(mut h: u32) -> u32 {
    h ^= h >> 16;
    h = h.wrapping_mul(0x85eb_ca6b);
    h ^= h >> 13;
    h = h.wrapping_mul(0xc2b2_ae35);
    h ^ (h >> 16)
}
