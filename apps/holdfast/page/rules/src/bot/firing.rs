//! How a bot fires: its bursts, sprays and taps, and what it pulls after a target is gone.
use super::character::{skill_share, Temper};
use super::targets::SHOT_BY;
use super::{Bot, BotRules, Feet, Phase, SPELL};
use crate::aim::{aim, toward, AIM};
use crate::input::{PlayerInput, FIRE, JUMP, MANTLE, SPRINT, WALK};
use crate::movement::{Stance, World, TICK};
use crate::nav::Nav;
use crate::player::Player;
use crate::sense::clear;
use crate::weapons::WeaponDef;

/// Beyond tap range the shots of a burst keep this many times the burst's beat, still under a quarter
/// second at skill 1.
const TAP_BEAT: f64 = 1.5;
/// A held pull this long after the last shot, seconds, opens a new spray.
const SPRAY_GAP: f64 = 0.4;
/// What a bot of the least and the most skill pulls back of the climb of held fire, as a share of its
/// habit's pull.
const HELD_PULL: [f64; 2] = [0.8, 1.0];
/// A spray of a bot of the least skill opens up to this many metres to one side of its target, and each
/// held round goes `WANDER` further off (none of either for the most skilled).
pub(super) const WIDE: f64 = 0.8;
const WANDER: f64 = 0.02;
pub(super) const WIDE_FROM: f64 = 10.0;
/// Up or down it opens by at most this share of that.
const WIDE_UP: f64 = 0.25;
/// Whether it fires at a target `far` metres off with the trigger held down, not in taps.
pub(super) fn held_fire(far: f64, r: &BotRules) -> bool {
    far <= r.long
}
/// The chance a bot holding the trigger on a target that drops from view fires on at where it went, and
/// for how long, seconds, least and most, both from the least to the most aggressive.
pub(super) const EDGE: [f64; 2] = [0.4, 1.0];
pub(super) const EDGE_FOR: [f64; 2] = [0.15, 0.7];
const EDGE_WALL: f64 = 0.2;
/// A burst opens off the target by up to this, rad, at skill 0.5, plus `MISS_LAG` seconds of the target's
/// motion across the view.
const BURST_MISS: f64 = 0.003;
const MISS_LAG: f64 = 0.04;

/// Its feet pulling on after a kill: the step kept (none for a hold) in the stance kept, walked at range
/// as it strafed.
fn trail_feet(out: &mut PlayerInput, ((forward, right), stance, walk): ((f64, f64), Stance, bool)) {
    (out.forward, out.right, out.stance) = (forward, right, stance);
    out.buttons &= !(SPRINT | JUMP | MANTLE | WALK);
    if walk && right != 0.0 {
        out.buttons |= WALK
    }
}
/// Seconds of a reaction, least and most.
pub(super) const REACT_DELAY: [f64; 2] = [0.2, 0.6];
/// Seconds a burst has to get onto its target before it is given up.
pub(super) const BURST_FOR: f64 = 1.5;
/// Seconds a bot hit lately waits for its view to rest on the target before it fires without.
pub(super) const HURRIED: f64 = 0.5;
pub(super) fn hurried(on: f64, since: f64, hit: bool) -> bool {
    hit && on >= HURRIED && since >= HURRIED
}

/// The reload as a tick's choices read it: whether one is under way after this tick, and the rounds in the
/// gun then. One that ends this tick has loaded its rounds: it is done, and nothing is chosen for it.
pub(super) fn reload_after(me: &Player, g: &WeaponDef) -> (bool, f64) {
    let gun = &me.gun;
    let on = gun.reloading - TICK > 0.0;
    (on, if gun.reloading > 0.0 && !on { g.mag } else { gun.ammo })
}

impl Bot {
    /// The shots of its next burst: the magazine near, else sized to the range and its temper (the fewest, and
    /// how many more it may draw).
    pub(super) fn burst(&mut self, far: f64, ammo: f64, r: &BotRules) -> u32 {
        let band = if far > r.taps {
            0
        } else if far > r.spray {
            1
        } else {
            2
        };
        let (least, more) = match self.temper {
            Temper::Aggressive => [(3, 2), (3, 4), (5, 6)],
            _ => [(2, 2), (2, 3), (4, 5)],
        }[band];
        let (least, more) = if held_fire(far, r) { (least + 4, more + 1) } else { (least, more) };
        let n = least + (self.rng.next() * more as f64) as u32;
        let n = ((n as f64 * self.habits.hold).round() as u32).max(2);
        let loaded = ammo.max(1.0) as u32;
        if far <= r.held {
            loaded
        } else {
            n.min(loaded)
        }
    }

    /// A burst begins (see `burst`), its shots thrown off by a miss it does not know of (see
    /// `BURST_MISS`), with the target crossing its view at `lat` rad/s.
    pub(super) fn open_burst(&mut self, far: f64, ammo: f64, lat: f64, r: &BotRules) {
        (self.phase, self.phase_for, self.left) = (Phase::Burst, BURST_FOR, self.burst(far, ammo, r));
        (self.whole, self.yielded, self.yield_in) = (far <= r.held, false, None);
        let (way, size) = (self.shakes.range(0.0, std::f64::consts::TAU), self.shakes.range(0.4, 1.0));
        let size = size * (BURST_MISS + lat * MISS_LAG) * (1.3 - 0.6 * self.skill);
        self.miss = [way.cos() * size, way.sin() * size];
    }

    /// A tick of a burst fired with the trigger held on body `t`, `far` metres off: whether it looks now
    /// for somewhere better to be.
    pub(super) fn yields(&mut self, t: usize, far: f64, hurt: bool, r: &BotRules) -> bool {
        let flanked = || {
            !self.finishes(t, far)
                && (0..self.foes.len()).any(|j| {
                    j != t && self.foes[j].hit < SHOT_BY && self.pressed(j) && self.seen[j].known && !self.in_view(j)
                })
        };
        if !held_fire(far, r) || !(hurt || flanked()) {
            (self.yielded, self.yield_in) = (false, None);
            return false;
        }
        let left = self.yield_in.map_or(0.0, |s| s - TICK);
        let look = self.yield_in.is_some() && left <= 0.0;
        self.yielded |= look;
        self.yield_in = Some(if left > 0.0 {
            left
        } else {
            REACT_DELAY[0] + (REACT_DELAY[1] - REACT_DELAY[0]) * 0.5 * (self.styles.next() + self.character.aggression)
        });
        look
    }

    /// A tick of pulling on at a body it has not seen die (`trail`), with `loaded` a round to fire.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn pull_on(
        &mut self,
        nav: &Nav,
        w: &World,
        me: &Player,
        eye: [f64; 3],
        g: &WeaponDef,
        loaded: bool,
        mut out: PlayerInput,
        r: &BotRules,
    ) -> Option<PlayerInput> {
        let mut t = self.trail.take().filter(|_| loaded)?;
        if t.edge && !clear(w, eye, t.at) {
            t.left = t.left.min(EDGE_WALL)
        }
        let way = match t.feet {
            Feet::Strafe(k) => self
                .aside(nav, w, &me.mv, self.aim.yaw.cos(), self.aim.yaw.sin())
                .filter(|w| w.0 == 0.0 && w.1 * k > 0.0)?,
            _ => (0.0, 0.0),
        };
        (self.pull_in, self.since_shot) = (self.pull_in - TICK, self.since_shot + TICK);
        aim(&mut self.aim, Some(toward(eye, t.at)), t.who, &AIM, self.skill, &mut self.trails, TICK);

        if self.pull_in <= 0.0 {
            self.fire(&mut out, g, t.far, r, true);
            t.shots -= 1;
        } else if held_fire(t.far, r) {
            out.buttons |= FIRE
        }
        out.buttons |= t.keep;
        trail_feet(&mut out, (way, t.stance, t.far > r.spray));
        (out.yaw, out.pitch, self.why) = (self.aim.yaw, self.aim.pitch, "view:pull-on");
        t.left -= TICK;
        if t.left > 0.0 && t.shots > 0 {
            self.trail = Some(t)
        }
        Some(out)
    }

    /// Whether its strafe turns now, by its habit's rate (`Habits::flips`); if so, when it next does.
    pub(super) fn flip(&mut self) -> bool {
        if self.flip_in > 0.0 {
            return false;
        }
        self.flip_in = -(1.0 - self.habit.next()).ln() / self.habits.flips;
        true
    }

    /// How far to one side the first round of a spray at a body `far` metres off opens at most, rad (see
    /// `WIDE`).
    fn opens_by(&self, far: f64) -> f64 {
        WIDE / far.max(WIDE_FROM) * (1.0 - skill_share(self.skill)).powi(2)
    }

    /// Pulls the trigger, and how long until the next pull: a burst keeps a beat, slower at tap range, and
    /// a spray goes as fast as the gun allows a hand.
    pub(super) fn fire(&mut self, out: &mut PlayerInput, g: &WeaponDef, far: f64, r: &BotRules, trail: bool) {
        out.buttons |= FIRE;
        self.sprays = held_fire(far, r);
        if !trail {
            if self.since_shot > SPELL {
                let k = if held_fire(far, r) {
                    HELD_PULL[0] + (HELD_PULL[1] - HELD_PULL[0]) * skill_share(self.skill)
                } else {
                    1.0
                };
                self.pull_down = self.rng.range(self.habits.pull - 0.15, self.habits.pull + 0.15) * k
            }
            let opens = self.since_shot > SPRAY_GAP;
            self.since_shot = 0.0;
            if held_fire(far, r) {
                let from = far.max(WIDE_FROM);
                if opens {
                    let (side, size) = (if self.shakes.next() < 0.5 { -1.0 } else { 1.0 }, self.opens_by(far));
                    self.miss = [
                        self.miss[0] + side * size * self.shakes.range(0.6, 1.0),
                        self.miss[1] + size * self.shakes.range(-WIDE_UP, WIDE_UP),
                    ]
                }
                let size = self.miss[0].hypot(self.miss[1]);
                let way = if size > 0.0 { self.miss.map(|m| m / size) } else { [0.0, 1.0] };
                for (m, w) in self.miss.iter_mut().zip(way) {
                    *m += w * WANDER / from * (1.0 - skill_share(self.skill))
                }
            }
        }
        let rng = if trail { &mut self.trails } else { &mut self.rng };
        let slow = r.slow - (r.slow - 1.0) * self.skill;
        let beat = rng.range(r.beat[0], r.beat[1])
            * slow
            * if far > r.taps {
                TAP_BEAT
            } else if far > r.spray {
                1.0
            } else {
                0.5
            };
        // A pull before the gun is ready again is lost.
        self.pull_in = if held_fire(far, r) {
            (if self.pull_in > -TICK { self.pull_in.min(0.0) } else { 0.0 }) + 60.0 / g.rpm
        } else {
            beat.max(60.0 / g.rpm)
        };
    }
}
