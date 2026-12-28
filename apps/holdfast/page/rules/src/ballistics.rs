//! The first `instant` metres of a shot land in the tick it is fired, so close fights feel like hitscan;
//! past that the bullet flies, falling and slowing.
use crate::fmath::{exp, hypot3, jmax, jmin};
use crate::hitbox::{chest_centre, first_strike, Body, Strike};
use crate::material::{struck, ENTRY, PLATE, RESIST, SKIN};
use crate::movement::{ground_at, Bx, Capsule, World};

/// `power` is what the round can spend passing through cover (material::RESIST): its damage keeps the share
/// it has left.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BulletSpec {
    pub speed: f64,
    pub instant: f64,
    pub drag: f64,
    pub power: f64,
}
/// The gun's round: a door leaves it 70%, a steel skin 40%, and a container stops it.
pub const ROUND: BulletSpec = BulletSpec { speed: 420.0, instant: 50.0, drag: 0.45, power: 100.0 };
pub const BULLET_GRAVITY: f64 = 9.81;
pub const BULLET_LIFE: f64 = 3.0;
const TRACE_EPS: f64 = 1e-12;
const BURIED_DEPTH: f64 = 1.0;
/// How far apart a bullet's step is checked against uneven ground, the most such parts, and the most
/// checks in all (grid lines included) before the step's far end is taken as it is.
pub const GROUND_CHECK: f64 = 2.0;
pub const GROUND_PARTS: f64 = 64.0;
const GROUND_CHECKS: usize = 512;
/// The most boxes or trunks one bullet passes through, so a bullet's cost is bounded.
pub const MAX_PASSES: usize = 4;
/// The least share of its starting power a pass may leave; one that would leave less stops the bullet in
/// the cover.
pub const MIN_KEPT: f64 = 0.05;
/// How far two boxes of one material must overlap each way to be one solid (solid_of); two that only
/// touch, as two containers stacked do, stay two.
pub const OVERLAP: f64 = 1e-6;
/// How far past where a solid's boxes end along a line one of its boxes may begin again and still be the
/// same solid, paying no new entry: a graze past a fit's 2 cm corner crosses up to 16 cm of air.
pub const JOIN: f64 = 0.25;
/// How near the box it has just left (or is still in) a line may enter another of the same material for
/// the two to be one wall, the second paying no entry (seam).
pub const SEAM: f64 = 0.005;
/// The metres of water along its path that take all of a round's damage, falling in a straight line from
/// the surface. The round ends sooner, where what it keeps falls under MIN_KEPT, as in cover.
pub const WATER_STOP: f64 = 1.0;
/// The longest crossing of a box marked hollow that is its corner or edge (a top lip, an upright corner, a
/// bottom edge), where the two sheets meet close together: one entry, not two.
pub const EDGE_CHORD: f64 = 0.3;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Bullet {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub vx: f64,
    pub vy: f64,
    pub vz: f64,
    pub age: f64,
    pub travelled: f64,
    pub fresh: bool,
    pub spec: BulletSpec,
    /// The power left of spec.power, the boxes or trunks passed through so far, and the metres of water
    /// flown through.
    pub left: f64,
    pub passes: usize,
    pub wet: f64,
}
impl Bullet {
    /// The share of its power left after what it has passed through.
    pub fn share(&self) -> f64 {
        if self.spec.power > 0.0 {
            self.left / self.spec.power
        } else {
            1.0
        }
    }
    /// The share of its damage the bullet still carries: its Bullet::share, less what the water it has
    /// flown took.
    pub fn kept(&self) -> f64 {
        self.share() * dry(self.wet)
    }
}
#[cfg(any(feature = "bots", test))]
/// Whether the sea would spend a whole round fired straight from `a` before it reached `b`, drop
/// aside.
pub fn spent_before(w: &World, a: [f64; 3], b: [f64; 3]) -> bool {
    let Some(sea) = w.sea else { return false };
    let (lo, hi) = (jmin(a[1], b[1]), jmax(a[1], b[1]));
    let under = if hi <= sea {
        1.0
    } else if lo >= sea {
        0.0
    } else {
        (sea - lo) / (hi - lo)
    };
    under * hypot3(b[0] - a[0], b[1] - a[1], b[2] - a[2]) >= WATER_STOP * (1.0 - MIN_KEPT)
}

/// The share of a round's damage left after `wet` metres of water: all of it dry, none at WATER_STOP.
pub fn dry(wet: f64) -> f64 {
    jmax(0.0, 1.0 - wet / WATER_STOP)
}
/// One box or trunk a bullet passed through in a tick: where it went in and came out, what it is made of,
/// and the bullet's Bullet::share after it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Pass {
    pub entry: [f64; 3],
    pub exit: [f64; 3],
    pub material: u8,
    pub kept: f64,
}
/// The passes of one tick, in the order the bullet made them.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Passes {
    pub n: usize,
    pub at: [Pass; MAX_PASSES],
    pub from: [f64; 3],
    pub to: [f64; 3],
    pub share: f64,
    pub wet: f64,
    pub water: (f64, f64),
    pub surface: Option<[f64; 3]>,
    pub seconds: f64,
}
impl Passes {
    /// The bullet's metres of water at share `s` of the tick's line.
    pub fn wet_at(&self, s: f64) -> f64 {
        let (lo, hi) = self.water;
        let d = sub(self.to, self.from);
        self.wet + jmax(0.0, jmin(s, hi) - lo) * dot(d, d).sqrt()
    }
}
/// `box_` is the struck box's place in the world's list, -1 for the ground, -3 - k for the world's capsule
/// k (-2 is kept for a player).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Hit {
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub nx: f64,
    pub ny: f64,
    pub nz: f64,
    pub distance: f64,
    pub time: f64,
    pub box_: isize,
}

fn or1(v: f64) -> f64 {
    if v == 0.0 || v.is_nan() {
        1.0
    } else {
        v
    }
}

pub fn shoot(x: f64, y: f64, z: f64, dx: f64, dy: f64, dz: f64, spec: BulletSpec) -> Bullet {
    let l = or1(hypot3(dx, dy, dz));
    Bullet {
        x,
        y,
        z,
        vx: (dx / l) * spec.speed,
        vy: (dy / l) * spec.speed,
        vz: (dz / l) * spec.speed,
        age: 0.0,
        travelled: 0.0,
        fresh: true,
        spec,
        left: spec.power,
        passes: 0,
        wet: 0.0,
    }
}

#[cfg(any(feature = "bots", test))]
/// The first of the world's boxes and capsules the segment a..b enters, visiting only those along it; a
/// box wins a tie. What stops a bullet or a look. A capsule's id is -3 - its place in the world's list.
pub fn trace_world(w: &World, a: [f64; 3], b: [f64; 3]) -> Option<(f64, isize, [f64; 3])> {
    trace_world_skip(w, a, b, &[], false)
}

#[cfg(any(feature = "bots", test))]
/// Whether `trace_world_between` finds anything, stopping at the first box or capsule met rather than the
/// nearest.
pub fn blocked_between(w: &World, a: [f64; 3], b: [f64; 3]) -> bool {
    let one = |i: usize| trace_among(&w.boxes, std::iter::once(i), a, b).is_some();
    w.box_index().any_along(w.boxes.len(), a, b, |i| w.stops_lines(i) && one(i))
        || w.capsule_index().any_along(w.capsules.len(), a, b, |k| {
            let c = &w.capsules[k];
            !c.holds(a) && !c.holds(b) && trace_capsule(c, a, b).is_some()
        })
}

/// Puts `id` in the ascending list `skip`.
fn at_sorted(skip: &mut Vec<isize>, id: isize) {
    if let Err(k) = skip.binary_search(&id) {
        skip.insert(k, id)
    }
}

/// trace_world passing by the boxes and capsules named in ascending `skip` (ids as trace_world gives
/// them), and, given `ends`, any capsule holding `b`.
fn trace_world_skip(w: &World, a: [f64; 3], b: [f64; 3], skip: &[isize], ends: bool) -> Option<(f64, isize, [f64; 3])> {
    let mut best = trace_among(
        &w.boxes,
        w.along(a, b).filter(|&i| w.stops_lines(i) && skip.binary_search(&(i as isize)).is_err()),
        a,
        b,
    );
    if w.capsules.is_empty() {
        return best;
    }
    for k in w.capsules_along(a, b).filter(|&k| skip.binary_search(&(-3 - k as isize)).is_err()) {
        let c = &w.capsules[k];
        if c.holds(a) || (ends && c.holds(b)) {
            continue;
        }
        if let Some((t, n)) = trace_capsule(c, a, b) {
            if best.is_none_or(|h| t < h.0) {
                best = Some((t, -3 - k as isize, n))
            }
        }
    }
    best
}

/// The boxes a line meets, without the capsules: trace_world_boxes passing the body-only boxes, as a
/// bullet does.
pub fn trace_line_boxes(w: &World, a: [f64; 3], b: [f64; 3]) -> Option<(f64, isize, [f64; 3])> {
    trace_among(&w.boxes, w.along(a, b).filter(|&i| w.stops_lines(i)), a, b)
}

fn dot(u: [f64; 3], v: [f64; 3]) -> f64 {
    u[0] * v[0] + u[1] * v[1] + u[2] * v[2]
}
fn sub(u: [f64; 3], v: [f64; 3]) -> [f64; 3] {
    [u[0] - v[0], u[1] - v[1], u[2] - v[2]]
}

/// Where the segment a..b enters the capsule (0..1) and the outward normal there.
pub fn trace_capsule(c: &Capsule, a: [f64; 3], b: [f64; 3]) -> Option<(f64, [f64; 3])> {
    let (d, ba, oa, rr) = (sub(b, a), sub(c.b, c.a), sub(a, c.a), c.r * c.r);
    let (dd, baba, bad, baoa, doa, oaoa) = (dot(d, d), dot(ba, ba), dot(ba, d), dot(ba, oa), dot(d, oa), dot(oa, oa));
    if !(dd > 0.0) {
        return None;
    }
    let along = if baba > 0.0 { jmin(jmax(baoa / baba, 0.0), 1.0) } else { 0.0 };
    let off = [oa[0] - ba[0] * along, oa[1] - ba[1] * along, oa[2] - ba[2] * along];
    if !(dot(off, off) > rr) {
        let l = dd.sqrt();
        return Some((0.0, [-d[0] / l, -d[1] / l, -d[2] / l]));
    }
    let mut best: Option<(f64, [f64; 3])> = None;
    let mut take = |t: f64, centre: [f64; 3]| {
        if t >= 0.0 && t <= 1.0 && best.is_none_or(|h| t < h.0) {
            let p = [a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t];
            best = Some((t, [(p[0] - centre[0]) / c.r, (p[1] - centre[1]) / c.r, (p[2] - centre[2]) / c.r]));
        }
    };
    // The side: within r of the axis line, between the ends (a segment along the axis meets only the
    // ends).
    let qa = baba * dd - bad * bad;
    if qa > 0.0 {
        let (qb, qc) = (baba * doa - baoa * bad, baba * oaoa - baoa * baoa - rr * baba);
        let h = qb * qb - qa * qc;
        if h >= 0.0 {
            let t = (-qb - h.sqrt()) / qa;
            let y = baoa + t * bad;
            if y > 0.0 && y < baba {
                let f = y / baba;
                take(t, [c.a[0] + ba[0] * f, c.a[1] + ba[1] * f, c.a[2] + ba[2] * f])
            }
        }
    }
    // The ends: a sphere at each.
    for centre in [c.a, c.b] {
        let oc = sub(a, centre);
        let (qb, qc) = (dot(d, oc), dot(oc, oc) - rr);
        let h = qb * qb - dd * qc;
        if h >= 0.0 {
            take((-qb - h.sqrt()) / dd, centre)
        }
    }
    best
}

/// first_strike for a round leaving the eye `a`, less the bodies it is `fired_out_of`.
pub fn fired_strike(
    bodies: &[Option<Body>],
    skip: Option<usize>,
    w: &World,
    a: [f64; 3],
    b: [f64; 3],
) -> Option<Strike> {
    if !bodies.iter().flatten().any(|body| fired_out_of(body, a, b)) {
        return first_strike(bodies, skip, w, a, b);
    }
    let left: Vec<_> = bodies.iter().map(|body| body.filter(|body| !fired_out_of(body, a, b))).collect();
    first_strike(&left, skip, w, a, b)
}

/// A body's thickness, metres: a round from an eye inside a body with its head or torso still in the line
/// this far on is going through it, not out of it.
const BODY_THICK: f64 = 0.35;

/// Whether a round leaving the eye `a` toward `b` starts inside `body` and is on its way out of it.
pub fn fired_out_of(body: &Body, a: [f64; 3], b: [f64; 3]) -> bool {
    // trace_capsule strikes at 0 where the segment starts inside.
    if !body.shapes.iter().any(|s| trace_capsule(&s.cap, a, b).is_some_and(|h| h.0 == 0.0)) {
        return false;
    }
    let d = sub(b, a);
    // Judged level: from the eye a body's middle is mostly low, so a round pointed down would near one
    // behind.
    let (h, c) = (body.shapes[0].cap.a, chest_centre(body));
    if d[0] * ((h[0] + c[0]) / 2.0 - a[0]) + d[2] * ((h[2] + c[2]) / 2.0 - a[2]) > 0.0 {
        return false;
    }
    // To 2 m: past the far side of any body with a part at the eye.
    let l = dot(d, d).sqrt();
    let on = |m: f64| [a[0] + d[0] * (m / l), a[1] + d[1] * (m / l), a[2] + d[2] * (m / l)];
    !body.shapes[..4].iter().any(|s| trace_capsule(&s.cap, on(BODY_THICK), on(2.0)).is_some())
}

pub(crate) fn trace_among(
    boxes: &[Bx],
    ids: impl Iterator<Item = usize>,
    a: [f64; 3],
    b: [f64; 3],
) -> Option<(f64, isize, [f64; 3])> {
    let mut best: Option<(f64, isize, [f64; 3])> = None;
    for i in ids {
        let bx = &boxes[i];
        let (mut near, mut far, mut axis, mut sign) = (0.0, 1.0, -1isize, 0.0);
        let mut k = 0;
        while k < 3 && near <= far {
            let (d, lo, hi) = (b[k] - a[k], bx.min[k], bx.max[k]);
            if d.abs() < TRACE_EPS {
                if a[k] < lo || a[k] > hi {
                    near = 2.0
                }
                k += 1;
                continue;
            }
            let (t1, t2) = ((lo - a[k]) / d, (hi - a[k]) / d);
            let enter = jmin(t1, t2);
            if enter > near {
                near = enter;
                axis = k as isize;
                sign = if d > 0.0 { -1.0 } else { 1.0 };
            }
            far = jmin(far, jmax(t1, t2));
            k += 1;
        }
        if near <= far && axis >= 0 && best.is_none_or(|b| near < b.0) {
            let mut n = [0.0; 3];
            n[axis as usize] = sign;
            best = Some((near, i as isize, n));
        }
    }
    best
}

/// Where the line from..to, entering box or capsule `id` at `t` (a share of from..to), leaves it, as a
/// share of from..to (past 1 when beyond `to`), and what the thing is made of.
fn exit_of(w: &World, id: isize, from: [f64; 3], to: [f64; 3], t: f64) -> Option<(f64, u8)> {
    let m = struck(w, id)?;
    if !RESIST.get(m as usize).is_some_and(|r| r.is_finite()) {
        return None;
    }
    let d = sub(to, from);
    if id >= 0 {
        let bx = &w.boxes[id as usize];
        let mut far = f64::INFINITY;
        for k in 0..3 {
            if d[k].abs() < TRACE_EPS {
                continue;
            }
            let (t1, t2) = ((bx.min[k] - from[k]) / d[k], (bx.max[k] - from[k]) / d[k]);
            far = jmin(far, jmax(t1, t2));
        }
        return far.is_finite().then_some((far, m));
    }
    // A capsule is traced back from a point beyond its far side, which no chord through it reaches.
    let c = &w.capsules[(-3 - id) as usize];
    let beyond = t
        + (hypot3(c.b[0] - c.a[0], c.b[1] - c.a[1], c.b[2] - c.a[2]) + 2.0 * c.r + 1.0) / or1(hypot3(d[0], d[1], d[2]));
    let at = |s: f64| [from[0] + d[0] * s, from[1] + d[1] * s, from[2] + d[2] * s];
    let (back, _) = trace_capsule(c, at(beyond), at(t))?;
    Some((beyond - (beyond - t) * back, m))
}

/// Where the line from + s (to - from) is inside box `bx`, as shares (lo, hi), if it meets it.
fn span(bx: &Bx, from: [f64; 3], d: [f64; 3]) -> Option<(f64, f64)> {
    let (mut lo, mut hi) = (f64::NEG_INFINITY, f64::INFINITY);
    for k in 0..3 {
        if d[k].abs() < TRACE_EPS {
            if from[k] < bx.min[k] || from[k] > bx.max[k] {
                return None;
            }
            continue;
        }
        let (t1, t2) = ((bx.min[k] - from[k]) / d[k], (bx.max[k] - from[k]) / d[k]);
        lo = jmax(lo, jmin(t1, t2));
        hi = jmin(hi, jmax(t1, t2));
    }
    (lo <= hi && hi.is_finite()).then_some((lo, hi))
}

/// What `crossed` metres through the solid box `id` of material `m` belongs to costs a bullet: its entry
/// and the metres crossed.
fn pass_cost(w: &World, id: isize, m: u8, crossed: f64, thick: f64) -> f64 {
    let (entry, resist, skin) = (ENTRY[m as usize], RESIST[m as usize], SKIN[m as usize]);
    let solid = entry + crossed * resist;
    if skin == 0.0 {
        return solid;
    }
    let shell = 2.0 * entry + jmin(crossed, 2.0 * skin) * resist;
    if id >= 0 && w.is_hollow(id as usize) {
        if crossed < EDGE_CHORD {
            shell - entry
        } else {
            shell
        }
    } else if thick <= PLATE {
        solid
    } else {
        jmax(solid, shell)
    }
}

fn within(b: &Bx, p: [f64; 3], e: f64) -> bool {
    (0..3).all(|k| p[k] >= b.min[k] - e && p[k] <= b.max[k] + e)
}

/// Whether box `id` an unmarked box of `m` with a skin, entered at `t`, is a wall the round paid on an
/// earlier tick (wall_of reaches past a tick's end).
fn continues(w: &World, id: usize, m: u8, from: [f64; 3], to: [f64; 3], t: f64, cont: &[usize]) -> bool {
    let d = sub(to, from);
    let p = [from[0] + d[0] * t, from[1] + d[1] * t, from[2] + d[2] * t];
    w.near_lines(p[0] - SEAM, p[0] + SEAM, p[2] - SEAM, p[2] + SEAM).any(|j| {
        let bj = &w.boxes[j];
        j != id
            && w.stops_lines(j)
            && w.materials.get(j) == Some(&m)
            && !w.is_hollow(j)
            && within(bj, p, SEAM)
            && (cont.contains(&j) || (within(bj, from, SEAM) && span(bj, from, d).is_some_and(|(lo, _)| lo <= 0.0)))
    })
}

/// The wall that the solid `wall` of unmarked material `m` with a skin (steel, boards), which the line
/// leaves at `end`, stands in.
fn wall_of(
    w: &World,
    m: u8,
    from: [f64; 3],
    to: [f64; 3],
    step: f64,
    t: f64,
    mut end: f64,
    fresh: bool,
    wall: &mut Vec<usize>,
    skip: &mut Vec<isize>,
) -> (f64, f64) {
    let d = sub(to, from);
    let at = |s: f64| [from[0] + d[0] * s, from[1] + d[1] * s, from[2] + d[2] * s];
    let mut cost = 0.0;
    loop {
        let reach = end + JOIN / step;
        let mut next: Option<(f64, usize)> = None;
        for j in w.along(at(t), at(reach)) {
            if !w.stops_lines(j)
                || w.materials.get(j) != Some(&m)
                || w.is_hollow(j)
                || wall.contains(&j)
                || skip.binary_search(&(j as isize)).is_ok()
            {
                continue;
            }
            let Some((lo, _)) = span(&w.boxes[j], from, d) else {
                continue;
            };
            if lo < t || lo > reach || !wall.iter().any(|&i| within(&w.boxes[i], at(lo), SEAM)) {
                continue;
            }
            if next.is_none_or(|(l, k)| (lo, j) < (l, k)) {
                next = Some((lo, j))
            }
        }
        let Some((lo, j)) = next else { return (end, cost) };
        let Some((exit, _)) = exit_of(w, j as isize, from, to, lo) else {
            return (end, cost);
        };
        let (out, length, held, thick, members) = solid_of(w, j as isize, m, from, to, step, lo, exit, fresh, skip);
        at_sorted(skip, j as isize);
        if !held {
            cost +=
                pass_cost(w, j as isize, m, jmax(0.0, length - jmax(0.0, end - lo)) * step, thick) - ENTRY[m as usize]
        }
        end = jmax(end, out);
        wall.extend(members);
    }
}

/// How thick the solid of boxes `ids` is.
pub fn thickness(w: &World, ids: &[usize]) -> f64 {
    let bs = || ids.iter().map(|&i| &w.boxes[i]);
    let least = (0..3)
        .map(|k| {
            bs().map(|b| b.max[k]).fold(f64::NEG_INFINITY, jmax) - bs().map(|b| b.min[k]).fold(f64::INFINITY, jmin)
        })
        .fold(f64::INFINITY, jmin);
    if ids.len() < 2 {
        return least;
    }
    let c = |b: &Bx| [(b.min[0] + b.max[0]) / 2.0, (b.min[2] + b.max[2]) / 2.0];
    // The centres' principal direction across the ground, from their spread.
    let n = ids.len() as f64;
    let m = bs().fold([0.0, 0.0], |s, b| [s[0] + c(b)[0] / n, s[1] + c(b)[1] / n]);
    let (sxx, sxz, szz) = bs().fold((0.0, 0.0, 0.0), |s, b| {
        let (x, z) = (c(b)[0] - m[0], c(b)[1] - m[1]);
        (s.0 + x * x, s.1 + x * z, s.2 + z * z)
    });
    let big = (sxx + szz) / 2.0 + (((sxx - szz) / 2.0) * ((sxx - szz) / 2.0) + sxz * sxz).sqrt();
    let (ux, uz) = if sxx >= szz { (big - szz, sxz) } else { (sxz, big - sxx) };
    let l = (ux * ux + uz * uz).sqrt();
    if !(l > 0.0) {
        return least;
    }
    let (nx, nz) = (-uz / l, ux / l);
    let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
    for bb in bs() {
        let (p, r) = (
            c(bb)[0] * nx + c(bb)[1] * nz,
            (bb.max[0] - bb.min[0]) / 2.0 * nx.abs() + (bb.max[2] - bb.min[2]) / 2.0 * nz.abs(),
        );
        lo = jmin(lo, p - r);
        hi = jmax(hi, p + r);
    }
    jmin(least, hi - lo)
}

/// The solid that box `id` of material `m`, entered at `t` (a share of from..to), belongs to.
fn solid_of(
    w: &World,
    id: isize,
    m: u8,
    from: [f64; 3],
    to: [f64; 3],
    step: f64,
    t: f64,
    exit: f64,
    fresh: bool,
    skip: &mut Vec<isize>,
) -> (f64, f64, bool, f64, Vec<usize>) {
    let d = sub(to, from);
    let at = |s: f64| [from[0] + d[0] * s, from[1] + d[1] * s, from[2] + d[2] * s];
    // Only a piece's own boxes, standing in its plain solid (a body-only box of the material), are one
    // solid: walls meeting at a corner are two, with air between their faces.
    let inner = |i: usize| {
        let b = &w.boxes[i];
        let c = [(b.min[0] + b.max[0]) / 2.0, (b.min[1] + b.max[1]) / 2.0, (b.min[2] + b.max[2]) / 2.0];
        w.near_lines(c[0], c[0], c[2], c[2]).any(|j| {
            !w.stops_lines(j)
                && w.materials.get(j) == Some(&m)
                && (0..3).all(|k| w.boxes[j].min[k] <= c[k] && c[k] <= w.boxes[j].max[k])
        })
    };
    let me = id as usize;
    if !inner(me) {
        return (exit, exit - t, false, thickness(w, &[me]), vec![me]);
    }
    let overlap = |a: usize, b: usize| {
        (0..3)
            .all(|k| jmin(w.boxes[a].max[k], w.boxes[b].max[k]) - jmax(w.boxes[a].min[k], w.boxes[b].min[k]) > OVERLAP)
    };
    let join = JOIN / step;
    // A tick that ended in the air between a solid's boxes left the line within JOIN past one it was in; a
    // round just fired has paid for nothing behind it.
    let back = if fresh { 0.0 } else { join };
    // The boxes of the material the line meets, each with its span, gathered once (a turned piece has
    // hundreds of cells).
    let gather = |reach: f64| -> Vec<(f64, f64, usize)> {
        let mut c: Vec<(f64, f64, usize)> = w
            .along(at(-back), at(reach))
            .filter(|&i| {
                i != me
                    && w.stops_lines(i)
                    && w.materials.get(i) == Some(&m)
                    && skip.binary_search(&(i as isize)).is_err()
            })
            .filter_map(|i| {
                span(&w.boxes[i], from, d).filter(|&(lo, hi)| hi > -back && lo <= reach).map(|(lo, hi)| (lo, hi, i))
            })
            .collect();
        c.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.2.cmp(&b.2)));
        c
    };
    let mut reach = jmax(exit, 1.0) + join;
    let mut cands = gather(reach);
    let mut members: Vec<usize> = Vec::new();
    let mut started = f64::NEG_INFINITY;
    for &(lo, hi, i) in &cands {
        if lo <= 0.0 && inner(i) {
            members.push(i);
            started = jmax(started, hi)
        }
    }
    let held = t <= started + join && members.iter().any(|&i| overlap(i, me));
    if !held {
        members.clear()
    }
    members.push(me);
    let (mut end, mut length) = (if held { jmax(started, exit) } else { exit }, exit - t);
    loop {
        if end + join > reach {
            reach = end + join + 1.0;
            cands = gather(reach);
        }
        let mut grew = false;
        for &(lo, hi, j) in &cands {
            if lo <= 0.0 || members.contains(&j) {
                continue;
            }
            if lo > end + join {
                break;
            }
            if !members.iter().rev().any(|&i| overlap(i, j)) || !inner(j) {
                continue;
            }
            length += jmax(0.0, hi - jmax(lo, end));
            end = jmax(end, hi);
            members.push(j);
            grew = true;
        }
        if !grew && end + join <= reach {
            break;
        }
    }
    skip.extend(members.iter().filter(|&&i| i != me).map(|&i| i as isize));
    skip.sort_unstable();
    let thick = thickness(w, &members);
    (end, length, held, thick, members)
}

#[cfg(test)]
/// Moves a bullet on one tick; returns what it struck. A bullet that struck or ran out has `age` past
/// BULLET_LIFE.
pub fn advance(b: &mut Bullet, dt: f64, w: &World) -> Option<Hit> {
    advance_through(b, dt, w, &mut Passes::default())
}

/// advance, also giving in `passes` what the bullet passed through on the tick.
pub fn advance_through(b: &mut Bullet, dt: f64, w: &World, passes: &mut Passes) -> Option<Hit> {
    *passes = Passes {
        from: [b.x, b.y, b.z],
        to: [b.x, b.y, b.z],
        share: b.share(),
        wet: b.wet,
        water: (1.0, 0.0),
        ..Passes::default()
    };
    if b.age > BULLET_LIFE {
        return None;
    }
    let speed = hypot3(b.vx, b.vy, b.vz);
    let (mut step, mut seconds);
    let fired = b.fresh;
    if b.fresh {
        step = b.spec.instant;
        seconds = 0.0;
        b.fresh = false;
    } else {
        b.vy -= BULLET_GRAVITY * dt;
        let keep = exp(-b.spec.drag * dt);
        b.vx *= keep;
        b.vy *= keep;
        b.vz *= keep;
        step = hypot3(b.vx, b.vy, b.vz) * dt;
        seconds = dt;
    }
    let h = hypot3(b.vx, b.vy, b.vz);
    let now = if h == 0.0 || h.is_nan() { or1(speed) } else { h };
    let from = [b.x, b.y, b.z];
    let mut to = [b.x + (b.vx / now) * step, b.y + (b.vy / now) * step, b.z + (b.vz / now) * step];
    // The share of the line under the water, and where it crosses the surface; the line is cut where the
    // water spends it.
    let (mut lo, mut hi, mut crossing, mut drowned) = (1.0, 0.0, None, false);
    if let Some(sea) = w.sea {
        let (ya, yb) = (from[1], to[1]);
        if ya < sea && yb < sea {
            (lo, hi) = (0.0, 1.0)
        } else if ya < sea {
            (lo, hi) = (0.0, (sea - ya) / (yb - ya));
            crossing = Some(hi)
        } else if yb < sea {
            (lo, hi) = ((sea - ya) / (yb - ya), 1.0);
            crossing = Some(lo)
        }
        // Spent where Bullet::kept would fall under MIN_KEPT: no hit carries less.
        let room = jmax(0.0, WATER_STOP * (1.0 - MIN_KEPT / b.share()) - b.wet);
        if lo < hi && step > 0.0 && (hi - lo) * step >= room {
            let cut = lo + room / step;
            to = [
                from[0] + (to[0] - from[0]) * cut,
                from[1] + (to[1] - from[1]) * cut,
                from[2] + (to[2] - from[2]) * cut,
            ];
            (step, seconds, lo, hi, drowned) = (step * cut, seconds * cut, lo / cut, 1.0, true);
            crossing = crossing.map(|c| c / cut).filter(|&c| c <= 1.0);
        }
    }
    passes.to = to;
    passes.water = (lo, hi);
    passes.seconds = seconds;
    let mut ground: Option<f64> = None;
    // Uneven ground is checked along the step, so a crest between its ends stops the bullet.
    let parts =
        if w.terrain.is_some() && step > GROUND_CHECK { jmin((step / GROUND_CHECK).ceil(), GROUND_PARTS) } else { 1.0 };
    let mut lines = [(0.0, parts), (0.0, 0.0), (0.0, 0.0), (0.0, 0.0)];
    if let Some(g) = w.terrain.as_ref().and_then(|t| t.grid.as_ref()) {
        let (x, z, dx, dz) = (
            (from[0] - g.min_x) / g.cell,
            (from[2] - g.min_z) / g.cell,
            (to[0] - from[0]) / g.cell,
            (to[2] - from[2]) / g.cell,
        );
        lines[1] = (x, dx);
        lines[2] = (z, dz);
        lines[3] = (x + z, dx + dz);
    }
    let (mut t0, mut above) = (0.0, from[1] - ground_at(w, from[0], from[2]));
    for check in 1..=GROUND_CHECKS {
        let mut t1 = 1.0;
        // The last check allowed is the step's far end, so nothing of the step goes unchecked.
        for &(s, ds) in if check < GROUND_CHECKS { &lines[..] } else { &lines[..0] } {
            let at = s + ds * t0;
            let mut next = if ds > 0.0 { at.floor() + 1.0 } else { at.ceil() - 1.0 };
            if (next - s) / ds <= t0 {
                next += if ds > 0.0 { 1.0 } else { -1.0 }
            }
            let t = (next - s) / ds;
            if t > t0 && t < t1 {
                t1 = t
            }
        }
        let below = from[1] + (to[1] - from[1]) * t1
            - ground_at(w, from[0] + (to[0] - from[0]) * t1, from[2] + (to[2] - from[2]) * t1);
        // On the ground counts as above it: a check that lands exactly on the surface must not hide the
        // crossing.
        if below < 0.0 && above >= 0.0 {
            ground = Some(t0 + (t1 - t0) * above / (above - below));
            break;
        }
        if t1 >= 1.0 {
            break;
        }
        t0 = t1;
        above = below;
    }
    let (mut skip, mut cont): (Vec<isize>, Vec<usize>) = (Vec::new(), Vec::new());
    // Each pass made: what it entered, and the bullet's power and speed before it.
    let mut made = [((0.0, 0isize, [0.0; 3]), 0.0, [0.0; 3]); MAX_PASSES];
    let mut hit = loop {
        let hit = trace_world_skip(w, from, to, &skip, false);
        // The ground first, a box winning a tie.
        if let Some(g) = ground {
            if hit.is_none_or(|h| g < h.0) {
                break Some((g, -1, [0.0, 1.0, 0.0]));
            }
        }
        let Some((t, id, n)) = hit else { break None };
        let Some((exit, m)) = exit_of(w, id, from, to, t) else {
            break hit;
        };
        let (exit, length, held, thick, members) = if id >= 0 {
            solid_of(w, id, m, from, to, step, t, exit, fired, &mut skip)
        } else {
            (exit, exit - t, false, (exit - t) * step, Vec::new())
        };
        let skinned = id >= 0 && SKIN[m as usize] > 0.0 && !w.is_hollow(id as usize);
        // A held solid was paid on an earlier tick; a box touching its far side continues that wall.
        if held {
            if skinned {
                cont.extend(members)
            }
            at_sorted(&mut skip, id);
            continue;
        }
        if skinned && !fired && b.passes > 0 && continues(w, id as usize, m, from, to, t, &cont) {
            cont.extend(members);
            at_sorted(&mut skip, id);
            continue;
        }
        if b.passes >= MAX_PASSES {
            break hit;
        }
        let (mut exit, mut cost) = (exit, pass_cost(w, id, m, length * step, thick));
        if skinned {
            let mut wall = members;
            let (end, more) = wall_of(w, m, from, to, step, t, exit, fired, &mut wall, &mut skip);
            (exit, cost) = (end, cost + more);
        }
        if !(b.left - cost >= MIN_KEPT * b.spec.power) || ground.is_some_and(|g| g < exit) {
            break hit;
        }
        made[passes.n] = ((t, id, n), b.left, [b.vx, b.vy, b.vz]);
        let keep = (b.left - cost) / b.left;
        b.left -= cost;
        b.vx *= keep;
        b.vy *= keep;
        b.vz *= keep;
        let at = |s: f64| {
            [from[0] + (to[0] - from[0]) * s, from[1] + (to[1] - from[1]) * s, from[2] + (to[2] - from[2]) * s]
        };
        at_sorted(&mut skip, id);
        passes.at[passes.n] = Pass { entry: at(t), exit: at(exit), material: m, kept: b.share() };
        passes.n += 1;
        b.passes += 1;
    };
    // A pass on the tick leaves the round less to lose to the water.
    if lo < hi && step > 0.0 && passes.n > 0 {
        let end = hit.map_or(1.0, |h| h.0);
        let wet = |s: f64| passes.wet + jmax(0.0, jmin(s, hi) - lo) * step;
        let under = (1..=passes.n).find_map(|j| {
            let (a, z) = (made[j - 1].0 .0, if j < passes.n { made[j].0 .0 } else { end });
            let most = WATER_STOP * (1.0 - MIN_KEPT / passes.at[j - 1].kept);
            if wet(a) > most {
                Some((j - 1, a, true))
            } else if wet(z) > most {
                Some((j, lo + (most - passes.wet) / step, false))
            } else {
                None
            }
        });
        if let Some((k, cut, stopped)) = under.filter(|u| u.1 < end) {
            let k = if stopped { k } else { (k..passes.n).find(|&i| made[i].0 .0 >= cut).unwrap_or(passes.n) };
            if k < passes.n {
                let (_, left, v) = made[k];
                (b.left, b.vx, b.vy, b.vz, b.passes, passes.n) = (left, v[0], v[1], v[2], b.passes - (passes.n - k), k);
            }
            if stopped {
                hit = Some(made[k].0)
            } else {
                to = [
                    from[0] + (to[0] - from[0]) * cut,
                    from[1] + (to[1] - from[1]) * cut,
                    from[2] + (to[2] - from[2]) * cut,
                ];
                (step, seconds, lo, hi, drowned, hit) = (step * cut, seconds * cut, lo / cut, 1.0, true, None);
                crossing = crossing.map(|c| c / cut).filter(|&c| c <= 1.0);
                (passes.to, passes.water, passes.seconds) = (to, (lo, hi), seconds);
            }
        }
    }
    let end = hit.map_or(1.0, |h| h.0);
    let at =
        |s: f64| [from[0] + (to[0] - from[0]) * s, from[1] + (to[1] - from[1]) * s, from[2] + (to[2] - from[2]) * s];
    passes.surface = crossing.filter(|&c| c <= end).map(at);
    b.wet = if drowned && hit.is_none() { WATER_STOP } else { passes.wet_at(end) };
    if let Some((t, bx, n)) = hit {
        let done = t * step;
        let out = Hit {
            x: from[0] + (to[0] - from[0]) * t,
            y: from[1] + (to[1] - from[1]) * t,
            z: from[2] + (to[2] - from[2]) * t,
            nx: n[0],
            ny: n[1],
            nz: n[2],
            distance: b.travelled + done,
            time: b.age + seconds * t,
            box_: bx,
        };
        b.age = BULLET_LIFE + 1.0;
        return Some(out);
    }
    b.x = to[0];
    b.y = to[1];
    b.z = to[2];
    b.travelled += step;
    b.age += seconds;
    if drowned || b.age > BULLET_LIFE || b.y < ground_at(w, b.x, b.z) - BURIED_DEPTH {
        b.age = BULLET_LIFE + 1.0
    }
    None
}

/// x, y, z, vx, vy, vz, age, travelled, fresh, speed, instant, drag, power, left, passes, wet.
pub const BULLET_LEN: usize = 16;
/// Blocks of zeros would be live bullets at the origin: a cleared block is spent (its age past
/// BULLET_LIFE), as a bullet that struck or ran out is.
pub fn clear_bullets(a: &mut [f64]) {
    a.fill(0.0);
    for b in a.chunks_mut(BULLET_LEN) {
        b[6] = BULLET_LIFE + 1.0
    }
}
pub fn load_bullet(a: &[f64]) -> Bullet {
    Bullet {
        x: a[0],
        y: a[1],
        z: a[2],
        vx: a[3],
        vy: a[4],
        vz: a[5],
        age: a[6],
        travelled: a[7],
        fresh: a[8] != 0.0,
        spec: BulletSpec { speed: a[9], instant: a[10], drag: a[11], power: a[12] },
        left: a[13],
        passes: a[14] as usize,
        wet: a[15],
    }
}
pub fn store_bullet(b: &Bullet, a: &mut [f64]) {
    a[..BULLET_LEN].copy_from_slice(&[
        b.x,
        b.y,
        b.z,
        b.vx,
        b.vy,
        b.vz,
        b.age,
        b.travelled,
        if b.fresh { 1.0 } else { 0.0 },
        b.spec.speed,
        b.spec.instant,
        b.spec.drag,
        b.spec.power,
        b.left,
        b.passes as f64,
        b.wet,
    ]);
}
