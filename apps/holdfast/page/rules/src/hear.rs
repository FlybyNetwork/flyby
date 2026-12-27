//! What a bot hears. Not audio: every sound has a reach, the distance it carries, and how loud it is to a
//! bot is how far into that reach the bot stands.
use crate::movement::{gait, swimming, MoveState, World, JOG, SPRINT, SWIM_SPEED, TICK, WALK};
use crate::sense::Seen;

#[derive(Clone, Copy, Debug)]
pub struct HearRules {
    /// The share of a sound's reach inside which it is loud, and inside which it is plain; from there to
    /// the edge of the reach it is faint.
    pub loud: f64,
    pub plain: f64,
    /// Seconds a plain and a faint sound must go on to be heard.
    pub plain_for: f64,
    pub faint_for: f64,
    /// Seconds of quiet in which a part-heard sound is lost.
    pub fade: f64,
    /// Seconds of steady sound one sharp sound (a shot) counts as: plain, one is heard; faint, it takes
    /// more than one.
    pub bang: f64,
    /// Seconds over which a whole hearing's worth of shots fades.
    pub echo: f64,
    /// The share of the din a sound must be to be made out in it, and the seconds a shot stays in the din.
    pub drown: f64,
    /// The distance, metres, a bot's own sounds are as loud to it as.
    pub own: f64,
    /// Metres within which a sound is next to the bot, and how many times sooner a plain or faint one
    /// there is heard.
    pub near: f64,
    pub near_quick: f64,
}
pub const HEAR: HearRules = HearRules {
    loud: 0.125,
    plain: 0.5,
    plain_for: 0.5,
    faint_for: 3.0,
    fade: 1.0,
    bang: 2.4,
    echo: 2.4,
    drown: 0.5,
    own: 4.0,
    near: 10.0,
    near_quick: 3.0,
};

/// How far sounds carry, metres. A jog's steps are loud through a wall (5 m), plain from the building next
/// door (20 m) and faint from across a street (40 m). The game's audio is to be mixed to these.
pub const STEPS_SPRINT: f64 = 48.0;
pub const STEPS: f64 = 40.0;
pub const STEPS_SOFT: f64 = 12.0;
/// Below this gait (movement::gait), m/s, steps are soft: midway between a walk and a jog, as the clips
/// are cut. Below `STILL` there are none.
const SOFT_UNDER: f64 = (WALK + JOG) / 2.0;
const STILL: f64 = 0.5;

/// The reach of the sound a body facing `yaw` is making by moving now: 0 when it makes none.
pub fn steps(w: &World, s: &MoveState, yaw: f64) -> f64 {
    if s.traverse.is_some() {
        return STEPS_SPRINT;
    }

    // A swimmer is heard by its stroke across the water, not by how fast it dives or rises; a plunge
    // faster than any stroke is heard as a fall is.
    let speed = if swimming(w, s) && s.vy.abs() <= SWIM_SPEED + 0.1 {
        s.vx.hypot(s.vz)
    } else if s.grounded {
        gait(w, s, yaw)
    } else {
        s.vx.hypot(s.vz).hypot(s.vy)
    };
    if speed < STILL {
        return 0.0;
    }
    if speed < SOFT_UNDER {
        return STEPS_SOFT;
    }
    if speed > (JOG + SPRINT) / 2.0 {
        STEPS_SPRINT
    } else {
        STEPS
    }
}

/// How far one bot has got with hearing one body, 0 to 1. It is kept for the body, not for each sound: a
/// body once heard goes on being heard while any sound of it reaches the bot.
#[derive(Clone, Copy, Debug, Default)]
pub struct Heard {
    pub charge: f64,
    pub shots: f64,
}

/// How loud a sound of `reach` metres made at `at` is at `ear`: how many times over it reaches the bot, 0
/// out of its reach. A jog's steps 4 m off are 10.
pub fn loudness(ear: [f64; 3], at: [f64; 3], reach: f64) -> f64 {
    let far = apart(ear, at);
    if reach > 0.0 && far < reach {
        reach / far.max(0.5)
    } else {
        0.0
    }
}

/// How loud a shot carrying `reach` metres is at `ear`: `loudness` eased to silence at the reach by 1 −
/// (far / reach)^4, as the game plays it, so a far shot is no louder to a bot than to a player.
pub fn shot_loudness(ear: [f64; 3], at: [f64; 3], reach: f64) -> f64 {
    let loud = loudness(ear, at, reach);
    if loud > 0.0 {
        loud * (1.0 - (apart(ear, at) / reach).powi(4))
    } else {
        0.0
    }
}

pub(crate) fn apart(a: [f64; 3], b: [f64; 3]) -> f64 {
    ((b[0] - a[0]).powi(2) + (b[1] - a[1]).powi(2) + (b[2] - a[2]).powi(2)).sqrt()
}

/// How loud the bot's own sound of `reach` metres is in its own ears: as if made `own` metres off. A bot
/// hears past its own steps, but not far past them.
pub fn own(reach: f64, r: &HearRules) -> f64 {
    if reach > 0.0 {
        reach / r.own
    } else {
        0.0
    }
}

/// The din one body's sound has to be made out in.
pub fn din(louds: &[f64], i: usize, mine: f64) -> f64 {
    let top = louds.iter().copied().fold(0.0, f64::max);
    mine + if louds.iter().position(|&l| l == top) == Some(i) {
        0.0
    } else {
        louds.iter().sum::<f64>() - louds.get(i).copied().unwrap_or(0.0)
    }
}

/// One tick of listening for a body at `at` making a steady sound of `reach` metres (0 for none), such as
/// steps.
pub fn hear(h: &mut Heard, ear: [f64; 3], at: [f64; 3], reach: f64, din: f64, r: &HearRules) -> bool {
    h.shots = (h.shots - TICK / r.echo).max(0.0);
    match needs(loudness(ear, at, reach), apart(ear, at), din, r) {
        None => {
            h.charge = (h.charge - TICK / r.fade).max(0.0);
            false
        }
        Some(needs) => {
            h.charge = (h.charge + TICK / needs).min(1.0);
            h.charge >= 1.0
        }
    }
}

/// One shot of `reach` metres (`shot`), on the tick it is made: call `hear` on that tick as well, with the
/// body's steps, so the quiet between shots is counted once.
pub fn bang(h: &mut Heard, ear: [f64; 3], at: [f64; 3], reach: f64, din: f64, r: &HearRules) -> bool {
    let Some(needs) = needs(shot_loudness(ear, at, reach), apart(ear, at), din, r) else {
        return false;
    };
    h.shots = (h.shots + r.bang / needs).min(1.0);
    if h.charge + h.shots >= 1.0 {
        h.charge = 1.0
    }
    h.charge >= 1.0
}

/// The seconds a sound `loud` at the bot and `far` m off must go on to be heard.
fn needs(loud: f64, far: f64, din: f64, r: &HearRules) -> Option<f64> {
    if !(loud > 0.0 && loud >= din * r.drown) {
        return None;
    }
    let quick = if far < r.near { r.near_quick } else { 1.0 };
    Some(if loud >= 1.0 / r.loud {
        1e-9
    } else if loud >= 1.0 / r.plain {
        r.plain_for / quick
    } else {
        r.faint_for / quick
    })
}

/// A heard body is expected where the sound came from, as one last seen there would be; it has not been
/// seen.
pub fn heard(seen: &mut Seen, at: [f64; 3]) {
    (seen.known, seen.at, seen.age) = (true, at, 0.0)
}
