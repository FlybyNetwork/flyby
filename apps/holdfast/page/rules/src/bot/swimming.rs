//! How a bot in the water finds its way back to land.
use super::Shore;
use crate::movement::{float_at, floor_under, ground_at, MoveState, World, RADIUS};
use crate::nav::{Nav, NAV};

/// Ticks between a swimmer's choices of the place it makes for.
pub(super) const SHORE_AGAIN: u32 = 32;
/// A body steering out that has not moved this far in `SHORE_GIVE_UP` seconds gives up the shore it makes
/// for.
pub(super) const SHORE_STILL: f64 = 0.5;
pub(super) const SHORE_GIVE_UP: f64 = 3.0;
/// The most links of the nav walked up from the top of a way out to where it lands.
const SHORE_CLIMB: usize = 64;
/// The most feet a swimmer looks at, nearest first, for one it has a way in to and a way to through the
/// water, and how far apart they are.
const SHORE_TRIES: usize = 64;
const SHORE_APART: f64 = 1.5;
/// How many 0.15 m steps out from a shore's foot are looked down for the water.
const SHORE_PROBES: usize = 48;
/// Either side of a way in, how far its edges are looked down too: a body's width and a little.
const SHORE_LANE: f64 = 0.35;
/// How far out from the foot, along the way in, a swimmer lines up before it goes in.
const SHORE_LINE: f64 = 2.0;
/// How far off the way in's line a swimmer may be and still go straight up it.
const SHORE_LANE_OFF: f64 = 0.4;
/// The cells, and the most of them across, of the grid a swimmer finds its way round a hull or a pier by.
const SWIM_CELL: f64 = 0.5;
const SWIM_CELLS: usize = 200;
/// How far round the straight line from a swimmer to where it lines up its way is looked for.
const SWIM_PAD: f64 = 10.0;

/// Whether a body at `me` is out: on the ground out of the water, on a place of the nav it can plan from.
pub(super) fn landed_at(w: &World, nav: &Nav, me: &MoveState) -> bool {
    me.grounded
        && w.sea.is_some_and(|sea| me.y >= sea)
        && nav.at(me.x, me.y, me.z).is_some_and(|q| (nav.places[q as usize].y - me.y).abs() < nav.rules.step)
}

impl Shore {
    /// The point a body at `me` heads for.
    pub(super) fn toward(&mut self, w: &World, me: [f64; 2]) -> [f64; 2] {
        let (f, o) = (self.foot, self.out);
        if o == [0.0; 2] || self.risen {
            return [self.land[0], self.land[2]];
        }
        let along = |p: [f64; 2]| (p[0] - f[0]) * o[0] + (p[1] - f[2]) * o[1];
        let (at, off, top) =
            (along(me), (me[1] - f[2]) * o[0] - (me[0] - f[0]) * o[1], along([self.rise[0], self.rise[2]]));
        if at > top - 0.5 && at < SHORE_LINE + 1.0 && off.abs() < SHORE_LANE_OFF {
            if at < top + 0.5 {
                self.risen = true;
                return [self.land[0], self.land[2]];
            }
            let k = (at - 1.0).max(top);
            return [f[0] + o[0] * k, f[2] + o[1] * k];
        }
        if self.via.is_some_and(|v| (v[0] - me[0]).hypot(v[1] - me[1]) < 0.75) {
            self.via = swim_way(w, me, self.line)
        }
        self.via.unwrap_or(self.line)
    }
}

/// Whether a swimmer's body standing at (x, z) at the float line would meet anything it cannot step up
/// onto: a box, or land, over a step above its feet.
fn swim_blocked(w: &World, x: f64, z: f64) -> bool {
    let (float, r) = (float_at(w), RADIUS + 0.1);
    let (low, high) = (float + NAV.step, float + NAV.headroom);
    ground_at(w, x, z) > low
        || w.near(x - r, x + r, z - r, z + r).map(|i| w.body(i)).any(|b| {
            x > b.min[0] - r
                && x < b.max[0] + r
                && z > b.min[2] - r
                && z < b.max[2] + r
                && b.max[1] > low
                && b.min[1] < high
        })
}

/// Whether a swimmer can swim straight from `a` to `b`; what is within reach of `a`, which it may be
/// pressed against, does not count.
fn swim_clear(w: &World, a: [f64; 2], b: [f64; 2]) -> bool {
    let d = (b[0] - a[0]).hypot(b[1] - a[1]);
    let n = (d / 0.25).ceil() as usize;
    (1..=n)
        .map(|k| k as f64 / n as f64)
        .filter(|t| t * d > 0.45)
        .all(|t| !swim_blocked(w, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
}

/// The point a swimmer at `from` swims at to reach `to` round what stands between: none when the way is
/// straight, or when no way is found on a grid round the two.
fn swim_way(w: &World, from: [f64; 2], to: [f64; 2]) -> Option<[f64; 2]> {
    if swim_clear(w, from, to) {
        return None;
    }
    let x0 = from[0].min(to[0]) - SWIM_PAD;
    let z0 = from[1].min(to[1]) - SWIM_PAD;
    let nx = ((from[0].max(to[0]) + SWIM_PAD - x0) / SWIM_CELL).ceil() as usize;
    let nz = ((from[1].max(to[1]) + SWIM_PAD - z0) / SWIM_CELL).ceil() as usize;
    if nx > SWIM_CELLS || nz > SWIM_CELLS {
        return None;
    }
    let cell = |p: [f64; 2]| {
        (((p[0] - x0) / SWIM_CELL) as usize).min(nx - 1) + (((p[1] - z0) / SWIM_CELL) as usize).min(nz - 1) * nx
    };
    let centre = |c: usize| [x0 + ((c % nx) as f64 + 0.5) * SWIM_CELL, z0 + ((c / nx) as f64 + 0.5) * SWIM_CELL];
    let (start, goal) = (cell(from), cell(to));
    // 0 not yet looked at, 1 open, 2 blocked; from where each open cell was first reached.
    let mut state = vec![0u8; nx * nz];
    let mut prev = vec![u32::MAX; nx * nz];
    let open = |state: &mut Vec<u8>, c: usize| {
        if state[c] == 0 {
            let p = centre(c);
            state[c] = if c == goal || (p[0] - from[0]).hypot(p[1] - from[1]) < 0.75 || !swim_blocked(w, p[0], p[1]) {
                1
            } else {
                2
            }
        }
        state[c] == 1
    };
    let mut queue = std::collections::VecDeque::from([start]);
    prev[start] = start as u32;
    state[start] = 1;
    while let Some(c) = queue.pop_front() {
        if c == goal {
            break;
        }
        let (cx, cz) = ((c % nx) as isize, (c / nx) as isize);
        for (dx, dz) in [(1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)] {
            let (x, z) = (cx + dx, cz + dz);
            if x < 0 || z < 0 || x >= nx as isize || z >= nz as isize {
                continue;
            }
            let q = x as usize + z as usize * nx;
            if prev[q] != u32::MAX || !open(&mut state, q) {
                continue;
            }
            // A corner is cut only where both sides of it are open.
            if dx != 0
                && dz != 0
                && !(open(&mut state, (cx + dx) as usize + cz as usize * nx)
                    && open(&mut state, cx as usize + (cz + dz) as usize * nx))
            {
                continue;
            }
            prev[q] = c as u32;
            queue.push_back(q);
        }
    }
    if prev[goal] == u32::MAX {
        return None;
    }
    let mut way = vec![to];
    let mut c = prev[goal] as usize;
    while c != start {
        way.push(centre(c));
        c = prev[c] as usize
    }
    way.into_iter().find(|&p| swim_clear(w, from, p)).or(Some(to))
}

/// Where a swimmer at `me` makes for to step out of the water.
pub(super) fn shore(w: &World, nav: &Nav, me: &MoveState, off: &[[f64; 4]]) -> Option<Shore> {
    let top = w.sea? + nav.rules.step;
    let float = float_at(w);
    // Nearest first, taken off a heap as far as the tries go rather than every place sorted.
    let mut near: std::collections::BinaryHeap<std::cmp::Reverse<(u64, usize)>> = nav
        .places
        .iter()
        .enumerate()
        .filter(|(_, p)| p.y >= float && p.y <= top)
        .map(|(i, p)| std::cmp::Reverse((((p.x - me.x).hypot(p.z - me.z) * 1e6) as u64, i)))
        .collect();
    // A foot is looked at only far enough from every foot looked at already.
    let given_up = |x: f64, z: f64| {
        off.iter().any(|o| {
            let (dx, dz) = (o[2] - o[0], o[3] - o[1]);
            let t = (((x - o[0]) * dx + (z - o[1]) * dz) / (dx * dx + dz * dz).max(1e-9)).clamp(0.0, 1.0);
            (x - o[0] - dx * t).hypot(z - o[1] - dz * t) < SHORE_APART
        })
    };
    let mut feet: Vec<[f64; 2]> = Vec::new();
    let mut first = None;
    while let Some(std::cmp::Reverse((_, i))) = near.pop() {
        if feet.len() >= SHORE_TRIES {
            break;
        }
        let mut at = i;
        while let Some(&down) = nav.links[at]
            .iter()
            .filter(|&&q| nav.places.get(q as usize).is_some_and(|q| q.y >= float && q.y < nav.places[at].y))
            .min_by(|&&a, &&b| nav.places[a as usize].y.total_cmp(&nav.places[b as usize].y))
        {
            at = down as usize
        }
        let p = nav.places[at];
        if feet.iter().any(|f| (f[0] - p.x).hypot(f[1] - p.z) < SHORE_APART) || given_up(p.x, p.z) {
            continue;
        }
        feet.push([p.x, p.z]);
        let found = match way_in(w, nav, [p.x, p.y, p.z], [me.x, me.z]) {
            Some((foot, _)) if given_up(foot[0], foot[2]) => continue,
            f => f,
        }
        .map(|(foot, out)| {
            let line = [foot[0] + out[0] * SHORE_LINE, foot[2] + out[1] * SHORE_LINE];
            let (rise, land) = landing(w, nav, at as u32, foot, out);
            Shore { foot, out, rise, land, line, via: swim_way(w, [me.x, me.z], line), risen: false }
        });
        match found {
            Some(s) if s.via.is_some() || swim_clear(w, [me.x, me.z], s.line) => return Some(s),
            Some(s) => {
                first.get_or_insert(s);
            }
            None => {
                first.get_or_insert(Shore {
                    foot: [p.x, p.y, p.z],
                    out: [0.0; 2],
                    rise: [p.x, p.y, p.z],
                    land: [p.x, p.y, p.z],
                    line: [p.x, p.z],
                    via: None,
                    risen: false,
                });
            }
        }
    }
    first
}

/// The floor of a body standing at (x, z) with its feet no higher than `above`, as movement finds it: the
/// highest of the land and the box tops under its footprint up to there.
fn footing(w: &World, x: f64, z: f64, above: f64) -> Option<f64> {
    let (floor, r) = (floor_under(w, x, z, above), RADIUS);
    let held = w.near(x - r, x + r, z - r, z + r).map(|i| w.body(i)).any(|b| {
        x + r > b.min[0]
            && x - r < b.max[0]
            && z + r > b.min[2]
            && z - r < b.max[2]
            && b.max[1] > above
            && b.min[1] < floor + NAV.headroom
    });
    (!held).then_some(floor)
}

/// Going up from a shore's foot (by nav place `place`) against its way out `o`, up what is under it a step
/// at most at a time (steps finer than the nav's grid have places only here and there).
fn landing(w: &World, nav: &Nav, place: u32, foot: [f64; 3], o: [f64; 2]) -> ([f64; 3], [f64; 3]) {
    let (mut best, mut last, mut at) = (foot, foot[1], place);
    for k in 1..=2 * SHORE_PROBES {
        let (x, z) = (foot[0] - o[0] * 0.15 * k as f64, foot[2] - o[1] * 0.15 * k as f64);
        let Some(y) = footing(w, x, z, last + nav.rules.step + 0.05) else {
            break;
        };
        if y > last + nav.rules.step || y < last - 0.05 {
            break;
        }
        last = y;
        if let Some(q) = nav
            .at(x, y, z)
            .filter(|&q| (nav.places[q as usize].y - y).abs() < 0.1 && nav.places[q as usize].y > best[1])
        {
            let p = nav.places[q as usize];
            (best, at) = ([p.x, p.y, p.z], q);
        }
    }
    let (mut land, mut i) = (best, at);
    for _ in 0..SHORE_CLIMB {
        let y = nav.places[i as usize].y;
        let up = nav.links[i as usize]
            .iter()
            .copied()
            .filter(|&q| nav.places.get(q as usize).is_some_and(|p| p.y > y && p.y <= y + nav.rules.step))
            .max_by(|&a, &b| nav.places[a as usize].y.total_cmp(&nav.places[b as usize].y));
        let Some(q) = up else { break };
        i = q;
        let p = nav.places[q as usize];
        land = [p.x, p.y, p.z];
    }
    (best, land)
}

/// The way out from a shore's foot `p` into the water, along the boxes' own axes, the one most toward a
/// swimmer at `me`.
fn way_in(w: &World, nav: &Nav, p: [f64; 3], me: [f64; 2]) -> Option<([f64; 3], [f64; 2])> {
    let float = float_at(w);
    let lane = |x: f64, z: f64, d: [f64; 2]| {
        let mut last = p[1];
        for k in 1..=SHORE_PROBES {
            let Some(y) = footing(w, x + d[0] * 0.15 * k as f64, z + d[1] * 0.15 * k as f64, last + 0.05) else {
                return false;
            };
            // Off the edge into the water, it must be able to step back up onto the last.
            if y < float {
                return last - float <= nav.rules.step;
            }
            if y > last + 0.05 || last - y > nav.rules.step {
                return false;
            }
            last = y;
        }
        false
    };
    let (tx, tz) = (me[0] - p[0], me[1] - p[2]);
    let mut dirs = [[1.0, 0.0], [-1.0, 0.0], [0.0, 1.0], [0.0, -1.0]];
    dirs.sort_by(|a, b| (b[0] * tx + b[1] * tz).total_cmp(&(a[0] * tx + a[1] * tz)));
    dirs.into_iter().find_map(|d| {
        let n = [-d[1], d[0]];
        [0.0, 0.25, -0.25, 0.5, -0.5, 0.75, -0.75, 1.0, -1.0]
            .into_iter()
            .map(|s| [p[0] + n[0] * s, p[1], p[2] + n[1] * s])
            .find(|f| [-SHORE_LANE, 0.0, SHORE_LANE].iter().all(|&e| lane(f[0] + n[0] * e, f[2] + n[1] * e, d)))
            .map(|f| (f, d))
    })
}
