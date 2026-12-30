//! How a bot walks: its ways over the map, its steps in a fight, and how it hunts.
use super::character::Temper;
use super::cover::{hidden_at, COVER};
use super::{Bot, BotRules, Phase};
use crate::aim::toward;
use crate::input::PlayerInput;
use crate::movement::{ground_at, MoveState, Stance, World, TICK};
use crate::nav::{Nav, Walk};
use crate::player::wrap_yaw;
use crate::terrain::terrain_height;

/// Metres ahead a walk home looks for ground it knows.
pub(super) const HOME_AHEAD: f64 = 1.5;
/// An aggressive bot closes in between bursts from beyond this share of `BotRules::close`, a careful one
/// only from beyond `close` over it.
const PUSH: f64 = 0.8;
/// Seconds a step between bursts may last, and the seconds before the next burst it ends by to come to
/// rest.
const STEP_MOST: f64 = 0.3;
const STEP_REST: f64 = 0.15;
/// Off the view by more than this (radians), a climb or vault is not pressed: the rules take one only near
/// the view's way.
pub(super) const CLIMB_OFF: f64 = 0.9;
/// The steepest rise of the land, rise over run, along the straight line from feet `a` to `b`, sampled a
/// metre apart.
pub(super) fn steepest(w: &World, a: [f64; 3], b: [f64; 3]) -> f64 {
    let Some(t) = &w.terrain else { return 0.0 };
    let n = (b[0] - a[0]).hypot(b[2] - a[2]).ceil().max(1.0);
    let at = |k: f64| {
        let (x, z) = (a[0] + (b[0] - a[0]) * k / n, a[2] + (b[2] - a[2]) * k / n);
        (x, z, terrain_height(t, x, z))
    };
    (1..=n as usize)
        .map(|k| {
            let (p, q) = (at(k as f64 - 1.0), at(k as f64));
            (q.2 - p.2) / (q.0 - p.0).hypot(q.1 - p.1).max(1e-9)
        })
        .fold(0.0, f64::max)
}
/// Whether a body at `me` reaches `d` in a straight walk on the nav, as a run to a hiding spot goes.
pub(super) fn walks_straight(nav: &Nav, me: &MoveState, d: [f64; 3]) -> bool {
    nav.near(me.x, me.y, me.z).zip(nav.near(d[0], d[1], d[2])).is_some_and(|(p, q)| p == q || nav.straight(p, q))
}
/// How far off a bot with no cover to reload in walks from its enemy at a time, metres.
const FLEE: f64 = 20.0;

/// Hunting a body out of view from farther than `HUNT_STRAIGHT` metres, it makes for a point off to its
/// own side of it, `HUNT_WIDE` of the way there and at most `HUNT_OFF` metres.
pub(super) const HUNT_STRAIGHT: f64 = 8.0;
pub(super) const HUNT_WIDE: f64 = 0.5;
pub(super) const HUNT_OFF: f64 = 12.0;
/// The walk to that point is taken only up to `HUNT_LONGER` times and `HUNT_FARTHER` metres longer than
/// the walk to the body's own place.
pub(super) const HUNT_LONGER: f64 = 1.5;
pub(super) const HUNT_FARTHER: f64 = 10.0;

/// Below this, m/s, a body stepping for a spot and getting no nearer is held up (see `step_to`); above it,
/// it is still turning from the way it ran.
const SLIDE: f64 = 1.0;

/// A walk from place `a` to `b` by `salt`; with the view held at a yaw (`held`), one over a climb or vault
/// more than `CLIMB_OFF` off it is found again on foot: the rules read a press along the view.
pub(super) fn plan(nav: &Nav, a: u32, b: u32, salt: u32, held: Option<f64>) -> Option<Walk> {
    let walk = Walk::by(nav, a, b, salt)?;
    match held {
        Some(v) if walk.climb_ways(nav).any(|y| wrap_yaw(y - v).abs() > CLIMB_OFF) => {
            Walk::with(nav, a, b, salt, false)
        }
        _ => Some(walk),
    }
}

/// A spot on the ground `FLEE` metres from `me` on the far side from `at`, or off to one side of that
/// (never back toward it), inside its roam of `home`.
#[allow(clippy::too_many_arguments)]
pub(super) fn away(
    nav: &Nav,
    w: &World,
    me: &MoveState,
    at: [f64; 3],
    home: [f64; 2],
    r: &BotRules,
    salt: u32,
    held: Option<f64>,
) -> Option<[f64; 3]> {
    let from = nav.near(me.x, me.y, me.z)?;
    let way = (me.x - at[0]).atan2(me.z - at[2]);
    let off = |p: &(f64, f64)| (p.0 - home[0]).hypot(p.1 - home[1]);
    let (near, mut wide): (Vec<_>, Vec<_>) = [0.0, 0.7, -0.7, 1.4, -1.4]
        .into_iter()
        .map(|a| (me.x + FLEE * (way + a).sin(), me.z + FLEE * (way + a).cos()))
        .partition(|p| off(p) <= r.roam);
    wide.sort_by(|a, b| off(a).total_cmp(&off(b)));
    let q = [near, wide].into_iter().find_map(|spots| {
        let spots: Vec<u32> = spots.into_iter().filter_map(|(x, z)| nav.at(x, ground_at(w, x, z), z)).collect();
        spots
            .iter()
            .copied()
            .find(|&q| nav.straight(from, q))
            .or_else(|| spots.iter().copied().find(|&q| plan(nav, from, q, salt, held).is_some()))
    })?;
    let p = nav.places[q as usize];
    Some([p.x, p.y, p.z])
}

/// The nearest place within `reach` metres on foot from place `from`, by the nav's open links, that `ok`
/// takes.
pub(super) fn nearest_place(nav: &Nav, from: u32, reach: f64, ok: impl Fn(u32) -> bool) -> Option<u32> {
    nav.nearest(from, reach, |p, _| ok(p).then_some(p))
}

/// Whether a short step `(dx, dz)` off lands on ground it knows next to (or on) the place it stands on, at
/// about its height.
pub(super) fn next_to(nav: &Nav, me: &MoveState, dx: f64, dz: f64) -> bool {
    nav.at(me.x + dx, me.y, me.z + dz).is_some_and(|p| {
        (nav.places[p as usize].y - me.y).abs() < 0.6
            && nav.at(me.x, me.y, me.z).is_none_or(|from| from == p || nav.links[from as usize].contains(&p))
    })
}

/// The heading a body at `me` walking straight home at `go` steps on.
pub(super) fn home_step(nav: &Nav, me: &MoveState, go: f64) -> Option<f64> {
    let Some(here) = nav.near(me.x, me.y, me.z) else {
        return Some(go);
    };
    let ok = |g: &f64| {
        nav.near(me.x - HOME_AHEAD * g.sin(), me.y, me.z - HOME_AHEAD * g.cos())
            .is_some_and(|p| nav.on_main(p) || !nav.on_main(here))
    };
    [0.0, 1.0, -1.0, 2.0, -2.0, 3.0, -3.0, 4.0].iter().map(|j| go + j * std::f64::consts::FRAC_PI_4).find(ok)
}

/// Whether there is ground it knows of `(dx, dz)` metres from where it stands, at about its height, with a
/// straight walk to it from the place it stands on: no box a step too high and no wall between.
pub(super) fn ground(nav: &Nav, me: &MoveState, dx: f64, dz: f64) -> bool {
    dx.hypot(dz) > 0.0
        && nav.at(me.x + dx, me.y, me.z + dz).is_some_and(|p| {
            (nav.places[p as usize].y - me.y).abs() < 0.6
                && nav.at(me.x, me.y, me.z).is_none_or(|from| nav.straight(from, p))
        })
}

impl Bot {
    /// Beyond this, metres, it closes in between bursts (see `PUSH`).
    pub(super) fn close(&self, r: &BotRules) -> f64 {
        match self.temper {
            Temper::Aggressive => r.close * PUSH,
            Temper::Careful => r.close / PUSH,
            Temper::Steady => r.close,
        }
    }

    #[cfg(test)]
    /// Moving between bursts: the spot it makes for, None inside for a step aside or a close-in.
    pub fn moving_to(&self) -> Option<Option<[f64; 3]>> {
        (self.phase == Phase::Move).then_some(self.cover)
    }

    /// The spot it already walks away to from an enemy at `from`, while that lies on the far side from it:
    /// no other is looked for.
    pub(super) fn going_away(&self, me: &MoveState, from: [f64; 3]) -> Option<[f64; 3]> {
        let far_side = (self.goal[0] - me.x) * (me.x - from[0]) + (self.goal[2] - me.z) * (me.z - from[2]) > 0.0;
        (self.flee && self.walk.is_some() && far_side).then_some(self.goal)
    }

    /// Hidden crouched from the bodies out of view that press it, whether the move `out` would take it
    /// into their view half a metre on: it is held (see `PRESS_KEEP`).
    pub(super) fn holds_move(&self, w: &World, me: &MoveState, out: &PlayerInput) -> bool {
        if self.homeward > 0.0 || self.flee {
            return false;
        }
        let eyes = self.pressing_eyes();
        let hid = |x: f64, z: f64| eyes.iter().all(|&e| hidden_at(w, [x, me.y, z], e, Stance::Crouch));
        let go = out.yaw + (-out.right).atan2(out.forward);
        let st = if me.stance == Stance::Stand { Stance::Stand } else { out.stance };
        !eyes.is_empty()
            && hid(me.x, me.z)
            && !hid(me.x - 0.5 * go.sin(), me.z - 0.5 * go.cos())
            && self.unseen_by_others(w, [me.x, me.y, me.z], None, st)
    }

    /// Ground a metre or two off where it stands with a way to it, nearest first, hidden crouched from
    /// every eye in `eyes`.
    fn off_line(&self, nav: &Nav, w: &World, me: &MoveState, eyes: &[[f64; 3]], square: bool) -> Option<[f64; 3]> {
        let at = |(dx, dz): (f64, f64)| [me.x + dx, me.y, me.z + dz];
        let mut ring = (0..16).map(|k| {
            let (m, a) = (1.0 + (k / 8) as f64, k as f64 * std::f64::consts::FRAC_PI_4);
            (m * a.cos(), m * a.sin())
        });
        if let Some(d) = ring.find(|&(dx, dz)| {
            ground(nav, me, dx, dz) && eyes.iter().all(|&e| hidden_at(w, at((dx, dz)), e, Stance::Crouch))
        }) {
            return Some(at(d));
        }
        let e = eyes.first().filter(|_| square)?;
        let n = (me.x - e[0]).hypot(me.z - e[2]).max(1e-9);
        let k = if self.side < 0.0 { -1.0 } else { 1.0 };
        [k, -k]
            .into_iter()
            .map(|k| (-(me.z - e[2]) / n * 2.0 * k, (me.x - e[0]) / n * 2.0 * k))
            .find(|&(dx, dz)| ground(nav, me, dx, dz))
            .map(at)
    }

    /// Stopped in the view of noticed shooters out of view it does not fight (their eyes `eyes`), its
    /// target's eye `threat`.
    pub(super) fn step_off(
        &mut self,
        nav: &Nav,
        w: &World,
        me: &MoveState,
        threat: [f64; 3],
        eyes: &[[f64; 3]],
        r: &BotRules,
    ) {
        let at = |q: u32| {
            let q = nav.places[q as usize];
            [q.x, q.y, q.z]
        };
        match self.fight_cover(nav, w, me, threat) {
            Some((c, fires)) => {
                (self.phase, self.phase_for, self.cover, self.hide, self.peek) =
                    (Phase::Move, self.time_for(r.hide, true), Some(at(c.hide)), true, fires.then(|| at(c.peek)))
            }
            None if self.off_line(nav, w, me, eyes, false).is_some() => {
                (self.phase, self.phase_for, self.cover, self.hide, self.peek, self.off) =
                    (Phase::Move, self.time_for(r.side, false), None, false, None, true)
            }
            None => {}
        }
        if self.phase == Phase::Move {
            (self.stuck, self.against, self.hid_from) = (0.0, self.target, self.target)
        }
    }

    /// Shot by its target from out of view before it fought, and first seeing it (its eye `threat`) from
    /// the open.
    pub(super) fn meet_ambush(&mut self, nav: &Nav, w: &World, me: &MoveState, threat: [f64; 3], r: &BotRules) -> bool {
        let at = |q: u32| {
            let q = nav.places[q as usize];
            [q.x, q.y, q.z]
        };
        if let Some(c) = self.back_cover(nav, w, me, threat) {
            (self.phase, self.phase_for, self.cover, self.hide, self.peek) = (
                Phase::Move,
                self.time_for(r.hide, true),
                Some(at(c.hide)),
                true,
                (c.peek != c.hide).then(|| at(c.peek)),
            );
        } else if let Some(p) = self.off_line(nav, w, me, &[threat], true) {
            // Facing the shooter, it steps first to the side the ground it found is on (see `aside`).
            let y = toward([me.x, me.y, me.z], threat).0;
            let across = (p[0] - me.x) * y.cos() - (p[2] - me.z) * y.sin();
            if across != 0.0 && across.signum() != self.side {
                (self.side, self.side_since) = (across.signum(), 0.0);
                self.failed.clear()
            }
            (self.phase, self.phase_for, self.cover, self.hide, self.peek, self.off) =
                (Phase::Move, self.time_for(r.side, false), None, false, None, true);
        } else {
            return false;
        }
        (self.stuck, self.against, self.walk, self.hid_from) = (0.0, self.target, None, self.target);
        true
    }

    /// Where it steps for its spot `to`.
    pub(super) fn way_point(&mut self, nav: &Nav, me: &MoveState, to: [f64; 3]) -> [f64; 3] {
        let at = |q: u32| {
            let q = nav.places[q as usize];
            [q.x, q.y, q.z]
        };
        let Some((p, end)) = nav.near(me.x, me.y, me.z).zip(self.hide_way.last().copied().filter(|&e| at(e) == to))
        else {
            return to;
        };
        let on = |way: &[u32]| way.iter().position(|&q| q == p).filter(|&i| i + 1 < way.len());
        if p != end && on(&self.hide_way).is_none() {
            self.hide_way = nav.route_with(p, end, 0, false).unwrap_or_default()
        }
        on(&self.hide_way).map_or(to, |i| at(self.hide_way[i + 1]))
    }

    /// Metres on foot from `me` to its spot `to`: by the way kept there (see `way_point`), from its next
    /// place while it stands on it, else from its first, as `way_point` walks it again from here.
    pub(super) fn walk_left(&self, nav: &Nav, me: [f64; 3], to: [f64; 3]) -> f64 {
        let at = |q: u32| {
            let q = nav.places[q as usize];
            [q.x, q.y, q.z]
        };
        let flat = |a: [f64; 3], b: [f64; 3]| (a[0] - b[0]).hypot(a[2] - b[2]);
        let way = &self.hide_way;
        if !way.last().is_some_and(|&e| at(e) == to) {
            return flat(me, to);
        }
        let along =
            |k: usize| flat(me, at(way[k])) + way[k..].windows(2).map(|s| flat(at(s[0]), at(s[1]))).sum::<f64>();
        match nav.near(me[0], me[1], me[2]).and_then(|p| way.iter().position(|&q| q == p)) {
            Some(i) if i + 1 < way.len() => along(i + 1),
            Some(_) => flat(me, to),
            None => along(0),
        }
    }

    /// Whether it keeps off a walk at a gun that sees it (see `walk_shown`).
    pub(super) fn keeps_off(&self, nav: &Nav, me: &MoveState) -> bool {
        let (c, s) = (self.aim.yaw.cos(), self.aim.yaw.sin());
        self.due && [(c, -s), (-c, s), (s, c)].iter().any(|&(dx, dz)| next_to(nav, me, dx * 0.5, dz * 0.5))
    }

    /// Where it hunts a body out of view at `at` from `me`.
    pub(super) fn hunt_to(&self, nav: &Nav, w: &World, me: &MoveState, at: [f64; 3]) -> [f64; 3] {
        let d = (at[0] - me.x).hypot(at[2] - me.z);
        let (ux, uz) = ((at[0] - me.x) / d.max(1e-9), (at[2] - me.z) / d.max(1e-9));
        let off = (d * HUNT_WIDE).min(HUNT_OFF) * self.hunt_side;
        let side = [at[0] - uz * off, at[1], at[2] + ux * off];
        let reach = |q: u32| nav.near(me.x, me.y, me.z).is_some_and(|p| nav.zone[p as usize] == nav.zone[q as usize]);
        if d > HUNT_STRAIGHT && nav.at(side[0], ground_at(w, side[0], side[2]), side[2]).is_some_and(reach) {
            side
        } else {
            at
        }
    }

    /// Keeps the way it slides across its view (`across`, m/s to the right) as the way it last strafed.
    pub(super) fn slid(&mut self, across: f64) {
        if across.abs() > 0.5 {
            self.strafed = across.signum()
        }
    }

    /// Stopped in the open in the pause between bursts, now and then a step aside.
    pub(super) fn step_between(&mut self, nav: &Nav, w: &World, me: &MoveState, c: f64, s: f64) -> Option<(f64, f64)> {
        if self.cover.is_some() {
            return None;
        }
        // Its rest before the next burst shortens with its pause, so a quick bot still steps.
        let rest = STEP_REST * self.character.pace();
        if self.step_for <= 0.0 && self.phase_for > rest + 0.1 * self.character.pace() && self.flip() {
            self.start_step((self.phase_for - rest).min(STEP_MOST))
        }
        if self.step_for <= 0.0 || self.phase_for <= rest {
            self.step_for = 0.0;
            return None;
        }
        self.step_for -= TICK;
        let way = self.aside(nav, w, me, c, s);
        if way.is_none() {
            self.step_for = 0.0
        }
        way
    }

    /// A step of `secs` begins, the other way to its last.
    fn start_step(&mut self, secs: f64) {
        self.step_for = secs;
        self.side = if self.side == 0.0 {
            if self.habit.next() < 0.5 {
                -1.0
            } else {
                1.0
            }
        } else {
            -self.side
        };
        self.failed.clear();
    }

    /// A step from where it stands, as (ahead, right) on the sticks: its way aside where there is ground a
    /// metre off, else back, else the other way (late, as a turn of the strafe throws the next shot).
    pub(super) fn aside(&mut self, nav: &Nav, w: &World, me: &MoveState, c: f64, s: f64) -> Option<(f64, f64)> {
        // With no side yet its first way would be back, kept while there is ground.
        if self.side == 0.0 {
            self.side = if self.habit.next() < 0.5 { -1.0 } else { 1.0 }
        }
        let k = self.side;
        if !self.failed.is_empty() {
            let [x, z, c0, s0] = self.failed_from;
            if (me.x - x).hypot(me.z - z) > 1.0 || c * c0 + s * s0 < std::f64::consts::FRAC_1_SQRT_2 {
                self.failed.clear()
            }
        }
        // The ground direction of a way (ahead, right) on the sticks.
        let world = |(a, r): (f64, f64)| {
            let (dx, dz) = (r * c - a * s, -r * s - a * c);
            let n = dx.hypot(dz).max(1e-9);
            [dx / n, dz / n]
        };
        // Moving to reload, a way that would take its target out of view is no fault.
        let blind = self.phase == Phase::Move && self.due;
        let marked = |failed: &[([f64; 2], bool)], w: (f64, f64)| {
            let d = world(w);
            failed.iter().any(|&(f, hides)| !(hides && blind) && f[0] * d[0] + f[1] * d[1] > 0.7)
        };
        // Once under way it goes on while there is ground half a metre on, so in a lane it crosses from
        // wall to wall and does not turn back each time a whole metre is no longer free.
        let on = |(a, r): (f64, f64)| next_to(nav, me, (r * c - a * s) * 0.5, (-r * s - a * c) * 0.5);
        // A step back is not taken or held toward a body that hit it lately (`shooters`).
        let nearer = |w: (f64, f64)| {
            w.0 < 0.0 && {
                let d = world(w);
                self.shooters.iter().any(|h| d[0] * (h[0] - me.x) + d[1] * (h[2] - me.z) > 0.0)
            }
        };
        // Pressed by a body out of view (see `pressed`), it is seen by it only in the open: where it
        // stands hidden from it, no step ends in its view.
        let eyes = self.pressing_eyes();
        let all = |p: [f64; 3], st: Stance| eyes.iter().all(|&e| hidden_at(w, p, e, st));
        let st = if all([me.x, me.y, me.z], Stance::Stand) { Stance::Stand } else { Stance::Crouch };
        let hid = |(a, r): (f64, f64), m: f64| all([me.x + (r * c - a * s) * m, me.y, me.z + (-r * s - a * c) * m], st);
        let shelter = !eyes.is_empty() && hid((0.0, 0.0), 0.0);
        // A step on toward the view goes a metre at most before it looks again for room aside.
        if !self.way_next {
            self.way_for = 0.0
        }
        let gain = if self.way_next {
            self.way.map_or(0.0, |(a, r)| {
                (me.x - self.way_from[0]) * (r * c - a * s) + (me.z - self.way_from[1]) * (-r * s - a * c)
            })
        } else {
            0.0
        };
        self.way_gone += gain;
        let stuck = self.way_for >= 0.25 && gain <= 0.005;
        let kept = self.way.filter(|&w| {
            (w.1 == 0.0 || w.1 == k)
                && on(w)
                && !stuck
                && (w.0 <= 0.0 || self.way_gone < 1.0)
                && !nearer(w)
                && (eyes.is_empty() || hid(w, 0.5))
        });
        (self.way_for, self.way_from, self.way_ran) = (self.way_for + TICK, [me.x, me.z], true);
        if let Some(w) = kept {
            return Some(w);
        }
        // A way that gained nothing is not tried again this move: the grid shows it open, so it would be
        // picked again and pushed at the same wall to the move's end.
        if let Some(w) = self.way.filter(|_| stuck) {
            if self.failed.is_empty() {
                self.failed_from = [me.x, me.z, c, s]
            }
            if !marked(&self.failed, w) {
                self.failed.push((world(w), false))
            }
        }
        // Turned back after less than half a metre, it would only rock in place, as in a lane's dead end
        // where the grid shows room the body has not: it does not turn straight back.
        let back = self.way.filter(|_| self.way_gone < 0.5).map(|(a, r)| (-a, -r)).filter(|&b| b != (0.0, k));
        let ways = [
            (0.0, k, 1.0),
            (-1.0, 0.0, 1.0),
            (0.0, -k, 1.0),
            (0.0, k, 0.5),
            (0.0, -k, 0.5),
            (-1.0, 0.0, 0.5),
            (1.0, 0.0, 1.0),
            (1.0, 0.0, 0.5),
        ];
        let open = |&(a, r, m): &(f64, f64, f64)| {
            let (dx, dz) = ((r * c - a * s) * m, (-r * s - a * c) * m);
            !marked(&self.failed, (a, r))
                && !nearer((a, r))
                && if m < 1.0 { next_to(nav, me, dx, dz) } else { ground(nav, me, dx, dz) }
        };
        // A lane one place wide at a slant to the view has no place on any of those ways: it steps along
        // the lane, the way that leads least toward the view, under the same guards.
        let lane = || {
            let from = nav.at(me.x, me.y, me.z)?;
            let p = nav.places[from as usize];
            nav.links[from as usize]
                .iter()
                .filter_map(|&q| nav.places.get(q as usize))
                .map(|q| {
                    let (dx, dz) = (q.x - p.x, q.z - p.z);
                    let n = dx.hypot(dz).max(1e-9);
                    (-(dx * s + dz * c) / n, (dx * c - dz * s) / n, 1.0)
                })
                .filter(|&(a, r, _)| {
                    a <= 0.0
                        && back.is_none_or(|b| (a - b.0).abs() + (r - b.1).abs() > 1e-9)
                        && !marked(&self.failed, (a, r))
                        && !nearer((a, r))
                        && on((a, r))
                        && (!shelter || hid((a, r), 1.0))
                })
                .min_by(|x, y| x.0.total_cmp(&y.0))
                .map(|w| (w, true))
        };
        // Turning straight back beats having no way at all.
        let pick = |f: &dyn Fn(&(f64, f64, f64)) -> bool| {
            ways.into_iter()
                .filter(|&(a, r, _)| back != Some((a, r)))
                .find(|x| open(x) && f(x))
                .or_else(|| ways.into_iter().find(|x| open(x) && f(x)))
        };
        // In the view of a body that presses it with no step that hides it, it walks to the nearest ground
        // within `COVER` on foot that does, whatever it loses of the body in front, found again each tick.
        let home = || {
            let p = nav.near(me.x, me.y, me.z)?;
            let at = |q: u32| {
                let q = nav.places[q as usize];
                [q.x, q.y, q.z]
            };
            let to = at(nearest_place(nav, p, COVER, |q| {
                q != p && nav.straight(p, q) && eyes.iter().all(|&e| hidden_at(w, at(q), e, Stance::Crouch))
            })?);
            let (dx, dz) = (to[0] - me.x, to[2] - me.z);
            let n = dx.hypot(dz).max(1e-9);
            Some(((-(dx * s + dz * c) / n, (dx * c - dz * s) / n, 1.0), false))
        };
        let sticks = || {
            pick(&|&(a, r, m)| !eyes.is_empty() && hid((a, r), m))
                .map(|w| (w, false))
                .or_else(|| if eyes.is_empty() || shelter { None } else { home() })
                .or_else(|| if shelter { None } else { pick(&|_| true).map(|w| (w, false)) })
        };
        // A lane step is never held: it is found again each tick, so out of the lane a step aside takes
        // over at once.
        let ((ahead, right, _), lane) = sticks().or_else(lane)?;
        let same = self.way == Some((ahead, right))
            || lane && self.way_lane && self.way.is_some_and(|w| (w.0 - ahead).abs() + (w.1 - right).abs() < 0.05);
        self.way_lane = lane;
        if right == -k {
            self.side = -k
        }
        // The way it is already taking, chosen again (a side set each tick against a crossing body, and
        // refused for want of ground), keeps its clock and its gain.
        if same {
            self.way = Some((ahead, right))
        } else {
            (self.way, self.way_for, self.way_gone) = (Some((ahead, right)), 0.0, 0.0)
        }
        Some((ahead, right))
    }

    /// Walks straight for `to`, whichever way the view is turned; held up against something, it is as near
    /// as it gets.
    pub(super) fn step_to(&mut self, me: &MoveState, to: [f64; 3], out: &mut PlayerInput) {
        let (dx, dz, speed) = (to[0] - me.x, to[2] - me.z, me.vx.hypot(me.vz));
        let nearer = (me.vx * dx + me.vz * dz) / dx.hypot(dz).max(1e-9);
        self.stuck = if speed < 0.3 || (speed < SLIDE && nearer < 0.3) { self.stuck + TICK } else { 0.0 };
        if self.stuck > 0.1 {
            self.cover = Some([me.x, me.y, me.z]);
            return;
        }
        let way = (-(to[0] - me.x)).atan2(-(to[2] - me.z));
        (out.forward, out.right) = ((way - self.aim.yaw).cos(), (self.aim.yaw - way).sin());
    }
}
