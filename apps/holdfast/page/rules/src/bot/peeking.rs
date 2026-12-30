//! How a bot comes out of cover to fire, and when it lets a peek go.
use super::cover::{hidden_at, COVER};
use super::moving::nearest_place;
use super::targets::SHOT_BY;
use super::{Bot, BotRules};
use crate::aim::toward;
use crate::movement::{spawn, MoveState, Stance, World, TICK};
use crate::nav::Nav;
use crate::player::eye_point;
use crate::sense::{clear, exposed};

/// Seconds between looks for a place to fire from while it waits hidden for want of one (see `come_out`).
pub(super) const WAIT: f64 = 0.1;

/// A body stood at `at`.
pub(super) fn stood_at(at: [f64; 3]) -> MoveState {
    spawn(at[0], at[1], at[2])
}

impl Bot {
    /// Whether it showed itself to its target at a peek back this tick or the last, its view held on it
    /// before it showed.
    pub(super) fn peeked(&self) -> bool {
        self.peek_back.is_some_and(|p| p.1 <= TICK && self.target == Some(p.0))
    }

    /// Whether it let the press of body `i` go after a peek that found it gone, and no hit of its has come
    /// since.
    pub(super) fn peek_gave_up(&self, i: usize) -> bool {
        self.peek_done.iter().any(|&(j, since)| j == i && self.foes.get(i).is_some_and(|f| f.hit > since))
    }

    /// Lets the press of body `i` go after a peek (see `peek_gave_up`), keeping those of the others it
    /// gave up.
    pub(super) fn give_up_peek(&mut self, i: usize) {
        self.peek_done.retain(|p| p.0 != i);
        self.peek_done.push((i, 0.0));
        (self.peek_at, self.peek_on) = (None, None);
    }

    /// Whether at `at` only the crouch hides it from the bodies out of view that press it: there it keeps
    /// down.
    pub(super) fn ducks(&self, w: &World, at: [f64; 3]) -> bool {
        let pressing: Vec<usize> = (0..self.foes.len()).filter(|&i| self.presses(i)).collect();
        let last = pressing.iter().map(|&i| self.foes[i].hit).fold(f64::INFINITY, f64::min);
        let new = |i: usize| {
            self.foes[i].shown < last
                && self.seen.get(i).is_some_and(|s| pressing.iter().any(|&p| self.newcomer(i, s.at, p, at)))
        };
        if (0..self.foes.len()).any(new) {
            return false;
        }
        let eyes = self.pressing_eyes();
        !eyes.is_empty()
            && eyes.iter().all(|&e| hidden_at(w, at, e, Stance::Crouch))
            && !eyes.iter().all(|&e| hidden_at(w, at, e, Stance::Stand))
    }

    /// Whether it may fire on its target (its eye `threat`) stood at `at`.
    pub(super) fn fires_from(&self, w: &World, at: [f64; 3], threat: [f64; 3]) -> bool {
        let unseen = || {
            (0..self.foes.len())
                .filter(|&j| {
                    Some(j) != self.target && self.foes[j].hit < SHOT_BY && self.seen[j].known && !self.in_view(j)
                })
                .map(|j| self.believed_eye(j))
        };
        if unseen().next().is_none() {
            return true;
        }
        let yaw = toward(at, threat).0;
        let body = stood_at(at);
        unseen().all(|e| exposed(w, e, &body, yaw) <= 0.25) && clear(w, eye_point(&body, yaw, w), threat)
    }

    /// Whether it may fire on its target (its eye `threat`) where it stops, which is where it stands: `cover` can be
    /// a spot from long before.
    pub(super) fn fires_here(&self, w: &World, me: &MoveState, threat: [f64; 3]) -> bool {
        self.fires_from(w, [me.x, me.y, me.z], threat)
    }

    /// Whether stood at `at` it sees `threat` (an eye) and may fire on it (see `fires_from`).
    pub(super) fn sees_from(&self, w: &World, at: [f64; 3], threat: [f64; 3]) -> bool {
        clear(w, eye_point(&stood_at(at), toward(at, threat).0, w), threat) && self.fires_from(w, at, threat)
    }

    /// Its time behind cover up: out to fire on its target.
    pub(super) fn come_out(&mut self, nav: &Nav, w: &World, threat: [f64; 3], r: &BotRules) {
        let mut bent = None;
        let found = self
            .peek
            .filter(|&p| self.fires_from(w, p, threat))
            .or_else(|| self.cover.filter(|&c| self.sees_from(w, c, threat)))
            // Behind cover taller than it, up where it hid is blind.
            .or_else(|| {
                let at = |q: u32| {
                    let q = nav.places[q as usize];
                    [q.x, q.y, q.z]
                };
                let c = self.cover?;
                let from = nav.near(c[0], c[1], c[2])?;
                let hit_at = self.target.map(|t| self.foes[t]).filter(|f| f.hit < SHOT_BY).map(|f| f.hit_at);
                let fresh = |p: [f64; 3]| hit_at.is_none_or(|h| (h[0] - p[0]).hypot(h[2] - p[2]) > 1.0);
                let q = nearest_place(nav, from, COVER, |q| {
                    fresh(at(q))
                        && self.sees_from(w, at(q), threat)
                        && self.may_take(w, at(q), false, false, self.target)
                })?;
                // Not straight on, it walks the nav's way there (see `way_point`).
                if !nav.straight(from, q) {
                    bent = nav.route_with(from, q, 0, false)
                }
                Some(at(q))
            })
            .or_else(|| self.cover.filter(|&c| self.fires_from(w, c, threat)));
        let Some(at) = found else {
            self.phase_for = WAIT;
            return;
        };
        if let Some(way) = bent {
            self.hide_way = way
        }
        (self.cover, self.crouch, self.peek) = (Some(at), false, None);
        (self.hide, self.phase_for, self.stuck) = (false, self.time_for(r.hold, false), 0.0);
    }
}
