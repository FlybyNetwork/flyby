//! Where a bot looks and aims: the part of a body that shows, and where it believes one out of view to be.
use super::peeking::stood_at;
#[cfg(test)]
use super::tests;
use super::Bot;
use crate::ballistics::{BulletSpec, BULLET_GRAVITY};
use crate::hitbox::{aim_point, first_strike, reaches, Body as Shape, BodyPose};
use crate::movement::{MoveState, Stance, World, TICK};
use crate::player::{
    eye_point, look as look_held, may_fire, shot_direction, wrap_yaw, Player, PlayerTick, PITCH_LIMIT,
};
use crate::sense::clear;

/// Turns the shots of a bot's step (`out`, of `p`) off the view it stepped on by its miss `off`
/// (`Bot::shot_off`), as the view itself turned by it would have sent them.
pub fn turn_shots(out: &mut PlayerTick, p: &Player, off: [f64; 2]) {
    let (yaw, pitch) =
        (wrap_yaw(p.yaw + off[0]), look_held(p.pitch, p.mv.eye, p.pitch + off[1]).clamp(-PITCH_LIMIT, PITCH_LIMIT));
    if off == [0.0; 2]
        || out.gun.count == 0
        || p.mv.traverse.is_some()
        || p.mv.swim_flat > 0.0
        || !may_fire(&p.mv, yaw, pitch)
    {
        return;
    }
    for k in 0..out.gun.count {
        out.dirs[k] = shot_direction(yaw, pitch, out.gun.shots[k])
    }
}
/// The chance that a new place for a target out of view takes its eye at once; else it keeps watching
/// where it was.
const LOOK_NEW: f64 = 0.7;
/// Seconds a bot holds its view on a kill it made, and the metres of open line it wants ahead of that
/// view.
pub(super) const AFTER_KILL: f64 = 2.5;
pub(super) const OPEN_VIEW: f64 = 4.0;
/// Metres above where a kill lay that a view held on it looks: the body down on the ground.
pub(super) const KILL_LOW: f64 = 0.2;
/// The yaw nearest `yaw`, by eighths of a half turn either way, along which the line from `eye` runs
/// `OPEN_VIEW` m clear; `yaw` itself when none does.
pub(super) fn open_yaw(w: &World, eye: [f64; 3], yaw: f64, kept: Option<f64>) -> f64 {
    let open =
        |y: f64| crate::sense::clear(w, eye, [eye[0] - y.sin() * OPEN_VIEW, eye[1], eye[2] - y.cos() * OPEN_VIEW]);
    if let Some(k) = kept.filter(|&k| open(k)) {
        return k;
    }
    (0..=8)
        .flat_map(|k| [k as f64, -(k as f64)])
        .map(|k| wrap_yaw(yaw + k * std::f64::consts::FRAC_PI_8))
        .find(|&y| open(y))
        .unwrap_or(yaw)
}
/// Where on a hit shape a bot aims: its middle, so far up its radius from its upper end, or its far end (a
/// forearm's, the hand).
#[derive(Clone, Copy)]
enum On {
    Mid,
    Up(f64),
    End,
}
/// What it aims at of a body whose middle is hidden, the first with the body in sight all about it
/// (`ABOUT`, the nearer), else the one with the most of it.
const PARTS: [(usize, On); 18] = [
    (1, On::Up(0.6)),
    (2, On::Up(0.6)),
    (1, On::Mid),
    (2, On::Mid),
    (3, On::Mid),
    (4, On::Mid),
    (6, On::Mid),
    (0, On::Mid),
    (0, On::Up(0.6)),
    (0, On::Up(0.95)),
    (5, On::Mid),
    (7, On::Mid),
    (5, On::End),
    (7, On::End),
    (8, On::Mid),
    (10, On::Mid),
    (9, On::Mid),
    (11, On::Mid),
];
/// Where the legs start in `PARTS`: aimed at only with nothing above them in sight.
const LEG_PARTS: usize = 14;
/// Metres each way, across the view and up and down, from a part that shows, that it looks for more of the
/// body: a shot goes about that wide of it, and one at a sliver by a wall's edge mostly strikes the wall.
const ABOUT: [f64; 2] = [0.05, 0.1];
/// Counts a look along a line in `aim_at`, in the tests only.
#[cfg(not(test))]
pub(super) fn looked() {}
#[cfg(test)]
pub(super) fn looked() {
    tests::LOOKS.with(|n| n.set(n.get() + 1))
}
/// Seconds it keeps to a part that shows before it looks for a better one: about a person's reaction.
const PART_FOR: f64 = 0.25;

/// Where a bot aims from `eye` to strike `at`, moving at `v` (x, z) m/s, with a shot of `s`: as a player
/// does, above it by the drop and ahead of it by the shot's flight.
pub fn lead(s: BulletSpec, eye: [f64; 3], at: [f64; 3], v: [f64; 2]) -> [f64; 3] {
    let (flies, drop) = flight(s, ((at[0] - eye[0]).hypot(at[2] - eye[2])).hypot(at[1] - eye[1]));
    [at[0] + v[0] * flies, at[1] + drop, at[2] + v[1] * flies]
}

/// Seconds a shot takes to go `d` metres and how far it falls on the way, as the rules fly it: the instant
/// stretch free, then its speed and its fall slowed by drag.
pub(super) fn flight(s: BulletSpec, d: f64) -> (f64, f64) {
    let t = -(1.0 - ((d - s.instant).max(0.0) * s.drag / s.speed).min(0.99)).ln() / s.drag;
    (t, BULLET_GRAVITY / s.drag * (t - (1.0 - (-s.drag * t).exp()) / s.drag))
}

impl Bot {
    /// Where it aims at body `i` in view.
    pub(super) fn aim_at(&mut self, w: &World, eye: [f64; 3], i: usize, pose: &BodyPose, body: &Shape) -> [f64; 3] {
        let middle = aim_point(pose, body, w);
        let point = |k: Option<usize>| {
            let Some(k) = k else { return middle };
            let (n, on) = PARTS[k];
            let c = body.shapes[n].cap;
            match on {
                On::Mid => [(c.a[0] + c.b[0]) / 2.0, (c.a[1] + c.b[1]) / 2.0, (c.a[2] + c.b[2]) / 2.0],
                On::Up(up) => {
                    let q = if c.a[1] >= c.b[1] { c.a } else { c.b };
                    [q[0], q[1] + c.r * up, q[2]]
                }
                On::End => c.b,
            }
        };
        let look = |p: [f64; 3]| {
            looked();
            clear(w, eye, p)
        };
        let shows = |k: Option<usize>| {
            let p = point(k);
            (k.is_none() || w.sea.is_none_or(|sea| p[1] >= sea)) && look(p) && (k.is_none() || reaches(w, body, p))
        };
        let kept = self.part.filter(|p| p.0 == i && p.2 > 0.0);
        if let Some((_, k, left)) = kept.filter(|p| shows(p.1)) {
            self.part = Some((i, k, left - TICK));
            return point(k);
        }
        let them = [Some(*body)];
        let struck = |q: [f64; 3]| {
            first_strike(&them, None, w, eye, [0, 1, 2].map(|n| eye[n] + (q[n] - eye[n]) * 2.0))
                .is_some_and(|s| w.sea.is_none_or(|sea| s.point[1] >= sea) && look(s.point))
        };
        let about = |p: [f64; 3], r: f64, seen: &dyn Fn([f64; 3]) -> bool| {
            let (x, z) = (p[0] - eye[0], p[2] - eye[2]);
            let far = x.hypot(z).max(1e-6);
            [[0.0, r, 0.0], [0.0, -r, 0.0], [-z / far * r, 0.0, x / far * r], [z / far * r, 0.0, -x / far * r]]
                .iter()
                .filter(|d| seen([p[0] + d[0], p[1] + d[1], p[2] + d[2]]))
                .count()
        };
        // What was just found hidden is not looked at again.
        let mut best: Option<(Option<usize>, usize)> = None;
        for k in std::iter::once(None).chain((0..PARTS.len()).map(Some)).filter(|&k| kept.is_none_or(|p| p.1 != k)) {
            if k >= Some(LEG_PARTS) && best.is_some() {
                break;
            }
            if !shows(k) {
                continue;
            }
            let p = point(k);
            // Nothing in the way about the middle is enough: a body side on is narrower there than what is
            // looked at.
            if k.is_none() && about(p, ABOUT[0], &look) == 4 {
                best = Some((k, 4));
                break;
            }
            let near = about(p, ABOUT[0], &struck);
            if k.is_some() && near == 4 {
                best = Some((k, near));
                break;
            }
            let n = near + about(p, ABOUT[1], &struck);
            if best.is_none_or(|b| n > b.1) {
                best = Some((k, n))
            }
        }
        self.part = best.map(|(k, _)| (i, k, PART_FOR));
        point(self.part.and_then(|p| p.1))
    }

    /// Where it believes body `i`'s eye is, from where it last knew it to be.
    pub fn believed_eye(&self, i: usize) -> [f64; 3] {
        let (at, low) = (self.seen[i].at, self.foes.get(i).map_or(0.0, |f| f.low));
        [at[0], at[1] + Stance::Stand.eye() - low, at[2]]
    }

    /// Every eye body `i` may have as it believes it.
    pub(super) fn believed_eyes(&self, i: usize) -> impl Iterator<Item = [f64; 3]> {
        let e = self.believed_eye(i);
        let near = self.foes.get(i).filter(|f| f.guessed).map(|f| {
            let o = f.hit_eye;
            [(o[0] + e[0]) / 2.0, (o[1] + e[1]) / 2.0, (o[2] + e[2]) / 2.0]
        });
        std::iter::once(e).chain(near)
    }

    /// The view's yaw while it is held off the walk: on the target in view, or on the enemy it gets away
    /// from (`fleeing`) unless it turns to face it.
    pub(super) fn held_view(&self, fleeing: bool) -> Option<f64> {
        (self.target.is_some_and(|t| self.in_view(t))
            || (fleeing && !self.turning.is_some_and(|u| Some(u.0) == self.target)))
        .then_some(self.aim.yaw)
    }

    #[cfg(test)]
    /// Whether it is looking over a kill it made (`AFTER_KILL`): it stands for it, and is given no errand
    /// meanwhile.
    pub fn holding_kill(&self) -> bool {
        self.kill_view.is_some()
    }

    /// The eye it fires from when it next comes out: stood at its peek spot, or up where it hides.
    pub(super) fn fire_eye(&self, w: &World, me: &MoveState) -> [f64; 3] {
        match self.peek.filter(|_| self.hide).or(self.cover) {
            Some(at) => eye_point(&stood_at(at), self.aim.yaw, w),
            None => eye_point(me, self.aim.yaw, w),
        }
    }

    /// Where it watches for target `t` out of view: a new place it learns of takes its eye at once only
    /// now and then; else it keeps on where it last saw or heard it until the place changes again.
    pub(super) fn watched(&mut self, t: usize) -> [f64; 3] {
        let at = self.seen[t].at;
        if at != self.known_at {
            self.known_at = at;
            if self.watch_at.is_none() || self.rng.next() < LOOK_NEW {
                self.watch_at = Some(at)
            }
        }
        self.watch_at.unwrap_or(at)
    }
}
