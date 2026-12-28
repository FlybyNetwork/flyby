//! Where a bot can walk: places to stand on a grid over the world (the land, and the top of any box), the
//! walkable links between them, the shortest route over those links, and the input that follows a route.
use crate::box_index::BoxIndex;
use crate::fmath::{hypot, jmax, jmin};
use crate::movement::{ground_at, mantle_end, slips, spawn, Bx, MoveInput, MoveState, Stance, World, RADIUS, TICK};
use crate::terrain::terrain_slope;
use std::cmp::Reverse;
use std::collections::BinaryHeap;

pub const NONE: u32 = u32::MAX;
/// The side of the squares a walker's taste in ways is drawn over, metres, and the most a square may cost
/// it more.
const LANE: f64 = 6.0;
const LANE_COST: f64 = 0.6;

std::thread_local! {
    /// Per place, the search that last reached it, its cost and the place it came from: kept between
    /// searches, so none clears arrays the size of its grid.
    static SEEN: std::cell::RefCell<(u32, Vec<(u32, u32, u64)>)> = const { std::cell::RefCell::new((0, Vec::new())) };
}
/// The eight neighbours, straight ones first: a diagonal is walked only where both straights beside it
/// are.
const SIDES: [(i32, i32); 8] = [(1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)];

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct NavRules {
    pub cell: f64,
    /// Land steeper than this is not stood on; under the slope where slipping starts, with room for the
    /// grid's sampling.
    pub steep: f64,
    /// Room kept between a standing place and any box beside it, past the body's radius.
    pub clear: f64,
    pub headroom: f64,
    /// The rise walked up without a jump, and the drop walked off.
    pub step: f64,
    pub drop: f64,
    /// The highest edge climbed with the mantle key.
    pub climb: f64,
}
pub const NAV: NavRules =
    NavRules { cell: 0.5, steep: 0.75, clear: 0.12, headroom: 1.85, step: 0.28, drop: 2.0, climb: 1.6 };

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Place {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    /** Standing on a box, not the land. */
    pub deck: bool,
}

pub struct Nav {
    pub rules: NavRules,
    pub min_x: f64,
    pub min_z: f64,
    pub nx: usize,
    pub nz: usize,
    pub places: Vec<Place>,
    /// Per cell, where its places start in `places` (one more entry than cells); a cell's places rise in
    /// height.
    pub first: Vec<u32>,
    /// Per place, the place walked to on each of SIDES, or NONE.
    pub links: Vec<[u32; 8]>,
    /// The boxes the grid was built over, for `near`, and which of them are sheer or stop only shots (as in
    /// `World`).
    boxes: Vec<Bx>,
    sheer: Vec<usize>,
    shot_only: Vec<usize>,
    index: BoxIndex,
    /// Per place, the group of places joined to it by any link or climb, either way: two groups have no
    /// route between.
    pub zone: Vec<u32>,
    /// As `zone`, by links alone: a route on foot never leaves its group.
    pub foot: Vec<u32>,
    /// Per place, whether it is main ground (`main_ground`): walked to from the rest of it and back, links
    /// and climbs followed the way they lead (a bank's link leads down only).
    pub main: Vec<bool>,
    /// Per place, the places climbed up to from it with the mantle key (straight sides only).
    pub climbs: Vec<Vec<u32>>,
    /// Per place, those of its `climbs` the rules take only at a run: vaults over a top a walk climbs
    /// onto.
    pub runs: Vec<Vec<u32>>,
}

/// Each place's group of places joined by `links`, and by `climbs` too when given, either way: each group
/// flooded once.
fn zones(links: &[[u32; 8]], climbs: Option<&[Vec<u32>]>) -> Vec<u32> {
    let mut joined: Vec<Vec<u32>> = vec![Vec::new(); links.len()];
    for a in 0..links.len() {
        for &b in links[a].iter().chain(climbs.map_or(&[][..], |c| &c[a])) {
            if b != NONE {
                joined[a].push(b);
                joined[b as usize].push(a as u32)
            }
        }
    }
    let (mut zone, mut zones) = (vec![NONE; links.len()], 0);
    for start in 0..links.len() {
        if zone[start] != NONE {
            continue;
        }
        let mut stack = vec![start as u32];
        zone[start] = zones;
        while let Some(a) = stack.pop() {
            for &b in &joined[a as usize] {
                if zone[b as usize] == NONE {
                    zone[b as usize] = zones;
                    stack.push(b)
                }
            }
        }
        zones += 1;
    }
    zone
}

/// Per place of `nav`, whether it is in the largest set of places each reached from every other.
fn main_ground(nav: &Nav) -> Vec<bool> {
    let n = nav.places.len();
    let ahead: Vec<Vec<u32>> = (0..n).map(|a| nav.ahead(a).collect()).collect();
    let mut back: Vec<Vec<u32>> = vec![Vec::new(); n];
    for (a, l) in ahead.iter().enumerate() {
        for &b in l {
            back[b as usize].push(a as u32)
        }
    }
    // Kosaraju: the order the places are done in walking forward, then each set flooded against the links
    // in reverse order.
    let (mut order, mut seen, mut stack) = (Vec::with_capacity(n), vec![false; n], Vec::new());
    for s in 0..n {
        if std::mem::replace(&mut seen[s], true) {
            continue;
        }
        stack.push((s, 0));
        while let Some((a, i)) = stack.last_mut() {
            if let Some(&b) = ahead[*a].get(*i) {
                *i += 1;
                if !std::mem::replace(&mut seen[b as usize], true) {
                    stack.push((b as usize, 0))
                }
            } else {
                order.push(*a);
                stack.pop();
            }
        }
    }
    let (mut set, mut sizes, mut flood) = (vec![NONE; n], Vec::new(), Vec::new());
    for &s in order.iter().rev() {
        if set[s] != NONE {
            continue;
        }
        let (k, mut size) = (sizes.len() as u32, 0usize);
        set[s] = k;
        flood.push(s as u32);
        while let Some(a) = flood.pop() {
            size += 1;
            for &b in &back[a as usize] {
                if set[b as usize] == NONE {
                    set[b as usize] = k;
                    flood.push(b)
                }
            }
        }
        sizes.push(size);
    }
    let big = (0..sizes.len()).max_by_key(|&k| sizes[k]).map_or(NONE, |k| k as u32);
    set.iter().map(|&k| k == big).collect()
}

/// No box in the body's way, a step's height and less stepped over; a sheer box (true) has no top for a
/// body, so it is a wall at every height from its base up.
fn body_clear(boxes: &[(&Bx, bool)], x: f64, y: f64, z: f64, r: &NavRules) -> bool {
    let c = RADIUS + r.clear;
    !boxes.iter().any(|&(b, sheer)| {
        x > b.min[0] - c
            && x < b.max[0] + c
            && z > b.min[2] - c
            && z < b.max[2] + c
            && (sheer || b.max[1] > y + r.step)
            && b.min[1] < y + r.headroom
    })
}

impl Nav {
    /// The places and links of the world between the given bounds.
    pub fn build(w: &World, min_x: f64, max_x: f64, min_z: f64, max_z: f64, r: &NavRules) -> Nav {
        let (nx, nz) = (((max_x - min_x) / r.cell).ceil() as usize, ((max_z - min_z) / r.cell).ceil() as usize);
        // Boxes by coarse bucket, so each cell tests only the ones near it.
        let bucket = 8.0;
        let (bx, bz) = (((max_x - min_x) / bucket).ceil() as usize + 1, ((max_z - min_z) / bucket).ceil() as usize + 1);
        let mut near: Vec<Vec<(&Bx, bool)>> = vec![Vec::new(); bx * bz];
        // The boxes that can be stood on: all but the sheer, whose tops are never a place.
        let mut deck: Vec<Vec<&Bx>> = vec![Vec::new(); bx * bz];
        let reach = RADIUS + r.clear + r.cell;
        for (n, b) in w.boxes.iter().enumerate().filter(|&(n, _)| w.meets_bodies(n)) {
            let at = |v: f64, lo: f64, n: usize| jmin(jmax((v - lo) / bucket, 0.0), (n - 1) as f64) as usize;
            for i in at(b.min[0] - reach, min_x, bx)..=at(b.max[0] + reach, min_x, bx) {
                for k in at(b.min[2] - reach, min_z, bz)..=at(b.max[2] + reach, min_z, bz) {
                    near[k * bx + i].push((b, w.is_sheer(n)));
                    if !w.is_sheer(n) {
                        deck[k * bx + i].push(b)
                    }
                }
            }
        }
        let (mut places, mut first) = (Vec::new(), Vec::with_capacity(nx * nz + 1));
        let mut tops: Vec<(f64, bool)> = Vec::new();
        for k in 0..nz {
            for i in 0..nx {
                first.push(places.len() as u32);
                let (x, z) = (min_x + (i as f64 + 0.5) * r.cell, min_z + (k as f64 + 0.5) * r.cell);
                let bucket_at = ((z - min_z) / bucket) as usize * bx + ((x - min_x) / bucket) as usize;
                let (boxes, decks) = (&near[bucket_at], &deck[bucket_at]);
                tops.clear();
                let land = ground_at(w, x, z);
                let gentle = w.terrain.as_ref().is_none_or(|t| {
                    let (dx, dz) = terrain_slope(t, x, z);
                    hypot(dx, dz) <= r.steep
                });
                // Nothing is stood on under the line a body floats at.
                let wet = crate::movement::float_at(w);
                if land.is_finite() && land >= wet && gentle {
                    tops.push((land, false))
                }
                for b in decks.iter() {
                    if x > b.min[0]
                        && x < b.max[0]
                        && z > b.min[2]
                        && z < b.max[2]
                        && b.max[1] > land
                        && b.max[1] >= wet
                    {
                        tops.push((b.max[1], true))
                    }
                }
                // A body is as wide as it is: with a low step under any part of it, it stands at the
                // step's height.
                for top in tops.iter_mut() {
                    while let Some(up) = decks
                        .iter()
                        .filter(|b| {
                            x > b.min[0] - RADIUS
                                && x < b.max[0] + RADIUS
                                && z > b.min[2] - RADIUS
                                && z < b.max[2] + RADIUS
                                && b.max[1] > top.0 + 1e-6
                                && b.max[1] <= top.0 + r.step
                        })
                        .map(|b| b.max[1])
                        .reduce(f64::max)
                    {
                        *top = (up, true)
                    }
                }
                // Of two surfaces a few centimetres apart the upper is the one stood on.
                tops.sort_by(|a, b| b.0.total_cmp(&a.0));
                tops.dedup_by(|a, b| b.0 - a.0 < 0.05);
                tops.reverse();
                for &(y, deck) in &tops {
                    // Ground under the whole body, not only its middle: the top of a thin wall is not a
                    // place.
                    let held = |ox: f64, oz: f64| {
                        let (px, pz) = (x + ox, z + oz);
                        (ground_at(w, px, pz) - y).abs() <= r.step
                            || decks.iter().any(|b| {
                                px > b.min[0]
                                    && px < b.max[0]
                                    && pz > b.min[2]
                                    && pz < b.max[2]
                                    && (b.max[1] - y).abs() <= r.step
                            })
                    };
                    let foot = RADIUS * 0.8;
                    if body_clear(boxes, x, y, z, r)
                        && (!deck || (held(foot, 0.0) && held(-foot, 0.0) && held(0.0, foot) && held(0.0, -foot)))
                    {
                        places.push(Place { x, y, z, deck })
                    }
                }
            }
        }
        first.push(places.len() as u32);
        let mut nav = Nav {
            rules: *r,
            min_x,
            min_z,
            nx,
            nz,
            places,
            first,
            links: Vec::new(),
            climbs: Vec::new(),
            runs: Vec::new(),
            boxes: w.boxes.clone(),
            sheer: w.sheer.clone(),
            shot_only: w.shot_only.clone(),
            index: w.box_index().clone(),
            zone: Vec::new(),
            foot: Vec::new(),
            main: Vec::new(),
        };
        let mut links = vec![[NONE; 8]; nav.places.len()];
        for (n, a) in nav.places.iter().enumerate() {
            let (i, k) = (((a.x - min_x) / r.cell) as i32, ((a.z - min_z) / r.cell) as i32);
            for (side, &(di, dk)) in SIDES.iter().enumerate() {
                if side >= 4
                    && (links[n][if di > 0 { 0 } else { 1 }] == NONE || links[n][if dk > 0 { 2 } else { 3 }] == NONE)
                {
                    continue;
                }
                let Some(cell) = nav.cell(i + di, k + dk) else {
                    continue;
                };
                // The highest place next door that is a step up at most, or a drop down that can be walked
                // off.
                let to = cell.rev().find(|&m| {
                    let b = &nav.places[m as usize];
                    let rise = b.y - a.y;
                    let up = if a.deck || b.deck { r.step } else { r.cell * 1.5 };
                    // Clear all the way across, not only at the two ends: a thin wall between two places
                    // is no link.
                    let (len, parts) =
                        (hypot(b.x - a.x, b.z - a.z), (hypot(b.x - a.x, b.z - a.z) / RADIUS).ceil() as usize);
                    let along = |j: usize| {
                        (a.x + (b.x - a.x) * j as f64 / parts as f64, a.z + (b.z - a.z) * j as f64 / parts as f64)
                    };
                    // Land between two land places no steeper anywhere than a body walks up.
                    let climbed = a.deck
                        || b.deck
                        || (1..=parts).all(|j| {
                            let ((x0, z0), (x1, z1)) = (along(j - 1), along(j));
                            ground_at(w, x1, z1) - ground_at(w, x0, z0) <= slips() * len / parts as f64
                        });
                    rise <= up
                        && rise >= -r.drop
                        && climbed
                        && (1..parts).all(|j| {
                            let (x, z) = along(j);
                            body_clear(
                                &near[((z - min_z) / bucket) as usize * bx + ((x - min_x) / bucket) as usize],
                                x,
                                jmax(a.y, b.y),
                                z,
                                r,
                            )
                        })
                });
                if let Some(m) = to {
                    links[n][side] = m
                }
            }
        }
        // Where a straight side is not walked, the climb or vault the rules find there for a mantle press,
        // when it sets the body down on a place.
        let (mut climbs, mut runs) = (vec![Vec::new(); nav.places.len()], vec![Vec::new(); nav.places.len()]);
        for (n, a) in nav.places.iter().enumerate() {
            for (side, &(di, dk)) in SIDES[..4].iter().enumerate() {
                if links[n][side] != NONE {
                    continue;
                }
                // As a body walking that way taps the key.
                let (dx, dz) = (di as f64, dk as f64);
                for run in [false, true] {
                    let press = |j: u32| {
                        let on = r.cell * j as f64 / PRESSES as f64;
                        (a.x + dx * on, a.z + dz * on)
                    };
                    let end = (0..=PRESSES).map(press).take_while(|&(x, z)| nav.free(x, a.y, z)).find_map(|(x, z)| {
                        let mut s = spawn(x, a.y, z);
                        s.grounded = true;
                        mantle_end(w, &s, dx, dz, run)
                    });
                    let Some(m) = end.and_then(|(e, over)| nav.place_after(w, e, over, a.y, dx, dz, 3)) else {
                        continue;
                    };
                    if m != n as u32 && !climbs[n].contains(&m) {
                        climbs[n].push(m);
                        if run {
                            runs[n].push(m)
                        }
                    }
                }
            }
        }
        (nav.links, nav.climbs, nav.runs) = (links, climbs, runs);
        (nav.zone, nav.foot) = (zones(&nav.links, Some(&nav.climbs)), zones(&nav.links, None));
        nav.main = main_ground(&nav);
        nav
    }

    /// The places a place's links and climbs lead to.
    pub fn ahead(&self, a: usize) -> impl Iterator<Item = u32> + '_ {
        self.links[a].into_iter().chain(self.climbs[a].iter().copied()).filter(|&b| b != NONE)
    }
    /// Whether place `p` is main ground (`main`).
    pub fn on_main(&self, p: u32) -> bool {
        self.main.get(p as usize).copied().unwrap_or(false)
    }
    /// The heading a climb or vault from place `a` onto `b` is taken at, when `b` is one of `a`'s climbs.
    fn climb_heading(&self, a: u32, b: u32) -> Option<f64> {
        let (p, q) = (self.places[a as usize], self.places[b as usize]);
        self.climbs[a as usize].contains(&b).then(|| (p.x - q.x).atan2(p.z - q.z))
    }

    /// The place the climb or vault a mantle press at a walk by a body at `s`, facing (dx, dz), sets it
    /// down on.
    fn mantle_place(&self, w: &World, s: &MoveState, dx: f64, dz: f64) -> Option<u32> {
        let (end, over) = mantle_end(w, s, dx, dz, false)?;
        self.place_after(w, end, over, s.y, dx, dz, 3)
    }

    /// The place a climb or vault from feet at `from` toward (dx, dz) that sets the body down at `end`
    /// leaves it on.
    #[allow(clippy::too_many_arguments)]
    fn place_after(
        &self,
        w: &World,
        end: [f64; 3],
        over: bool,
        from: f64,
        dx: f64,
        dz: f64,
        chain: u32,
    ) -> Option<u32> {
        if !over && end[1] - from > self.rules.climb {
            return None;
        }
        let low = if over { jmin(end[1], from) } else { end[1] } - self.rules.step;
        // A climb may end on a top's edge, and a vault close by the wall, in a cell with no place for the
        // whole body: it walks on to the next, no higher than a step.
        let on = |k: f64| {
            self.at(end[0] + dx * self.rules.cell * k, end[1], end[2] + dz * self.rules.cell * k)
                .filter(|&m| self.places[m as usize].y >= low)
        };
        // A vault lands moving: on level ground with a place on past it, not off a narrow tread.
        if over {
            return [0.0, 1.0].into_iter().find_map(|k| on(k).filter(|_| on(k + 1.0).is_some()));
        }
        on(0.0).or_else(|| on(1.0)).or_else(|| {
            let mut s = spawn(end[0], end[1], end[2]);
            s.grounded = true;
            let (next, over) = mantle_end(w, &s, dx, dz, false).filter(|_| chain > 0)?;
            if over {
                None
            } else {
                self.place_after(w, next, false, end[1], dx, dz, chain - 1)
            }
        })
    }

    /// No box the body would stand in at (x, z) with its feet at `y`: a sheer one, or one more than a step
    /// above them.
    fn free(&self, x: f64, y: f64, z: f64) -> bool {
        !self
            .index
            .near(self.boxes.len(), x - RADIUS, x + RADIUS, z - RADIUS, z + RADIUS)
            .filter(|i| self.shot_only.binary_search(i).is_err())
            .any(|i| {
                let b = &self.boxes[i];
                x > b.min[0] - RADIUS
                    && x < b.max[0] + RADIUS
                    && z > b.min[2] - RADIUS
                    && z < b.max[2] + RADIUS
                    && (self.sheer.binary_search(&i).is_ok() || b.max[1] > y + self.rules.step)
                    && b.min[1] < y + self.rules.headroom
            })
    }

    fn cell(&self, i: i32, k: i32) -> Option<std::ops::Range<u32>> {
        if i < 0 || k < 0 || i as usize >= self.nx || k as usize >= self.nz {
            return None;
        }
        let c = k as usize * self.nx + i as usize;
        Some(self.first[c]..self.first[c + 1])
    }

    /// The place under a point: in its cell, the highest one not above `y` by more than a step.
    pub fn at(&self, x: f64, y: f64, z: f64) -> Option<u32> {
        let cell = self.cell(
            ((x - self.min_x) / self.rules.cell).floor() as i32,
            ((z - self.min_z) / self.rules.cell).floor() as i32,
        )?;
        cell.rev().find(|&m| self.places[m as usize].y <= y + self.rules.step)
    }

    /// The place a body at a point belongs to.
    pub fn near(&self, x: f64, y: f64, z: f64) -> Option<u32> {
        if let Some(at) = self.at(x, y, z) {
            return Some(at);
        }
        let (i, k, ring) = (
            ((x - self.min_x) / self.rules.cell).floor() as i32,
            ((z - self.min_z) / self.rules.cell).floor() as i32,
            (1.0 / self.rules.cell).ceil() as i32,
        );
        let mut best: Option<(f64, u32)> = None;
        for dk in -ring..=ring {
            for di in -ring..=ring {
                let Some(cell) = self.cell(i + di, k + dk) else {
                    continue;
                };
                let Some(m) = cell.rev().find(|&m| self.places[m as usize].y <= y + self.rules.step) else {
                    continue;
                };
                let (p, d) =
                    (self.places[m as usize], hypot(self.places[m as usize].x - x, self.places[m as usize].z - z));
                if y - p.y > self.rules.drop || d > 1.0 + self.rules.cell || best.is_some_and(|b| d >= b.0) {
                    continue;
                }
                // Only a place the body can walk straight to: nothing in the way at body height.
                let parts = (d / RADIUS).ceil().max(1.0) as usize;
                let open = (0..=parts).all(|j| {
                    self.free(x + (p.x - x) * j as f64 / parts as f64, y, z + (p.z - z) * j as f64 / parts as f64)
                });
                if open {
                    best = Some((d, m))
                }
            }
        }
        best.map(|b| b.1)
    }

    #[cfg(test)]
    /// The shortest walk from one place to another, both ends included, or None when there is none.
    pub fn route(&self, from: u32, to: u32) -> Option<Vec<u32>> {
        self.route_by(from, to, 0)
    }

    #[cfg(test)]
    /// As `route`, by a walker's own taste (`salt`, 0 for none).
    pub fn route_by(&self, from: u32, to: u32, salt: u32) -> Option<Vec<u32>> {
        self.route_with(from, to, salt, true)
    }

    /// As `route_by`, over climbs and vaults only when `climbs` holds.
    pub fn route_with(&self, from: u32, to: u32, salt: u32, climbs: bool) -> Option<Vec<u32>> {
        self.route_avoiding(from, to, salt, climbs, &[])
    }

    /// As `route_with`, entering none of the places `avoid` but `to`.
    pub fn route_avoiding(&self, from: u32, to: u32, salt: u32, climbs: bool, avoid: &[u32]) -> Option<Vec<u32>> {
        let taste = |p: &Place| {
            if salt == 0 {
                1000.0
            } else {
                let h = ((p.x / LANE).floor() as i32 as u32).wrapping_mul(0x9e37_79b9)
                    ^ ((p.z / LANE).floor() as i32 as u32).wrapping_mul(0x85eb_ca6b)
                    ^ salt;
                let h = (h ^ (h >> 15)).wrapping_mul(0x2c1b_3c6d);
                1000.0 * (1.0 + LANE_COST * ((h ^ (h >> 12)) >> 8) as f64 / (1u32 << 24) as f64)
            }
        };
        if self.zone[from as usize] != self.zone[to as usize]
            || (!climbs && self.foot[from as usize] != self.foot[to as usize])
        {
            return None;
        }
        let goal = self.places[to as usize];
        let far = |n: u32| {
            let p = &self.places[n as usize];
            (hypot(p.x - goal.x, p.z - goal.z) * 1000.0) as u64
        };
        SEEN.with_borrow_mut(|(stamp, seen)| {
            if seen.len() < self.places.len() {
                seen.resize(self.places.len(), (0, NONE, 0))
            }
            *stamp = stamp.wrapping_add(1);
            if *stamp == 0 {
                seen.fill((0, NONE, 0));
                *stamp = 1
            }
            let now = *stamp;
            let cost = |seen: &[(u32, u32, u64)], n: u32| {
                let s = seen[n as usize];
                if s.0 == now {
                    s.2
                } else {
                    u64::MAX
                }
            };
            let mut open = BinaryHeap::new();
            seen[from as usize] = (now, NONE, 0);
            open.push(Reverse((far(from), from)));

            while let Some(Reverse((reached, n))) = open.pop() {
                if n == to {
                    let mut path = vec![to];
                    while *path.last().unwrap() != from {
                        path.push(seen[*path.last().unwrap() as usize].1)
                    }
                    path.reverse();
                    return Some(path);
                }
                let here = cost(seen, n);
                if reached > here + far(n) {
                    continue;
                }

                let a = self.places[n as usize];
                for &m in &self.links[n as usize] {
                    if m == NONE || (m != to && avoid.contains(&m)) {
                        continue;
                    }
                    let b = self.places[m as usize];

                    let c =
                        here + (hypot(b.x - a.x, b.z - a.z) * taste(&b)) as u64 + ((b.y - a.y).abs() * 500.0) as u64;
                    if c < cost(seen, m) {
                        seen[m as usize] = (now, n, c);
                        open.push(Reverse((c + far(m), m)))
                    }
                }
                for &m in self.climbs[n as usize].iter().filter(|&&m| climbs && (m == to || !avoid.contains(&m))) {
                    // A climb costs its length and about a second and a half of running.
                    let b = self.places[m as usize];
                    let c = here + (hypot(b.x - a.x, b.z - a.z) * 1000.0) as u64 + 6000;
                    if c < cost(seen, m) {
                        seen[m as usize] = (now, n, c);
                        open.push(Reverse((c + far(m), m)))
                    }
                }
            }
            None
        })
    }

    /// The first place from `from` outward on foot by open links, within `reach` metres, of which
    /// `take` (given the place and metres to it) gives something.
    pub fn nearest<T>(&self, from: u32, reach: f64, mut take: impl FnMut(u32, f64) -> Option<T>) -> Option<T> {
        SEEN.with_borrow_mut(|(stamp, seen)| {
            if seen.len() < self.places.len() {
                seen.resize(self.places.len(), (0, NONE, 0))
            }
            *stamp = stamp.wrapping_add(1);
            if *stamp == 0 {
                seen.fill((0, NONE, 0));
                *stamp = 1
            }
            let now = *stamp;
            let mut open = BinaryHeap::from([Reverse((0u64, from))]);
            seen[from as usize] = (now, NONE, 0);
            while let Some(Reverse((c, p))) = open.pop() {
                if c > seen[p as usize].2 {
                    continue;
                }
                if let Some(t) = take(p, c as f64 / 1000.0) {
                    return Some(t);
                }
                let a = self.places[p as usize];
                for &q in self.links[p as usize].iter().filter(|&&q| q != NONE) {
                    let b = self.places[q as usize];
                    let n = c + (hypot(b.x - a.x, b.z - a.z) * 1000.0) as u64;
                    let s = seen[q as usize];
                    if n as f64 <= reach * 1000.0 && (s.0 != now || n < s.2) {
                        seen[q as usize] = (now, p, n);
                        open.push(Reverse((n, q)))
                    }
                }
            }
            None
        })
    }

    /// Whether a straight walk between two places stays on linked places all the way.
    pub fn straight(&self, a: u32, b: u32) -> bool {
        let (p, q) = (self.places[a as usize], self.places[b as usize]);
        let n = (hypot(q.x - p.x, q.z - p.z) / (self.rules.cell * 0.5)).ceil().max(1.0);
        let (mut at, mut y) = (a, p.y);

        for s in 1..=n as usize {
            let t = s as f64 / n;
            let (x, z) = (p.x + (q.x - p.x) * t, p.z + (q.z - p.z) * t);
            let Some(next) = self.at(x, y + self.rules.step, z) else {
                return false;
            };
            if next != at && !self.links[at as usize].contains(&next) {
                return false;
            }

            // Room for the body either side of the line: the cells around each sample are places at this
            // level too.
            let (half, level) = (self.rules.cell * 0.5, self.places[next as usize].y);
            for (ox, oz) in [(half, half), (half, -half), (-half, half), (-half, -half)] {
                if !self
                    .at(x + ox, level + self.rules.step, z + oz)
                    .is_some_and(|m| (self.places[m as usize].y - level).abs() <= self.rules.cell * 1.5)
                {
                    return false;
                }
            }
            at = next;
            y = self.places[at as usize].y;
        }
        at == b
    }

    /// A route with the places a straight walk can skip taken out.
    pub fn corners(&self, route: &[u32]) -> Vec<u32> {
        let mut out = vec![route[0]];
        let mut i = 0;
        while i + 1 < route.len() {
            let mut j = route.len() - 1;
            while j > i + 1 && !self.straight(route[i], route[j]) {
                j -= 1
            }
            out.push(route[j]);
            i = j;
        }
        out
    }
}

/// Close enough to a corner of a route to turn for the next one, and to its end to have arrived.
pub const TURN_AT: f64 = 0.35;

/// How far along its line a body steers for, past its foot on the line (m).
const LOOK: f64 = 0.75;
/// Corners whose ways turn by less than this (radians) are on one line.
const IN_LINE: f64 = 0.15;

/// Where to steer from `s` for corner `next` when the corners before and after it run on one line (a way
/// along a wall is cornered at every place, since no straight walk with room for the body runs beside it).
fn on_line(nav: &Nav, corners: &[u32], next: usize, s: &MoveState) -> Option<(f64, f64)> {
    let at = |i: usize| corners.get(i).map(|&c| nav.places[c as usize]);
    let (a, b) = (at(next.checked_sub(1)?)?, at(next)?);
    let len = hypot(b.x - a.x, b.z - a.z);
    // Only a way cornered place by place: a longer leg the map checked as a straight walk is walked
    // straight at its corner.
    if len < 1e-6 || len > 1.5 * nav.rules.cell || (b.y - a.y).abs() > nav.rules.step {
        return None;
    }
    let u = ((b.x - a.x) / len, (b.z - a.z) / len);
    // Only a body within a place of the line steers along it; one farther off (a walk just begun from
    // beside it) makes for the corner, as the map checked a straight walk from there.
    if ((s.x - a.x) * u.1 - (s.z - a.z) * u.0).abs() > nav.rules.cell {
        return None;
    }
    let mut ahead = ((s.x - a.x) * u.0 + (s.z - a.z) * u.1).max(0.0) + LOOK;
    let (mut from, mut dir, mut left, mut i) = (a, u, len, next);
    while ahead > left {
        let Some(c) = at(i + 1) else { break };
        let p = at(i)?;
        let l = hypot(c.x - p.x, c.z - p.z);
        let d = ((c.x - p.x) / l.max(1e-9), (c.z - p.z) / l.max(1e-9));
        if l < 1e-6
            || (c.y - p.y).abs() > nav.rules.step
            || d.0 * dir.0 + d.1 * dir.1 < IN_LINE.cos()
            || nav.climbs[corners[i] as usize].contains(&corners[i + 1])
        {
            break;
        }
        ahead -= left;
        (from, dir, left, i) = (p, d, l, i + 1);
    }
    let k = ahead.min(left);
    let (x, z) = (from.x + dir.0 * k, from.z + dir.1 * k);
    Some((x - s.x, z - s.z)).filter(|d| hypot(d.0, d.1) > 0.05)
}

/// Whether a body at `s` has passed corner `next` of a way cornered place by place (see `on_line`) whose
/// next corner runs on the same line.
fn passed(nav: &Nav, corners: &[u32], next: usize, s: &MoveState) -> bool {
    let at = |i: usize| corners.get(i).map(|&c| nav.places[c as usize]);
    let (Some(a), Some(b), Some(c)) = (next.checked_sub(1).and_then(at), at(next), at(next + 1)) else {
        return false;
    };
    let (len, l) = (hypot(b.x - a.x, b.z - a.z), hypot(c.x - b.x, c.z - b.z));
    if len < 1e-6
        || l < 1e-6
        || len > 1.5 * nav.rules.cell
        || (b.y - a.y).abs() > nav.rules.step
        || (c.y - b.y).abs() > nav.rules.step
    {
        return false;
    }
    let u = ((b.x - a.x) / len, (b.z - a.z) / len);
    if ((c.x - b.x) * u.0 + (c.z - b.z) * u.1) / l < IN_LINE.cos()
        || nav.climbs[corners[next] as usize].contains(&corners[next + 1])
    {
        return false;
    }
    ((s.x - a.x) * u.1 - (s.z - a.z) * u.0).abs() <= nav.rules.cell
        && (s.x - a.x) * u.0 + (s.z - a.z) * u.1 >= len
        && (s.y - b.y).abs() < 1.0
}

/// The input that walks towards the route's corner `next`, moving `next` on as corners are reached. None
/// on arrival.
pub fn follow(nav: &Nav, corners: &[u32], next: &mut usize, s: &MoveState, sprint: bool) -> Option<MoveInput> {
    loop {
        let p = nav.places[*corners.get(*next)? as usize];
        let (dx, dz) = (p.x - s.x, p.z - s.z);
        if (hypot(dx, dz) < TURN_AT && (s.y - p.y).abs() < 1.0) || passed(nav, corners, *next, s) {
            *next += 1;
            continue;
        }
        // On a climb the mantle key is tapped until the edge takes the body up. Over a vault, until the
        // body is past halfway, where the wall stands.
        let run = *next > 0 && nav.runs[corners[*next - 1] as usize].contains(&corners[*next]);
        let climbing =
            *next > 0 && nav.climbs[corners[*next - 1] as usize].contains(&corners[*next]) && s.traverse.is_none() && {
                let a = nav.places[corners[*next - 1] as usize];
                if p.y - a.y > nav.rules.step {
                    s.y < p.y - nav.rules.step
                } else {
                    2.0 * ((s.x - a.x) * (p.x - a.x) + (s.z - a.z) * (p.z - a.z))
                        < (p.x - a.x).powi(2) + (p.z - a.z).powi(2)
                }
            };
        let (dx, dz) = if climbing { (dx, dz) } else { on_line(nav, corners, *next, s).unwrap_or((dx, dz)) };
        // Yaw 0 faces -z.
        return Some(MoveInput {
            forward: 1.0,
            right: 0.0,
            yaw: (-dx).atan2(-dz),
            jump: false,
            mantle: climbing && !s.mantle_held,
            sprint: run || (sprint && !climbing),
            walk: false,
            stance: Stance::Stand,
        });
    }
}

/// A walk to a place that plans again from where the body stands when it stops getting nearer its next
/// corner (pushed off a wall top, a climb missed, a corner clipped).
pub struct Walk {
    pub to: u32,
    /** The walker's taste in ways (`Nav::route_by`), kept for a way found again. */
    salt: u32,
    /** Whether its ways may climb and vault. */
    climbs: bool,
    /** The nearest it has come to its next corner, and the ticks since it last came 5 cm nearer. */
    mark: f64,
    since: u32,
    pub corners: Vec<u32>,
    pub next: usize,
    best: f64,
    stalled: u32,
    pub plans: u32,
    /** Plans since a corner was last reached. */
    tries: u32,
    /** No way on: every later call says so too. */
    pub lost: bool,
    /** The corners it stalled short of, which no way found again passes. */
    pub avoid: Vec<u32>,
    /** Stalls short of its end, which no way found again can pass by: the corners reached on the way back to it do not
    clear them, as they clear `tries`. */
    ends: u32,
}

/// The fastest a walking body turns, radians a second, and the angle off its heading past which it turns
/// before it moves.
pub const TURN_RATE: f64 = 6.0;
const TURN_FIRST: f64 = 1.0;

/// Ticks without getting nearer the next corner before the route is planned again.
const STALL: u32 = 64;
/// Presses tried on the way from a place to the next, where a body walking that way taps the mantle key.
const PRESSES: u32 = 5;
/// Plans tried from one stretch of a route before the walker gives it up as lost.
const TRIES: u32 = 4;

impl Walk {
    #[cfg(test)]
    pub fn new(nav: &Nav, from: u32, to: u32) -> Option<Walk> {
        Walk::by(nav, from, to, 0)
    }
    /// As `new`, by the walker's taste in ways (`Nav::route_by`).
    pub fn by(nav: &Nav, from: u32, to: u32, salt: u32) -> Option<Walk> {
        Walk::with(nav, from, to, salt, true)
    }
    /// As `by`, over climbs and vaults only when `climbs` holds, in this way and every one found again.
    pub fn with(nav: &Nav, from: u32, to: u32, salt: u32, climbs: bool) -> Option<Walk> {
        Walk::avoiding(nav, from, to, salt, climbs, Vec::new())
    }
    /// As `with`, by no place of `avoid` but `to` (corners an earlier walk stalled short of).
    pub fn avoiding(nav: &Nav, from: u32, to: u32, salt: u32, climbs: bool, avoid: Vec<u32>) -> Option<Walk> {
        let route = nav.route_avoiding(from, to, salt, climbs, &avoid)?;
        let corners = nav.corners(&route);
        let next = usize::from(corners.len() > 1);
        Some(Walk {
            to,
            salt,
            climbs,
            mark: f64::MAX,
            since: 0,
            corners,
            next,
            best: f64::MAX,
            stalled: 0,
            plans: 1,
            tries: 0,
            lost: false,
            avoid,
            ends: 0,
        })
    }

    /// The heading of the climb or vault onto its next corner, when that is how the corner is reached.
    pub fn climb_way(&self, nav: &Nav) -> Option<f64> {
        let (&a, &b) = (self.corners.get(self.next.checked_sub(1)?)?, self.corners.get(self.next)?);
        nav.climb_heading(a, b)
    }

    /// The heading of each climb or vault left on the walk, the one onto its next corner first.
    pub fn climb_ways<'a>(&'a self, nav: &'a Nav) -> impl Iterator<Item = f64> + 'a {
        self.corners[self.next.saturating_sub(1)..].windows(2).filter_map(|c| nav.climb_heading(c[0], c[1]))
    }

    /// Whether a mantle press now, by a body at `s` facing `yaw` that has stopped getting nearer its next
    /// corner, would be a climb or vault the rules take onto a place nearer that corner.
    pub fn unstick(&self, nav: &Nav, w: &World, s: &MoveState, yaw: f64) -> bool {
        let Some(&c) = self.corners.get(self.next) else {
            return false;
        };
        let c = nav.places[c as usize];
        let near = |x: f64, z: f64| hypot(x - c.x, z - c.z);
        self.since >= STALL / 2
            && s.grounded
            && s.traverse.is_none()
            && !s.mantle_held
            && nav.mantle_place(w, s, -yaw.sin(), -yaw.cos()).is_some_and(|m| {
                let q = nav.places[m as usize];
                (q.y - c.y).abs() < 1.0 && near(q.x, q.z) < near(s.x, s.z) - nav.rules.cell
            })
    }

    /// How far the walk is, corner to corner, over the ground.
    pub fn length(&self, nav: &Nav) -> f64 {
        self.corners
            .windows(2)
            .map(|c| {
                let (a, b) = (nav.places[c[0] as usize], nav.places[c[1] as usize]);
                hypot(b.x - a.x, b.z - a.z)
            })
            .sum()
    }

    #[cfg(test)]
    /// The input for this tick, or None on arrival or when no route is left from where the body stands.
    /// `facing` is the body's yaw now, whoever set it: the view turns from there at a person's rate.
    pub fn input(&mut self, nav: &Nav, s: &MoveState, facing: f64, sprint: bool) -> Option<MoveInput> {
        self.input_if(nav, s, facing, sprint, &mut true)
    }

    /// As `input`, for walkers that share a tick: a stuck walk plans again only while `may_plan` holds,
    /// and spends it; without it the walk goes on as it was and asks again next tick.
    pub fn input_if(
        &mut self,
        nav: &Nav,
        s: &MoveState,
        facing: f64,
        sprint: bool,
        may_plan: &mut bool,
    ) -> Option<MoveInput> {
        if self.lost {
            return None;
        }
        let before = self.next;
        let mut input = follow(nav, &self.corners, &mut self.next, s, sprint)?;
        let p = nav.places[self.corners[self.next] as usize];
        let left = hypot(p.x - s.x, p.z - s.z);
        if self.next != before {
            self.best = left;
            self.stalled = 0;
            self.tries = 0
        } else if s.traverse.is_none() {
            self.stalled += 1
        }
        if self.next != before || left < self.mark - 0.05 {
            (self.mark, self.since) = (left, 0)
        } else {
            self.since += 1
        }
        // Each second on the same corner has to bring it 0.3 m nearer.
        let stuck = self.stalled >= STALL && left > self.best - 0.3;
        // A walk refused its plan is judged again next tick on the same second, not on one tick's
        // progress.
        let held = stuck && s.grounded && !*may_plan;
        if held {
            self.stalled = STALL - 1
        } else if self.stalled >= STALL {
            self.best = left;
            self.stalled = 0
        }
        if stuck && s.grounded && !held {
            *may_plan = false;
            // The same corner planned for again and again is a way that is not there: the corner stalled
            // short of is passed by no way found again, so each plan tries another way, or none is left.
            let short = self.corners[self.next];
            if short == self.to && self.ends > 0 {
                self.lost = true;
                return None;
            }
            if short != self.to && !self.avoid.contains(&short) {
                self.avoid.push(short)
            }
            let again = nav
                .near(s.x, s.y, s.z)
                .filter(|_| self.tries < TRIES)
                .and_then(|here| Walk::avoiding(nav, here, self.to, self.salt, self.climbs, self.avoid.clone()));
            let Some(again) = again else {
                self.lost = true;
                return None;
            };
            *self = Walk {
                plans: self.plans + 1,
                tries: self.tries + 1,
                ends: self.ends + u32::from(short == self.to),

                ..again
            };
            input = follow(nav, &self.corners, &mut self.next, s, sprint)?;
        }
        // Slowly onto the last corner and onto the foot of a climb, so a narrow top is not overrun; not
        // onto a vault the rules take only at a run.
        let (foot, top) = (self.corners[self.next] as usize, *self.corners.get(self.next + 1).unwrap_or(&NONE));
        let fine =
            self.next + 1 == self.corners.len() || (nav.climbs[foot].contains(&top) && !nav.runs[foot].contains(&top));
        if fine && left < 1.2 {
            input.sprint = false;
            input.walk = true
        }
        // The view swings round to the heading; the feet wait while it is far off, and go slower while it
        // is a little off.
        let was = facing;
        let off = (input.yaw - was + std::f64::consts::PI).rem_euclid(std::f64::consts::TAU) - std::f64::consts::PI;
        let yaw = was + jmax(-TURN_RATE * TICK, jmin(TURN_RATE * TICK, off));
        let still = off - (yaw - was);
        input.yaw = yaw;
        if still.abs() > TURN_FIRST {
            input.forward = 0.0
        } else if still.abs() > 0.3 {
            input.sprint = false
        }
        Some(input)
    }
}
