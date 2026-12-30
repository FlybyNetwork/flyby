//! Whom a bot is on, and which hits and shooters it notices.
use super::character::skill_share;
use super::{Body, Bot, Heed, Phase, NO_FOE, RECENT, REGAIN, SPELL};
use crate::aim::toward;
use crate::ballistics::{spent_before, trace_world};
use crate::hear;
use crate::hitbox::{aim_point, body as shape};
use crate::movement::{ground_at, MoveState, Stance, World, TICK};
use crate::player::{eye_point, wrap_yaw};
use crate::sense::{clear, exposed_in};

/// Whether a round `o` fires along its view passes a body on its feet at height `feet`, its eye at `eye`,
/// within `NEAR_MISS` to the side, over the head or under the feet, with nothing in between.
pub(super) fn near_miss(w: &World, eye: [f64; 3], feet: f64, o: &Body) -> bool {
    let from = eye_point(o.mv, o.yaw, w);
    let (dx, dz) = (eye[0] - from[0], eye[2] - from[2]);
    let (ahead, off) = (-dx * o.yaw.sin() - dz * o.yaw.cos(), dx * o.yaw.cos() - dz * o.yaw.sin());
    let y = from[1] + ahead * o.pitch.tan();
    ahead > 0.0 && off.hypot((y - eye[1]).max(feet - y).max(0.0)) < NEAR_MISS && clear(w, from, eye)
}
/// The class of a body in view that the sea would spend every round on (`shielded`): below every other.
const SHIELDED: u8 = 6;
/// Whether the sea would spend a round from `eye` before it reached where a bot aims at `o` (a diver well
/// under).
fn shielded(w: &World, eye: [f64; 3], o: &Body) -> bool {
    if !w.sea.is_some_and(|sea| o.mv.y < sea) {
        return false;
    }
    let pose = o.pose();
    spent_before(w, eye, aim_point(&pose, &shape(&pose, w), w))
}
/// A bullet past its body nearer than this, metres, is a near miss.
const NEAR_MISS: f64 = 1.0;
/// Seconds a body that hurt it counts as hurting it, in view or not.
pub(super) const SHOT_BY: f64 = 2.0;
/// Seconds from its last hit a body out of view that pressed it is still taken to press it, unseen since
/// (see `pressing_eyes`): long enough to wait out a shooter it hides from, short of a fight long over.
pub(super) const PRESS_KEEP: f64 = 10.0;
/// Seconds a threat is held before another of its class or a lower one may take over (see `threat`).
pub(super) const DWELL: f64 = 1.0;
/// A body in plain view within this of the way a hit came, rad, fired it; one known of out of view, within
/// `HEARD_CONE`.
const HIT_CONE: f64 = 0.15;
const HEARD_CONE: f64 = 0.35;
/// How far off along a hit's way it puts a shooter it knew nothing of, metres: a guess, as a person's is.
const GUESS: f64 = 25.0;
/// Seconds it gives to turning onto the way of a hit from out of view, the first of a spell of them.
const TURN: f64 = 0.5;
/// A body in plain view under this share of its threat's distance for `NEAR_FOR` seconds is much the
/// nearer threat; inside `CLOSE` metres it is so against a threat of any class (see `threat`).
const NEAR: f64 = 0.6;
const NEAR_FOR: f64 = 0.3;
/// Seconds in view, blinks and all, before a bot kept down from another takes a body come into view: a
/// sight of a tick or two that it turns to and back from costs it its cover and a reaction.
pub(super) const GLANCE: f64 = 0.1;
const CLOSE: f64 = 10.0;
/// Firing on a body in view nearer than this, metres, a bot finishes that fight before another's hits take
/// its aim or send it to cover.
const FINISH: f64 = 10.0;
/// A threat taken as much the nearer is kept from the body it left for `DWELL`, and after it while in
/// plain view under this share of that body's distance.
const KEEP: f64 = 0.8;
const KEEP_CLOSE: f64 = 12.0;
/// The chance each hit from a shooter it cannot see takes its attention from the body it fights, drawn
/// afresh each hit: people in a fight mostly stay on the fight ahead. Unnoticed, it fights on.
const NOTICE: [f64; 2] = [0.3, 0.7];
/// People's flank turn times, seconds, at every 5% from 0 to 100% of flank
/// hits, counted from the hit, their turn included.
const FLANK_TURN: [f64; 21] = [
    0.031, 0.063, 0.094, 0.219, 0.25, 0.281, 0.359, 0.438, 0.484, 0.531, 0.578, 0.703, 0.703, 0.734, 0.797, 0.938,
    0.953, 1.141, 1.313, 2.016, 2.953,
];
/// Seconds a bot takes from a threat behind it counting to its look on it (median, flank test, the
/// threat's second hit).
pub(super) const OWN_TURN: f64 = 0.66;
/// After a noticed shooter is let go, seconds before another hit may be noticed: a hit meanwhile goes to
/// the ordinary rules alone, which keep it from swinging between two shooters.
const REACT_REST: f64 = 2.0;

/// Where on a hit's line, from the eye `eye` back toward the shooter's eye `from`, it believes the
/// shooter: as its feet, and how far under a standing eye its eye is.
fn on_line(w: &World, eye: [f64; 3], from: [f64; 3], reach: f64, guess: bool) -> ([f64; 3], f64) {
    const STEP: f64 = 0.25;
    // A shot from below puts its shooter no lower than this, metres.
    const LOWEST_EYE: f64 = 0.35;
    let flat = (from[0] - eye[0]).hypot(from[2] - eye[2]).max(1e-6);
    let (ux, uz, rise) = ((from[0] - eye[0]) / flat, (from[2] - eye[2]) / flat, (from[1] - eye[1]) / flat);
    let point = |d: f64| [eye[0] + ux * d, eye[1] + rise * d, eye[2] + uz * d];
    // The top of what is under a point: a box or roof, else the ground.
    let under = |p: [f64; 3]| {
        let g = ground_at(w, p[0], p[2]);
        trace_world(w, p, [p[0], g - 0.01, p[2]]).map_or(g, |h| p[1] + (g - 0.01 - p[1]) * h.0)
    };
    let stand = Stance::Stand.eye();
    let (mut d, mut above, mut on) = (0.0, eye[1] - under(eye), None);
    let mut at = eye;
    while d < reach {
        let next = (d + STEP).min(reach);
        let p = point(next);
        // Within a couple of metres the line can graze the bot's own cover: a body that hit it is not put
        // there.
        let near = next <= 2.0;
        if guess && !near && trace_world(w, at, p).is_some() {
            break;
        }
        let (top, a) = {
            let u = under(p);
            (u, p[1] - u)
        };
        if p[1] <= ground_at(w, p[0], p[2])
            || (guess && !near && a <= 0.0)
            || on.is_some_and(|o: f64| a > stand || (top - o).abs() > 0.3)
        {
            break;
        }
        (d, at) = (next, p);
        if guess && on.is_none() && next >= 1.0 && above > stand && a <= stand {
            // Coming down onto a standing eye's height, it is there; climbing onto a top, as far along it
            // as it stays so.
            if rise <= 0.0 {
                break;
            }
            on = Some(top);
        }
        above = a;
    }
    let feet = under(at);
    ([at[0], feet, at[2]], stand - (at[1] - feet).clamp(LOWEST_EYE, stand))
}

impl Bot {
    /// Who it treats as its threat this tick: one rule, the only place the choice is made.
    pub(super) fn threat(
        &mut self,
        w: &World,
        others: &[Option<Body>],
        me: &MoveState,
        gait: &crate::gait::Gait,
        eye: [f64; 3],
    ) -> Option<usize> {
        let n = others.len();
        let far = |at: [f64; 3]| (at[0] - me.x).hypot(at[2] - me.z);
        let place = |i: usize| others[i].as_ref().map(|o| [o.mv.x, o.mv.y, o.mv.z]);
        self.foes.resize(n, NO_FOE);
        for i in 0..n {
            if others[i].is_none() {
                self.foes[i] = NO_FOE;
                continue;
            }
            let view = self.in_view(i);
            let hid = !view
                && self.foes[i].hit < PRESS_KEEP
                && self.seen[i].known
                && self.believed_eyes(i).all(|e| exposed_in(w, e, me, self.aim.yaw, gait) == 0.0);
            let f = &mut self.foes[i];
            (f.hit, f.calm) = (f.hit + TICK, f.calm + TICK);
            if !hid {
                f.bare += TICK
            }
            for a in f.ages.iter_mut().chain(std::iter::once(&mut f.missed)) {
                *a += TICK
            }
            // `back` holds only on the tick it comes back: a blink long past does not spare a later sight
            // its stop.
            if view {
                (f.back, f.gone, f.guessed, f.low, f.shown) = (
                    if f.gone > 0.0 { f.gone } else { f64::INFINITY },
                    0.0,
                    false,
                    0.0,
                    if f.gone > REGAIN { TICK } else { f.shown + TICK },
                )
            } else {
                f.gone += TICK
            }
        }
        // Fighting a body in view, or its target just out of view: a single hit from one out of view may
        // be noticed or not (see `notice`).
        let fighting = (0..n).any(|i| others[i].is_some() && self.in_view(i))
            || self.target.is_some_and(|t| {
                others.get(t).is_some_and(Option::is_some) && self.seen[t].known && self.foes[t].gone <= REGAIN
            });
        for h in self.heed.iter_mut() {
            h.wait -= TICK
        }
        self.turning = self
            .turning
            .filter(|&(i, left)| {
                left > TICK && others.get(i).is_some_and(Option::is_some) && !self.in_view(i) && self.seen[i].known
            })
            .map(|(i, left)| (i, left - TICK));
        self.held += TICK;
        let (mut turn_to, mut spell): (Option<usize>, Vec<usize>) = (None, Vec::new());
        // A blast of pellets is one hit: a shooter hits it once a tick at most.
        let mut hits = std::mem::take(&mut self.hits);
        let mut by_seen = Vec::new();
        hits.retain(|h| {
            !by_seen.contains(&h.1) && {
                by_seen.push(h.1);
                true
            }
        });
        for (from, by) in hits {
            let way = toward(eye, from).0;
            let off = |at: [f64; 3]| wrap_yaw(toward(eye, at).0 - way).abs();
            let nearest =
                |cands: &mut dyn Iterator<Item = (f64, usize)>| cands.min_by(|a, b| a.0.total_cmp(&b.0)).map(|c| c.1);
            let seen = nearest(
                &mut (0..n)
                    .filter(|&i| self.in_view(i))
                    .filter_map(|i| place(i).map(|p| (off(p), i)))
                    .filter(|c| c.0 < HIT_CONE),
            );
            // The shooter in view takes a hit its line misses a little (a step), never one from
            // elsewhere.
            let seen = seen.or_else(|| {
                (by < n && self.in_view(by) && place(by).is_some_and(|p| off(p) < HEARD_CONE)).then_some(by)
            });
            let i = match seen {
                Some(i) => i,
                None => {
                    let known = nearest(
                        &mut (0..n)
                            .filter(|&i| others[i].is_some() && self.seen[i].known && !self.in_view(i))
                            .map(|i| (off(self.seen[i].at), i))
                            .filter(|c| c.0 < HEARD_CONE),
                    );
                    let Some(i) = known.or_else(|| (by < n && others[by].is_some()).then_some(by)) else {
                        continue;
                    };
                    // Fighting, it may notice a shooter it has not noticed already; its target's own hit
                    // in a blink is no flanker's.
                    let blinked = self.target == Some(i) && self.foes[i].gone <= REGAIN;
                    if fighting && !blinked && !self.heed.iter().any(|h| h.by == i) {
                        self.notice(i)
                    }
                    let d = if known.is_some() { far(self.seen[i].at).max(2.0) } else { GUESS };
                    let (at, low) = on_line(w, eye, from, d, known.is_none());
                    hear::heard(&mut self.seen[i], at);
                    self.foes[i].low = low;
                    if known.is_none() {
                        (self.foes[i].guessed, self.foes[i].hit_eye) = (true, eye)
                    }
                    if self.foes[i].hit > SHOT_BY && !spell.contains(&i) {
                        turn_to = Some(i)
                    }
                    i
                }
            };
            let f = &mut self.foes[i];
            if f.hit > SHOT_BY {
                spell.push(i);
                f.spell = 0
            }
            (f.hit, f.spell, f.unseen, f.hit_at, f.gap, f.bare) = (0.0, f.spell + 1, seen.is_none(), eye, f.bare, 0.0);
            let oldest = (0..RECENT).max_by(|&a, &b| f.ages[a].total_cmp(&f.ages[b])).unwrap_or(0);
            f.ages[oldest] = 0.0;
        }
        let mut shooters = Vec::new();
        for i in (0..n).filter(|&i| self.foes[i].hit < SHOT_BY && (self.in_view(i) || self.seen[i].known)) {
            if self.in_view(i) {
                shooters.extend(place(i).map(|at| [at[0], at[1] + Stance::Stand.eye(), at[2]]))
            } else {
                shooters.extend(self.believed_eyes(i))
            }
        }
        self.shooters = shooters;
        // A noticed shooter is let go dead or forgotten, in view (the ordinary rules fight it), or past
        // its delay once it has not hit for `SHOT_BY`, as any body stops counting as hurting it.
        let ended: Vec<(usize, bool)> = self
            .heed
            .iter()
            .filter_map(|h| {
                let lapsed = h.wait <= 0.0 && self.foes[h.by].hit >= SHOT_BY;
                (others.get(h.by).is_none_or(Option::is_none) || !self.seen[h.by].known || self.in_view(h.by) || lapsed)
                    .then_some((h.by, lapsed))
            })
            .collect();
        for (i, freed) in ended {
            self.end_heed(i);
            if freed {
                self.foes[i].freed = true
            }
        }
        let rank = |b: &Bot, i: usize| -> Option<(u8, f64)> {
            let p = place(i)?;
            // A body in view the sea shields from its rounds is last of all: it watches it while nothing
            // it can shoot is about.
            if b.in_view(i) && others[i].as_ref().is_some_and(|o| shielded(w, eye, o)) {
                return Some((SHIELDED, far(p)));
            }
            let (f, known) = (b.foes[i], b.seen[i].known);
            let view = b.in_view(i) || (b.target == Some(i) && f.gone <= REGAIN && known);
            // A noticed shooter let go for not hitting is still the one that shot it.
            if view && (f.hit < SHOT_BY || (f.freed && f.calm < REACT_REST)) {
                return Some((0, f.hit));
            }
            if view {
                return Some((
                    if b.target == Some(i) && b.phase == Phase::Burst && !b.yielded { 1 } else { 3 },
                    far(if b.in_view(i) { p } else { b.seen[i].at }),
                ));
            }
            if !known {
                return None;
            }
            Some(if b.pressed(i) {
                (2, f.hit)
            } else if f.hit < SHOT_BY {
                (4, far(b.seen[i].at))
            } else {
                (5, far(b.seen[i].at))
            })
        };
        let dist = |b: &Bot, i: usize| {
            if b.in_view(i) {
                place(i).map_or(f64::INFINITY, far)
            } else {
                far(b.seen[i].at)
            }
        };
        // In plain view, its threat also for `REGAIN` after it drops from view, as in the classes.
        let shown =
            |b: &Bot, i: usize| b.in_view(i) || (b.target == Some(i) && b.foes[i].gone <= REGAIN && b.seen[i].known);
        // Body `a` (of class `ka`) much the nearer than body `x` (of class `kx`), both in plain view: a
        // distance out of view can be a guess.
        let nearer = |b: &Bot, a: usize, ka: u8, x: usize, kx: u8| {
            shown(b, a) && shown(b, x) && dist(b, a) < NEAR * dist(b, x) && (ka <= kx || dist(b, a) < CLOSE)
        };
        if let Some(t) = self.target {
            let to = dist(self, t);
            for i in 0..n {
                let on = i != t && others[i].is_some() && self.in_view(i) && dist(self, i) < NEAR * to;
                self.foes[i].near = if on { self.foes[i].near + TICK } else { 0.0 };
            }
        }
        // A shielded threat is not held: any body it can fight takes over at once.
        let now = self.target.and_then(|t| rank(self, t).map(|r| (r.0, t))).filter(|&(k, _)| k != SHIELDED);
        let blink = self
            .target
            .is_some_and(|t| self.seen[t].known && self.foes[t].gone <= REGAIN && self.foes[t].hit < SHOT_BY);
        // With a body in view it does not glance away from it; nor from a threat out of view that keeps
        // hitting it.
        if blink || (0..n).any(|i| others[i].is_some() && self.in_view(i)) {
            self.turning = None
        } else if let Some(i) = turn_to.filter(|_| now.is_none_or(|k| k.0 != 2)) {
            self.turning = Some((i, TURN))
        }
        let mut won = None;
        let pick = if let Some((i, _)) = self.turning {
            Some(i)
        } else {
            let ranks: Vec<((u8, f64), usize)> = (0..n).filter_map(|i| rank(self, i).map(|r| (r, i))).collect();
            let best = |c: &mut dyn Iterator<Item = &((u8, f64), usize)>| {
                c.min_by(|a, b| a.0 .0.cmp(&b.0 .0).then(a.0 .1.total_cmp(&b.0 .1))).map(|c| c.1)
            };
            match now {
                None => best(&mut ranks.iter()),
                Some((k, t)) => {
                    let (dwelt, more) = (self.held >= DWELL, self.hits_in(t) + 2);
                    // A target out of view whose last hit came from out of view is kept against bodies out
                    // of view while that hit is within `SHOT_BY`.
                    let fresh_flank = !shown(self, t) && self.foes[t].hit < SHOT_BY && self.foes[t].unseen;
                    // A noticed shooter takes at once from a target gone from view: its delay was the
                    // reaction, and a dwell on top would hold the bot blind to both.
                    let by_class = |c: u8, i: usize| {
                        (c == 0 && k != 0)
                            || (c == 2 && k >= 4 && self.heeds(i))
                            || (dwelt
                                && (!fresh_flank || shown(self, i))
                                && (c < k || (c == k && self.hits_in(i) >= more)))
                    };
                    let near = |c: u8, i: usize| dwelt && self.foes[i].near >= NEAR_FOR && nearer(self, i, c, t, k);
                    let kept = |c: u8, i: usize| {
                        self.won_near == Some(i)
                            && !self.heeds(i)
                            && shown(self, t)
                            && (!dwelt
                                || (dist(self, t) < KEEP * dist(self, i) && (k <= c || dist(self, t) < KEEP_CLOSE)))
                    };
                    // Hiding from a threat out of view that presses it.
                    let fresh = |i: usize| {
                        self.phase == Phase::Move
                            && self.hide
                            && !self.due
                            && self.presses(t)
                            && place(i).is_some_and(|p| self.newcomer(i, p, t, [me.x, me.y, me.z]))
                    };
                    // Finishing a near fight, only a body come much the nearer takes it; another's hits
                    // are kept for after.
                    let finishing = self.finishes(t, dist(self, t));
                    let to = best(&mut ranks.iter().filter(|&&((c, _), i)| {
                        i != t
                            && if finishing {
                                near(c, i)
                            } else {
                                fresh(i)
                                    || (!kept(c, i) && (near(c, i) || (!nearer(self, t, k, i, c) && by_class(c, i))))
                            }
                    }));
                    won = to.filter(|&i| ranks.iter().any(|&((c, _), j)| j == i && near(c, i))).and(Some(t));
                    to.or(Some(t))
                }
            }
        };
        if pick != self.target {
            (self.held, self.won_near) = (0.0, won);
            for f in self.foes.iter_mut() {
                f.near = 0.0
            }
        }
        pick
    }

    /// A hit from shooter `i` out of view while it fights: whether it takes its attention, at `NOTICE`.
    fn notice(&mut self, i: usize) {
        if self.foes[i].calm < REACT_REST {
            return;
        }

        let draw = self.wits.next();
        let chance = NOTICE[0] + (NOTICE[1] - NOTICE[0]) * skill_share(self.skill);
        let noticed = draw < chance;
        #[cfg(test)]
        let noticed = self.force.unwrap_or(noticed);

        #[cfg(test)]
        {
            self.reacts.unseen += 1
        }
        if !noticed {
            return;
        }
        #[cfg(test)]
        {
            self.reacts.noticed += 1
        }

        let x = self.wits.next() * 20.0;
        let k = (x as usize).min(19);
        let wait = (FLANK_TURN[k] + (FLANK_TURN[k + 1] - FLANK_TURN[k]) * (x - k as f64) - OWN_TURN).max(0.0);
        self.heed.push(Heed { by: i, wait, sought: false });
    }

    /// Whether it is firing on body `t` in view `far` m off, near enough to finish it first (see
    /// `FINISH`).
    pub(super) fn finishes(&self, t: usize, far: f64) -> bool {
        self.in_view(t) && far < FINISH && self.fired_at == Some(t) && self.since_shot < SPELL
    }

    /// Noticed shooter `i` is let go: no hit from it is noticed for `REACT_REST`.
    fn end_heed(&mut self, i: usize) {
        self.heed.retain(|h| h.by != i);
        if let Some(f) = self.foes.get_mut(i) {
            (f.calm, f.freed) = (0.0, false)
        }
    }

    /// Whether seat `i` is the shooter whose noticed hit counts now, its delay over.
    pub(super) fn heeds(&self, i: usize) -> bool {
        self.heed.iter().any(|h| h.by == i && h.wait <= 0.0)
    }

    /// Whether seat `i` counts as hitting it again and again: twice or more in the last `SHOT_BY`, or a
    /// noticed hit.
    pub(super) fn pressed(&self, i: usize) -> bool {
        self.hits_in(i) >= 2 || self.heeds(i)
    }

    /// The eyes of the known bodies out of view that pressed it (see `pressed`) with their last two hits,
    /// the time it hid from such a body between them not counted.
    pub(super) fn pressing_eyes(&self) -> Vec<[f64; 3]> {
        (0..self.foes.len())
            .filter(|&i| self.presses(i) && self.peek_back != Some((i, 0.0)))
            .flat_map(|i| self.believed_eyes(i))
            .collect()
    }

    /// Whether known body `i`, out of view, pressed it (see `pressing_eyes`).
    pub(super) fn presses(&self, i: usize) -> bool {
        let pressed = self.heeds(i)
            || self.foes.get(i).is_some_and(|f| {
                let mut a = f.ages;
                a.sort_by(f64::total_cmp);
                (a[1] - a[0]).min(f.gap) < SHOT_BY && a[0] < PRESS_KEEP && f.gone > a[0]
            });
        pressed && !self.peek_gave_up(i) && !self.in_view(i) && self.seen.get(i).is_some_and(|s| s.known)
    }

    /// Whether body `i` in view at `at` is a newcomer to the bot at `me` kept from body `p` out of view.
    pub(super) fn newcomer(&self, i: usize, at: [f64; 3], p: usize, me: [f64; 3]) -> bool {
        let Some(s) = self.seen.get(p).map(|s| s.at) else {
            return false;
        };
        let far = |q: [f64; 3]| (q[0] - me[0]).hypot(q[2] - me[2]);
        self.in_view(i)
            && (GLANCE..self.foes[p].gone).contains(&self.foes[i].shown)
            && far(at) < NEAR * far(s)
            && (at[0] - me[0]) * (s[0] - me[0]) + (at[2] - me[2]) * (s[2] - me[2]) > 0.0
    }

    /// Its hits from seat `i` in the last `SHOT_BY` seconds, one a tick.
    fn hits_in(&self, i: usize) -> usize {
        self.foes.get(i).map_or(0, |f| f.ages.iter().filter(|&&a| a < SHOT_BY).count())
    }
}
