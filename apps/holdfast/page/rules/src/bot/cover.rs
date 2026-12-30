//! Where a bot hides, how it gets there, and when it gives a hiding spot up.
use super::character::Style;
use super::moving::walks_straight;
use super::targets::SHOT_BY;
use super::{Body, Bot, BotRules, Phase, Run};
use crate::aim::{toward, AIM};
use crate::movement::{hill, posture, spawn, MoveState, Stance, World, CROUCH_SPEED, GRAVITY, JOG, TICK};
use crate::nav::Nav;
use crate::sense::{cover, cover_where, shows_any, Cover};

/// Cover further than this on foot, metres, is not a step or two away.
pub(super) const COVER: f64 = 4.0;
/// A cover spot: where, whether it hides there, the spot beside to fire from, its place (`u32::MAX` for a
/// den).
type Spot = ([f64; 3], bool, Option<[f64; 3]>, u32);
/// How near its spot between bursts it stops, metres: it is there.
pub(super) const AT_SPOT: f64 = 0.4;
/// The pace, m/s, and the start, seconds, a run to a hiding spot is allowed: the jog's slowest way, the
/// back diagonal at 3.1 m/s, and the step up to it.
const RUN_PACE: f64 = 3.0;
const RUN_START: f64 = 0.2;
/// The crouch's slowest way, m/s, as `RUN_PACE` is the jog's.
const CROUCH_PACE: f64 = RUN_PACE * CROUCH_SPEED / JOG;
/// The most seconds a bot at its hiding spot waits to be down before its time there runs: getting down
/// takes 0.26 s.
pub(super) const GET_DOWN: f64 = 0.5;
pub(super) fn run_cap(off: f64, grade: f64) -> f64 {
    off / (RUN_PACE * hill(grade)) + RUN_START
}

/// A spot whose run it gave up may be taken again once it has been farther than `GIVEN_UP_AWAY` metres
/// from it for `GIVEN_UP_LAPSE` seconds on end: the fight it was given up in has moved on.
pub(super) const GIVEN_UP_AWAY: f64 = 2.0 * COVER;
pub(super) const GIVEN_UP_LAPSE: f64 = 10.0;
/// Metres about a spot whose run it gave up that are given up with it: the wall the walking map misses
/// blocks them too.
const GIVEN_UP_NEAR: f64 = 1.0;

/// Whether a body crouched at `at` is hidden from the eye `threat`: none of it shows.
pub(super) fn hidden_from(w: &World, at: [f64; 3], threat: [f64; 3]) -> bool {
    hidden_at(w, at, threat, Stance::Crouch)
}

/// Whether a walk from `me` to `to` ends over half a metre nearer `threat` (an eye) and is seen from it on
/// the way, standing, from its first steps on (where it stands is in view already).
pub(super) fn walk_shown(w: &World, me: &MoveState, to: [f64; 3], threat: [f64; 3]) -> bool {
    let nearer = (to[0] - threat[0]).hypot(to[2] - threat[2]) < (me.x - threat[0]).hypot(me.z - threat[2]) - 0.5;
    nearer
        && [0.25, 0.5, 0.75].iter().any(|&f| {
            !hidden_at(
                w,
                [me.x + (to[0] - me.x) * f, me.y + (to[1] - me.y) * f, me.z + (to[2] - me.z) * f],
                threat,
                Stance::Stand,
            )
        })
}

/// Whether a body in stance `st` at `at` is hidden from the eye `threat`: none of it shows.
pub(super) fn hidden_at(w: &World, at: [f64; 3], threat: [f64; 3], st: Stance) -> bool {
    let mv = MoveState { eye: st.eye(), stance: st, ..spawn(at[0], at[1], at[2]) };
    !shows_any(w, threat, &mv, toward(at, threat).0, &Default::default())
}

impl Bot {
    /// Cover chosen against one body is given up with it, along with the rest of the move made against it.
    pub(super) fn drop_cover(&mut self) {
        (self.cover, self.hide, self.peek, self.den, self.against, self.hid_from) =
            (None, false, None, None, self.target, None)
    }

    /// A run to its hiding spot not made in time.
    pub(super) fn give_up_run(&mut self) {
        let (from, den) = (self.hid_from.or(self.target), self.den);
        self.given_up.extend(self.cover.map(|c| (from, c, 0.0)));
        self.drop_cover();
        self.den = den;
    }

    /// A tick on the runs it gave up: a spot it has been far from for `GIVEN_UP_LAPSE` on end may be taken
    /// again, and one given up against a body now dead (None in `others`) at once.
    pub(super) fn lapse_given_up(&mut self, me: &MoveState, others: &[Option<Body>]) {
        self.given_up.retain_mut(|g| {
            g.2 = if (g.1[0] - me.x).hypot(g.1[2] - me.z) > GIVEN_UP_AWAY { g.2 + TICK } else { 0.0 };
            g.2 < GIVEN_UP_LAPSE
        });
        self.given_up.retain(|g| g.0.is_none_or(|i| others.get(i).is_none_or(Option::is_some)));
    }

    #[cfg(test)]
    /// Hiding between bursts: the spot it hides at, and the one it means to fire from next when that is
    /// another.
    pub fn hiding(&self) -> Option<([f64; 3], Option<[f64; 3]>)> {
        self.cover.filter(|_| self.phase == Phase::Move && self.hide).map(|c| (c, self.peek))
    }

    /// Cover to break to against a shooter out of view (its believed eye `threat`).
    pub(super) fn back_cover(&mut self, nav: &Nav, w: &World, me: &MoveState, threat: [f64; 3]) -> Option<Cover> {
        let at = |q: u32| {
            let q = nav.places[q as usize];
            [q.x, q.y, q.z]
        };
        let low = posture(me.stood()) < Stance::Stand.eye() - 0.1;
        let p = nav.near(me.x, me.y, me.z)?;
        let ok = |c: Cover| {
            self.may_take(w, at(c.hide), c.hide == p, true, self.target) && self.fires_from(w, at(c.peek), threat)
        };
        let straight = cover_where(nav, w, p, threat, 2.0 * COVER, |c| {
            (if c.hide == p { !low } else { nav.straight(p, c.hide) }) && ok(c)
        });
        if straight.is_some() {
            return straight;
        }
        // With none straight on, the nearest by the nav's way there, kept for the walk (see `way_point`).
        let c = cover_where(nav, w, p, threat, 2.0 * COVER, |c| c.hide != p && ok(c))?;
        self.hide_way = nav.route_with(p, c.hide, 0, false)?;
        Some(c)
    }

    /// The next place on the nav's way to the nearest spot within `COVER` on foot, not where it stands,
    /// that hides it from `threat` (an eye) and from every body that hit it lately.
    pub(super) fn way_to_cover(&mut self, nav: &Nav, w: &World, me: &MoveState, threat: [f64; 3]) -> Option<[f64; 3]> {
        let at = |q: u32| {
            let q = nav.places[q as usize];
            [q.x, q.y, q.z]
        };
        let p = nav.near(me.x, me.y, me.z)?;
        let on = |way: &[u32]| way.iter().position(|&q| q == p).filter(|&i| i + 1 < way.len());
        let holds = on(&self.hide_way).is_some()
            && self
                .hide_way
                .last()
                .is_some_and(|&e| hidden_from(w, at(e), threat) && self.may_take(w, at(e), false, true, self.target));
        if !holds {
            self.hide_way.clear();
            let c = cover_where(nav, w, p, threat, COVER, |c| {
                c.hide != p && self.may_take(w, at(c.hide), false, true, self.target)
            })?;
            // On foot, as the cover was found: facing the threat it does not turn to climb or vault.
            self.hide_way = nav.route_with(p, c.hide, 0, false)?;
        }
        on(&self.hide_way).map(|i| at(self.hide_way[i + 1]))
    }

    /// Whether a body in stance `st` at `at` is hidden from every body but `t` that hit it in the last
    /// `SHOT_BY` seconds out of its view.
    pub(super) fn unseen_by_others(&self, w: &World, at: [f64; 3], t: Option<usize>, st: Stance) -> bool {
        (0..self.foes.len())
            .filter(|&j| Some(j) != t && self.foes[j].hit < SHOT_BY && self.seen[j].known && !self.in_view(j))
            .all(|j| self.believed_eyes(j).all(|e| hidden_at(w, at, e, st)))
    }

    /// Whether a body hiding at `c` shows where it stands, crouched, to its target `t` or to a body that
    /// hit it from out of view while `c` hides it.
    pub(super) fn shown_short(&self, w: &World, me: &MoveState, c: [f64; 3], t: usize) -> bool {
        let hid = |at: [f64; 3]| {
            self.believed_eyes(t).all(|e| hidden_at(w, at, e, Stance::Crouch))
                && self.unseen_by_others(w, at, Some(t), Stance::Crouch)
        };
        self.hide && !hid([me.x, me.y, me.z]) && hid(c)
    }

    /// Fighting its target (its eye `threat`) while hit from out of view.
    pub(super) fn fight_cover(&self, nav: &Nav, w: &World, me: &MoveState, threat: [f64; 3]) -> Option<(Cover, bool)> {
        let at = |q: u32| {
            let q = nav.places[q as usize];
            [q.x, q.y, q.z]
        };
        let low = posture(me.stood()) < Stance::Stand.eye() - 0.1;
        let p = nav.near(me.x, me.y, me.z)?;
        let there = |q: u32| {
            let a = at(q);
            (a[0] - me.x).hypot(a[2] - me.z) <= AT_SPOT
        };
        cover(nav, w, p, threat, COVER)
            .filter(|c| {
                (if c.hide == p || there(c.hide) {
                    !low && (c.hide == p || nav.straight(p, c.hide))
                } else {
                    nav.straight(p, c.hide)
                }) && c.peek != c.hide
                    && self.may_take(w, at(c.hide), c.hide == p, true, self.target)
            })
            .map(|c| (c, self.fires_from(w, at(c.peek), threat)))
    }

    /// About to stop to fire where it may not (see `fires_here`): cover as between bursts, else a step
    /// aside.
    pub(super) fn cover_from_others(
        &mut self,
        nav: &Nav,
        w: &World,
        me: &MoveState,
        threat: [f64; 3],
        r: &BotRules,
    ) -> bool {
        let was = (self.phase, self.phase_for);
        self.take_cover(nav, w, me, threat, false, r);
        let stays = self.cover.is_none() && self.target.is_some_and(|t| self.foes[t].hit < SHOT_BY);
        if stays {
            (self.phase, self.phase_for) = was
        }
        !stays
    }

    /// Whether a body crouched at `at` is hidden from every body that hit it in the last `SHOT_BY`
    /// seconds.
    fn unseen_by_shooters(&self, w: &World, at: [f64; 3]) -> bool {
        self.shooters.iter().all(|&s| hidden_from(w, at, s))
    }

    /// Seconds its view takes to settle on its target after a move of its own.
    fn settling(&self) -> f64 {
        AIM.settle[0] + (AIM.settle[1] - AIM.settle[0]) * self.skill
    }

    /// Stops to shoot: a burst or two from here, crouched now and then at range where `low_sees` (a
    /// crouched eye here sees its target).
    pub(super) fn settle(&mut self, far: f64, low_sees: bool, closes: bool, r: &BotRules) {
        // Just moved, it gives its view a moment to settle on the target before the burst, as its own move
        // put it off; not from a peek back, which held its view on the target before it showed.
        self.steady = if self.phase == Phase::Move && !self.peeked() { self.settling() } else { 0.0 };
        // On its way in (`closes`), one burst a stop, then on; the coin is drawn all the same.
        let two = self.rng.next() < 0.5 && !closes;
        (self.phase, self.bursts, self.restyled) = (Phase::Settle, 1 + two as u32, false);
        // Its style says: crouched for a crouch, half the time at cover; on the move and at point blank, as
        // its habit.
        if far > r.taps {
            self.rng.next();
        }
        self.crouch = low_sees
            && if far <= r.point_blank || self.style == Style::Run {
                self.habit.next() < self.habits.low
            } else {
                match self.style {
                    Style::Crouch => true,
                    Style::Cover => self.styles.next() < 0.5,
                    _ => false,
                }
            };
    }

    /// Seconds drawn from `span` for its phase; a time hidden (`from_arrival`) is counted from when it is
    /// there and down.
    pub(super) fn time_for(&mut self, span: [f64; 2], from_arrival: bool) -> f64 {
        self.ran = from_arrival.then_some(Run { s: 0.0, cap: None, there: None });
        self.rng.range(span[0], span[1])
    }

    /// A tick off its phase's time; `run`, while it hides, how far off its spot it is, metres, and whether
    /// it is down.
    pub(super) fn tick_time(&mut self, run: Option<(f64, bool)>, way: impl FnOnce() -> (f64, f64)) -> bool {
        let mut gave_up = false;
        if let (Some(mut x), Some((off, down))) = (self.ran.take(), run) {
            let mut cap = *x.cap.get_or_insert_with(|| {
                let (grade, drop) = way();
                run_cap(off, grade) + (2.0 * drop.max(0.0) / GRAVITY).sqrt()
            });
            // Kept down on its way (see `ducks`), it covers ground at the crouch's pace: each such tick
            // adds what it lost.
            if x.there.is_none() && down {
                cap += TICK * (1.0 - CROUCH_PACE / RUN_PACE);
                x.cap = Some(cap)
            }
            if x.there.is_none() && off <= AT_SPOT {
                x.there = Some(x.s)
            }
            x.s += TICK;
            match x.there {
                Some(at) if !down && x.s <= at + GET_DOWN => self.ran = Some(x),
                Some(_) => {}
                None if x.s <= cap => self.ran = Some(x),
                None => {
                    #[cfg(test)]
                    {
                        self.reacts.run_capped += 1
                    }
                    gave_up = true
                }
            }
        }
        if self.ran.is_none() {
            self.phase_for -= TICK
        }
        gave_up
    }

    /// Between bursts: to cover a step or two away, behind it to reload or when it fires from beside it
    /// already, else beside it to fire from.
    pub(super) fn take_cover(
        &mut self,
        nav: &Nav,
        w: &World,
        me: &MoveState,
        threat: [f64; 3],
        reload: bool,
        r: &BotRules,
    ) {
        self.take_cover_from(nav, w, me, threat, reload, false, self.target, r)
    }

    /// As `take_cover`, hiding from body `from` (eye `threat`), which may be another than its target;
    /// `hurt`, it hides behind cover as for a reload and never makes for the spot beside it to fire from.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn take_cover_from(
        &mut self,
        nav: &Nav,
        w: &World,
        me: &MoveState,
        threat: [f64; 3],
        reload: bool,
        hurt: bool,
        from: Option<usize>,
        r: &BotRules,
    ) {
        let found = self.cover_spot(nav, w, me, threat, reload, hurt, from);
        self.take_spot(found, from, r)
    }

    /// The spot `take_cover_from` goes to, and whether one was searched past as shown on the walk.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn cover_spot(
        &self,
        nav: &Nav,
        w: &World,
        me: &MoveState,
        threat: [f64; 3],
        reload: bool,
        hurt: bool,
        from: Option<usize>,
    ) -> (Option<Spot>, bool) {
        let at = |q: u32| {
            let q = nav.places[q as usize];
            [q.x, q.y, q.z]
        };
        let here = nav.near(me.x, me.y, me.z);
        // Reloading, it keeps off a walk at a gun that sees it while it has room to reload on the move
        // instead (see `keeps_off`): cover so kept off is searched past for the nearest it may walk to.
        let shy = reload && self.keeps_off(nav, me);
        let kept_off = std::cell::Cell::new(false);
        let off = |q: u32| (at(q)[0] - me.x).hypot(at(q)[2] - me.z);
        // Low already (crouched, or still rising: the stance asked for is not the body's height) where it
        // would duck, it changes nothing by ducking: it steps aside instead.
        let low = posture(me.stood()) < Stance::Stand.eye() - 0.1;

        // What a cover gives: Err(()) for no move (it steps aside), else the spot it goes to, whether it
        // hides there, the spot beside to fire from and the place, or None where it may not go.
        let pick = |p: u32, c: Cover| -> Result<Option<([f64; 3], bool, Option<[f64; 3]>, u32)>, ()> {
            // A spot to fire from within a step is no move: it ducks behind, or from behind steps back
            // out.
            let fires = self.fires_from(w, at(c.peek), threat);
            let hide = reload
                || hurt
                || !fires
                || (off(c.peek) < 1.0 && (c.hide == c.peek || off(c.hide) > 0.4 || off(c.peek) <= 0.4));
            let q = if hide { c.hide } else { c.peek };
            // Nor is a spot to fire from that it reaches, in any stance, before it has gone half a metre
            // (it stops 0.4 m short) a move.
            if (off(q) <= 0.4 && low && !reload && !hurt) || (!hide && off(q) < 0.9) {
                return Err(());
            }
            let ok = (q == p || nav.straight(p, q)) && self.may_take(w, at(q), q == p, hide, from);
            let shown = ok && shy && walk_shown(w, me, at(q), threat);
            kept_off.set(kept_off.get() || shown);
            Ok((ok && !shown).then(|| (at(q), hide, (hide && c.peek != c.hide && fires).then(|| at(c.peek)), q)))
        };
        let spot = here.and_then(|p| {
            cover_where(nav, w, p, threat, COVER, |c| !matches!(pick(p, c), Ok(None)))
                .and_then(|c| pick(p, c).ok().flatten())
        });
        // No cover a step away: back to the spot it last hid at, when that is near, it is not there, it can walk there in a straight line, and it hides it from this threat.

        let spot = spot.or_else(|| {
            self.den
                .filter(|&d| {
                    let off = (d[0] - me.x).hypot(d[2] - me.z);
                    (0.4..=2.0 * COVER).contains(&off)
                        && walks_straight(nav, me, d)
                        && hidden_from(w, d, threat)
                        && self.may_take(w, d, off <= 0.4, true, from)
                })
                .filter(|&d| {
                    let shown = shy && walk_shown(w, me, d, threat);
                    kept_off.set(kept_off.get() || shown);
                    !shown
                })
                .map(|d| (d, true, None, u32::MAX))
        });
        (spot, kept_off.get())
    }

    /// Makes for `spot` as found by `cover_spot`; with none it steps about where it stands.
    pub(super) fn take_spot(&mut self, (spot, kept_off): (Option<Spot>, bool), from: Option<usize>, r: &BotRules) {
        self.shied |= kept_off && spot.is_none();
        self.peek = spot.and_then(|s| s.2);
        self.step_for = 0.0;
        #[cfg(test)]
        {
            self.reacts.chosen += 1
        }
        let hide = spot.is_some_and(|s| s.1);
        (self.phase, self.phase_for, self.cover, self.hide, self.stuck, self.against, self.hid_from) = (
            Phase::Move,
            self.time_for(if hide { r.hide } else { r.side }, hide),
            spot.map(|s| s.0),
            hide,
            0.0,
            self.target,
            from,
        );
        self.side = if self.rng.next() < 0.5 { -1.0 } else { 1.0 };
        // With no spot it steps about where it stands: the way under way keeps its clock, so one held by a
        // wall the grid misses is still found stuck, and the ways that gained nothing here stay marked.
        if spot.is_some() {
            (self.way, self.failed) = (None, Vec::new())
        }
    }

    /// Whether it may make for `at` as cover against body `from`, to hide at when `hide`.
    pub(super) fn may_take(&self, w: &World, at: [f64; 3], here: bool, hide: bool, from: Option<usize>) -> bool {
        let gave_up = self.given_up.iter().any(|g| {
            g.0 == from && (g.1[0] - at[0]).hypot(g.1[2] - at[2]) < GIVEN_UP_NEAR && (g.1[1] - at[1]).abs() < 2.0
        });
        (here || !gave_up) && (!hide || self.unseen_by_shooters(w, at))
    }
}
