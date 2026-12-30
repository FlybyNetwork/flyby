//! A bot's whole choice of a tick, from what it knows to what it presses.
use super::aiming::{lead, open_yaw, AFTER_KILL, KILL_LOW, OPEN_VIEW};
use super::character::{skill_share, style_for, Style, Temper};
use super::cover::{hidden_at, hidden_from, walk_shown, AT_SPOT, COVER};
use super::firing::{held_fire, hurried, reload_after, BURST_FOR, EDGE, EDGE_FOR, REACT_DELAY};
use super::moving::{
    away, ground, home_step, next_to, plan, steepest, walks_straight, CLIMB_OFF, HUNT_FARTHER, HUNT_LONGER,
};
use super::peeking::WAIT;
use super::targets::{near_miss, PRESS_KEEP, SHOT_BY};
use super::{Body, Bot, BotRules, Feet, Phase, Trail, NO_FOE, REGAIN, SIDE_HOLD, SPELL};
use crate::aim::{aim, off_by, react_seen, reaction, toward, Aim, AimRules, AIM};
use crate::ballistics::{spent_before, ROUND};
use crate::damage::MAX_HEALTH;
use crate::gun::view_turn;
use crate::hear::{self, Heard, HEAR};
use crate::hitbox::body as shape;
use crate::input::{PlayerInput, ADS, FIRE, JUMP, MANTLE, RELOAD, SPRINT, WALK};
use crate::movement::{posture, spawn, swimming, MoveState, Stance, World, TICK};
use crate::nav::Nav;
use crate::player::{eye_point, wrap_yaw, Player, PITCH_LIMIT};
use crate::sense::{clear, cover, cover_where, look, Cover, Seen, SENSE};

/// Where a leg toward a far goal may end, as parts of the longest leg: the first with ground under it and
/// a way to it.
const LEGS: [f64; 4] = [1.0, 0.75, 0.5, 0.25];

/// What the view is turned to when it is on no body.
const AHEAD: u32 = u32::MAX;

/// Seconds for its pull against the gun's kick to catch up most of the way: a hand follows the kick it
/// sees, late.
const RECOIL_LAG: f64 = 0.12;
/// A person pulls before the view is quite on: beyond point blank a bot fires within this many times the
/// window its hand settles to (people's first shots land well off the middle).
const TRIGGER: f64 = 4.0;
/// Holding the trigger it keeps it down while its view is within this many times the window it opens fire
/// on.
const SPRAY_OFF: f64 = 6.0;
/// But at most this far off, rad (20 degrees), unless it would open fire so: as far as its own strafe
/// slides a body two metres off across its view before its hand answers (0.2 s at 3.5 m/s).
const SPRAY_MOST_OFF: f64 = 0.35;
/// How many times `AIM`'s reaction a bot of the least and the most skill takes to a target that comes into
/// view; one hit in the last `SHOT_BY` is alert, and takes `AIM`'s own at most.
const REACTS: [f64; 2] = [2.2, 0.7];
/// The same at most for one a round of a shooter it knows of went close by in the last `SHOT_BY`; and the
/// chance each such round has it change how it takes its shots, as a hit does.
const MISSED_REACT: f64 = 1.25;
const MISSED_HEED: f64 = 0.35;
/// No reaction to a new sight is shorter, seconds: a person's quickest.
const REACT_LEAST: f64 = 0.15;

/// The round it keeps back for a quick reload.
const KEPT_BACK: f64 = 1.0;

/// The longest burst a bot sprays (see `burst`): the most it pulls on at a body it has not seen die at
/// point blank.
pub(super) const SPRAY_MOST: u32 = 8;

/// The chance a bot whose target dies mid-burst pulls on before it sees the death, and that moment as a share
/// of its reaction (`reaction`).
const TRAIL: f64 = 0.45;
pub(super) const TRAIL_FOR: f64 = 1.5;
/// Seconds on at its speed a run-firing bot looks ahead for its target still in view.
const RUN_LOOK: f64 = 0.3;
/// Metres past `close` a bot that was inside it must be before it closes in again: a step back over the
/// line, then one on, would rock it in place.
const CLOSE_SLACK: f64 = 2.0;
/// The cosine off square to the way away within which a walk away's leg is not taken as closing on the
/// enemy.
const ALONG: f64 = 0.25;
/// A peek back at a body that presses it.
const PEEK_ON: f64 = 0.1;
const PEEK_WAIT: [f64; 3] = [0.0, 0.15, 0.3];
pub(super) const PEEK_SHOW: f64 = 0.4;
/// Seconds of a peek's turn that never brings its view to rest on the body before it lets the press go and
/// hunts.
pub(super) const PEEK_TURN: f64 = 2.0;
/// Seconds of a reaction to a body that shows where a peek back holds its view: an angle held on a known
/// body. Shown within `PRIMED_FOR` seconds of its last peek.
const PRIMED: AimRules = AimRules { react: [0.03, 0.1], ..AIM };
pub(super) const PRIMED_FOR: f64 = 0.5;
/// Metres short of a hide spot that shows it standing at which it ducks.
const DUCK_IN: f64 = 1.0;

impl Bot {
    #[allow(clippy::too_many_arguments)]
    pub(super) fn decide(
        &mut self,
        w: &World,
        nav: &Nav,
        home: [f64; 2],
        me: &Player,
        own: usize,
        others: &[Option<Body>],
        tick: u32,
        may_plan: &mut bool,
        r: &BotRules,
    ) -> PlayerInput {
        self.new_tick();
        self.why = "";

        let mut out = PlayerInput {
            tick,
            buttons: 0,
            stance: Stance::Stand,
            forward: 0.0,
            right: 0.0,
            yaw: self.aim.yaw,
            pitch: self.aim.pitch,
        };

        if std::mem::take(&mut self.fresh) {
            (self.aim, self.heading) = (Aim::default(), me.yaw);
            self.aim.yaw = me.yaw;
            (self.seen, self.heard, self.place_in) = (Vec::new(), Vec::new(), Vec::new());
            (self.target, self.walk, self.fails, self.homeward, self.side_for, self.side_since, self.short, self.way) =
                (None, None, 0, 0.0, 0.0, SIDE_HOLD, 0, None);
            self.failed.clear();
            self.step_for = 0.0;
            (self.phase, self.engaged, self.since_shot) = (Phase::Settle, false, SPELL);
            (self.cover, self.hide, self.peek, self.den, self.against, self.flee) =
                (None, false, None, None, None, false);
            (self.hid_to_reload, self.shied, self.ran) = (false, false, None);
            (self.foes, self.turning, self.kill_view, self.shooters, self.held, self.won_near, self.hunt_flat) =
                (Vec::new(), None, None, Vec::new(), 0.0, None, None);
            (self.given_up, self.hid_from) = (Vec::new(), None);
            self.hits.clear();
            self.heed.clear();
            (self.comp, self.watch_at, self.steady, self.lost, self.lost_run, self.firing, self.fired_at, self.trail) =
                ([0.0; 2], None, 0.0, 0.0, false, None, None, None);
            (self.style, self.restyle, self.restyled) = (Style::Stand, None, false);
            (self.peek_back, self.peek_for, self.peek_at, self.peek_done, self.peek_on) =
                (None, [0.0; 4], None, Vec::new(), None);
            // A moment to take the place in.
            self.rest = self.rng.range(0.2, 0.8);
        }
        if let Some(p) = self.peek_back.as_mut() {
            p.1 += TICK
        }

        if let Some(p) = self.peek_on.as_mut() {
            p.1 += TICK
        }
        for p in self.peek_done.iter_mut() {
            p.1 += TICK
        }
        let primed = self.peek_back.filter(|p| p.1 <= PRIMED_FOR).map(|p| p.0);
        // The gun's kick turns its view as it turns a player's: the hand only pulls back against it.
        let turn = view_turn(&me.gun, me.ads, me.mv.traverse.is_some(), TICK);
        self.aim.yaw = wrap_yaw(self.aim.yaw - turn.0);
        self.aim.pitch = (self.aim.pitch + turn.1).clamp(-PITCH_LIMIT, PITCH_LIMIT);
        self.seen.resize(others.len(), Seen::default());
        self.heard.resize(others.len(), Heard::default());
        self.place_in.resize(others.len(), 0.0);
        self.foes.resize(others.len(), NO_FOE);
        let eye = eye_point(&me.mv, self.aim.yaw, w);
        // The hand is steadier crouched and in the sights, and shakier for a while after a sprint.
        let crouched = me.mv.stood() < (Stance::Stand.eye() + Stance::Crouch.eye()) / 2.0;
        self.aim.hold = if crouched { 0.55 } else { 1.0 } * if me.ads > 0.5 { 0.6 } else { 1.0 };
        if me.mv.sprinting {
            self.aim.rush = self.aim.rush.max(1.0)
        }
        self.aim.fine = 0.0;
        let far_to = |at: [f64; 3]| (at[0] - me.mv.x).hypot(at[2] - me.mv.z);

        // Killed by its own round, a body holds its view a while, as a person looks over what it shot.
        if let Some(s) = self.kill_of.take().and_then(|t| self.seen.get(t)).filter(|s| s.known) {
            (self.kill_view, self.kill_yaw) = (Some((s.at, AFTER_KILL)), None)
        }
        // Listening, every tick: steps drown in the din of all sounds, a shot only in other shots.
        let mine = hear::own(hear::steps(w, &me.mv, me.yaw), &HEAR);
        let place = |o: &Body| [o.mv.x, o.mv.y, o.mv.z];
        // Each body's steps once, and none past the loudest steps' reach, where `loudness` is nothing
        // whatever they are.
        let steps: Vec<f64> = others
            .iter()
            .map(|o| {
                o.as_ref()
                    .filter(|o| hear::apart(eye, place(o)) < hear::STEPS_SPRINT)
                    .map_or(0.0, |o| hear::steps(w, o.mv, o.yaw))
            })
            .collect();
        let louds: Vec<f64> = others
            .iter()
            .zip(&steps)
            .map(|(o, &s)| {
                o.as_ref()
                    .map_or(0.0, |o| hear::loudness(eye, place(o), s).max(hear::shot_loudness(eye, place(o), o.shot)))
            })
            .collect();
        let shots: Vec<f64> =
            others.iter().map(|o| o.as_ref().map_or(0.0, |o| hear::shot_loudness(eye, place(o), o.shot))).collect();
        let looking = (tick as usize + own).is_multiple_of(r.look_every as usize);
        for (i, o) in others.iter().enumerate() {
            let Some(o) = o else {
                (self.seen[i], self.heard[i], self.place_in[i]) = (Seen::default(), Heard::default(), 0.0);
                continue;
            };
            let was = self.seen[i].at;
            let mut is_heard =
                hear::hear(&mut self.heard[i], eye, place(o), steps[i], hear::din(&louds, i, mine), &HEAR);
            let bang =
                o.shot > 0.0 && hear::bang(&mut self.heard[i], eye, place(o), o.shot, hear::din(&shots, i, 0.0), &HEAR);
            is_heard |= bang;
            self.place_in[i] -= TICK;
            // A sound says roughly where, now and then; it never moves a body the bot is looking at.
            if is_heard && self.seen[i].notice < 1.0 && self.place_in[i] <= 0.0 {
                let (off, way) = (
                    (far_to(place(o)) * r.place_off).max(0.5) * self.rng.next(),
                    self.rng.range(0.0, std::f64::consts::TAU),
                );
                hear::heard(&mut self.seen[i], [o.mv.x + off * way.cos(), o.mv.y, o.mv.z + off * way.sin()]);
                self.place_in[i] = r.place_every;
            }
            // Past it from a shooter it knows of, by this shot's sound at the latest: one it knows nothing
            // of tells it nothing.
            if o.shot > 0.0 && self.seen[i].known && near_miss(w, eye, me.mv.y, o) {
                self.foes[i].missed = 0.0
            }
            if looking {
                look(
                    &mut self.seen[i],
                    w,
                    eye,
                    self.aim.yaw,
                    self.aim.pitch,
                    o.mv,
                    o.yaw,
                    &o.gait,
                    &SENSE,
                    self.quick,
                    r.look_every as f64 * TICK,
                )
            }
            // Heard or seen anew, it is no longer a guess, nor low for a hit from below.
            if self.seen[i].at != was {
                (self.foes[i].guessed, self.foes[i].low) = (false, 0.0)
            }
        }
        // The side point it found no way to was off a place it knew the body at: lost, or seen again, the
        // body is hunted afresh.
        if self.hunt_flat.is_some_and(|i| !self.seen.get(i).is_some_and(|s| s.known) || self.in_view(i)) {
            self.hunt_flat = None
        }

        let g = &me.gun.def().def;

        // A reload under way, or one it is about to start.
        let (reloading, ammo) = reload_after(me, g);
        let due = reloading || ammo < g.mag * 0.5;
        self.due = due;
        self.hid_to_reload &= due;
        self.shied &= due;
        self.off &= self.phase == Phase::Move;
        // Whether, between bursts at `far` from its target, it walks in on it (see "view:close-in").
        let closes = |b: &Bot, far: f64| {
            b.cover.is_none()
                && far > b.close(r) + (if b.inside { CLOSE_SLACK } else { 0.0 })
                && !b.hid_to_reload
                && !b.shied
                && !b.den.is_some_and(|d| far_to(d) <= 1.0)
        };

        let (before, fighting) = (self.target, self.engaged);
        // `threat` passes over a hit whose shooter is gone.
        let struck = !self.hits.is_empty();
        let target = self.threat(w, others, &me.mv, &me.shown_gait, eye);
        // Its target dead under its fire: now and then it pulls on a moment longer, as a person does
        // before seeing it.
        let firing = self.firing.take();
        if firing.is_none() {
            self.since_shot_feet = Feet::Other
        }
        if struck || (0..others.len()).any(|i| others[i].is_some() && self.in_view(i)) {
            self.trail = None
        } else if let Some((_, f)) = firing.filter(|f| {
            f.1.feet != Feet::Other
                && ammo > KEPT_BACK
                && !reloading
                && others.get(f.0).is_some_and(Option::is_some)
                && self.foes[f.0].gone <= 2.0 * TICK
                && !self.foes.iter().any(|x| x.hit < SHOT_BY)
        }) {
            let by = |v: [f64; 2]| v[0] + (v[1] - v[0]) * self.character.aggression;
            if held_fire(f.far, r) && self.trails.next() < by(EDGE) {
                self.trail = Some(Trail { edge: true, left: self.trails.range(EDGE_FOR[0], by(EDGE_FOR)), ..f });
            }
        } else if let Some((_, f)) = firing.filter(|f| others.get(f.0).is_some_and(Option::is_none)) {
            if f.feet != Feet::Other && self.trails.next() < TRAIL {
                self.trail = Some(Trail {
                    shots: f.shots.min(SPRAY_MOST),
                    left: reaction(&AIM, self.skill, &mut self.trails) * TRAIL_FOR,
                    ..f
                });
            }
        }
        // The hold counts down on every tick, a pull on's too; only a target ends it sooner.
        self.kill_view = self.kill_view.filter(|k| k.1 > TICK).map(|(at, left)| (at, left - TICK));
        // Pulling on, it has not seen the death: nothing else is decided, and its target is the dead until
        // it ends.
        if let Some(out) = self.pull_on(nav, w, me, eye, g, ammo > KEPT_BACK && !reloading, out, r) {
            return out;
        }
        if target != self.target {
            self.inside = false
        }
        self.target = target;
        self.kill_view = self.kill_view.filter(|_| self.target.is_none());
        // Hit by its threat out of view, the newest it knows of it is the way the hit came: it watches
        // there at once.
        if let Some(t) = self.target.filter(|&t| self.foes[t].hit == 0.0 && !self.in_view(t)) {
            (self.watch_at, self.known_at) = (Some(self.seen[t].at), self.seen[t].at)
        }
        // A new target is fought afresh: a stop, a burst sized to it and cover against it. A walk away
        // from the last is no walk away from this one.
        if self.target != before {
            (self.engaged, self.side_for, self.watch_at, self.flee) = (false, 0.0, None, false);
            if self.target.is_some_and(|t| self.in_view(t)) {
                self.phase = Phase::Settle
            }
        }

        // Cover is chosen against one body: with another target, or none, it hides from nothing. A new
        // body out of view with a reload due is hidden from; any other is met afresh.
        if self.against != self.target {
            self.drop_cover();
            if self.phase == Phase::Move {
                match self.target {
                    Some(t) if due && !self.in_view(t) => {
                        let e = self.believed_eye(t);
                        self.take_cover(nav, w, &me.mv, e, true, r)
                    }
                    _ => self.phase = Phase::Settle,
                }
            }
        }
        // A noticed shooter out of view, its delay up, now its threat by the ordinary ranking: once, it
        // looks for cover hidden from it with a spot to fire on it from and goes there as to any cover.
        let fought = self.target.filter(|&t| {
            self.in_view(t)
                && self.foes[t].hit < SHOT_BY
                && !others[t].as_ref().is_some_and(|o| self.finishes(t, (o.mv.x - me.mv.x).hypot(o.mv.z - me.mv.z)))
        });
        if let Some(h) = self.heed.iter().copied().find(|h| {
            !h.sought
                && h.wait <= 0.0
                && (self.target == Some(h.by) || (fought.is_some_and(|t| t != h.by) && self.seek_in <= 0.0))
                && !self.in_view(h.by)
        }) {
            let at = |q: u32| {
                let q = nav.places[q as usize];
                [q.x, q.y, q.z]
            };
            // Still in a fight with a body in view that hits it, it gets out of the noticed shooter's line
            // and fights on.
            if self.target != Some(h.by) {
                let e = self.believed_eye(h.by);
                let hid = hidden_at(w, [me.mv.x, me.mv.y, me.mv.z], e, Stance::Crouch);
                // With none it can walk to straight, the nearest by the nav's way there (see `way_point`).
                // Finding none, it looks again in `WAIT`.
                let ok = |p: u32, c: Cover| c.hide != p && self.may_take(w, at(c.hide), false, false, Some(h.by));
                let spot = nav.near(me.mv.x, me.mv.y, me.mv.z).filter(|_| !hid).and_then(|p| {
                    cover_where(nav, w, p, e, 2.0 * COVER, |c| ok(p, c) && nav.straight(p, c.hide))
                        .map(|c| (c.hide, None))
                        .or_else(|| {
                            cover_where(nav, w, p, e, 2.0 * COVER, |c| ok(p, c))
                                .and_then(|c| nav.route_with(p, c.hide, 0, false).map(|way| (c.hide, Some(way))))
                        })
                });
                let found = spot.is_some();
                if let Some((c, way)) = spot {
                    if let Some(way) = way {
                        self.hide_way = way
                    }
                    (self.phase, self.phase_for, self.cover, self.hide, self.peek) =
                        (Phase::Move, self.time_for(r.hide, true), Some(at(c)), true, None);
                    (self.stuck, self.against, self.walk, self.hid_from) = (0.0, self.target, None, Some(h.by));
                    #[cfg(test)]
                    {
                        self.reacts.cover += 1
                    }
                }
                if let Some(x) = self.heed.iter_mut().find(|x| x.by == h.by).filter(|_| hid || found) {
                    x.sought = true
                }
                if !hid && !found {
                    self.seek_in = WAIT
                }
            } else {
                #[cfg(test)]
                {
                    self.reacts.looked += 1
                }
                if let Some(c) = self.back_cover(nav, w, &me.mv, self.believed_eye(h.by)) {
                    (self.phase, self.phase_for, self.cover, self.hide, self.peek) = (
                        Phase::Move,
                        self.time_for(r.hide, true),
                        Some(at(c.hide)),
                        true,
                        (c.peek != c.hide).then(|| at(c.peek)),
                    );
                    (self.stuck, self.against, self.walk, self.hid_from) = (0.0, self.target, None, Some(h.by));
                    #[cfg(test)]
                    {
                        self.reacts.cover += 1
                    }
                }
                if let Some(x) = self.heed.iter_mut().find(|x| x.by == h.by) {
                    x.sought = true
                }
            }
        }
        // Hit by its threat out of view, or with its threat out of view by another body it does not see
        // (holding a spot or an angle).
        let gone_now = self.phase != Phase::Move
            && self.cover.is_some_and(|c| far_to(c) < 1.0)
            && self.target.is_some_and(|t| self.foes[t].gone > 0.0 && self.foes[t].gone <= 1.5 * TICK);
        // Out at its spot to fire with its target in its eye, or its eye still rising to see it.
        let rising = |t: usize| {
            me.mv.stance == Stance::Stand
                && posture(me.mv.stood()) < posture(Stance::Stand.eye()) - 0.05
                && clear(
                    w,
                    eye_point(
                        &MoveState {
                            eye: Stance::Stand.eye(),
                            stance: Stance::Stand,
                            ..spawn(me.mv.x, me.mv.y, me.mv.z)
                        },
                        self.aim.yaw,
                        w,
                    ),
                    self.believed_eye(t),
                )
        };
        let lining_up = (self.peeked()
            || self.phase == Phase::Move
                && !self.hide
                && self.phase_for > 0.0
                && self.cover.is_some_and(|c| far_to(c) <= AT_SPOT))
            && self.target.is_some_and(|t| (self.seen[t].gone == 0.0 || rising(t)) && self.seen[t].notice < 1.0);
        if self.phase != Phase::Move || self.target != self.against {
            self.peek_hit = false
        }
        let peeking = self.phase == Phase::Move && !self.hide && self.cover.is_some() && self.phase_for > 0.0;
        let put_off = lining_up || (peeking && self.peek_hit);
        self.held_off = if put_off && (self.held_off > 0.0 || self.target.is_some_and(|t| self.foes[t].hit == 0.0)) {
            self.held_off + TICK
        } else {
            0.0
        };
        // On its way to cover from another body that it noticed hitting it, its target's hit is answered
        // at the cover.
        let running = self.phase == Phase::Move
            && self.hide
            && self.hid_from.is_some_and(|h| Some(h) != self.target)
            && self.ran.as_ref().is_some_and(|x| x.there.is_none());
        let hold = (put_off && self.held_off <= REACT_DELAY[1]) || running;
        // A new hit from the body it walks a bent way to cover from keeps that walk: the straight-only
        // search would find nothing and drop the cover a step short.
        let bent_from = |j: usize| {
            self.hid_from == Some(j)
                && self.phase == Phase::Move
                && self.hide
                && self.ran.as_ref().is_some_and(|x| x.there.is_none())
                && self.cover.is_some_and(|c| {
                    self.hide_way.last().is_some_and(|&e| {
                        let q = nav.places[e as usize];
                        [q.x, q.y, q.z] == c
                    })
                })
        };
        let shot_by = self.target.filter(|&t| !self.in_view(t)).and_then(|t| {
            if self.foes[t].hit == 0.0 && !hold && !bent_from(t) {
                Some(t)
            } else {
                (0..self.foes.len()).find(|&j| {
                    j != t
                        && (self.foes[j].hit == 0.0 || (gone_now && self.foes[j].hit < SHOT_BY))
                        && self.seen[j].known
                        && !self.in_view(j)
                        && !bent_from(j)
                })
            }
        });
        if let Some(j) = shot_by {
            self.peek_hit = peeking && self.target == Some(j);
            let threat = self.believed_eye(j);
            self.take_cover_from(nav, w, &me.mv, threat, true, false, Some(j), r);
            // Nothing a step away: a spot hidden from the shot within the reach it goes back to its den
            // from, before it would walk out at a shooter it cannot see.
            if self.cover.is_none() {
                let at = |q: u32| {
                    let q = nav.places[q as usize];
                    [q.x, q.y, q.z]
                };
                let spot = nav
                    .near(me.mv.x, me.mv.y, me.mv.z)
                    .and_then(|p| cover(nav, w, p, threat, 2.0 * COVER).map(|c| (p, c.hide)))
                    .filter(|&(p, q)| {
                        (q == p || nav.straight(p, q))
                            && self.may_take(w, at(q), q == p, true, Some(j))
                            && !(self.keeps_off(nav, &me.mv) && walk_shown(w, &me.mv, at(q), threat))
                    })
                    .map(|(_, q)| at(q));
                if spot.is_some() {
                    (self.cover, self.hide, self.peek, self.phase_for) = (spot, true, None, self.time_for(r.hide, true))
                }
            }
            self.why = "threat:hit-unseen";
        }
        // On its way to hide, or hiding, where another body that hit it from out of view sees it: it
        // chooses again.
        if let Some(t) = self.target.filter(|&t| {
            self.phase == Phase::Move
                && self.hide
                && self.cover.is_some_and(|c| !self.unseen_by_others(w, c, Some(t), Stance::Crouch))
        }) {
            let e = match others[t].as_ref() {
                Some(o) if self.in_view(t) => eye_point(o.mv, o.yaw, w),
                _ => self.believed_eye(t),
            };
            self.take_cover(nav, w, &me.mv, e, true, r);
        }
        // Back in view after no more than a blink, it is the same sight: no new reaction, no new stop.
        let blink = self.target.is_some_and(|t| self.foes[t].back <= REGAIN);

        self.rest -= TICK;
        self.lapse_given_up(&me.mv, others);
        self.pull_in -= TICK;
        self.since_shot += TICK;

        let down = (posture(me.mv.stood()) - posture(Stance::Crouch.eye())).abs() < 0.05;
        // A hiding spot it cannot get to in time is given up: it stops to fight where it is, or with a
        // reload due steps about.
        let (cover, feet) = (self.cover, [me.mv.x, me.mv.y, me.mv.z]);
        let run =
            cover.filter(|_| self.phase == Phase::Move && self.hide).map(|c| (self.walk_left(nav, feet, c), down));
        if self.seek_in > 0.0 {
            self.seek_in -= TICK
        }
        if self.tick_time(run, || cover.map_or((0.0, 0.0), |c| (steepest(w, feet, c), feet[1] - c[1]))) {
            self.give_up_run();
            if due {
                self.hid_to_reload = true
            } else {
                if self.target.is_some_and(|t| !self.in_view(t)) {
                    (self.lost, self.lost_run) = (self.rng.range(r.hold[0], r.hold[1]), true)
                }
                let low =
                    MoveState { eye: Stance::Crouch.eye(), stance: Stance::Crouch, ..spawn(me.mv.x, me.mv.y, me.mv.z) };
                let (far, low_sees) = self.target.map_or((f64::INFINITY, false), |t| {
                    (far_to(self.seen[t].at), clear(w, eye_point(&low, self.aim.yaw, w), self.believed_eye(t)))
                });
                self.settle(far, low_sees, closes(self, far), r)
            }
        }
        if let Some(d) = self.restyle.as_mut() {
            *d -= TICK
        }
        // Firing on at where its target went, it was not looking for it: back after more than a blink, it
        // is met anew.
        let engaged =
            std::mem::take(&mut self.engaged) && (blink || !self.target.is_some_and(|t| self.foes[t].back.is_finite()));
        // Its fight gone from view in the middle of firing (its target, or one it switched to out of
        // view): it holds the angle a while, as at cover, before it walks out after it.
        self.lost -= TICK;
        if fighting && self.since_shot < SPELL && self.target.is_some_and(|t| !self.in_view(t)) {
            (self.lost, self.lost_run) = (self.rng.range(r.hold[0], r.hold[1]), false)
        }
        let (mut goal, mut hurry, mut feet, mut fleeing) = (None, false, true, false);
        // The place it gets away from, on a walk away.
        let mut fled = [0.0; 3];
        let mut closing = false;
        // The hunted body whose side point (see `hunt_to`) is this tick's goal.
        let mut hunt_side = None;

        // Its time behind cover up with the enemy out of view: it comes back out where it meant to fire
        // from.
        if let Some(t) = self
            .target
            .filter(|&t| self.phase == Phase::Move && self.hide && self.phase_for <= 0.0 && !due && !self.in_view(t))
        {
            let e = self.believed_eye(t);
            self.come_out(nav, w, e, r)
        }
        if self.phase == Phase::Move && self.hide {
            if let Some(c) = self.cover.filter(|&c| far_to(c) <= 1.0) {
                (self.den, self.hid_to_reload) = (Some(c), self.hid_to_reload || due)
            }
        }
        // The target gone from view while it fights: at its cover it holds there a while (hidden, when it
        // fought from hiding) with its view on where the target was, before it hunts.
        if let Some(t) =
            self.target.filter(|&t| !self.in_view(t) && !(self.phase == Phase::Move && self.cover.is_some()))
        {
            if due && (self.lost > 0.0 || self.foes[t].hit < SHOT_BY) {
                self.lost = 0.0;
                let e = self.believed_eye(t);
                if self.phase != Phase::Move {
                    self.take_cover(nav, w, &me.mv, e, true, r)
                }
            } else if self.phase != Phase::Move && self.cover.is_some_and(|c| far_to(c) < 1.0) {
                (self.phase, self.phase_for, self.stuck) = (Phase::Move, self.time_for(r.hold, false), 0.0)
            } else if let Some(d) = self.den.filter(|&d| {
                far_to(d) <= 2.0 * COVER
                    && walks_straight(nav, &me.mv, d)
                    && hidden_from(w, d, self.believed_eye(t))
                    && self.may_take(w, d, far_to(d) <= 0.4, true, Some(t))
            }) {
                (self.cover, self.hide, self.peek) = (Some(d), true, None);
                (self.phase, self.phase_for, self.stuck) = (Phase::Move, self.time_for(r.hold, false), 0.0);
            }
        }
        match self.target {
            Some(t) if self.in_view(t) => {
                let o = others[t].as_ref().unwrap();
                let pose = o.pose();
                let body = shape(&pose, w);
                let (at, far) = (self.aim_at(w, eye, t, &pose, &body), far_to(place(o)));
                let want = toward(eye, lead(ROUND, eye, at, [o.mv.vx, o.mv.vz]));
                // Near enough to fire is near enough for the hand: it makes no move for less than a part
                // of it.
                let near = (r.chest / far.max(0.5)).atan() * (1.5 - 0.7 * self.skill);
                self.aim.fine = near * 0.7;
                // A person pulls against the climb they see, late and not all of it, so a long burst
                // climbs and wanders.
                let k = 1.0 - (-TICK / RECOIL_LAG).exp();
                for (c, v) in self.comp.iter_mut().zip([turn.0, turn.1]) {
                    *c += (v * self.pull_down - *c) * k
                }
                self.aim.yaw = wrap_yaw(self.aim.yaw + self.comp[0]);
                self.aim.pitch = (self.aim.pitch - self.comp[1]).clamp(-PITCH_LIMIT, PITCH_LIMIT);
                // From the hip the sideways kick the view does not take pushes the shot.
                let kick = [(1.0 - me.ads) * me.gun.hip_push() * core::f64::consts::PI / 180.0, 0.0];
                // Into view, new or back from out of it for longer than a blink: a moment to react,
                // whatever it was watching for it.
                (self.watch_at, self.known_at) = (Some(self.seen[t].at), self.seen[t].at);
                // Shown by a peek back with its view already there, it reacts as to an angle it held.
                let held_on = primed == Some(t) && off_by(&self.aim, want) < 2.0 * PEEK_ON;
                if !engaged && !blink {
                    let slow = REACTS[0] + (REACTS[1] - REACTS[0]) * skill_share(self.skill);
                    let slow = if self.foes.iter().any(|f| f.hit < SHOT_BY) {
                        slow.min(1.0)
                    } else if self.foes.iter().any(|f| f.missed < SHOT_BY) {
                        slow.min(MISSED_REACT)
                    } else {
                        slow
                    };
                    let first = AimRules { react: AIM.react.map(|s| (s * slow).max(REACT_LEAST)), ..AIM };
                    react_seen(
                        &mut self.aim,
                        t as u32,
                        want,
                        SENSE.half_fov,
                        if held_on { &PRIMED } else { &first },
                        self.skill,
                        &mut self.rng,
                    )
                }
                aim(&mut self.aim, Some(want), t as u32, &AIM, self.skill, &mut self.rng, TICK);
                // It fires on where it believes the target is: the miss is its own, and it does not know
                // of it.
                let believed = (want.0 + self.aim.off[0] / self.aim.pitch.cos().max(0.05), want.1 + self.aim.off[1]);
                let line = {
                    let mut a = self.aim;
                    (a.yaw, a.pitch) = (a.yaw - kick[0], a.pitch + kick[1]);
                    a
                };
                // Spraying, it holds the trigger through a looser line than it starts a burst on.
                let holding = held_fire(far, r) && self.since_shot < 0.3 && self.fired_at == Some(t);
                let loose: f64 = if holding {
                    SPRAY_OFF
                } else if far <= r.spray && self.since_shot < 0.3 {
                    2.0
                } else {
                    1.0
                };
                let window = near * loose.max(if far > r.point_blank { TRIGGER } else { 1.0 });
                let on = off_by(&line, believed) < if holding { window.min(SPRAY_MOST_OFF.max(near)) } else { window };
                // From the sights' range it fires through them once they are up, not from the hip on the
                // way.
                let sighted = far <= r.sights || me.ads > 0.9;

                // The gun takes no pull while it reloads. Beyond point blank it waits for its view to stop
                // sliding off the target, as a person watches the crosshair come to rest.
                let lat = ((o.mv.vx - me.mv.vx) * (at[2] - eye[2]) - (o.mv.vz - me.mv.vz) * (at[0] - eye[0])).abs()
                    / far.max(0.5).powi(2);
                let pressed = self.phase == Phase::Burst
                    && hurried(BURST_FOR - self.phase_for, self.since_shot, self.foes.iter().any(|f| f.hit < SHOT_BY));
                // The first shot from a peek back's held angle waits on no rest and no beat.
                let snap = primed == Some(t) && self.since_shot > PRIMED_FOR && self.since_shot >= 60.0 / g.rpm;
                let rested = far <= r.point_blank
                    || holding
                    || pressed
                    || snap
                    || self.aim.vel[0].hypot(self.aim.vel[1]) - lat < (r.chest / far).atan() * 3.0;

                // A round the sea would spend on the way is not fired (a diver under it).
                let wet = spent_before(w, eye, at);
                let ready = on && rested && sighted && ammo > 0.0 && !reloading && !self.aim.reacting() && !wet;
                let may_fire = ready && (self.pull_in <= 0.0 || snap);

                if me.gun.ammo <= 0.0 {
                    out.buttons |= RELOAD
                }
                // Back in view after more than a blink: a fresh stop and burst, unless it was on its way
                // between bursts. It crouches to fire only where a crouched eye sees what it fires at.
                let low_sees = |b: &Bot| {
                    clear(
                        w,
                        eye_point(
                            &MoveState {
                                eye: Stance::Crouch.eye(),
                                stance: Stance::Crouch,
                                ..spawn(me.mv.x, me.mv.y, me.mv.z)
                            },
                            b.aim.yaw,
                            w,
                        ),
                        at,
                    )
                };
                // A new engagement: how it takes its shots, once (see `style_for`).
                let threat = eye_point(o.mv, o.yaw, w);
                if !engaged && !blink {
                    let hit = self.foes.iter().any(|f| f.hit < SHOT_BY);
                    (self.style, self.restyle) = (style_for(far, hit, self.styles.next(), self.habits.run, r), None);
                }
                // Its target, new or back, where a shooter out of view sees it (see `fires_here`), it does
                // not stop there: it takes cover.
                let open = !hidden_from(w, [me.mv.x, me.mv.y, me.mv.z], threat)
                    && !(self.phase == Phase::Move
                        && self.hide
                        && self.cover.is_some_and(|c| hidden_from(w, c, threat)));
                let ambushed = !fighting
                    && !matches!(self.phase, Phase::Pause | Phase::Burst)
                    && !engaged
                    && !blink
                    && !due
                    && far > r.point_blank
                    && self.foes[t].hit < SHOT_BY
                    && self.foes[t].unseen
                    && open;
                let moved = ambushed && self.meet_ambush(nav, w, &me.mv, threat, r);
                let shown = !moved
                    && !engaged
                    && !blink
                    && !(self.phase == Phase::Move && (self.phase_for > 0.0 || due))
                    && far > r.point_blank
                    && !self.fires_here(w, &me.mv, threat);
                if shown && self.cover_from_others(nav, w, &me.mv, threat, r) {
                } else if !moved && !engaged && !blink && !(self.phase == Phase::Move && (self.phase_for > 0.0 || due))
                {
                    let l = low_sees(self);
                    self.settle(far, l, closes(self, far), r);
                    // In the open with cover to fire from a step or two off, it goes there first; with
                    // none it crouches.
                    if self.style == Style::Cover
                        && far > r.point_blank
                        && !due
                        && before.is_none_or(|b| Some(b) == self.target)
                        && !hidden_from(w, [me.mv.x, me.mv.y, me.mv.z], threat)
                    {
                        self.take_cover(nav, w, &me.mv, threat, false, r);
                        if self.cover.is_none() {
                            (self.style, self.phase, self.crouch) = (Style::Crouch, Phase::Settle, l)
                        }
                    }
                }
                self.engaged = true;
                feet = false;
                let (c, s) = (self.aim.yaw.cos(), self.aim.yaw.sin());
                // Its own speed on the sticks' axes, across then ahead: counter-strafing pushes against
                // it.
                let (across, ahead) = (me.mv.vx * c - me.mv.vz * s, -me.mv.vx * s - me.mv.vz * c);
                let still = me.mv.vx.hypot(me.mv.vz) < r.settled;
                // A tick of push takes off more than a slow walk: below that, friction stops it without
                // swinging it back.
                let counter = |out: &mut PlayerInput| {
                    if across.abs() > 1.2 {
                        out.right = -across.signum()
                    }
                    if ahead.abs() > 1.2 {
                        out.forward = -ahead.signum()
                    }
                };
                if far <= r.point_blank {
                    // Point blank: it moves as it shoots, never off the ground it knows.
                    (self.walk, self.why) = (None, "view:point-blank");
                    if may_fire {
                        self.fire(&mut out, g, far, r, false)
                    } else if holding && ready {
                        out.buttons |= FIRE
                    }
                    (self.side_for, self.side_since, self.flip_in) =
                        (self.side_for - TICK, self.side_since + TICK, self.flip_in - TICK);
                    let crossing = o.mv.vx * c - o.mv.vz * s;
                    let want = if crossing.abs() > 1.0 {
                        Some(-crossing.signum())
                    } else if self.side_for <= 0.0 && self.since_shot > SPELL {
                        self.side_for = self.rng.range(r.side[0], r.side[1]);
                        Some(if self.rng.next() < 0.5 { -1.0 } else { 1.0 })
                    } else if self.side != 0.0
                        && self.since_shot <= SPELL
                        && self.side_since >= SIDE_HOLD
                        && self.flip()
                    {
                        Some(-self.side)
                    } else {
                        None
                    };
                    if let Some(k) = want.filter(|&k| k != self.side && self.side_since >= SIDE_HOLD) {
                        (self.side, self.side_since) = (k, 0.0);
                        self.failed.clear()
                    }
                    if let Some(way) = self.aside(nav, w, &me.mv, c, s) {
                        (out.forward, out.right) = way
                    }
                    if self.phase != Phase::Settle {
                        let l = low_sees(self);
                        self.settle(far, l, closes(self, far), r)
                    }
                    if self.crouch {
                        out.stance = Stance::Crouch
                    }
                } else {
                    // Hit by its target while stopped, it changes how it takes its shots once a stop, a
                    // reaction later.
                    let others_hit =
                        (0..self.foes.len()).any(|j| j != t && self.foes[j].hit < SHOT_BY && !self.in_view(j));
                    let stopped = self.phase != Phase::Move && self.style != Style::Run && !others_hit;
                    // A round of its past the bot does so too, now and then: under a run of them it soon
                    // does.
                    if stopped
                        && self.restyle.is_none()
                        && !self.restyled
                        && (self.foes[t].hit == 0.0
                            || (self.foes[t].missed <= TICK && self.styles.next() < MISSED_HEED))
                    {
                        self.restyle = Some(self.styles.range(REACT_DELAY[0], REACT_DELAY[1]))
                    }
                    // Moving when the reaction is up, it changes at its next stop.
                    if stopped && self.restyle.is_some_and(|d| d <= 0.0) {
                        (self.restyle, self.restyled) = (None, true);
                        let low = self.crouch;
                        self.style = style_for(far, true, self.styles.next(), self.habits.run, r);
                        // Spraying near, it gets down, or strafes where that would blind it or it is down
                        // already, and sprays on: the spray is what ends the hits soonest.
                        let l = low_sees(self);
                        if holding && far <= r.held && self.cover.is_none() {
                            self.style = if self.style == Style::Run || low || !l { Style::Run } else { Style::Crouch }
                        }
                        // Hit at its spot beside cover, ducking there keeps it on the line it was hit on:
                        // it breaks off.
                        let at_spot = !self.hide && self.cover.is_some_and(|c| far_to(c) <= AT_SPOT);
                        match self.style {
                            // Firing on the move is not done at a spot taken for cover (see `run`): it
                            // leaves the spot.
                            Style::Run if !at_spot => {
                                (self.crouch, self.cover) = (l && self.habit.next() < self.habits.low, None)
                            }
                            Style::Crouch if !low && l && !at_spot => self.crouch = true,
                            // Already as low as it gets, or told to take cover: it moves, as between
                            // bursts (behind it with a reload due).
                            _ => {
                                self.take_cover(nav, w, &me.mv, threat, due, r);
                                // Nor does it stand back out where it was hit: it stands up where it hid, or looks for its target from elsewhere.
                                if at_spot && self.hide && self.peek.is_some_and(|p| far_to(p) < 1.0) {
                                    self.peek = None
                                }
                                if self.style == Style::Cover && self.cover.is_none() && !at_spot {
                                    self.style = Style::Crouch;
                                    if !due && !low && l {
                                        (self.phase, self.crouch) = (Phase::Settle, true)
                                    }
                                }
                            }
                        }
                    }
                    // A reload is waited out behind cover or on the move, never standing in the open.
                    if reloading && self.phase != Phase::Move {
                        self.take_cover(nav, w, &me.mv, threat, true, r)
                    }
                    // Hit from out of view while the body it fights hits it too.
                    let look = self.phase == Phase::Burst && self.yields(t, far, me.health < r.hurt * MAX_HEALTH, r);
                    let since = match self.phase {
                        Phase::Pause => SHOT_BY,
                        Phase::Burst if look => SHOT_BY,
                        Phase::Settle => TICK / 2.0,
                        _ => -1.0,
                    };
                    let unseen = (0..self.foes.len()).any(|j| j != t && self.foes[j].hit < since && !self.in_view(j));
                    if unseen {
                        let at = |q: u32| {
                            let q = nav.places[q as usize];
                            [q.x, q.y, q.z]
                        };
                        if let Some((c, fires)) = self.fight_cover(nav, w, &me.mv, threat) {
                            (self.phase, self.phase_for, self.cover, self.hide, self.peek) = (
                                Phase::Move,
                                self.time_for(r.hide, true),
                                Some(at(c.hide)),
                                true,
                                fires.then(|| at(c.peek)),
                            );
                            (self.stuck, self.against, self.hid_from) = (0.0, self.target, self.target);
                        }
                    }
                    // Stopped in the view of a noticed shooter it does not fight, it does not stand its
                    // burst out there.
                    let eyes = self.pressing_eyes();
                    if self.phase != Phase::Move
                        && self.heed.iter().any(|h| h.by != t && self.heeds(h.by))
                        && !eyes.iter().all(|&e| hidden_at(w, [me.mv.x, me.mv.y, me.mv.z], e, me.mv.stance))
                    {
                        self.step_off(nav, w, &me.mv, threat, &eyes, r)
                    }

                    // On the move it fires as it strafes, never off the ground it knows, walking beyond
                    // spray range.
                    let run = self.style == Style::Run
                        && !snap
                        && self.phase != Phase::Move
                        && !self.cover.is_some_and(|c| far_to(c) <= 1.0);
                    // A strafe about to take its target out of its view turns the other way.
                    let ahead =
                        MoveState { x: me.mv.x + me.mv.vx * RUN_LOOK, z: me.mv.z + me.mv.vz * RUN_LOOK, ..me.mv };
                    let speed = me.mv.vx.hypot(me.mv.vz);
                    if run && speed > 0.5 && clear(w, eye, at) && !clear(w, eye_point(&ahead, self.aim.yaw, w), at) {
                        let d = [me.mv.vx / speed, me.mv.vz / speed];
                        if across.abs() > 0.5 {
                            self.side = -across.signum()
                        }
                        if self.failed.is_empty() {
                            self.failed_from = [me.mv.x, me.mv.z, c, s]
                        }
                        if !self.failed.iter().any(|(f, _)| f[0] * d[0] + f[1] * d[1] > 0.9) {
                            (self.failed, self.way) = ([self.failed.clone(), vec![(d, true)]].concat(), None)
                        }
                    }
                    self.flip_in -= TICK;
                    // A way back against its own strafe is not taken while it fires: false then, and it
                    // stops instead.
                    let strafe = |b: &mut Bot, out: &mut PlayerInput| -> bool {
                        if far > r.spray {
                            out.buttons |= WALK
                        }
                        b.slid(across);
                        // Nor one against the way it moved since its last shot, inside `SIDE_HOLD` of it:
                        // the next shot waits.
                        match b.aside(nav, w, &me.mv, c, s) {
                            // A way refused is not a step aside taken: it is not timed for its gain (see
                            // `aside`).
                            Some(way) if way.1 * across < 0.0 && across.abs() > 0.5 => {
                                b.way_ran = false;
                                counter(out);
                                false
                            }
                            Some(way) if way.1 * b.strafed < 0.0 && b.since_shot <= SIDE_HOLD => {
                                b.way_ran = false;
                                counter(out);
                                false
                            }
                            Some(way) => {
                                (out.forward, out.right) = way;
                                true
                            }
                            None => true,
                        }
                    };
                    self.why = if run { "view:run-fire" } else { "view:stop-burst" };
                    match self.phase {
                        Phase::Settle => {
                            self.walk = None;
                            if run {
                                // Against an enemy crossing its view it strafes the other way, chosen
                                // before the burst.
                                let crossing = o.mv.vx * c - o.mv.vz * s;
                                if crossing.abs() > 1.0 && self.side != -crossing.signum() {
                                    self.side = -crossing.signum();
                                    self.failed.clear()
                                } else if self.side == 0.0 {
                                    self.side = if self.rng.next() < 0.5 { -1.0 } else { 1.0 }
                                }
                                let going = strafe(self, &mut out);
                                if self.steady > 0.0 {
                                    self.steady -= TICK
                                } else if going {
                                    self.open_burst(far, ammo, lat, r)
                                }
                            } else {
                                self.slid(across);
                                if !still {
                                    counter(&mut out)
                                } else if self.steady > 0.0 {
                                    self.steady -= TICK
                                } else {
                                    self.open_burst(far, ammo, lat, r)
                                }
                            }
                        }
                        Phase::Pause => {
                            self.walk = None;
                            // Between bursts on the move it turns its strafe as often as its habit, once
                            // the way it moved through its last shot may be left (`SIDE_HOLD`).
                            if run && self.side != 0.0 && self.since_shot > SIDE_HOLD && self.flip() {
                                self.side = -self.side;
                                self.failed.clear()
                            }
                            let going = if run {
                                strafe(self, &mut out)
                            } else {
                                self.slid(across);
                                if let Some(way) = self.step_between(nav, w, &me.mv, c, s) {
                                    (out.forward, out.right, self.why) = (way.0, way.1, "view:step")
                                } else {
                                    counter(&mut out)
                                }
                                true
                            };
                            // Hurt during the pause, it ends the series as at a burst's end; with nowhere
                            // to hide it fires on.
                            if self.phase_for <= 0.0 && going {
                                let reload = ammo < g.mag * 0.5;
                                match (me.health < r.hurt * MAX_HEALTH)
                                    .then(|| self.cover_spot(nav, w, &me.mv, threat, reload, true, self.target))
                                    .filter(|f| f.0.is_some())
                                {
                                    Some(found) => {
                                        self.due |= reload;
                                        self.take_spot(found, self.target, r)
                                    }
                                    None => self.open_burst(far, ammo, lat, r),
                                }
                            }
                        }
                        Phase::Burst => {
                            self.walk = None;
                            // Opened near, its target since run off: a long burst from here on. A step
                            // over the line is no run.
                            if self.whole && far > r.held + CLOSE_SLACK {
                                (self.whole, self.left) = (false, self.left.min(self.burst(far, ammo, r)))
                            }
                            // Turned back by a wall mid-burst, the burst is over: it moves as between
                            // bursts.
                            let turned = run && !strafe(self, &mut out);

                            if turned {
                                (self.left, self.bursts) = (0, 1)
                            } else if still || run {
                                if holding && ready {
                                    out.buttons |= FIRE
                                }
                                if may_fire {
                                    self.fire(&mut out, g, far, r, false);
                                    if holding {
                                        self.phase_for = BURST_FOR
                                    }
                                    self.left = self.left.saturating_sub(1);
                                    self.strafed = if across.abs() > 0.5 { across.signum() } else { 0.0 }
                                }
                            } else {
                                counter(&mut out)
                            }
                            // A burst it cannot get onto the target in time is given up as one: it does
                            // not stand there.
                            if self.left == 0
                                || self.phase_for <= 0.0
                                || self.pull_in - TICK >= self.phase_for
                                || ammo <= KEPT_BACK
                            {
                                self.bursts = self.bursts.saturating_sub(1);
                                // The pull just made is a round fewer by the time it gets there.
                                let ammo = ammo - if out.buttons & FIRE != 0 { 1.0 } else { 0.0 };
                                let (hurt, done, reload) = (
                                    me.health < r.hurt * MAX_HEALTH,
                                    self.bursts == 0 || ammo <= KEPT_BACK,
                                    ammo < g.mag * 0.5,
                                );
                                match (done || hurt)
                                    .then(|| self.cover_spot(nav, w, &me.mv, threat, reload, hurt, self.target))
                                    .filter(|f| done || f.0.is_some())
                                {
                                    Some(found) => {
                                        self.due |= reload;
                                        self.take_spot(found, self.target, r)
                                    }
                                    None => {
                                        (self.phase, self.phase_for, self.step_for) = (
                                            Phase::Pause,
                                            self.rng.range(r.pause[0], r.pause[1]) - self.since_shot,
                                            0.0,
                                        )
                                    }
                                }
                            }
                            // Nearly dead in a held burst it leaves it for somewhere to hide, a reaction
                            // later; with nowhere it fires on.
                            else if look && me.health < r.hurt * MAX_HEALTH {
                                let reload = ammo < g.mag * 0.5;
                                let found = self.cover_spot(nav, w, &me.mv, threat, reload, true, self.target);
                                if found.0.is_some() {
                                    self.due |= reload;
                                    self.take_spot(found, self.target, r)
                                }
                            }
                        }
                        Phase::Move => {
                            self.why = "view:move";
                            self.inside = far <= self.close(r) + if self.inside { CLOSE_SLACK } else { 0.0 };
                            if me.gun.ammo < g.mag * 0.5 {
                                out.buttons |= RELOAD
                            }
                            match self.cover {
                                // A pull made just before the gun was ready fires when it is: it is not
                                // fired on the move.
                                _ if me.queued => {
                                    (self.walk, self.why) = (None, "view:queued");
                                    counter(&mut out)
                                }

                                Some(to) if far_to(to) > AT_SPOT => {
                                    (self.walk, self.why) =
                                        (None, if self.hide { "view:to-hide" } else { "view:to-peek" });
                                    let to = self.way_point(nav, &me.mv, to);
                                    self.step_to(&me.mv, to, &mut out);
                                    if self.stuck > 0.1 {
                                        self.why = "view:stuck"
                                    }
                                }
                                Some(c) if self.hide => {
                                    (self.walk, self.why) = (None, "view:hidden");
                                    out.stance = Stance::Crouch;
                                    // Seen crouched there: it hides nothing from where the enemy is now.
                                    let down = (posture(me.mv.stood()) - posture(Stance::Crouch.eye())).abs() < 0.05
                                        && looking;
                                    // Reloading, a spot that hides nothing from the eye it sees is left at
                                    // once, in the stance it is in.
                                    if !due && (down || !hidden_from(w, c, threat)) {
                                        let l = down || low_sees(self);
                                        self.settle(far, l, closes(self, far), r);
                                        (self.crouch, self.peek) = (l, None)
                                    } else if down || (due && !hidden_from(w, c, threat)) {
                                        self.take_cover(nav, w, &me.mv, threat, true, r);
                                        // No other cover it can reach: it steps about until the reload is
                                        // done.
                                        if self.cover.is_some_and(|c| far_to(c) < 1.0) {
                                            self.cover = None
                                        }
                                    }
                                }
                                Some(_) if due => {
                                    self.why = "view:recover";
                                    self.take_cover(nav, w, &me.mv, threat, true, r)
                                }
                                Some(_) => (self.phase_for, self.why) = (0.0, "view:at-spot"),

                                // At the spot it hid at, with none better, it does not leave it to close
                                // in across the open.
                                None if closes(self, far) && !self.off => {
                                    (goal, hurry, feet, closing, self.why) =
                                        (Some(place(o)), false, true, true, "view:close-in")
                                }
                                None => {
                                    self.walk = None;
                                    // Against an enemy crossing its view it steps the other way: run
                                    // alongside, each would stand still in the other's view.
                                    let crossing = o.mv.vx * c - o.mv.vz * s;
                                    if crossing.abs() > 1.0 {
                                        self.side = -crossing.signum()
                                    }
                                    // Nowhere to step: it ducks, so it is not stood the same way burst
                                    // after burst.
                                    let step = self.aside(nav, w, &me.mv, c, s);
                                    // A step along a lane stays in view: cover wins over it.
                                    let hide = (due && step.is_none_or(|w| w.0 > 0.0 || self.way_lane))
                                        .then(|| self.way_to_cover(nav, w, &me.mv, threat))
                                        .flatten();
                                    match (hide, step) {
                                        (Some(to), _) => {
                                            // The step not taken is not timed for its gain (see `aside`).
                                            self.way_ran = false;
                                            let way = (-(to[0] - me.mv.x)).atan2(-(to[2] - me.mv.z));
                                            (out.forward, out.right, self.why) = (
                                                (way - self.aim.yaw).cos(),
                                                (self.aim.yaw - way).sin(),
                                                "view:walk-hide",
                                            )
                                        }
                                        (None, Some(way)) => {
                                            (out.forward, out.right, self.why) = (way.0, way.1, "view:aside")
                                        }
                                        (None, None) => {
                                            (out.stance, self.why) = (
                                                Stance::Crouch,
                                                if self.failed.is_empty() {
                                                    "view:no-step"
                                                } else {
                                                    "view:ways-failed"
                                                },
                                            )
                                        }
                                    }
                                }
                            }
                            if self.phase == Phase::Move && self.phase_for <= 0.0 && !due {
                                // Up where it hid is a place to fire from as any other (see `fires_from`).
                                if self.hide && self.peek.is_some() {
                                    self.come_out(nav, w, threat, r)
                                } else if self.hide {
                                    if self.cover.is_none_or(|c| self.fires_from(w, c, threat)) {
                                        let l = low_sees(self);
                                        self.settle(far, l, closes(self, far), r)
                                    } else {
                                        self.phase_for = WAIT
                                    }
                                }
                                // A spot it walked to is checked on arrival: a shooter out of view may
                                // have hit it on the way.
                                else if self.cover.is_none()
                                    || self.fires_here(w, &me.mv, threat)
                                    || !self.cover_from_others(nav, w, &me.mv, threat, r)
                                {
                                    let l = low_sees(self);
                                    self.settle(far, l, closes(self, far), r)
                                }
                            }
                        }
                    }
                    if self.phase != Phase::Move && self.crouch {
                        out.stance = Stance::Crouch
                    }
                }
                if far > r.sights && self.phase != Phase::Move {
                    out.buttons |= ADS
                }
                // Firing on it: mid-burst with shots to come, or at point blank (no bursts) with a pull at
                // it in the last spray beat.
                if out.buttons & FIRE != 0 {
                    self.fired_at = Some(t)
                }
                let shots = if far <= r.point_blank && self.since_shot < 0.3 && self.fired_at == Some(t) {
                    SPRAY_MOST
                } else if self.phase == Phase::Burst {
                    self.left
                } else {
                    0
                };
                // A move found later on the walk, or any but a stop at a spot it moved to, is no hold nor
                // strafe.
                let kind = if feet || (self.phase == Phase::Move && (out.forward != 0.0 || out.right != 0.0)) {
                    Feet::Other
                } else {
                    Feet::of(&out)
                };
                self.since_shot_feet = if out.buttons & FIRE != 0 { kind } else { self.since_shot_feet.then(kind) };
                // Where only the crouch hides it from a body out of view that presses it, it keeps down,
                // but to fire where only a standing eye sees its target.
                if out.stance == Stance::Stand
                    && self.ducks(w, [me.mv.x, me.mv.y, me.mv.z])
                    && (!matches!(self.phase, Phase::Settle | Phase::Burst) || low_sees(self))
                {
                    out.stance = Stance::Crouch
                }
                if shots > 0 {
                    self.firing = Some((
                        t,
                        Trail {
                            edge: false,
                            left: 0.0,
                            at,
                            who: t as u32,
                            shots,
                            far,
                            feet: self.since_shot_feet,
                            stance: out.stance,
                            keep: out.buttons & ADS,
                        },
                    ))
                }
            }
            // Out of the fight's view between bursts: it stays out of it until any reload is done and its
            // time behind cover is up, watching where the enemy was.
            Some(t) if self.phase == Phase::Move && (due || (self.cover.is_some() && self.phase_for > 0.0)) => {
                if me.gun.ammo < g.mag * 0.5 {
                    out.buttons |= RELOAD
                }
                let at = self.watched(t);
                // Its view is held where the enemy will be from the eye it fires from next, so the walk
                // out does not throw it.
                let from = self.fire_eye(w, &me.mv);
                aim(
                    &mut self.aim,
                    Some(toward(from, [at[0], at[1] + Stance::Stand.eye() * 0.72, at[2]])),
                    t as u32,
                    &AIM,
                    self.skill,
                    &mut self.rng,
                    TICK,
                );
                match self.cover {
                    // A pull made before the gun was up fires when it is: not on the move.
                    _ if me.queued => {}
                    // The last metre onto a spot that hides it only crouched is walked crouched: it is
                    // never shown standing on it.
                    Some(to)
                        if self.hide
                            && far_to(to) > AT_SPOT
                            && far_to(to) < DUCK_IN
                            && !self.believed_eyes(t).all(|e| hidden_at(w, to, e, Stance::Stand)) =>
                    {
                        (self.why, out.stance) = ("out:to-hide", Stance::Crouch);
                        let to = self.way_point(nav, &me.mv, to);
                        self.step_to(&me.mv, to, &mut out)
                    }
                    Some(to) if far_to(to) > AT_SPOT => {
                        self.why = if self.hide { "out:to-hide" } else { "out:to-peek" };
                        let to = self.way_point(nav, &me.mv, to);
                        self.step_to(&me.mv, to, &mut out)
                    }
                    // The last step onto it is crouched, as it is judged: standing there would show it to
                    // its shooter.
                    Some(to) if self.shown_short(w, &me.mv, to, t) => {
                        (self.why, out.stance) = ("out:to-hide", Stance::Crouch);
                        self.step_to(&me.mv, to, &mut out)
                    }
                    _ if self.hide => {
                        self.why = "out:hidden";
                        out.stance = Stance::Crouch
                    }
                    // No cover for its reload: away from where it last knew the enemy to be (the place it watches can be an older one).
                    None => {
                        let last = self.seen[t].at;
                        (self.why, out.stance) = ("out:no-away", Stance::Crouch);
                        if let Some(a) = self
                            .going_away(&me.mv, last)
                            .or_else(|| away(nav, w, &me.mv, last, home, r, self.salt, self.held_view(true)))
                        {
                            (goal, fleeing, fled, self.why, out.stance) =
                                (Some(a), true, last, "out:away", Stance::Stand)
                        }
                    }
                    _ => {
                        self.why = "out:at-spot";
                        if far_to(at) > r.sights {
                            out.buttons |= ADS
                        }
                    }
                }
                // Nor does it stand on its way where only the crouch hides it from a body out of view that
                // presses it.
                if out.stance == Stance::Stand && self.ducks(w, [me.mv.x, me.mv.y, me.mv.z]) {
                    out.stance = Stance::Crouch
                }
                feet = fleeing;
                if !fleeing {
                    self.walk = None
                }
            }
            Some(t) => {
                let at = self.seen[t].at;
                // Its target out of view no longer than a blink, it holds (not with a reload due: that is
                // done in cover).
                let f = self.foes[t];
                // Turning to a hit, it walks toward nothing until the turn is done; a place it has only
                // guessed from the way a hit came is never walked to.
                let turn = self.turning.is_some_and(|u| u.0 == t);
                // Holding for it after a blink or a lost fight while another body it does not see hits it,
                // it does so too. Away from its cover, a spot it chose and left is no cover.
                let hurt = (0..self.foes.len())
                    .any(|j| j != t && self.foes[j].hit < SHOT_BY && self.seen[j].known && !self.in_view(j));
                let ducked = f.hit < SHOT_BY && f.gone <= f.hit + REGAIN;
                let shot_from = !due
                    && !self.cover.is_some_and(|c| far_to(c) < 1.0)
                    && (ducked || ((f.gone <= REGAIN || self.lost > 0.0) && hurt));
                // Holding after a run given up while the target's hit is fresh, it gets off the line where
                // it can step.
                let run_off = !due && self.lost_run && self.lost > 0.0 && f.hit < SHOT_BY;
                // A body that keeps hitting it from out of view, or one whose hit it noticed, is looked
                // for from off its line, not walked at.
                let flanked = self.pressed(t);
                // Off the way to where it believes the body is, which the place it watches can lag.
                let (ax, az) = (me.mv.x - self.seen[t].at[0], me.mv.z - self.seen[t].at[2]);
                let n = ax.hypot(az).max(1e-9);
                let (ax, az) = (ax / n, az / n);
                // Across and a little back from a place it was told of by a hit (square across, it would
                // close on a shooter beyond a guess).
                let b = if shot_from && !turn { 0.0 } else { 0.5 };
                // `side` is the view's right for 1, as for a step aside in view: the two take turns as the
                // body blinks in and out of view, and must not step opposite ways.
                let ways =
                    |k: f64| [(az * k + ax * b, -ax * k + az * b), (-az * k + ax * b, ax * k + az * b), (ax, az)];
                // Just after a shot it keeps its side while half a metre is free there, as a strafe does
                // (see `aside`): a turn of the strafe inside a burst throws the next shot.
                let fired = self.since_shot <= SIDE_HOLD;
                let way_for = |k: f64| {
                    fired
                        .then(|| ways(k)[0])
                        .filter(|&(dx, dz)| next_to(nav, &me.mv, dx * 0.5, dz * 0.5))
                        .or_else(|| ways(k).into_iter().find(|&(dx, dz)| ground(nav, &me.mv, dx, dz)))
                        .or_else(|| ways(k).into_iter().find(|&(dx, dz)| next_to(nav, &me.mv, dx * 0.5, dz * 0.5)))
                };
                // A noticed shooter with no ground to get off its line on is dealt with as any body out of
                // view: hunted, or let go with no way to it.
                if turn
                    || (f.guessed && f.hit < SHOT_BY)
                    || shot_from
                    || ((flanked && !self.heeds(t)) || ((flanked || run_off) && way_for(1.0).is_some()))
                {
                    let at = self.watched(t);
                    aim(
                        &mut self.aim,
                        Some(toward(eye, [at[0], at[1] + Stance::Stand.eye() * 0.72, at[2]])),
                        t as u32,
                        &AIM,
                        self.skill,
                        &mut self.rng,
                        TICK,
                    );
                    let want = toward(eye, [at[0], at[1] + Stance::Stand.eye() * 0.72, at[2]]);
                    if self.side == 0.0 {
                        self.side = if self.rng.next() < 0.5 { -1.0 } else { 1.0 }
                    }
                    let k = self.side;
                    // Walled on its side just after a shot, it stands: the other way would turn its strafe
                    // inside the burst.
                    let eyes = self.pressing_eyes();
                    let hid = |dx: f64, dz: f64| {
                        eyes.iter().all(|&e| hidden_at(w, [me.mv.x + dx, me.mv.y, me.mv.z + dz], e, Stance::Crouch))
                    };
                    let shelter = !eyes.is_empty() && hid(0.0, 0.0);
                    let way =
                        way_for(k).filter(|&w| !fired || w != ways(k)[1]).filter(|&(dx, dz)| !shelter || hid(dx, dz));
                    // A step aside turns a near body far across the view.
                    if let Some((dx, dz)) =
                        way.filter(|_| off_by(&self.aim, want) < 0.3 || (!f.guessed && far_to(at) >= 10.0) || reloading)
                    {
                        if (dx, dz) == (-az * k + ax * b, ax * k + az * b) {
                            self.side = -k
                        }
                        let go = (-dx).atan2(-dz);
                        (out.forward, out.right) = ((go - self.aim.yaw).cos(), (self.aim.yaw - go).sin());
                    }
                    if me.gun.ammo < g.mag * 0.5 {
                        out.buttons |= RELOAD
                    }
                    (out.yaw, out.pitch) = (self.aim.yaw, self.aim.pitch);
                    (self.walk, self.why) = (
                        None,
                        if turn {
                            "threat:turn"
                        } else if shot_from {
                            "out:blink-off-line"
                        } else if f.guessed && f.hit < SHOT_BY {
                            "out:off-line"
                        } else if flanked {
                            "threat:flank"
                        } else {
                            "out:run-off-line"
                        },
                    );
                    return out;
                }
                // Still pressed by it (`presses`), it peeks back where the hits came from, its view there
                // first.
                let pressed_now = self.presses(t);
                let peek_for =
                    if self.peek_on.is_some_and(|p| p.0 == t && p.1 < 2.5 * TICK) { self.peek_for } else { [0.0; 4] };
                // Primed alone, its press lapsed, a peek runs at most `PRIMED_FOR`: its own rises do not
                // renew the press.
                if !pressed_now && primed == Some(t) && peek_for[3] >= PRIMED_FOR {
                    self.give_up_peek(t)
                }
                let done = self.peek_gave_up(t);
                if peek_for[0] == 0.0 {
                    self.peek_at = None
                }
                // It shows itself only where no other body out of view that hit it lately sees it
                // standing, there and on the way.
                let peek = (!f.guessed && !done && !hurt && (pressed_now || primed == Some(t))).then(|| {
                    let (here, e) = ([me.mv.x, me.mv.y, me.mv.z], self.believed_eye(t));
                    let lines: Vec<[f64; 3]> = (0..self.foes.len())
                        .filter(|&j| j != t && self.foes[j].hit < PRESS_KEEP && self.seen[j].known && !self.in_view(j))
                        .flat_map(|j| self.believed_eyes(j))
                        .collect();
                    // Where it stands, else the nearest step across its line to the body, or toward it,
                    // that shows it the body standing.
                    let (ax, az) = ((e[0] - here[0]) / far_to(e).max(1e-9), (e[2] - here[2]) / far_to(e).max(1e-9));
                    let hid = |at: [f64; 3]| lines.iter().all(|&l| hidden_at(w, at, l, Stance::Stand));
                    // Stood only where the way there is hidden too, else stepped to crouched.
                    let step = |dx: f64, dz: f64, at: [f64; 3]| {
                        (
                            dx,
                            dz,
                            hid(at),
                            (0..4)
                                .all(|k| hid([here[0] + dx * k as f64 / 4.0, here[1], here[2] + dz * k as f64 / 4.0])),
                            hid(here),
                        )
                    };
                    let best = std::iter::once((0.0, 0.0))
                        .chain(
                            [0.5, 1.0, 1.5, 2.0]
                                .into_iter()
                                .flat_map(|d| [(-az * d, ax * d), (az * d, -ax * d), (ax * d, az * d)]),
                        )
                        .map(|(dx, dz)| (dx, dz, [here[0] + dx, here[1], here[2] + dz]))
                        .filter(|&(dx, dz, at)| {
                            ((dx, dz) == (0.0, 0.0) || ground(nav, &me.mv, dx, dz)) && self.sees_from(w, at, e)
                        })
                        // The nearest out of the other lines.
                        .map(|(dx, dz, at)| step(dx, dz, at))
                        .reduce(|a, b| if a.2 { a } else { b });
                    // The spot a step makes for is kept until it is reached (it rises where it stands) or
                    // no longer shows it the body out of the other lines.
                    let kept = self
                        .peek_at
                        .filter(|&at| self.sees_from(w, at, e) && hid(at))
                        .map(|at| step(at[0] - here[0], at[2] - here[2], at));
                    if best.is_some_and(|p| p.2 && (p.0, p.1) == (0.0, 0.0)) {
                        best
                    } else {
                        kept.or(best)
                    }
                });
                self.peek_at = peek
                    .flatten()
                    .filter(|p| p.2 && (p.0, p.1) != (0.0, 0.0))
                    .map(|p| [me.mv.x + p.0, me.mv.y, me.mv.z + p.1]);
                // No peek from here: the press is let go and it hunts.
                if peek == Some(None) {
                    self.give_up_peek(t)
                }
                if let Some((dx, dz, _, up, stood)) = peek.flatten().filter(|p| p.2) {
                    let at = self.watched(t);
                    let want = toward(eye, [at[0], at[1] + Stance::Stand.eye() * 0.72, at[2]]);
                    aim(&mut self.aim, Some(want), t as u32, &AIM, self.skill, &mut self.rng, TICK);
                    (out.yaw, out.pitch, self.walk) = (self.aim.yaw, self.aim.pitch, None);
                    if far_to(at) > r.sights {
                        out.buttons |= ADS
                    }
                    self.peek_for = [
                        peek_for[0] + TICK,
                        peek_for[1],
                        peek_for[2],
                        if pressed_now { 0.0 } else { peek_for[3] + TICK },
                    ];
                    self.peek_on = Some((t, 0.0));
                    let wait = match self.temper {
                        Temper::Aggressive => PEEK_WAIT[0],
                        Temper::Steady => PEEK_WAIT[1],
                        Temper::Careful => PEEK_WAIT[2],
                    };
                    let low = me.gun.ammo < g.mag * 0.5;
                    // It rises once its turn has come to rest with the view on the body, and stays up
                    // while the view holds there.
                    let was_up = self.peek_back.is_some_and(|p| p.0 == t && p.1 <= TICK);
                    let on = off_by(&self.aim, want) < PEEK_ON && (was_up || !self.aim.turning());
                    if reloading || low || !on || self.peek_for[0] < wait {
                        if !reloading && low {
                            out.buttons |= RELOAD
                        }
                        if !reloading && !low && !on {
                            self.peek_for[1] += TICK
                        }
                        if self.peek_for[1] > PEEK_TURN {
                            self.give_up_peek(t)
                        }
                        // Down while it turns where it would rise into the body's view, or stand in
                        // another's.
                        if (dx, dz) == (0.0, 0.0) || !stood {
                            out.stance = Stance::Crouch
                        }
                        self.why = "out:peek-aim";
                        return out;
                    }
                    self.peek_back = Some((t, 0.0));
                    // At the spot, or held still short of it (another body's line can stop a crouched
                    // step), the time to give up runs only while the body is out of its sight.
                    let held = me.mv.vx.hypot(me.mv.vz) < r.settled;
                    if ((dx, dz) == (0.0, 0.0) || held) && self.seen[t].gone > 0.0 {
                        self.peek_for[2] += TICK
                    }
                    if self.peek_for[2] > PEEK_SHOW {
                        self.give_up_peek(t)
                    }
                    let go = (-dx).atan2(-dz);
                    let stance = if up { Stance::Stand } else { Stance::Crouch };
                    (out.forward, out.right, out.stance, self.why) = if (dx, dz) == (0.0, 0.0) {
                        (0.0, 0.0, stance, "out:peek-rise")
                    } else {
                        ((go - self.aim.yaw).cos(), (self.aim.yaw - go).sin(), stance, "out:peek-step")
                    };
                    return out;
                }
                if f.guessed {
                    self.seen[t].known = false;
                    self.let_go();
                    (out.yaw, out.pitch) = (self.aim.yaw, self.aim.pitch);
                    return out;
                }
                // A step aside under way as the target went from view is finished, its view on where the
                // target was, before it holds.
                if self.phase == Phase::Move && self.cover.is_none() && self.phase_for > 0.0 {
                    let at = self.watched(t);
                    aim(
                        &mut self.aim,
                        Some(toward(eye, [at[0], at[1] + Stance::Stand.eye() * 0.72, at[2]])),
                        t as u32,
                        &AIM,
                        self.skill,
                        &mut self.rng,
                        TICK,
                    );
                    if let Some(way) = self.aside(nav, w, &me.mv, self.aim.yaw.cos(), self.aim.yaw.sin()) {
                        (out.forward, out.right, out.yaw, out.pitch) = (way.0, way.1, self.aim.yaw, self.aim.pitch);
                        (self.walk, self.why) = (None, "out:step-on");
                        return out;
                    }
                }
                // At its cover with that hit fresh, it holds there.
                if ((f.gone <= REGAIN || ducked) && !due) || (self.lost > 0.0 && (f.hit >= SHOT_BY || self.lost_run)) {
                    let at = self.watched(t);
                    aim(
                        &mut self.aim,
                        Some(toward(eye, [at[0], at[1] + Stance::Stand.eye() * 0.72, at[2]])),
                        t as u32,
                        &AIM,
                        self.skill,
                        &mut self.rng,
                        TICK,
                    );
                    // In the stance it fought in.
                    if self.phase != Phase::Move && self.crouch {
                        out.stance = Stance::Crouch
                    }
                    (out.yaw, out.pitch) = (self.aim.yaw, self.aim.pitch);
                    (self.walk, self.why) = (None, if self.lost > 0.0 { "out:lost-hold" } else { "out:blink-hold" });

                    return out;
                }

                // Where it was is looked over from close by: not there, it is not known of any more.
                if far_to(at) < r.checked && (at[1] - me.mv.y).abs() < 2.0 && f.hit >= SHOT_BY {
                    (self.seen[t].known, self.hunt_flat) = (false, None);
                    self.let_go()
                } else {
                    let to = if self.hunt_flat == Some(t) { at } else { self.hunt_to(nav, w, &me.mv, at) };
                    if to != at {
                        hunt_side = Some((t, at))
                    }
                    (goal, hurry, self.why) = (Some(to), far_to(at) > 20.0, "out:hunt")
                }
            }
            None => {}
        }
        if !feet {
            (out.yaw, out.pitch) = (self.aim.yaw, self.aim.pitch);
            return out;
        }
        // Looking over its kill it stands, its walk kept for after: down at the body where it lies, or for
        // one OPEN_VIEW off or more the open way nearest it, never a near wall face.
        if let Some((at, _)) = self.kill_view.filter(|_| me.mv.traverse.is_none() && !swimming(w, &me.mv)) {
            let want = toward(eye, [at[0], at[1] + KILL_LOW, at[2]]);
            let want = if far_to(at) < OPEN_VIEW {
                want
            } else {
                let y = open_yaw(w, eye, want.0, self.kill_yaw);
                self.kill_yaw = Some(y);
                (y, want.1)
            };
            aim(&mut self.aim, Some(want), AHEAD, &AIM, self.skill, &mut self.rng, TICK);
            if me.gun.ammo < g.mag * 0.5 {
                out.buttons |= RELOAD
            }
            (out.yaw, out.pitch, self.why) = (self.aim.yaw, self.aim.pitch, "kill:look");
            return out;
        }

        // Walking: to the goal, or with none to somewhere about home.
        if let (true, Some(_)) = (fleeing, goal) {
            // A walk away whose goal still lies on the far side from the enemy is kept to its end; any
            // other walk is dropped at once, not followed on toward the enemy until a new one is planned.
            let going = self.going_away(&me.mv, fled);
            if going.is_some() {
                goal = going
            } else {
                self.walk = None
            }
        }
        self.flee = fleeing;
        // With its view held off the walk (on the enemy in view, or getting away from one) it cannot press
        // a climb or vault the rules read along the view, with its feet going another way: it walks round.
        let held = self.held_view(fleeing);
        if held.is_some_and(|v| {
            self.walk.as_ref().and_then(|k| k.climb_way(nav)).is_some_and(|y| wrap_yaw(y - v).abs() > CLIMB_OFF)
        }) {
            self.walk = None
        }
        let moved = goal.is_some_and(|g| self.walk.is_none() || (g[0] - self.goal[0]).hypot(g[2] - self.goal[2]) > 3.0);

        if (moved || (goal.is_none() && self.walk.is_none()))
            && self.rest <= 0.0
            && *may_plan
            && me.mv.grounded
            && self.homeward <= 0.0
        {
            let to = goal.unwrap_or_else(|| {
                [home[0] + self.rng.range(-r.roam, r.roam), me.mv.y + 1.0, home[1] + self.rng.range(-r.roam, r.roam)]
            });
            *may_plan = false;
            self.rest = r.rest;
            let from = nav.near(me.mv.x, me.mv.y, me.mv.z);
            // A roam from main ground ends on main ground (`Nav::main`), never in a pocket it could not
            // walk out of.
            let ends = |b: &u32| goal.is_some() || nav.on_main(*b) || from.is_some_and(|a| !nav.on_main(a));
            // A goal further off than a walk is planned for is walked to in legs.

            let leg = |to: [f64; 3]| {
                let k = (r.reach * 0.9 / far_to(to)).min(1.0);

                let end = |f: f64| {
                    nav.near(
                        me.mv.x + (to[0] - me.mv.x) * k * f,
                        me.mv.y + (to[1] - me.mv.y) * k * f,
                        me.mv.z + (to[2] - me.mv.z) * k * f,
                    )
                    .filter(ends)
                };
                let tried = if k < 1.0 {
                    (self.short..LEGS.len()).find_map(|i| end(LEGS[i]).map(|b| (i, b)))
                } else {
                    end(1.0).map(|b| (0, b))
                };
                (k, tried, from.zip(tried).and_then(|(a, (_, b))| plan(nav, a, b, self.salt, held)))
            };
            let (k, tried, mut planned) = leg(to);
            let mut to = to;
            // A side point the walk to which is much longer than the walk to the body's own place (round a
            // wall the other way) is given up for that place.
            if let (Some((t, at)), Some(side)) = (hunt_side, &planned) {
                if let (_, _, Some(flat)) = leg(at) {
                    let (a, b) = (side.length(nav), flat.length(nav));
                    if a > (b * HUNT_LONGER).min(b + HUNT_FARTHER) {
                        (to, planned, self.hunt_flat) = (at, Some(flat), Some(t))
                    }
                }
            }
            match planned {
                Some(walk) => (self.walk, self.goal, self.fails, self.short) = (Some(walk), to, 0, 0),
                // A leg with no way to it: a shorter one next time, while there is one.
                None if from.is_some() && tried.is_some_and(|(i, _)| k < 1.0 && i + 1 < LEGS.len()) => {
                    self.short = tried.map_or(0, |(i, _)| i + 1)
                }
                None => {
                    self.short = 0;
                    // No way to a body it cannot see: it lets it go.
                    if let Some((t, _)) = hunt_side {
                        self.hunt_flat = Some(t)
                    } else if let Some(t) = self.target.filter(|&t| !fleeing && !self.in_view(t)) {
                        self.seen[t].known = false
                    }
                    self.fails = if from.is_none() {
                        r.fails
                    } else if goal.is_none() {
                        self.fails + 1
                    } else {
                        self.fails
                    };
                    if self.fails >= r.fails {
                        (self.homeward, self.fails, self.walk) = (r.homeward, 0, None)
                    }
                }
            }
        }
        if self.why.is_empty() {
            self.why = "roam"
        }
        let (mut ahead, mut walked) = (None, false);
        if self.homeward > 0.0 {
            self.why = "homeward";
            self.homeward -= TICK;
            // Straight home, turned off a step it could not walk back from (home_step); standing with
            // every way off it.
            let go = (-(home[0] - me.mv.x)).atan2(-(home[1] - me.mv.z));
            let turned = home_step(nav, &me.mv, go);
            self.heading = turned.unwrap_or(go);
            ahead = Some(if turned.is_some() { 1.0 } else { 0.0 });
            if ((self.homeward / TICK) as u32).is_multiple_of(32) {
                out.buttons |= JUMP
            }
        } else if let Some(walk) = self.walk.as_mut() {
            match walk.input_if(nav, &me.mv, self.heading, hurry, may_plan) {
                // A walk away is not followed along a leg that closes on the enemy: one along a wall
                // square to the way away, a little either side of square, is not closing.
                Some(mi)
                    if fleeing
                        && -mi.yaw.sin() * (fled[0] - me.mv.x) - mi.yaw.cos() * (fled[2] - me.mv.z)
                            > ALONG * (fled[0] - me.mv.x).hypot(fled[2] - me.mv.z) =>
                {
                    self.walk = None
                }
                Some(mi) => {
                    self.heading = mi.yaw;
                    ahead = Some(mi.forward);
                    // A sprint is run the way the view faces, and so is a climb.
                    let off = wrap_yaw(mi.yaw - self.aim.yaw).abs();
                    walked = true;
                    out.buttons |= if mi.mantle { MANTLE } else { 0 }
                        | if mi.sprint && off < 0.3 { SPRINT } else { 0 }
                        | if mi.walk { WALK } else { 0 };
                }
                None => {
                    if walk.lost {
                        self.rest = 2.0 * r.rest
                    }
                    self.walk = None
                }
            }
        }
        // Steering out of the sea it looks the way it swims, not back over the water.
        if ahead.is_none() && self.shore.is_some() && swimming(w, &me.mv) {
            ahead = Some(1.0)
        }
        let turn = self.turning.is_some_and(|u| Some(u.0) == self.target);
        if (!fleeing || turn) && self.target.is_none_or(|t| !self.in_view(t)) {
            // Its view goes the way it walks; close to where a body should be, or turning to a hit, it
            // watches that place.
            let watch = self
                .target
                .map(|t| self.watched(t))
                .filter(|&at| (turn || far_to(at) < 15.0) && out.buttons & MANTLE == 0);
            let want = match watch {
                Some(at) => toward(eye, [at[0], at[1] + Stance::Stand.eye() * 0.72, at[2]]),
                None => (self.heading, 0.0),
            };
            if turn {
                self.why = "threat:turn"
            }
            aim(
                &mut self.aim,
                ahead.or(watch.map(|_| 0.0)).map(|_| want),
                self.target.map_or(AHEAD, |t| t as u32),
                &AIM,
                self.skill,
                &mut self.rng,
                TICK,
            );
            if me.gun.ammo < g.mag * 0.5 {
                out.buttons |= RELOAD
            }
        }
        // Getting away with no walk to follow, or one it must first turn to: it backs straight off, as a
        // person backpedals.
        if fleeing && self.homeward <= 0.0 && ahead.is_none_or(|a| a <= 0.0) {
            let (ax, az) = (me.mv.x - fled[0], me.mv.z - fled[2]);
            let n = ax.hypot(az).max(1e-9);
            let free = |x: f64, z: f64| ground(nav, &me.mv, x, z) || next_to(nav, &me.mv, x * 0.5, z * 0.5);
            // Neither way closes on a body that hit it lately. Straight back shut (a gap that runs across
            // it), it keeps on the way it was going while that still gains ground.
            let v = me.mv.vx.hypot(me.mv.vz);
            let closes =
                |x: f64, z: f64| self.shooters.iter().any(|h| x * (h[0] - me.mv.x) + z * (h[2] - me.mv.z) > 0.0);
            let way = if free(ax / n, az / n) && !closes(ax, az) {
                Some((ax / n, az / n))
            } else if v > 0.5
                && !closes(me.mv.vx, me.mv.vz)
                && me.mv.vx * ax + me.mv.vz * az > 0.0
                && free(me.mv.vx / v, me.mv.vz / v)
            {
                Some((me.mv.vx / v, me.mv.vz / v))
            } else {
                None
            };
            if let Some((x, z)) = way {
                (self.heading, ahead, self.why) = ((-x).atan2(-z), Some(1.0), "backs-off")
            }
        }
        // Closing in with no walk to follow yet (the last dropped, the next not yet allowed), or one it
        // must first turn to.
        if let Some(to) = goal.filter(|_| closing && self.homeward <= 0.0 && ahead.is_none_or(|a| a <= 0.0)) {
            let (ax, az) = (to[0] - me.mv.x, to[2] - me.mv.z);
            let n = ax.hypot(az).max(1e-9);
            let straight = || {
                nav.near(me.mv.x, me.mv.y, me.mv.z)
                    .zip(nav.near(to[0], to[1], to[2]))
                    .is_some_and(|(a, b)| a == b || nav.straight(a, b))
            };
            if ground(nav, &me.mv, ax / n, az / n) && (self.walk.is_none() || straight()) {
                (self.heading, ahead, self.why) = ((-ax).atan2(-az), Some(1.0), "view:close-straight")
            }
        }
        // Closing in with a reload due and no step for the body or along a walk (no straight metre to it,
        // or the walk's heading still swinging round): it steps aside, never stood in the open reloading.
        if closing && due && self.homeward <= 0.0 && ahead.is_none_or(|a| a <= 0.0) {
            if let Some(way) = self.aside(nav, w, &me.mv, self.aim.yaw.cos(), self.aim.yaw.sin()) {
                (out.forward, out.right, self.why) = (way.0, way.1, "view:close-aside");
                ahead = None
            }
        }
        // The sticks are the view's: the heading is walked whichever way the view is turned.
        if let Some(go) = ahead {
            let way = self.heading;
            (out.forward, out.right) = (go * (way - self.aim.yaw).cos(), go * (self.aim.yaw - way).sin())
        }
        // Getting away, or reloading out of its enemy's sight, with no step to take (a dead end), it gets
        // down.
        let hides = fleeing || (due && self.phase == Phase::Move && self.target.is_some_and(|t| !self.in_view(t)));
        if hides && out.stance == Stance::Stand && out.forward == 0.0 && out.right == 0.0 && self.homeward <= 0.0 {
            out.stance = Stance::Crouch
        }
        (out.yaw, out.pitch) = (self.aim.yaw, self.aim.pitch);
        // Stuck on what the map does not know: a press along the view as sent this tick, which the rules
        // read.
        if walked && self.walk.as_ref().is_some_and(|k| k.unstick(nav, w, &me.mv, out.yaw)) {
            out.buttons |= MANTLE
        }
        out
    }
}
