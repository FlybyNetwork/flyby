//! A uniform grid over x and z of the world's boxes, so a query visits only the boxes that may meet it, in
//! ascending box order, and the rules give exactly what a scan of every box gives.
use crate::movement::Bx;
use std::ops::Range;

/// Cell side, metres.
pub const CELL: f64 = 4.0;
/// Most cells along a side; a wider world gets wider cells.
const MAX_SIDE: f64 = 2048.0;
/// Most cells merged in place; a query over more collects and sorts.
const MERGE: usize = 9;
/// A query over more cells than this scans every box instead.
const MANY: usize = 256;
// The rules' own comparisons round differently from a query's bounds; a margin far above any rounding
// keeps every box they could match inside the query.
const PAD: f64 = 0.01;
const SLACK: f64 = 1e-9;

#[derive(Clone, Debug, Default)]
pub struct BoxIndex {
    n: usize,
    filed: usize,
    linear: bool,
    ox: f64,
    oz: f64,
    cell: f64,
    nx: usize,
    nz: usize,
    first: Vec<u32>,
    ids: Vec<u32>,
}

/// Box indices in ascending order, each once: the filed boxes near the query, then every box kept out of
/// the grid.
pub struct Near<'a> {
    cells: Cells<'a>,
    rest: Range<usize>,
}

enum Cells<'a> {
    All(Range<usize>),
    One(std::slice::Iter<'a, u32>),
    Merge { ids: &'a [u32], at: [(u32, u32); MERGE], k: usize },
    Many(std::vec::IntoIter<u32>),
}

impl Iterator for Near<'_> {
    type Item = usize;
    fn next(&mut self) -> Option<usize> {
        self.cells.next().or_else(|| self.rest.next())
    }
}

impl Iterator for Cells<'_> {
    type Item = usize;
    fn next(&mut self) -> Option<usize> {
        match self {
            Cells::All(r) => r.next(),
            Cells::One(it) => it.next().map(|&i| i as usize),
            Cells::Many(it) => it.next().map(|i| i as usize),
            Cells::Merge { ids, at, k } => {
                let low = at[..*k].iter().filter(|c| c.0 < c.1).map(|c| ids[c.0 as usize]).min()?;
                for c in at[..*k].iter_mut() {
                    if c.0 < c.1 && ids[c.0 as usize] == low {
                        c.0 += 1
                    }
                }
                Some(low as usize)
            }
        }
    }
}

fn at(v: f64, o: f64, cell: f64, n: usize) -> usize {
    let f = ((v - o) / cell).floor();
    if f <= 0.0 {
        0
    } else if f >= (n - 1) as f64 {
        n - 1
    } else {
        f as usize
    }
}

fn pad(a: f64, b: f64) -> f64 {
    PAD + SLACK * (a.abs() + b.abs())
}

impl BoxIndex {
    /// An index that visits every box for every query: the plain scan, the reference the grid is tested
    /// against.
    pub fn linear(n: usize) -> BoxIndex {
        BoxIndex { n, linear: true, ..BoxIndex::default() }
    }

    pub fn build(boxes: &[Bx]) -> BoxIndex {
        BoxIndex::with_cell(boxes, CELL)
    }

    pub fn with_cell(boxes: &[Bx], cell: f64) -> BoxIndex {
        BoxIndex::filing(boxes, boxes.len(), cell)
    }

    fn filing(all: &[Bx], filed: usize, cell: f64) -> BoxIndex {
        let (n, boxes) = (all.len(), &all[..filed.min(all.len())]);
        let finite = |b: &Bx| [b.min[0], b.max[0], b.min[2], b.max[2]].iter().all(|v| v.is_finite());
        if boxes.is_empty() || n > u32::MAX as usize || !(cell > 0.0) || !boxes.iter().all(finite) {
            return BoxIndex::linear(n);
        }
        // A box given min above max can still match some rules' tests, so it is filed under its whole span
        // either way.
        let span = |b: &Bx, k: usize| {
            if b.min[k] <= b.max[k] {
                (b.min[k], b.max[k])
            } else {
                (b.max[k], b.min[k])
            }
        };
        let (mut lx, mut hx, mut lz, mut hz) = (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::NEG_INFINITY);
        for b in boxes {
            let ((x0, x1), (z0, z1)) = (span(b, 0), span(b, 2));
            lx = lx.min(x0);
            hx = hx.max(x1);
            lz = lz.min(z0);
            hz = hz.max(z1);
        }
        let cell = cell.max((hx - lx) / MAX_SIDE).max((hz - lz) / MAX_SIDE);
        if !cell.is_finite() {
            return BoxIndex::linear(n);
        }
        let (nx, nz) = (((hx - lx) / cell).floor() as usize + 1, ((hz - lz) / cell).floor() as usize + 1);
        let mut g = BoxIndex {
            n,
            filed: boxes.len(),
            linear: false,
            ox: lx,
            oz: lz,
            cell,
            nx,
            nz,
            first: vec![0; nx * nz + 1],
            ids: Vec::new(),
        };
        let cells = |g: &BoxIndex, b: &Bx| {
            let ((x0, x1), (z0, z1)) = (span(b, 0), span(b, 2));
            (g.at_x(x0)..=g.at_x(x1), g.at_z(z0)..=g.at_z(z1))
        };
        for b in boxes {
            let (xs, zs) = cells(&g, b);
            for k in zs {
                for i in xs.clone() {
                    g.first[k * nx + i + 1] += 1
                }
            }
        }
        for c in 0..nx * nz {
            g.first[c + 1] += g.first[c]
        }
        let mut fill = g.first.clone();
        g.ids = vec![0; g.first[nx * nz] as usize];
        for (id, b) in boxes.iter().enumerate() {
            let (xs, zs) = cells(&g, b);
            for k in zs {
                for i in xs.clone() {
                    let c = k * nx + i;
                    g.ids[fill[c] as usize] = id as u32;
                    fill[c] += 1;
                }
            }
        }
        g
    }

    fn at_x(&self, v: f64) -> usize {
        at(v, self.ox, self.cell, self.nx)
    }
    fn at_z(&self, v: f64) -> usize {
        at(v, self.oz, self.cell, self.nz)
    }
    fn cell(&self, i: usize, k: usize) -> &[u32] {
        let c = k * self.nx + i;
        &self.ids[self.first[c] as usize..self.first[c + 1] as usize]
    }

    /// Whether queries scan every box: built that way, or for another count of boxes than there are now.
    fn scans(&self, n: usize) -> bool {
        self.linear || self.n != n
    }

    fn all(n: usize) -> Near<'static> {
        Near { cells: Cells::All(0..n), rest: n..n }
    }
    fn and_rest<'a>(&self, cells: Cells<'a>) -> Near<'a> {
        Near { cells, rest: self.filed..self.n }
    }

    /// The boxes whose x, z span may meet the rectangle between x0, x1 and z0, z1 (either order); n is the
    /// box count.
    pub fn near(&self, n: usize, x0: f64, x1: f64, z0: f64, z1: f64) -> Near<'_> {
        if self.scans(n) || ![x0, x1, z0, z1].iter().all(|v| v.is_finite()) {
            return BoxIndex::all(n);
        }
        let (px, pz) = (pad(x0, x1), pad(z0, z1));
        let (i0, i1) = (self.at_x(x0.min(x1) - px), self.at_x(x0.max(x1) + px));
        let (k0, k1) = (self.at_z(z0.min(z1) - pz), self.at_z(z0.max(z1) + pz));
        let count = (i1 - i0 + 1) * (k1 - k0 + 1);
        if count == 1 {
            return self.and_rest(Cells::One(self.cell(i0, k0).iter()));
        }
        if count <= MERGE {
            let mut at = [(0u32, 0u32); MERGE];
            let mut k = 0;
            for kk in k0..=k1 {
                for i in i0..=i1 {
                    let c = kk * self.nx + i;
                    at[k] = (self.first[c], self.first[c + 1]);
                    k += 1;
                }
            }
            return self.and_rest(Cells::Merge { ids: &self.ids, at, k });
        }
        if count > MANY {
            return BoxIndex::all(n);
        }
        let mut v = Vec::new();
        for kk in k0..=k1 {
            for i in i0..=i1 {
                v.extend_from_slice(self.cell(i, kk))
            }
        }
        v.sort_unstable();
        v.dedup();
        self.and_rest(Cells::Many(v.into_iter()))
    }

    /// The boxes whose x, z span may meet the segment a..b (x, y, z points): the cells along it, not its
    /// whole rectangle.
    pub fn along(&self, n: usize, a: [f64; 3], b: [f64; 3]) -> Near<'_> {
        let Some(p) = self.walked(n, a, b) else {
            return if self.scans(n) || ![a[0], a[2], b[0], b[2]].iter().all(|v| v.is_finite()) {
                BoxIndex::all(n)
            } else {
                self.near(n, a[0], b[0], a[2], b[2])
            };
        };
        let mut ids = Vec::new();
        self.walk(a, b, p, |c| {
            ids.extend_from_slice(c);
            false
        });
        ids.sort_unstable();
        ids.dedup();
        self.and_rest(Cells::Many(ids.into_iter()))
    }

    #[cfg(any(feature = "bots", test))]
    /// Whether `hit` takes any of the boxes `along` gives, stopping at the first: the same boxes, in no
    /// order and some more than once, with no list of them made.
    pub fn any_along(&self, n: usize, a: [f64; 3], b: [f64; 3], mut hit: impl FnMut(usize) -> bool) -> bool {
        let Some(p) = self.walked(n, a, b) else {
            return self.along(n, a, b).any(hit);
        };
        self.walk(a, b, p, |c| c.iter().any(|&i| hit(i as usize))) || (self.filed..self.n).any(hit)
    }

    /// The margin `walk` takes the segment a..b's cells with, when `along` walks them: not for an index
    /// that scans, a segment not finite, or one short enough for `near`.
    fn walked(&self, n: usize, a: [f64; 3], b: [f64; 3]) -> Option<f64> {
        let (ax, az, bx, bz) = (a[0], a[2], b[0], b[2]);
        if self.scans(n) || ![ax, az, bx, bz].iter().all(|v| v.is_finite()) {
            return None;
        }
        let p = pad(ax, bx) + pad(az, bz);
        let short = (self.at_x(ax.max(bx) + p) - self.at_x(ax.min(bx) - p) + 1)
            * (self.at_z(az.max(bz) + p) - self.at_z(az.min(bz) - p) + 1)
            <= MERGE;
        (!short).then_some(p)
    }

    /// Hands each cell along a..b to `each`, margin `p`, until it says stop (true, given back).
    fn walk(&self, a: [f64; 3], b: [f64; 3], p: f64, mut each: impl FnMut(&[u32]) -> bool) -> bool {
        let (ax, az, bx, bz) = (a[0], a[2], b[0], b[2]);
        // Walk the cells across the longer axis u; in each, the segment's other coordinate v spans its
        // values at the column's two sides (slope at most 1, so the rounding stays far inside the margin).
        let xu = (bx - ax).abs() >= (bz - az).abs();
        let (au, av, bu, bv) = if xu { (ax, az, bx, bz) } else { (az, ax, bz, bx) };
        let (ou, nu) = if xu { (self.ox, self.nx) } else { (self.oz, self.nz) };
        let (lo, hi) = (au.min(bu) - p, au.max(bu) + p);
        let slope = if bu == au { 0.0 } else { (bv - av) / (bu - au) };
        let at_u = |v: f64| at(v, ou, self.cell, nu);
        let at_v = |v: f64| if xu { self.at_z(v) } else { self.at_x(v) };
        for i in at_u(lo)..=at_u(hi) {
            let l = if i == 0 { lo } else { lo.max(ou + i as f64 * self.cell - p) };
            let r = if i == nu - 1 { hi } else { hi.min(ou + (i + 1) as f64 * self.cell + p) };
            let (vl, vr) = (av + (l - au) * slope, av + (r - au) * slope);
            for k in at_v(vl.min(vr) - p)..=at_v(vl.max(vr) + p) {
                if each(if xu { self.cell(i, k) } else { self.cell(k, i) }) {
                    return true;
                }
            }
        }
        false
    }
}
