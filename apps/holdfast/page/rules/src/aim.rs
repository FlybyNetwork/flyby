//! How a bot turns its view onto a point: a hand moving a mouse, not a lock.
use crate::movement::TICK;
use crate::player::{wrap_yaw, PITCH_LIMIT};
use crate::rng::Rng;

#[derive(Clone, Copy, Debug)]
pub struct AimRules {
    /// The fastest the view turns, rad/s.
    pub turn: f64,
    /// Seconds from something new to look at to the hand moving, least and most at skill 1; at skill 0
    /// `slow` times that.
    pub react: [f64; 2],
    pub slow: f64,
    /// A move's seconds at skill 1, `time[0] + time[1] * log2(1 + size / width)` with the size and `width`
    /// in rad; at skill 0 `clumsy` times that.
    pub time: [f64; 2],
    pub width: f64,
    pub clumsy: f64,
    /// How far a move lands from where it was meant, as a share of its size, least and most: for a turn of
    /// a radian or more at skill 1 (half that for a small one), and `rough` times that at skill 0.
    pub land: [f64; 2],
    pub rough: f64,
    /// Seconds between one move ending and the next starting, least and most.
    pub gap: [f64; 2],
    /// The view is on the point within this, rad, unless the caller says otherwise: no move is made for
    /// less.
    pub near: f64,
    /// The share of a followed target's speed the hand turns at, least and most, drawn again at every
    /// move; and the seconds to pick that speed up.
    pub keep_up: [f64; 2],
    pub follow: f64,
    /// Beats a second of that following: a slow hand movement goes in stops and goes, never at one steady
    /// speed.
    pub beat: f64,
    /// The hand's wobble at rest standing, rad, and about how long it drifts one way, seconds.
    pub wobble: f64,
    pub wander: f64,
    /// Radians of miss for each radian the target moves across the view, at skill 0 and at skill 1.
    pub miss: [f64; 2],
    /// Seconds for a miss to fall to about a third while the bot stays on its target, at skill 0 and at
    /// skill 1.
    pub settle: [f64; 2],
    /// Seconds one direction of miss is kept before another is drawn.
    pub redraw: f64,
}
pub const AIM: AimRules = AimRules {
    turn: 12.0,
    react: [0.16, 0.25],
    slow: 1.15,
    time: [0.07, 0.035],
    width: 0.01,
    clumsy: 1.4,
    land: [0.04, 0.12],
    rough: 1.25,
    gap: [0.04, 0.11],
    near: 0.002,
    keep_up: [0.7, 0.95],
    follow: 0.15,
    beat: 9.0,
    wobble: 0.0015,
    wander: 0.2,
    miss: [0.15, 0.04],
    settle: [0.6, 0.2],
    redraw: 0.25,
};

/// One bot's view and the hand moving it.
#[derive(Clone, Copy, Debug, Default)]
pub struct Aim {
    pub yaw: f64,
    pub pitch: f64,
    /// The view's turning speed as it shows on the view, rad/s, across then up.
    pub vel: [f64; 2],
    /// How far off the target the bot is trying to look, rad on the view, across then up.
    pub off: [f64; 2],
    /// Where the target was on the last tick, the way the miss is being pushed, and how long that way is
    /// kept.
    was: Option<[f64; 2]>,
    way: [f64; 2],
    keep: f64,
    /// The target's own speed across the view as the hand has picked it up, rad/s, and the share of it it
    /// keeps up with.
    lead: [f64; 2],
    gain: f64,
    /// Where the following is in its beat, rad: it starts from a stop when the hand starts.
    beat: f64,
    /// Which target it is on; none for a fresh hand, so any first target is new to it.
    who: Option<u32>,
    /// The move under way: how far it turns the view (across, up), its seconds and the seconds it has run
    /// (none at 0 seconds); and the seconds before the next may start.
    go: [f64; 2],
    span: f64,
    run: f64,
    wait: f64,
    /// Seconds of the reaction still to run: the hand neither moves nor follows, and the bot does not
    /// fire.
    startle: f64,
    /// The wobble: how far the view is off the hand, where it drifts to, and the seconds before it drifts
    /// elsewhere.
    sway: [f64; 2],
    drift: [f64; 2],
    turns: f64,
    /// How steady the hand is held, set by the caller: 1 standing, less crouched or in the sights, 0 no
    /// wobble at all.
    pub hold: f64,
    /// More wobble after a sprint or a big turn, fading by one a second: at 1 the wobble is four times its
    /// rest.
    pub rush: f64,
    /// How near the point the bot calls its view on it, rad; 0 for the rules' `near`.
    pub fine: f64,
}

/// The yaw and pitch that look from `eye` at `at`.
pub fn toward(eye: [f64; 3], at: [f64; 3]) -> (f64, f64) {
    let d = [at[0] - eye[0], at[1] - eye[1], at[2] - eye[2]];
    ((-d[0]).atan2(-d[2]), d[1].atan2(d[0].hypot(d[2])))
}

/// The angle between the view and a yaw and pitch, rad.
pub fn off_by(a: &Aim, want: (f64, f64)) -> f64 {
    let v = |yaw: f64, pitch: f64| [-yaw.sin() * pitch.cos(), pitch.sin(), -yaw.cos() * pitch.cos()];
    let (p, q) = (v(a.yaw, a.pitch), v(want.0, want.1));
    (p[0] * q[0] + p[1] * q[1] + p[2] * q[2]).clamp(-1.0, 1.0).acos()
}

impl Aim {
    /// Whether it is still reacting to something it has just seen: its hand has not started, and nothing
    /// is fired.
    pub fn reacting(&self) -> bool {
        self.startle > 0.0
    }
    /// Whether a move of the hand is under way.
    pub fn turning(&self) -> bool {
        self.span > 0.0
    }
}

/// `who` has just come into view, new or back from out of it: a new turn, taken after a moment to react,
/// with nothing of the last carried into it.
pub fn react(a: &mut Aim, who: u32, r: &AimRules, skill: f64, rng: &mut Rng) {
    (a.who, a.was, a.lead, a.off, a.keep, a.beat) = (Some(who), None, [0.0, 0.0], [0.0, 0.0], 0.0, 0.0);
    a.startle = reaction(r, skill, rng);
    a.wait = a.wait.max(a.startle);
}

/// Seconds a person at `skill` takes to react to something it sees, drawn afresh.
pub fn reaction(r: &AimRules, skill: f64, rng: &mut Rng) -> f64 {
    rng.range(r.react[0], r.react[1]) * (r.slow + (1.0 - r.slow) * skill.clamp(0.0, 1.0))
}

/// `who` just seen at `at` (a yaw and pitch): reacted to as by `react`.
pub fn react_seen(a: &mut Aim, who: u32, at: (f64, f64), sight: f64, r: &AimRules, skill: f64, rng: &mut Rng) {
    react(a, who, r, skill, rng);
    if a.span > 0.0 {
        let left = 1.0 - reach((a.run / a.span).min(1.0));
        let gap = [wrap_yaw(at.0 - a.yaw) * across(a.pitch), at.1 - a.pitch];
        if (gap[0] - a.go[0] * left).hypot(gap[1] - a.go[1] * left) > sight {
            a.span = 0.0
        }
    }
}

/// One tick of the view toward `want` (a yaw and pitch), or coming to rest with nothing to look at. `who`
/// names the target: another one is reacted to as by `react`.
pub fn aim(a: &mut Aim, want: Option<(f64, f64)>, who: u32, r: &AimRules, skill: f64, rng: &mut Rng, dt: f64) {
    if !(dt > 0.0 && dt.is_finite() && skill.is_finite()) {
        return;
    }
    let want = want.filter(|w| w.0.is_finite() && w.1.is_finite());
    let skill = skill.clamp(0.0, 1.0);
    let by = |v: [f64; 2]| v[0] + (v[1] - v[0]) * skill;
    // In steps no longer than a game tick, so a long tick moves the hand as short ones do.
    let n = (dt / TICK).ceil().max(1.0);
    let h = dt / n;
    let Some((yaw, pitch)) = want else {
        // Nothing to look at: the move under way runs out and the hand stays there; what it knew of a
        // target is gone.
        (a.was, a.off, a.lead) = (None, [0.0, 0.0], [0.0, 0.0]);
        for _ in 0..n as usize {
            step(a, None, r, skill, rng, h)
        }
        return;
    };
    if a.who != Some(who) {
        react(a, who, r, skill, rng)
    }
    // How far the target moved across the view since the last tick: a new target is the whole turn to it.
    let from = a.was.unwrap_or([a.yaw, a.pitch]);
    let step_ = [wrap_yaw(yaw - from[0]) * across(pitch), pitch - from[1]];
    let moved = step_[0].hypot(step_[1]);
    // A target being followed is led at its own speed, picked up over a moment and never faster than the
    // hand turns.
    let pace = if a.was.is_some() { (r.turn * dt / moved.max(1e-12)).min(1.0) / dt } else { 0.0 };
    for k in 0..2 {
        a.lead[k] += (step_[k] * pace - a.lead[k]) * (1.0 - (-dt / r.follow).exp())
    }
    a.was = Some([yaw, pitch]);
    a.keep -= dt;
    if a.keep <= 0.0 {
        let way = rng.range(0.0, std::f64::consts::TAU);
        (a.way, a.keep) = ([way.cos(), way.sin()], r.redraw);
    }
    let (grow, fade) = (moved * by(r.miss), (-dt / by(r.settle)).exp());
    a.off = [(a.off[0] + a.way[0] * grow) * fade, (a.off[1] + a.way[1] * grow) * fade];
    for _ in 0..n as usize {
        step(a, Some((yaw, pitch)), r, skill, rng, h)
    }
}

/// The share of a minimum-jerk move done at `t` of its time: the bell-shaped speed of a hand's quick
/// reach.
fn reach(t: f64) -> f64 {
    t * t * t * (10.0 - 15.0 * t + 6.0 * t * t)
}

/// One step of the hand of at most a tick: the move under way, else a pause, else a new move when the view
/// is off the point; with the followed speed under it and the wobble on top.
fn step(a: &mut Aim, want: Option<(f64, f64)>, r: &AimRules, skill: f64, rng: &mut Rng, h: f64) {
    a.startle -= h;
    let mut v = [0.0, 0.0];
    if want.is_some() && a.startle <= 0.0 {
        let follow = a.gain * (1.0 - a.beat.cos());
        v = [a.lead[0] * follow, a.lead[1] * follow];
        a.beat = (a.beat + std::f64::consts::TAU * r.beat * h) % std::f64::consts::TAU;
    }
    if a.span > 0.0 {
        let (t0, t1) = (a.run / a.span, ((a.run + h) / a.span).min(1.0));
        let k = (reach(t1) - reach(t0)) / h;
        v = [v[0] + a.go[0] * k, v[1] + a.go[1] * k];
        a.run += h;
        if t1 >= 1.0 {
            (a.span, a.wait) = (0.0, a.wait.max(rng.range(r.gap[0], r.gap[1])))
        }
    } else if a.wait > 0.0 {
        a.wait -= h;
    } else if let Some((yaw, pitch)) = want {
        // Judged on the view as it shows, wobble and all.
        let gap = [wrap_yaw(yaw - a.yaw) * across(a.pitch) + a.off[0], pitch + a.off[1] - a.pitch];
        if gap[0].hypot(gap[1]) > if a.fine > 0.0 { a.fine } else { r.near } {
            plan(a, gap, r, skill, rng)
        } else {
            a.wait = rng.range(r.gap[0], r.gap[1]) * 0.5
        }
    }
    let fast = v[0].hypot(v[1]);
    if fast > r.turn {
        v = [v[0] * r.turn / fast, v[1] * r.turn / fast]
    }
    a.vel = v;
    turn(a, h);
    // The wobble drifts about the hand toward a point redrawn now and then, wider after a sprint or a big
    // turn.
    a.turns -= h;
    if a.turns <= 0.0 {
        let (way, wide) = (
            rng.range(0.0, std::f64::consts::TAU),
            r.wobble * a.hold * (1.0 + 3.0 * a.rush.min(1.5)) * rng.next().sqrt(),
        );
        (a.drift, a.turns) = ([way.cos() * wide, way.sin() * wide], r.wander * rng.range(0.6, 1.4));
    }
    let k = 1.0 - (-h * 2.0 / r.wander).exp();
    let d = [(a.drift[0] - a.sway[0]) * k, (a.drift[1] - a.sway[1]) * k];
    a.sway = [a.sway[0] + d[0], a.sway[1] + d[1]];
    a.yaw = wrap_yaw(a.yaw + d[0] / across(a.pitch));
    a.pitch = (a.pitch + d[1]).clamp(-PITCH_LIMIT, PITCH_LIMIT);
    a.rush = (a.rush - h).max(0.0);
}

/// A new move for a view `gap` (across, up) off the point: aimed where the point will be when it ends,
/// sized and timed as a hand's, and landing a little short or long and to one side.
fn plan(a: &mut Aim, gap: [f64; 2], r: &AimRules, skill: f64, rng: &mut Rng) {
    a.gain = rng.range(r.keep_up[0], r.keep_up[1]);
    let clumsy = r.clumsy + (1.0 - r.clumsy) * skill;
    let time =
        |size: f64| ((r.time[0] + r.time[1] * (1.0 + size / r.width).log2()) * clumsy).max(1.875 * size / r.turn);
    // What the followed speed will not make up over the move, guessed short.
    let lag = rng.next() * (1.0 - a.gain);
    let t = time(gap[0].hypot(gap[1]));
    let aimed = [gap[0] + a.lead[0] * lag * t, gap[1] + a.lead[1] * lag * t];
    let size = aimed[0].hypot(aimed[1]);
    let share = rng.range(r.land[0], r.land[1]) * (0.5 + 0.5 * size.min(1.0)) * (r.rough + (1.0 - r.rough) * skill);
    // Short more often than long, as hands are.
    let along = 1.0 + if rng.next() < 0.6 { -share } else { share };
    let side = rng.range(-0.4, 0.4) * share;
    a.go = [aimed[0] * along - aimed[1] * side, aimed[1] * along + aimed[0] * side];
    (a.span, a.run) = (time(size), 0.0);
    a.rush = a.rush.max(size * 0.8);
}

/// How much of a turn of yaw shows on the view at this pitch: all of it level, little of it looking up or
/// down.
fn across(pitch: f64) -> f64 {
    pitch.cos().max(0.05)
}

fn turn(a: &mut Aim, dt: f64) {
    a.yaw = wrap_yaw(a.yaw + a.vel[0] * dt / across(a.pitch));
    let pitch = a.pitch + a.vel[1] * dt;
    a.pitch = pitch.clamp(-PITCH_LIMIT, PITCH_LIMIT);
    if a.pitch != pitch {
        a.vel[1] = 0.0
    }
}
