use crate::fmath::{exp, hypot, jmax, jmin, sin};

pub struct Hill {
    pub x: f64,
    pub z: f64,
    pub radius: f64,
    pub height: f64,
}
pub struct Pad {
    pub x: f64,
    pub z: f64,
    pub radius: f64,
    pub height: f64,
    pub blend: f64,
}
pub struct Stream {
    pub x: f64,
    pub wander: f64,
    pub wavelength: f64,
    pub width: f64,
    pub depth: f64,
}

/// Heights on a square grid (metres, row-major in x then z), sampled bilinearly and held at the edge value
/// beyond it. The heights and their shape are fixed once made, so `tops` never goes stale.
pub struct Grid {
    pub min_x: f64,
    pub min_z: f64,
    pub cell: f64,
    nx: usize,
    nz: usize,
    h: Vec<f64>,
    #[cfg(any(feature = "bots", test))]
    tops: std::sync::OnceLock<Vec<f64>>,
}

#[cfg(any(feature = "bots", test))]
/// Cells a side of one block of `Grid::tops`.
const BLOCK: usize = 2;

impl Grid {
    /// `h` holds `nx` by `nz` nodes, at least 2 each way.
    pub fn new(min_x: f64, min_z: f64, cell: f64, nx: usize, nz: usize, h: Vec<f64>) -> Grid {
        assert!(nx >= 2 && nz >= 2 && h.len() == nx * nz, "a grid of {nx} by {nz} nodes with {} heights", h.len());
        Grid {
            min_x,
            min_z,
            cell,
            nx,
            nz,
            h,
            #[cfg(any(feature = "bots", test))]
            tops: Default::default(),
        }
    }
    pub fn nx(&self) -> usize {
        self.nx
    }
    pub fn nz(&self) -> usize {
        self.nz
    }
    pub fn h(&self) -> &[f64] {
        &self.h
    }
    #[cfg(any(feature = "bots", test))]
    /// The highest node of each BLOCK by BLOCK cells, row-major, edge nodes included: no height inside is
    /// above it.
    fn tops(&self) -> &[f64] {
        self.tops.get_or_init(|| {
            let (bx, bz) = ((self.nx - 2) / BLOCK + 1, (self.nz - 2) / BLOCK + 1);
            let mut tops = vec![f64::NEG_INFINITY; bx * bz];
            for j in 0..self.nz {
                for i in 0..self.nx {
                    let h = self.h[j * self.nx + i];
                    let h = if h.is_finite() { h } else { f64::INFINITY };
                    for b in [
                        (j.min(self.nz - 2) / BLOCK, i.min(self.nx - 2) / BLOCK),
                        ((j.max(1) - 1) / BLOCK, (i.max(1) - 1) / BLOCK),
                        (j.min(self.nz - 2) / BLOCK, (i.max(1) - 1) / BLOCK),
                        ((j.max(1) - 1) / BLOCK, i.min(self.nx - 2) / BLOCK),
                    ] {
                        let t = &mut tops[b.0 * bx + b.1];
                        *t = t.max(h);
                    }
                }
            }
            tops
        })
    }
    #[cfg(any(feature = "bots", test))]
    /// The cell `grid_height` reads at `x` (along x; the same for z with its own numbers).
    fn cell_of(at: f64, min: f64, cell: f64, n: usize) -> usize {
        jmin(jmin(jmax((at - min) / cell, 0.0), (n - 1) as f64).floor(), (n - 2) as f64) as usize
    }
}

#[cfg(any(feature = "bots", test))]
/// Above this the land is no higher anywhere: a margin over the rounding of `grid_height`'s blend of its
/// corners.
const SURE: f64 = 1e-6;

#[cfg(any(feature = "bots", test))]
/// Whether the land is surely below `y` everywhere in x0..x1, z0..z1: only outside the hills patch, from
/// `Grid::tops`. False when it cannot say, which is no answer either way.
pub fn surely_below(t: &TerrainSpec, x0: f64, x1: f64, z0: f64, z1: f64, y: f64) -> bool {
    if !(x1 <= t.min_x || x0 >= t.max_x || z1 <= t.min_z || z0 >= t.max_z) {
        return false;
    }
    let Some(g) = &t.grid else {
        return t.base + SURE < y;
    };
    let (bx, tops) = ((g.nx - 2) / BLOCK + 1, g.tops());
    let (i0, i1) = (Grid::cell_of(x0, g.min_x, g.cell, g.nx) / BLOCK, Grid::cell_of(x1, g.min_x, g.cell, g.nx) / BLOCK);
    let (j0, j1) = (Grid::cell_of(z0, g.min_z, g.cell, g.nz) / BLOCK, Grid::cell_of(z1, g.min_z, g.cell, g.nz) / BLOCK);
    (j0..=j1).all(|j| (i0..=i1).all(|i| t.base + tops[j * bx + i] + SURE < y))
}

pub struct TerrainSpec {
    pub min_x: f64,
    pub max_x: f64,
    pub min_z: f64,
    pub max_z: f64,
    pub base: f64,
    pub fade: f64,
    pub hills: Vec<Hill>,
    pub pads: Vec<Pad>,
    pub stream: Option<Stream>,
    /// The land under everything, added to the rest (the world file's grid; 0 under the hills patch).
    pub grid: Option<Grid>,
}

pub fn grid_height(g: &Grid, x: f64, z: f64) -> f64 {
    let fx = jmin(jmax((x - g.min_x) / g.cell, 0.0), (g.nx - 1) as f64);
    let fz = jmin(jmax((z - g.min_z) / g.cell, 0.0), (g.nz - 1) as f64);
    let (i, j) = (jmin(fx.floor(), (g.nx - 2) as f64), jmin(fz.floor(), (g.nz - 2) as f64));
    let (u, v, k) = (fx - i, fz - j, j as usize * g.nx + i as usize);
    let (a, b, c, d) = (g.h[k], g.h[k + 1], g.h[k + g.nx], g.h[k + g.nx + 1]);
    if u + v <= 1.0 {
        a + (b - a) * u + (c - a) * v
    } else {
        d + (c - d) * (1.0 - u) + (b - d) * (1.0 - v)
    }
}

/// The terrain formula's numbers: a hill's reach in squared radii.
pub const HILL_REACH: f64 = 9.0;
pub const ROLL: [f64; 5] = [0.35, 0.21, 1.3, 0.17, 0.4];
pub const RIPPLE: [f64; 3] = [0.18, 0.53, 0.37];
pub const STREAM_BANK: f64 = 0.03;
pub const SLOPE_STEP: f64 = 0.25;
/// Every number above, by name, in order: part of the world hash.
pub const TERRAIN_RULES: &[(&str, f64)] = &[
    ("HILL_REACH", HILL_REACH),
    ("ROLL[0]", ROLL[0]),
    ("ROLL[1]", ROLL[1]),
    ("ROLL[2]", ROLL[2]),
    ("ROLL[3]", ROLL[3]),
    ("ROLL[4]", ROLL[4]),
    ("RIPPLE[0]", RIPPLE[0]),
    ("RIPPLE[1]", RIPPLE[1]),
    ("RIPPLE[2]", RIPPLE[2]),
    ("STREAM_BANK", STREAM_BANK),
    ("SLOPE_STEP", SLOPE_STEP),
];

fn smooth(t: f64) -> f64 {
    let u = jmin(1.0, jmax(0.0, t));
    u * u * (3.0 - 2.0 * u)
}

pub fn terrain_height(t: &TerrainSpec, x: f64, z: f64) -> f64 {
    let edge = jmin(jmin(jmin(x - t.min_x, t.max_x - x), z - t.min_z), t.max_z - z);
    let base = match &t.grid {
        Some(g) => t.base + grid_height(g, x, z),
        None => t.base,
    };
    if edge <= 0.0 {
        return base;
    }
    let mut h = 0.0;
    for k in &t.hills {
        let (ax, az) = (x - k.x, z - k.z);
        let d2 = (ax * ax + az * az) / (k.radius * k.radius);
        if d2 < HILL_REACH {
            h += k.height * exp(-d2)
        }
    }
    h += ROLL[0] * sin(x * ROLL[1] + ROLL[2]) * sin(z * ROLL[3] + ROLL[4])
        + RIPPLE[0] * sin(x * RIPPLE[1] + z * RIPPLE[2]);
    for p in &t.pads {
        let w = smooth(1.0 - (hypot(x - p.x, z - p.z) - p.radius) / p.blend);
        h += (p.height - h) * w;
    }
    if let Some(s) = &t.stream {
        let off = x - (s.x + s.wander * sin((z / s.wavelength) * 2.0 * core::f64::consts::PI));
        h -= s.depth * exp(-(off * off) / (s.width * s.width)) * (1.0 + jmax(0.0, h) * STREAM_BANK);
    }
    base + h * smooth(edge / t.fade)
}

pub fn terrain_slope(t: &TerrainSpec, x: f64, z: f64) -> (f64, f64) {
    let e = SLOPE_STEP;
    (
        (terrain_height(t, x + e, z) - terrain_height(t, x - e, z)) / (2.0 * e),
        (terrain_height(t, x, z + e) - terrain_height(t, x, z - e)) / (2.0 * e),
    )
}

/// TEST_HILLS.
pub fn test_hills() -> TerrainSpec {
    TerrainSpec {
        min_x: 40.0,
        max_x: 220.0,
        min_z: -90.0,
        max_z: 90.0,
        base: 0.0,
        fade: 22.0,
        hills: vec![
            Hill { x: 95.0, z: -25.0, radius: 30.0, height: 13.0 },
            Hill { x: 164.0, z: 52.0, radius: 30.0, height: 16.0 },
            Hill { x: 175.0, z: -45.0, radius: 16.0, height: 14.0 },
            Hill { x: 80.0, z: 50.0, radius: 22.0, height: 6.0 },
        ],
        pads: vec![
            Pad { x: 152.0, z: 4.0, radius: 24.0, height: 3.0, blend: 20.0 },
            Pad { x: 133.0, z: 0.0, radius: 4.0, height: 3.0, blend: 5.0 },
            Pad { x: 111.0, z: 0.0, radius: 4.0, height: 3.0, blend: 5.0 },
        ],
        stream: Some(Stream { x: 122.0, wander: 9.0, wavelength: 70.0, width: 3.2, depth: 2.4 }),
        grid: None,
    }
}

/// After a terrain flag (0 none, 1 the formula, 2 the formula and a grid).
pub struct Flat<'a> {
    a: &'a [f64],
    i: usize,
    pub bad: bool,
}
impl<'a> Flat<'a> {
    pub fn new(a: &'a [f64]) -> Self {
        Flat { a, i: 0, bad: false }
    }
    /// Whether every number has been read.
    pub fn done(&self) -> bool {
        self.i == self.a.len()
    }
    pub fn next(&mut self) -> f64 {
        match self.a.get(self.i) {
            Some(v) => {
                self.i += 1;
                *v
            }
            None => {
                self.bad = true;
                0.0
            }
        }
    }
    /// A count of items at least `per` slots each.
    pub fn count(&mut self, per: usize) -> usize {
        let v = self.next();
        if v >= 0.0 && v == v.trunc() && v <= ((self.a.len() - self.i) / per) as f64 {
            v as usize
        } else {
            self.bad = true;
            0
        }
    }
}

pub fn terrain_from(f: &mut Flat) -> Option<TerrainSpec> {
    let kind = f.next();
    if kind == 0.0 {
        return None;
    }
    let (min_x, max_x, min_z, max_z, base, fade) = (f.next(), f.next(), f.next(), f.next(), f.next(), f.next());
    let hills =
        (0..f.count(4)).map(|_| Hill { x: f.next(), z: f.next(), radius: f.next(), height: f.next() }).collect();
    let pads = (0..f.count(5))
        .map(|_| Pad { x: f.next(), z: f.next(), radius: f.next(), height: f.next(), blend: f.next() })
        .collect();
    let stream = if f.next() != 0.0 {
        Some(Stream { x: f.next(), wander: f.next(), wavelength: f.next(), width: f.next(), depth: f.next() })
    } else {
        None
    };
    let grid = if kind == 2.0 {
        let (min_x, min_z, cell) = (f.next(), f.next(), f.next());
        let nx = f.count(1);
        let nz = f.count(nx.max(1));
        if nx < 2 || nz < 2 || !(cell > 0.0) {
            f.bad = true;
            None
        } else {
            Some(Grid::new(min_x, min_z, cell, nx, nz, (0..nx * nz).map(|_| f.next()).collect()))
        }
    } else {
        None
    };
    Some(TerrainSpec { min_x, max_x, min_z, max_z, base, fade, hills, pads, stream, grid })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn grid_samples_as_terrain_ts() {
        let g = Grid::new(-2.0, 4.0, 2.0, 3, 2, vec![0.0, 1.0, 3.0, 2.0, 5.0, -1.5]);
        let got: Vec<f64> = [(-2.0, 4.0), (-1.0, 5.0), (-0.5, 5.5), (1.5, 4.5), (2.0, 6.0), (-9.0, 4.5), (9.0, 99.0)]
            .iter()
            .map(|&(x, z)| grid_height(&g, x, z))
            .collect();
        assert_eq!(got, vec![0.0, 1.5, 3.25, 3.5, -1.5, 0.5, -1.5]);
    }

    #[test]
    fn a_block_with_a_height_not_a_number_is_never_surely_below() {
        for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let mut h = vec![0.0; 9 * 9];
            h[0] = bad;
            let t = TerrainSpec { grid: Some(Grid::new(1000.0, 1000.0, 1.0, 9, 9, h)), ..test_hills() };
            assert!(!surely_below(&t, 1000.2, 1001.8, 1000.2, 1001.8, 50.0), "{bad}");
            assert!(
                surely_below(&t, 1006.2, 1007.8, 1006.2, 1007.8, 1.0),
                "{bad}: a block of finite nodes still passes"
            );
        }
    }
}
