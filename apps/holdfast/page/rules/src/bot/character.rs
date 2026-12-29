//! What a bot is like: its habits, its temper and how much it guards itself, and how it takes a shot.
use super::BotRules;
use crate::rng::Rng;

/// A bot's own ways in a fight, drawn once from its seed within the spread of people's.
#[derive(Clone, Copy, Debug)]
pub struct Habits {
    pub run: f64,
    pub flips: f64,
    pub low: f64,
    pub hold: f64,
    pub pull: f64,
}
impl Habits {
    pub(super) fn draw(rng: &mut Rng) -> Habits {
        // Most people crouch through all their firing; about a quarter hardly do.
        let low = if rng.next() < 0.75 { rng.range(0.8, 1.0) } else { rng.range(0.0, 0.3) };
        Habits {
            run: rng.range(4.0, 10.0),
            flips: rng.range(0.3, 1.8),
            low,
            hold: rng.range(0.6, 1.4),
            pull: rng.range(1.05, 1.4),
        }
    }
}

/// How a bot takes a shot beyond point blank: stopped standing, stopped crouched, from cover it moves to
/// first when it is in the open, or on the move.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Style {
    Stand,
    Crouch,
    Cover,
    Run,
}

/// The mix of styles between `spray` and `taps` and not being hit, as shares of run, cover, crouch, stand.
pub const MIX: [f64; 4] = [0.1, 0.3, 0.45, 0.15];

/// The style for a shot `far` metres off, `hit` while being hit, from a draw `u` in
/// [0, 1), with the run share `run_by` times `MIX`'s, taken from the stops in the open (crouch, stand).
pub fn style_for(far: f64, hit: bool, u: f64, run_by: f64, r: &BotRules) -> Style {
    let [mut run, mut cover, mut crouch, mut stand] = MIX;
    cover *= r.cover;
    if far > r.taps {
        (crouch, run) = (crouch + run * 0.5, run * 0.5)
    } else if far <= r.spray {
        run *= 2.0
    }
    if hit {
        (cover, run, crouch, stand) = (cover * 1.5, run * 1.3, crouch + stand, 0.0)
    }
    let mut u = u * (run + cover + crouch + stand);
    let stops = crouch + stand;
    let moved = (run * (run_by - 1.0)).clamp(0.0, stops * 0.9);
    let k = 1.0 - moved / stops;
    for (st, w) in [(Style::Run, run), (Style::Cover, cover), (Style::Run, moved), (Style::Crouch, crouch * k)] {
        if u < w {
            return st;
        }
        u -= w;
    }
    Style::Stand
}

/// How a bot takes a fight, drawn once from its seed on a stream of its own: a third each.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Temper {
    Careful,
    Steady,
    Aggressive,
}
impl Temper {
    pub(super) fn draw(seed: u32) -> Temper {
        let u = Rng::new(seed ^ TEMPERS).next();
        if u < 1.0 / 3.0 {
            Temper::Careful
        } else if u < 1.0 / 3.0 + 1.0 / 3.0 {
            Temper::Steady
        } else {
            Temper::Aggressive
        }
    }
}
const TEMPERS: u32 = 0x5bd1_e995;

/// A bot's own character, each 0 to 1 and fixed by its seed .
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Character {
    pub aggression: f64,
    pub defence: f64,
}
impl Character {
    #[cfg(test)]
    pub const MIDDLE: Character = Character { aggression: 0.5, defence: 0.5 };
    pub(super) fn draw(seed: u32) -> Character {
        Character { aggression: Rng::new(seed ^ TEMPERS).next(), defence: Rng::new(seed ^ DEFENCE).next() }
    }
    /// `r` as this bot plays it. Aggression: it closes in from nearer, sprays from farther, holds an angle
    /// less long before it hunts and pauses less between bursts.
    pub fn rules(&self, r: &BotRules) -> BotRules {
        let (a, d) = (self.aggression - 0.5, self.defence - 0.5);
        let by = |v: [f64; 2], f: f64| v.map(|x| x * f);
        BotRules {
            close: r.close * (1.0 - 1.2 * a),
            held: r.held * (1.0 + 0.4 * a),
            hold: by(r.hold, 1.0 - a),
            pause: by(r.pause, self.pace()),
            cover: r.cover * (1.0 + 2.0 * d),
            hide: by(r.hide, (1.0 + 3.0 * d).max(1.0)),
            hurt: r.hurt + HURT * (2.0 * d).max(0.0),
            ..*r
        }
    }
    /// What its pause between bursts is multiplied by.
    pub(super) fn pace(&self) -> f64 {
        1.0 - 0.6 * (self.aggression - 0.5)
    }
}
const DEFENCE: u32 = 0x7feb_352d;
/// The share of full health under which the most defensive bot ends a series of bursts after the first.
pub(super) const HURT: f64 = 0.6;
/// Where in the range bots' skills are drawn from `skill` is, 0 to 1.
pub(super) fn skill_share(skill: f64) -> f64 {
    ((skill - SKILL[0]) / (SKILL[1] - SKILL[0])).clamp(0.0, 1.0)
}
/// The range a bot's skill is drawn from.
pub(super) const SKILL: [f64; 2] = [0.25, 0.6];
