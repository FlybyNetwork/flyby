//! What a bot knows of another body: a line of sight through the boxes and over the land, and a notice
//! that builds while the body is in view, so nothing is seen the instant it appears.
use crate::ballistics::blocked_between;
use crate::gait::Gait;
use crate::movement::{posture, MoveState, Stance, World, HEAD_TOP, JOG, RADIUS};
use crate::nav::{Nav, NONE};
use crate::player::eye_point;
use crate::terrain::{surely_below, terrain_height};

#[derive(Clone, Copy, Debug)]
pub struct SenseRules {
    /// Half the view's width, radians, and how far a body can be made out, metres.
    pub half_fov: f64,
    pub far: f64,
    /// Seconds to notice a whole standing body: straight ahead and close, and at the edge of the view or
    /// of sight.
    pub quick: f64,
    pub slow: f64,
    /// Seconds a part-built notice takes to fade, and seconds a body out of view is still believed where
    /// it was.
    pub fade: f64,
    pub forget: f64,
}
pub const SENSE: SenseRules = SenseRules { half_fov: 0.96, far: 350.0, quick: 0.22, slow: 1.6, fade: 1.0, forget: 6.0 };
/// Half a head's width, metres.
const HEAD_HALF: f64 = 0.1;
/// How far apart the land is sampled along a sight line, metres.
const LAND_STEP: f64 = 0.5;
/// Samples of the land checked at once against the highest land under them.
const LAND_RUN: usize = 4;
/// A known body is expected within this of where it was last seen, metres, and noticed this much sooner
/// there. Anywhere else it is as unexpected as a stranger.
const EXPECT: f64 = 4.0;
const EXPECTING: f64 = 3.0;
/// A part-built notice carries on only where the body could have got to since it was last in view: this
/// far, metres, and this much further for each second gone.
const REACH: f64 = 3.0;
const RUN: f64 = 7.0;
/// No notice builds from nothing in less than this, seconds, however quick the looker.
const QUICKEST: f64 = 0.1;
/// Share of the side of the view's hardness that a body moving at a jog or faster takes off.
const POP: f64 = 0.6;

/// Whether nothing stands between two points: no box, no capsule (trunks and thick limbs block a look as
/// they do a bullet), and no land above the line.
pub fn clear(w: &World, a: [f64; 3], b: [f64; 3]) -> bool {
    if blocked_between(w, a, b) {
        return false;
    }
    let Some(t) = &w.terrain else {
        return a[1] >= w.floor && b[1] >= w.floor;
    };
    land_clear(t, a, b)
}
/// Whether the land is under the line from `a` to `b` at the middle of each LAND_STEP, so the shortest
/// line is still looked along.
fn land_clear(t: &crate::terrain::TerrainSpec, a: [f64; 3], b: [f64; 3]) -> bool {
    let n = (((b[0] - a[0]).hypot(b[2] - a[2]) / LAND_STEP).ceil() as usize).max(1);
    let at = |k: usize| {
        let f = (k as f64 + 0.5) / n as f64;
        (a[0] + (b[0] - a[0]) * f, a[2] + (b[2] - a[2]) * f, a[1] + (b[1] - a[1]) * f)
    };
    // A run of samples whose land is surely under the line's lowest is passed whole; the samples move
    // monotonically along the line, so the first and last bound the run.
    (0..n).step_by(LAND_RUN).all(|k0| {
        let k1 = (k0 + LAND_RUN).min(n) - 1;
        let (p, q) = (at(k0), at(k1));
        surely_below(t, p.0.min(q.0), p.0.max(q.0), p.1.min(q.1), p.1.max(q.1), p.2.min(q.2))
            || (k0..=k1).all(|k| {
                let (x, z, y) = at(k);
                terrain_height(t, x, z) < y
            })
    })
}

/// The three points across a body's width at one height an eye looks for: its middle and each side, `half`
/// out.
fn across(eye: [f64; 3], at: [f64; 3], half: f64) -> [[f64; 3]; 3] {
    let (dx, dz) = (at[0] - eye[0], at[2] - eye[2]);
    let far = dx.hypot(dz).max(1e-9);
    [0.0, half, -half].map(|o| [at[0] - dz / far * o, at[1], at[2] + dx / far * o])
}
/// How much of a body's width an eye has a line to at one height, 0 to 1.
fn shows(w: &World, eye: [f64; 3], at: [f64; 3], half: f64) -> f64 {
    across(eye, at, half).iter().filter(|&&p| clear(w, eye, p)).count() as f64 / 3.0
}

/// The heights `exposed` looks at, each with its half width: the head at the eye and at its top, the chest
/// and the shins.
fn parts(w: &World, body: &MoveState, facing: f64, gait: &Gait) -> [([f64; 3], f64); 4] {
    // Such a body is looked for where its shapes are, as it is aimed at (hitbox::aim_point), a climber
    // along the climb.
    let climb = body.traverse.filter(|t| t.followed().is_some());
    if climb.is_some() {
        let yaw = climb.map_or(facing, |t| crate::fmath::fd::atan2(-t.dx, -t.dz));
        let b =
            crate::hitbox::body(&crate::hitbox::BodyPose { gait: *gait, ..crate::hitbox::BodyPose::of(body, yaw) }, w);
        let mid = |i: usize| {
            let c = b.shapes[i].cap;
            [(c.a[0] + c.b[0]) / 2.0, (c.a[1] + c.b[1]) / 2.0, (c.a[2] + c.b[2]) / 2.0]
        };
        let (head, r, shins) = (mid(0), b.shapes[0].cap.r, [mid(9), mid(11)]);
        let top = [head[0], b.shapes[0].cap.a[1].max(b.shapes[0].cap.b[1]) + r - 0.03, head[2]];
        let shins =
            [(shins[0][0] + shins[1][0]) / 2.0, (shins[0][1] + shins[1][1]) / 2.0, (shins[0][2] + shins[1][2]) / 2.0];
        return [(head, HEAD_HALF), (top, HEAD_HALF), (crate::hitbox::chest_centre(&b), RADIUS), (shins, RADIUS)];
    }
    let top = eye_point(body, facing, w);
    let mid = [(body.x + top[0]) / 2.0, (body.z + top[2]) / 2.0];
    [
        (top, HEAD_HALF),
        ([top[0], top[1] + HEAD_TOP - 0.03, top[2]], HEAD_HALF),
        ([mid[0], body.y + posture(body.eye) * 0.6, mid[1]], RADIUS),
        ([body.x, body.y + 0.2, body.z], RADIUS),
    ]
}

/// The share of a body an eye has a line to, 0 to 1: its head (to the top of it), chest and shins, each
/// across its width, so a sliver past a corner is a sliver.
pub fn exposed(w: &World, eye: [f64; 3], body: &MoveState, facing: f64) -> f64 {
    exposed_in(w, eye, body, facing, &Gait::default())
}
/// `exposed` of a body drawn in `gait`.
pub fn exposed_in(w: &World, eye: [f64; 3], body: &MoveState, facing: f64, gait: &Gait) -> f64 {
    let [eye_h, top, chest, shins] = parts(w, body, facing, gait);
    // The head's top is looked for only where the head is not whole at the eye: a whole share is the most
    // it can be.
    let head = shows(w, eye, eye_h.0, eye_h.1);
    let head = if head < 1.0 { head.max(shows(w, eye, top.0, top.1)) } else { head };
    (head + shows(w, eye, chest.0, chest.1) + shows(w, eye, shins.0, shins.1)) / 3.0
}

/// Whether `exposed_in` is above 0, stopping at the first line found.
pub fn shows_any(w: &World, eye: [f64; 3], body: &MoveState, facing: f64, gait: &Gait) -> bool {
    parts(w, body, facing, gait).iter().any(|&(at, half)| across(eye, at, half).iter().any(|&p| clear(w, eye, p)))
}

/// What one bot knows of one body.
#[derive(Clone, Copy, Debug, Default)]
pub struct Seen {
    /// 0 to 1: how far the notice has built; it fades out of view.
    pub notice: f64,
    pub known: bool,
    /// Where it was last known to be, and how long ago.
    pub at: [f64; 3],
    pub age: f64,
    /// Where any of it was last in view, noticed or not, and how long ago: the place the notice belongs
    /// to.
    pub glimpse: [f64; 2],
    pub gone: f64,
}

/// One tick of looking: `eye`, `yaw` and `pitch` are the looker's; `quickness` scales its reactions (1 is
/// the rule's).
pub fn look(
    seen: &mut Seen,
    w: &World,
    eye: [f64; 3],
    yaw: f64,
    pitch: f64,
    body: &MoveState,
    facing: f64,
    gait: &Gait,
    r: &SenseRules,
    quickness: f64,
    dt: f64,
) {
    let to = [body.x - eye[0], body.y + posture(body.eye) * 0.6 - eye[1], body.z - eye[2]];
    let far = (to[0] * to[0] + to[1] * to[1] + to[2] * to[2]).sqrt();
    // Yaw 0 looks along -z; pitch up is positive.
    let ahead = [-yaw.sin() * pitch.cos(), pitch.sin(), -yaw.cos() * pitch.cos()];
    let off = if far > 0.0 {
        ((to[0] * ahead[0] + to[1] * ahead[1] + to[2] * ahead[2]) / far).clamp(-1.0, 1.0).acos()
    } else {
        0.0
    };
    let share = if far < r.far && off < r.half_fov { exposed_in(w, eye, body, facing, gait) } else { 0.0 };
    if share > 0.0 {
        // A low body is harder to pick out, and so is a part of one. By how tall it stands now, not by the
        // stance it is on its way to.
        let size = share * (posture(body.eye) / posture(Stance::Stand.eye())).clamp(0.4, 1.0);
        // Motion catches the eye at the side of the view: a body at a jog or faster is as hard there as
        // one POP nearer the middle.
        let moving = (body.vx.hypot(body.vz) / JOG).min(1.0);
        let hard = (far / r.far).max(off / r.half_fov * (1.0 - POP * moving));
        let time = (r.quick + (r.slow - r.quick) * hard) / (size * quickness);
        // A body that shows somewhere it could not have got to is a new sight: what had built of a notice
        // is dropped.
        if seen.notice > 0.0 && (body.x - seen.glimpse[0]).hypot(body.z - seen.glimpse[1]) > REACH + RUN * seen.gone {
            seen.notice = 0.0
        }
        (seen.glimpse, seen.gone) = ([body.x, body.z], 0.0);
        let expected = seen.known && (body.x - seen.at[0]).hypot(body.z - seen.at[2]) <= EXPECT;
        seen.notice = (seen.notice + (if expected { EXPECTING } else { 1.0 } * dt / time).min(dt / QUICKEST)).min(1.0);
        if seen.notice >= 1.0 {
            (seen.known, seen.at, seen.age) = (true, [body.x, body.y, body.z], 0.0);
            return;
        }
    } else {
        // Out of view the notice fades, from whole as from part: a blink behind a post costs a blink.
        seen.notice = (seen.notice - dt / r.fade).max(0.0);
        seen.gone += dt;
    }
    // Every tick a known body is not seen whole, where it was is older news. Forgotten, it is a stranger
    // again.
    if seen.known {
        seen.age += dt;
        if seen.age >= r.forget {
            (seen.known, seen.at, seen.age) = (false, [0.0; 3], 0.0)
        }
    }
}

/// Somewhere to fight from: a place where a crouched body is hidden from a threat, and where to shoot from
/// there.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Cover {
    pub hide: u32,
    /** The place to fire from: `hide` itself when standing up there is enough. */
    pub peek: u32,
    /** Metres on foot from the start. */
    pub far: f64,
}

/// The nearest cover on foot from `threat` (an eye) within `reach` metres of `from`, or None.
pub fn cover(nav: &Nav, w: &World, from: u32, threat: [f64; 3], reach: f64) -> Option<Cover> {
    cover_where(nav, w, from, threat, reach, |_| true)
}

/// As `cover`, the nearest that `ok` takes: a place it turns down is searched past, not given up at.
pub fn cover_where(
    nav: &Nav,
    w: &World,
    from: u32,
    threat: [f64; 3],
    reach: f64,
    ok: impl Fn(Cover) -> bool,
) -> Option<Cover> {
    let at = |p: u32, h: f64| {
        let p = nav.places[p as usize];
        [p.x, p.y + h, p.z]
    };
    // The whole width of a crouched body, to the top of the head, which is above the eye.
    let hidden = |p: u32| {
        [0.2, posture(Stance::Crouch.eye()) * 0.6, Stance::Crouch.eye() + HEAD_TOP]
            .iter()
            .all(|&h| shows(w, threat, at(p, h), RADIUS) == 0.0)
    };
    let sees = |p: u32| clear(w, at(p, Stance::Stand.eye()), threat);
    // A step aside is one that can be stepped back from: not a drop off an edge.
    let aside = |p: u32, q: u32| q != NONE && nav.links[q as usize].contains(&p) && sees(q);
    nav.nearest(from, reach, |p, far| {
        if !hidden(p) {
            return None;
        }
        if sees(p) && ok(Cover { hide: p, peek: p, far }) {
            return Some(Cover { hide: p, peek: p, far });
        }
        nav.links[p as usize].iter().find(|&&q| aside(p, q) && ok(Cover { hide: p, peek: q, far })).map(|&q| Cover {
            hide: p,
            peek: q,
            far,
        })
    })
}

#[cfg(test)]
mod land_tests {
    use super::*;
    use crate::terrain::{test_hills, Grid};

    #[test]
    fn a_line_over_the_land_is_judged_as_by_every_sample() {
        // Rolling ground over the hills patch and well past it, with lines from below it to above it.
        let (n, cell) = (120, 3.0);
        let h = (0..n * n)
            .map(|k| {
                let (i, j) = ((k % n) as f64, (k / n) as f64);
                6.0 * (i * 0.21).sin() * (j * 0.17).cos() + (i * 1.3 + j).sin()
            })
            .collect();
        let t = crate::terrain::TerrainSpec { grid: Some(Grid::new(-60.0, -150.0, cell, n, n, h)), ..test_hills() };
        let mut r = crate::rng::Rng::new(7);
        let mut p = || [-80.0 + r.next() * 400.0, -8.0 + r.next() * 24.0, -170.0 + r.next() * 380.0];
        let (mut seen, mut hidden) = (0, 0);
        for _ in 0..20000 {
            let (a, b) = (p(), p());
            let k = (((b[0] - a[0]).hypot(b[2] - a[2]) / LAND_STEP).ceil() as usize).max(1);
            let every = (0..k).all(|i| {
                let f = (i as f64 + 0.5) / k as f64;
                terrain_height(&t, a[0] + (b[0] - a[0]) * f, a[2] + (b[2] - a[2]) * f) < a[1] + (b[1] - a[1]) * f
            });
            assert_eq!(land_clear(&t, a, b), every, "{a:?} to {b:?}");
            if every {
                seen += 1
            } else {
                hidden += 1
            }
        }
        assert!(seen > 1000 && hidden > 1000, "both answers tried: {seen} clear, {hidden} not");
    }

    #[test]
    fn a_short_line_into_the_next_block_sees_its_lone_peak() {
        // Flat at 0 past the hills patch but one 5 m node, alone in its 2x2-cell block; a 1.3 m line at 1
        // m starts in the block before and ends where the peak's slope is above it.
        for along_z in [false, true] {
            let mut h = vec![0.0; 9 * 9];
            h[if along_z { 5 * 9 + 1 } else { 9 + 5 }] = 5.0;
            let t = crate::terrain::TerrainSpec { grid: Some(Grid::new(1000.0, 1000.0, 1.0, 9, 9, h)), ..test_hills() };
            let at = |u: f64| {
                if along_z {
                    [1001.5, 1.0, u]
                } else {
                    [u, 1.0, 1001.5]
                }
            };
            let near_end = at(1004.7);
            assert!(terrain_height(&t, near_end[0], near_end[2]) > 1.0, "the peak's slope rises above the line");
            for (a, b) in [(at(1003.6), at(1004.9)), (at(1004.9), at(1003.6))] {
                assert!(!land_clear(&t, a, b), "{a:?} to {b:?}");
            }
        }
    }
}
