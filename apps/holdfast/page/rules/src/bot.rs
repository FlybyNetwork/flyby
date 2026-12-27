//! A bot that plays a deathmatch.
use crate::aim::{aim, off_by, react_seen, reaction, toward, Aim, AimRules, AIM};
use crate::ballistics::{spent_before, trace_world, BulletSpec, BULLET_GRAVITY, ROUND};
use crate::damage::MAX_HEALTH;
use crate::gun::view_turn;
use crate::hear::{self, Heard, HEAR};
use crate::hitbox::{aim_point, body as shape, first_strike, reaches, show_yaw, Body as Shape, BodyPose};
use crate::input::{PlayerInput, ADS, FIRE, JUMP, MANTLE, RELOAD, SPRINT, WALK};
use crate::movement::{
    float_at, floor_under, ground_at, hill, posture, spawn, swimming, MoveState, Stance, World, CROUCH_SPEED, GRAVITY,
    JOG, RADIUS, TICK,
};
use crate::nav::{Nav, Walk, NAV};
use crate::player::{
    eye_point, look as look_held, may_fire, shot_direction, wrap_yaw, Player, PlayerTick, PITCH_LIMIT,
};
use crate::rng::Rng;
use crate::sense::{clear, cover, cover_where, exposed, exposed_in, look, shows_any, Cover, Seen, SENSE};
use crate::terrain::terrain_height;
use crate::weapons::WeaponDef;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct BotRules {
    /// Ticks between looks at the other bodies; a look costs lines through the world.
    pub look_every: u32,
    /// Seconds between placings of a body that is heard and not seen, and how far off its place may be
    /// put, as a share of how far away it is (never less than half a metre).
    pub place_every: f64,
    pub place_off: f64,
    /// Outside this, metres, a bot closes in between bursts; inside it, it moves to cover or a step aside.
    pub close: f64,
    /// From this far, metres, it shoots through the sights.
    pub sights: f64,
    /// A bot of no skill takes this times as long between shots as one of skill 1.
    pub slow: f64,
    /// The chest's half width, metres: a bot fires while it believes its view is within this of its
    /// target.
    pub chest: f64,
    /// Seconds a move between bursts lasts, least and most; and the time it stays down behind cover,
    /// counted from when it is there and fully down, so even the shortest reads as a duck and not a bob.
    pub side: [f64; 2],
    pub hide: [f64; 2],
    /// Within this, metres, it moves as it shoots, as a player would; beyond it, it fires only slower than
    /// `settled`, m/s.
    pub point_blank: f64,
    pub settled: f64,
    /// Beyond `taps`, metres, it fires two or three shots a burst at a slower beat; beyond `spray` a few;
    /// inside it, it sprays.
    pub taps: f64,
    pub spray: f64,
    /// Within `held`, metres, it holds an automatic gun's trigger until its target is down or hidden or
    /// the magazine is out; from there to `long`, for a long burst (see `held_fire`).
    pub held: f64,
    pub long: f64,
    /// Seconds between the shots of a burst at skill 1, least and most; and the pause between two bursts
    /// from one spot.
    pub beat: [f64; 2],
    pub pause: [f64; 2],

    /// No walk is planned longer than this, metres (a further goal is walked to in legs), nor again within
    /// `rest` seconds.
    pub reach: f64,
    pub rest: f64,
    /// With nobody known it walks to places within this of its home, metres.
    pub roam: f64,
    /// Within this of where a body was last known, metres, with it not in view, it is not there.
    pub checked: f64,
    /// Walks about home in a row that found no way before it heads for home in a straight line, and for
    /// how long, seconds.
    pub fails: u32,
    pub homeward: f64,
    /// Seconds it holds the spot it came back out to with the enemy out of view, least and most, before it
    /// hunts.
    pub hold: [f64; 2],
    /// How much its style's cover share weighs (see `style_for`), and the share of full health under which
    /// it ends a series of bursts after the first and takes cover.
    pub cover: f64,
    pub hurt: f64,
}
pub const BOT: BotRules = BotRules {
    look_every: 4,
    place_every: 0.5,
    place_off: 0.08,
    close: 35.0,
    sights: 12.0,
    slow: 1.6,
    chest: 0.2,
    side: [0.5, 1.3],
    hide: [0.5, 0.7],

    point_blank: 8.0,
    settled: 0.6,
    taps: 25.0,
    spray: 10.0,
    held: 20.0,
    long: 35.0,
    beat: [0.06, 0.11],
    pause: [0.25, 0.5],
    reach: 60.0,
    rest: 0.5,
    roam: 35.0,
    checked: 2.5,
    fails: 3,
    homeward: 1.5,
    hold: [1.5, 3.0],
    cover: 1.0,
    hurt: 0.0,
};

/// Where a leg toward a far goal may end, as parts of the longest leg: the first with ground under it and
/// a way to it.
const LEGS: [f64; 4] = [1.0, 0.75, 0.5, 0.25];
/// Metres ahead a walk home looks for ground it knows.
const HOME_AHEAD: f64 = 1.5;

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

/// Another body as a bot may sense it on a tick: where it is and the reach of a shot it fired on the last
/// tick (0 for none).
#[derive(Clone, Copy, Debug)]
/// `facing` is the way its hips face (twist::angle on its view), `hold` and `gait` its hit body's
/// (BodyPose::of_player), `yaw` and `pitch` its view's.
pub struct Body<'a> {
    pub mv: &'a MoveState,
    pub yaw: f64,
    pub pitch: f64,
    pub facing: f64,
    pub gait: crate::gait::Gait,
    pub shot: f64,
}
impl Body<'_> {
    /// Its hit body's pose, level and unaimed.
    fn pose(&self) -> BodyPose {
        let hips = crate::body_state::BodyState { facing: crate::player::wrap_yaw(self.facing), step: 0, ticks: 0.0 };
        BodyPose { gait: self.gait, hips, ..BodyPose::of(self.mv, show_yaw(self.yaw, self.mv)) }
    }
}

/// What the view is turned to when it is on no body.
const AHEAD: u32 = u32::MAX;

pub struct Bot {
    pub aim: Aim,
    /// Its last pull was of held fire (`held_fire`): its miss goes across moving as well.
    sprays: bool,
    rng: Rng,
    /// 0 to 1: how well it aims, and how quick its eye is (1 is `sense`'s rule).
    pub skill: f64,
    pub quick: f64,
    /// How it takes a fight (see `Temper`).
    pub temper: Temper,
    /// How hard it pushes and how much it guards itself (see `Character`).
    pub character: Character,
    /// How it fights apart from its aim, the stream its coins for them are drawn from, and seconds to its
    /// next turn of strafe while firing, and left of a step it takes stopped between bursts.
    pub habits: Habits,
    habit: Rng,
    flip_in: f64,
    step_for: f64,

    /// What it knows of each other body, by seat.
    pub seen: Vec<Seen>,
    heard: Vec<Heard>,
    /// Seconds until each heard body is placed again.
    place_in: Vec<f64>,
    /// The body it is on, if any.
    pub target: Option<usize>,

    pub walk: Option<Walk>,
    /// Where the walk's goal is, the way its feet are heading, and the seconds until it may plan again.
    goal: [f64; 3],
    heading: f64,
    rest: f64,
    fails: u32,
    homeward: f64,
    /// How many of LEGS have had no way to them since the last walk planned.
    short: usize,
    pull_in: f64,
    side: f64,
    side_for: f64,
    /// Seconds since its way at point blank last changed (see `SIDE_HOLD`).
    side_since: f64,
    /// The step aside under way, as (ahead, right) on the sticks, how long and how far it has gone and
    /// where it stood last tick: kept while there is ground on along it and it gets on.
    way: Option<(f64, f64)>,
    way_for: f64,
    way_gone: f64,
    way_from: [f64; 2],
    way_ran: bool,
    way_next: bool,
    /// The way is a step along a lane (see `aside`), not one on the sticks.
    way_lane: bool,
    /// The ways that gained nothing in this move, as directions on the ground, and where it stood and how
    /// its view was turned (cos, sin) when the first did.
    failed: Vec<([f64; 2], bool)>,
    failed_from: [f64; 4],
    /// In a fight: what it is doing, for how long more, the shots left in its burst, the bursts left from
    /// this spot, whether it crouches to shoot, where it is moving to.
    phase: Phase,
    phase_for: f64,
    left: u32,
    bursts: u32,
    crouch: bool,
    cover: Option<[f64; 3]>,
    since_shot: f64,
    /// Whether `cover` is a spot to hide at: crouched there, it waits out its move and any reload, in view
    /// or not.
    hide: bool,
    /// Whether it went to hide for the reload under way, and got there or gave the run up: whoever finds
    /// it, it does not close in until done.
    hid_to_reload: bool,
    shied: bool,
    /// Whether its target was inside `close` at its last move between bursts, until it is out past
    /// `CLOSE_SLACK` more.
    inside: bool,
    /// Seconds it has pushed toward `cover` without moving.
    stuck: f64,
    /// Its run to a hiding spot while its time there (drawn from `hide`) waits on its getting there and
    /// down; None when its time runs as it goes (a hold, a move between bursts) or once it is down there.
    ran: Option<Run>,

    /// Where it comes back out to fire after hiding at `cover`, when that is another spot.
    peek: Option<[f64; 3]>,
    /// The spot it last hid at against its target: it goes back to it when the target drops from view
    /// nearby.
    den: Option<[f64; 3]>,

    /// Seconds still to wait, stopped, before a burst.
    steady: f64,

    /// The target its cover and hiding spot were chosen against: neither is any use against
    /// another.
    against: Option<usize>,
    /// What it knows of each seat beyond `seen` for the choice of its threat (see `threat`).
    foes: Vec<Foe>,
    /// A seat it turns to for a hit from out of view, and the seconds left of the turn.
    turning: Option<(usize, f64)>,
    /// Where its last target died and the seconds left it holds its view there (`AFTER_KILL`), with no
    /// other target.
    kill_view: Option<([f64; 3], f64)>,
    /// The body the match last said its own round killed (`killed`), not yet looked at.
    kill_of: Option<usize>,
    /// The open way it last chose to look along for its kill (`open_yaw`), kept while that stays clear.
    kill_yaw: Option<f64>,
    /// Seconds it has held its threat, since it last moved from one body (or none) to another (see
    /// `DWELL`), and the body it left when its threat took over as much the nearer (see `KEEP`).
    held: f64,
    won_near: Option<usize>,
    /// The eyes, as it believes them, of every seat that hit it in the last `SHOT_BY` seconds: no hiding
    /// spot in their view.
    shooters: Vec<[f64; 3]>,
    /// Whether its walk is one away from its enemy, and whether a reload is under way or due.
    flee: bool,
    due: bool,
    /// The nav's way, place by place, to the spot it walks to when that is not straight on (see
    /// `way_point`).
    hide_way: Vec<u32>,
    /// Seconds until it looks again for cover from a noticed flanker after a look that found none.
    seek_in: f64,
    /// Whether it had a body in view on its last tick.
    engaged: bool,
    /// Put into a new life since its last tick, which starts it knowing nothing.
    fresh: bool,
    /// How far it pulls its view against the gun's kick, across then down, rad, and the share of the kick
    /// it pulls against this spell of firing.
    comp: [f64; 2],
    pull_down: f64,
    /// Mid-burst on a body in view on its last tick: which, the view it aimed for and the shots left in
    /// the burst.
    firing: Option<(usize, Trail)>,
    /// The body in view its last pull was at.
    fired_at: Option<usize>,
    /// Its target dead under its fire and the death not yet seen (see `TRAIL`).
    trail: Option<Trail>,
    /// Its stream for pulling on after a kill (see `TRAILS`).
    trails: Rng,
    /// Its stream for the miss a burst opens on (see `SHAKES`), and what is left of that miss, rad across
    /// then up.
    shakes: Rng,
    miss: [f64; 2],
    /// The miss its last thought input's shots take off its view (yaw, pitch rad; see `turn_shots`), none
    /// without the trigger.
    shot_off: [f64; 2],
    /// How its feet have gone since its last shot at a body in view.
    since_shot_feet: Feet,
    /// What it aims at of a body in view: whose, which of `PARTS` (None for its middle), and seconds
    /// before it looks for a better.
    part: Option<(usize, Option<usize>, f64)>,
    /// Out of view, the place it watches for its target, and the last place it knew the target at.
    watch_at: Option<[f64; 3]>,
    known_at: [f64; 3],
    /// Seconds it still watches for a target that dropped from view while it was firing at it, before it
    /// goes after it.
    lost: f64,
    /// That watch is the one after a run to hide given up (see `give_up_run`), not a fight: kept off the
    /// target's line while its hit is fresh, and held where it cannot step off.
    lost_run: bool,
    /// Where the bullets that hit it since its last think came from, and whose they were.
    hits: Vec<([f64; 3], usize)>,
    /// The rule of `think` that chose this tick's move, for the tests.
    pub why: &'static str,
    #[cfg(test)]
    pub reacts: Reacts,
    /// Afloat, the place it swims for to step out of the water (see `shore`).
    shore: Option<Shore>,
    /// The ways out it gave up on since it last got out (foot to top, x and z of each).
    shore_off: Vec<[f64; 4]>,
    shore_still: ([f64; 2], f64),
    shore_phase: u32,

    /// Its own taste in ways (`Nav::route_by`), from its seed.
    salt: u32,
    /// The side it hunts from, -1 to 1 (see `HUNT_WIDE`), from its seed.
    hunt_side: f64,
    /// The body whose side point (see `hunt_to`) it gave up: it hunts that body at its own place.
    hunt_flat: Option<usize>,

    /// The runs to hide it gave up (see `give_up_run`): the body each spot was to hide it from, the spot,
    /// and the seconds it has been farther than `GIVEN_UP_AWAY` from it on end.
    given_up: Vec<(Option<usize>, [f64; 3], f64)>,
    /// The body the cover it makes for was chosen to hide it from.
    hid_from: Option<usize>,
    /// A peek back (see `PEEK_ON`).
    peek_back: Option<(usize, f64)>,
    peek_for: [f64; 4],
    peek_at: Option<[f64; 3]>,
    peek_done: Vec<(usize, f64)>,
    peek_on: Option<(usize, f64)>,
    /// Its second stream of random numbers, the one noticing draws from (see `notice`), and a forced
    /// outcome for every draw.
    wits: Rng,
    #[cfg(test)]
    force: Option<bool>,

    /// Its move is a step off the line of a shooter (see `step_off`, `meet_ambush`): a step aside, never a
    /// close-in.
    off: bool,
    /// The shooters out of view whose hits it noticed, each on its own.
    heed: Vec<Heed>,

    /// Seconds since its target's first hit put off while lining up at its spot or coming out after a peek
    /// hit (0 for none).
    held_off: f64,
    /// Ducked back once from its spot by a hit from its target out of view.
    peek_hit: bool,

    /// How it takes its shots beyond point blank this engagement, the stream it is drawn from, the seconds
    /// until a hit taken while stopped changes it, and whether one has this stop.
    pub style: Style,
    styles: Rng,
    restyle: Option<f64>,
    restyled: bool,
    /// Whether its burst was opened near, for the whole magazine; whether that or any held burst may be
    /// broken off now, and the seconds until it looks to (see `yields`).
    whole: bool,
    yielded: bool,
    yield_in: Option<f64>,
    /// The way it last moved aside on the move since its last shot (-1 left, 1 right, 0 none): see
    /// `SIDE_HOLD`.
    strafed: f64,
}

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
    fn draw(rng: &mut Rng) -> Habits {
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
/// Mixed into its seed for the stream its habits and their coins are drawn from, leaving its other streams
/// as they were.
const HABITS: u32 = 0xd3a2_646c;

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
/// Mixed into its seed for the stream its styles are drawn from, so the choice leaves its other streams as
/// they were.
const STYLES: u32 = 0xc2b2_ae35;

/// How a bot takes a fight, drawn once from its seed on a stream of its own: a third each.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Temper {
    Careful,
    Steady,
    Aggressive,
}
impl Temper {
    fn draw(seed: u32) -> Temper {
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
    fn draw(seed: u32) -> Character {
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
    fn pace(&self) -> f64 {
        1.0 - 0.6 * (self.aggression - 0.5)
    }
}
const DEFENCE: u32 = 0x7feb_352d;
/// The share of full health under which the most defensive bot ends a series of bursts after the first.
const HURT: f64 = 0.6;
/// An aggressive bot closes in between bursts from beyond this share of `BotRules::close`, a careful one
/// only from beyond `close` over it.
const PUSH: f64 = 0.8;

/// What a bot did over its life, for the tests: hits it drew for, those it noticed, times it looked for cover
/// from the shooter of one and found it, runs given up at their cap, and hiding spots chosen.
#[cfg(test)]
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Reacts {
    pub unseen: u32,
    pub noticed: u32,
    pub cover: u32,
    pub looked: u32,
    pub run_capped: u32,
    pub chosen: u32,
}

/// A noticed hit from out of view: the shooter, the seconds left of the delay before it counts, and whether it
/// has looked for cover against it.
#[derive(Clone, Copy, Debug)]
struct Heed {
    by: usize,
    wait: f64,
    sought: bool,
}

/// Whether a round `o` fires along its view passes a body on its feet at height `feet`, its eye at `eye`,
/// within `NEAR_MISS` to the side, over the head or under the feet, with nothing in between.
fn near_miss(w: &World, eye: [f64; 3], feet: f64, o: &Body) -> bool {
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

/// Seconds for its pull against the gun's kick to catch up most of the way: a hand follows the kick it
/// sees, late.
const RECOIL_LAG: f64 = 0.12;
/// A person pulls before the view is quite on: beyond point blank a bot fires within this many times the
/// window its hand settles to (people's first shots land well off the middle).
const TRIGGER: f64 = 4.0;
/// Beyond tap range the shots of a burst keep this many times the burst's beat, still under a quarter
/// second at skill 1.
const TAP_BEAT: f64 = 1.5;
/// Holding the trigger it keeps it down while its view is within this many times the window it opens fire
/// on.
const SPRAY_OFF: f64 = 6.0;
/// But at most this far off, rad (20 degrees), unless it would open fire so: as far as its own strafe
/// slides a body two metres off across its view before its hand answers (0.2 s at 3.5 m/s).
const SPRAY_MOST_OFF: f64 = 0.35;
/// A held pull this long after the last shot, seconds, opens a new spray.
const SPRAY_GAP: f64 = 0.4;
/// What a bot of the least and the most skill pulls back of the climb of held fire, as a share of its
/// habit's pull.
const HELD_PULL: [f64; 2] = [0.8, 1.0];
/// A spray of a bot of the least skill opens up to this many metres to one side of its target, and each
/// held round goes `WANDER` further off (none of either for the most skilled).
const WIDE: f64 = 0.8;
const WANDER: f64 = 0.02;
const WIDE_FROM: f64 = 10.0;
/// Up or down it opens by at most this share of that.
const WIDE_UP: f64 = 0.25;
/// How many times `AIM`'s reaction a bot of the least and the most skill takes to a target that comes into
/// view; one hit in the last `SHOT_BY` is alert, and takes `AIM`'s own at most.
const REACTS: [f64; 2] = [2.2, 0.7];
/// The same at most for one a round of a shooter it knows of went close by in the last `SHOT_BY`; and the
/// chance each such round has it change how it takes its shots, as a hit does.
const MISSED_REACT: f64 = 1.25;
const MISSED_HEED: f64 = 0.35;
/// No reaction to a new sight is shorter, seconds: a person's quickest.
const REACT_LEAST: f64 = 0.15;
/// Where in the range bots' skills are drawn from `skill` is, 0 to 1.
fn skill_share(skill: f64) -> f64 {
    ((skill - SKILL[0]) / (SKILL[1] - SKILL[0])).clamp(0.0, 1.0)
}
/// Whether it fires at a target `far` metres off with the trigger held down, not in taps.
fn held_fire(far: f64, r: &BotRules) -> bool {
    far <= r.long
}
/// The chance a bot holding the trigger on a target that drops from view fires on at where it went, and
/// for how long, seconds, least and most, both from the least to the most aggressive.
const EDGE: [f64; 2] = [0.4, 1.0];
const EDGE_FOR: [f64; 2] = [0.15, 0.7];
const EDGE_WALL: f64 = 0.2;
/// A bullet past its body nearer than this, metres, is a near miss.
const NEAR_MISS: f64 = 1.0;
/// A burst opens off the target by up to this, rad, at skill 0.5, plus `MISS_LAG` seconds of the target's
/// motion across the view.
const BURST_MISS: f64 = 0.003;
const MISS_LAG: f64 = 0.04;
/// Mixed into its seed for the stream a burst's miss is drawn from, so its other streams draw as they did.
const SHAKES: u32 = 0x7f4a_7c15;
/// The chance that a new place for a target out of view takes its eye at once; else it keeps watching
/// where it was.
const LOOK_NEW: f64 = 0.7;

/// A fight from a distance goes: stop, a burst (or a few, with pauses), move, and again.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Settle,
    Burst,
    Pause,
    Move,
}

/// The round it keeps back for a quick reload.
const KEPT_BACK: f64 = 1.0;
/// Shots closer together than this, seconds, are one spell of firing: a bot at point blank picks a way at
/// random at most once a spell.
const SPELL: f64 = 1.0;

/// Pulls on a body that has just died, before the bot has seen it die, or on the edge one just went behind
/// (`edge`).
#[derive(Clone, Copy, Debug)]
struct Trail {
    edge: bool,
    left: f64,
    at: [f64; 3],
    who: u32,
    shots: u32,
    far: f64,
    feet: Feet,
    stance: Stance,
    keep: u32,
}

/// A tick's feet in a fight: stood still, a step straight across (its way), or any other move.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Feet {
    Hold,
    Strafe(f64),
    Other,
}

impl Feet {
    fn of(out: &PlayerInput) -> Feet {
        if out.forward != 0.0 {
            Feet::Other
        } else if out.right == 0.0 {
            Feet::Hold
        } else {
            Feet::Strafe(out.right.signum())
        }
    }
    /// Over two spans: the same move throughout, or another.
    fn then(self, next: Feet) -> Feet {
        if self == next {
            self
        } else {
            Feet::Other
        }
    }
}

/// Mixed into its seed for the stream a pull on after a kill is drawn from, so a kill under its fire
/// leaves its first stream, and all it chooses by it, as it was.
const TRAILS: u32 = 0x3c6e_f372;

/// The longest burst a bot sprays (see `burst`): the most it pulls on at a body it has not seen die at
/// point blank.
const SPRAY_MOST: u32 = 8;

/// The chance a bot whose target dies mid-burst pulls on before it sees the death, and that moment as a share
/// of its reaction (`reaction`).
const TRAIL: f64 = 0.45;
const TRAIL_FOR: f64 = 1.5;

/// Its feet pulling on after a kill: the step kept (none for a hold) in the stance kept, walked at range
/// as it strafed.
fn trail_feet(out: &mut PlayerInput, ((forward, right), stance, walk): ((f64, f64), Stance, bool)) {
    (out.forward, out.right, out.stance) = (forward, right, stance);
    out.buttons &= !(SPRINT | JUMP | MANTLE | WALK);
    if walk && right != 0.0 {
        out.buttons |= WALK
    }
}
/// At point blank it changes the way it moves at most once in this, seconds, firing or not; firing on the
/// move beyond it, it turns its strafe no sooner than this after a shot.
const SIDE_HOLD: f64 = 0.4;
/// Seconds on at its speed a run-firing bot looks ahead for its target still in view.
const RUN_LOOK: f64 = 0.3;
/// Seconds a step between bursts may last, and the seconds before the next burst it ends by to come to
/// rest.
const STEP_MOST: f64 = 0.3;
const STEP_REST: f64 = 0.15;
/// Cover further than this on foot, metres, is not a step or two away.
const COVER: f64 = 4.0;
/// A cover spot: where, whether it hides there, the spot beside to fire from, its place (`u32::MAX` for a
/// den).
type Spot = ([f64; 3], bool, Option<[f64; 3]>, u32);
/// Metres past `close` a bot that was inside it must be before it closes in again: a step back over the
/// line, then one on, would rock it in place.
const CLOSE_SLACK: f64 = 2.0;
/// Off the view by more than this (radians), a climb or vault is not pressed: the rules take one only near
/// the view's way.
const CLIMB_OFF: f64 = 0.9;
/// The cosine off square to the way away within which a walk away's leg is not taken as closing on the
/// enemy.
const ALONG: f64 = 0.25;
/// Seconds a body that hurt it counts as hurting it, in view or not.
const SHOT_BY: f64 = 2.0;
/// Seconds from its last hit a body out of view that pressed it is still taken to press it, unseen since
/// (see `pressing_eyes`): long enough to wait out a shooter it hides from, short of a fight long over.
const PRESS_KEEP: f64 = 10.0;
/// A peek back at a body that presses it.
const PEEK_ON: f64 = 0.1;
const PEEK_WAIT: [f64; 3] = [0.0, 0.15, 0.3];
const PEEK_SHOW: f64 = 0.4;
/// Seconds of a peek's turn that never brings its view to rest on the body before it lets the press go and
/// hunts.
const PEEK_TURN: f64 = 2.0;
/// Seconds of a reaction to a body that shows where a peek back holds its view: an angle held on a known
/// body. Shown within `PRIMED_FOR` seconds of its last peek.
const PRIMED: AimRules = AimRules { react: [0.03, 0.1], ..AIM };
const PRIMED_FOR: f64 = 0.5;
/// How near its spot between bursts it stops, metres: it is there.
const AT_SPOT: f64 = 0.4;
/// Metres short of a hide spot that shows it standing at which it ducks.
const DUCK_IN: f64 = 1.0;
/// A run to a hiding spot: seconds run, its cap (set on its first tick), and when it got there.
#[derive(Clone, Copy, Debug)]
struct Run {
    s: f64,
    cap: Option<f64>,
    there: Option<f64>,
}
/// The pace, m/s, and the start, seconds, a run to a hiding spot is allowed: the jog's slowest way, the
/// back diagonal at 3.1 m/s, and the step up to it.
const RUN_PACE: f64 = 3.0;
const RUN_START: f64 = 0.2;
/// The crouch's slowest way, m/s, as `RUN_PACE` is the jog's.
const CROUCH_PACE: f64 = RUN_PACE * CROUCH_SPEED / JOG;
/// The most seconds a bot at its hiding spot waits to be down before its time there runs: getting down
/// takes 0.26 s.
const GET_DOWN: f64 = 0.5;
fn run_cap(off: f64, grade: f64) -> f64 {
    off / (RUN_PACE * hill(grade)) + RUN_START
}
/// The steepest rise of the land, rise over run, along the straight line from feet `a` to `b`, sampled a
/// metre apart.
fn steepest(w: &World, a: [f64; 3], b: [f64; 3]) -> f64 {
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
fn walks_straight(nav: &Nav, me: &MoveState, d: [f64; 3]) -> bool {
    nav.near(me.x, me.y, me.z).zip(nav.near(d[0], d[1], d[2])).is_some_and(|(p, q)| p == q || nav.straight(p, q))
}
/// Seconds a threat is held before another of its class or a lower one may take over (see `threat`).
const DWELL: f64 = 1.0;
/// A body in plain view within this of the way a hit came, rad, fired it; one known of out of view, within
/// `HEARD_CONE`.
const HIT_CONE: f64 = 0.15;
const HEARD_CONE: f64 = 0.35;
/// How far off along a hit's way it puts a shooter it knew nothing of, metres: a guess, as a person's is.
const GUESS: f64 = 25.0;
/// Seconds it gives to turning onto the way of a hit from out of view, the first of a spell of them.
const TURN: f64 = 0.5;
/// Seconds a bot holds its view on a kill it made, and the metres of open line it wants ahead of that
/// view.
const AFTER_KILL: f64 = 2.5;
const OPEN_VIEW: f64 = 4.0;
/// Metres above where a kill lay that a view held on it looks: the body down on the ground.
const KILL_LOW: f64 = 0.2;
/// The yaw nearest `yaw`, by eighths of a half turn either way, along which the line from `eye` runs
/// `OPEN_VIEW` m clear; `yaw` itself when none does.
fn open_yaw(w: &World, eye: [f64; 3], yaw: f64, kept: Option<f64>) -> f64 {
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
/// Out of view no longer than this, seconds, a body back in view is the same sight: not reacted to or
/// stopped for anew.
const REGAIN: f64 = 0.3;
/// A body in plain view under this share of its threat's distance for `NEAR_FOR` seconds is much the
/// nearer threat; inside `CLOSE` metres it is so against a threat of any class (see `threat`).
const NEAR: f64 = 0.6;
const NEAR_FOR: f64 = 0.3;
/// Seconds in view, blinks and all, before a bot kept down from another takes a body come into view: a
/// sight of a tick or two that it turns to and back from costs it its cover and a reaction.
const GLANCE: f64 = 0.1;
const CLOSE: f64 = 10.0;
/// Firing on a body in view nearer than this, metres, a bot finishes that fight before another's hits take
/// its aim or send it to cover.
const FINISH: f64 = 10.0;
/// A threat taken as much the nearer is kept from the body it left for `DWELL`, and after it while in
/// plain view under this share of that body's distance.
const KEEP: f64 = 0.8;
const KEEP_CLOSE: f64 = 12.0;
/// The range a bot's skill is drawn from.
const SKILL: [f64; 2] = [0.25, 0.6];
/// Seconds between looks for a place to fire from while it waits hidden for want of one (see `come_out`).
const WAIT: f64 = 0.1;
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
const OWN_TURN: f64 = 0.66;
/// Seconds of a reaction, least and most.
const REACT_DELAY: [f64; 2] = [0.2, 0.6];
/// After a noticed shooter is let go, seconds before another hit may be noticed: a hit meanwhile goes to
/// the ordinary rules alone, which keep it from swinging between two shooters.
const REACT_REST: f64 = 2.0;
/// Seconds a burst has to get onto its target before it is given up.
const BURST_FOR: f64 = 1.5;
/// Seconds a bot hit lately waits for its view to rest on the target before it fires without.
const HURRIED: f64 = 0.5;
fn hurried(on: f64, since: f64, hit: bool) -> bool {
    hit && on >= HURRIED && since >= HURRIED
}
/// Mixed into its seed for its second stream: noticing or not leaves the first, and all it chooses by it,
/// as it was.
const WITS: u32 = 0x85eb_ca6b;

/// What a bot knows of one other seat beyond what it sees and hears of it (`Seen`).
#[derive(Clone, Copy, Debug)]
struct Foe {
    /// Seconds since a bullet of its hit the bot.
    hit: f64,
    /// Seconds out of plain view (0 in it), and how long it had been out when it last came back into it.
    gone: f64,
    back: f64,
    /// Whether where it is believed to be is only a guess along a hit's way: never seen or heard there;
    /// and the eye that hit came to, the near end of that way.
    guessed: bool,
    hit_eye: [f64; 3],
    /// The bot's own eye when its last hit came.
    hit_at: [f64; 3],
    /// Its hits on the bot in its current spell of them (none apart by more than `SHOT_BY`), one a tick.
    spell: u32,
    /// Seconds since each of its last `RECENT` hits on the bot, one a tick (infinite for none).
    ages: [f64; RECENT],
    /// Out of view, how far under a standing body's eye its eye is believed, metres: a hit from below puts
    /// it low.
    low: f64,
    /// Seconds in plain view much the nearer than the threat (see `NEAR`).
    near: f64,
    /// Seconds in plain view since it came into it after more than a blink (`REGAIN`): a blink does not
    /// start it again.
    shown: f64,
    /// Seconds since a noticed hit from it was let go (see `REACT_REST`), and whether it was let go for
    /// not hitting.
    calm: f64,
    freed: bool,
    /// Whether its last hit came from out of view.
    unseen: bool,
    /// Seconds since its last hit not hidden from it as the bot believes it, and as much between its last
    /// two hits.
    bare: f64,
    gap: f64,
    /// Seconds since its last near miss (`NEAR_MISS`), one of a shooter it knew of.
    missed: f64,
}
const NO_FOE: Foe = Foe {
    missed: f64::INFINITY,
    bare: f64::INFINITY,
    gap: f64::INFINITY,
    hit: f64::INFINITY,
    gone: f64::INFINITY,
    back: f64::INFINITY,
    guessed: false,
    hit_eye: [0.0; 3],
    hit_at: [f64::INFINITY; 3],
    spell: 0,
    ages: [f64::INFINITY; RECENT],
    low: 0.0,
    near: 0.0,
    shown: 0.0,
    calm: f64::INFINITY,
    freed: false,
    unseen: false,
};
/// Hits a seat's tally keeps: more in `SHOT_BY` than any bar on hits asks for.
const RECENT: usize = 16;
/// How far off a bot with no cover to reload in walks from its enemy at a time, metres.
const FLEE: f64 = 20.0;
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
fn looked() {}
#[cfg(test)]
fn looked() {
    tests::LOOKS.with(|n| n.set(n.get() + 1))
}
/// Seconds it keeps to a part that shows before it looks for a better one: about a person's reaction.
const PART_FOR: f64 = 0.25;
/// Mixed into its seed for its taste in ways (`Bot::salt`).
const WAYS: u32 = 0x27d4_eb2f;

/// Hunting a body out of view from farther than `HUNT_STRAIGHT` metres, it makes for a point off to its
/// own side of it, `HUNT_WIDE` of the way there and at most `HUNT_OFF` metres.
const HUNT_STRAIGHT: f64 = 8.0;
const HUNT_WIDE: f64 = 0.5;
const HUNT_OFF: f64 = 12.0;

/// A spot whose run it gave up may be taken again once it has been farther than `GIVEN_UP_AWAY` metres
/// from it for `GIVEN_UP_LAPSE` seconds on end: the fight it was given up in has moved on.
const GIVEN_UP_AWAY: f64 = 2.0 * COVER;
const GIVEN_UP_LAPSE: f64 = 10.0;
/// Metres about a spot whose run it gave up that are given up with it: the wall the walking map misses
/// blocks them too.
const GIVEN_UP_NEAR: f64 = 1.0;
/// The walk to that point is taken only up to `HUNT_LONGER` times and `HUNT_FARTHER` metres longer than
/// the walk to the body's own place.
const HUNT_LONGER: f64 = 1.5;
const HUNT_FARTHER: f64 = 10.0;
const SPACE: u32 = 0x1656_67b1;

impl Bot {
    /// It stands elsewhere: its ways are planned afresh.
    pub fn regrid(&mut self) {
        (self.walk, self.hide_way) = (None, Vec::new())
    }
    pub fn new(seed: u32) -> Bot {
        let mut rng = Rng::new(seed);
        let (skill, quick) = (rng.range(SKILL[0], SKILL[1]), rng.range(0.6, 1.0));
        let mut habit = Rng::new(seed ^ HABITS);
        let habits = Habits::draw(&mut habit);
        let flip_in = -(1.0 - habit.next()).ln() / habits.flips;
        let mut space = Rng::new(seed ^ SPACE);
        // Its side is the stream's second draw.
        space.next();
        let hunt_side = {
            let u = space.range(0.3, 1.0);
            if space.next() < 0.5 {
                -u
            } else {
                u
            }
        };
        Bot {
            aim: Aim::default(),
            rng,
            skill,
            quick,
            temper: Temper::draw(seed),

            character: Character::draw(seed),
            habits,
            habit,
            flip_in,
            step_for: 0.0,
            seen: Vec::new(),
            heard: Vec::new(),
            place_in: Vec::new(),
            target: None,

            walk: None,
            goal: [0.0; 3],
            heading: 0.0,
            rest: 0.0,
            fails: 0,
            homeward: 0.0,
            short: 0,
            pull_in: 0.0,
            side: 0.0,
            side_for: 0.0,
            side_since: SIDE_HOLD,
            way: None,
            way_for: 0.0,
            way_gone: 0.0,
            way_from: [0.0; 2],
            way_ran: false,
            way_next: false,
            way_lane: false,
            failed: Vec::new(),
            failed_from: [0.0; 4],
            phase: Phase::Settle,
            phase_for: 0.0,
            left: 0,
            bursts: 0,
            crouch: false,
            cover: None,
            since_shot: SPELL,
            hide: false,
            hid_to_reload: false,
            shied: false,
            inside: false,
            stuck: 0.0,
            ran: None,

            peek: None,
            den: None,

            steady: 0.0,

            against: None,
            foes: Vec::new(),
            turning: None,
            kill_view: None,
            kill_of: None,
            kill_yaw: None,
            held: 0.0,
            won_near: None,
            shooters: Vec::new(),
            flee: false,

            due: false,
            hide_way: Vec::new(),
            seek_in: 0.0,
            engaged: false,
            fresh: true,
            why: "",
            shore: None,
            shore_off: Vec::new(),
            shore_still: ([0.0; 2], 0.0),
            shore_phase: seed % SHORE_AGAIN,
            sprays: false,
            comp: [0.0; 2],
            pull_down: 0.7,
            firing: None,
            fired_at: None,
            trail: None,
            trails: Rng::new(seed ^ TRAILS),
            shakes: Rng::new(seed ^ SHAKES),
            miss: [0.0; 2],
            shot_off: [0.0; 2],
            since_shot_feet: Feet::Other,
            part: None,
            watch_at: None,
            known_at: [0.0; 3],
            lost: 0.0,
            lost_run: false,
            hits: Vec::new(),
            wits: Rng::new(seed ^ WITS),
            #[cfg(test)]
            force: None,
            #[cfg(test)]
            reacts: Reacts::default(),
            off: false,

            heed: Vec::new(),

            held_off: 0.0,
            peek_hit: false,

            style: Style::Stand,
            styles: Rng::new(seed ^ STYLES),
            restyle: None,
            restyled: false,
            whole: false,
            yielded: false,
            yield_in: None,
            strafed: 0.0,

            salt: (seed ^ WAYS) | 1,
            hunt_side,
            hunt_flat: None,

            given_up: Vec::new(),
            hid_from: None,
            peek_back: None,
            peek_for: [0.0; 4],
            peek_at: None,
            peek_done: Vec::new(),
            peek_on: None,
        }
    }

    #[cfg(test)]
    /// A bot of `seed` held to the steady temper and the middle character, whatever it would draw: for
    /// tests of the rules the others vary.
    pub fn steady(seed: u32) -> Bot {
        Bot { temper: Temper::Steady, character: Character::MIDDLE, ..Bot::new(seed) }
    }

    /// Beyond this, metres, it closes in between bursts (see `PUSH`).
    fn close(&self, r: &BotRules) -> f64 {
        match self.temper {
            Temper::Aggressive => r.close * PUSH,
            Temper::Careful => r.close / PUSH,
            Temper::Steady => r.close,
        }
    }

    /// A bullet fired from `from` (the shooter's eye) by seat `by` hit it on the last tick stepped, as the
    /// match reports a hit to the one hit.
    pub fn struck(&mut self, from: [f64; 3], by: usize) {
        self.hits.push((from, by))
    }
    /// What its last thought input's shots are turned off its view by (`turn_shots`).
    pub fn shot_off(&self) -> [f64; 2] {
        self.shot_off
    }

    /// Its own round killed seat `victim` on the last tick stepped, as the match credits a kill.
    pub fn killed(&mut self, victim: usize) {
        self.kill_of = Some(victim)
    }

    #[cfg(test)]
    /// Every draw to notice a hit from out of view comes out `n` (None: drawn), for tests. The draws are
    /// made either way.
    pub fn force_notice(&mut self, n: Option<bool>) {
        self.force = n
    }

    #[cfg(test)]
    /// Whether it noticed a hit from seat `i` out of view, and whether the delay is over and it counts
    /// with the ordinary rules.
    pub fn heeding(&self, i: usize) -> Option<bool> {
        self.heed.iter().find(|h| h.by == i).map(|h| h.wait <= 0.0)
    }

    /// A new life, at another place: what it knew and where it was going belong to the last.
    pub fn placed(&mut self) {
        (self.fresh, self.shore, self.shore_off, self.shore_still) = (true, None, Vec::new(), ([0.0; 2], 0.0))
    }

    /// Seat `i` has a new holder, or none: nothing known of the last one is true of them, and a leaver is
    /// no death.
    pub fn forget(&mut self, i: usize) {
        if self.firing.is_some_and(|f| f.0 == i) {
            self.firing = None
        }
        if self.trail.is_some_and(|t| t.who as usize == i) {
            self.trail = None
        }
        if self.fired_at == Some(i) {
            self.fired_at = None
        }
        if self.part.is_some_and(|p| p.0 == i) {
            self.part = None
        }
        if self.kill_of == Some(i) {
            self.kill_of = None
        }
        if i < self.seen.len() {
            (self.seen[i], self.heard[i], self.place_in[i]) = (Seen::default(), Heard::default(), 0.0)
        }
        if let Some(f) = self.foes.get_mut(i) {
            *f = NO_FOE
        }
        if self.turning.is_some_and(|t| t.0 == i) {
            self.turning = None
        }
        if self.won_near == Some(i) {
            self.won_near = None
        }
        if self.hunt_flat == Some(i) {
            self.hunt_flat = None
        }

        self.given_up.retain(|g| g.0 != Some(i));

        if self.hid_from == Some(i) {
            self.hid_from = None
        }
        self.peek_done.retain(|p| p.0 != i);
        if self.peek_back.is_some_and(|p| p.0 == i) {
            self.peek_back = None
        }
        self.heed.retain(|h| h.by != i);
        self.hits.retain(|h| h.1 != i);
        if self.target == Some(i) {
            self.target = None
        }
    }

    /// Cover chosen against one body is given up with it, along with the rest of the move made against it.
    fn drop_cover(&mut self) {
        (self.cover, self.hide, self.peek, self.den, self.against, self.hid_from) =
            (None, false, None, None, self.target, None)
    }

    /// A run to its hiding spot not made in time.
    fn give_up_run(&mut self) {
        let (from, den) = (self.hid_from.or(self.target), self.den);
        self.given_up.extend(self.cover.map(|c| (from, c, 0.0)));
        self.drop_cover();
        self.den = den;
    }

    /// A tick on the runs it gave up: a spot it has been far from for `GIVEN_UP_LAPSE` on end may be taken
    /// again, and one given up against a body now dead (None in `others`) at once.
    fn lapse_given_up(&mut self, me: &MoveState, others: &[Option<Body>]) {
        self.given_up.retain_mut(|g| {
            g.2 = if (g.1[0] - me.x).hypot(g.1[2] - me.z) > GIVEN_UP_AWAY { g.2 + TICK } else { 0.0 };
            g.2 < GIVEN_UP_LAPSE
        });
        self.given_up.retain(|g| g.0.is_none_or(|i| others.get(i).is_none_or(Option::is_some)));
    }

    /// Its target let go in the middle of a think: no walk to cover chosen against it goes on to the next.
    fn let_go(&mut self) {
        self.target = None;
        self.drop_cover();
        if self.phase == Phase::Move {
            self.phase = Phase::Settle
        }
    }

    #[cfg(test)]
    /// Moving between bursts: the spot it makes for, None inside for a step aside or a close-in.
    pub fn moving_to(&self) -> Option<Option<[f64; 3]>> {
        (self.phase == Phase::Move).then_some(self.cover)
    }

    #[cfg(test)]
    /// Hiding between bursts: the spot it hides at, and the one it means to fire from next when that is
    /// another.
    pub fn hiding(&self) -> Option<([f64; 3], Option<[f64; 3]>)> {
        self.cover.filter(|_| self.phase == Phase::Move && self.hide).map(|c| (c, self.peek))
    }

    /// Where it aims at body `i` in view.
    fn aim_at(&mut self, w: &World, eye: [f64; 3], i: usize, pose: &BodyPose, body: &Shape) -> [f64; 3] {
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
    fn believed_eyes(&self, i: usize) -> impl Iterator<Item = [f64; 3]> {
        let e = self.believed_eye(i);
        let near = self.foes.get(i).filter(|f| f.guessed).map(|f| {
            let o = f.hit_eye;
            [(o[0] + e[0]) / 2.0, (o[1] + e[1]) / 2.0, (o[2] + e[2]) / 2.0]
        });
        std::iter::once(e).chain(near)
    }

    /// The spot it already walks away to from an enemy at `from`, while that lies on the far side from it:
    /// no other is looked for.
    fn going_away(&self, me: &MoveState, from: [f64; 3]) -> Option<[f64; 3]> {
        let far_side = (self.goal[0] - me.x) * (me.x - from[0]) + (self.goal[2] - me.z) * (me.z - from[2]) > 0.0;
        (self.flee && self.walk.is_some() && far_side).then_some(self.goal)
    }

    /// The view's yaw while it is held off the walk: on the target in view, or on the enemy it gets away
    /// from (`fleeing`) unless it turns to face it.
    fn held_view(&self, fleeing: bool) -> Option<f64> {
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

    pub fn in_view(&self, i: usize) -> bool {
        self.seen.get(i).is_some_and(|s| s.known && s.notice >= 1.0 && s.age == 0.0)
    }

    /// The input for `tick`, the next to be stepped. `me` is the bot's player as last stepped, on seat
    /// `own`; `others` holds every seat, None for its own, an empty one and the dead.
    #[allow(clippy::too_many_arguments)]
    pub fn think(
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
        let r = &self.character.rules(r);

        // A walk is planned only on the ground, so afloat it swims for the nearest place it can step out
        // at.
        if self.fresh {
            (self.shore, self.shore_off) = (None, Vec::new())
        }
        let swim = swimming(w, &me.mv);
        // Out, it is handed back at once with a walk by the nav up to where the way out lands, which its
        // fight is free to drop.
        let mut landed = false;
        if let Some(s) = self.shore.filter(|_| !swim && *may_plan && landed_at(w, nav, &me.mv)) {
            *may_plan = false;
            let to = nav.near(s.land[0], s.land[1], s.land[2]);
            self.walk = nav.near(me.mv.x, me.mv.y, me.mv.z).zip(to).and_then(|(a, b)| Walk::by(nav, a, b, self.salt));
            if self.walk.is_some() {
                self.goal = s.land
            }
            landed = true;
        }
        let steer = swim || (self.shore.is_some() && !landed);
        let mut no_plan = false;
        let mut out = self.decide(w, nav, home, me, own, others, tick, if steer { &mut no_plan } else { may_plan }, r);
        if steer {
            // It never dives: what its fight asks of a stance on land, a crouch to hide or fire, would
            // sink it in the sea.
            out.stance = Stance::Stand;
            // Nothing its fight underneath meant for its feet outlasts the water: it is handed to the nav
            // on the land.
            (self.walk, self.fails, self.short) = (None, 0, 0);
            let still = &mut self.shore_still;
            if (me.mv.x - still.0[0]).hypot(me.mv.z - still.0[1]) > SHORE_STILL {
                *still = ([me.mv.x, me.mv.z], 0.0)
            } else {
                still.1 += TICK
            }
            // Held where it is (pressed on a wall it took for a way up), it gives that whole way out up.
            if still.1 > SHORE_GIVE_UP {
                still.1 = 0.0;
                if let Some(s) = self.shore.take() {
                    self.shore_off.push([s.foot[0], s.foot[2], s.rise[0], s.rise[2]])
                }
            }
            // Picking takes the tick's planning allowance, shared with the walks of every bot. A pick that
            // found nothing (it heads home) waits for its turn, or it would take every other bot's walks.
            let mut tried = false;
            if swim
                && ((self.shore.is_none() && self.homeward <= 0.0)
                    || (tick + self.shore_phase).is_multiple_of(SHORE_AGAIN))
                && *may_plan
            {
                (*may_plan, tried) = (false, true);
                self.shore = shore(w, nav, &me.mv, &self.shore_off);
                if self.shore.is_none() {
                    self.shore_off.clear()
                }
            }
            // With no way out found it heads for home, rather than drifting.
            if self.shore.is_some() {
                self.homeward = 0.0
            } else if tried {
                self.homeward = self.homeward.max(r.homeward)
            }
            if let Some(s) = &mut self.shore {
                let to = s.toward(w, [me.mv.x, me.mv.z]);
                let way = (-(to[0] - me.mv.x)).atan2(-(to[1] - me.mv.z));
                // The heading is kept on the way it goes, so the walk it is handed turns on from there.
                self.heading = way;
                (out.forward, out.right) = ((way - out.yaw).cos(), (out.yaw - way).sin());
                out.buttons &= !(SPRINT | JUMP);
            }
        } else {
            if landed {
                self.shore_off.clear()
            }
            (self.shore, self.shore_still) = (None, ([me.mv.x, me.mv.z], 0.0));
        }
        // Its target out of view (or none), it never stands where only the crouch hides it from a body out
        // of view that presses it: a turn, a hold or a hunt is made down.
        let blind = !steer && self.target.is_none_or(|t| !self.in_view(t));
        if blind && out.stance == Stance::Stand && self.ducks(w, [me.mv.x, me.mv.y, me.mv.z]) {
            out.stance = Stance::Crouch
        }
        if blind && (out.forward != 0.0 || out.right != 0.0) && self.holds_move(w, &me.mv, &out) {
            (out.forward, out.right, out.buttons) = (0.0, 0.0, out.buttons & !SPRINT)
        }

        // Its miss goes on the shots alone (`turn_shots`): the view it sends stays on its aim, so one
        // watching it sees no flick.
        let across = self.sprays || out.forward == 0.0 && out.right == 0.0;
        self.shot_off = if out.buttons & FIRE != 0 {
            [if across { self.miss[0] / out.pitch.cos().max(0.05) } else { 0.0 }, self.miss[1]]
        } else {
            [0.0; 2]
        };
        let fade = (-TICK / (AIM.settle[0] + (AIM.settle[1] - AIM.settle[0]) * self.skill.clamp(0.0, 1.0))).exp();
        self.miss = self.miss.map(|m| m * fade);
        out
    }

    #[allow(clippy::too_many_arguments)]
    fn decide(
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

    /// Who it treats as its threat this tick: one rule, the only place the choice is made.
    fn threat(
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
    fn finishes(&self, t: usize, far: f64) -> bool {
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
    fn heeds(&self, i: usize) -> bool {
        self.heed.iter().any(|h| h.by == i && h.wait <= 0.0)
    }

    /// Whether seat `i` counts as hitting it again and again: twice or more in the last `SHOT_BY`, or a
    /// noticed hit.
    fn pressed(&self, i: usize) -> bool {
        self.hits_in(i) >= 2 || self.heeds(i)
    }

    /// The eyes of the known bodies out of view that pressed it (see `pressed`) with their last two hits,
    /// the time it hid from such a body between them not counted.
    fn pressing_eyes(&self) -> Vec<[f64; 3]> {
        (0..self.foes.len())
            .filter(|&i| self.presses(i) && self.peek_back != Some((i, 0.0)))
            .flat_map(|i| self.believed_eyes(i))
            .collect()
    }

    /// Whether it showed itself to its target at a peek back this tick or the last, its view held on it
    /// before it showed.
    fn peeked(&self) -> bool {
        self.peek_back.is_some_and(|p| p.1 <= TICK && self.target == Some(p.0))
    }

    /// Whether it let the press of body `i` go after a peek that found it gone, and no hit of its has come
    /// since.
    fn peek_gave_up(&self, i: usize) -> bool {
        self.peek_done.iter().any(|&(j, since)| j == i && self.foes.get(i).is_some_and(|f| f.hit > since))
    }

    /// Lets the press of body `i` go after a peek (see `peek_gave_up`), keeping those of the others it
    /// gave up.
    fn give_up_peek(&mut self, i: usize) {
        self.peek_done.retain(|p| p.0 != i);
        self.peek_done.push((i, 0.0));
        (self.peek_at, self.peek_on) = (None, None);
    }

    /// Whether known body `i`, out of view, pressed it (see `pressing_eyes`).
    fn presses(&self, i: usize) -> bool {
        let pressed = self.heeds(i)
            || self.foes.get(i).is_some_and(|f| {
                let mut a = f.ages;
                a.sort_by(f64::total_cmp);
                (a[1] - a[0]).min(f.gap) < SHOT_BY && a[0] < PRESS_KEEP && f.gone > a[0]
            });
        pressed && !self.peek_gave_up(i) && !self.in_view(i) && self.seen.get(i).is_some_and(|s| s.known)
    }

    /// Whether at `at` only the crouch hides it from the bodies out of view that press it: there it keeps
    /// down.
    fn ducks(&self, w: &World, at: [f64; 3]) -> bool {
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

    /// Whether body `i` in view at `at` is a newcomer to the bot at `me` kept from body `p` out of view.
    fn newcomer(&self, i: usize, at: [f64; 3], p: usize, me: [f64; 3]) -> bool {
        let Some(s) = self.seen.get(p).map(|s| s.at) else {
            return false;
        };
        let far = |q: [f64; 3]| (q[0] - me[0]).hypot(q[2] - me[2]);
        self.in_view(i)
            && (GLANCE..self.foes[p].gone).contains(&self.foes[i].shown)
            && far(at) < NEAR * far(s)
            && (at[0] - me[0]) * (s[0] - me[0]) + (at[2] - me[2]) * (s[2] - me[2]) > 0.0
    }

    /// Hidden crouched from the bodies out of view that press it, whether the move `out` would take it
    /// into their view half a metre on: it is held (see `PRESS_KEEP`).
    fn holds_move(&self, w: &World, me: &MoveState, out: &PlayerInput) -> bool {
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
    fn step_off(&mut self, nav: &Nav, w: &World, me: &MoveState, threat: [f64; 3], eyes: &[[f64; 3]], r: &BotRules) {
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
    fn meet_ambush(&mut self, nav: &Nav, w: &World, me: &MoveState, threat: [f64; 3], r: &BotRules) -> bool {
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

    /// Cover to break to against a shooter out of view (its believed eye `threat`).
    fn back_cover(&mut self, nav: &Nav, w: &World, me: &MoveState, threat: [f64; 3]) -> Option<Cover> {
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
    fn way_to_cover(&mut self, nav: &Nav, w: &World, me: &MoveState, threat: [f64; 3]) -> Option<[f64; 3]> {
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

    /// Where it steps for its spot `to`.
    fn way_point(&mut self, nav: &Nav, me: &MoveState, to: [f64; 3]) -> [f64; 3] {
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
    fn walk_left(&self, nav: &Nav, me: [f64; 3], to: [f64; 3]) -> f64 {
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

    /// Its hits from seat `i` in the last `SHOT_BY` seconds, one a tick.
    fn hits_in(&self, i: usize) -> usize {
        self.foes.get(i).map_or(0, |f| f.ages.iter().filter(|&&a| a < SHOT_BY).count())
    }

    /// Whether a body in stance `st` at `at` is hidden from every body but `t` that hit it in the last
    /// `SHOT_BY` seconds out of its view.
    fn unseen_by_others(&self, w: &World, at: [f64; 3], t: Option<usize>, st: Stance) -> bool {
        (0..self.foes.len())
            .filter(|&j| Some(j) != t && self.foes[j].hit < SHOT_BY && self.seen[j].known && !self.in_view(j))
            .all(|j| self.believed_eyes(j).all(|e| hidden_at(w, at, e, st)))
    }

    /// Whether a body hiding at `c` shows where it stands, crouched, to its target `t` or to a body that
    /// hit it from out of view while `c` hides it.
    fn shown_short(&self, w: &World, me: &MoveState, c: [f64; 3], t: usize) -> bool {
        let hid = |at: [f64; 3]| {
            self.believed_eyes(t).all(|e| hidden_at(w, at, e, Stance::Crouch))
                && self.unseen_by_others(w, at, Some(t), Stance::Crouch)
        };
        self.hide && !hid([me.x, me.y, me.z]) && hid(c)
    }

    /// Fighting its target (its eye `threat`) while hit from out of view.
    fn fight_cover(&self, nav: &Nav, w: &World, me: &MoveState, threat: [f64; 3]) -> Option<(Cover, bool)> {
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

    /// Whether it may fire on its target (its eye `threat`) stood at `at`.
    fn fires_from(&self, w: &World, at: [f64; 3], threat: [f64; 3]) -> bool {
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

    /// About to stop to fire where it may not (see `fires_here`): cover as between bursts, else a step
    /// aside.
    fn cover_from_others(&mut self, nav: &Nav, w: &World, me: &MoveState, threat: [f64; 3], r: &BotRules) -> bool {
        let was = (self.phase, self.phase_for);
        self.take_cover(nav, w, me, threat, false, r);
        let stays = self.cover.is_none() && self.target.is_some_and(|t| self.foes[t].hit < SHOT_BY);
        if stays {
            (self.phase, self.phase_for) = was
        }
        !stays
    }

    /// Whether it may fire on its target (its eye `threat`) where it stops, which is where it stands: `cover` can be
    /// a spot from long before.
    fn fires_here(&self, w: &World, me: &MoveState, threat: [f64; 3]) -> bool {
        self.fires_from(w, [me.x, me.y, me.z], threat)
    }

    /// Whether it keeps off a walk at a gun that sees it (see `walk_shown`).
    fn keeps_off(&self, nav: &Nav, me: &MoveState) -> bool {
        let (c, s) = (self.aim.yaw.cos(), self.aim.yaw.sin());
        self.due && [(c, -s), (-c, s), (s, c)].iter().any(|&(dx, dz)| next_to(nav, me, dx * 0.5, dz * 0.5))
    }

    /// Whether a body crouched at `at` is hidden from every body that hit it in the last `SHOT_BY`
    /// seconds.
    fn unseen_by_shooters(&self, w: &World, at: [f64; 3]) -> bool {
        self.shooters.iter().all(|&s| hidden_from(w, at, s))
    }

    /// Where it hunts a body out of view at `at` from `me`.
    fn hunt_to(&self, nav: &Nav, w: &World, me: &MoveState, at: [f64; 3]) -> [f64; 3] {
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

    /// Whether stood at `at` it sees `threat` (an eye) and may fire on it (see `fires_from`).
    fn sees_from(&self, w: &World, at: [f64; 3], threat: [f64; 3]) -> bool {
        clear(w, eye_point(&stood_at(at), toward(at, threat).0, w), threat) && self.fires_from(w, at, threat)
    }

    /// Keeps the way it slides across its view (`across`, m/s to the right) as the way it last strafed.
    fn slid(&mut self, across: f64) {
        if across.abs() > 0.5 {
            self.strafed = across.signum()
        }
    }

    /// Seconds its view takes to settle on its target after a move of its own.
    fn settling(&self) -> f64 {
        AIM.settle[0] + (AIM.settle[1] - AIM.settle[0]) * self.skill
    }

    /// Stops to shoot: a burst or two from here, crouched now and then at range where `low_sees` (a
    /// crouched eye here sees its target).
    fn settle(&mut self, far: f64, low_sees: bool, closes: bool, r: &BotRules) {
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

    /// The eye it fires from when it next comes out: stood at its peek spot, or up where it hides.
    fn fire_eye(&self, w: &World, me: &MoveState) -> [f64; 3] {
        match self.peek.filter(|_| self.hide).or(self.cover) {
            Some(at) => eye_point(&stood_at(at), self.aim.yaw, w),
            None => eye_point(me, self.aim.yaw, w),
        }
    }

    /// Where it watches for target `t` out of view: a new place it learns of takes its eye at once only
    /// now and then; else it keeps on where it last saw or heard it until the place changes again.
    fn watched(&mut self, t: usize) -> [f64; 3] {
        let at = self.seen[t].at;
        if at != self.known_at {
            self.known_at = at;
            if self.watch_at.is_none() || self.rng.next() < LOOK_NEW {
                self.watch_at = Some(at)
            }
        }
        self.watch_at.unwrap_or(at)
    }

    /// Its time behind cover up: out to fire on its target.
    fn come_out(&mut self, nav: &Nav, w: &World, threat: [f64; 3], r: &BotRules) {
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

    /// Seconds drawn from `span` for its phase; a time hidden (`from_arrival`) is counted from when it is
    /// there and down.
    fn time_for(&mut self, span: [f64; 2], from_arrival: bool) -> f64 {
        self.ran = from_arrival.then_some(Run { s: 0.0, cap: None, there: None });
        self.rng.range(span[0], span[1])
    }

    /// A tick off its phase's time; `run`, while it hides, how far off its spot it is, metres, and whether
    /// it is down.
    fn tick_time(&mut self, run: Option<(f64, bool)>, way: impl FnOnce() -> (f64, f64)) -> bool {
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

    /// The shots of its next burst: the magazine near, else sized to the range and its temper (the fewest, and
    /// how many more it may draw).
    fn burst(&mut self, far: f64, ammo: f64, r: &BotRules) -> u32 {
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
    fn open_burst(&mut self, far: f64, ammo: f64, lat: f64, r: &BotRules) {
        (self.phase, self.phase_for, self.left) = (Phase::Burst, BURST_FOR, self.burst(far, ammo, r));
        (self.whole, self.yielded, self.yield_in) = (far <= r.held, false, None);
        let (way, size) = (self.shakes.range(0.0, std::f64::consts::TAU), self.shakes.range(0.4, 1.0));
        let size = size * (BURST_MISS + lat * MISS_LAG) * (1.3 - 0.6 * self.skill);
        self.miss = [way.cos() * size, way.sin() * size];
    }

    /// A tick of a burst fired with the trigger held on body `t`, `far` metres off: whether it looks now
    /// for somewhere better to be.
    fn yields(&mut self, t: usize, far: f64, hurt: bool, r: &BotRules) -> bool {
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
    fn pull_on(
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

    /// Stopped in the open in the pause between bursts, now and then a step aside.
    fn step_between(&mut self, nav: &Nav, w: &World, me: &MoveState, c: f64, s: f64) -> Option<(f64, f64)> {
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

    /// Whether its strafe turns now, by its habit's rate (`Habits::flips`); if so, when it next does.
    fn flip(&mut self) -> bool {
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
    fn fire(&mut self, out: &mut PlayerInput, g: &WeaponDef, far: f64, r: &BotRules, trail: bool) {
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

    /// Between bursts: to cover a step or two away, behind it to reload or when it fires from beside it
    /// already, else beside it to fire from.
    fn take_cover(&mut self, nav: &Nav, w: &World, me: &MoveState, threat: [f64; 3], reload: bool, r: &BotRules) {
        self.take_cover_from(nav, w, me, threat, reload, false, self.target, r)
    }

    /// As `take_cover`, hiding from body `from` (eye `threat`), which may be another than its target;
    /// `hurt`, it hides behind cover as for a reload and never makes for the spot beside it to fire from.
    #[allow(clippy::too_many_arguments)]
    fn take_cover_from(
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
    fn cover_spot(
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
    fn take_spot(&mut self, (spot, kept_off): (Option<Spot>, bool), from: Option<usize>, r: &BotRules) {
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

    /// A step from where it stands, as (ahead, right) on the sticks: its way aside where there is ground a
    /// metre off, else back, else the other way (late, as a turn of the strafe throws the next shot).
    fn aside(&mut self, nav: &Nav, w: &World, me: &MoveState, c: f64, s: f64) -> Option<(f64, f64)> {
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

    /// Whether it may make for `at` as cover against body `from`, to hide at when `hide`.
    fn may_take(&self, w: &World, at: [f64; 3], here: bool, hide: bool, from: Option<usize>) -> bool {
        let gave_up = self.given_up.iter().any(|g| {
            g.0 == from && (g.1[0] - at[0]).hypot(g.1[2] - at[2]) < GIVEN_UP_NEAR && (g.1[1] - at[1]).abs() < 2.0
        });
        (here || !gave_up) && (!hide || self.unseen_by_shooters(w, at))
    }

    /// A new tick begins: whether it stepped aside on the last is kept for the step aside's gain (see
    /// `aside`).
    fn new_tick(&mut self) {
        self.way_next = std::mem::take(&mut self.way_ran)
    }

    /// Walks straight for `to`, whichever way the view is turned; held up against something, it is as near
    /// as it gets.
    fn step_to(&mut self, me: &MoveState, to: [f64; 3], out: &mut PlayerInput) {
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

/// Below this, m/s, a body stepping for a spot and getting no nearer is held up (see `step_to`); above it,
/// it is still turning from the way it ran.
const SLIDE: f64 = 1.0;

/// Ticks between a swimmer's choices of the place it makes for.
const SHORE_AGAIN: u32 = 32;
/// A body steering out that has not moved this far in `SHORE_GIVE_UP` seconds gives up the shore it makes
/// for.
const SHORE_STILL: f64 = 0.5;
const SHORE_GIVE_UP: f64 = 3.0;
/// The most links of the nav walked up from the top of a way out to where it lands.
const SHORE_CLIMB: usize = 64;
/// The most feet a swimmer looks at, nearest first, for one it has a way in to and a way to through the
/// water, and how far apart they are.
const SHORE_TRIES: usize = 64;
const SHORE_APART: f64 = 1.5;
/// How many 0.15 m steps out from a shore's foot are looked down for the water.
const SHORE_PROBES: usize = 48;
/// Either side of a way in, how far its edges are looked down too: a body's width and a little.
const SHORE_LANE: f64 = 0.35;
/// How far out from the foot, along the way in, a swimmer lines up before it goes in.
const SHORE_LINE: f64 = 2.0;
/// How far off the way in's line a swimmer may be and still go straight up it.
const SHORE_LANE_OFF: f64 = 0.4;
/// The cells, and the most of them across, of the grid a swimmer finds its way round a hull or a pier by.
const SWIM_CELL: f64 = 0.5;
const SWIM_CELLS: usize = 200;
/// How far round the straight line from a swimmer to where it lines up its way is looked for.
const SWIM_PAD: f64 = 10.0;

/// Where a swimmer makes for to step out of the water.
#[derive(Clone, Copy, Debug)]
struct Shore {
    foot: [f64; 3],
    out: [f64; 2],
    rise: [f64; 3],
    land: [f64; 3],
    line: [f64; 2],
    via: Option<[f64; 2]>,
    risen: bool,
}

/// Whether a body at `me` is out: on the ground out of the water, on a place of the nav it can plan from.
fn landed_at(w: &World, nav: &Nav, me: &MoveState) -> bool {
    me.grounded
        && w.sea.is_some_and(|sea| me.y >= sea)
        && nav.at(me.x, me.y, me.z).is_some_and(|q| (nav.places[q as usize].y - me.y).abs() < nav.rules.step)
}

impl Shore {
    /// The point a body at `me` heads for.
    fn toward(&mut self, w: &World, me: [f64; 2]) -> [f64; 2] {
        let (f, o) = (self.foot, self.out);
        if o == [0.0; 2] || self.risen {
            return [self.land[0], self.land[2]];
        }
        let along = |p: [f64; 2]| (p[0] - f[0]) * o[0] + (p[1] - f[2]) * o[1];
        let (at, off, top) =
            (along(me), (me[1] - f[2]) * o[0] - (me[0] - f[0]) * o[1], along([self.rise[0], self.rise[2]]));
        if at > top - 0.5 && at < SHORE_LINE + 1.0 && off.abs() < SHORE_LANE_OFF {
            if at < top + 0.5 {
                self.risen = true;
                return [self.land[0], self.land[2]];
            }
            let k = (at - 1.0).max(top);
            return [f[0] + o[0] * k, f[2] + o[1] * k];
        }
        if self.via.is_some_and(|v| (v[0] - me[0]).hypot(v[1] - me[1]) < 0.75) {
            self.via = swim_way(w, me, self.line)
        }
        self.via.unwrap_or(self.line)
    }
}

/// Whether a swimmer's body standing at (x, z) at the float line would meet anything it cannot step up
/// onto: a box, or land, over a step above its feet.
fn swim_blocked(w: &World, x: f64, z: f64) -> bool {
    let (float, r) = (float_at(w), RADIUS + 0.1);
    let (low, high) = (float + NAV.step, float + NAV.headroom);
    ground_at(w, x, z) > low
        || w.near(x - r, x + r, z - r, z + r).map(|i| w.body(i)).any(|b| {
            x > b.min[0] - r
                && x < b.max[0] + r
                && z > b.min[2] - r
                && z < b.max[2] + r
                && b.max[1] > low
                && b.min[1] < high
        })
}

/// Whether a swimmer can swim straight from `a` to `b`; what is within reach of `a`, which it may be
/// pressed against, does not count.
fn swim_clear(w: &World, a: [f64; 2], b: [f64; 2]) -> bool {
    let d = (b[0] - a[0]).hypot(b[1] - a[1]);
    let n = (d / 0.25).ceil() as usize;
    (1..=n)
        .map(|k| k as f64 / n as f64)
        .filter(|t| t * d > 0.45)
        .all(|t| !swim_blocked(w, a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
}

/// The point a swimmer at `from` swims at to reach `to` round what stands between: none when the way is
/// straight, or when no way is found on a grid round the two.
fn swim_way(w: &World, from: [f64; 2], to: [f64; 2]) -> Option<[f64; 2]> {
    if swim_clear(w, from, to) {
        return None;
    }
    let x0 = from[0].min(to[0]) - SWIM_PAD;
    let z0 = from[1].min(to[1]) - SWIM_PAD;
    let nx = ((from[0].max(to[0]) + SWIM_PAD - x0) / SWIM_CELL).ceil() as usize;
    let nz = ((from[1].max(to[1]) + SWIM_PAD - z0) / SWIM_CELL).ceil() as usize;
    if nx > SWIM_CELLS || nz > SWIM_CELLS {
        return None;
    }
    let cell = |p: [f64; 2]| {
        (((p[0] - x0) / SWIM_CELL) as usize).min(nx - 1) + (((p[1] - z0) / SWIM_CELL) as usize).min(nz - 1) * nx
    };
    let centre = |c: usize| [x0 + ((c % nx) as f64 + 0.5) * SWIM_CELL, z0 + ((c / nx) as f64 + 0.5) * SWIM_CELL];
    let (start, goal) = (cell(from), cell(to));
    // 0 not yet looked at, 1 open, 2 blocked; from where each open cell was first reached.
    let mut state = vec![0u8; nx * nz];
    let mut prev = vec![u32::MAX; nx * nz];
    let open = |state: &mut Vec<u8>, c: usize| {
        if state[c] == 0 {
            let p = centre(c);
            state[c] = if c == goal || (p[0] - from[0]).hypot(p[1] - from[1]) < 0.75 || !swim_blocked(w, p[0], p[1]) {
                1
            } else {
                2
            }
        }
        state[c] == 1
    };
    let mut queue = std::collections::VecDeque::from([start]);
    prev[start] = start as u32;
    state[start] = 1;
    while let Some(c) = queue.pop_front() {
        if c == goal {
            break;
        }
        let (cx, cz) = ((c % nx) as isize, (c / nx) as isize);
        for (dx, dz) in [(1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1)] {
            let (x, z) = (cx + dx, cz + dz);
            if x < 0 || z < 0 || x >= nx as isize || z >= nz as isize {
                continue;
            }
            let q = x as usize + z as usize * nx;
            if prev[q] != u32::MAX || !open(&mut state, q) {
                continue;
            }
            // A corner is cut only where both sides of it are open.
            if dx != 0
                && dz != 0
                && !(open(&mut state, (cx + dx) as usize + cz as usize * nx)
                    && open(&mut state, cx as usize + (cz + dz) as usize * nx))
            {
                continue;
            }
            prev[q] = c as u32;
            queue.push_back(q);
        }
    }
    if prev[goal] == u32::MAX {
        return None;
    }
    let mut way = vec![to];
    let mut c = prev[goal] as usize;
    while c != start {
        way.push(centre(c));
        c = prev[c] as usize
    }
    way.into_iter().find(|&p| swim_clear(w, from, p)).or(Some(to))
}

/// Where a swimmer at `me` makes for to step out of the water.
fn shore(w: &World, nav: &Nav, me: &MoveState, off: &[[f64; 4]]) -> Option<Shore> {
    let top = w.sea? + nav.rules.step;
    let float = float_at(w);
    // Nearest first, taken off a heap as far as the tries go rather than every place sorted.
    let mut near: std::collections::BinaryHeap<std::cmp::Reverse<(u64, usize)>> = nav
        .places
        .iter()
        .enumerate()
        .filter(|(_, p)| p.y >= float && p.y <= top)
        .map(|(i, p)| std::cmp::Reverse((((p.x - me.x).hypot(p.z - me.z) * 1e6) as u64, i)))
        .collect();
    // A foot is looked at only far enough from every foot looked at already.
    let given_up = |x: f64, z: f64| {
        off.iter().any(|o| {
            let (dx, dz) = (o[2] - o[0], o[3] - o[1]);
            let t = (((x - o[0]) * dx + (z - o[1]) * dz) / (dx * dx + dz * dz).max(1e-9)).clamp(0.0, 1.0);
            (x - o[0] - dx * t).hypot(z - o[1] - dz * t) < SHORE_APART
        })
    };
    let mut feet: Vec<[f64; 2]> = Vec::new();
    let mut first = None;
    while let Some(std::cmp::Reverse((_, i))) = near.pop() {
        if feet.len() >= SHORE_TRIES {
            break;
        }
        let mut at = i;
        while let Some(&down) = nav.links[at]
            .iter()
            .filter(|&&q| nav.places.get(q as usize).is_some_and(|q| q.y >= float && q.y < nav.places[at].y))
            .min_by(|&&a, &&b| nav.places[a as usize].y.total_cmp(&nav.places[b as usize].y))
        {
            at = down as usize
        }
        let p = nav.places[at];
        if feet.iter().any(|f| (f[0] - p.x).hypot(f[1] - p.z) < SHORE_APART) || given_up(p.x, p.z) {
            continue;
        }
        feet.push([p.x, p.z]);
        let found = match way_in(w, nav, [p.x, p.y, p.z], [me.x, me.z]) {
            Some((foot, _)) if given_up(foot[0], foot[2]) => continue,
            f => f,
        }
        .map(|(foot, out)| {
            let line = [foot[0] + out[0] * SHORE_LINE, foot[2] + out[1] * SHORE_LINE];
            let (rise, land) = landing(w, nav, at as u32, foot, out);
            Shore { foot, out, rise, land, line, via: swim_way(w, [me.x, me.z], line), risen: false }
        });
        match found {
            Some(s) if s.via.is_some() || swim_clear(w, [me.x, me.z], s.line) => return Some(s),
            Some(s) => {
                first.get_or_insert(s);
            }
            None => {
                first.get_or_insert(Shore {
                    foot: [p.x, p.y, p.z],
                    out: [0.0; 2],
                    rise: [p.x, p.y, p.z],
                    land: [p.x, p.y, p.z],
                    line: [p.x, p.z],
                    via: None,
                    risen: false,
                });
            }
        }
    }
    first
}

/// The floor of a body standing at (x, z) with its feet no higher than `above`, as movement finds it: the
/// highest of the land and the box tops under its footprint up to there.
fn footing(w: &World, x: f64, z: f64, above: f64) -> Option<f64> {
    let (floor, r) = (floor_under(w, x, z, above), RADIUS);
    let held = w.near(x - r, x + r, z - r, z + r).map(|i| w.body(i)).any(|b| {
        x + r > b.min[0]
            && x - r < b.max[0]
            && z + r > b.min[2]
            && z - r < b.max[2]
            && b.max[1] > above
            && b.min[1] < floor + NAV.headroom
    });
    (!held).then_some(floor)
}

/// Going up from a shore's foot (by nav place `place`) against its way out `o`, up what is under it a step
/// at most at a time (steps finer than the nav's grid have places only here and there).
fn landing(w: &World, nav: &Nav, place: u32, foot: [f64; 3], o: [f64; 2]) -> ([f64; 3], [f64; 3]) {
    let (mut best, mut last, mut at) = (foot, foot[1], place);
    for k in 1..=2 * SHORE_PROBES {
        let (x, z) = (foot[0] - o[0] * 0.15 * k as f64, foot[2] - o[1] * 0.15 * k as f64);
        let Some(y) = footing(w, x, z, last + nav.rules.step + 0.05) else {
            break;
        };
        if y > last + nav.rules.step || y < last - 0.05 {
            break;
        }
        last = y;
        if let Some(q) = nav
            .at(x, y, z)
            .filter(|&q| (nav.places[q as usize].y - y).abs() < 0.1 && nav.places[q as usize].y > best[1])
        {
            let p = nav.places[q as usize];
            (best, at) = ([p.x, p.y, p.z], q);
        }
    }
    let (mut land, mut i) = (best, at);
    for _ in 0..SHORE_CLIMB {
        let y = nav.places[i as usize].y;
        let up = nav.links[i as usize]
            .iter()
            .copied()
            .filter(|&q| nav.places.get(q as usize).is_some_and(|p| p.y > y && p.y <= y + nav.rules.step))
            .max_by(|&a, &b| nav.places[a as usize].y.total_cmp(&nav.places[b as usize].y));
        let Some(q) = up else { break };
        i = q;
        let p = nav.places[q as usize];
        land = [p.x, p.y, p.z];
    }
    (best, land)
}

/// The way out from a shore's foot `p` into the water, along the boxes' own axes, the one most toward a
/// swimmer at `me`.
fn way_in(w: &World, nav: &Nav, p: [f64; 3], me: [f64; 2]) -> Option<([f64; 3], [f64; 2])> {
    let float = float_at(w);
    let lane = |x: f64, z: f64, d: [f64; 2]| {
        let mut last = p[1];
        for k in 1..=SHORE_PROBES {
            let Some(y) = footing(w, x + d[0] * 0.15 * k as f64, z + d[1] * 0.15 * k as f64, last + 0.05) else {
                return false;
            };
            // Off the edge into the water, it must be able to step back up onto the last.
            if y < float {
                return last - float <= nav.rules.step;
            }
            if y > last + 0.05 || last - y > nav.rules.step {
                return false;
            }
            last = y;
        }
        false
    };
    let (tx, tz) = (me[0] - p[0], me[1] - p[2]);
    let mut dirs = [[1.0, 0.0], [-1.0, 0.0], [0.0, 1.0], [0.0, -1.0]];
    dirs.sort_by(|a, b| (b[0] * tx + b[1] * tz).total_cmp(&(a[0] * tx + a[1] * tz)));
    dirs.into_iter().find_map(|d| {
        let n = [-d[1], d[0]];
        [0.0, 0.25, -0.25, 0.5, -0.5, 0.75, -0.75, 1.0, -1.0]
            .into_iter()
            .map(|s| [p[0] + n[0] * s, p[1], p[2] + n[1] * s])
            .find(|f| [-SHORE_LANE, 0.0, SHORE_LANE].iter().all(|&e| lane(f[0] + n[0] * e, f[2] + n[1] * e, d)))
            .map(|f| (f, d))
    })
}

/// A walk from place `a` to `b` by `salt`; with the view held at a yaw (`held`), one over a climb or vault
/// more than `CLIMB_OFF` off it is found again on foot: the rules read a press along the view.
fn plan(nav: &Nav, a: u32, b: u32, salt: u32, held: Option<f64>) -> Option<Walk> {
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
fn away(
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

/// The reload as a tick's choices read it: whether one is under way after this tick, and the rounds in the
/// gun then. One that ends this tick has loaded its rounds: it is done, and nothing is chosen for it.
fn reload_after(me: &Player, g: &WeaponDef) -> (bool, f64) {
    let gun = &me.gun;
    let on = gun.reloading - TICK > 0.0;
    (on, if gun.reloading > 0.0 && !on { g.mag } else { gun.ammo })
}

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

/// A body stood at `at`.
fn stood_at(at: [f64; 3]) -> MoveState {
    spawn(at[0], at[1], at[2])
}

/// Whether a body crouched at `at` is hidden from the eye `threat`: none of it shows.
fn hidden_from(w: &World, at: [f64; 3], threat: [f64; 3]) -> bool {
    hidden_at(w, at, threat, Stance::Crouch)
}

/// Whether a walk from `me` to `to` ends over half a metre nearer `threat` (an eye) and is seen from it on
/// the way, standing, from its first steps on (where it stands is in view already).
fn walk_shown(w: &World, me: &MoveState, to: [f64; 3], threat: [f64; 3]) -> bool {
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
fn hidden_at(w: &World, at: [f64; 3], threat: [f64; 3], st: Stance) -> bool {
    let mv = MoveState { eye: st.eye(), stance: st, ..spawn(at[0], at[1], at[2]) };
    !shows_any(w, threat, &mv, toward(at, threat).0, &Default::default())
}

/// The nearest place within `reach` metres on foot from place `from`, by the nav's open links, that `ok`
/// takes.
fn nearest_place(nav: &Nav, from: u32, reach: f64, ok: impl Fn(u32) -> bool) -> Option<u32> {
    nav.nearest(from, reach, |p, _| ok(p).then_some(p))
}

/// Whether a short step `(dx, dz)` off lands on ground it knows next to (or on) the place it stands on, at
/// about its height.
fn next_to(nav: &Nav, me: &MoveState, dx: f64, dz: f64) -> bool {
    nav.at(me.x + dx, me.y, me.z + dz).is_some_and(|p| {
        (nav.places[p as usize].y - me.y).abs() < 0.6
            && nav.at(me.x, me.y, me.z).is_none_or(|from| from == p || nav.links[from as usize].contains(&p))
    })
}

/// The heading a body at `me` walking straight home at `go` steps on.
fn home_step(nav: &Nav, me: &MoveState, go: f64) -> Option<f64> {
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
fn ground(nav: &Nav, me: &MoveState, dx: f64, dz: f64) -> bool {
    dx.hypot(dz) > 0.0
        && nav.at(me.x + dx, me.y, me.z + dz).is_some_and(|p| {
            (nav.places[p as usize].y - me.y).abs() < 0.6
                && nav.at(me.x, me.y, me.z).is_none_or(|from| nav.straight(from, p))
        })
}

/// Where a bot aims from `eye` to strike `at`, moving at `v` (x, z) m/s, with a shot of `s`: as a player
/// does, above it by the drop and ahead of it by the shot's flight.
pub fn lead(s: BulletSpec, eye: [f64; 3], at: [f64; 3], v: [f64; 2]) -> [f64; 3] {
    let (flies, drop) = flight(s, ((at[0] - eye[0]).hypot(at[2] - eye[2])).hypot(at[1] - eye[1]));
    [at[0] + v[0] * flies, at[1] + drop, at[2] + v[1] * flies]
}

/// Seconds a shot takes to go `d` metres and how far it falls on the way, as the rules fly it: the instant
/// stretch free, then its speed and its fall slowed by drag.
fn flight(s: BulletSpec, d: f64) -> (f64, f64) {
    let t = -(1.0 - ((d - s.instant).max(0.0) * s.drag / s.speed).min(0.99)).ln() / s.drag;
    (t, BULLET_GRAVITY / s.drag * (t - (1.0 - (-s.drag * t).exp()) / s.drag))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::weapons::gun_def;

    thread_local! { pub static LOOKS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) } }

    fn looks_at(boxes: Vec<crate::movement::Bx>, yaw: f64) -> (bool, Vec<usize>) {
        let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
        let eye = eye_point(&spawn(0.0, 0.0, 0.0), 0.0, &w);
        let pose = BodyPose::of(&spawn(0.0, 0.0, -12.0), yaw);
        let body = shape(&pose, &w);
        let mut b = Bot::steady(1);
        let first = b.aim_at(&w, eye, 0, &pose, &body);
        b.part = None;
        let looks = (0..64)
            .map(|_| {
                LOOKS.with(|n| n.set(0));
                assert_eq!(b.aim_at(&w, eye, 0, &pose, &body), first, "its aim hops");
                LOOKS.with(|n| n.get())
            })
            .collect();
        (clear(&w, eye, first), looks)
    }
    fn wall_end(x: f64) -> Vec<crate::movement::Bx> {
        vec![crate::movement::Bx { min: [-9.0, 0.0, -11.4], max: [x, 3.0, -11.0] }]
    }

    #[test]
    fn a_bots_choice_of_what_to_aim_at_costs_a_bounded_number_of_looks() {
        let (mut most, mut sum, mut ticks) = (0, 0, 0);
        for yaw in [0.0, 0.5, 1.0, -0.5].map(|t| t * core::f64::consts::PI) {
            let (_, open) = looks_at(Vec::new(), yaw);
            assert!(open.iter().sum::<usize>() <= 80 && open.iter().all(|&n| n <= 5), "in the open: {open:?}");
            let low = (5..36)
                .map(|k| vec![crate::movement::Bx { min: [-9.0, 0.0, -11.4], max: [9.0, k as f64 * 0.05, -11.0] }]);
            for wall in low.chain((-10..11).map(|k| wall_end(k as f64 * 0.05))) {
                let (_, looks) = looks_at(wall, yaw);
                (most, sum, ticks) =
                    (most.max(*looks.iter().max().unwrap()), sum + looks.iter().sum::<usize>(), ticks + looks.len());
            }
        }
        println!("LOOKS behind a wall: mean {:.2}, worst {most}", sum as f64 / ticks as f64);
        assert!(most <= 60, "{most} looks in a tick");
    }

    #[test]
    fn a_bot_aims_at_a_forearm_out_past_a_walls_end() {
        for x in [0.25, 0.27, 0.29] {
            assert!(looks_at(wall_end(x), -core::f64::consts::FRAC_PI_2).0, "wall to {x}: aimed behind it")
        }
    }

    fn pit() -> (World, Nav) {
        let deck = |x0: f64, x1: f64, z0: f64, z1: f64| crate::movement::Bx { min: [x0, 0.0, z0], max: [x1, 1.8, z1] };
        let w = World {
            boxes: vec![
                deck(-11.0, -2.0, -11.0, 11.0),
                deck(2.0, 11.0, -11.0, 11.0),
                deck(-2.0, 2.0, -11.0, -2.0),
                deck(-2.0, 2.0, 2.0, 11.0),
            ],
            floor: 0.0,
            terrain: None,
            ..Default::default()
        };
        let nav = Nav::build(&w, -10.0, 10.0, -10.0, 10.0, &crate::nav::NavRules { cell: 2.0, ..crate::nav::NAV });
        (w, nav)
    }

    #[test]
    fn a_pit_dropped_into_and_left_by_no_way_is_not_main_ground_and_the_walk_home_steps_round_it() {
        let (_, nav) = pit();
        let (deck, down) = (nav.near(5.0, 1.8, 0.0).unwrap(), nav.near(0.0, 0.0, 0.0).unwrap());
        assert_eq!(nav.zone[deck as usize], nav.zone[down as usize], "a link joins them one way");
        assert!(nav.on_main(deck) && !nav.on_main(down), "the deck is main ground, the pit is not");
        let mv = crate::movement::spawn(3.0, 1.8, 0.0);
        let step = |g: f64| nav.near(mv.x - HOME_AHEAD * g.sin(), mv.y, mv.z - HOME_AHEAD * g.cos());
        let go = std::f64::consts::FRAC_PI_2;
        assert!(step(go).is_some_and(|p| !nav.on_main(p)), "the straight step lands in the pit");
        let turned = home_step(&nav, &mv, go).expect("a way round");
        assert!(
            wrap_yaw(turned - go).abs() > 0.1 && step(turned).is_some_and(|p| nav.on_main(p)),
            "turned onto the deck: {turned:.2}"
        );
    }

    #[test]
    fn flight_is_the_rules() {
        use crate::ballistics::{advance, shoot};
        {
            let s = ROUND;
            let mut b = shoot(0.0, 100.0, 0.0, 1.0, 0.0, 0.0, s);
            for d in [30.0, 100.0, 200.0, 300.0] {
                let mut was = b;
                while b.x < d {
                    was = b;
                    assert!(advance(&mut b, TICK, &World::default()).is_none())
                }
                let f = if b.x > was.x { (d - was.x) / (b.x - was.x) } else { 1.0 };
                let (age, fell) = (was.age + (b.age - was.age) * f, 100.0 - (was.y + (b.y - was.y) * f));
                let (t, drop) = flight(s, d);
                assert!(
                    (t - age).abs() <= 0.01 && (drop - fell).abs() <= 0.02 + 0.03 * drop,
                    "{d} m: {t:.3} s {drop:.3} m, the rules {age:.3} s {fell:.3} m"
                );
            }
        }
    }

    #[test]
    fn a_hold_runs_on_the_walk_back_and_a_time_hidden_once_there_and_down() {
        let mut b = Bot::steady(5);
        let ticks = |b: &mut Bot, n: u32, run: Option<(f64, bool)>| {
            let t = b.phase_for;
            for _ in 0..n {
                assert!(!b.tick_time(run, || (0.0, 0.0)))
            }
            t - b.phase_for
        };
        b.phase_for = b.time_for(BOT.hold, false);
        assert!(
            (ticks(&mut b, 60, Some((3.0, false))) - 60.0 * TICK).abs() < 1e-9,
            "the walk back to its old spot does not use up its hold"
        );
        b.phase_for = b.time_for(BOT.hide, true);
        assert_eq!(ticks(&mut b, 40, Some((3.0, false))), 0.0, "its time hidden ran before it got there");
        assert_eq!(ticks(&mut b, 10, Some((0.2, false))), 0.0, "its time hidden ran before it was down");

        assert!(
            (ticks(&mut b, 1, Some((0.2, true))) + ticks(&mut b, 5, Some((1.0, false))) - 6.0 * TICK).abs() < 1e-9,
            "once there and down, its time runs, pushed off or not"
        );
    }

    #[test]
    fn a_body_sliding_along_a_wall_short_of_its_spot_is_held_up() {
        use crate::player::player_spawn;
        let spot = [0.15, 0.0, 0.83];
        let steps = |vx: f64, vz: f64| {
            let mut me = player_spawn(1.0, 0.0, 0.0, 0.0, false).mv;
            (me.vx, me.vz) = (vx, vz);
            let mut b = Bot::steady(3);
            b.cover = Some(spot);
            (0..8).for_each(|_| {
                b.step_to(
                    &me,
                    spot,
                    &mut PlayerInput {
                        tick: 0,
                        buttons: 0,
                        stance: Stance::Stand,
                        forward: 0.0,
                        right: 0.0,
                        yaw: 0.0,
                        pitch: 0.0,
                    },
                )
            });
            b.cover
        };
        assert_eq!(
            steps(0.45, 0.0),
            Some([0.0, 0.0, 0.0]),
            "a slide along the wall at 0.45 m/s, 0.08 m/s nearer, kept on for its spot"
        );
        assert_eq!(steps(-4.0, 0.0), Some(spot), "a body turning from a run gave up its spot");
        assert_eq!(steps(0.0, 0.5), Some(spot), "a body walking slowly straight for its spot gave it up");
    }

    #[test]
    fn a_run_to_a_hiding_spot_is_given_up_at_its_cap_counted_from_its_last_choice() {
        let mut b = Bot::steady(5);
        let gives_up = |b: &mut Bot, off: f64| {
            let mut n = 0;
            while !b.tick_time(Some((off, false)), || (0.0, 0.0)) {
                n += 1;
                assert!(n < 1000)
            }
            (n + 1) as f64 * TICK
        };
        b.phase_for = b.time_for(BOT.hide, true);
        let t = gives_up(&mut b, 4.0);
        assert!((t - run_cap(4.0, 0.0)).abs() <= TICK && b.ran.is_none(), "given up after {t:.2} s");
        assert!((run_cap(4.0, 0.0) - 1.53).abs() < 0.01 && (run_cap(2.0 * COVER, 0.0) - 2.87).abs() < 0.01);
        b.phase_for = b.time_for(BOT.hide, true);
        for _ in 0..60 {
            b.tick_time(Some((4.0, false)), || (0.0, 0.0));
        }
        b.phase_for = b.time_for(BOT.hide, true);
        let t = gives_up(&mut b, 2.0);
        assert!((t - run_cap(2.0, 0.0)).abs() <= TICK, "given up {t:.2} s after the new choice");
        let left = b.time_for(BOT.hide, true);
        b.phase_for = left;
        let mut n = 0;
        while b.phase_for == left {
            assert!(!b.tick_time(Some((0.1, false)), || (0.0, 0.0)));
            n += 1
        }
        assert!(
            (n as f64 * TICK - GET_DOWN).abs() <= 2.0 * TICK,
            "there and never down, its time ran after {:.2} s",
            n as f64 * TICK
        );
    }

    #[test]
    fn a_bot_hit_lately_fires_without_its_view_at_rest_after_the_hurried_wait() {
        let at = |on: f64, since: f64, hit: bool| hurried(on, since, hit);
        assert!(
            !at(HURRIED - TICK, SPELL, true) && at(HURRIED, SPELL, true),
            "a burst not begun fires unrested at {HURRIED} s, not before"
        );
        assert!(
            at(1.0, HURRIED, true) && !at(1.0, HURRIED - TICK, true),
            "mid-burst, unrested only {HURRIED} s after the last shot"
        );
        assert!(!at(BURST_FOR, SPELL, false), "not hit lately, it waits for its view to rest");
    }

    fn hide_scene(
        boxes: Vec<crate::movement::Bx>,
        from: [f64; 3],
        spot: [f64; 3],
        seed: u32,
        secs: f64,
        set: impl Fn(&mut Bot, &mut crate::player::Player),
        push: impl Fn(&mut MoveState),
    ) -> Vec<(bool, f64, bool, bool, Phase, &'static str, bool)> {
        use crate::input::packed;
        use crate::nav::NAV;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
        let m = Match { world: &w, seed: 7 };
        let foe = player_spawn(1.0, 0.0, 0.0, -20.0, false);
        let mut me = player_spawn(2.0, from[0], from[1], from[2], false);
        let others =
            [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }), None];
        let mut b = Bot::steady(seed);
        (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
        b.seen[0] = Seen { notice: 1.0, known: true, at: [0.0, 0.0, -20.0], age: 0.0, ..Seen::default() };
        (b.fresh, b.target, b.against, b.engaged) = (false, Some(0), Some(0), true);
        (b.aim.yaw, b.aim.pitch) = toward(eye_point(&me.mv, 0.0, &w), [0.0, foe.mv.eye * 0.72, -20.0]);
        set(&mut b, &mut me);
        (0..(secs / TICK) as u32)
            .map(|tick| {
                let shots = me.life_shots;
                let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
                assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
                push(&mut me.mv);
                (
                    (me.life_shots > shots),
                    (me.mv.x - spot[0]).hypot(me.mv.z - spot[2]),
                    (posture(me.mv.eye) - posture(Stance::Crouch.eye())).abs() < 0.05,
                    b.hide,
                    b.phase,
                    b.why,
                    b.due,
                )
            })
            .collect()
    }
    const LOW_WALL: crate::movement::Bx = crate::movement::Bx { min: [-2.0, 0.0, -1.6], max: [6.0, 1.4, -1.0] };
    const SPOT: [f64; 3] = [1.5, 0.0, 0.0];
    fn run_to_hide(b: &mut Bot, _: &mut crate::player::Player) {
        (b.phase, b.cover, b.hide, b.peek) = (Phase::Move, Some(SPOT), true, None);
        b.phase_for = b.time_for(BOT.hide, true)
    }

    #[test]
    fn a_bot_sent_to_hide_is_there_and_down_for_its_time_hidden_before_it_comes_out_to_fire() {
        let mut bad = Vec::new();
        for seed in 1..=30 {
            let ticks = hide_scene(vec![LOW_WALL], [-2.5, 0.0, 0.0], SPOT, seed, 4.0, run_to_hide, |_| {});
            let there = ticks.iter().position(|t| t.1 <= AT_SPOT);
            let out = ticks.iter().position(|t| !t.3 || t.4 != Phase::Move);
            let down = |a: usize, z: usize| ticks[a..z].iter().filter(|t| t.2 && t.1 <= AT_SPOT).count() as f64 * TICK;
            let fired = out.and_then(|o| ticks[o..].iter().position(|t| t.0));
            match (there, out) {
                (Some(a), Some(o)) if o > a && down(a, o) >= BOT.hide[0] - TICK && fired.is_some() => {}
                _ => bad.push((
                    seed,
                    there.map(|a| a as f64 * TICK),
                    out.map(|o| o as f64 * TICK),
                    there.zip(out).map(|(a, o)| down(a, o.max(a))),
                    fired.is_some(),
                )),
            }
        }
        assert!(bad.is_empty(), "(seed, there at, out at, down there, fired after): {bad:?}");
    }

    #[test]
    fn a_bot_that_cannot_reach_its_hiding_spot_gives_it_up_and_fires_within_the_runs_cap() {
        let (mut bad, mut blocked, most) = (Vec::new(), 0, run_cap(4.0, 0.0) + 0.6);
        for seed in 1..=20 {
            let ticks = hide_scene(vec![LOW_WALL], [-2.5, 0.0, 0.0], SPOT, seed, most + 1.0, run_to_hide, |mv| {
                mv.x = mv.x.min(-1.0)
            });
            let fired = ticks.iter().position(|t| t.0).map(|f| f as f64 * TICK);
            if ticks.iter().any(|t| t.1 <= AT_SPOT) {
                continue;
            }
            blocked += 1;
            if fired.is_none_or(|f| f > most) {
                bad.push((seed, fired))
            }
        }
        assert!(blocked > 0, "every run got to its spot");
        assert!(bad.is_empty(), "first shot later than {most:.2} s (seed, s): {bad:?}");
    }

    #[test]
    fn a_run_to_a_hiding_spot_down_a_drop_is_allowed_the_fall() {
        let given_up = |drop: f64| {
            let mut b = Bot::steady(1);
            b.time_for(BOT.hide, true);
            (1..200).find(|_| b.tick_time(Some((0.83, false)), || (0.0, drop))).unwrap() as f64 * TICK
        };
        let fall = (2.0 * 1.04 / crate::movement::GRAVITY).sqrt();
        assert!(
            (given_up(1.04) - given_up(0.0) - fall).abs() <= TICK,
            "given up {:.2} s off the drop, {:.2} s on the flat",
            given_up(1.04),
            given_up(0.0)
        );
    }

    #[test]
    fn a_bot_stopping_to_fire_keeps_the_way_it_still_slides() {
        let (w, nav) = open_ground(vec![]);
        let start = |id: f64, z: f64| crate::player::player_spawn(id, 0.0, 0.0, z, false);
        let foe = start(1.0, -20.0);
        let others =
            [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }), None];
        for phase in [Phase::Settle, Phase::Pause] {
            for vx in [-2.0, 2.0] {
                let mut me = start(2.0, 0.0);
                (me.mv.vx, me.mv.grounded) = (vx, true);
                let mut b = Bot::steady(3);
                (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
                b.seen[0] = Seen { notice: 1.0, known: true, at: [0.0, 0.0, -20.0], age: 0.0, ..Seen::default() };
                (b.fresh, b.target, b.against, b.engaged) = (false, Some(0), Some(0), true);
                (b.style, b.phase, b.phase_for, b.steady) = (Style::Stand, phase, 1.0, 1.0);
                b.think(&w, &nav, HOME, &me, 1, &others, 0, &mut true, &BOT);
                assert_eq!((b.phase, b.strafed), (phase, vx.signum()), "sliding at {vx} m/s, {}", b.why);
            }
        }
    }

    #[test]
    fn its_mark_of_being_inside_close_range_goes_with_a_new_target() {
        use crate::nav::NAV;
        use crate::player::player_spawn;
        let w = World { floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -30.0, 30.0, -30.0, 30.0, &NAV);
        let foe = player_spawn(1.0, 0.0, 0.0, -20.0, false);
        let me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
        let others =
            [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }), None];
        let mut b = Bot::steady(3);
        (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
        b.seen[0] = Seen { notice: 1.0, known: true, at: [0.0, 0.0, -20.0], age: 0.0, ..Seen::default() };
        (b.fresh, b.target, b.inside, b.phase, b.phase_for) = (false, None, true, Phase::Settle, 10.0);
        b.think(&w, &nav, HOME, &me, 1, &others, 0, &mut true, &BOT);
        assert!(b.target == Some(0) && !b.inside, "target {:?}, inside {}", b.target, b.inside);
    }

    #[test]
    fn a_bot_stepping_back_out_of_its_close_range_in_a_lane_moves_rather_than_rocks_on_the_line() {
        let lane = |x: f64| crate::movement::Bx { min: [x - 0.2, 0.0, 5.0], max: [x + 0.2, 3.0, 25.0] };
        let from = [0.0, 0.0, BOT.close - 20.0 - 0.05];
        let mut bad = Vec::new();
        for seed in 1..=8 {
            let ticks = hide_scene(
                vec![lane(-1.1), lane(1.1)],
                from,
                from,
                seed,
                1.5,
                |b, _| {
                    (b.phase, b.cover, b.hide) = (Phase::Move, None, false);
                    b.phase_for = b.time_for(BOT.side, false)
                },
                |_| {},
            );
            let first = ticks.iter().position(|t| t.4 != Phase::Move).unwrap_or(ticks.len());
            let rocks = ticks[..first]
                .windows(2)
                .filter(|p| {
                    (p[0].5 == "view:aside") != (p[1].5 == "view:aside")
                        && [p[0].5, p[1].5].iter().any(|w| w.starts_with("view:close"))
                })
                .count();
            if rocks > 2 {
                bad.push((seed, rocks))
            }
        }
        assert!(
            bad.is_empty(),
            "moves that turned between a step aside and closing in more than twice (seed, turns): {bad:?}"
        );
    }

    #[test]
    fn a_bot_that_gives_up_its_run_to_reload_does_not_close_in_on_the_enemy_in_view() {
        let off = |p: [f64; 3]| [p[0], p[1], p[2] + 25.0];
        let wall = crate::movement::Bx { min: off(LOW_WALL.min), max: off(LOW_WALL.max) };
        let (mut bad, mut gave_up) = (Vec::new(), 0);
        for seed in 1..=6 {
            let ticks = hide_scene(
                vec![wall],
                off([-2.5, 0.0, 0.0]),
                off(SPOT),
                seed,
                run_cap(4.0, 0.0) + 1.5,
                |b, me| {
                    run_to_hide(b, me);
                    b.cover = Some(off(SPOT));
                    me.gun.ammo = 3.0
                },
                |mv| mv.x = mv.x.min(-1.0),
            );
            let Some(after) = ticks.iter().position(|t| !t.3) else {
                continue;
            };
            gave_up += 1;
            let close = ticks[after..].iter().filter(|t| t.6 && t.5 == "view:close-in").count();
            if close > 0 {
                bad.push((seed, after as f64 * TICK, close))
            }
        }
        assert!(gave_up > 0, "no run was given up");
        assert!(bad.is_empty(), "closed in while reloading after the give-up (seed, given up at s, ticks): {bad:?}");
    }

    #[test]
    fn a_hide_chosen_between_bursts_waits_on_the_run() {
        let (b, _, _) = hides_from(vec![CRATE_LEFT], [0.0; 3], ENEMY, true);
        assert!(b.hide && b.ran.is_some(), "hide {} run {:?}", b.hide, b.ran.is_some());
    }

    #[test]
    fn a_careful_bot_closes_in_only_from_farther_and_an_aggressive_one_from_nearer() {
        let [careful, steady, aggressive] = [Temper::Careful, Temper::Steady, Temper::Aggressive]
            .map(|temper| Bot { temper, ..Bot::steady(3) }.close(&BOT));
        assert!(aggressive < steady && steady == BOT.close && careful > steady, "{careful} {steady} {aggressive}");
    }

    fn sizes(far: f64, ammo: f64) -> Vec<u32> {
        sizes_as(Temper::Steady, far, ammo)
    }
    fn sizes_as(temper: Temper, far: f64, ammo: f64) -> Vec<u32> {
        let mut b = Bot { temper, ..Bot::steady(5) };
        b.habits.hold = 1.0;
        let mut seen: Vec<u32> = (0..400).map(|_| b.burst(far, ammo, &BOT)).collect();
        seen.sort();
        seen.dedup();
        seen
    }

    fn corner_moves(far: f64, stance: Stance, eye: f64) -> Vec<((f64, f64), f64, f64, Option<(bool, f64)>)> {
        use crate::movement::Bx;
        use crate::nav::NAV;
        let rows = [(-60.0, -14.0), (-11.5, -4.0), (-1.5, 10.0)];
        let boxes = rows
            .iter()
            .flat_map(|&(z0, z1)| {
                [Bx { min: [-3.75, 0.0, z0], max: [-1.25, 2.6, z1] }, Bx { min: [1.25, 0.0, z0], max: [3.75, 2.6, z1] }]
            })
            .collect();
        let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -20.0, 20.0, -50.0, 10.0, &NAV);
        let threat = [0.0, Stance::Stand.eye(), -far];
        let mut out = Vec::new();
        for i in 0..70 {
            for k in 0..24 {
                let (x, z) = (-3.5 + i as f64 * 0.1, -3.9 + k as f64 * 0.1);
                let me = MoveState { stance, eye, ..spawn(x, 0.0, z) };
                let Some(c) = nav.near(x, 0.0, z).and_then(|p| cover(&nav, &w, p, threat, COVER)) else {
                    continue;
                };
                let off = |q: u32| (nav.places[q as usize].x - x).hypot(nav.places[q as usize].z - z);
                let mut b = Bot::steady(7);
                b.take_cover(&nav, &w, &me, threat, false, &BOT);
                out.push(((x, z), off(c.hide), off(c.peek), b.cover.map(|q| (b.hide, (q[0] - x).hypot(q[2] - z)))));
            }
        }
        out
    }

    #[test]
    fn at_a_corner_a_move_between_bursts_is_not_a_step_to_a_spot_it_reaches_before_half_a_metre() {
        for (far, stance, eye) in [
            (22.0, Stance::Stand, Stance::Stand.eye()),
            (40.0, Stance::Crouch, Stance::Crouch.eye()),
            (40.0, Stance::Stand, Stance::Crouch.eye() + 0.17),
        ] {
            let moves = corner_moves(far, stance, eye);
            let cases = moves.iter().filter(|m| m.1 > 0.4 && m.2 > 0.4 && m.2 < 0.9).count();
            let short: Vec<_> = moves.iter().filter(|m| m.3.is_some_and(|(hide, d)| !hide && d < 0.9)).collect();
            assert!(cases > 0, "no spot at the corner with a short step out to fire from, {far} m off");
            assert!(short.is_empty(), "{far} m off, {stance:?} with the eye at {eye}: of {cases} spots, these made for a spot to fire from under 0.9 m off: {short:?}");
        }
    }

    #[test]
    fn low_at_its_hiding_spot_a_move_between_bursts_is_not_a_duck_where_it_is() {
        for (stance, eye) in [(Stance::Crouch, Stance::Crouch.eye()), (Stance::Stand, Stance::Crouch.eye() + 0.07)] {
            let moves = corner_moves(40.0, stance, eye);
            let cases = moves.iter().filter(|m| m.1 <= 0.4).count();
            let at: Vec<_> = moves.iter().filter(|m| m.3.is_some_and(|(hide, d)| hide && d <= 0.4)).collect();
            assert!(cases > 0, "no place at its hiding spot at the corner");
            assert!(at.is_empty(), "{stance:?} with the eye at {eye}: of {cases} places at a hiding spot, these made for one they were at: {at:?}");
        }
    }

    fn shows_or_blind(w: &World, at: [f64; 3], st: Stance, shooter: [f64; 3], target: [f64; 3]) -> bool {
        let yaw = toward(at, target).0;
        let body = |st: Stance| MoveState { eye: st.eye(), stance: st, ..spawn(at[0], at[1], at[2]) };
        exposed(w, shooter, &body(Stance::Stand), yaw) > 0.25 || !clear(w, eye_point(&body(st), yaw, w), target)
    }

    #[test]
    fn a_bot_whose_eye_a_vault_left_low_picks_cover_as_one_standing() {
        let (w, nav, standing) = low_wall_lane();
        let threat = [0.0, Stance::Stand.eye(), -22.0];
        let mut low = [0; 3];
        for i in 0..35 {
            for k in 0..12 {
                let up = spawn(-3.5 + i as f64 * 0.2, 0.0, -3.9 + k as f64 * 0.2);
                let picks = |me: &MoveState| {
                    (
                        shot_from_past_the_wall(standing).fight_cover(&nav, &w, me, threat),
                        shot_from_past_the_wall(standing).back_cover(&nav, &w, me, standing),
                        format!(
                            "{:?}",
                            shot_from_past_the_wall(standing).cover_spot(&nav, &w, me, threat, false, false, None)
                        ),
                    )
                };
                let (stood, vaulted, crouched) = (
                    picks(&up),
                    picks(&MoveState { eye: Stance::Crouch.eye(), risen: Some(Stance::Stand.eye()), ..up }),
                    picks(&MoveState { eye: Stance::Crouch.eye(), ..up }),
                );
                assert_eq!(vaulted, stood, "at {:.1} {:.1}", up.x, up.z);
                for (n, differs) in
                    [stood.0 != crouched.0, stood.1 != crouched.1, stood.2 != crouched.2].into_iter().enumerate()
                {
                    low[n] += differs as u32
                }
            }
        }
        println!("a low body picks otherwise at {low:?} of 420 places");
        assert!(low[0] > 0 && low[2] > 0, "{low:?}");
    }

    #[test]
    fn crouched_a_bot_is_not_sent_to_cover_it_already_counts_as_at() {
        let (w, nav, standing) = low_wall_lane();
        let at = |q: u32| {
            let q = nav.places[q as usize];
            [q.x, q.y, q.z]
        };
        let threat = [0.0, Stance::Stand.eye(), -22.0];
        let (mut taken, mut bad) = (0, Vec::new());
        for i in 0..70 {
            for k in 0..24 {
                let (x, z) = (-3.5 + i as f64 * 0.1, -3.9 + k as f64 * 0.1);
                let me = MoveState { eye: Stance::Crouch.eye(), stance: Stance::Crouch, ..spawn(x, 0.0, z) };
                if let Some((c, _)) = shot_from_past_the_wall(standing).fight_cover(&nav, &w, &me, threat) {
                    taken += 1;
                    let h = at(c.hide);
                    if (h[0] - x).hypot(h[2] - z) <= AT_SPOT {
                        bad.push((x, z))
                    }
                }
            }
        }
        assert!(taken > 0, "no cover found anywhere");
        assert!(
            bad.is_empty(),
            "of {taken} covers, {} sent it to a spot it was already at: {:?}",
            bad.len(),
            &bad[..bad.len().min(6)]
        );
    }

    #[test]
    fn with_a_shooter_out_of_view_no_place_it_fires_from_shows_it_a_standing_body_or_is_blind_to_the_target() {
        let (w, nav, standing) = low_wall_lane();
        let at = |q: u32| {
            let q = nav.places[q as usize];
            [q.x, q.y, q.z]
        };
        for far in [22.0, 30.0, 60.0] {
            for eye in [standing, [5.0, 0.9, standing[2]]] {
                let threat = [0.0, Stance::Stand.eye(), -far];
                let (mut taken, mut bad) = (0, Vec::new());
                for i in 0..70 {
                    for k in 0..24 {
                        let (x, z) = (-3.5 + i as f64 * 0.1, -3.9 + k as f64 * 0.1);
                        let me = spawn(x, 0.0, z);
                        let b = shot_from_past_the_wall(eye);
                        let mut check = |p: [f64; 3], st: Stance, how: &'static str| {
                            taken += 1;
                            if shows_or_blind(&w, p, st, eye, threat) {
                                bad.push(((x, z), how))
                            }
                        };
                        if let Some((c, true)) = b.fight_cover(&nav, &w, &me, threat) {
                            check(at(c.peek), Stance::Stand, "beside cover while fighting")
                        }
                        for reload in [false, true] {
                            let mut b = shot_from_past_the_wall(eye);
                            b.take_cover(&nav, &w, &me, threat, reload, &BOT);
                            match b.cover {
                                Some(c) if !b.hide => check(c, Stance::Stand, "between bursts"),
                                Some(_) => {
                                    b.come_out(&nav, &w, threat, &BOT);
                                    let st = if b.crouch { Stance::Crouch } else { Stance::Stand };
                                    if let Some(c) = b.cover.filter(|_| !b.hide) {
                                        check(c, st, "out of hiding")
                                    }
                                }
                                None => {}
                            }
                        }
                    }
                }
                println!("LOW WALL {far} m, shooter at {eye:?}: {taken} places to fire from taken, {} show a standing body to the shooter or are blind", bad.len());
                assert!(eye == standing || taken > 0, "{far} m: no place to fire from taken");
                assert!(bad.is_empty(), "{far} m, shooter at {eye:?}: of {taken} places to fire from, these show a standing body to the shooter or are blind to the target: {bad:?}");
            }
        }
    }

    fn open_ground(boxes: Vec<crate::movement::Bx>) -> (World, Nav) {
        let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -40.0, 40.0, -40.0, 40.0, &crate::nav::NAV);
        (w, nav)
    }

    #[test]
    fn a_bot_at_its_cover_hit_by_a_target_that_ducked_holds_its_cover() {
        let ducked = |b: &mut Bot, _: &mut Player| {
            (b.phase, b.phase_for, b.cover, b.since_shot, b.seen[0].age, b.foes[0].gone, b.foes[0].hit) =
                (Phase::Move, 0.0, Some([0.0, 0.0, 0.0]), SPELL + 0.1, 0.5, 0.5, 0.3)
        };
        let (_, why, _) = on_ground(Vec::new(), false, ducked);
        assert_eq!(why, "out:blink-hold");
    }

    #[test]
    fn a_bot_hunts_from_its_own_side_only_where_it_can_walk_there() {
        use crate::movement::Bx;
        let mut b = Bot::steady(1);
        b.hunt_side = 1.0;
        let (me, at) = (spawn(0.0, 0.0, 0.0), [0.0, 0.0, -20.0]);
        let off = (20.0 * HUNT_WIDE).min(HUNT_OFF);
        let (w, nav) = open_ground(vec![]);
        assert_eq!(b.hunt_to(&nav, &w, &me, at), [off, 0.0, -20.0]);

        let (x, z) = (off, -20.0);
        let yard = vec![
            Bx { min: [x - 2.3, 0.0, z - 2.3], max: [x + 2.3, 3.0, z - 2.0] },
            Bx { min: [x - 2.3, 0.0, z + 2.0], max: [x + 2.3, 3.0, z + 2.3] },
            Bx { min: [x - 2.3, 0.0, z - 2.3], max: [x - 2.0, 3.0, z + 2.3] },
            Bx { min: [x + 2.0, 0.0, z - 2.3], max: [x + 2.3, 3.0, z + 2.3] },
        ];
        let (w, nav) = open_ground(yard);
        assert!(nav.at(x, 0.0, z).is_some(), "the yard has no place on the walking map");
        assert_eq!(b.hunt_to(&nav, &w, &me, at), at);
    }

    #[test]
    fn a_bot_whose_side_point_is_round_a_wall_the_long_way_hunts_the_body_at_its_own_place() {
        use crate::input::packed;
        use crate::player::{player_step, Match, PlayerTick};
        let (w, nav, mut me, foe, mut b) = hunting_by_a_wall(true);
        let (m, at) = (Match { world: &w, seed: 7 }, [0.0, 0.0, -20.0]);
        let side = b.hunt_to(&nav, &w, &me.mv, at);
        assert!(side[0] > 3.7, "the side point is not past the wall: {side:?}");
        let (mut back, mut near) = (0.0_f64, f64::MAX);
        for tick in 1..=(10.0 / TICK) as u32 {
            let others = [
                Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
                None,
            ];
            let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
            assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
            (back, near) = (back.max(me.mv.z), near.min((me.mv.x - at[0]).hypot(me.mv.z - at[2])));
            if near <= BOT.checked {
                break;
            }
        }
        assert!(back < 1.0, "walked {back:.1} m away from the body, round the wall");
        assert!(near <= BOT.checked, "came no nearer than {near:.1} m to the body's place in 10 s");
    }

    fn hunting_by_a_wall(wall: bool) -> (World, Nav, crate::player::Player, crate::player::Player, Bot) {
        use crate::movement::Bx;
        use crate::player::player_spawn;
        let (w, nav) =
            open_ground(if wall { vec![Bx { min: [3.4, 0.0, -41.0], max: [3.7, 3.0, 8.0] }] } else { vec![] });
        let mut me = player_spawn(3.0, 0.0, 0.0, 0.0, false);
        me.mv.grounded = true;
        let foe = player_spawn(1.0, 30.0, 0.0, -38.0, false);
        let mut b = Bot::steady(7);
        b.hunt_side = 1.0;
        (b.seen, b.heard, b.place_in, b.foes) =
            (vec![Seen::default(); 2], vec![Heard::default(); 2], vec![0.0; 2], vec![NO_FOE; 2]);
        b.seen[0] = Seen { notice: 1.0, known: true, at: [0.0, 0.0, -20.0], age: 1.0, ..Seen::default() };
        (b.fresh, b.target, b.against) = (false, Some(0), Some(0));
        (w, nav, me, foe, b)
    }

    #[test]
    fn a_bot_keeps_a_side_walk_a_little_longer() {
        use crate::input::packed;
        use crate::player::{player_step, Match, PlayerTick};
        let (w, nav, mut me, foe, mut b) = hunting_by_a_wall(false);
        for tick in 1..=(1.0 / TICK) as u32 {
            let others = [
                Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
                None,
            ];
            let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
            assert!(player_step(&mut me, &packed(&input), &Match { world: &w, seed: 7 }, &mut PlayerTick::default()));
        }
        assert!(
            b.hunt_flat.is_none() && b.goal[0] > 6.0,
            "on open ground it gave up its side point: {:?}, walking to {:?}",
            b.hunt_flat,
            b.goal
        );
    }

    fn wall_and_pillar() -> (World, Nav, [f64; 3], [f64; 3]) {
        use crate::movement::Bx;
        use crate::nav::NAV;
        let (low, east) = (Stance::Crouch.eye() + 0.15, Stance::Crouch.eye() + 0.25);
        let boxes = vec![
            Bx { min: [-2.6, 0.0, -1.5], max: [2.6, low, -1.2] },
            Bx { min: [-0.6, 0.0, -1.6], max: [0.6, 2.6, -1.1] },
            Bx { min: [2.6, 0.0, -4.0], max: [2.9, east, 3.0] },
        ];
        let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -20.0, 20.0, -40.0, 10.0, &NAV);
        (w, nav, [0.0, Stance::Stand.eye(), -32.0], [12.0, Stance::Stand.eye(), -0.5])
    }

    #[test]
    #[ignore = "open: it comes out standing blind behind tall cover"]
    fn hidden_behind_a_pillar_with_no_spot_to_fire_from_beside_it_a_bot_comes_out_where_it_sees() {
        use crate::input::packed;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let (w, nav, target, _) = wall_and_pillar();
        let m = Match { world: &w, seed: 7 };
        let mut bad = Vec::new();
        for seed in [3, 7, 11] {
            let body = |id: f64, at: [f64; 3]| player_spawn(id, at[0], at[1], at[2], false);
            let (foe, mut me) = (body(1.0, [target[0], 0.0, target[2]]), body(2.0, [0.0, 0.0, -0.8]));
            (me.mv.stance, me.mv.eye) = (Stance::Crouch, Stance::Crouch.eye());
            assert!(
                !clear(
                    &w,
                    eye_point(&MoveState { eye: Stance::Stand.eye(), stance: Stance::Stand, ..me.mv }, 0.0, &w),
                    target
                ),
                "stood there it sees the target"
            );
            let others = [
                Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
                None,
            ];
            let mut b = Bot::steady(seed);
            (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
            (b.seen[0].known, b.seen[0].at) = (true, [foe.mv.x, foe.mv.y, foe.mv.z]);
            (b.fresh, b.target, b.against, b.phase, b.phase_for) = (false, Some(0), Some(0), Phase::Move, 0.3);
            (b.cover, b.hide) = (Some([me.mv.x, me.mv.y, me.mv.z]), true);
            (b.aim.yaw, b.aim.pitch) = toward(eye_point(&me.mv, 0.0, &w), target);
            let (mut blind, mut fired) = (0, None);
            for tick in 0..(5.0 / TICK) as u32 {
                let mut may = true;
                let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut may, &BOT);
                assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
                let sees = clear(&w, eye_point(&me.mv, b.aim.yaw, &w), target);
                blind = if b.hiding().is_none() && me.mv.vx.hypot(me.mv.vz) < 0.5 && !sees { blind + 1 } else { 0 };
                if blind as f64 * TICK > 0.5 {
                    bad.push((seed, tick, "blind and still out of hiding", b.why));
                    blind = -1000
                }
                if fired.is_none() && input.buttons & FIRE != 0 {
                    fired = Some(tick)
                }
            }
            if !fired.is_some_and(|t| t as f64 * TICK <= 4.0) {
                bad.push((seed, fired.unwrap_or(0), "fired late or never", b.why))
            }
            println!("PILLAR seed {seed}: fired at {:?}", fired.map(|t| t as f64 * TICK));
        }
        assert!(bad.is_empty(), "(seed, tick, fault, why): {bad:?}");
    }

    const HOME: [f64; 2] = [0.0, 0.0];

    fn shares(far: f64, hit: bool) -> [f64; 4] {
        let n = 1000;
        let mut k = [0usize; 4];
        for i in 0..n {
            k[style_for(far, hit, (i as f64 + 0.5) / n as f64, 1.0, &BOT) as usize] += 1
        }
        k.map(|x| x as f64 / n as f64)
    }

    #[test]
    fn the_mix_of_ways_to_take_a_shot_follows_the_range_and_being_hit() {
        let (stand, crouch, cover, run) =
            (Style::Stand as usize, Style::Crouch as usize, Style::Cover as usize, Style::Run as usize);
        let (close, mid, long) = (shares(6.0, false), shares(18.0, false), shares(40.0, false));
        assert!(mid[run] <= 0.1 && mid[crouch] + mid[cover] >= 0.75, "does not stop or take cover enough: {mid:?}");
        assert!(long[run] <= mid[run] && mid[run] <= close[run], "run share by range: {close:?} {mid:?} {long:?}");
        let hit = shares(18.0, true);
        assert!(hit[stand] == 0.0 && hit[cover] >= mid[cover], "hit {hit:?} against {mid:?}");
    }

    fn duel_on_open_ground(
        seed: u32,
        far: f64,
        style: Option<Style>,
        hits: &[u32],
        secs: f64,
    ) -> Vec<(bool, f64, bool, Style, Phase, &'static str)> {
        duel_with(gun_def(false, false).def.mag, seed, far, style, hits, secs)
    }
    fn duel_with(
        ammo: f64,
        seed: u32,
        far: f64,
        style: Option<Style>,
        hits: &[u32],
        secs: f64,
    ) -> Vec<(bool, f64, bool, Style, Phase, &'static str)> {
        duel_set(ammo, seed, far, style, hits, secs, |_| {}).0
    }
    fn duel_set(
        ammo: f64,
        seed: u32,
        far: f64,
        style: Option<Style>,
        hits: &[u32],
        secs: f64,
        set: impl Fn(&mut Bot),
    ) -> (Vec<(bool, f64, bool, Style, Phase, &'static str)>, Bot, [f64; 2]) {
        use crate::input::packed;
        use crate::nav::NAV;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let w = World { floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
        let m = Match { world: &w, seed: 7 };
        let body = |id: f64, z: f64| player_spawn(id, 0.0, 0.0, z, false);
        let (foe, mut me) = (body(1.0, -far), body(2.0, 0.0));
        me.gun.ammo = ammo;
        let others =
            [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }), None];
        let mut b = Bot::steady(seed);
        (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
        b.seen[0] = Seen { notice: 1.0, known: true, at: [0.0, 0.0, -far], age: 0.0, ..Seen::default() };
        (b.fresh, b.target, b.against) = (false, Some(0), Some(0));
        if let Some(st) = style {
            (b.style, b.engaged, b.phase) = (st, true, Phase::Settle);
            b.settle(far, true, far > BOT.close, &BOT)
        }
        (b.aim.yaw, b.aim.pitch) = toward(eye_point(&me.mv, 0.0, &w), [0.0, foe.mv.eye * 0.72, -far]);
        set(&mut b);
        let mid = (Stance::Stand.eye() + Stance::Crouch.eye()) / 2.0;
        let ticks = (0..(secs / TICK) as u32)
            .map(|tick| {
                if hits.contains(&tick) {
                    b.struck([0.0, Stance::Stand.eye(), -far], 0)
                }
                let shots = me.life_shots;
                let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
                assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
                (me.life_shots > shots, me.mv.vx.hypot(me.mv.vz), me.mv.eye < mid, b.style, b.phase, b.why)
            })
            .collect();
        (ticks, b, [me.mv.x, me.mv.z])
    }

    fn duel_at_sea(seed: u32, under: f64) -> (bool, bool) {
        use crate::input::packed;
        use crate::movement::{float_at, Bx};
        use crate::nav::NAV;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let w = World {
            floor: -10.0,
            sea: Some(0.0),
            terrain: None,
            boxes: vec![Bx { min: [-3.0, -10.0, -3.0], max: [3.0, 0.5, 3.0] }],
            ..Default::default()
        };
        let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
        let far = 15.0;
        let m = Match { world: &w, seed: 7 };
        let mut foe = player_spawn(1.0, 0.0, float_at(&w) - under, -far, false);
        foe.mv.grounded = false;
        let mut me = player_spawn(2.0, 0.0, 0.5, 0.0, false);
        me.mv.grounded = true;
        let others =
            [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }), None];
        let mut b = Bot::steady(seed);
        (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
        b.seen[0] = Seen { notice: 1.0, known: true, at: [foe.mv.x, foe.mv.y, foe.mv.z], age: 0.0, ..Seen::default() };
        (b.fresh, b.target, b.against) = (false, Some(0), Some(0));
        (b.aim.yaw, b.aim.pitch) = toward(eye_point(&me.mv, 0.0, &w), [0.0, foe.mv.y + foe.mv.eye * 0.72, -far]);
        let mut fired = false;
        for tick in 0..128 {
            let shots = me.life_shots;
            let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
            assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
            fired |= me.life_shots > shots;
        }
        (fired, b.in_view(0))
    }

    fn quay(flights: &[f64], more: &[crate::movement::Bx]) -> World {
        use crate::movement::Bx;
        let mut boxes = vec![Bx { min: [-20.0, -10.0, -90.0], max: [20.0, 1.0, -20.0] }];
        for &x in flights {
            for k in 0..12 {
                let top = -2.0 + 0.25 * k as f64;
                boxes.push(Bx {
                    min: [x - 1.0, -10.0, -20.0 + 0.3 * (11 - k) as f64],
                    max: [x + 1.0, top, -20.0 + 0.3 * (12 - k) as f64],
                });
            }
        }
        boxes.extend_from_slice(more);
        World { floor: -10.0, sea: Some(0.0), terrain: None, boxes, ..Default::default() }
    }

    fn swim_out(flights: &[f64], more: &[crate::movement::Bx], from: &[[f64; 2]]) -> Vec<(Option<f64>, [f64; 3])> {
        swim_out_for(20.0, flights, more, from)
    }

    fn swim_out_for(
        secs: f64,
        flights: &[f64],
        more: &[crate::movement::Bx],
        from: &[[f64; 2]],
    ) -> Vec<(Option<f64>, [f64; 3])> {
        use crate::input::packed;
        use crate::movement::float_at;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let w = quay(flights, more);
        let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
        let m = Match { world: &w, seed: 7 };
        from.iter()
            .map(|at| {
                let mut me = player_spawn(2.0, at[0], float_at(&w), at[1], false);
                me.mv.grounded = false;
                let mut b = Bot::steady(5);
                let mut out = None;
                for tick in 0..(secs / TICK) as u32 {
                    let input = b.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], tick, &mut true, &BOT);
                    assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
                    let dry = !swimming(&w, &me.mv) && me.mv.y >= -0.01;
                    match out {
                        None if dry => out = Some(tick),
                        Some(_) => assert!(
                            !swimming(&w, &me.mv),
                            "from {at:?} back in the water at {:.2?}",
                            [me.mv.x, me.mv.y, me.mv.z]
                        ),
                        None => {}
                    }
                }
                (out.map(|t| t as f64 * TICK), [me.mv.x, me.mv.y, me.mv.z])
            })
            .collect()
    }

    #[test]
    fn a_bot_in_the_water_swims_to_the_nearest_steps_and_up_them_from_under_the_water() {
        let from = [[8.0, -6.0], [-6.0, 0.0], [2.5, -18.5], [-3.5, -17.0]];
        for (at, (out, feet)) in from.iter().zip(swim_out(&[0.0, 10.0], &[], &from)) {
            println!("swim out up the steps from {at:?}: {out:?} s, feet {feet:.2?}");
            assert!(out.is_some(), "from {at:?} still in the water after twenty seconds, feet at {feet:.2?}");
        }
    }

    #[test]
    fn a_bot_out_on_a_ledge_under_a_wall_walks_round_it_and_is_not_held_against_it() {
        use crate::movement::Bx;
        let more = [
            Bx { min: [-3.0, 1.0, -22.0], max: [3.0, 4.0, -21.5] },
            Bx { min: [-20.0, 1.0, -90.0], max: [20.0, 1.25, -22.0] },
        ];
        let w = quay(&[0.0], &more);
        let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
        let me = crate::player::player_spawn(2.0, 0.0, float_at(&w), -8.0, false);
        let s = shore(&w, &nav, &me.mv, &[]).expect("no shore");
        assert!(
            s.rise[2] > -21.5 && s.land[2] > -21.5 && s.land[1] < 1.1,
            "the way up runs to {:.2?} and lands at {:.2?}, through the wall",
            s.rise,
            s.land
        );
        let from = [[0.0, -8.0], [1.5, -12.0]];
        for (at, (out, feet)) in from.iter().zip(swim_out(&[0.0], &more, &from)) {
            println!("swim out to a ledge under a wall from {at:?}: {out:?} s, feet {feet:.2?}");
            assert!(
                out.is_some() && feet[1] > 1.2,
                "from {at:?} not up on the quay behind the wall after twenty seconds, feet at {feet:.2?}"
            );
        }
    }

    #[test]
    fn a_bot_steering_out_into_a_wall_gives_it_up() {
        use crate::input::packed;
        use crate::movement::Bx;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let w = quay(
            &[0.0],
            &[
                Bx { min: [-3.0, 1.0, -22.0], max: [3.0, 4.0, -21.5] },
                Bx { min: [-20.0, 1.0, -90.0], max: [20.0, 1.25, -22.0] },
            ],
        );
        let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
        let m = Match { world: &w, seed: 7 };
        let mut me = player_spawn(2.0, 0.0, 1.0, -21.0, false);
        let mut b = Bot::steady(5);
        let behind = [0.25, 1.25, -23.25];
        b.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], 0, &mut true, &BOT);
        b.shore = Some(Shore {
            foot: [0.0, -1.25, -17.0],
            out: [0.0, 1.0],
            rise: [0.0, 1.0, -20.5],
            land: behind,
            line: [0.0, -15.0],
            via: None,
            risen: true,
        });
        let mut held = 0;
        for tick in 1..(10.0 / TICK) as u32 {
            let input = b.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], tick, &mut true, &BOT);
            assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
            if b.shore.is_some() {
                held = tick
            }
        }
        println!(
            "steering for the place behind the wall let go after {:.2} s, feet {:.2?}",
            held as f64 * TICK,
            [me.mv.x, me.mv.y, me.mv.z]
        );
        assert!((held as f64 * TICK) < 5.0, "still steering into the wall after {:.2} s", held as f64 * TICK);
        assert!(
            b.shore_off.iter().any(|o| o[..2] == [0.0, -17.0]),
            "the way out given up on land is not remembered: {:?}",
            b.shore_off
        );
    }

    #[test]
    fn a_bot_in_the_water_with_no_way_out_heads_for_home() {
        use crate::input::packed;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let w = World { floor: -10.0, sea: Some(0.0), terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
        let m = Match { world: &w, seed: 7 };
        let mut me = player_spawn(2.0, 0.0, float_at(&w), 0.0, false);
        me.mv.grounded = false;
        let mut b = Bot::steady(5);
        for tick in 0..(4.0 / TICK) as u32 {
            let input = b.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], tick, &mut true, &BOT);
            assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
        }
        assert!(
            b.shore.is_none() && me.mv.z < -3.0,
            "with no way out it did not swim for home: feet {:.2?}",
            [me.mv.x, me.mv.y, me.mv.z]
        );
    }

    #[test]
    fn a_bot_moved_drops_its_shore_and_bots_repick_on_their_own_ticks() {
        let w = quay(&[0.0], &[]);
        let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
        let mut me = crate::player::player_spawn(2.0, 0.0, float_at(&w), -8.0, false);
        me.mv.grounded = false;
        let mut b = Bot::steady(5);
        b.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], 0, &mut true, &BOT);
        assert!(b.shore.is_some(), "a swimmer picks a shore");
        b.shore_off.push([0.0; 4]);
        b.shore_still.1 = 2.0;
        b.placed();
        assert!(
            b.shore.is_none() && b.shore_off.is_empty() && b.shore_still.1 == 0.0,
            "placed elsewhere, the shore it picked and gave up are not kept"
        );
        let (mut c, mut may) = (Bot::steady(6), false);
        c.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], 0, &mut may, &BOT);
        assert!(c.shore.is_none(), "picked a shore with the tick's planning spent");
        may = true;
        c.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], 1, &mut may, &BOT);
        assert!(c.shore.is_some() && !may, "a shore was picked without spending the tick's planning");
        b.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], 1, &mut true, &BOT);

        let ticks: std::collections::HashSet<u32> = (0..64).map(|s| Bot::steady(s).shore_phase).collect();
        assert!(ticks.len() > SHORE_AGAIN as usize / 2, "bots re-pick on only {} ticks of {SHORE_AGAIN}", ticks.len());
    }

    #[test]
    fn a_bot_far_out_past_the_swim_grid_swims_round_a_hull_to_the_steps() {
        use crate::movement::Bx;
        let hull = Bx { min: [-8.0, -3.0, -14.0], max: [8.0, 1.5, -12.0] };
        let (out, feet) = swim_out_for(150.0, &[0.0], &[hull], &[[0.0, 80.0]])[0];
        println!("swim out from 100 m: {out:?} s, feet {feet:.2?}");
        assert!(out.is_some(), "100 m out, still in the water after 150 s, feet at {feet:.2?}");
    }

    #[test]
    fn a_bot_in_the_water_facing_away_turns_to_swim_forwards() {
        use crate::input::packed;
        use crate::movement::float_at;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let w = quay(&[0.0], &[]);
        let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
        let m = Match { world: &w, seed: 7 };
        let mut me = player_spawn(2.0, 0.0, float_at(&w), 0.0, false);
        (me.mv.grounded, me.yaw) = (false, std::f64::consts::PI);
        let mut b = Bot::steady(5);
        let mut last = (0.0, 0.0);
        for tick in 0..(1.5 / TICK) as u32 {
            let input = b.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], tick, &mut true, &BOT);
            last = (input.forward, input.right);
            assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
        }
        assert!(
            last.0 > 0.8,
            "after 1.5 s still swimming backwards or sideways: forward {:.2}, right {:.2}",
            last.0,
            last.1
        );
    }

    #[test]
    fn a_bot_in_the_water_swims_round_a_hull_to_the_steps_behind_it() {
        use crate::movement::Bx;
        let hull = Bx { min: [-8.0, -3.0, -14.0], max: [8.0, 1.5, -12.0] };
        let from = [[0.0, -8.0], [-5.0, -11.4], [7.0, -10.0]];
        for (at, (out, feet)) in from.iter().zip(swim_out(&[0.0], &[hull], &from)) {
            println!("swim out round a hull from {at:?}: {out:?} s, feet {feet:.2?}");
            assert!(out.is_some(), "from {at:?} still in the water after twenty seconds, feet at {feet:.2?}");
        }
    }

    #[test]
    fn a_bot_beside_a_low_float_it_cannot_climb_swims_on_to_the_steps() {
        use crate::movement::Bx;
        for top in [0.1, 0.25] {
            let float = Bx { min: [6.0, -3.0, -10.0], max: [12.0, top, -4.0] };
            let (out, feet) = swim_out_for(90.0, &[0.0], &[float], &[[9.0, -2.0]])[0];
            println!("swim out past a float {top} m over the sea: {out:?} s, feet {feet:.2?}");
            assert!(
                out.is_some_and(|t| t < 30.0) && feet[1] > 0.9,
                "beside a float {top} m over the sea: out after {out:?} s, feet at {feet:.2?}"
            );
        }
    }

    fn beach() -> World {
        use crate::movement::Bx;
        let boxes = (0..90)
            .map(|k| Bx {
                min: [-20.0, -10.0, -0.5 * (k + 1) as f64],
                max: [20.0, -2.0 + 0.1 * k as f64, -0.5 * k as f64],
            })
            .collect();
        World { floor: -10.0, sea: Some(0.0), terrain: None, boxes, ..Default::default() }
    }

    fn beach_landing(foe: Option<[f64; 3]>) -> Vec<(bool, bool, Stance, &'static str, [f64; 3])> {
        use crate::input::packed;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let w = beach();
        let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
        let m = Match { world: &w, seed: 7 };
        let mut me = player_spawn(2.0, 0.0, float_at(&w), 10.0, false);
        me.mv.grounded = false;
        let them = foe.map(|at| {
            let mut p = player_spawn(1.0, at[0], at[1], at[2], false);
            p.mv.grounded = true;
            p
        });
        let mut b = Bot::steady(5);
        if let Some(p) = &them {
            (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
            b.seen[0] = Seen { notice: 1.0, known: true, at: [p.mv.x, p.mv.y, p.mv.z], age: 0.0, ..Seen::default() };
            (b.fresh, b.target, b.against) = (false, Some(0), Some(0));
        }
        let mut out = None;
        (0..(30.0 / TICK) as u32)
            .map(|tick| {
                let others: Vec<_> = them
                    .iter()
                    .map(|p| {
                        Some(Body { mv: &p.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 })
                    })
                    .chain([None])
                    .collect();
                if let (Some(p), Some(t)) = (&them, out) {
                    if tick > t && (tick - t).is_multiple_of(8) {
                        b.struck(eye_point(&p.mv, 0.0, &w), 0)
                    }
                }
                let input = b.think(&w, &nav, [0.0, -30.0], &me, others.len() - 1, &others, tick, &mut true, &BOT);
                assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
                let dry = me.mv.grounded && me.mv.y >= 0.0 && !swimming(&w, &me.mv);
                if dry && out.is_none() {
                    out = Some(tick)
                }
                (dry, b.shore.is_some(), input.stance, b.why, [me.mv.x, me.mv.y, me.mv.z])
            })
            .collect()
    }

    #[test]
    fn a_bot_out_of_the_water_on_a_gentle_beach_is_back_to_its_own_walking_within_a_second() {
        let ticks = beach_landing(None);
        let out = ticks.iter().position(|t| t.0).expect("never out of the water");
        let free = ticks.iter().skip(out).position(|t| !t.1).map(|k| out + k);
        println!(
            "out of the water at {:.2} s, {:.2?}; steered on to {:?} s, {:.2?}",
            out as f64 * TICK,
            ticks[out].4,
            free.map(|k| k as f64 * TICK),
            free.map(|k| ticks[k].4)
        );
        assert!(
            free.is_some_and(|k| (k - out) as f64 * TICK <= 1.0),
            "still steered {:?} ticks after it was out",
            free.map(|k| k - out)
        );
        assert!(ticks[out..].iter().all(|t| t.4[1] > -0.5), "back in the water after it got out");
    }

    #[test]
    fn a_bot_shot_at_as_it_lands_crouches_or_makes_for_cover() {
        let ticks = beach_landing(Some([4.0, 2.0, -20.0]));
        let out = ticks.iter().position(|t| t.0).expect("never out of the water");
        let fought = ticks
            .iter()
            .skip(out)
            .take((2.0 / TICK) as usize)
            .position(|t| !t.1 && (t.2 == Stance::Crouch || t.3.contains("hide") || t.3.contains("hidden")));
        println!(
            "out at {:.2} s; reasons over 2 s: {:?}",
            out as f64 * TICK,
            ticks[out..].iter().take((2.0 / TICK) as usize).step_by(8).map(|t| (t.1, t.2, t.3)).collect::<Vec<_>>()
        );
        assert!(fought.is_some(), "shot at for 2 s out of the water, it neither crouched nor made for cover");
    }

    fn sea_fight(
        seed: u32,
        me_at: ([f64; 3], bool),
        foes: &[([f64; 3], bool)],
    ) -> Vec<(Option<usize>, Stance, bool, f64, bool)> {
        use crate::input::packed;
        use crate::movement::Bx;
        use crate::nav::NAV;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let w = World {
            floor: -10.0,
            sea: Some(0.0),
            terrain: None,
            boxes: vec![
                Bx { min: [-3.0, -10.0, -3.0], max: [3.0, 0.5, 3.0] },
                Bx { min: [-13.0, -10.0, -18.0], max: [-7.0, 0.5, -12.0] },
            ],
            ..Default::default()
        };
        let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
        let m = Match { world: &w, seed: 7 };
        let mut bodies: Vec<_> = foes
            .iter()
            .enumerate()
            .map(|(i, &(at, grounded))| {
                let mut p = player_spawn(1.0 + i as f64, 0.0, at[1], at[2], false);
                (p.mv.x, p.mv.grounded) = (at[0], grounded);
                p
            })
            .collect();
        let mut me = player_spawn(9.0, me_at.0[0], me_at.0[1], me_at.0[2], false);
        me.mv.grounded = me_at.1;
        let mut b = Bot::steady(seed);
        let n = foes.len() + 1;
        (b.seen, b.foes) = (vec![Seen::default(); n], vec![NO_FOE; n]);
        for (i, p) in bodies.iter().enumerate() {
            b.seen[i] = Seen { notice: 1.0, known: true, at: [p.mv.x, p.mv.y, p.mv.z], age: 0.0, ..Seen::default() }
        }
        (b.fresh, b.target, b.against) = (false, Some(0), Some(0));
        (b.aim.yaw, b.aim.pitch) = toward(
            eye_point(&me.mv, 0.0, &w),
            [bodies[0].mv.x, bodies[0].mv.y + bodies[0].mv.eye * 0.72, bodies[0].mv.z],
        );
        let mut ticks = Vec::new();
        for tick in 0..128 {
            let others: Vec<_> = bodies
                .iter()
                .map(|p| {
                    Some(Body { mv: &p.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 })
                })
                .chain([None])
                .collect();
            let shots = me.life_shots;
            let input = b.think(&w, &nav, HOME, &me, n - 1, &others, tick, &mut true, &BOT);
            assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
            ticks.push((b.target, input.stance, me.life_shots > shots, me.mv.y, n > 2 && b.in_view(1)));
            for p in bodies.iter_mut() {
                player_step(
                    p,
                    &packed(&PlayerInput {
                        tick,
                        buttons: 0,
                        stance: Stance::Stand,
                        forward: 0.0,
                        right: 0.0,
                        yaw: 0.0,
                        pitch: 0.0,
                    }),
                    &m,
                    &mut PlayerTick::default(),
                );
            }
        }
        ticks
    }

    #[test]
    fn a_diver_the_water_shields_does_not_keep_a_bot_from_a_foe_it_can_shoot() {
        use crate::movement::float_at;
        let w = World { sea: Some(0.0), ..Default::default() };
        let diver = ([0.0, float_at(&w) - 2.0, -15.0], false);
        for seed in 1..=4 {
            let t = sea_fight(seed, ([0.0, 0.5, 0.0], true), &[diver, ([-10.0, 0.5, -15.0], true)]);
            let kept = t.windows(2).all(|p| !(p[0].4 && p[1].4) || p[1].0 == Some(1));
            assert!(
                t[..8].iter().any(|k| k.0 == Some(1)) && kept,
                "seed {seed}: (target, foe in view) {:?}",
                t.iter().map(|k| (k.0, k.4)).collect::<Vec<_>>()
            );
            assert!(t.iter().any(|k| k.2), "seed {seed}: it never fired at the foe in view");
            assert!(
                sea_fight(seed, ([0.0, 0.5, 0.0], true), &[diver]).iter().all(|k| k.0 == Some(0)),
                "seed {seed}: alone the diver is still watched"
            );
        }
    }

    #[test]
    fn a_bot_in_the_sea_never_dives() {
        use crate::movement::float_at;
        let w = World { sea: Some(0.0), ..Default::default() };
        for seed in 1..=8 {
            let t = sea_fight(seed, ([0.0, float_at(&w), -15.0], false), &[([0.0, 0.5, 0.0], true)]);
            assert!(
                t.iter().all(|k| k.1 == Stance::Stand && k.3 >= float_at(&w) - 0.01),
                "seed {seed}: {:?}",
                t.iter().map(|k| (k.1, k.3)).collect::<Vec<_>>()
            );
        }
    }

    #[test]
    fn a_bot_holds_fire_at_a_diver_the_water_would_spend_its_rounds_on_and_fires_at_a_swimmer_on_top() {
        for seed in 1..=4 {
            assert_eq!(duel_at_sea(seed, 2.0), (false, true), "seed {seed}: at a diver");
            assert_eq!(duel_at_sea(seed, 0.0), (true, true), "seed {seed}: at a swimmer on the surface");
        }
    }

    #[test]
    fn a_bot_fires_on_the_move_or_still_and_crouched_as_its_style_says() {
        for seed in 1..=5 {
            let fired = |st: Style| -> Vec<(f64, bool)> {
                duel_on_open_ground(seed, 18.0, Some(st), &[], 3.0)
                    .into_iter()
                    .filter(|t| t.0)
                    .map(|t| (t.1, t.2))
                    .collect()
            };
            let (run, crouch, stand) = (fired(Style::Run), fired(Style::Crouch), fired(Style::Stand));
            assert!(run.iter().any(|&(v, _)| v > 1.5), "seed {seed}: no shot on the move: {run:?}");
            assert!(
                !crouch.is_empty() && crouch.iter().all(|&(v, low)| v < BOT.settled && low),
                "seed {seed}: crouched shots {crouch:?}"
            );
            assert!(
                !stand.is_empty() && stand.iter().all(|&(v, low)| v < BOT.settled && !low),
                "seed {seed}: standing shots {stand:?}"
            );
        }
    }

    #[test]
    fn a_style_is_chosen_once_an_engagement_and_not_again_each_tick() {
        let mut used = Vec::new();
        for seed in 1..=40 {
            let ticks = duel_on_open_ground(seed, 18.0, None, &[], 3.0);
            assert!(ticks.iter().all(|t| t.3 == ticks[0].3), "seed {seed}: the style changed with no hit");
            if !used.contains(&ticks[0].3) {
                used.push(ticks[0].3)
            }
        }
        assert!(used.len() >= 3, "only {used:?} over 40 seeds");
    }

    #[test]
    fn a_bot_hit_while_stopped_standing_gets_down_or_moves_within_a_reaction() {
        for seed in 1..=12 {
            let ticks = duel_on_open_ground(seed, 18.0, Some(Style::Stand), &[2], 2.0);
            let react = 2 + (0.2 / TICK) as usize;
            assert!(
                ticks[..react].iter().all(|t| t.3 == Style::Stand && !t.2),
                "seed {seed}: reacted before a person could"
            );
            let by = 2 + (0.6 / TICK) as usize + 10;
            assert!(
                ticks[react..by].iter().any(|t| t.2 || t.1 > 1.0 || t.4 == Phase::Move || t.3 == Style::Run),
                "seed {seed}: stood still and up after the hit"
            );
        }
    }

    #[test]
    fn ways_aside_that_gained_nothing_are_let_go_once_the_view_turns_or_the_body_moves() {
        use crate::nav::NAV;
        let w = World { floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -10.0, 10.0, -10.0, 10.0, &NAV);
        let me = spawn(0.0, 0.0, 0.0);
        let spent = || {
            let mut b = Bot::steady(3);
            b.side = 1.0;
            let ways = (0..400)
                .take_while(|_| {
                    b.new_tick();
                    b.aside(&nav, &w, &me, 1.0, 0.0).is_some()
                })
                .count();
            assert!(ways < 400, "never ran out of ways");
            b
        };
        let turned = |deg: f64| {
            let y: f64 = deg.to_radians();
            let mut b = spent();
            b.new_tick();
            b.aside(&nav, &w, &me, y.cos(), y.sin())
        };
        assert_eq!(turned(0.0), None, "a way again at the same view");
        assert_eq!(turned(30.0), None, "a way again turned 30 degrees");
        assert!(turned(60.0).is_some(), "no way turned 60 degrees");
        assert!(turned(90.0).is_some(), "no way turned 90 degrees");
        let mut b = spent();
        b.new_tick();
        assert!(b.aside(&nav, &w, &spawn(1.2, 0.0, 0.0), 1.0, 0.0).is_some(), "no way 1.2 m on");
    }

    #[test]
    fn a_bot_moving_to_reload_takes_a_way_struck_off_for_hiding_its_target() {
        use crate::nav::NAV;
        let w = World { floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -10.0, 10.0, -10.0, 10.0, &NAV);
        let me = spawn(0.0, 0.0, 0.0);
        let way = |due: bool| {
            let mut b = Bot::steady(3);
            (b.side, b.phase, b.due, b.failed_from) = (1.0, Phase::Move, due, [0.0, 0.0, 1.0, 0.0]);
            b.failed = vec![([1.0, 0.0], true), ([-1.0, 0.0], true), ([0.0, -1.0], true), ([0.0, 1.0], false)];
            b.new_tick();
            b.aside(&nav, &w, &me, 1.0, 0.0)
        };
        assert_eq!(way(false), None, "a way struck off for hiding the target taken with no reload due");
        let (a, _) = way(true).expect("moving to reload with open ground about, it had no way to step");
        assert!(a >= 0.0, "it stepped back into the way that gained nothing");
    }

    #[test]
    fn a_step_aside_is_not_marked_failed_for_a_move_made_between_its_ticks() {
        use crate::nav::NAV;
        let w = World { floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -10.0, 10.0, -10.0, 10.0, &NAV);
        let mut b = Bot::steady(3);
        b.side = 1.0;
        let mut me = spawn(0.0, 0.0, 0.0);
        let mut way = None;
        for _ in 0..30 {
            b.new_tick();
            way = b.aside(&nav, &w, &me, 1.0, 0.0);
            let (a, r) = way.unwrap();
            (me.x, me.z) = (me.x + r * 0.05, me.z - a * 0.05);
        }
        b.new_tick();
        let (a, r) = way.unwrap();
        (me.x, me.z) = (me.x - r * 0.3, me.z + a * 0.3);
        b.new_tick();
        assert_eq!(b.aside(&nav, &w, &me, 1.0, 0.0), way, "the way under way was dropped");
        assert!(b.failed.is_empty(), "a way was marked as gaining nothing: {:?}", b.failed);
    }

    #[test]
    fn a_lane_one_place_wide_at_a_slant_to_the_view_is_stepped_along() {
        use crate::{movement::Bx, nav::NAV};
        let w = World {
            boxes: vec![
                Bx { min: [-6.0, 0.0, -3.0], max: [6.0, 2.5, -0.5] },
                Bx { min: [-6.0, 0.0, 1.0], max: [6.0, 2.5, 3.0] },
            ],
            floor: 0.0,
            terrain: None,
            ..Default::default()
        };
        let nav = Nav::build(&w, -10.0, 10.0, -10.0, 10.0, &NAV);
        let me = spawn(0.25, 0.0, 0.25);
        let (c, s) = (0.6, 0.8);
        let row = |z: f64| (-8..8).filter(|&i| nav.at(i as f64 * 0.5 + 0.25, 0.0, z).is_some()).count();
        assert!(
            row(0.75) == 0 && row(-0.25) == 0 && row(0.25) > 10,
            "the lane is not one place wide: {} {} {}",
            row(-0.25),
            row(0.25),
            row(0.75)
        );
        let mut b = Bot::steady(3);
        b.side = -1.0;
        b.new_tick();
        let (a, r) = b.aside(&nav, &w, &me, c, s).expect("no way along the lane");
        let (dx, dz) = (r * c - a * s, -r * s - a * c);
        assert!(dz.abs() < 0.1 * dx.abs(), "the way ({dx:.2}, {dz:.2}) is not along the lane");
        assert!(a <= 0.0, "the way leads toward the view: ahead {a:.2}");
    }

    fn walk_lane(end: Option<f64>, n: usize, free: impl Fn(f64) -> bool) -> (Bot, Vec<i8>, Vec<f64>) {
        use crate::{movement::Bx, nav::NAV};
        let mut boxes = vec![
            Bx { min: [-6.0, 0.0, -3.0], max: [6.0, 2.5, -0.5] },
            Bx { min: [-6.0, 0.0, 1.0], max: [6.0, 2.5, 3.0] },
        ];
        if let Some(x) = end {
            boxes.push(Bx { min: [x, 0.0, -0.5], max: [x + 1.0, 2.5, 1.0] })
        }
        let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -10.0, 10.0, -10.0, 10.0, &NAV);
        let (mut me, (c, s)) = (spawn(0.25, 0.0, 0.25), (0.6, 0.8));
        let (mut b, mut ways, mut xs) = (Bot::steady(3), Vec::new(), Vec::new());
        b.side = -1.0;
        for _ in 0..n {
            b.new_tick();
            let way = b.aside(&nav, &w, &me, c, s);
            let (dx, dz) = way.map_or((0.0, 0.0), |(a, r)| (r * c - a * s, -r * s - a * c));
            ways.push(if dx > 0.01 {
                1
            } else if dx < -0.01 {
                -1
            } else {
                0
            });
            if free(me.x + 0.06 * dx) {
                (me.x, me.z) = (me.x + 0.06 * dx, me.z + 0.06 * dz)
            }
            xs.push(me.x);
        }
        (b, ways, xs)
    }

    #[test]
    fn out_of_a_slanted_lane_onto_open_ground_the_lane_step_is_dropped() {
        use crate::{movement::Bx, nav::NAV};
        let w = World {
            boxes: vec![
                Bx { min: [-6.0, 0.0, -3.0], max: [6.0, 2.5, -0.5] },
                Bx { min: [-6.0, 0.0, 1.0], max: [6.0, 2.5, 3.0] },
            ],
            floor: 0.0,
            terrain: None,
            ..Default::default()
        };
        let nav = Nav::build(&w, -12.0, 12.0, -12.0, 12.0, &NAV);
        let (mut me, (c, s)) = (spawn(4.75, 0.0, 0.25), (0.6, 0.8));
        let mut b = Bot::steady(3);
        b.side = -1.0;
        let (mut out, mut swapped) = (Vec::new(), Vec::new());
        for _ in 0..120 {
            b.new_tick();
            if me.x > 8.0 {
                b.side = 1.0
            }
            let Some((a, r)) = b.aside(&nav, &w, &me, c, s) else {
                break;
            };
            if me.x > 8.0 {
                swapped.push((a, r))
            } else if me.x > 7.2 {
                out.push((a, r, b.way_lane))
            }
            let (dx, dz) = (r * c - a * s, -r * s - a * c);
            (me.x, me.z) = (me.x + 0.06 * dx, me.z + 0.06 * dz);
        }
        assert!(
            !out.is_empty() && out.iter().all(|&(_, r, lane)| !lane && (r == 0.0 || r.abs() == 1.0)),
            "still on the lane step in the open: {:?}",
            &out[..out.len().min(8)]
        );
        assert!(
            swapped.len() > 2 && swapped[1..].iter().all(|&(a, r)| (a, r) == (0.0, 1.0) || (a, r) == (-1.0, 0.0)),
            "kept the old side in the open: {:?}",
            &swapped[..swapped.len().min(8)]
        );
    }

    #[test]
    fn a_lane_step_follows_the_lane_as_the_view_turns() {
        use crate::{movement::Bx, nav::NAV};
        let w = World {
            boxes: vec![
                Bx { min: [-6.0, 0.0, -3.0], max: [6.0, 2.5, -0.5] },
                Bx { min: [-6.0, 0.0, 1.0], max: [6.0, 2.5, 3.0] },
            ],
            floor: 0.0,
            terrain: None,
            ..Default::default()
        };
        let nav = Nav::build(&w, -10.0, 10.0, -10.0, 10.0, &NAV);
        for blocked in [false, true] {
            let (mut me, mut b, mut yaw) = (spawn(0.25, 0.0, 0.25), Bot::steady(3), 0.8f64.atan2(0.6));
            b.side = -1.0;
            for _ in 0..40 {
                b.new_tick();
                yaw += 0.3f64.to_radians();
                let (c, s) = (yaw.cos(), yaw.sin());
                let Some((a, r)) = b.aside(&nav, &w, &me, c, s) else {
                    break;
                };
                let (dx, dz) = (r * c - a * s, -r * s - a * c);
                assert!(
                    !b.way_lane || dz.abs() < 0.1 * dx.abs(),
                    "the lane step ({dx:.2}, {dz:.2}) leaves the lane's line"
                );
                if !blocked || me.x + 0.06 * dx < 0.6 {
                    (me.x, me.z) = (me.x + 0.06 * dx, me.z + 0.06 * dz)
                }
            }
            assert!(!blocked || !b.failed.is_empty(), "a turning view kept the blocked lane step's clock from running");
        }
    }

    #[test]
    fn at_the_dead_end_of_a_slanted_lane_it_stops_rather_than_rocking() {
        let (_, ways, xs) = walk_lane(Some(1.5), 160, |_| true);
        let turns = ways.windows(2).filter(|p| p[0] != 0 && p[1] != 0 && p[0] != p[1]).count();
        let last = &xs[80..];
        let span = last.iter().fold(f64::MIN, |a, &b| a.max(b)) - last.iter().fold(f64::MAX, |a, &b| a.min(b));
        assert!(
            turns <= 1 && span < 0.07,
            "rocked: {turns} turns, the last 80 ticks over {span:.2} m; ways {:?}",
            &ways[..40]
        );
        assert!(ways[80..].iter().all(|&w| w == 0), "still stepping at the dead end: {:?}", &ways[80..120]);
    }

    #[test]
    fn a_lane_step_into_a_wall_the_grid_misses_is_marked_failed() {
        let (b, ways, _) = walk_lane(None, 40, |x| x < 0.6);
        assert!(!b.failed.is_empty(), "the blocked lane step was never marked failed: {:?}", &ways);
        assert!(b.way_for < 0.25 || ways[ways.len() - 1] != 1, "still pushing at the wall");
    }

    #[test]
    fn reloading_in_a_slanted_lane_with_cover_past_its_end_a_bot_walks_to_cover() {
        use crate::movement::Bx;
        let lane = vec![
            Bx { min: [9.0, 0.0, -3.0], max: [21.0, 1.0, -0.5] },
            Bx { min: [9.0, 0.0, 1.0], max: [21.0, 1.0, 3.0] },
            Bx { min: [21.0, 0.0, -3.0], max: [24.0, 2.5, -0.5] },
        ];
        let (phase, why, out) = on_ground(lane, false, |b, me| {
            (me.mv.x, me.mv.z, me.gun.ammo) = (19.25, 0.25, 3.0);
            (b.phase, b.phase_for, b.cover, b.engaged, b.side) = (Phase::Move, 1.0, None, true, 1.0);
            (b.aim.yaw, b.aim.pitch) = toward([19.25, Stance::Stand.eye(), 0.25], [0.0, Stance::Stand.eye(), -20.0]);
        });
        println!("LANE: {phase:?} {why} forward {} right {}", out.forward, out.right);
        assert_eq!(why, "view:walk-hide", "stepped along the lane in the enemy's view instead of walking to cover");
    }

    #[allow(clippy::too_many_arguments)]
    fn one_tick(
        w: &World,
        nav: &Nav,
        at: [f64; 3],
        far: f64,
        ammo: f64,
        ending: bool,
        phase: Phase,
        phase_for: f64,
        seed: u32,
    ) -> Bot {
        ticks_until(w, nav, at, far, ammo, ending, phase, phase_for, seed, 1, |_| true)
    }

    #[allow(clippy::too_many_arguments)]
    fn ticks_until(
        w: &World,
        nav: &Nav,
        at: [f64; 3],
        far: f64,
        ammo: f64,
        ending: bool,
        phase: Phase,
        phase_for: f64,
        seed: u32,
        n: u32,
        stop: impl Fn(&Bot) -> bool,
    ) -> Bot {
        ticks_set(w, nav, at, far, ammo, ending, phase, phase_for, seed, n, |_, _| {}, |b, _| stop(b))
    }

    #[allow(clippy::too_many_arguments)]
    fn ticks_set(
        w: &World,
        nav: &Nav,
        at: [f64; 3],
        far: f64,
        ammo: f64,
        ending: bool,
        phase: Phase,
        phase_for: f64,
        seed: u32,
        n: u32,
        set: impl Fn(&mut Bot, &mut Player),
        stop: impl Fn(&Bot, &mut Player) -> bool,
    ) -> Bot {
        use crate::player::player_spawn;
        let body = |id: f64, at: [f64; 3]| player_spawn(id, at[0], at[1], at[2], false);
        let (foe, mut me) = (body(1.0, [at[0], at[1], at[2] - far]), body(2.0, at));
        (me.gun.ammo, me.ads) = (ammo, 1.0);
        if ending {
            me.gun.reloading = TICK
        }
        let others =
            [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }), None];
        let mut b = Bot::steady(seed);
        (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
        b.seen[0] = Seen { notice: 1.0, known: true, at: [foe.mv.x, foe.mv.y, foe.mv.z], age: 0.0, ..Seen::default() };
        (b.fresh, b.target, b.against, b.engaged, b.phase, b.phase_for, b.left, b.bursts) =
            (false, Some(0), Some(0), true, phase, phase_for, 1, 1);
        (b.aim.yaw, b.aim.pitch) =
            toward(eye_point(&me.mv, 0.0, w), [foe.mv.x, foe.mv.y + foe.mv.eye * 0.72, foe.mv.z]);
        set(&mut b, &mut me);
        for tick in 1..=n {
            b.think(w, nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
            if stop(&b, &mut me) {
                break;
            }
        }
        b
    }

    #[test]
    fn a_bot_of_the_middle_character_plays_the_shared_rules() {
        assert_eq!(Character::MIDDLE.rules(&BOT), BOT);
    }

    fn crate_aside() -> World {
        World {
            boxes: vec![crate::movement::Bx { min: [1.0, 0.0, -2.5], max: [2.5, 2.5, -1.0] }],
            floor: 0.0,
            terrain: None,
            ..Default::default()
        }
    }

    #[test]
    fn a_defensive_bot_hurt_ends_its_series_after_one_burst() {
        use crate::nav::NAV;
        let w = crate_aside();
        let nav = Nav::build(&w, -10.0, 10.0, -30.0, 10.0, &NAV);
        let after = |defence: f64, health: f64| {
            ticks_set(
                &w,
                &nav,
                [0.0, 0.0, 0.0],
                15.0,
                15.0,
                false,
                Phase::Burst,
                TICK / 2.0,
                7,
                1,
                |b, me| {
                    (b.character, b.bursts) = (Character { aggression: 0.5, defence }, 2);
                    me.health = health
                },
                |_, _| true,
            )
            .phase
        };
        let line = HURT * MAX_HEALTH;
        assert_eq!(after(1.0, line - 0.1), Phase::Move, "under its hurt share with cover in reach, it fired on");
        assert_eq!(after(1.0, line + 0.1), Phase::Pause, "over its hurt share, it ended the series");
        assert_eq!(after(0.5, 1.0), Phase::Pause, "a bot of middle defence ended its series hurt");
    }

    #[test]
    fn a_defensive_bot_hurt_in_the_pause_takes_cover_instead_of_the_next_burst() {
        use crate::nav::NAV;
        let w = crate_aside();
        let nav = Nav::build(&w, -10.0, 10.0, -30.0, 10.0, &NAV);
        let after = |hit: bool| {
            ticks_set(
                &w,
                &nav,
                [0.0, 0.0, 0.0],
                15.0,
                15.0,
                false,
                Phase::Pause,
                0.3,
                7,
                60,
                |b, _| b.character = Character { aggression: 0.5, defence: 1.0 },
                |b, me| {
                    if hit && b.phase_for < 0.15 {
                        me.health = 30.0
                    }
                    b.phase != Phase::Pause
                },
            )
            .phase
        };
        assert_eq!(after(false), Phase::Burst, "unhurt, it did not open the next burst");
        assert_eq!(after(true), Phase::Move, "hurt in the pause, it opened the next burst");
    }

    #[test]
    fn a_defensive_bot_hurt_with_nowhere_to_hide_fires_on() {
        use crate::nav::NAV;
        use std::cell::RefCell;
        let w = World { floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -10.0, 10.0, -50.0, 10.0, &NAV);
        let ch = Character { aggression: 0.5, defence: 1.0 };
        let most = ch.rules(&BOT).pause[1];
        for far in [40.0, 15.0] {
            for seed in 1..=8 {
                let seen = RefCell::new(Vec::new());
                let b = ticks_set(
                    &w,
                    &nav,
                    [0.0, 0.0, 0.0],
                    far,
                    15.0,
                    false,
                    Phase::Burst,
                    TICK / 2.0,
                    seed,
                    (most / TICK).ceil() as u32 + 2,
                    |b, me| {
                        (b.character, b.bursts) = (ch, 2);
                        me.health = 50.0
                    },
                    |b, _| {
                        seen.borrow_mut().push((b.phase, b.why));
                        seen.borrow().len() > 1 && b.phase == Phase::Burst
                    },
                );
                let seen = seen.into_inner();
                assert_eq!(
                    b.phase,
                    Phase::Burst,
                    "{far} m, seed {seed}: no next burst within its longest pause, {most} s: {seen:?}"
                );
                assert!(
                    seen.iter().all(|&(p, why)| p != Phase::Move && !why.contains("close")),
                    "{far} m, seed {seed}: it moved off or closed in: {seen:?}"
                );
            }
        }
    }

    #[test]
    fn a_hurt_bot_taking_cover_hides_and_does_not_fire_from_beside_it() {
        let (w, nav) = corner_lane();
        let (mut cases, mut bad) = (0, Vec::new());
        for i in 0..70 {
            for k in 0..24 {
                let at = [-3.5 + i as f64 * 0.1, 0.0, -3.9 + k as f64 * 0.1];
                let threat = eye_point(&spawn(at[0], 0.0, at[2] - 40.0), 0.0, &w);
                let mut b = Bot::steady(7);
                b.take_cover(&nav, &w, &spawn(at[0], 0.0, at[2]), threat, false, &BOT);
                if b.cover.is_none() || b.hide {
                    continue;
                }
                cases += 1;
                let hurt = ticks_set(
                    &w,
                    &nav,
                    at,
                    40.0,
                    15.0,
                    false,
                    Phase::Burst,
                    TICK / 2.0,
                    7,
                    1,
                    |b, me| {
                        (b.character, b.bursts) = (Character { aggression: 0.5, defence: 1.0 }, 2);
                        me.health = 20.0
                    },
                    |_, _| true,
                );
                if hurt.phase != Phase::Move || (hurt.cover.is_some() && !hurt.hide) {
                    bad.push(((at[0], at[2]), hurt.phase, hurt.cover, hurt.hide))
                }
            }
        }
        assert!(cases > 0, "no place where a bot between bursts fires from beside cover");
        assert!(
            bad.is_empty(),
            "of {cases} places, hurt it made for a spot to fire from (place, phase, cover, hid): {bad:?}"
        );
    }

    #[test]
    fn the_most_aggressive_bot_still_steps_aside_between_bursts() {
        use crate::nav::NAV;
        let w = World { floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -10.0, 10.0, -30.0, 10.0, &NAV);
        let steps = |aggression: f64| {
            (1..=32)
                .filter(|&seed| {
                    ticks_set(
                        &w,
                        &nav,
                        [0.0, 0.0, 0.0],
                        15.0,
                        15.0,
                        false,
                        Phase::Pause,
                        0.2,
                        seed,
                        1,
                        |b, _| (b.character, b.bursts, b.flip_in) = (Character { aggression, defence: 0.5 }, 1, 0.0),
                        |_, _| true,
                    )
                    .step_for
                        > 0.0
                })
                .count()
        };
        let (quick, middle) = (steps(1.0), steps(0.5));
        assert!(
            quick >= 8 && middle == 0,
            "of 32 seeds, {quick} of the most aggressive and {middle} of the middle stepped aside"
        );
    }

    #[test]
    fn a_burst_that_times_out_waiting_on_its_next_tap_is_not_followed_by_a_pause() {
        use crate::nav::NAV;
        use crate::player::player_spawn;
        let w = World { floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -10.0, 10.0, -40.0, 10.0, &NAV);
        let body = |id: f64, z: f64| player_spawn(id, 0.0, 0.0, z, false);
        let (foe, mut me) = (body(1.0, -30.0), body(2.0, 0.0));
        me.ads = 1.0;
        let others =
            [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }), None];
        for seed in [3, 7, 11, 13] {
            let mut b = Bot::steady(seed);
            (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
            b.seen[0] =
                Seen { notice: 1.0, known: true, at: [foe.mv.x, foe.mv.y, foe.mv.z], age: 0.0, ..Seen::default() };
            (b.fresh, b.target, b.against, b.engaged, b.phase, b.phase_for, b.left, b.bursts) =
                (false, Some(0), Some(0), true, Phase::Burst, TICK / 2.0, 1, 2);
            (b.since_shot, b.pull_in) = (1.0, 1.5 * TICK);
            (b.aim.yaw, b.aim.pitch) =
                toward(eye_point(&me.mv, 0.0, &w), [foe.mv.x, foe.mv.y + foe.mv.eye * 0.72, foe.mv.z]);
            for tick in 1..=2 {
                b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
            }
            assert_eq!(
                b.phase,
                Phase::Burst,
                "seed {seed}: paused {:.2} s more, {:.2} s after its last shot",
                b.phase_for,
                b.since_shot
            );
        }
    }

    fn mid_burst(seed: u32, phase_for: f64, pull_in: f64, ticks: u32) -> (Bot, Option<u32>) {
        use crate::nav::NAV;
        use crate::player::player_spawn;
        let w = World { floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -10.0, 10.0, -40.0, 10.0, &NAV);
        let body = |id: f64, z: f64| player_spawn(id, 0.0, 0.0, z, false);
        let (foe, mut me) = (body(1.0, -38.0), body(2.0, 0.0));
        me.ads = 1.0;
        let others =
            [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }), None];
        let mut b = Bot::steady(seed);
        (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
        b.seen[0] = Seen { notice: 1.0, known: true, at: [foe.mv.x, foe.mv.y, foe.mv.z], age: 0.0, ..Seen::default() };
        (b.fresh, b.target, b.against, b.engaged) = (false, Some(0), Some(0), true);
        (b.aim.yaw, b.aim.pitch) =
            toward(eye_point(&me.mv, 0.0, &w), [foe.mv.x, foe.mv.y + foe.mv.eye * 0.72, foe.mv.z]);
        for tick in 0..64 {
            b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
        }
        (b.phase, b.phase_for, b.left, b.bursts, b.since_shot, b.pull_in) =
            (Phase::Burst, phase_for, 2, 2, TICK, pull_in);
        let fired = (1..=ticks)
            .find(|&k| b.think(&w, &nav, HOME, &me, 1, &others, 63 + k, &mut true, &BOT).buttons & FIRE != 0);
        (b, fired)
    }

    #[test]
    fn a_burst_whose_next_pull_cannot_come_in_it_ends_at_once() {
        for seed in [3, 7, 11, 13] {
            let (b, fired) = mid_burst(seed, 0.3, 1.0, 1);
            assert!(
                b.phase != Phase::Burst && fired.is_none(),
                "seed {seed}: still in its burst ({:?}, {:.2} s left) or fired ({fired:?})",
                b.phase,
                b.phase_for
            );
        }
    }

    #[test]
    fn a_pull_due_on_the_last_tick_of_a_burst_still_fires() {
        for seed in [3, 7, 11, 13] {
            let (b, fired) = mid_burst(seed, 2.2 * TICK, 2.6 * TICK, 3);
            assert_eq!(fired, Some(3), "seed {seed}: pull on tick {fired:?}, then {:?} {}", b.phase, b.why);
        }
    }

    #[derive(Clone, Copy, PartialEq)]
    enum Second {
        No,
        Aside,
        Behind,
        Hits,
    }

    struct After {
        pulls: Vec<(f64, f64, f64, u32, bool, bool)>,
        steps: Vec<Feet>,
        kept: Option<Feet>,
        first: u32,
        outs: Vec<PlayerInput>,
    }

    fn pulls_after_kill(seed: u32, gun: &str, far: f64, second: Second, prep: impl FnOnce(&mut Bot)) -> After {
        use crate::nav::NAV;
        use crate::player::player_spawn;
        let wall = matches!(second, Second::Behind | Second::Hits)
            .then_some(crate::movement::Bx { min: [-6.0, 0.0, 2.0], max: [6.0, 3.0, 3.0] });
        let w = World { boxes: wall.into_iter().collect(), floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -20.0, 20.0, -30.0, 10.0, &NAV);
        let body = |id: f64, x: f64, z: f64| player_spawn(id, x, 0.0, z, false);
        let aside = second == Second::Aside;
        let (foes, mut me) = (
            [body(1.0, 0.0, -far), if aside { body(3.0, far * 0.58, -far) } else { body(3.0, 0.0, far) }],
            body(2.0, 0.0, 0.0),
        );
        me.ads = 1.0;
        let mut others: Vec<Option<Body>> = foes
            .iter()
            .take(1 + (second != Second::No) as usize)
            .map(|o| Some(Body { mv: &o.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }))
            .collect();
        others.push(None);
        let me_seat = others.len() - 1;
        let mut b = Bot::steady(seed);
        let mut first_buttons = 0;
        let first = (0..640).find(|&k| {
            first_buttons = b.think(&w, &nav, HOME, &me, me_seat, &others, k, &mut true, &BOT).buttons;
            first_buttons & FIRE != 0
        });
        let first = first.unwrap_or_else(|| panic!("{gun} seed {seed} at {far} m: never fired"));
        let dead = b.target.expect("a target when it fires");
        let point = |eye: [f64; 3], i: usize| {
            let o = &foes[i].mv;
            toward(eye, [o.x, o.y + o.eye * 0.72, o.z])
        };
        others[dead] = None;
        b.killed(dead);
        if wall.is_some() {
            others[1 - dead].as_mut().unwrap().shot = crate::weapons::SHOT_REACH
        }
        if b.side == 0.0 {
            b.side = 1.0
        }
        prep(&mut b);
        let kept = b.firing.map(|f| f.1.feet);
        if second == Second::Hits {
            let o = &foes[1 - dead].mv;
            b.struck([o.x, o.y + o.eye, o.z], 1 - dead)
        }
        let (mut pulls, mut steps, mut outs) = (Vec::new(), Vec::new(), Vec::new());
        for k in 0..256 {
            let out = b.think(&w, &nav, HOME, &me, me_seat, &others, first + 1 + k, &mut true, &BOT);
            outs.push(out);
            let eye = eye_point(&me.mv, out.yaw, &w);
            let (c, s) = (out.yaw.cos(), out.yaw.sin());
            (me.mv.x, me.mv.z) = (
                me.mv.x + (out.right * c - out.forward * s) * 4.0 * TICK,
                me.mv.z + (-out.right * s - out.forward * c) * 4.0 * TICK,
            );
            if out.buttons & FIRE == 0 {
                continue;
            }
            let mut view = Aim::default();
            (view.yaw, view.pitch) = (out.yaw, out.pitch);
            let off_other = if second != Second::No { off_by(&view, point(eye, 1 - dead)) } else { f64::INFINITY };
            pulls.push((
                k as f64 * TICK,
                off_by(&view, point(eye, dead)),
                off_other,
                out.buttons,
                second != Second::No && b.in_view(1 - dead),
                b.target.is_some(),
            ));
            steps.push(Feet::of(&out));
        }
        After { pulls, steps, kept, first: first_buttons, outs }
    }

    fn strafed(b: &mut Bot) {
        let s = b.side;
        if let Some((_, t)) = b.firing.as_mut() {
            t.feet = Feet::Strafe(s)
        }
    }

    #[test]
    fn a_bot_pulling_on_after_a_kill_pulls_only_at_the_dead_in_its_moment() {
        let most = AIM.react[1] * AIM.slow * 1.5;
        let mut on = 0;
        let gun = "warden";
        for seed in 0..60 {
            let far = [6.0, 9.0, 15.0][seed as usize % 3];
            for &(t, dead, _, _, seen, _) in &pulls_after_kill(seed, gun, far, Second::Behind, |_| {}).pulls {
                on += (t < most) as u32;
                assert!((t < most && dead < 0.1) || seen, "{gun} seed {seed} at {far} m: a pull {t:.3} s after the death, {dead:.3} rad off the dead, the other unseen");
            }
        }
        println!("{on} pulls at the dead with another behind");
        assert!(on > 0, "no pull at the dead: the case is not met");
    }

    #[test]
    fn a_bot_hit_as_its_target_dies_reacts_as_with_no_pull_to_make() {
        let mut hit = 0;
        let gun = "warden";
        for seed in 0..60 {
            let far = [6.0, 9.0, 15.0][seed as usize % 3];
            let (a, z) = (
                pulls_after_kill(seed, gun, far, Second::Hits, |_| {}),
                pulls_after_kill(seed, gun, far, Second::Hits, |b| b.firing = None),
            );
            hit += a.kept.is_some_and(|f| f != Feet::Other) as u32;
            let differs = a.outs.iter().zip(&z.outs).position(|(x, y)| x != y);
            assert!(differs.is_none(), "{gun} seed {seed} at {far} m: hit as its target died, it did otherwise than with no pull to make from tick {differs:?}");
        }
        assert!(hit > 10, "{hit} kills from a hold or a strafe as another hit it: the case is not met");
    }

    fn finishing(seed: u32, gun: &str, far: f64, b_seen: bool, a_hits: bool) -> (usize, usize, bool, Option<usize>) {
        use crate::nav::NAV;
        use crate::player::player_spawn;
        let wall = (!b_seen).then_some(crate::movement::Bx { min: [-6.0, 0.0, 2.0], max: [6.0, 3.0, 3.0] });
        let w = World { boxes: wall.into_iter().collect(), floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -20.0, 20.0, -30.0, 20.0, &NAV);
        let body = |id: f64, x: f64, z: f64| player_spawn(id, x, 0.0, z, false);
        let (a, sb, me) = (
            body(1.0, 0.0, -far),
            if b_seen { body(3.0, 9.0, -12.0) } else { body(3.0, 0.0, 15.0) },
            body(2.0, 0.0, 0.0),
        );
        let mut me = me;
        me.ads = 1.0;
        let mut others: Vec<Option<Body>> = [&a, &sb]
            .iter()
            .map(|o| Some(Body { mv: &o.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }))
            .collect();
        others.push(None);
        let mut b = Bot::steady(seed);
        let first =
            (0..640).find(|&k| b.think(&w, &nav, HOME, &me, 2, &others, k, &mut true, &BOT).buttons & FIRE != 0);
        if !b_seen {
            others[1].as_mut().unwrap().shot = crate::weapons::SHOT_REACH
        }
        let first = first.unwrap_or_else(|| {
            panic!(
                "{gun} seed {seed} at {far} m, B seen {b_seen}: never fired; target {:?}, why {}, phase {:?}",
                b.target, b.why, b.phase
            )
        });
        assert_eq!(b.target, Some(0), "{gun} seed {seed}: fired first at another than A");
        let point = |eye: [f64; 3], o: &crate::player::Player| toward(eye, [o.mv.x, o.mv.y + o.mv.eye * 0.72, o.mv.z]);
        let (mut on_a, mut pulls, mut kept, mut to_b) = (0, 0, true, None);
        for k in 0..(6.0 / TICK) as u32 {
            let gone = k >= (3.0 / TICK) as u32;
            if gone {
                others[0] = None
            }
            if k % 16 == 0 {
                b.struck([sb.mv.x, sb.mv.y + sb.mv.eye, sb.mv.z], 1)
            }
            if a_hits && !gone && k % 32 == 8 {
                b.struck([a.mv.x, a.mv.y + a.mv.eye, a.mv.z], 0)
            }
            let out = b.think(&w, &nav, HOME, &me, 2, &others, first + 1 + k, &mut true, &BOT);
            if gone {
                if to_b.is_none() && b.target == Some(1) {
                    to_b = Some(k as usize - (3.0 / TICK) as usize)
                }
                continue;
            }
            kept &= b.target == Some(0);
            if out.buttons & FIRE == 0 {
                continue;
            }
            let eye = eye_point(&me.mv, out.yaw, &w);
            let mut view = Aim::default();
            (view.yaw, view.pitch) = (out.yaw, out.pitch);
            pulls += 1;
            on_a += (off_by(&view, point(eye, &a)) < off_by(&view, point(eye, &sb))) as usize;
        }
        (on_a, pulls, kept, to_b)
    }

    #[test]
    fn a_bot_finishes_a_near_fight_before_turning_to_another_that_hits_it() {
        let mut fails = Vec::new();
        let gun = "warden";
        for seed in 0..24 {
            let far = [3.0, 5.0, 7.0][seed as usize % 3];
            for (b_seen, a_hits) in [(true, false), (false, false), (true, true), (false, true)] {
                let (on_a, pulls, kept, to_b) = finishing(seed, gun, far, b_seen, a_hits);
                if !kept || on_a < pulls || pulls < 4 || to_b.is_none_or(|t| t as f64 * TICK > 2.0) {
                    fails.push(format!("{gun} seed {seed} at {far} m, A hits {a_hits}, B {}: kept {kept}, {on_a} of {pulls} pulls on A, to B {to_b:?} ticks", if b_seen { "seen" } else { "unseen" }));
                }
            }
        }
        assert!(fails.is_empty(), "{} of 192 left A or never took B:\n{}", fails.len(), fails.join("\n"));
    }

    #[test]
    fn after_a_kill_a_bot_does_not_turn_its_view_into_a_near_wall() {
        use crate::input::packed;
        use crate::movement::Bx;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let layouts: [&[Bx]; 4] = [
            &[Bx { min: [1.0, 0.0, -3.0], max: [2.0, 3.0, 3.0] }],
            &[Bx { min: [-2.0, 0.0, -3.0], max: [-1.0, 3.0, 3.0] }],
            &[Bx { min: [-6.0, 0.0, 1.5], max: [6.0, 3.0, 2.5] }, Bx { min: [1.0, 0.0, -3.0], max: [2.0, 3.0, 2.5] }],
            &[
                Bx { min: [-1.5, 0.0, -2.0], max: [-0.8, 3.0, 4.0] },
                Bx { min: [0.8, 0.0, -2.0], max: [1.5, 3.0, 4.0] },
                Bx { min: [-1.5, 0.0, 3.0], max: [1.5, 3.0, 4.0] },
            ],
        ];
        let (mut bad, mut cases) = (Vec::new(), 0);
        for (l, boxes) in layouts.iter().enumerate() {
            let (w, nav) = open_ground(boxes.to_vec());
            let m = Match { world: &w, seed: 7 };
            for seed in 0..24u32 {
                let far = [6.0, 9.0, 15.0][seed as usize % 3];
                let foe = player_spawn(1.0, 0.0, 0.0, -far, false);
                let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
                me.mv.grounded = true;
                let mut b = Bot::steady(seed);
                let mut tick = 1;
                let mut alive = true;
                let mut near = f64::INFINITY;
                let mut after = 0;
                while tick < 1200 && after < (1.5 / TICK) as u32 {
                    let others = vec![
                        alive.then(|| Body {
                            mv: &foe.mv,
                            yaw: 0.0,
                            pitch: 0.0,
                            facing: 0.0,
                            gait: Default::default(),
                            shot: 0.0,
                        }),
                        None,
                    ];
                    let out = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
                    assert!(player_step(&mut me, &packed(&out), &m, &mut PlayerTick::default()));
                    tick += 1;
                    if alive {
                        if out.buttons & FIRE != 0 {
                            alive = false;
                            b.killed(0)
                        }
                        continue;
                    }
                    after += 1;
                    let eye = eye_point(&me.mv, out.yaw, &w);
                    let d = [-out.yaw.sin() * out.pitch.cos(), out.pitch.sin(), -out.yaw.cos() * out.pitch.cos()];
                    let to = [eye[0] + d[0] * 3.0, eye[1] + d[1] * 3.0, eye[2] + d[2] * 3.0];
                    if let Some((f, _, _)) = crate::ballistics::trace_world(&w, eye, to) {
                        near = near.min(f * 3.0)
                    }
                }
                if alive {
                    continue;
                }
                cases += 1;
                if near < 3.0 {
                    bad.push((l, seed, (near * 100.0).round() / 100.0))
                }
            }
        }
        println!("{cases} kills, {} into a near wall: {bad:?}", bad.len());
        assert!(cases > 60, "{cases} kills: the case is not met");
        assert!(bad.is_empty(), "(layout, seed, m to the wall the view met) after a kill: {bad:?}");
    }

    #[test]
    fn after_a_close_kill_before_a_wall_a_bot_holds_its_view_on_the_body() {
        use crate::input::packed;
        use crate::movement::Bx;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let (mut bad, mut cases) = (Vec::new(), 0);
        for far in [2.0, 3.0] {
            for back in [0.5, 1.0] {
                let (w, nav) =
                    open_ground(vec![Bx { min: [-4.0, 0.0, -far - back - 0.5], max: [4.0, 3.0, -far - back] }]);
                let m = Match { world: &w, seed: 7 };
                for seed in 0..12u32 {
                    let foe = player_spawn(1.0, 0.0, 0.0, -far, false);
                    let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
                    me.mv.grounded = true;
                    let mut b = Bot::steady(seed);
                    let (mut alive, mut after, mut worst) = (true, 0, 0.0_f64);
                    for tick in 1..1200 {
                        if after >= (2.0 / TICK) as u32 {
                            break;
                        }
                        let others = vec![
                            alive.then(|| Body {
                                mv: &foe.mv,
                                yaw: 0.0,
                                pitch: 0.0,
                                facing: 0.0,
                                gait: Default::default(),
                                shot: 0.0,
                            }),
                            None,
                        ];
                        let out = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
                        assert!(player_step(&mut me, &packed(&out), &m, &mut PlayerTick::default()));
                        if alive {
                            if out.buttons & FIRE != 0 {
                                alive = false;
                                b.killed(0)
                            }
                            continue;
                        }
                        after += 1;
                        let on = toward(
                            eye_point(&me.mv, out.yaw, &w),
                            [foe.mv.x, foe.mv.y + Stance::Stand.eye() * 0.72, foe.mv.z],
                        )
                        .0;
                        if after > 8 && (me.mv.x - foe.mv.x).hypot(me.mv.z - foe.mv.z) < OPEN_VIEW - 0.5 {
                            worst = worst.max(wrap_yaw(out.yaw - on).abs())
                        }
                    }
                    if alive {
                        continue;
                    }
                    cases += 1;
                    if worst > 0.35 {
                        bad.push((far, back, seed, (worst * 100.0).round() / 100.0))
                    }
                }
            }
        }
        assert!(cases > 36, "{cases} kills: the case is not met");
        assert!(bad.is_empty(), "(m off, wall m behind, seed, rad off the body at worst): {bad:?}");
    }

    #[test]
    fn a_bot_holds_its_view_only_on_a_kill_the_match_credits_to_it() {
        use crate::input::packed;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let (w, nav) = open_ground(Vec::new());
        let m = Match { world: &w, seed: 7 };
        for told in [None, Some(0.0), Some(0.65)] {
            for seed in 0..8u32 {
                let foe = player_spawn(1.0, 0.0, 0.0, -12.0, false);
                let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
                me.mv.grounded = true;
                let mut b = Bot::steady(seed);
                let (mut shot, mut held) = (None, false);
                for tick in 1..(4.0 / TICK) as u32 {
                    let since = shot.map(|t: u32| tick.saturating_sub(t) as f64 * TICK);
                    if let (Some(s), Some(t)) = (since, told) {
                        if (s - t).abs() < TICK / 2.0 {
                            b.killed(0)
                        }
                    }
                    let alive = since.is_none_or(|s| s < told.unwrap_or(0.0));
                    let others = vec![
                        alive.then(|| Body {
                            mv: &foe.mv,
                            yaw: 0.0,
                            pitch: 0.0,
                            facing: 0.0,
                            gait: Default::default(),
                            shot: 0.0,
                        }),
                        None,
                    ];
                    let out = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
                    assert!(player_step(&mut me, &packed(&out), &m, &mut PlayerTick::default()));
                    held |= b.holding_kill();
                    if shot.is_none() && out.buttons & FIRE != 0 {
                        shot = Some(tick + 1);
                        me.gun.ammo = 0.0
                    }
                }
                assert!(shot.is_some(), "seed {seed}: never fired");
                assert_eq!(held, told.is_some(), "seed {seed}, told {told:?}: held its view on the kill {held}");
            }
        }
    }

    #[test]
    fn a_bot_looking_over_a_kill_stands_then_climbs_and_swims_looking_ahead() {
        use crate::input::packed;
        use crate::movement::{float_at, Bx};
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let (w, nav) = open_ground(vec![Bx { min: [-30.0, 0.0, -3.4], max: [30.0, 1.0, -3.0] }]);
        let m = Match { world: &w, seed: 7 };
        let rules = BotRules { roam: 0.0, ..BOT };
        let look = (AFTER_KILL / TICK) as u32;
        let over = |seed: u32, hold: bool| {
            let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
            me.mv.grounded = true;
            let mut b = Bot::steady(seed);
            let end = if hold { look } else { 0 };
            let mut from = None;
            (0..end + (10.0 / TICK) as u32).any(|tick| {
                if hold && tick == 1 {
                    b.kill_view = Some(([0.0, 0.0, 8.0], AFTER_KILL))
                }
                let out = b.think(&w, &nav, [0.0, -12.0], &me, 0, &[None], tick, &mut true, &rules);
                let looking = tick >= 1 && tick < end;
                if looking {
                    assert!(
                        out.forward == 0.0 && out.right == 0.0 && b.why == "kill:look",
                        "seed {seed}: a step on tick {tick} of the look, why {}",
                        b.why
                    )
                }
                assert!(player_step(&mut me, &packed(&out), &m, &mut PlayerTick::default()));
                if looking {
                    let f: [f64; 2] = *from.get_or_insert([me.mv.x, me.mv.z]);
                    assert!(
                        (me.mv.x - f[0]).hypot(me.mv.z - f[1]) < 0.1,
                        "seed {seed}: walked on tick {tick} of the look"
                    )
                }
                me.mv.z < -4.0
            })
        };
        let (free, held): (Vec<bool>, Vec<bool>) = (0..8).map(|seed| (over(seed, false), over(seed, true))).unzip();
        assert!(free.iter().filter(|&&o| o).count() >= 6, "with no kill held it does not climb the wall: {free:?}");
        assert_eq!(held, free, "holding a kill, the climbs made differ from those with none");
        let w = quay(&[0.0], &[]);
        let nav = Nav::build(&w, -30.0, 30.0, -45.0, 30.0, &NAV);
        let m = Match { world: &w, seed: 7 };
        let mut me = player_spawn(2.0, 0.0, float_at(&w), 0.0, false);
        (me.mv.grounded, me.yaw) = (false, std::f64::consts::PI);
        let mut b = Bot::steady(5);
        let mut last = (0.0, 0.0);
        for tick in 0..(1.5 / TICK) as u32 {
            b.kill_view = Some(([0.0, 0.0, 8.0], AFTER_KILL));
            let input = b.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], tick, &mut true, &BOT);
            last = (input.forward, input.right);
            assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
        }
        assert!(
            last.0 > 0.8,
            "holding a kill behind, after 1.5 s it swims backwards or sideways: forward {:.2}, right {:.2}",
            last.0,
            last.1
        );
    }

    #[test]
    fn a_bot_s_hold_on_a_kill_ends_in_its_time_through_a_pull_on() {
        use crate::input::packed;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let (w, nav) = open_ground(Vec::new());
        let m = Match { world: &w, seed: 7 };
        let rules = BotRules { roam: 0.0, ..BOT };
        for seed in 0..4 {
            let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
            me.mv.grounded = true;
            let mut b = Bot::steady(seed);
            let (mut pulled, mut yaw) = (0, 0.0);
            for tick in 0..(4.5 / TICK) as u32 {
                if tick == 1 {
                    b.kill_view = Some(([0.0, 0.0, 8.0], AFTER_KILL));
                    b.trail = Some(Trail {
                        edge: false,
                        left: 0.5,
                        at: [0.0, 1.5, 8.0],
                        who: 1,
                        shots: 99,
                        far: 8.0,
                        feet: Feet::Hold,
                        stance: Stance::Stand,
                        keep: 0,
                    });
                }
                let out = b.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], tick, &mut true, &rules);
                if b.why == "view:pull-on" {
                    pulled += 1
                }
                let since = tick as f64 * TICK;
                if since > AFTER_KILL + 2.0 * TICK {
                    assert!(!b.holding_kill(), "seed {seed}: still holds the kill {since:.2} s on")
                }
                yaw = out.yaw;
                assert!(player_step(&mut me, &packed(&out), &m, &mut PlayerTick::default()));
            }
            assert!(pulled > 0, "seed {seed}: never pulled on");
            assert!(
                wrap_yaw(yaw).abs() < 0.5,
                "seed {seed}: after the hold its view is at {yaw:.2}, not the way it walks home"
            );
        }
    }

    #[test]
    fn a_bot_holding_a_kill_gives_it_up_for_any_swim() {
        use crate::input::packed;
        use crate::movement::float_at;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let w = World { floor: -10.0, sea: Some(0.0), terrain: None, boxes: Vec::new(), ..Default::default() };
        let nav = Nav::build(&w, -10.0, 10.0, -10.0, 10.0, &NAV);
        let m = Match { world: &w, seed: 7 };
        let run = |hold: bool| {
            let mut me = player_spawn(2.0, 0.0, float_at(&w), 0.0, false);
            me.mv.grounded = false;
            let mut b = Bot::steady(3);
            (0..(1.0 / TICK) as u32)
                .map(|tick| {
                    if hold && tick > 0 {
                        b.kill_view = Some(([0.0, float_at(&w), 8.0], AFTER_KILL))
                    }
                    let out = b.think(&w, &nav, [0.0, -40.0], &me, 0, &[None], tick, &mut true, &BOT);
                    assert!(
                        b.shore.is_none() && crate::movement::swimming(&w, &me.mv),
                        "the case: afloat with no shore found"
                    );
                    assert!(player_step(&mut me, &packed(&out), &m, &mut PlayerTick::default()));
                    (out.yaw, out.pitch)
                })
                .collect::<Vec<_>>()
        };
        assert_eq!(run(true), run(false), "afloat with no shore found, holding a kill turns its view");
    }

    #[test]
    fn a_bot_looking_over_a_kill_beyond_a_fence_does_not_wobble() {
        use crate::input::packed;
        use crate::movement::Bx;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let posts: Vec<Bx> = (-12..=12)
            .map(|k| {
                let x = k as f64 * 1.2;
                Bx { min: [x - 0.15, 0.0, -3.15], max: [x + 0.15, 3.0, -2.85] }
            })
            .collect();
        let (w, nav) = open_ground(posts);
        let m = Match { world: &w, seed: 7 };
        let flips = |ys: &[f64]| {
            let (mut dir, mut ext, mut n) = (0.0_f64, ys[0], 0);
            for &y in ys {
                let d = wrap_yaw(y - ext);
                if d * dir > 0.0 {
                    ext = y
                } else if d.abs() > 0.02 {
                    (n, dir, ext) = (n + (dir != 0.0) as u32, d.signum(), y)
                }
            }
            n
        };
        let mut kept = None;
        let ys: Vec<f64> = (0..=120)
            .map(|k| {
                let eye = [k as f64 * 0.03, 1.5, 0.0];
                let y = open_yaw(&w, eye, toward(eye, [-6.0, KILL_LOW, -9.0]).0, kept);
                kept = Some(y);
                y
            })
            .collect();
        println!("the open way along the fence reverses {} times", flips(&ys));
        assert!(flips(&ys) <= 1, "the open way chosen as the eye passes the posts reverses {} times", flips(&ys));
        let mut bad = Vec::new();
        for seed in 0..8u32 {
            for off in [0.0, 0.3, 0.6, 0.9] {
                let mut me = player_spawn(2.0, off, 0.0, 0.0, false);
                (me.mv.grounded, me.mv.vx) = (true, crate::movement::JOG);
                let mut b = Bot::steady(seed);
                let mut ys = Vec::new();
                for tick in 0..=(2.2 / TICK) as u32 {
                    if tick == 1 {
                        b.kill_view = Some(([off + 1.0, 0.0, -9.0], AFTER_KILL))
                    }
                    let out = b.think(&w, &nav, HOME, &me, 0, &[None], tick, &mut true, &BOT);
                    if tick == 0 {
                        continue;
                    }
                    assert!(player_step(&mut me, &packed(&out), &m, &mut PlayerTick::default()));
                    ys.push(out.yaw);
                }
                assert!(b.holding_kill(), "the case: seed {seed} off {off} still looking at 2.2 s");
                if flips(&ys) > 1 {
                    bad.push((seed, off, flips(&ys)))
                }
            }
        }
        assert!(bad.is_empty(), "(seed, m off, reversals of the view in 2.2 s): {bad:?}");
    }

    #[test]
    fn a_bot_holding_a_close_kill_looks_down_at_the_body_on_the_ground() {
        use crate::input::packed;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let (w, nav) = open_ground(Vec::new());
        let m = Match { world: &w, seed: 7 };
        let rules = BotRules { roam: 0.0, ..BOT };
        let kill = [0.0, 0.0, -2.0];
        for seed in 0..4 {
            let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
            me.mv.grounded = true;
            let mut b = Bot::steady(seed);
            let mut out = None;
            for tick in 0..(1.5 / TICK) as u32 {
                if tick == 1 {
                    b.kill_view = Some((kill, AFTER_KILL))
                }
                let o = b.think(&w, &nav, HOME, &me, 0, &[None], tick, &mut true, &rules);
                assert!(player_step(&mut me, &packed(&o), &m, &mut PlayerTick::default()));
                out = Some(o);
            }
            let out = out.unwrap();
            assert!(b.holding_kill(), "seed {seed}: the case: still holding the kill");
            let eye = eye_point(&me.mv, out.yaw, &w);
            let (down, chest) = (
                toward(eye, [kill[0], KILL_LOW, kill[2]]).1,
                toward(eye, [kill[0], Stance::Stand.eye() * 0.72, kill[2]]).1,
            );
            assert!((out.pitch - down).abs() < 0.1, "seed {seed}: its view's pitch {:.2}, the body on the ground at {down:.2}, a standing chest at {chest:.2}", out.pitch);
        }
    }

    #[test]
    fn a_hit_a_heard_enemy_or_a_seen_one_ends_a_bot_s_hold_on_a_kill() {
        use crate::input::packed;
        use crate::movement::JOG;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let (w, nav) = open_ground(Vec::new());
        let m = Match { world: &w, seed: 7 };
        let rules = BotRules { roam: 0.0, ..BOT };
        let ends = |seed: u32, case: &str| {
            let mut foe = player_spawn(
                1.0,
                0.0,
                if case == "seen" { 2.0 } else { 0.0 },
                if case == "seen" { -14.0 } else { 6.0 },
                false,
            );
            (foe.mv.grounded, foe.mv.vx) = (true, if case == "heard" { JOG } else { 0.0 });
            let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
            me.mv.grounded = true;
            let mut b = Bot::steady(seed);
            (0..(2.0 / TICK) as u32).find_map(|tick| {
                if tick == 1 {
                    b.kill_view = Some(([0.0, 0.0, -8.0], AFTER_KILL))
                }
                if case == "hit" && tick == 2 {
                    b.struck([foe.mv.x, 1.5, foe.mv.z], 0)
                }
                let others = [
                    (case != "none").then(|| Body {
                        mv: &foe.mv,
                        yaw: 0.0,
                        pitch: 0.0,
                        facing: 0.0,
                        gait: Default::default(),
                        shot: 0.0,
                    }),
                    None,
                ];
                let out = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &rules);
                assert!(player_step(&mut me, &packed(&out), &m, &mut PlayerTick::default()));
                (tick > 0 && !b.holding_kill()).then(|| (tick - 1) as f64 * TICK)
            })
        };
        let mut bad = Vec::new();
        for (case, bar) in [("hit", 0.1), ("heard", 1.5), ("seen", 1.0)] {
            let got: Vec<Option<f64>> = (0..8).map(|seed| ends(seed, case)).collect();
            println!("{case}: the hold ends at {got:?}");
            if got.iter().any(|g| g.is_none_or(|g| g > bar)) {
                bad.push((case, got))
            }
        }
        let none: Vec<Option<f64>> = (0..4).map(|seed| ends(seed, "none")).collect();
        assert!(none.iter().all(Option::is_none), "with no danger the hold ended early: {none:?}");
        assert!(bad.is_empty(), "(danger, s into the hold it ended on each seed): {bad:?}");
    }

    fn turned_to_sound(seed: u32, sound: &str, far: f64) -> Option<f64> {
        use crate::movement::{JOG, WALK};
        use crate::player::player_spawn;
        let (w, nav) = open_ground(Vec::new());
        let mut foe = player_spawn(1.0, 0.0, 0.0, far, false);
        (foe.mv.grounded, foe.mv.vx) = (
            true,
            match sound {
                "jog" => JOG,
                "walk" => WALK,
                _ => 0.0,
            },
        );
        let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
        me.mv.grounded = true;
        let mut b = Bot::steady(seed);
        (0..(6.0 / TICK) as u32).find_map(|k| {
            let shot = if sound == "shot" && k == 0 { crate::weapons::SHOT_REACH } else { 0.0 };
            let others =
                [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot }), None];
            let out = b.think(&w, &nav, HOME, &me, 1, &others, k + 1, &mut false, &BOT);
            let eye = eye_point(&me.mv, out.yaw, &w);
            (wrap_yaw(toward(eye, [foe.mv.x, foe.mv.y + 1.2, foe.mv.z]).0 - out.yaw).abs() < 0.35)
                .then_some(k as f64 * TICK)
        })
    }

    #[test]
    fn a_sound_next_to_a_bot_is_turned_to_soon() {
        let mut bad = Vec::new();
        for (sound, mean_bar, bar) in [("jog", 0.9, 1.4), ("shot", 0.9, 1.4), ("walk", 2.1, 2.1)] {
            for far in [4.0, 7.0, 9.5, 15.0] {
                let times: Vec<Option<f64>> = (0..16).map(|seed| turned_to_sound(seed, sound, far)).collect();
                let got: Vec<f64> = times.iter().flatten().copied().collect();
                let mean = got.iter().sum::<f64>() / got.len().max(1) as f64;
                let worst = got.iter().copied().fold(0.0, f64::max);
                println!("{sound:6} {far:4} m: turned on {} of 16, mean {mean:.2} s, worst {worst:.2} s", got.len());
                if far < 10.0 && (got.len() < 16 || mean > mean_bar || worst > bar) {
                    bad.push((sound, far, got.len(), (worst * 100.0).round() / 100.0))
                }
            }
        }
        assert!(bad.is_empty(), "(sound, m, seeds turned of 16, worst s): {bad:?}");
    }

    fn pulling_on(
        others: &[Option<Body>],
        set: impl FnOnce(&mut Bot),
        hit: Option<usize>,
    ) -> (PlayerInput, bool, Option<usize>, Bot) {
        use crate::nav::NAV;
        use crate::player::player_spawn;
        let w = World { floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -20.0, 20.0, -30.0, 20.0, &NAV);
        let me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
        let mut b = Bot::steady(1);
        let none: Vec<Option<Body>> = vec![None; others.len()];
        for k in 0..8 {
            b.think(&w, &nav, HOME, &me, others.len() - 1, &none, k, &mut true, &BOT);
        }
        set(&mut b);
        b.trail = Some(Trail {
            edge: false,
            left: 1.0,
            at: [0.0, 1.2, -6.0],
            who: 0,
            shots: 4,
            far: 6.0,
            feet: Feet::Hold,
            stance: Stance::Stand,
            keep: 0,
        });
        b.pull_in = 0.0;
        if let Some(by) = hit {
            b.struck([0.0, 1.5, -6.0], by)
        }
        let out = b.think(&w, &nav, HOME, &me, others.len() - 1, others, 8, &mut true, &BOT);
        (out, b.trail.is_some(), b.target, b)
    }

    #[test]
    fn a_bot_hit_as_its_target_dies_or_while_pulling_on_pulls_no_more() {
        let mut cases = 0;
        let gun = "warden";
        for seed in 0..120 {
            let far = [6.0, 9.0, 15.0][seed as usize % 3];
            if pulls_after_kill(seed, gun, far, Second::No, |_| {}).pulls.is_empty() {
                continue;
            }
            cases += 1;
            let a = pulls_after_kill(seed, gun, far, Second::No, |b| {
                let t = b.target.unwrap();
                b.struck([0.0, 1.5, -far], t)
            });
            assert!(
                a.pulls.is_empty(),
                "{gun} seed {seed} at {far} m: hit by the dead's last round, {} pulls after",
                a.pulls.len()
            );
        }
        assert!(cases > 10, "{cases} kills followed by pulls: the case is not met");
        let others: Vec<Option<Body>> = vec![None, None];
        let (out, on, ..) = pulling_on(&others, |_| {}, None);
        assert!(on && out.buttons & FIRE != 0, "unhit, no pull on: on {on}");
        let (out, on, ..) = pulling_on(&others, |_| {}, Some(0));
        assert!(!on && out.buttons & FIRE == 0, "hit by the dead while pulling on, it pulled on");
    }

    #[test]
    fn a_press_lapses_once_its_shooter_is_seen_or_its_hits_are_old() {
        let pressing = |ages: (f64, f64), gone: f64| {
            let mut b = Bot::steady(5);
            b.seen.resize(2, Seen::default());
            b.foes.resize(2, NO_FOE);
            b.seen[1] = Seen { known: true, at: [0.0, 0.0, 12.0], age: gone, ..Default::default() };
            (b.foes[1].ages[0], b.foes[1].ages[1], b.foes[1].gone) = (ages.0, ages.1, gone);
            !b.pressing_eyes().is_empty()
        };
        assert!(pressing((0.1, 0.3), 5.0), "two fresh hits from a body unseen since: no press");
        assert!(
            pressing((PRESS_KEEP - 1.0, PRESS_KEEP - 0.8), PRESS_KEEP + 5.0),
            "unseen since, within PRESS_KEEP: no press"
        );
        assert!(!pressing((60.1, 60.3), 70.0), "two hits a minute ago still press");
        assert!(!pressing((3.1, 3.3), 1.0), "two hits from a body seen since still press");
        assert!(!pressing((0.1, 2.5), 5.0), "two hits further apart than SHOT_BY press");
    }

    fn pressed_from(b: &mut Bot, at: [f64; 3]) {
        b.seen.resize(2, Seen::default());
        b.foes.resize(2, NO_FOE);
        b.seen[1] = Seen { known: true, at, age: 1.0, ..Default::default() };
        (b.foes[1].ages[0], b.foes[1].ages[1]) = (0.1, 0.3);
    }

    fn hiding_picks(s: [f64; 2], p: [f64; 2], seen: usize, ticks: usize) -> Vec<Option<usize>> {
        threats(&[p, s], ticks, |k, b| {
            (b.phase, b.hide, b.due) = (Phase::Move, true, false);
            if k == 0 {
                show(b, 2, s, false)
            }
            if k % 60 == 1 || k % 60 == 2 {
                hit_by(b, 2, s)
            }
            if (10..10 + seen).contains(&k) {
                show(b, 1, p, true)
            } else if k >= 10 {
                show(b, 1, p, false)
            }
        })
    }

    #[test]
    fn hiding_from_a_flanker_a_bot_keeps_it_past_the_dwell_against_a_far_body_one_behind_or_a_glimpse() {
        let s = [0.0, 15.0];
        for (p, seen) in [([20.0, 96.0], 200), ([2.0, -6.0], 200), ([2.0, 6.0], 1)] {
            let picks = hiding_picks(s, p, seen, 200);
            assert!(
                picks[3..].iter().all(|&t| t == Some(2)),
                "body at {p:?} seen {seen} ticks took the target: {picks:?}"
            );
        }
    }

    #[test]
    fn hit_twice_from_behind_a_bot_keeps_the_shooter_when_a_far_quiet_body_comes_into_view() {
        let (a, s) = ([0.0, -60.0], [0.0, 15.0]);
        let picks = threats(&[a, s], 120, |k, b| {
            if k == 0 {
                show(b, 2, s, false)
            }
            if k == 1 || k == 2 {
                hit_by(b, 2, s)
            }
            if k >= 10 {
                show(b, 1, a, true)
            }
        });
        assert!(picks[3..].iter().all(|&p| p == Some(2)), "left the shooter for the quiet body: {picks:?}");
    }

    #[test]
    fn a_second_flanker_is_turned_to_while_the_first_is_noticed() {
        let (t, a, s) = ([0.0, -20.0], [15.0, 15.0], [-15.0, 15.0]);
        let picks = threats(&[t, a, s], 120, |k, b| {
            show(b, 1, t, true);
            if k == 0 {
                (show(b, 2, a, false), show(b, 3, s, false), b.force_notice(Some(true)));
            }
            if k == 1 {
                hit_by(b, 2, a)
            }
            if k == 10 || k == 20 {
                hit_by(b, 3, s)
            }
        });
        assert!(
            picks[20..=20 + (1.0 / TICK) as usize].contains(&Some(3)),
            "not turned to the second flanker within 1 s of its second hit: {picks:?}"
        );
    }

    #[test]
    fn a_targets_blink_hit_does_not_stop_a_flanker_being_noticed() {
        let (t, a) = ([0.0, -20.0], [15.0, 15.0]);
        let (mut drawn, mut before, mut after) = (0, 0, 0);
        threats(&[t, a], 40, |k, b| {
            show(b, 1, t, !(10..15).contains(&k));
            if k == 0 {
                (show(b, 2, a, false), b.force_notice(Some(true)));
            }
            if k == 1 {
                hit_by(b, 1, t)
            }
            if k == 12 {
                hit_by(b, 1, t)
            }
            if k == 30 {
                (drawn, before) = (b.reacts.unseen, b.reacts.noticed);
                hit_by(b, 2, a)
            }
            if k == 31 {
                after = b.reacts.noticed
            }
        });
        assert_eq!(drawn, 0, "the target's blink hit was drawn as a flanker's");
        assert_eq!(after, before + 1, "the flanker's hit after the blink was not noticed");
    }

    #[test]
    fn the_keep_down_holds_when_a_far_body_comes_into_view_to_the_side() {
        let w = World { boxes: vec![LOW_WALL], floor: 0.0, terrain: None, ..Default::default() };
        let (a, s) = ([98.0, 0.0], [0.0, -15.0]);
        let bodies = [None, Some(spawn(a[0], 0.0, a[1])), Some(spawn(s[0], 0.0, s[1]))];
        let (me, eye) = (spawn(0.0, 0.0, 0.0), [0.0, Stance::Stand.eye(), 0.0]);
        let mut b = Bot::steady(3);
        b.force_notice(Some(false));
        (b.seen, b.foes) = (vec![Seen::default(); 3], vec![NO_FOE; 3]);
        let ducked: Vec<bool> = (0..60)
            .map(|k| {
                if k == 0 {
                    show(&mut b, 2, s, false)
                }
                if k >= 10 {
                    show(&mut b, 1, a, true)
                }
                if k == 5 || k == 6 {
                    hit_by(&mut b, 2, s)
                }
                let others: Vec<Option<Body>> = bodies
                    .iter()
                    .map(|m| {
                        m.as_ref().map(|mv| Body {
                            mv,
                            yaw: 0.0,
                            pitch: 0.0,
                            facing: 0.0,
                            gait: Default::default(),
                            shot: 0.0,
                        })
                    })
                    .collect();
                b.target = b.threat(&w, &others, &me, &Default::default(), eye);
                b.ducks(&w, [0.0, 0.0, 0.0])
            })
            .collect();
        assert!(ducked[8], "the scene: not kept down after the hits");
        assert!(ducked[8..].iter().all(|&d| d), "the keep-down ended (ticks 8 on): {:?}", &ducked[8..]);
    }

    #[test]
    fn ambushed_with_hidden_ground_to_one_side_a_bot_steps_that_way() {
        let (w, nav) = open_ground(vec![crate::movement::Bx { min: [1.2, 0.0, 0.6], max: [1.6, 3.0, 4.0] }]);
        let me = spawn(0.0, 0.0, 0.0);
        let mut b = Bot::steady(5);
        (b.side, b.shooters) = (-1.0, vec![[-18.0, Stance::Stand.eye(), 0.0]]);
        assert!(b.meet_ambush(&nav, &w, &me, [18.0, Stance::Stand.eye(), 0.0], &BOT), "stood");
        assert!(b.cover.is_none() && b.off, "the scene: not a step aside (cover {:?})", b.cover);
        assert_eq!(b.side, 1.0, "stepped away from the hidden ground");
    }

    #[test]
    fn hiding_from_a_flanker_a_bot_takes_only_a_near_body_come_into_view_in_front_and_not_on_a_glimpse() {
        let s = [0.0, 15.0];
        let far = hiding_picks(s, [20.0, 96.0], 50, 60);
        assert!(far[3..40].iter().all(|&p| p == Some(2)), "a far quiet body took the target: {far:?}");
        let glimpse = hiding_picks(s, [2.0, 6.0], 1, 60);
        assert!(glimpse[3..].iter().all(|&p| p == Some(2)), "a one-tick sight took the target: {glimpse:?}");
        let near = hiding_picks(s, [2.0, 6.0], 50, 60);
        let to = near.iter().position(|&p| p == Some(1));
        assert!(
            to.is_some_and(|k| k <= 11 + (GLANCE / TICK).ceil() as usize),
            "a near body in front not taken in time: {near:?}"
        );
    }

    #[test]
    fn the_keep_down_holds_through_a_blink_of_the_body_in_front() {
        let w = World { boxes: vec![LOW_WALL], floor: 0.0, terrain: None, ..Default::default() };
        let (a, s) = ([0.0, 20.0], [0.0, -15.0]);
        let bodies = [None, Some(spawn(a[0], 0.0, a[1])), Some(spawn(s[0], 0.0, s[1]))];
        let (me, eye) = (spawn(0.0, 0.0, 0.0), [0.0, Stance::Stand.eye(), 0.0]);
        let mut b = Bot::steady(3);
        b.force_notice(Some(false));
        (b.seen, b.foes) = (vec![Seen::default(); 3], vec![NO_FOE; 3]);
        let ducked: Vec<bool> = (0..40)
            .map(|k| {
                show(&mut b, 1, a, !(20..22).contains(&k));
                if k == 0 {
                    show(&mut b, 2, s, false)
                }
                if k == 5 || k == 6 {
                    hit_by(&mut b, 2, s)
                }
                let others: Vec<Option<Body>> = bodies
                    .iter()
                    .map(|m| {
                        m.as_ref().map(|mv| Body {
                            mv,
                            yaw: 0.0,
                            pitch: 0.0,
                            facing: 0.0,
                            gait: Default::default(),
                            shot: 0.0,
                        })
                    })
                    .collect();
                b.target = b.threat(&w, &others, &me, &Default::default(), eye);
                b.ducks(&w, [0.0, 0.0, 0.0])
            })
            .collect();
        assert!(ducked[8], "the scene: not kept down after the hits");
        assert!(ducked[8..].iter().all(|&d| d), "the keep-down ended (ticks 8 on): {:?}", &ducked[8..]);
    }

    #[test]
    fn a_walk_home_or_away_is_never_held_for_a_body_that_presses_it() {
        let w = World { boxes: vec![LOW_WALL], floor: 0.0, terrain: None, ..Default::default() };
        let me = spawn(-1.5, 0.0, 0.0);
        let mut b = Bot::steady(5);
        pressed_from(&mut b, [0.0, 0.0, -15.0]);
        let out =
            PlayerInput { tick: 0, buttons: 0, stance: Stance::Stand, forward: 0.0, right: -1.0, yaw: 0.0, pitch: 0.0 };
        assert!(b.holds_move(&w, &me, &out), "the scene: a step out of the wall's shelter was not held");
        b.homeward = 1.0;
        assert!(!b.holds_move(&w, &me, &out), "a walk home was held");
        (b.homeward, b.flee) = (0.0, true);
        assert!(!b.holds_move(&w, &me, &out), "a walk away was held");
    }

    #[test]
    fn a_step_is_not_held_where_another_body_that_hit_it_sees_it() {
        let w = World { boxes: vec![LOW_WALL], floor: 0.0, terrain: None, ..Default::default() };
        let me = spawn(-1.5, 0.0, 0.0);
        let mut b = Bot::steady(5);
        pressed_from(&mut b, [0.0, 0.0, -15.0]);
        let out =
            PlayerInput { tick: 0, buttons: 0, stance: Stance::Stand, forward: 0.0, right: -1.0, yaw: 0.0, pitch: 0.0 };
        assert!(b.holds_move(&w, &me, &out), "the scene: a step out of the wall's shelter was not held");
        b.seen.resize(3, Seen::default());
        b.foes.resize(3, NO_FOE);
        b.seen[2] = Seen { known: true, at: [0.0, 0.0, 15.0], age: 1.0, ..Default::default() };
        b.foes[2].hit = 0.1;
        assert!(!b.presses(2), "the scene: the second body presses it");
        assert!(!b.holds_move(&w, &me, &out), "held where a body that hit it from out of view sees it");
    }

    #[test]
    fn a_standing_step_is_not_held_where_another_body_sees_it_standing() {
        let tall = crate::movement::Bx { max: [6.0, 3.0, -1.0], ..LOW_WALL };
        let low = crate::movement::Bx { min: [-2.0, 0.0, 1.0], max: [6.0, 1.4, 1.6] };
        let w = World { boxes: vec![tall, low], floor: 0.0, terrain: None, ..Default::default() };
        let me = spawn(-1.5, 0.0, 0.0);
        let mut b = Bot::steady(5);
        pressed_from(&mut b, [0.0, 0.0, -15.0]);
        b.seen.resize(3, Seen::default());
        b.foes.resize(3, NO_FOE);
        b.seen[2] = Seen { known: true, at: [0.0, 0.0, 15.0], age: 1.0, ..Default::default() };
        b.foes[2].hit = 0.1;
        let out =
            PlayerInput { tick: 0, buttons: 0, stance: Stance::Stand, forward: 0.0, right: -1.0, yaw: 0.0, pitch: 0.0 };
        let at = [me.x, me.y, me.z];
        assert!(
            !b.presses(2)
                && b.unseen_by_others(&w, at, None, Stance::Crouch)
                && !b.unseen_by_others(&w, at, None, Stance::Stand),
            "the scene: the second body presses it, or sees it crouched, or not standing"
        );
        assert!(!b.holds_move(&w, &me, &out), "held standing where a body that hit it from out of view sees it");
    }

    #[test]
    fn pressed_from_beyond_a_low_walls_end_a_bot_peeks_back_and_fires() {
        use crate::input::packed;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let (w, nav) = open_ground(vec![PEEK_WALL]);
        let foe = player_spawn(1.0, -1.0, 0.0, 20.0, false);
        let foe_eye = eye_point(&foe.mv, 0.0, &w);
        let m = Match { world: &w, seed: 7 };
        let (mut bad, mut quiet, mut late, mut delays) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());
        for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
            for seed in 1..=8 {
                let mut me = player_spawn(2.0, -0.3, 0.0, 0.0, false);
                (me.mv.grounded, me.mv.stance, me.mv.eye, me.yaw) =
                    (true, Stance::Crouch, Stance::Crouch.eye(), std::f64::consts::PI);
                let mut b = Bot { temper, ..Bot::steady(seed) };
                (b.seen, b.heard, b.place_in, b.foes) =
                    (vec![Seen::default(); 2], vec![Heard::default(); 2], vec![0.0; 2], vec![NO_FOE; 2]);
                b.seen[0] = Seen {
                    notice: 1.0,
                    known: true,
                    at: [foe.mv.x, foe.mv.y, foe.mv.z],
                    age: 3.0,
                    gone: 3.0,
                    ..Seen::default()
                };
                (b.foes[0].hit, b.foes[0].gone, b.foes[0].ages[0], b.foes[0].ages[1]) = (2.5, 3.0, 2.5, 2.7);
                (b.fresh, b.target, b.against) = (false, Some(0), Some(0));
                assert!(
                    b.presses(0) && hidden_at(&w, [me.mv.x, 0.0, me.mv.z], foe_eye, Stance::Crouch),
                    "the scene: not pressed, or not hidden crouched"
                );
                let (mut run, mut most, mut pulls, mut stance, mut sight, mut first) =
                    (0, 0, 0, me.mv.stance, None, None);
                for tick in 1..=(7.0 / TICK) as u32 {
                    let others = [
                        Some(Body {
                            mv: &foe.mv,
                            yaw: 0.0,
                            pitch: 0.0,
                            facing: 0.0,
                            gait: Default::default(),
                            shot: 0.0,
                        }),
                        None,
                    ];
                    let pressed = b.presses(0);
                    let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
                    if sight.is_none() && b.seen[0].gone == 0.0 {
                        sight = Some(tick)
                    }
                    let fired = input.buttons & FIRE != 0;
                    if fired && first.is_none() {
                        first = Some(tick)
                    }
                    assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
                    pulls += fired as u32;
                    run = if pressed && input.forward == 0.0 && input.right == 0.0 && !fired && me.mv.stance == stance {
                        run + 1
                    } else {
                        0
                    };
                    (most, stance) = (most.max(run), me.mv.stance);
                }
                if most as f64 * TICK > 1.35 {
                    bad.push((temper, seed, most, b.why))
                }
                if pulls == 0 {
                    quiet.push((temper, seed))
                }
                let delay = sight.zip(first).map(|(s, f)| f.saturating_sub(s) as f64 * TICK);
                delays.push((temper, seed, delay));
                if delay.is_none_or(|d| d > 0.25) {
                    late.push((temper, seed, delay))
                }
            }
        }
        eprintln!("first sight to first shot (temper, seed, s): {delays:?}");
        assert!(
            bad.is_empty(),
            "no step, no pull and no stance change over 1.35 s (temper, seed, ticks, why last): {bad:?}"
        );
        assert!(quiet.is_empty(), "never fired on the body that pressed it (temper, seed): {quiet:?}");
        assert!(
            late.len() <= 3 && late.iter().all(|l| l.2.is_some_and(|d| d <= 0.3)),
            "over 0.25 s from first sight to first shot on more than one seed, or over 0.3 s, or none: {late:?}"
        );
    }

    #[allow(clippy::too_many_arguments)]
    fn peek_run(
        w: &World,
        nav: &Nav,
        bodies: &[([f64; 3], Stance)],
        temper: Temper,
        seed: u32,
        secs: f64,
        set: impl FnOnce(&mut Bot, &mut crate::player::Player),
        mut each: impl FnMut(u32, &mut Bot, &crate::player::Player, &PlayerInput, &mut Vec<crate::player::Player>),
    ) -> Bot {
        use crate::input::packed;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let n = bodies.len();
        let mut foes: Vec<crate::player::Player> = bodies
            .iter()
            .map(|&(at, st)| {
                let mut p = player_spawn(1.0, at[0], at[1], at[2], false);
                (p.mv.grounded, p.mv.stance, p.mv.eye) = (true, st, st.eye());
                p
            })
            .collect();
        let m = Match { world: w, seed: 7 };
        let mut me = player_spawn(2.0, -0.3, 0.0, 0.0, false);
        (me.mv.grounded, me.mv.stance, me.mv.eye, me.yaw) =
            (true, Stance::Crouch, Stance::Crouch.eye(), std::f64::consts::PI);
        let mut b = Bot { temper, ..Bot::steady(seed) };
        (b.seen, b.heard, b.place_in, b.foes) =
            (vec![Seen::default(); n + 1], vec![Heard::default(); n + 1], vec![0.0; n + 1], vec![NO_FOE; n + 1]);
        b.seen[0] = Seen { notice: 1.0, known: true, at: bodies[0].0, age: 3.0, gone: 3.0, ..Seen::default() };
        (b.foes[0].hit, b.foes[0].gone, b.foes[0].ages[0], b.foes[0].ages[1]) = (2.5, 3.0, 2.5, 2.7);
        (b.fresh, b.target, b.against) = (false, Some(0), Some(0));
        set(&mut b, &mut me);
        for tick in 1..=(secs / TICK) as u32 {
            let others: Vec<Option<Body>> = (0..=n)
                .map(|i| {
                    foes.get(i).filter(|_| i < n).map(|p| Body {
                        mv: &p.mv,
                        yaw: 0.0,
                        pitch: 0.0,
                        facing: 0.0,
                        gait: Default::default(),
                        shot: 0.0,
                    })
                })
                .collect();
            let input = b.think(w, nav, HOME, &me, n, &others, tick, &mut true, &BOT);
            drop(others);
            assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
            each(tick, &mut b, &me, &input, &mut foes);
        }
        b
    }

    const PEEK_WALL: crate::movement::Bx =
        crate::movement::Bx { min: [-6.0, 0.0, 1.0], max: [0.8, Stance::Crouch.eye() + 0.25, 1.3] };

    #[test]
    fn a_new_press_by_a_body_whose_press_it_let_go_is_peeked_back_at() {
        let (w, nav) = open_ground(vec![PEEK_WALL]);
        let mut failed = Vec::new();
        for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
            for seed in 1..=8 {
                let (mut seen, mut peeks, mut hunts, mut fired) = (false, 0, 0, false);
                peek_run(
                    &w,
                    &nav,
                    &[([-1.0, 0.0, 20.0], Stance::Stand)],
                    temper,
                    seed,
                    4.0,
                    |b, _| b.peek_done = vec![(0, 3.0)],
                    |_, b, _, input, _| {
                        seen |= b.in_view(0);
                        if !seen && b.why.starts_with("out:peek") {
                            peeks += 1
                        }
                        if !seen && b.why == "out:hunt" {
                            hunts += 1
                        }
                        fired |= input.buttons & FIRE != 0;
                    },
                );
                if peeks < 20 || hunts > 0 || !fired {
                    failed.push((temper, seed, peeks, hunts, fired))
                }
            }
        }
        assert!(
            failed.is_empty(),
            "the new press not peeked back at (temper, seed, peek ticks, hunting ticks, fired): {failed:?}"
        );
    }

    #[test]
    fn peeking_back_at_a_far_crouched_body_a_bot_does_not_give_up_while_noticing_it() {
        let (w, nav) = open_ground(vec![PEEK_WALL]);
        let mut gave_up = Vec::new();
        for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
            for seed in 1..=8 {
                let mut noticed = false;
                peek_run(
                    &w,
                    &nav,
                    &[([-1.0, 0.0, 50.0], Stance::Crouch)],
                    temper,
                    seed,
                    4.0,
                    |_, _| {},
                    |_, b, _, _, _| {
                        noticed |= b.in_view(0);
                        if !noticed && !b.peek_done.is_empty() && !gave_up.contains(&(temper, seed)) {
                            gave_up.push((temper, seed))
                        }
                    },
                );
                if !noticed && !gave_up.contains(&(temper, seed)) {
                    gave_up.push((temper, seed))
                }
            }
        }
        assert!(
            gave_up.is_empty(),
            "let the press go before noticing the body, or never noticed it (temper, seed): {gave_up:?}"
        );
    }

    #[test]
    fn a_move_to_a_spot_ends_the_step_under_way() {
        let mut b = Bot::steady(1);
        b.step_for = 0.3;
        b.take_spot((None, false), None, &BOT);
        assert_eq!(b.step_for, 0.0);
    }

    #[test]
    fn an_automatics_burst_is_its_magazine_near_and_shorter_with_the_range() {
        assert_eq!(sizes(BOT.held - 0.1, 23.0), vec![23]);
        let (mid, far) = (sizes(BOT.held + 0.1, 30.0), sizes(BOT.long + 0.1, 30.0));
        assert!(mid[0] >= 6 && *far.last().unwrap() <= 4, "{mid:?} then {far:?}");
    }

    fn two_shooters(post: bool) -> (World, Nav) {
        use crate::movement::Bx;
        let mut boxes = vec![Bx { min: [-3.0, 0.0, 1.0], max: [0.2, 3.0, 1.3] }];
        if post {
            boxes.extend([
                Bx { min: [-0.4, 0.0, -1.3], max: [0.22, 1.4, -1.0] },
                Bx { min: [0.22, 0.0, -1.3], max: [0.75, 3.0, -1.0] },
            ])
        } else {
            boxes.push(Bx { min: [-0.3, 0.0, -1.3], max: [0.3, 3.0, -1.0] })
        }
        open_ground(boxes)
    }

    fn stood_in_seconds_view(post: bool, temper: Temper, seed: u32) -> (Vec<(u32, &'static str)>, bool) {
        let (w, nav) = two_shooters(post);
        let (second, mut shown, mut peeked) = ([0.0, Stance::Stand.eye(), -10.0], Vec::new(), false);
        peek_run(
            &w,
            &nav,
            &[([3.0, 0.0, 20.0], Stance::Stand), ([0.0, 0.0, -10.0], Stance::Stand)],
            temper,
            seed,
            3.0,
            |b, me| {
                (me.mv.x, b.aim.yaw) = (0.0, std::f64::consts::PI);
                b.seen[1] =
                    Seen { notice: 1.0, known: true, at: [0.0, 0.0, -10.0], age: 3.0, gone: 3.0, ..Seen::default() };
                (b.foes[1].hit, b.foes[1].gone, b.foes[1].ages[0]) = (3.0, 3.0, 3.0);
            },
            |tick, b, me, input, _| {
                let at = [me.mv.x, me.mv.y, me.mv.z];
                if input.stance == Stance::Stand && b.why.starts_with("out:peek") {
                    if !hidden_at(&w, at, second, Stance::Stand) {
                        shown.push((tick, b.why))
                    }
                }
                peeked |= b.why == "out:peek-step";
            },
        );
        (shown, peeked)
    }

    #[test]
    fn a_peek_step_stands_only_out_of_another_shooters_view() {
        let (w, _) = two_shooters(true);
        let second = [0.0, Stance::Stand.eye(), -10.0];
        assert!(
            !hidden_at(&w, [0.0, 0.0, 0.0], second, Stance::Stand)
                && hidden_at(&w, [0.0, 0.0, 0.0], second, Stance::Crouch)
                && hidden_at(&w, [0.5, 0.0, -0.07], second, Stance::Stand),
            "the scene: the second body does not see the start standing, or sees it crouched, or sees the end"
        );
        for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
            for seed in 1..=4 {
                let (shown, peeked) = stood_in_seconds_view(true, temper, seed);
                assert!(
                    shown.is_empty(),
                    "stood in the second body's view ({temper:?}, seed {seed}; tick, why): {shown:?}"
                );
                assert!(peeked, "the scene: no peek by a step ({temper:?}, seed {seed})");
            }
        }
    }

    #[test]
    fn a_bot_does_not_peek_into_another_shooters_line() {
        for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
            for seed in 1..=4 {
                let (shown, _) = stood_in_seconds_view(false, temper, seed);
                assert!(
                    shown.is_empty(),
                    "stood in the second body's view ({temper:?}, seed {seed}; tick, why): {shown:?}"
                );
            }
        }
    }

    #[test]
    fn with_no_spot_that_sees_the_threat_a_bot_lets_the_press_go_at_once() {
        let (w, nav) =
            open_ground(vec![PEEK_WALL, crate::movement::Bx { min: [-30.0, 0.0, 16.0], max: [-8.0, 4.0, 17.0] }]);
        for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
            for seed in 1..=4 {
                let mut aimed = Vec::new();
                let b = peek_run(
                    &w,
                    &nav,
                    &[([-20.0, 0.0, 20.0], Stance::Stand)],
                    temper,
                    seed,
                    0.5,
                    |_, _| {},
                    |tick, b, _, _, _| {
                        if b.why.starts_with("out:peek") {
                            aimed.push((tick, b.why))
                        }
                    },
                );
                assert!(
                    aimed.is_empty() && b.peek_done.iter().any(|p| p.0 == 0),
                    "turned to peek, or kept the press ({temper:?}, seed {seed}): {aimed:?}"
                );
            }
        }
    }

    #[test]
    fn a_death_clears_the_peek_back() {
        let (w, nav) = open_ground(vec![]);
        let me = spawn(0.0, 0.0, 0.0);
        let mut b = Bot::steady(5);
        (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
        (b.fresh, b.peek_back, b.peek_done) = (false, Some((0, 0.1)), vec![(0, 1.0)]);
        let player = |mv: &MoveState| {
            let mut p = crate::player::player_spawn(2.0, 0.0, 0.0, 0.0, false);
            p.mv = *mv;
            p
        };
        b.placed();
        b.think(&w, &nav, HOME, &player(&me), 1, &[None, None], 1, &mut true, &BOT);
        b.think(&w, &nav, HOME, &player(&me), 1, &[None, None], 2, &mut true, &BOT);
        assert!(
            b.peek_back.is_none() && b.peek_done.is_empty(),
            "peek state outlived the death: back {:?}, done {:?}",
            b.peek_back,
            b.peek_done
        );
    }

    #[test]
    fn peek_stall_a_give_up_is_kept_for_each_shooter() {
        let mut b = Bot::steady(3);
        (b.seen, b.foes) = (vec![Seen { known: true, gone: 3.0, ..Seen::default() }; 3], vec![NO_FOE; 3]);
        for i in 0..2 {
            b.foes[i].hit = 1.0
        }
        b.give_up_peek(0);
        b.give_up_peek(1);
        assert!(
            b.peek_gave_up(0) && b.peek_gave_up(1),
            "a give-up forgotten: first {}, second {}",
            b.peek_gave_up(0),
            b.peek_gave_up(1)
        );
        b.foes[1].hit = 0.0;
        b.give_up_peek(1);
        assert!(!b.peek_gave_up(1), "a hit on the tick of the give-up was given up with it");
    }

    #[test]
    fn peek_stall_a_peek_right_after_a_step_fires_as_soon_as_one_from_still() {
        let (w, nav) = open_ground(vec![PEEK_WALL]);
        let mut late = Vec::new();
        for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
            for seed in 1..=8 {
                let (mut seen, mut shot, mut peeked) = (None, None, false);
                peek_run(
                    &w,
                    &nav,
                    &[([-1.0, 0.0, 20.0], Stance::Stand)],
                    temper,
                    seed,
                    2.5,
                    |b, _| (b.phase, b.phase_for, b.off) = (Phase::Move, 0.0, true),
                    |tick, b, _, input, _| {
                        peeked |= b.why.starts_with("out:peek");
                        if b.in_view(0) {
                            seen = seen.or(Some(tick))
                        }
                        if input.buttons & FIRE != 0 && seen.is_some() {
                            shot = shot.or(Some(tick))
                        }
                    },
                );
                assert!(peeked, "the scene: no peek ({temper:?}, seed {seed})");
                let took = seen.zip(shot).map(|(a, b)| (b - a) as f64 * TICK);
                if took.is_none_or(|t| t > 0.3) {
                    late.push((temper, seed, took))
                }
            }
        }
        assert!(
            late.is_empty(),
            "over 0.3 s from sight to the first shot after a peek step, or none (temper, seed, seconds): {late:?}"
        );
    }

    #[test]
    fn peek_stall_a_peek_at_a_shooter_that_left_is_given_up_after_its_show() {
        let (w, nav) = open_ground(vec![PEEK_WALL]);
        let mut failed = Vec::new();
        for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
            for seed in 1..=4 {
                let (mut risen, mut gave_up) = (None, None);
                let b = peek_run(
                    &w,
                    &nav,
                    &[([-1.0, 0.0, -30.0], Stance::Stand)],
                    temper,
                    seed,
                    2.0,
                    |b, _| b.seen[0].at = [-1.0, 0.0, 20.0],
                    |tick, b, _, input, _| {
                        if input.stance == Stance::Stand && b.why == "out:peek-rise" {
                            risen = risen.or(Some(tick))
                        }
                        if !b.peek_done.is_empty() {
                            gave_up = gave_up.or(Some(tick))
                        }
                    },
                );
                let shown = risen.zip(gave_up).map(|(r, g)| (g - r) as f64 * TICK);
                if b.in_view(0) || shown.is_none_or(|s| !(PEEK_SHOW - 0.05..=PEEK_SHOW + 0.1).contains(&s)) {
                    failed.push((temper, seed, shown))
                }
            }
        }
        assert!(
            failed.is_empty(),
            "not given up about `PEEK_SHOW` after rising (temper, seed, seconds shown): {failed:?}"
        );
    }

    #[test]
    fn peek_stall_a_peek_turn_that_never_rests_is_given_up_after_its_limit() {
        let (w, nav) = open_ground(vec![PEEK_WALL]);
        let mut failed = Vec::new();
        for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
            for seed in 1..=4 {
                let (mut gave_up, mut stood) = (None, false);
                peek_run(
                    &w,
                    &nav,
                    &[([-1.0, 0.0, 20.0], Stance::Stand)],
                    temper,
                    seed,
                    3.0,
                    |_, _| {},
                    |tick, b, _, _input, _| {
                        if gave_up.is_none() {
                            b.seen[0].at = [if tick % 2 == 0 { -10.0 } else { 10.0 }, 0.0, 20.0];
                            stood |= b.why != "out:peek-aim" && b.why.starts_with("out:peek")
                        }
                        if !b.peek_done.is_empty() {
                            gave_up = gave_up.or(Some(tick))
                        }
                    },
                );
                let at = gave_up.map(|g| g as f64 * TICK);
                if stood || at.is_none_or(|a| !(PEEK_TURN..=PEEK_TURN + 0.1).contains(&a)) {
                    failed.push((temper, seed, at, stood))
                }
            }
        }
        assert!(failed.is_empty(), "not given up at `PEEK_TURN`, or shown (temper, seed, seconds, shown): {failed:?}");
    }

    #[test]
    fn peek_stall_pressed_by_two_a_bot_peeks_at_one_out_of_the_others_view() {
        let (w, nav) = two_shooters(true);
        let second = [0.0, Stance::Stand.eye(), -10.0];
        let (mut failed, mut shots) = (Vec::new(), 0);
        for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
            for seed in 1..=4 {
                let (mut shown, mut fired, mut pressed) = (0, false, true);
                peek_run(
                    &w,
                    &nav,
                    &[([3.0, 0.0, 20.0], Stance::Stand), ([0.0, 0.0, -10.0], Stance::Stand)],
                    temper,
                    seed,
                    2.5,
                    |b, me| {
                        (me.mv.x, b.aim.yaw) = (0.0, std::f64::consts::PI);
                        b.seen[1] = Seen {
                            notice: 1.0,
                            known: true,
                            at: [0.0, 0.0, -10.0],
                            age: 3.5,
                            gone: 3.5,
                            ..Seen::default()
                        };
                        (b.foes[1].hit, b.foes[1].gone, b.foes[1].ages[0], b.foes[1].ages[1]) = (3.0, 3.5, 3.0, 3.2);
                    },
                    |tick, b, me, input, _| {
                        if tick == 1 {
                            pressed = b.presses(0) && b.presses(1)
                        }
                        if input.stance == Stance::Stand
                            && b.why.starts_with("out:peek")
                            && !hidden_at(&w, [me.mv.x, me.mv.y, me.mv.z], second, Stance::Stand)
                        {
                            shown += 1
                        }
                        fired |= input.buttons & FIRE != 0 && b.in_view(0);
                    },
                );
                assert!(pressed, "the scene: not pressed by both ({temper:?}, seed {seed})");
                shots += fired as u32;
                if shown > 0 {
                    failed.push((temper, seed, shown))
                }
            }
        }
        assert!(failed.is_empty(), "stood in the second body's view (temper, seed, ticks shown): {failed:?}");
        assert!(shots >= 9, "fired on the first in {shots} of 12");
    }

    #[test]
    fn peek_stall_hit_while_waiting_down_at_a_peek_a_bot_acts() {
        let (w, nav) = open_ground(vec![PEEK_WALL]);
        let mut failed = Vec::new();
        for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
            for seed in 1..=4 {
                let (mut hit, mut acted, mut log) = (None, None, Vec::new());
                peek_run(
                    &w,
                    &nav,
                    &[([-1.0, 0.0, 20.0], Stance::Stand)],
                    temper,
                    seed,
                    2.0,
                    |_, _| {},
                    |tick, b, me, input, foes| {
                        if hit.is_none() && b.why == "out:peek-aim" {
                            hit = Some(tick);
                            b.struck(crate::player::eye_point(&foes[0].mv, 0.0, &w), 0)
                        }
                        if let Some(h) = hit.filter(|&h| tick > h && acted.is_none()) {
                            log.push(b.why);
                            if input.buttons & FIRE != 0 || me.mv.vx.hypot(me.mv.vz) > 0.5 {
                                acted = Some((tick - h) as f64 * TICK)
                            }
                        }
                    },
                );
                if acted.is_none_or(|a| a > 0.5) {
                    log.dedup();
                    failed.push((temper, seed, acted, log))
                }
            }
        }
        assert!(
            failed.is_empty(),
            "kept waiting after a hit at the peek (temper, seed, seconds to act, whys): {failed:?}"
        );
    }

    #[test]
    fn peek_stall_a_peek_step_keeps_its_spot_to_the_end() {
        use crate::movement::Bx;
        let (w, nav) = open_ground(vec![
            Bx { min: [-3.0, 0.0, 1.0], max: [1.0, 3.0, 1.3] },
            Bx { min: [1.2, 0.0, 1.0], max: [5.0, 3.0, 1.3] },
        ]);
        let mut failed = Vec::new();
        for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
            for seed in 1..=4 {
                let (mut stepped, mut hunted, mut seen) = (false, false, false);
                peek_run(
                    &w,
                    &nav,
                    &[([3.0, 0.0, 20.0], Stance::Stand)],
                    temper,
                    seed,
                    2.5,
                    |b, me| (me.mv.x, b.aim.yaw) = (0.0, std::f64::consts::PI),
                    |_, b, _, _, _| {
                        seen |= b.in_view(0);
                        stepped |= b.why == "out:peek-step";
                        hunted |= !seen && stepped && !b.why.starts_with("out:peek");
                    },
                );
                assert!(stepped, "the scene: no peek by a step ({temper:?}, seed {seed})");
                if hunted || !seen {
                    failed.push((temper, seed, hunted, seen))
                }
            }
        }
        assert!(
            failed.is_empty(),
            "a peek step left halfway, or the body never seen (temper, seed, left, seen): {failed:?}"
        );
    }

    #[test]
    fn peek_stall_a_long_peek_step_is_walked_to_its_end() {
        use crate::movement::Bx;
        let (w, nav) = open_ground(vec![
            Bx { min: [-3.0, 0.0, 1.0], max: [1.9, 3.0, 1.3] },
            Bx { min: [2.3, 0.0, 1.0], max: [6.0, 3.0, 1.3] },
        ]);
        let mut failed = Vec::new();
        for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
            for seed in 1..=4 {
                let (mut stepped, mut left, mut seen, mut most) = (false, None, false, 0.0f64);
                peek_run(
                    &w,
                    &nav,
                    &[([4.0, 0.0, 20.0], Stance::Stand)],
                    temper,
                    seed,
                    3.0,
                    |b, me| (me.mv.x, b.aim.yaw) = (0.0, std::f64::consts::PI),
                    |_, b, me, _, _| {
                        seen |= b.in_view(0);
                        stepped |= b.why == "out:peek-step";
                        most = most.max(me.mv.x);
                        if !seen && stepped && !b.why.starts_with("out:peek") {
                            left = left.or(Some(me.mv.x))
                        }
                    },
                );
                assert!(stepped, "the scene: no peek by a step ({temper:?}, seed {seed})");
                if left.is_some() || !seen {
                    failed.push((temper, seed, left, most, seen))
                }
            }
        }
        assert!(failed.is_empty(), "a long peek step left on the way, or the body never seen (temper, seed, x left at, x reached, seen): {failed:?}");
    }

    #[test]
    fn peek_stall_a_primed_peek_with_the_press_lapsed_is_given_up_at_its_limit() {
        let (w, nav) = open_ground(vec![PEEK_WALL]);
        let mut failed = Vec::new();
        for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
            for seed in 1..=4 {
                let (mut pressed, mut gave_up, mut after) = (false, None, 0);
                peek_run(
                    &w,
                    &nav,
                    &[([-1.0, 0.0, -30.0], Stance::Stand)],
                    temper,
                    seed,
                    3.0,
                    |b, me| {
                        let want = toward(eye_point(&me.mv, 0.0, &w), [-1.0, Stance::Stand.eye() * 0.72, 20.0]);
                        (b.aim.yaw, b.aim.pitch, me.yaw, me.pitch) = (want.0, want.1, want.0, want.1);
                        (b.seen[0].at, b.peek_back, b.lost) = ([-1.0, 0.0, 20.0], Some((0, 0.0)), 3.0);
                        (b.foes[0].hit, b.foes[0].ages[0], b.foes[0].ages[1], b.foes[0].gone) = (3.0, 3.0, 3.2, 1.0);
                    },
                    |tick, b, _, _, _| {
                        pressed |= b.presses(0) && b.peek_done.is_empty();
                        if gave_up.is_some() && b.why.starts_with("out:peek") {
                            after += 1
                        }
                        if !b.peek_done.is_empty() {
                            gave_up = gave_up.or(Some(tick))
                        }
                    },
                );
                assert!(!pressed, "the scene: pressed ({temper:?}, seed {seed})");
                let at = gave_up.map(|g| g as f64 * TICK);
                if after > 0 || at.is_none_or(|a| a > PRIMED_FOR + 2.0 * TICK) {
                    failed.push((temper, seed, at, after))
                }
            }
        }
        assert!(
            failed.is_empty(),
            "not given up at `PRIMED_FOR`, or peeked again after (temper, seed, seconds, peek ticks after): {failed:?}"
        );
    }

    #[test]
    fn peek_stall_a_peek_put_off_for_a_tick_keeps_its_clocks() {
        let (w, nav) = open_ground(vec![PEEK_WALL]);
        let mut failed = Vec::new();
        for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
            for seed in 1..=4 {
                let (mut risen, mut gave_up) = (None, None);
                peek_run(
                    &w,
                    &nav,
                    &[([-1.0, 0.0, -30.0], Stance::Stand)],
                    temper,
                    seed,
                    2.5,
                    |b, _| b.seen[0].at = [-1.0, 0.0, 20.0],
                    |tick, b, _, input, _| {
                        if input.stance == Stance::Stand && b.why == "out:peek-rise" {
                            risen = risen.or(Some(tick))
                        }
                        if !b.peek_done.is_empty() {
                            gave_up = gave_up.or(Some(tick))
                        }
                        if gave_up.is_none() && risen.is_some_and(|r| (tick - r) % 8 == 7) {
                            b.turning = Some((0, 1.5 * TICK))
                        }
                    },
                );
                let shown = risen.zip(gave_up).map(|(r, g)| (g - r) as f64 * TICK);
                if shown.is_none_or(|s| s > 2.5 * PEEK_SHOW) {
                    failed.push((temper, seed, risen, shown))
                }
            }
        }
        assert!(
            failed.is_empty(),
            "not given up about `PEEK_SHOW` after rising (temper, seed, tick risen, seconds shown): {failed:?}"
        );
    }

    #[test]
    fn peek_stall_a_crouched_peek_step_held_still_is_given_up() {
        let (w, nav) = two_shooters(true);
        let mut failed = Vec::new();
        for temper in [Temper::Aggressive, Temper::Steady, Temper::Careful] {
            for seed in 1..=4 {
                let (mut held, mut gave_up) = (0, None);
                peek_run(
                    &w,
                    &nav,
                    &[([3.0, 0.0, -30.0], Stance::Stand), ([0.0, 0.0, -10.0], Stance::Stand)],
                    temper,
                    seed,
                    3.0,
                    |b, me| {
                        (me.mv.x, b.aim.yaw, b.seen[0].at) = (0.0, std::f64::consts::PI, [3.0, 0.0, 20.0]);
                        b.seen[1] = Seen {
                            notice: 1.0,
                            known: true,
                            at: [0.0, 0.0, -10.0],
                            age: 3.5,
                            gone: 3.5,
                            ..Seen::default()
                        };
                        (b.foes[1].hit, b.foes[1].gone, b.foes[1].ages[0], b.foes[1].ages[1]) = (3.0, 3.5, 3.0, 3.2);
                    },
                    |tick, b, me, input, _| {
                        if gave_up.is_none()
                            && b.why == "out:peek-step"
                            && input.stance == Stance::Crouch
                            && me.mv.vx.hypot(me.mv.vz) < BOT.settled
                        {
                            held += 1
                        }
                        if !b.peek_done.is_empty() {
                            gave_up = gave_up.or(Some(tick))
                        }
                    },
                );
                if held < 8 || gave_up.is_none() || held as f64 * TICK > PEEK_SHOW + 0.1 {
                    failed.push((temper, seed, held, gave_up))
                }
            }
        }
        assert!(failed.is_empty(), "held still on a crouched step under 8 ticks (the scene), or not given up within `PEEK_SHOW` of it (temper, seed, ticks held, give-up tick): {failed:?}");
    }

    #[test]
    fn with_no_hidden_step_a_bot_walks_to_the_nearest_hidden_ground_as_no_lane_step() {
        let (w, nav) = open_ground(vec![crate::movement::Bx { min: [-3.2, 0.0, -6.0], max: [-2.8, 3.0, -2.5] }]);
        let me = spawn(0.0, 0.0, 0.0);
        let mut b = Bot::steady(5);
        pressed_from(&mut b, [-20.0, 0.0, 0.0]);
        b.side = 1.0;
        b.new_tick();
        let (a, r) = b.aside(&nav, &w, &me, 1.0, 0.0).expect("no way");
        assert!(
            -a < -0.5 * r.abs(),
            "the way (ahead {a:.2}, right {r:.2}) does not lead to the ground behind the wall"
        );
        assert!(!b.way_lane, "a walk to hidden ground taken as a lane step");
    }

    #[test]
    fn stepping_off_a_noticed_flankers_line_a_bot_makes_for_ground_hidden_from_it() {
        let (w, nav) = open_ground(vec![crate::movement::Bx { min: [1.2, 0.0, 0.6], max: [1.6, 3.0, 4.0] }]);
        let me = spawn(0.0, 0.0, 0.0);
        let eyes = [[18.0, Stance::Stand.eye(), 0.0]];
        let mut b = Bot::steady(5);
        b.step_off(&nav, &w, &me, [0.0, Stance::Stand.eye(), -50.0], &eyes, &BOT);
        assert!(
            b.phase == Phase::Move && b.off && b.cover.is_none(),
            "no step off the line, or one that may close in (cover {:?})",
            b.cover
        );
    }

    #[test]
    fn ambushed_in_the_open_a_bot_steps_off_the_shooters_line() {
        let (w, nav) = open_ground(vec![]);
        let me = spawn(0.0, 0.0, 0.0);
        let mut b = Bot::steady(5);
        assert!(b.meet_ambush(&nav, &w, &me, [18.0, Stance::Stand.eye(), 0.0], &BOT), "stood");
        assert!(
            b.phase == Phase::Move && b.off && !b.hide && b.cover.is_none(),
            "not a step aside (cover {:?})",
            b.cover
        );
    }

    #[test]
    fn a_bot_pulling_on_stops_for_any_enemy_in_view() {
        use crate::player::player_spawn;
        let (hidden, shown) = (player_spawn(3.0, 0.0, 0.0, 12.0, false), player_spawn(4.0, 2.0, 0.0, -8.0, false));
        fn body(p: &crate::player::Player) -> Option<Body<'_>> {
            Some(Body { mv: &p.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 })
        }
        fn set(b: &mut Bot, shows: bool) {
            (b.seen[1], b.foes[1].hit) =
                (Seen { known: true, at: [0.0, 0.0, 12.0], age: 0.5, ..Default::default() }, 0.1);
            (b.foes[1].ages[0], b.foes[1].ages[1]) = (0.1, 0.3);
            b.heed = vec![Heed { by: 1, wait: 0.0, sought: false }];
            if shows {
                b.seen[2] = Seen { known: true, notice: 1.0, at: [2.0, 0.0, -8.0], age: 0.0, ..Default::default() }
            }
        }
        let (out, on, ..) = pulling_on(&[None, body(&hidden), None, None], |b| set(b, false), None);
        assert!(on && out.buttons & FIRE != 0, "with only the one behind, no pull on: on {on}");
        let (out, on, target, b) = pulling_on(&[None, body(&hidden), body(&shown), None], |b| set(b, true), None);
        assert!(!on && out.buttons & FIRE == 0, "pulled on with an enemy in view");
        assert!(b.in_view(2) && target == Some(1), "the case is not met: in view {}, target {target:?}", b.in_view(2));
    }

    #[test]
    fn a_pull_on_draws_nothing_from_the_main_stream() {
        let before = std::cell::Cell::new(0);
        let (out, .., b) = pulling_on(&[None, None], |b| before.set(b.rng.0), None);
        assert!(out.buttons & FIRE != 0, "no pull on");
        assert_eq!(b.rng.0, before.get(), "a pull on drew from the main stream");
    }

    #[test]
    fn a_bot_never_pulls_on_at_a_seat_left_mid_burst() {
        let gun = "warden";
        for seed in 0..60 {
            let far = [6.0, 9.0, 15.0][seed as usize % 3];
            let a = pulls_after_kill(seed, gun, far, Second::No, |b| {
                let t = b.target.unwrap();
                b.forget(t)
            });
            assert!(a.pulls.is_empty(), "{gun} seed {seed} at {far} m: {} pulls at a seat left", a.pulls.len());
        }
    }

    #[test]
    fn a_bot_pulls_on_only_at_a_body_it_fired_at() {
        use crate::nav::NAV;
        use crate::player::player_spawn;
        let w = World { floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -20.0, 20.0, -30.0, 10.0, &NAV);
        let body = |id: f64, x: f64, z: f64| player_spawn(id, x, 0.0, z, false);
        let (foe, away, me) = (body(1.0, 0.0, -4.0), body(3.0, 0.0, 9.0), body(2.0, 0.0, 0.0));
        let mut cases = 0;
        for seed in 0..120 {
            let mut others: Vec<Option<Body>> = vec![
                Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
                Some(Body { mv: &away.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
                None,
            ];
            let mut b = Bot::steady(seed);
            let think = |b: &mut Bot, others: &[Option<Body>], k: u32| {
                b.think(&w, &nav, HOME, &me, 2, others, k, &mut true, &BOT)
            };
            let Some(k) = (0..640)
                .find(|&k| think(&mut b, &others, k).buttons & FIRE == 0 && b.target == Some(0) && b.in_view(0))
            else {
                continue;
            };
            b.firing = Some((
                1,
                Trail {
                    edge: false,
                    left: 0.0,
                    at: [0.0; 3],
                    who: 1,
                    shots: 3,
                    far: 9.0,
                    feet: Feet::Hold,
                    stance: Stance::Stand,
                    keep: 0,
                },
            ));
            (b.since_shot, b.since_shot_feet) = (0.0, Feet::Hold);
            if think(&mut b, &others, k + 1).buttons & FIRE != 0 {
                continue;
            }
            cases += 1;
            if let Some((_, t)) = b.firing.as_mut() {
                t.feet = Feet::Hold
            }
            others[0] = None;
            for j in 0..64 {
                assert!(
                    think(&mut b, &others, k + 2 + j).buttons & FIRE == 0,
                    "seed {seed}: pulled on at a body it never fired at"
                )
            }
        }
        assert!(cases > 10, "{cases} cases");
    }

    #[test]
    fn a_bot_sometimes_fires_on_a_moment_after_its_target_dies() {
        let most = AIM.react[1] * AIM.slow;
        let (mut kinds, mut sighted) = ([0u32; 2], 0);
        let gun = "warden";

        let (mut on, runs) = (0, 240);
        for seed in 0..runs {
            let far = [6.0, 9.0, 15.0][seed as usize % 3];
            let After { pulls, steps, kept, first, .. } = pulls_after_kill(seed, gun, far, Second::No, |_| {});
            on += !pulls.is_empty() as u32;
            let def = gun_def(false, false).def;
            let rounds = (pulls.len() as f64 * TICK * def.rpm / 60.0).ceil() as u32;
            assert!(rounds <= SPRAY_MOST, "{gun} seed {seed} at {far} m: {rounds} rounds after the death");
            if pulls.is_empty() {
                continue;
            }
            let kept = kept.unwrap_or(Feet::Other);
            assert!(
                kept != Feet::Other,
                "{gun} seed {seed} at {far} m: pulled on after a kill with feet that neither held nor strafed one way"
            );
            assert!(
                steps.iter().all(|&f| f == kept),
                "{gun} seed {seed} at {far} m: feet {steps:?} while pulling on, against {kept:?} before the death"
            );
            kinds[matches!(kept, Feet::Strafe(_)) as usize] += 1;
            let keep = ADS;
            sighted += (first & ADS != 0) as u32;
            assert!(
                pulls.iter().all(|p| p.3 & keep == first & keep),
                "{gun} seed {seed} at {far} m: pulled on with sights {:?}, against {:#b}",
                pulls.iter().map(|p| p.3 & keep).collect::<Vec<_>>(),
                first & keep
            );
            assert!(pulls.iter().all(|p| p.5), "{gun} seed {seed} at {far} m: pulled on with no target");
            for &(t, off, ..) in &pulls {
                assert!(
                    t < most * TRAIL_FOR,
                    "{gun} seed {seed} at {far} m: a pull {t:.3} s after the death, past {:.3} s",
                    most * TRAIL_FOR
                );
                assert!(
                    off < 0.11 + WIDE / WIDE_FROM,
                    "{gun} seed {seed} at {far} m: a pull {off:.3} rad off where the body was"
                );
            }
        }
        let share = on as f64 / runs as f64;
        println!("kills followed by pulls: {share:.2}; from a hold {}, from a strafe {}", kinds[0], kinds[1]);
        assert!(
            kinds[0] > 0 && sighted > 0,
            "no pull on after a kill from a hold ({}) or in the sights ({sighted})",
            kinds[0]
        );
        assert!(share > 0.05, "{share:.2} of kills followed by pulls");
    }

    #[test]
    fn a_bot_that_moved_otherwise_since_its_last_shot_never_pulls_on_after_a_kill() {
        let (mut seen, mut would, mut strafes) = (0, 0, 0);
        let gun = "warden";
        for seed in 0..120 {
            let far = [6.0, 9.0, 15.0][seed as usize % 3];
            would += !pulls_after_kill(seed, gun, far, Second::No, |_| {}).pulls.is_empty() as u32;
            let After { pulls, kept, .. } = pulls_after_kill(seed, gun, far, Second::No, |b| {
                if let Some((_, t)) = b.firing.as_mut() {
                    t.feet = Feet::Other
                }
            });
            seen += kept.is_some() as u32;
            assert!(
                pulls.is_empty(),
                "{gun} seed {seed} at {far} m: pulled on at {:?} s after a kill having moved otherwise",
                pulls.iter().map(|p| p.0).collect::<Vec<_>>()
            );
            let After { pulls, steps, kept, .. } = pulls_after_kill(seed, gun, far, Second::No, strafed);
            strafes += !pulls.is_empty() as u32;
            assert!(
                steps.iter().all(|&f| Some(f) == kept),
                "{gun} seed {seed} at {far} m: feet {steps:?} pulling on after {kept:?}"
            );
            assert!(
                pulls.iter().all(|p| p.1 < 0.11 + WIDE / WIDE_FROM),
                "{gun} seed {seed} at {far} m: strafing pulls {:?} rad off the body",
                pulls.iter().map(|p| p.1).collect::<Vec<_>>()
            );
        }
        assert!(would > 10 && seen > would, "{would} trails and {seen} kills mid-burst: the case is not reached");
        assert!(strafes * 2 > would, "{strafes} trails from a strafe against {would} from the feet it had");
        let step = |forward: f64, right: f64| {
            Feet::of(&PlayerInput { tick: 0, buttons: 0, stance: Stance::Stand, forward, right, yaw: 0.0, pitch: 0.0 })
        };
        assert_eq!(step(0.0, 0.0), Feet::Hold);
        assert_eq!(step(0.0, -1.0), Feet::Strafe(-1.0));
        assert_eq!(step(0.6, 0.8), Feet::Other);
        assert_eq!(step(-1.0, 0.0), Feet::Other);
        assert_eq!(Feet::Strafe(1.0).then(Feet::Strafe(-1.0)), Feet::Other);
        assert_eq!(Feet::Hold.then(Feet::Strafe(1.0)), Feet::Other);
        assert_eq!(Feet::Strafe(1.0).then(Feet::Strafe(1.0)), Feet::Strafe(1.0));
    }

    #[test]
    fn a_bot_pulling_on_after_a_kill_keeps_its_feet_or_stops() {
        use crate::nav::NAV;
        use crate::player::player_spawn;
        let w = World { floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -20.0, 20.0, -30.0, 10.0, &NAV);
        let me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
        let others: Vec<Option<Body>> = vec![None, None];
        let run = |feet: Feet, side: f64| {
            let mut b = Bot::steady(1);
            for k in 0..8 {
                b.think(&w, &nav, HOME, &me, 1, &others, k, &mut true, &BOT);
            }
            b.side = side;
            b.trail = Some(Trail {
                edge: false,
                left: 1.0,
                at: [0.0, 1.2, -6.0],
                who: 0,
                shots: 4,
                far: 9.0,
                feet,
                stance: Stance::Crouch,
                keep: ADS,
            });
            let out = b.think(&w, &nav, HOME, &me, 1, &others, 8, &mut true, &BOT);
            (out, b.trail.is_some())
        };
        let (out, on) = run(Feet::Hold, 1.0);
        assert!(
            on && (out.forward, out.right, out.stance) == (0.0, 0.0, Stance::Crouch),
            "from a hold: on {on}, feet {:?}",
            (out.forward, out.right, out.stance)
        );
        assert_eq!(out.buttons & ADS, ADS, "sights not kept");
        let (out, on) = run(Feet::Strafe(1.0), 1.0);
        assert!(
            on && out.forward == 0.0 && out.right > 0.0,
            "a strafe right kept: on {on}, feet {:?}",
            (out.forward, out.right)
        );
        let (out, on) = run(Feet::Strafe(1.0), -1.0);
        assert!(
            !on && out.buttons & FIRE == 0,
            "a strafe right whose step now goes left pulled on: feet {:?}",
            (out.forward, out.right)
        );
    }

    #[test]
    fn a_bot_pulling_on_after_a_kill_never_fires_at_another_body() {
        let most = AIM.react[1] * AIM.slow * 1.5;
        let (mut on, mut later) = (0, 0);
        let gun = "warden";
        for seed in 0..120 {
            let far = [6.0, 9.0, 15.0][seed as usize % 3];
            let pulls = pulls_after_kill(seed, gun, far, Second::Aside, |_| {}).pulls;
            for &(t, dead, other, ..) in pulls.iter().filter(|p| p.0 < most) {
                on += 1;
                assert!(dead < 0.1 && other > 0.3, "{gun} seed {seed} at {far} m: a pull {t:.3} s after the death {dead:.3} rad off the dead, {other:.3} off the other");
            }
            later += pulls.iter().any(|p| p.0 >= most && p.2 < 0.1) as u32;
        }
        println!("{on} pulls at the dead in the moment after; {later} fights carried on at the other body later");
        assert!(later > 0, "never fired at the other body at all: the case is not met");
    }

    #[test]
    fn a_far_stop_is_one_burst_only_for_a_bot_on_its_way_in() {
        let mag = gun_def(false, false).def.mag;
        let twos = |set: fn(&mut Bot)| -> (usize, usize) {
            let stops: Vec<_> = (1..=40)
                .map(|seed| {
                    duel_set(mag, seed, 50.0, Some(Style::Cover), &[], TICK, |b| {
                        (b.phase, b.phase_for) = (Phase::Move, 0.0);
                        set(b)
                    })
                    .1
                })
                .filter(|b| b.phase == Phase::Settle)
                .collect();
            (stops.len(), stops.iter().filter(|b| b.bursts == 2).count())
        };
        let (open, cover, den) = (twos(|_| {}), twos(|b| b.cover = Some([0.0; 3])), twos(|b| b.den = Some([0.0; 3])));
        println!("FAR STOPS (stops, of them two bursts): open {open:?} cover {cover:?} den {den:?}");
        assert!(open.0 == 40 && open.1 == 0, "in the open: {open:?}");
        for (at, (n, two)) in [("cover", cover), ("den", den)] {
            assert!(n == 40 && (10..=30).contains(&two), "at its {at}: {two} of {n} stops two bursts")
        }
    }

    #[test]
    fn firing_on_the_move_a_bot_strafes_and_does_not_back_off() {
        let mag = gun_def(false, false).def.mag;
        for seed in 1..=8 {
            let (ticks, _, end) = duel_set(mag, seed, 18.0, Some(Style::Run), &[], 3.0, |_| {});
            let (far, shots) = (end[0].hypot(end[1] + 18.0), ticks.iter().filter(|t| t.0).count());
            assert!(far <= 19.0 && shots > 0, "seed {seed}: ended {far:.1} m off after {shots} shots, at {end:?}");
        }
    }

    #[test]
    fn a_burst_begun_on_the_tick_a_reload_ends_is_sized_from_the_rounds_loaded() {
        use crate::nav::NAV;
        let w = World { floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -10.0, 10.0, -30.0, 10.0, &NAV);
        for seed in [3, 7, 11, 13] {
            let b = one_tick(&w, &nav, [0.0, 0.0, 0.0], 15.0, 0.0, true, Phase::Pause, 0.0, seed);
            assert_eq!(b.phase, Phase::Burst, "seed {seed}: no burst begun");
            assert!(b.left >= 2, "seed {seed}: a burst of {} at 15 m", b.left);
        }
    }

    fn corner_lane() -> (World, Nav) {
        use crate::movement::Bx;
        use crate::nav::NAV;
        let rows = [(-60.0, -14.0), (-11.5, -4.0), (-1.5, 10.0)];
        let boxes = rows
            .iter()
            .flat_map(|&(z0, z1)| {
                [Bx { min: [-3.75, 0.0, z0], max: [-1.25, 2.6, z1] }, Bx { min: [1.25, 0.0, z0], max: [3.75, 2.6, z1] }]
            })
            .collect();
        let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -20.0, 20.0, -50.0, 10.0, &NAV);
        (w, nav)
    }

    fn switches(picks: &[Option<usize>]) -> usize {
        picks.windows(2).filter(|p| p[0] != p[1]).count()
    }

    #[test]
    fn a_quiet_body_drifting_about_the_much_nearer_line_is_not_swung_to_and_from() {
        let hitter = [0.0, -15.0];
        for by in [0.3, 0.6, 1.0] {
            let (a, n) = (1.0f64, (12.0 / TICK) as usize);
            let picks = threats(&[hitter, [9.0 * a.sin(), -9.0 * a.cos()]], n, |k, b| {
                let r = 9.0 + by * (std::f64::consts::TAU * k as f64 * TICK / 1.6).sin();
                show(b, 1, hitter, true);
                show(b, 2, [r * a.sin(), -r * a.cos()], true);
                if k % 16 == 0 {
                    hit_by(b, 1, hitter)
                }
            });
            println!("DRIFT {by} m: {} switches", switches(&picks));
            assert!(switches(&picks) <= 2, "drifting {by} m about 9 m: {} switches in 12 s", switches(&picks));
        }
    }

    #[test]
    fn a_quiet_body_stepping_across_ten_metres_is_not_swung_to_and_from() {
        let (hitter, a) = ([0.0, -20.0], 1.0f64);
        let picks = threats(&[hitter, [0.0, 0.0]], (8.0 / TICK) as usize, |k, b| {
            let r = if (k as f64 * TICK / 0.8) as usize % 2 == 0 { 10.5 } else { 9.5 };
            show(b, 1, hitter, true);
            show(b, 2, [r * a.sin(), -r * a.cos()], true);
            if k % 16 == 0 {
                hit_by(b, 1, hitter)
            }
        });
        println!("TEN METRES: {} switches", switches(&picks));
        assert!(switches(&picks) <= 2, "{} switches in 8 s: {picks:?}", switches(&picks));
    }

    fn low_wall_lane() -> (World, Nav, [f64; 3]) {
        use crate::movement::Bx;
        use crate::nav::NAV;
        let rows = [(-60.0, -14.0), (-11.5, -4.0), (-1.5, 10.0)];
        let mut boxes: Vec<Bx> = rows
            .iter()
            .flat_map(|&(z0, z1)| {
                [Bx { min: [-3.75, 0.0, z0], max: [-1.25, 2.6, z1] }, Bx { min: [1.25, 0.0, z0], max: [3.75, 2.6, z1] }]
            })
            .collect();
        let (eye, head) = (Stance::Stand.eye(), Stance::Crouch.eye() + 0.12);
        boxes.push(Bx { min: [4.0, 0.0, -4.0], max: [4.3, head + (eye - head) * (4.0 - 0.6) / (12.0 - 0.6), -1.5] });
        let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -20.0, 20.0, -70.0, 10.0, &NAV);
        (w, nav, [12.0, Stance::Stand.eye(), -2.75])
    }

    #[test]
    fn a_bot_short_of_its_hiding_spot_is_judged_where_it_stands() {
        let (w, _, eye) = low_wall_lane();
        let mut b = shot_from_past_the_wall(eye);
        b.hide = true;
        let crouched = |at: [f64; 3]| hidden_at(&w, at, eye, Stance::Crouch);
        let spot = (0..40)
            .map(|k| [3.9, 0.0, -3.5 + k as f64 * 0.05])
            .find(|&c| crouched(c) && !crouched([c[0], c[1], c[2] + 0.38]));
        let Some(c) = spot else { panic!("no hiding spot at the wall's end with a place a stop short of it shown") };
        let short = [c[0], c[1], c[2] + 0.38];
        assert!(!b.shown_short(&w, &spawn(c[0], c[1], c[2]), c, 0), "at its spot, hidden there, it was judged shown");
        assert!(
            b.shown_short(&w, &spawn(short[0], short[1], short[2]), c, 0),
            "0.38 m short of its spot, where it shows, it was judged hidden"
        );
        assert!(
            !b.shown_short(&w, &spawn(c[0], c[1], c[2]), short, 0),
            "short of a spot that shows, it was judged shown short of it"
        );
    }

    fn hiding_from_past_the_wall(
        at: [f64; 3],
        spot: [f64; 3],
        secs: f64,
    ) -> Vec<([f64; 2], u32, f64, Stance, &'static str)> {
        hiding_in(Stance::Crouch, at, spot, secs)
    }

    fn hiding_in(
        stance: Stance,
        at: [f64; 3],
        spot: [f64; 3],
        secs: f64,
    ) -> Vec<([f64; 2], u32, f64, Stance, &'static str)> {
        use crate::input::packed;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let (w, nav, eye) = low_wall_lane();
        let m = Match { world: &w, seed: 7 };
        let body = |id: f64, p: [f64; 3]| player_spawn(id, p[0], p[1], p[2], false);
        let (foe, shooter, mut me) = (body(1.0, [20.0, 0.0, 0.0]), body(2.0, [eye[0], 0.0, eye[2]]), body(3.0, at));
        (me.mv.stance, me.mv.eye) = (stance, stance.eye());
        let others = [
            Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
            Some(Body { mv: &shooter.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
            None,
        ];
        let mut b = Bot::steady(7);
        (b.seen, b.foes) = (vec![Seen::default(); 3], vec![NO_FOE; 3]);
        b.seen[0] = Seen { notice: 1.0, known: true, at: [20.0, 0.0, 0.0], age: 0.5, ..Seen::default() };
        (b.seen[1].known, b.seen[1].at, b.foes[1].hit, b.foes[1].ages[0]) = (true, [eye[0], 0.0, eye[2]], 0.0, 0.0);
        (b.fresh, b.target, b.against, b.engaged, b.shooters) = (false, Some(0), Some(0), true, vec![eye]);
        (b.phase, b.phase_for, b.hide, b.cover) = (Phase::Move, 2.0, true, Some(spot));
        (b.aim.yaw, b.aim.pitch) = toward(eye_point(&me.mv, 0.0, &w), [20.0, Stance::Stand.eye(), 0.0]);
        (1..=(secs / TICK) as u32)
            .map(|tick| {
                let input = b.think(&w, &nav, HOME, &me, 2, &others, tick, &mut true, &BOT);
                assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
                ([me.mv.x, me.mv.z], b.reacts.chosen, b.phase_for, me.mv.stance, b.why)
            })
            .collect()
    }

    #[test]
    fn a_bot_shown_short_of_its_hiding_spot_walks_onto_it_and_holds() {
        let spot = [0.75, 0.0, -2.75];
        let ticks = hiding_from_past_the_wall([0.37, 0.0, -2.75], spot, 1.0);
        let (end, chosen, left, _, _) = *ticks.last().unwrap();
        let (w, _, eye) = low_wall_lane();
        let way: Vec<Stance> = ticks.iter().filter(|t| t.4 == "out:to-hide").map(|t| t.3).collect();
        assert!(!way.is_empty() && !way.contains(&Stance::Stand), "it stood up on its way onto its spot: {way:?}");
        assert!(
            (end[0] - spot[0]).hypot(end[1] - spot[2]) <= AT_SPOT
                && hidden_at(&w, [end[0], 0.0, end[1]], eye, Stance::Crouch),
            "it did not close onto its spot, hidden: {end:?}"
        );
        assert_eq!(chosen, 0, "it chose its hiding spot again {chosen} times");
        assert!(left < 1.0 + TICK, "its time to hide did not run down: {left:.3} s left of 2 s after 1 s");
        let stood: Vec<Stance> = hiding_in(Stance::Stand, [0.37, 0.0, -2.75], spot, 1.0)
            .iter()
            .filter(|t| t.4 == "out:to-hide")
            .map(|t| t.3)
            .collect();
        assert!(
            stood.last().is_some_and(|&s| s != Stance::Stand),
            "arriving on its feet, it stayed standing onto its spot: {stood:?}"
        );
    }

    #[test]
    fn a_bot_whose_hiding_spot_shows_chooses_again_once() {
        let ticks = hiding_from_past_the_wall([0.37, 0.0, -2.75], [0.37, 0.0, -2.75], 1.0);
        let chosen: Vec<u32> = ticks.iter().map(|t| t.1).collect();
        assert_eq!(chosen[0], 1, "it did not choose again at once: {chosen:?}");
        assert_eq!(*chosen.last().unwrap(), 1, "it chose again more than once in 1 s: {chosen:?}");
    }

    fn shot_from_past_the_wall(eye: [f64; 3]) -> Bot {
        let mut b = Bot::steady(7);
        (b.seen, b.foes, b.target, b.shooters) = (vec![Seen::default(); 2], vec![NO_FOE; 2], Some(0), vec![eye]);
        (b.seen[1].known, b.seen[1].at, b.foes[1].hit, b.foes[1].low) =
            (true, [eye[0], 0.0, eye[2]], 0.0, Stance::Stand.eye() - eye[1]);
        b
    }

    #[test]
    fn an_aggressive_bot_fires_longer_bursts_and_a_careful_one_a_steady_ones() {
        for far in [BOT.long + 0.1, BOT.long - 0.1, BOT.held + 0.1] {
            assert_eq!(sizes_as(Temper::Careful, far, 30.0), sizes(far, 30.0), "careful at {far} m");
            let (steady, bold) = (sizes(far, 30.0), sizes_as(Temper::Aggressive, far, 30.0));
            assert_eq!(bold[0], steady[0] + 1, "aggressive at {far} m: {bold:?} against {steady:?}");
            assert!(bold.last() > steady.last(), "aggressive at {far} m: {bold:?} against {steady:?}");
        }
        assert_eq!(sizes_as(Temper::Aggressive, 3.0, 3.0), vec![3], "more than the magazine holds");
    }

    #[test]
    fn bots_draw_a_mix_of_tempers_from_their_seeds_and_the_draw_moves_no_other() {
        let n = |t: Temper| (1..=600u32).filter(|&s| Bot::new(s).temper == t).count();
        for t in [Temper::Careful, Temper::Steady, Temper::Aggressive] {
            assert!((160..=240).contains(&n(t)), "{t:?}: {} of 600", n(t))
        }

        for seed in 1..=50 {
            let (a, b) = (Bot::new(seed), Bot::steady(seed));
            assert_eq!(
                (a.skill, a.quick, a.habits.hold, a.hunt_side),
                (b.skill, b.quick, b.habits.hold, b.hunt_side),
                "seed {seed}"
            );
        }
    }

    #[test]
    fn a_burst_is_sized_by_the_range_either_side_of_each_threshold() {
        let (held, long, taps, spray) = (BOT.held, BOT.long, BOT.taps, BOT.spray);
        println!("held {held} long {long} taps {taps} spray {spray}");
        for (far, most) in [(taps + 0.1, 3), (taps - 0.1, 4), (spray + 0.1, 4), (spray - 0.1, 8)] {
            let (few, more) = (if far < spray { 4 } else { 2 }, if far <= long { 1 } else { 0 });
            let want: Vec<u32> = if far <= held { vec![30] } else { (few + 4 * more..=most + 5 * more).collect() };
            assert_eq!(sizes(far, 30.0), want, "at {far} m");
        }
        assert_eq!(sizes(3.0, 3.0), vec![3], "more than the magazine holds");
    }

    fn threats(at: &[[f64; 2]], ticks: usize, mut script: impl FnMut(usize, &mut Bot)) -> Vec<Option<usize>> {
        let w = World { floor: 0.0, terrain: None, ..Default::default() };
        let mut bodies: Vec<Option<MoveState>> =
            std::iter::once(None).chain(at.iter().map(|p| Some(spawn(p[0], 0.0, p[1])))).collect();
        let (me, eye) = (spawn(0.0, 0.0, 0.0), [0.0, Stance::Stand.eye(), 0.0]);
        let mut b = Bot::steady(3);
        b.force_notice(Some(false));
        (b.seen, b.foes) = (vec![Seen::default(); bodies.len()], vec![NO_FOE; bodies.len()]);
        (0..ticks)
            .map(|k| {
                script(k, &mut b);
                for (i, m) in bodies.iter_mut().enumerate() {
                    if let Some(m) = m.as_mut().filter(|_| b.in_view(i)) {
                        (m.x, m.z) = (b.seen[i].at[0], b.seen[i].at[2])
                    }
                }
                let others: Vec<Option<Body>> = bodies
                    .iter()
                    .map(|m| {
                        m.as_ref().map(|mv| Body {
                            mv,
                            yaw: 0.0,
                            pitch: 0.0,
                            facing: 0.0,
                            gait: Default::default(),
                            shot: 0.0,
                        })
                    })
                    .collect();
                b.target = b.threat(&w, &others, &me, &Default::default(), eye);
                b.target
            })
            .collect()
    }
    fn first_noticed(hits: usize, ticks: usize) -> Vec<(Option<(usize, f64)>, bool)> {
        let (a, sh) = ([0.0, -20.0], [3.0, 20.0]);
        let w = World { floor: 0.0, terrain: None, ..Default::default() };
        let bodies = [None, Some(spawn(a[0], 0.0, a[1])), Some(spawn(sh[0], 0.0, sh[1]))];
        let (me, eye) = (spawn(0.0, 0.0, 0.0), [0.0, Stance::Stand.eye(), 0.0]);
        (0..2000u32)
            .map(|seed| {
                let mut b = Bot::steady(seed);
                (b.seen, b.foes) = (vec![Seen::default(); 3], vec![NO_FOE; 3]);
                let (mut got, mut kept) = (None, true);
                for k in 0..ticks {
                    show(&mut b, 1, a, true);
                    if k % 32 == 0 && k < hits * 32 {
                        hit_by(&mut b, 2, sh)
                    }
                    let others: Vec<Option<Body>> = bodies
                        .iter()
                        .map(|m| {
                            m.as_ref().map(|mv| Body {
                                mv,
                                yaw: 0.0,
                                pitch: 0.0,
                                facing: 0.0,
                                gait: Default::default(),
                                shot: 0.0,
                            })
                        })
                        .collect();
                    b.target = b.threat(&w, &others, &me, &Default::default(), eye);
                    if got.is_none() && b.reacts.noticed > 0 {
                        got = Some((k / 32 + 1, b.heed.first().map_or(f64::NAN, |h| h.wait + OWN_TURN)))
                    }
                    kept &= b.target == Some(1);
                }
                (got, kept)
            })
            .collect()
    }

    #[test]
    fn each_hit_from_out_of_view_in_a_fight_is_noticed_about_half_the_time_after_peoples_delays() {
        let runs = first_noticed(2, 128);
        let n = runs.len() as f64;
        let at = |h: usize| runs.iter().filter(|r| r.0.is_some_and(|g| g.0 == h)).count() as f64;
        let (first, second) = (at(1) / n, at(2) / (n - at(1)));
        let mut waits: Vec<f64> = runs.iter().filter_map(|r| r.0.map(|g| g.1)).collect();
        waits.sort_by(f64::total_cmp);
        let q = |p: f64| waits[(p * waits.len() as f64) as usize];
        let (neither, strayed) =
            (runs.iter().filter(|r| r.0.is_none()).count(), runs.iter().filter(|r| r.0.is_none() && !r.1).count());
        println!("NOTICED of {n}: first hit {first:.3}, the second given the first not {second:.3}; delays and own turn median {:.2} p75 {:.2} p90 {:.2} s (people 0.58 / 0.94 / 1.31); unnoticed off the body ahead {strayed}", q(0.5), q(0.75), q(0.9));
        assert!((0.46..=0.54).contains(&first), "first hit noticed {first:.3}");
        assert!((0.45..=0.55).contains(&second), "the second hit noticed {second:.3} after the first was not");
        for (p, people) in [(0.5, 0.58f64), (0.75, 0.94), (0.9, 1.31)] {
            assert!(
                (q(p) - people.max(OWN_TURN)).abs() <= 0.08,
                "delay and turn p{} {:.2} s, people {people} s",
                p * 100.0,
                q(p)
            )
        }
        assert_eq!(strayed, neither, "seeds that noticed neither hit and kept on the body in view");
    }

    fn show(b: &mut Bot, i: usize, p: [f64; 2], view: bool) {
        b.seen[i] = Seen {
            notice: if view { 1.0 } else { 0.0 },
            known: true,
            at: [p[0], 0.0, p[1]],
            age: if view { 0.0 } else { 0.1 },
            ..Seen::default()
        }
    }
    fn hit_by(b: &mut Bot, i: usize, p: [f64; 2]) {
        b.struck([p[0], Stance::Stand.eye(), p[1]], i)
    }

    #[test]
    fn a_flanker_held_is_kept_while_its_hit_is_fresh_against_another_out_of_view() {
        let (a, sh) = ([0.0, -15.0], [0.0, 20.0]);
        let picks = threats(&[a, sh], 400, |k, b| {
            if k == 0 {
                show(b, 1, a, false);
                show(b, 2, sh, false)
            }
            if k == 0 || k == 10 {
                hit_by(b, 2, sh)
            }
            if k == 150 {
                hit_by(b, 1, a);
                hit_by(b, 2, sh)
            }
            if k == 166 {
                hit_by(b, 1, a)
            }
        });
        assert_eq!(picks[149], Some(2), "the scene: the flanker was not held");
        let kept = (150..150 + 127).all(|k| picks[k] == Some(2));
        assert!(kept, "left the flanker within SHOT_BY of its hit: {:?}", &picks[150..280]);
        assert_eq!(picks[399], Some(1), "the body that hit it twice never took over");
    }

    #[test]
    fn a_better_class_takes_over_only_once_the_threat_has_been_held_its_dwell() {
        let (a, s) = ([0.0, -20.0], [15.0, 15.0]);
        for notice in [true, false] {
            let picks = threats(&[a, s], 80, |k, b| {
                show(b, 1, a, true);
                if k == 0 {
                    (show(b, 2, s, false), b.force_notice(Some(notice)));
                }
                if k == 1 || k == 2 {
                    hit_by(b, 2, s)
                }
            });
            let at = (DWELL / TICK) as usize;
            assert_eq!(
                (picks[0], picks[at - 1], picks[at]),
                (Some(1), Some(1), Some(2)),
                "noticed {notice}: picks about the dwell: {picks:?}"
            );
        }
    }

    #[test]
    fn a_same_class_challenger_takes_over_with_two_more_hits_and_not_with_one() {
        let (a, s) = ([0.0, -20.0], [10.0, -20.0]);
        for (more, wins) in [(2, false), (3, true)] {
            let picks = threats(&[a, s], 100, |k, b| {
                show(b, 1, a, true);
                show(b, 2, s, true);
                if k == 1 {
                    hit_by(b, 1, a)
                }
                if (2..2 + more).contains(&k) {
                    hit_by(b, 2, s)
                }
            });
            let to = picks.iter().position(|&p| p == Some(2));
            assert_eq!(to.is_some(), wins, "{more} hits against one: picks {picks:?}");
            if wins {
                assert_eq!(to, Some((DWELL / TICK) as usize), "took over before or long after the dwell")
            }
        }
    }

    #[test]
    fn a_first_hit_from_out_of_view_starts_no_turn_while_the_target_hitting_it_blinks_out_of_view() {
        let (a, s) = ([0.0, -20.0], [0.0, 20.0]);
        let picks = threats(&[a, s], 40, |k, b| {
            show(b, 1, a, !(10..25).contains(&k));
            if k == 1 {
                hit_by(b, 1, a)
            }
            if k == 12 {
                hit_by(b, 2, s)
            }
            assert!(b.turning.is_none() || k <= 12, "turned on tick {k}");
        });
        assert!(picks[1..].iter().all(|&p| p == Some(1)), "left its target: {picks:?}");
    }

    #[test]
    fn a_body_hitting_it_in_view_is_taken_while_a_much_nearer_threat_is_held() {
        let a = 1.0f64;
        let (hitter, quiet, third) = ([0.0, -15.0], [8.0 * a.sin(), -8.0 * a.cos()], [-3.0 * a.sin(), -3.0 * a.cos()]);
        let mut bad = Vec::new();
        for after in [1usize, 10, 30, 50] {
            let mut took = None;
            let picks = threats(&[hitter, quiet, third], (5.0 / TICK) as usize, |k, b| {
                show(b, 1, hitter, true);
                show(b, 2, quiet, true);
                if k % 16 == 0 {
                    hit_by(b, 1, hitter)
                }
                if took.is_none() && b.target == Some(2) {
                    took = Some(k)
                }
                if let Some(k0) = took.filter(|&k0| k >= k0 + after) {
                    show(b, 3, third, true);
                    if (k - k0 - after) % 8 == 0 {
                        hit_by(b, 3, third)
                    }
                }
            });
            let Some(k0) = took else {
                bad.push((after, None));
                continue;
            };
            let first = k0 + after;
            let to = picks[first..].iter().position(|&p| p == Some(3));
            println!("THIRD {after} ticks into the hold: taken {to:?} ticks after its first hit");
            if to.is_none_or(|t| t > 8) {
                bad.push((after, to))
            }
        }
        assert!(bad.is_empty(), "(ticks into the hold, ticks to take the third after its first hit): {bad:?}");
    }

    #[test]
    fn a_much_nearer_threat_out_of_view_for_a_blink_is_not_swung_from() {
        let a = 1.0f64;
        let (hitter, quiet) = ([0.0, -15.0], [8.0 * a.sin(), -8.0 * a.cos()]);
        let every = (2.0 / TICK) as usize;
        let mut bad = Vec::new();
        for phase in [0usize, 37, 70, 101] {
            let picks = threats(&[hitter, quiet], (12.0 / TICK) as usize, |k, b| {
                show(b, 1, hitter, true);
                show(b, 2, quiet, (k + phase) % every >= 4);
                if k % 16 == 0 {
                    hit_by(b, 1, hitter)
                }
            });
            println!("POST at {phase}: {} switches", switches(&picks));
            if switches(&picks) > 2 {
                bad.push((phase, switches(&picks)))
            }
        }
        assert!(bad.is_empty(), "(phase of the post, switches in 12 s): {bad:?}");
    }

    #[test]
    fn a_much_nearer_threat_gone_from_view_for_good_is_let_go_at_once() {
        let a = 1.0f64;
        let (hitter, quiet, at) = ([0.0, -15.0], [8.0 * a.sin(), -8.0 * a.cos()], 200usize);
        let picks = threats(&[hitter, quiet], at + 60, |k, b| {
            show(b, 1, hitter, true);
            show(b, 2, quiet, k < at);
            if k % 16 == 0 {
                hit_by(b, 1, hitter)
            }
        });
        assert_eq!(picks[at - 1], Some(2), "the quiet body was not its threat: {picks:?}");
        let back = picks[at..].iter().position(|&p| p == Some(1));
        assert!(
            back.is_some_and(|t| t <= (REGAIN / TICK) as usize + 1),
            "let go {back:?} ticks after it dropped from view"
        );
    }

    #[test]
    fn a_much_nearer_threat_gone_from_view_inside_the_hold_gives_back_the_body_it_left() {
        let a = 1.0f64;
        let (hitter, quiet) = ([0.0, -15.0], [8.0 * a.sin(), -8.0 * a.cos()]);
        let mut bad = Vec::new();
        for after in [2usize, 10, 30] {
            let mut took = None;
            let picks = threats(&[hitter, quiet], (5.0 / TICK) as usize, |k, b| {
                if took.is_none() && b.target == Some(2) {
                    took = Some(k)
                }
                show(b, 1, hitter, true);
                show(b, 2, quiet, took.is_none_or(|k0| k < k0 + after));
                if k % 16 == 0 {
                    hit_by(b, 1, hitter)
                }
            });
            let Some(k0) = took else {
                bad.push((after, None));
                continue;
            };
            let back = picks[k0 + after..].iter().position(|&p| p == Some(1));
            println!("DROPPED {after} ticks into the hold: hitter taken back {back:?} ticks after");
            if back.is_none_or(|t| t > (REGAIN / TICK) as usize + 2) {
                bad.push((after, back))
            }
        }
        assert!(bad.is_empty(), "(ticks into the hold, ticks to take the hitter back): {bad:?}");
    }

    #[test]
    fn a_shooter_out_of_view_hitting_again_and_again_takes_over_from_a_much_nearer_quiet_body() {
        let shooter = [0.0, 15.0];
        let mut bad = Vec::new();
        for (quiet, heard) in [(4.0, None), (6.0, None), (8.0, None), (5.0, Some(9.0))] {
            for notice in [true, false] {
                let s = heard.map_or(shooter, |d| [0.0, d]);
                let picks = threats(&[[0.0, -quiet], s], 100, |k, b| {
                    show(b, 1, [0.0, -quiet], true);
                    if k == 0 {
                        b.force_notice(Some(notice))
                    }
                    if k == 0 && heard.is_some() {
                        show(b, 2, s, false)
                    }
                    if k % 16 == 1 {
                        hit_by(b, 2, s)
                    }
                });
                let to = picks.iter().position(|&p| p == Some(2));
                println!("QUIET {quiet} m, shooter {heard:?}, noticed {notice}: taken at {to:?}");
                if picks[0] != Some(1) || to != Some((DWELL / TICK) as usize) {
                    bad.push((quiet, heard, picks[0], to))
                }
            }
        }
        assert!(bad.is_empty(), "(quiet body m, heard shooter m, first pick, shooter taken at): {bad:?}");
    }

    #[test]
    fn a_new_holder_of_a_seat_inherits_no_much_nearer_block() {
        let mut b = Bot::steady(3);
        (b.seen, b.heard, b.place_in, b.foes, b.won_near) =
            (vec![Seen::default(); 3], vec![Heard::default(); 3], vec![0.0; 3], vec![NO_FOE; 3], Some(1));
        b.forget(2);
        assert_eq!(b.won_near, Some(1), "forgetting another seat cleared the block");
        b.forget(1);
        assert_eq!(b.won_near, None, "the new holder of the seat inherited the block");
    }
    fn on_open_ground(shot: bool, set: impl Fn(&mut Bot)) -> (Phase, &'static str) {
        let (phase, why, _) = on_ground(Vec::new(), shot, |b, _| set(b));
        (phase, why)
    }
    fn on_ground(
        boxes: Vec<crate::movement::Bx>,
        shot: bool,
        set: impl Fn(&mut Bot, &mut Player),
    ) -> (Phase, &'static str, PlayerInput) {
        use crate::nav::NAV;
        use crate::player::player_spawn;
        let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -30.0, 30.0, -30.0, 30.0, &NAV);
        let body = |id: f64, z: f64| player_spawn(id, 0.0, 0.0, z, false);
        let (foe, behind, mut me) = (body(1.0, -20.0), body(2.0, 15.0), body(3.0, 0.0));
        let others = [
            Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
            Some(Body { mv: &behind.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
            None,
        ];
        let mut b = Bot::steady(7);
        (b.seen, b.foes) = (vec![Seen::default(); 3], vec![NO_FOE; 3]);
        b.seen[0] = Seen { notice: 1.0, known: true, at: [0.0, 0.0, -20.0], age: 0.0, ..Seen::default() };
        if shot {
            (b.seen[1].known, b.seen[1].at, b.foes[1].hit, b.foes[1].ages[0]) = (true, [0.0, 0.0, 15.0], 0.3, 0.3)
        }
        (b.fresh, b.target, b.against) = (false, Some(0), Some(0));
        (b.aim.yaw, b.aim.pitch) = toward(eye_point(&me.mv, 0.0, &w), [0.0, Stance::Stand.eye(), -20.0]);
        set(&mut b, &mut me);
        let mut may = true;
        let out = b.think(&w, &nav, HOME, &me, 2, &others, 1, &mut may, &BOT);
        (b.phase, b.why, out)
    }

    #[test]
    fn a_bot_shot_from_a_body_just_gone_keeps_its_strafe_side_or_stands_inside_the_burst() {
        let fired = |b: &mut Bot, _: &mut Player| {
            (b.side, b.since_shot, b.seen[0].age, b.foes[0].gone, b.foes[0].hit) = (-1.0, 0.05, TICK, 0.0, 0.3)
        };
        let (_, why, open) = on_ground(Vec::new(), false, fired);
        assert!(why == "out:blink-off-line" && open.right < -0.5, "with room it did not step left: {why} {open:?}");
        let (_, why, walled) =
            on_ground(vec![crate::movement::Bx { min: [-2.0, 0.0, -3.0], max: [-0.6, 3.0, 3.0] }], false, fired);
        assert!(
            why == "out:blink-off-line" && walled.right <= 0.0,
            "walled on its side it stepped the other way: {why} {walled:?}"
        );
    }

    #[test]
    fn a_bot_arriving_where_a_shooter_out_of_view_sees_it_does_not_stop_there_to_fire() {
        let arrive = |b: &mut Bot| {
            (b.phase, b.cover, b.hide, b.phase_for, b.engaged) =
                (Phase::Move, Some([0.0, 0.0, 0.0]), false, TICK / 2.0, true)
        };
        let (shot, quiet) = (on_open_ground(true, arrive), on_open_ground(false, arrive));
        println!("ARRIVING: shot {shot:?}, quiet {quiet:?}");
        assert!(!matches!(shot.0, Phase::Settle | Phase::Burst), "stopped to fire in the shooter's view: {shot:?}");
        assert_eq!(quiet.0, Phase::Settle, "with nobody else about it did not stop to fire: {quiet:?}");
    }

    #[test]
    fn a_bot_whose_target_comes_back_into_view_where_a_shooter_out_of_view_sees_it_does_not_stop_there_to_fire() {
        let pause = |b: &mut Bot| (b.phase, b.phase_for, b.engaged) = (Phase::Pause, 5.0, false);
        let (shot, quiet) = (on_open_ground(true, pause), on_open_ground(false, pause));
        println!("BACK IN VIEW: shot {shot:?}, quiet {quiet:?}");
        assert!(!matches!(shot.0, Phase::Settle | Phase::Burst), "stopped to fire in the shooter's view: {shot:?}");
        assert!(
            matches!(quiet.0, Phase::Settle | Phase::Burst),
            "with nobody else about it did not stop to fire: {quiet:?}"
        );
    }

    #[test]
    fn a_bot_arriving_from_a_step_aside_with_no_cover_stops_to_fire() {
        let stepped = |b: &mut Bot| {
            (b.phase, b.cover, b.hide, b.phase_for, b.engaged) = (Phase::Move, None, false, TICK / 2.0, true)
        };
        let shot = on_open_ground(true, stepped);
        assert_eq!(shot.0, Phase::Settle, "stepped about again without firing: {shot:?}");
    }

    #[test]
    fn a_bot_holding_at_its_spot_hit_from_out_of_view_by_another_body_moves() {
        use crate::movement::Bx;
        for bx in [
            vec![Bx { min: [-3.0, 0.0, -6.0], max: [3.0, 3.0, -5.0] }],
            vec![
                Bx { min: [-3.0, 0.0, -6.0], max: [3.0, 3.0, -5.0] },
                Bx { min: [1.0, 0.0, 2.0], max: [4.0, 3.0, 3.0] },
            ],
        ] {
            let held = |b: &mut Bot, _: &mut Player| {
                (b.phase, b.phase_for, b.cover, b.hide, b.engaged) =
                    (Phase::Move, 1.5, Some([0.0, 0.0, 0.0]), false, true);
                (b.seen[0].age, b.foes[0].gone) = (0.2, 0.2);
                b.struck([0.0, Stance::Stand.eye(), 15.0], 1);
            };
            let (phase, why, out) = on_ground(bx.clone(), true, held);
            assert!(
                out.forward != 0.0 || out.right != 0.0,
                "{} boxes: stood in the shooter's line ({phase:?} {why})",
                bx.len()
            );
        }
    }

    #[test]
    fn a_bot_lining_up_at_its_spot_hit_from_behind_by_another_body_moves() {
        let (phase, why, out) = on_ground(vec![], true, |b, _| {
            (b.phase, b.phase_for, b.cover, b.hide, b.engaged) = (Phase::Move, 1.5, Some([0.0, 0.0, 0.0]), false, true);
            b.seen[0].notice = 0.3;
            b.struck([0.0, Stance::Stand.eye(), 15.0], 1);
        });
        assert!(out.forward != 0.0 || out.right != 0.0, "stood in the shooter's line ({phase:?} {why})");
    }

    #[test]
    fn a_bot_lining_up_puts_off_its_targets_hits_for_a_reaction_at_most() {
        use crate::input::packed;
        use crate::nav::NAV;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        use std::f64::consts::PI;
        let w = World { floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -30.0, 30.0, -30.0, 30.0, &NAV);
        let m = Match { world: &w, seed: 7 };
        let foe = player_spawn(1.0, 0.0, 0.0, -20.0, false);
        let threat = eye_point(&foe.mv, PI, &w);
        let mut late = Vec::new();
        for seed in 1..=8u32 {
            let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
            me.mv.grounded = true;
            let mut b = Bot::steady(seed);
            (b.seen, b.heard, b.place_in, b.foes) =
                (vec![Seen::default(); 2], vec![Heard::default(); 2], vec![0.0; 2], vec![NO_FOE; 2]);
            b.seen[0] = Seen { notice: 0.3, known: true, at: [0.0, 0.0, -20.0], age: 0.0, ..Seen::default() };
            (b.fresh, b.target, b.against, b.engaged) = (false, Some(0), Some(0), true);
            (b.phase, b.phase_for, b.cover, b.hide, b.peek) = (Phase::Move, 3.0, Some([0.0, 0.0, 0.0]), false, None);
            (b.aim.yaw, b.aim.pitch) = toward(eye_point(&me.mv, 0.0, &w), threat);
            let mut off = None;
            for tick in 1..=(2.5 / TICK) as u32 {
                b.seen[0].notice = b.seen[0].notice.min(0.3);
                if tick % 8 == 1 {
                    b.struck(threat, 0)
                }
                let others = [
                    Some(Body { mv: &foe.mv, yaw: PI, pitch: 0.0, facing: PI, gait: Default::default(), shot: 0.0 }),
                    None,
                ];
                let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
                assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
                if b.why == "threat:hit-unseen" || me.mv.x.hypot(me.mv.z) > 0.5 {
                    off = Some(tick as f64 * TICK);
                    break;
                }
            }
            if off.is_none_or(|t| t > REACT_DELAY[1] + 8.0 * TICK + 0.4) {
                late.push((seed, off))
            }
        }
        assert!(
            late.is_empty(),
            "stood under its target's fire past a reaction and its next hit (seed, off at s): {late:?}"
        );
    }

    #[test]
    fn a_bot_coming_out_after_a_peek_hit_answers_its_targets_hits_after_a_reaction() {
        use crate::input::packed;
        use crate::nav::NAV;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        use std::f64::consts::PI;
        let w = World { floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -30.0, 30.0, -30.0, 30.0, &NAV);
        let m = Match { world: &w, seed: 7 };
        let foe = player_spawn(1.0, 0.0, 0.0, -20.0, false);
        let threat = eye_point(&foe.mv, PI, &w);
        let mut late = Vec::new();
        for seed in 1..=8u32 {
            let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
            me.mv.grounded = true;
            let mut b = Bot::steady(seed);
            (b.seen, b.heard, b.place_in, b.foes) =
                (vec![Seen::default(); 2], vec![Heard::default(); 2], vec![0.0; 2], vec![NO_FOE; 2]);
            b.seen[0] = Seen { notice: 0.3, known: true, at: [0.0, 0.0, -20.0], age: 0.0, ..Seen::default() };
            (b.fresh, b.target, b.against, b.engaged, b.peek_hit) = (false, Some(0), Some(0), true, true);
            let spot = Some([12.0, 0.0, 0.0]);
            (b.phase, b.phase_for, b.cover, b.hide, b.peek) = (Phase::Move, 3.0, spot, false, None);
            (b.aim.yaw, b.aim.pitch) = toward(eye_point(&me.mv, 0.0, &w), threat);
            let mut off = None;
            for tick in 1..=(2.0 / TICK) as u32 {
                b.seen[0].notice = b.seen[0].notice.min(0.3);
                if tick % 8 == 1 {
                    b.struck(threat, 0)
                }
                let others = [
                    Some(Body { mv: &foe.mv, yaw: PI, pitch: 0.0, facing: PI, gait: Default::default(), shot: 0.0 }),
                    None,
                ];
                let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
                assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
                if b.why == "threat:hit-unseen" || b.cover != spot {
                    off = Some(tick as f64 * TICK);
                    break;
                }
            }
            if off.is_none_or(|t| t > REACT_DELAY[1] + 8.0 * TICK + 0.1) {
                late.push((seed, off))
            }
        }
        assert!(
            late.is_empty(),
            "took its target's hits on its way out past a reaction and its next hit (seed, answered at s): {late:?}"
        );
    }

    #[test]
    fn a_bot_hit_at_its_peek_spot_by_its_target_breaks_off() {
        use crate::input::packed;
        use crate::movement::Bx;
        use crate::nav::NAV;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        use std::f64::consts::PI;
        let foe = player_spawn(1.0, 0.0, 0.0, -20.0, false);
        let mut faults = Vec::new();
        for (bx, spot) in [
            (Bx { min: [-4.0, 0.0, -2.0], max: [-0.6, 3.0, -1.0] }, [0.0, 0.0]),
            (Bx { min: [-3.0, 0.0, -7.0], max: [3.0, 3.0, -5.0] }, [3.8, -4.0]),
        ] {
            let w = World { boxes: vec![bx], floor: 0.0, terrain: None, ..Default::default() };
            let nav = Nav::build(&w, -30.0, 30.0, -30.0, 30.0, &NAV);
            let threat = eye_point(&foe.mv, PI, &w);
            let m = Match { world: &w, seed: 7 };
            for seed in 1..=24u32 {
                let mut me = player_spawn(2.0, spot[0], 0.0, spot[1], false);
                me.mv.grounded = true;
                let mut b = Bot::steady(seed);
                (b.seen, b.heard, b.place_in, b.foes) =
                    (vec![Seen::default(); 2], vec![Heard::default(); 2], vec![0.0; 2], vec![NO_FOE; 2]);
                b.seen[0] = Seen { notice: 1.0, known: true, at: [0.0, 0.0, -20.0], age: 0.0, ..Seen::default() };
                (b.fresh, b.target, b.against, b.engaged) = (false, Some(0), Some(0), true);
                (b.phase, b.phase_for, b.cover, b.hide, b.peek) =
                    (Phase::Settle, 0.0, Some([spot[0], 0.0, spot[1]]), false, None);
                (b.aim.yaw, b.aim.pitch) = toward(eye_point(&me.mv, 0.0, &w), threat);
                let (mut off_at, mut back_at, mut whys) = (None::<f64>, None::<f64>, Vec::new());
                for tick in 1..=(3.0 / TICK) as u32 {
                    if tick == 1 {
                        b.struck(threat, 0)
                    }
                    let others = [
                        Some(Body {
                            mv: &foe.mv,
                            yaw: PI,
                            pitch: 0.0,
                            facing: PI,
                            gait: Default::default(),
                            shot: 0.0,
                        }),
                        None,
                    ];
                    let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
                    assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
                    let t = tick as f64 * TICK;
                    if whys.last().is_none_or(|w: &(f64, &str, Phase)| (w.1, w.2) != (b.why, b.phase)) {
                        whys.push((t, b.why, b.phase))
                    }
                    let (from_spot, hidden) = (
                        (me.mv.x - spot[0]).hypot(me.mv.z - spot[1]),
                        hidden_from(&w, [me.mv.x, me.mv.y, me.mv.z], threat),
                    );
                    if off_at.is_none() && (from_spot > 0.5 || hidden) {
                        off_at = Some(t)
                    }
                    if off_at.is_some() && back_at.is_none() && from_spot < 0.3 && !hidden {
                        back_at = Some(t)
                    }
                }
                if off_at.is_none_or(|t| t > REACT_DELAY[1] + 0.4) {
                    faults.push(format!("{spot:?} seed {seed}: off the line at {off_at:?} s; {whys:?}"))
                } else if back_at.is_some_and(|t| t < 2.0) {
                    faults.push(format!(
                        "{spot:?} seed {seed}: off at {off_at:?} s, back out at the spot at {back_at:?} s; {whys:?}"
                    ))
                }
            }
        }
        assert!(faults.is_empty(), "{} of 48 stood on the line they were hit on:\n{}", faults.len(), faults.join("\n"));
    }

    #[test]
    fn a_bot_hit_from_out_of_view_mid_burst_moves_when_its_target_goes_from_view() {
        use crate::movement::Bx;
        for bx in [
            vec![Bx { min: [-3.0, 0.0, -6.0], max: [3.0, 3.0, -5.0] }],
            vec![
                Bx { min: [-3.0, 0.0, -6.0], max: [3.0, 3.0, -5.0] },
                Bx { min: [1.0, 0.0, 2.0], max: [4.0, 3.0, 3.0] },
            ],
        ] {
            for spot in [[0.0, 0.0, 0.0], [5.0, 0.0, 0.0]] {
                let firing = |b: &mut Bot, _: &mut Player| {
                    (b.phase, b.phase_for, b.left, b.since_shot, b.cover, b.hide, b.engaged) =
                        (Phase::Burst, 1.0, 2, 0.1, Some(spot), false, true);
                    (b.seen[0].age, b.foes[0].gone, b.foes[1].hit) = (TICK, 0.0, 0.1);
                };
                let (phase, why, out) = on_ground(bx.clone(), true, firing);
                assert!(
                    out.forward != 0.0 || out.right != 0.0,
                    "{} boxes, spot {spot:?}: stood in the shooter's line ({phase:?} {why})",
                    bx.len()
                );
            }
        }
    }

    #[test]
    fn a_bot_giving_up_its_run_with_its_shooter_out_of_view_does_not_hunt_into_it() {
        use crate::input::packed;
        use crate::movement::Bx;
        use crate::nav::NAV;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let w = World {
            boxes: vec![Bx { min: [-6.0, 0.0, -6.0], max: [6.0, 3.0, -5.0] }],
            floor: 0.0,
            terrain: None,
            ..Default::default()
        };
        let nav = Nav::build(&w, -30.0, 30.0, -30.0, 30.0, &NAV);
        let foe = player_spawn(1.0, 0.0, 0.0, -20.0, false);
        let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
        me.mv.grounded = true;
        let mut b = Bot::steady(7);
        (b.seen, b.heard, b.place_in, b.foes) =
            (vec![Seen::default(); 2], vec![Heard::default(); 2], vec![0.0; 2], vec![NO_FOE; 2]);
        b.seen[0] = Seen { notice: 1.0, known: true, at: [0.0, 0.0, -20.0], age: 0.5, ..Seen::default() };
        (b.foes[0].hit, b.foes[0].ages[0], b.foes[0].gone) = (0.5, 0.5, 0.5);
        (b.fresh, b.target, b.against, b.phase, b.cover, b.hide) =
            (false, Some(0), Some(0), Phase::Move, Some([8.0, 0.0, 4.0]), true);
        b.phase_for = b.time_for(BOT.hide, true);
        b.ran = Some(Run { s: 0.0, cap: Some(TICK / 2.0), there: None });
        let m = Match { world: &w, seed: 7 };
        let (mut gave, mut hunted, mut whys) = (None::<f64>, Vec::new(), Vec::new());
        for tick in 1..=(4.0 / TICK) as u32 {
            let others = [
                Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
                None,
            ];
            let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
            assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
            let t = tick as f64 * TICK;
            if gave.is_none() && b.reacts.run_capped > 0 {
                gave = Some(t)
            }
            if whys.last().is_none_or(|w: &(f64, &str, Phase)| (w.1, w.2) != (b.why, b.phase)) {
                whys.push((t, b.why, b.phase))
            }
            if gave.is_some_and(|g| t - g + 2.0 * TICK < BOT.hold[0]) && b.why == "out:hunt" {
                hunted.push((t, b.goal))
            }
        }
        assert!(gave.is_some(), "the run was never given up (s, why, phase): {whys:?}");
        assert!(
            hunted.is_empty(),
            "gave its run up at {gave:?} s, then hunted the shooter (s, goal): {hunted:?}; (s, why, phase): {whys:?}"
        );
    }

    #[test]
    fn a_bot_hit_by_its_target_and_a_shooter_out_of_view_with_no_cover_fights_on_where_it_is() {
        let pause = |b: &mut Bot| {
            (b.phase, b.phase_for, b.engaged) = (Phase::Pause, 5.0, false);
            (b.foes[0].hit, b.foes[0].ages[0]) = (0.3, 0.3)
        };
        let shot = on_open_ground(true, pause);
        assert!(matches!(shot.0, Phase::Settle | Phase::Burst), "stepped about while its target hit it: {shot:?}");
    }

    #[test]
    fn a_bot_back_in_view_judges_where_it_stands_not_an_old_spot() {
        use crate::movement::Bx;
        let bx = vec![Bx { min: [8.0, 0.0, 1.0], max: [12.0, 3.0, 2.0] }];
        for spot in [Some([10.0, 0.0, 0.5]), None] {
            let (phase, why, _) = on_ground(bx.clone(), true, |b, _| {
                (b.phase, b.phase_for, b.engaged, b.cover) = (Phase::Pause, 5.0, false, spot)
            });
            assert!(
                !matches!(phase, Phase::Settle | Phase::Burst),
                "old spot {spot:?}: stopped to fire in the shooter's view ({phase:?} {why})"
            );
        }
    }

    #[test]
    fn a_burst_on_the_move_fires_no_shot_on_the_tick_the_strafe_turns_back() {
        let burst = |side: f64| {
            on_ground(Vec::new(), false, |b, me| {
                (b.phase, b.phase_for, b.left, b.bursts, b.engaged, b.style, b.side, b.since_shot) =
                    (Phase::Burst, 1.5, 3, 2, true, Style::Run, side, SPELL);
                (me.mv.vx, me.ads) = (3.0, 1.0);
                let want = toward(eye_point(&me.mv, 0.0, &World::default()), [0.0, Stance::Stand.eye() * 0.72, -20.0]);
                for _ in 0..128 {
                    aim(&mut b.aim, Some(want), 0, &AIM, b.skill, &mut b.rng, TICK)
                }
            })
        };
        let (on, back) = (burst(1.0), burst(-1.0));
        assert!(on.2.buttons & FIRE != 0, "kept its strafe and fired nothing: {:?}", (on.0, on.1));
        assert!(back.2.buttons & FIRE == 0, "fired on the tick its strafe turned back: {:?}", (back.0, back.1));
    }

    #[test]
    fn a_shooter_let_go_long_ago_does_not_take_over_a_burst_when_another_is_let_go() {
        use crate::player::player_spawn;
        let w = World { floor: 0.0, terrain: None, ..Default::default() };
        let body = |id: f64, x: f64, z: f64| player_spawn(id, x, 0.0, z, false);
        let (a, b1, c, me) = (body(1.0, 0.0, -20.0), body(2.0, 5.0, -20.0), body(3.0, 0.0, 20.0), body(4.0, 0.0, 0.0));
        let eye = eye_point(&me.mv, 0.0, &w);
        let mut b = Bot::steady(7);
        (b.seen, b.foes) = (vec![Seen::default(); 3], vec![NO_FOE; 3]);
        let show = |b: &mut Bot, i: usize, p: [f64; 3], view: bool| {
            b.seen[i] = Seen {
                notice: if view { 1.0 } else { 0.0 },
                known: true,
                at: p,
                age: if view { 0.0 } else { 0.1 },
                ..Seen::default()
            }
        };
        show(&mut b, 0, [0.0, 0.0, -20.0], true);
        show(&mut b, 1, [5.0, 0.0, -20.0], false);
        show(&mut b, 2, [0.0, 0.0, 20.0], false);
        let all = [
            Some(Body { mv: &a.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
            Some(Body { mv: &b1.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
            Some(Body { mv: &c.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
        ];
        (b.target, b.phase, b.held, b.heed, b.foes[1].hit) =
            (Some(0), Phase::Burst, 10.0, vec![Heed { by: 1, wait: -1.0, sought: true }], 5.0);
        b.target = b.threat(&w, &all, &me.mv, &Default::default(), eye);
        (b.foes[1].calm, b.held, b.heed, b.foes[2].hit) =
            (60.0, 10.0, vec![Heed { by: 2, wait: -1.0, sought: true }], 0.5);
        show(&mut b, 2, [0.0, 0.0, 20.0], true);
        b.target = b.threat(&w, &all, &me.mv, &Default::default(), eye);
        let gone = [
            Some(Body { mv: &a.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
            Some(Body { mv: &b1.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
            None,
        ];
        (b.target, b.held, b.phase) = (Some(0), 10.0, Phase::Burst);
        b.target = b.threat(&w, &gone, &me.mv, &Default::default(), eye);
        show(&mut b, 1, [5.0, 0.0, -20.0], true);
        b.phase = Phase::Burst;
        assert_eq!(
            b.threat(&w, &gone, &me.mv, &Default::default(), eye),
            Some(0),
            "a shooter quiet for a minute pulled it off its burst"
        );
    }

    #[test]
    fn a_flanker_let_go_keeps_its_mark_when_another_noticed_flanker_dies() {
        use crate::player::player_spawn;
        let w = World { floor: 0.0, terrain: None, ..Default::default() };
        let body = |id: f64, x: f64, z: f64| player_spawn(id, x, 0.0, z, false);
        let (a, b1, c, me) = (body(1.0, 0.0, -20.0), body(2.0, 15.0, 0.0), body(3.0, 0.0, 20.0), body(4.0, 0.0, 0.0));
        let eye = eye_point(&me.mv, 0.0, &w);
        let mut b = Bot::steady(7);
        (b.seen, b.foes) = (vec![Seen::default(); 3], vec![NO_FOE; 3]);
        let show = |b: &mut Bot, i: usize, p: [f64; 3], view: bool| {
            b.seen[i] = Seen {
                notice: if view { 1.0 } else { 0.0 },
                known: true,
                at: p,
                age: if view { 0.0 } else { 0.1 },
                ..Seen::default()
            }
        };
        show(&mut b, 0, [0.0, 0.0, -20.0], true);
        show(&mut b, 1, [15.0, 0.0, 0.0], false);
        show(&mut b, 2, [0.0, 0.0, 20.0], false);
        let all = [
            Some(Body { mv: &a.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
            Some(Body { mv: &b1.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
            Some(Body { mv: &c.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
        ];
        let heed = |by: usize| Heed { by, wait: -1.0, sought: true };
        (b.target, b.phase, b.held, b.heed, b.foes[1].hit, b.foes[2].hit) =
            (Some(0), Phase::Burst, 10.0, vec![heed(1), heed(2)], 5.0, 0.5);
        b.target = b.threat(&w, &all, &me.mv, &Default::default(), eye);
        assert!(b.heeding(1).is_none() && b.heeding(2).is_some(), "seat 1 was not let go alone");
        let gone = [
            Some(Body { mv: &a.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
            Some(Body { mv: &b1.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
            None,
        ];
        b.target = b.threat(&w, &gone, &me.mv, &Default::default(), eye);
        for _ in 0..9 {
            b.phase = Phase::Burst;
            b.target = b.threat(&w, &gone, &me.mv, &Default::default(), eye)
        }
        show(&mut b, 1, [15.0, 0.0, 0.0], true);
        b.phase = Phase::Burst;
        assert_eq!(
            b.threat(&w, &gone, &me.mv, &Default::default(), eye),
            Some(1),
            "the flanker let go 10 ticks before was left at its side"
        );
    }

    #[test]
    fn a_new_holder_of_a_noticed_seat_is_noticed_at_once() {
        use crate::player::player_spawn;
        let w = World { floor: 0.0, terrain: None, ..Default::default() };
        let body = |id: f64, x: f64, z: f64| player_spawn(id, x, 0.0, z, false);
        let (a, b1, me) = (body(1.0, 0.0, -20.0), body(2.0, 15.0, 0.0), body(4.0, 0.0, 0.0));
        let eye = eye_point(&me.mv, 0.0, &w);
        let mut b = Bot::steady(7);
        b.force_notice(Some(true));
        (b.seen, b.heard, b.place_in, b.foes) =
            (vec![Seen::default(); 2], vec![Heard::default(); 2], vec![0.0; 2], vec![NO_FOE; 2]);
        b.seen[0] = Seen { notice: 1.0, known: true, at: [0.0, 0.0, -20.0], age: 0.0, ..Seen::default() };
        b.seen[1] = Seen { notice: 0.0, known: true, at: [15.0, 0.0, 0.0], age: 0.1, ..Seen::default() };
        let all = [
            Some(Body { mv: &a.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
            Some(Body { mv: &b1.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
        ];
        (b.target, b.phase, b.held, b.heed, b.foes[1].hit) =
            (Some(0), Phase::Burst, 10.0, vec![Heed { by: 1, wait: -1.0, sought: true }], 0.5);
        b.forget(1);
        b.seen[1] = Seen { notice: 0.0, known: true, at: [15.0, 0.0, 0.0], age: 0.1, ..Seen::default() };
        b.struck([15.0, Stance::Stand.eye(), 0.0], 1);
        b.target = b.threat(&w, &all, &me.mv, &Default::default(), eye);
        assert!(b.heeding(1).is_some(), "the new holder's hit was put off for the last holder's rest");
    }

    #[test]
    fn a_bot_hit_standing_in_the_open_is_never_left_upright_and_still() {
        let mag = gun_def(false, false).def.mag;
        for ammo in [mag, (mag * 0.5 - 2.0).floor()] {
            let mut over = Vec::new();
            for seed in 1..=40 {
                let ticks = duel_with(ammo, seed, 18.0, Some(Style::Stand), &[2], 4.0);
                let (mut run, mut most) = (0, 0);
                for t in &ticks[2..] {
                    if !t.2 && t.1 < 0.3 && t.4 != Phase::Move {
                        run += 1;
                        most = most.max(run)
                    } else {
                        run = 0
                    }
                }
                if most as f64 * TICK > 1.0 {
                    over.push((seed, most as f64 * TICK, ticks.last().unwrap().3))
                }
            }
            assert!(
                over.is_empty(),
                "ammo {ammo}: stood upright and still over a second after the hit (seed, s, style): {over:?}"
            );
        }
    }

    #[test]
    fn a_bot_taking_a_new_target_where_a_shooter_out_of_view_sees_it_does_not_stop_there_to_fire() {
        for was in [None, Some(2)] {
            let got =
                on_open_ground(true, |b| (b.target, b.against, b.engaged, b.phase) = (was, was, false, Phase::Settle));
            println!("NEW TARGET from {was:?}: {got:?}");
            assert!(
                !matches!(got.0, Phase::Settle | Phase::Burst),
                "from {was:?}: stopped to fire in the shooter's view: {got:?}"
            );
        }
    }

    fn hides_from(boxes: Vec<crate::movement::Bx>, me: [f64; 3], threat: [f64; 3], due: bool) -> (Bot, World, Nav) {
        use crate::nav::NAV;
        let w = World { boxes, floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -30.0, 30.0, -30.0, 30.0, &NAV);
        let mut b = Bot::steady(7);
        (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
        b.seen[0] = Seen { notice: 1.0, known: true, at: [threat[0], 0.0, threat[2]], age: 0.0, ..Seen::default() };
        (b.fresh, b.target, b.against, b.due) = (false, Some(0), Some(0), due);
        let mv = spawn(me[0], me[1], me[2]);
        (b.aim.yaw, b.aim.pitch) = toward(eye_point(&mv, 0.0, &w), threat);
        b.take_cover(&nav, &w, &mv, threat, true, &BOT);
        (b, w, nav)
    }
    #[test]
    fn a_hiding_spot_given_up_is_not_chosen_again_against_the_same_body() {
        let (mut b, w, nav) = hides_from(vec![CRATE_LEFT], [0.0; 3], ENEMY, true);
        let mv = spawn(0.0, 0.0, 0.0);
        let first = b.cover.filter(|_| b.hide).expect("no hiding spot behind the crate");
        b.give_up_run();
        b.take_cover(&nav, &w, &mv, ENEMY, true, &BOT);
        let again = b.cover.filter(|_| b.hide).is_some_and(|c| (c[0] - first[0]).hypot(c[2] - first[2]) < 0.5);
        assert!(!again, "the spot given up at {first:?} was chosen again: {:?}", b.cover);
        b.target = Some(1);
        b.take_cover(&nav, &w, &mv, ENEMY, true, &BOT);
        assert_eq!(b.cover, Some(first), "against another body the spot was not chosen");
    }

    #[test]
    fn a_hiding_spot_given_up_is_kept_from_the_body_it_hid_from_until_the_bot_has_been_away() {
        let (mut b, w, nav) = hides_from(vec![CRATE_LEFT], [0.0; 3], ENEMY, true);
        let mv = spawn(0.0, 0.0, 0.0);
        let first = b.cover.filter(|_| b.hide).expect("no hiding spot behind the crate");
        let chose = |b: &mut Bot, from: usize| {
            b.take_cover_from(&nav, &w, &mv, ENEMY, true, false, Some(from), &BOT);
            b.cover.filter(|_| b.hide).is_some_and(|c| (c[0] - first[0]).hypot(c[2] - first[2]) < 0.5)
        };
        assert!(chose(&mut b, 1), "the spot was not chosen against body 1");
        b.give_up_run();
        assert!(!chose(&mut b, 1), "the spot given up hiding from body 1 was chosen again against it");
        assert!(chose(&mut b, 0), "the spot given up hiding from body 1 was not chosen against its target");
        let (away, near) = (spawn(first[0] + GIVEN_UP_AWAY + 1.0, 0.0, first[2]), spawn(first[0] + 1.0, 0.0, first[2]));
        for _ in 0..(GIVEN_UP_LAPSE / TICK) as u32 - 1 {
            b.lapse_given_up(&away, &[])
        }
        b.lapse_given_up(&near, &[]);
        for _ in 0..(GIVEN_UP_LAPSE / TICK) as u32 - 1 {
            b.lapse_given_up(&away, &[])
        }
        assert!(!chose(&mut b, 1), "the ban lapsed though it came back near the spot");
        b.lapse_given_up(&away, &[]);
        assert!(chose(&mut b, 1), "the ban did not lapse after {GIVEN_UP_LAPSE} s away");
    }

    #[test]
    fn the_spots_about_a_hiding_spot_given_up_are_given_up_with_it() {
        let (mut b, w, _) = hides_from(vec![CRATE_LEFT], [0.0; 3], ENEMY, true);
        let first = b.cover.filter(|_| b.hide).expect("no hiding spot behind the crate");
        let from = b.hid_from.or(b.target);
        b.give_up_run();
        for d in [0.6, 0.9] {
            assert!(
                !b.may_take(&w, [first[0] + d, first[1], first[2]], false, false, from),
                "a spot {d} m from the one given up was taken"
            )
        }
        assert!(
            b.may_take(&w, [first[0] + 1.5, first[1], first[2]], false, false, from),
            "a spot 1.5 m off was given up too"
        );
    }

    #[test]
    fn a_run_given_up_keeps_the_spot_it_last_hid_at() {
        let (mut b, _, _) = hides_from(vec![CRATE_LEFT], [0.0; 3], ENEMY, true);
        b.den = Some([3.0, 0.0, 3.0]);
        b.give_up_run();
        assert_eq!((b.den, b.cover), (Some([3.0, 0.0, 3.0]), None));
    }

    #[test]
    fn a_hiding_spot_given_up_against_a_body_is_free_once_it_dies_or_its_seat_changes_hands() {
        let mv = spawn(0.0, 0.0, 0.0);
        let mut b = Bot::steady(5);
        b.given_up =
            vec![(Some(0), [1.0, 0.0, 0.0], 0.0), (Some(1), [2.0, 0.0, 0.0], 0.0), (None, [3.0, 0.0, 0.0], 0.0)];
        b.lapse_given_up(
            &mv,
            &[None, Some(Body { mv: &mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 })],
        );
        assert_eq!(
            b.given_up.iter().map(|g| g.0).collect::<Vec<_>>(),
            vec![Some(1), None],
            "the ban against the dead body 0 was kept"
        );
        b.forget(1);
        assert_eq!(b.given_up.iter().map(|g| g.0).collect::<Vec<_>>(), vec![None]);
    }

    #[test]
    fn a_run_up_a_slope_gets_there_within_its_cap() {
        use crate::input::packed;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        use crate::terrain::{Grid, TerrainSpec};
        let (grade, n) = (0.84, 61);
        let h = (0..n * n).map(|k| -((k % n + k / n) as f64 - 60.0) * grade / 2f64.sqrt()).collect();
        let grid = Grid::new(-30.0, -30.0, 1.0, n, n, h);
        let terrain = TerrainSpec {
            min_x: 1e3,
            max_x: 1e3,
            min_z: 1e3,
            max_z: 1e3,
            base: 0.0,
            fade: 0.0,
            hills: vec![],
            pads: vec![],
            stream: None,
            grid: Some(grid),
        };
        let w = World { floor: -100.0, terrain: Some(terrain), ..Default::default() };
        let m = Match { world: &w, seed: 7 };
        let d = 7.5 / 2f64.sqrt();
        let spot = [-d, terrain_height(w.terrain.as_ref().unwrap(), -d, -d), -d];
        let cap = run_cap(7.5, steepest(&w, [0.0; 3], spot));
        let mut me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
        let go = 1f64.atan2(1.0);
        let yaw = go - 0.75 * core::f64::consts::PI;
        let mut t = 0.0;
        while (me.mv.x - spot[0]).hypot(me.mv.z - spot[2]) > AT_SPOT {
            let input = PlayerInput {
                tick: (t / TICK) as u32,
                buttons: 0,
                stance: Stance::Stand,
                forward: (go - yaw).cos(),
                right: (yaw - go).sin(),
                yaw,
                pitch: 0.0,
            };
            assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
            t += TICK;
            assert!(t < 10.0, "never got there: at {:?}", [me.mv.x, me.mv.y, me.mv.z]);
        }
        assert!(t <= cap, "7.5 m up a slope of {grade} took {t:.2} s, its cap {cap:.2} s");
    }

    #[test]
    fn a_bot_that_gives_up_its_run_with_a_fresh_hit_steps_off_the_line() {
        let tall = crate::movement::Bx { min: [-8.0, 0.0, -6.0], max: [8.0, 4.0, -5.5] };
        let mut stood = Vec::new();
        for seed in 1..=6 {
            let ticks = hide_scene(
                vec![tall],
                [-2.5, 0.0, 0.0],
                SPOT,
                seed,
                run_cap(4.0, 0.0) + 1.0,
                |b, me| {
                    run_to_hide(b, me);
                    b.seen[0].age = 1.0;
                    b.foes[0].hit = 0.0
                },
                |mv| mv.x = mv.x.min(-1.0),
            );
            let Some(after) = ticks.iter().position(|t| !t.3) else {
                stood.push((seed, "never gave up"));
                continue;
            };
            if !ticks[after..].iter().any(|t| t.5 == "out:run-off-line") {
                stood.push((seed, ticks[after].5))
            }
        }
        assert!(stood.is_empty(), "no step off the line after the run was given up (seed, what it did): {stood:?}");
    }

    const ENEMY: [f64; 3] = [0.0, 10.0, -20.0];
    const CRATE_AHEAD: crate::movement::Bx =
        crate::movement::Bx { min: [1.0, 0.0, -2.5], max: [2.5, Stance::Crouch.eye() + 0.65, -1.5] };
    const CRATE_LEFT: crate::movement::Bx =
        crate::movement::Bx { min: [-4.5, 0.0, -0.5], max: [-2.5, Stance::Crouch.eye() + 0.95, 0.3] };

    #[test]
    fn reloading_in_view_a_bot_kept_off_its_nearest_cover_goes_to_the_next() {
        let (b, w, nav) = hides_from(vec![CRATE_AHEAD, CRATE_LEFT], [0.0; 3], ENEMY, true);
        let p = nav.near(0.0, 0.0, 0.0).unwrap();
        let near = cover(&nav, &w, p, ENEMY, COVER).map(|c| {
            let q = nav.places[c.hide as usize];
            [q.x, q.z]
        });
        println!("KEPT OFF NEAREST: nearest {near:?}, chose {:?} shied {}", b.cover, b.shied);
        assert!(near.is_some_and(|q| q[0] > 0.0), "the crate ahead is not the nearest cover: {near:?}");
        assert!(
            b.cover.is_some_and(|c| c[0] < -2.0 && hidden_from(&w, c, ENEMY)),
            "did not go to the crate on its left: {:?}",
            b.cover
        );
        assert!(!b.shied, "marked as keeping off with cover found");
        let (b, ..) = hides_from(vec![CRATE_AHEAD], [0.0; 3], ENEMY, true);
        assert!(b.cover.is_none() && b.shied, "walked at the enemy in its view to the crate ahead: {:?}", b.cover);
    }

    #[test]
    fn a_walk_hidden_from_its_first_step_is_not_seen_on_the_way() {
        use crate::movement::Bx;
        let w = World {
            boxes: vec![Bx { min: [-3.0, 0.0, -3.0], max: [1.4, 2.5, -2.0] }],
            floor: 0.0,
            terrain: None,
            ..Default::default()
        };
        let (me, to) = (spawn(2.0, 0.0, 0.0), [-1.5, 0.0, -1.6]);
        let eye = [0.0, Stance::Stand.eye(), -20.0];
        let seen =
            |f: f64| !hidden_at(&w, [me.x + (to[0] - me.x) * f, 0.0, me.z + (to[2] - me.z) * f], eye, Stance::Stand);
        println!("FIRST STEP: seen at 0 {}, 1/4 {}, 1/2 {}, 3/4 {}", seen(0.0), seen(0.25), seen(0.5), seen(0.75));
        assert!(seen(0.0), "the walk does not start in view");
        assert!(!walk_shown(&w, &me, to, eye), "a walk out of view from its first step counted as seen");
    }

    #[test]
    fn a_loaded_bot_hiding_from_a_shot_is_not_kept_off_cover_toward_the_shooter() {
        let (b, w, _) = hides_from(vec![CRATE_AHEAD], [0.0; 3], ENEMY, false);
        println!("LOADED: chose {:?} shied {}", b.cover, b.shied);
        assert!(
            b.cover.is_some_and(|c| hidden_from(&w, c, ENEMY)) && !b.shied,
            "stepped aside in the open: {:?}",
            b.cover
        );
    }

    #[test]
    fn reloading_in_a_nook_open_only_toward_the_enemy_a_bot_walks_to_cover() {
        use crate::movement::Bx;
        let nook = vec![
            Bx { min: [-1.3, 0.0, 0.0], max: [-0.3, 2.5, 1.6] },
            Bx { min: [1.0, 0.0, 0.0], max: [1.8, 2.5, 1.6] },
            Bx { min: [-1.3, 0.0, 0.8], max: [1.8, 2.5, 1.6] },
            Bx { min: [0.4, 0.0, -3.0], max: [2.0, 1.7, -2.2] },
        ];
        let (phase, why, out) = on_ground(nook, false, |b, me| {
            (me.mv.x, me.mv.z, me.gun.ammo) = (0.25, 0.25, 3.0);
            (b.phase, b.phase_for, b.cover, b.engaged, b.side) = (Phase::Move, 1.0, None, true, 1.0);
        });
        println!("NOOK: {phase:?} {why} forward {} right {}", out.forward, out.right);
        assert_eq!(why, "view:walk-hide", "stepped about in the enemy's view instead of walking to cover");
    }

    #[test]
    fn a_bot_hit_crouched_at_its_cover_that_takes_to_firing_on_the_move_does_not_stand_still() {
        let mag = gun_def(false, false).def.mag;
        let (mut over, mut runs) = (Vec::new(), 0);
        for seed in 1..=40 {
            let (ticks, _, _) = duel_set(mag, seed, 18.0, Some(Style::Crouch), &[40], 4.0, |b| {
                (b.crouch, b.cover) = (true, Some([0.0; 3]))
            });
            let Some(from) = ticks.iter().skip(40).position(|t| t.3 == Style::Run).map(|i| i + 40) else {
                continue;
            };
            runs += 1;
            let (mut run, mut most) = (0, 0);
            for t in &ticks[from..] {
                if !t.2 && t.1 < 0.3 && t.4 != Phase::Move {
                    run += 1;
                    most = most.max(run)
                } else {
                    run = 0
                }
            }
            if most as f64 * TICK > 0.25 {
                over.push((seed, most as f64 * TICK))
            }
        }
        println!("RUN AT COVER: {runs} switched, upright and still over 0.25 s {over:?}");
        assert!(runs > 0, "no seed switched to firing on the move");
        assert!(over.is_empty(), "stood upright and still after taking to firing on the move (seed, s): {over:?}");
    }

    #[test]
    fn a_way_aside_refused_inside_the_hold_is_not_marked_failed() {
        let (_, b, _) = duel_set(gun_def(false, false).def.mag, 1, 18.0, Some(Style::Run), &[], 0.5, |b| {
            (b.strafed, b.side, b.since_shot, b.steady) = (-1.0, 1.0, -0.2, 0.0)
        });
        println!(
            "REFUSED: way {:?} side {} strafed {} since {} why {} failed {:?}",
            b.way, b.side, b.strafed, b.since_shot, b.why, b.failed
        );
        assert!(b.failed.is_empty(), "a refused way was marked failed: {:?}", b.failed);
    }

    #[test]
    fn a_walk_to_cover_by_the_navs_way_follows_one_route() {
        let (mut b, w, nav) = hides_from(vec![CRATE_LEFT], [0.0; 3], ENEMY, true);
        let (mut at, mut routes) = ([0.0; 3], Vec::new());
        for _ in 0..40 {
            if hidden_from(&w, at, ENEMY) {
                break;
            }
            let Some(next) = b.way_to_cover(&nav, &w, &spawn(at[0], at[1], at[2]), ENEMY) else {
                break;
            };
            routes.push(b.hide_way.clone());
            at = next;
        }
        assert!(hidden_from(&w, at, ENEMY), "did not reach a hidden spot: {at:?}");
        assert!(
            !routes[0].is_empty() && routes.windows(2).all(|r| r[0] == r[1]),
            "the route was found again on the way: {} routes",
            routes.len()
        );
    }

    #[test]
    fn a_bot_off_its_kept_way_finds_the_way_again() {
        let (_, nav) = open_ground(vec![crate::movement::Bx { min: [-0.9, 0.0, -2.0], max: [-0.6, 3.0, 2.0] }]);
        let at = |q: u32| {
            let q = nav.places[q as usize];
            [q.x, q.y, q.z]
        };
        let (from, end, off) =
            (nav.near(0.0, 0.0, 0.0).unwrap(), nav.near(-1.5, 0.0, 0.0).unwrap(), nav.near(1.0, 0.0, 0.0).unwrap());
        let mut b = Bot::steady(1);
        b.hide_way = nav.route_with(from, end, 0, false).unwrap();
        assert!(
            !nav.straight(from, end) && !b.hide_way.contains(&off),
            "the scene: the spot is straight on, or a metre east is on the way"
        );
        let next = b.way_point(&nav, &spawn(1.0, 0.0, 0.0), at(end));
        let n = nav.near(next[0], next[1], next[2]).unwrap();
        assert!(
            next != at(end) && (n == off || nav.straight(off, n)),
            "walked straight at the spot from off its way: next {next:?}"
        );
    }

    #[test]
    fn a_run_begun_off_its_kept_way_is_measured_by_the_way() {
        let (_, nav) = open_ground(vec![crate::movement::Bx { min: [-0.9, 0.0, -2.0], max: [-0.6, 3.0, 2.0] }]);
        let at = |q: u32| {
            let q = nav.places[q as usize];
            [q.x, q.y, q.z]
        };
        let (from, end) = (nav.near(0.0, 0.0, 0.0).unwrap(), nav.near(-1.5, 0.0, 0.0).unwrap());
        let mut b = Bot::steady(1);
        b.hide_way = nav.route_with(from, end, 0, false).unwrap();
        let flat = |a: [f64; 3], c: [f64; 3]| (a[0] - c[0]).hypot(a[2] - c[2]);
        let me = [1.0, 0.0, 0.0];
        let by_way = flat(me, at(b.hide_way[0])) + b.hide_way.windows(2).map(|s| flat(at(s[0]), at(s[1]))).sum::<f64>();
        let left = b.walk_left(&nav, me, at(end));
        assert!(
            !b.hide_way.contains(&nav.near(me[0], me[1], me[2]).unwrap()) && by_way > flat(me, at(end)) + 1.0,
            "the scene: on the way, or the way is not round the wall"
        );
        assert!(
            (left - by_way).abs() < 1e-9,
            "measured {left:.2} m, the way there is {by_way:.2} m, straight {:.2} m",
            flat(me, at(end))
        );
    }

    #[test]
    fn a_bot_coming_out_of_a_nook_walks_the_way_round_to_where_it_sees() {
        let wall = |x0: f64, z0: f64, x1: f64, z1: f64| crate::movement::Bx { min: [x0, 0.0, z0], max: [x1, 3.0, z1] };
        let (w, nav) =
            open_ground(vec![wall(-1.5, -0.3, 1.5, 0.0), wall(-1.5, 0.0, -1.2, 2.0), wall(1.2, 0.0, 1.5, 2.0)]);
        let threat = [0.0, Stance::Stand.eye(), -15.0];
        let mut b = Bot::steady(1);
        (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
        b.seen[0] = Seen { notice: 1.0, known: true, at: [threat[0], 0.0, threat[2]], age: 0.0, ..Seen::default() };
        (b.fresh, b.target, b.against, b.phase) = (false, Some(0), Some(0), Phase::Move);
        let hide = [0.0, 0.0, 0.8];
        (b.cover, b.hide) = (Some(hide), true);
        b.come_out(&nav, &w, threat, &BOT);
        let to = b.cover.filter(|_| !b.hide).expect("the scene: came out nowhere");
        let (from, q) = (nav.near(hide[0], hide[1], hide[2]).unwrap(), nav.near(to[0], to[1], to[2]).unwrap());
        assert!(!nav.straight(from, q), "the scene: the place it sees from is straight on: {to:?}");
        let next = b.way_point(&nav, &spawn(hide[0], hide[1], hide[2]), to);
        let n = nav.near(next[0], next[1], next[2]).unwrap();
        assert!(nav.links[from as usize].contains(&n), "walked straight at {to:?} from the nook: next {next:?}");
    }

    #[test]
    fn a_bot_in_a_nook_with_no_place_in_reach_that_sees_comes_out_where_it_hid() {
        let wall = |x0: f64, z0: f64, x1: f64, z1: f64| crate::movement::Bx { min: [x0, 0.0, z0], max: [x1, 3.0, z1] };
        let (w, nav) = open_ground(vec![
            wall(-1.5, -0.3, 1.5, 0.0),
            wall(-1.5, 0.0, -1.2, 2.0),
            wall(1.2, 0.0, 1.5, 2.0),
            wall(-20.0, -8.6, 20.0, -8.3),
        ]);
        let threat = [0.0, Stance::Stand.eye(), -10.0];
        let mut b = Bot::steady(1);
        (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
        b.seen[0] = Seen { notice: 1.0, known: true, at: [threat[0], 0.0, threat[2]], age: 0.0, ..Seen::default() };
        (b.fresh, b.target, b.against, b.phase) = (false, Some(0), Some(0), Phase::Move);
        let hide = [0.0, 0.0, 0.8];
        (b.cover, b.hide) = (Some(hide), true);
        b.come_out(&nav, &w, threat, &BOT);
        assert!(
            !b.hide && b.cover == Some(hide) && b.phase_for > WAIT,
            "stayed down: hide {}, cover {:?}, for {:.2} s",
            b.hide,
            b.cover,
            b.phase_for
        );
    }

    #[test]
    fn a_bot_finding_no_cover_from_a_noticed_flanker_looks_again_only_each_wait() {
        use crate::nav::NAV;
        use crate::player::player_spawn;
        let w = World { floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -30.0, 30.0, -30.0, 30.0, &NAV);
        let foe = player_spawn(1.0, 0.0, 0.0, -20.0, false);
        let me = player_spawn(2.0, 0.0, 0.0, 0.0, false);
        let flanker = player_spawn(3.0, 0.0, 0.0, 20.0, false);
        let others = [
            Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
            None,
            Some(Body {
                mv: &flanker.mv,
                yaw: std::f64::consts::PI,
                pitch: 0.0,
                facing: std::f64::consts::PI,
                gait: Default::default(),
                shot: 0.0,
            }),
        ];
        let mut b = Bot::steady(3);
        (b.seen, b.foes) = (vec![Seen::default(); 3], vec![NO_FOE; 3]);
        b.seen[0] = Seen { notice: 1.0, known: true, at: [0.0, 0.0, -20.0], age: 0.0, ..Seen::default() };
        b.seen[2] = Seen { notice: 1.0, known: true, at: [0.0, 0.0, 20.0], age: 0.1, ..Seen::default() };
        (b.fresh, b.target, b.against, b.engaged) = (false, Some(0), Some(0), true);
        (b.foes[0].hit, b.foes[2].hit) = (0.5, 0.5);
        b.heed.push(Heed { by: 2, wait: 0.0, sought: false });
        let looks = (0..(0.5 / TICK) as u32)
            .filter(|&tick| {
                b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
                b.seek_in > WAIT - 1.5 * TICK
            })
            .count();
        assert!(b.heed.iter().any(|h| h.by == 2 && !h.sought), "the scene: the flanker's notice was sought or dropped");
        let most = (0.5 / WAIT).ceil() as usize + 1;
        assert!(
            (2..=most).contains(&looks),
            "looked for cover from the flanker {looks} times in 0.5 s (from 2 to {most})"
        );
    }

    #[test]
    fn a_body_inside_hunt_straight_is_hunted_at_its_own_place_and_one_past_it_from_the_side() {
        let mut b = Bot::steady(1);
        b.hunt_side = 1.0;
        let (w, nav) = open_ground(vec![]);
        let me = spawn(0.0, 0.0, 0.0);
        let (inside, past) = ([0.0, 0.0, -(HUNT_STRAIGHT - 0.05)], [0.0, 0.0, -(HUNT_STRAIGHT + 0.05)]);
        assert_eq!(b.hunt_to(&nav, &w, &me, inside), inside);
        assert!(b.hunt_to(&nav, &w, &me, past)[0] > 2.0, "hunted a body past {HUNT_STRAIGHT} m head on");
    }

    #[test]
    fn with_no_way_to_its_side_point_a_bot_hunts_the_body_at_its_own_place_and_lets_both_go_with_the_body() {
        use crate::player::player_spawn;
        let (w, nav) = open_ground(vec![]);
        let mut me = player_spawn(3.0, 0.0, 0.0, 0.0, false);
        me.mv.grounded = true;
        let foe = player_spawn(1.0, 0.0, 0.0, 25.0, false);
        let others =
            [Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }), None];
        let at = [0.0, -3.0, -20.0];
        let set = |b: &mut Bot| {
            b.hunt_side = 1.0;
            (b.seen, b.heard, b.place_in, b.foes) =
                (vec![Seen::default(); 2], vec![Heard::default(); 2], vec![0.0; 2], vec![NO_FOE; 2]);
            b.seen[0] = Seen { notice: 1.0, known: true, at, age: 5.0, ..Seen::default() };
            (b.fresh, b.target, b.against) = (false, Some(0), Some(0));
        };
        let mut b = Bot::steady(7);
        set(&mut b);
        assert_ne!(b.hunt_to(&nav, &w, &me.mv, at), at, "the side point is not taken");
        b.think(&w, &nav, HOME, &me, 1, &others, 1, &mut true, &BOT);
        assert!(
            b.why == "out:hunt" && b.hunt_flat == Some(0),
            "no way to the side point did not turn it to the body's own place: {} {:?}",
            b.why,
            b.hunt_flat
        );
        for tick in 2..=64 {
            b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
        }
        assert!(
            !b.seen[0].known && b.hunt_flat.is_none(),
            "kept the side point it gave up after letting the body go: {:?}",
            b.hunt_flat
        );
        let mut b = Bot::steady(7);
        set(&mut b);
        b.hunt_flat = Some(0);
        b.forget(0);
        assert_eq!(b.hunt_flat, None, "kept hunting a seat's new holder head on");
        b.hunt_flat = Some(0);
        b.placed();
        b.think(&w, &nav, HOME, &me, 1, &others, 2, &mut true, &BOT);
        assert_eq!(b.hunt_flat, None, "a new life kept the last one's side point given up");
    }

    #[test]
    fn a_held_burst_fires_every_round_it_drew() {
        use crate::input::packed;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let w = World { floor: 0.0, terrain: None, ..Default::default() };
        let nav = Nav::build(&w, -30.0, 30.0, -50.0, 30.0, &crate::nav::NAV);
        let m = Match { world: &w, seed: 7 };
        let body = |id: f64, z: f64| player_spawn(id, 0.0, 0.0, z, false);
        let mut bursts = Vec::new();
        for (seed, far) in (1..=8).flat_map(|s| [22.0, 28.0, 34.0].map(|far| (s, far))) {
            let (mut foe, mut me, mut b) = (body(1.0, -far), body(2.0, 0.0), Bot::steady(seed));
            let (mut drawn, mut fired) = (0, 0);
            for tick in 0..(10.0 / TICK) as u32 {
                foe.mv.z = me.mv.z - far;
                let others = [
                    Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
                    None,
                ];
                let (was, shots) = (b.phase, me.life_shots);
                let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
                assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
                if b.phase == Phase::Burst && was != Phase::Burst {
                    (drawn, fired) = (b.left, 0)
                }
                fired += (me.life_shots - shots) as u32;
                if was == Phase::Burst && b.phase != Phase::Burst && b.left == 0 {
                    bursts.push((far, drawn, fired))
                }
            }
        }
        println!("BURSTS (metres, drawn, fired): {bursts:?}");
        assert!(bursts.len() >= 60, "only {} bursts", bursts.len());
        let short = bursts.iter().filter(|b| b.1 != b.2).collect::<Vec<_>>();
        assert!(
            short.is_empty(),
            "{} of {} bursts fired another count than drawn: {short:?}",
            short.len(),
            bursts.len()
        );
    }

    #[test]
    fn a_bot_whose_shoulder_alone_shows_at_its_spot_fights_standing() {
        use crate::input::packed;
        use crate::player::{player_spawn, player_step, Match, PlayerTick};
        let w = World {
            boxes: vec![crate::movement::Bx { min: [0.8, 0.0, -3.2], max: [2.2, 1.4, -2.4] }],
            floor: 0.0,
            terrain: None,
            ..Default::default()
        };
        let nav = Nav::build(&w, -20.0, 20.0, -30.0, 20.0, &crate::nav::NAV);
        let m = Match { world: &w, seed: 7 };
        let body = |id: f64, x: f64, z: f64| player_spawn(id, x, 0.0, z, false);
        let spot = [1.0, 0.0, -1.9];
        for seed in 1..=8 {
            let (foe, mut me, mut b) = (body(1.0, 1.5, -21.0), body(2.0, spot[0], spot[2]), Bot::steady(seed));
            let (eye, chest) = (eye_point(&foe.mv, 0.0, &w), [1.5, foe.mv.eye * 0.72, -21.0]);
            let low = MoveState { eye: Stance::Crouch.eye(), stance: Stance::Crouch, ..me.mv };
            assert!(
                !hidden_from(&w, spot, eye)
                    && !clear(&w, eye_point(&low, 0.0, &w), chest)
                    && clear(&w, eye_point(&me.mv, 0.0, &w), chest),
                "the case tests nothing"
            );
            (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
            b.seen[0] = Seen {
                notice: 1.0,
                known: true,
                at: [1.5, 0.0, -21.0],
                glimpse: [1.5, -21.0],
                age: 0.0,
                ..Seen::default()
            };
            (b.fresh, b.target, b.against, b.engaged) = (false, Some(0), Some(0), true);
            (b.phase, b.phase_for, b.cover, b.hide) = (Phase::Move, 2.0, Some(spot), true);
            (b.aim.yaw, b.aim.pitch) = toward(eye_point(&me.mv, 0.0, &w), chest);
            let others = [
                Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 }),
                None,
            ];
            for tick in 0..(1.0 / TICK) as u32 {
                let input = b.think(&w, &nav, HOME, &me, 1, &others, tick, &mut true, &BOT);
                assert!(player_step(&mut me, &packed(&input), &m, &mut PlayerTick::default()));
                assert!(
                    clear(&w, eye_point(&me.mv, b.aim.yaw, &w), chest),
                    "seed {seed}: blind {:.2} s on, eye at {:.2}, {}",
                    tick as f64 * TICK,
                    me.mv.eye,
                    b.why
                );
            }
            assert!(me.life_shots > 0.0, "seed {seed}: not a round in a second, {}", b.why);
        }
    }

    #[test]
    fn a_guessed_shooters_half_way_eye_is_the_middle_of_the_hits_line() {
        let mut b = Bot::steady(3);
        (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
        let hit_eye = [0.0, Stance::Stand.eye(), 0.0];
        for feet in [-6.0, 8.0] {
            b.seen[1] = Seen { known: true, at: [4.0, feet, 20.0], ..Seen::default() };
            (b.foes[1].guessed, b.foes[1].hit_eye) = (true, hit_eye);
            let far = b.believed_eye(1);
            let eyes: Vec<[f64; 3]> = b.believed_eyes(1).collect();
            let mid = [(hit_eye[0] + far[0]) / 2.0, (hit_eye[1] + far[1]) / 2.0, (hit_eye[2] + far[2]) / 2.0];
            assert!(
                eyes.len() == 2 && eyes[0] == far && (0..3).all(|k| (eyes[1][k] - mid[k]).abs() < 1e-9),
                "feet at {feet}: {eyes:?}, the middle {mid:?}"
            );
        }
    }

    #[test]
    fn a_bot_that_lets_its_target_go_makes_for_no_cover_chosen_against_it() {
        use crate::player::player_spawn;
        let w = World {
            boxes: vec![crate::movement::Bx { min: [-12.0, 0.0, -9.0], max: [12.0, 4.0, -8.0] }],
            floor: 0.0,
            terrain: None,
            ..Default::default()
        };
        let nav = Nav::build(&w, -20.0, 20.0, -30.0, 15.0, &crate::nav::NAV);
        let me = player_spawn(1.0, 0.0, 0.0, 0.0, false);
        let foe = player_spawn(2.0, 0.0, 0.0, -20.0, false);
        let others =
            [None, Some(Body { mv: &foe.mv, yaw: 0.0, pitch: 0.0, facing: 0.0, gait: Default::default(), shot: 0.0 })];
        let mut b = Bot::steady(5);
        (b.seen, b.foes) = (vec![Seen::default(); 2], vec![NO_FOE; 2]);
        b.seen[1] = Seen { notice: 1.0, known: true, at: [0.5, 0.0, -1.0], age: 2.0, ..Seen::default() };
        (b.fresh, b.target, b.against) = (false, Some(1), Some(1));
        (b.phase, b.phase_for, b.cover, b.hide) = (Phase::Move, 0.0, Some([8.0, 0.0, 8.0]), false);
        b.think(&w, &nav, HOME, &me, 0, &others, 1, &mut true, &BOT);
        assert_eq!(b.target, None, "did not let the body go ({})", b.why);
        assert_eq!(
            b.moving_to().flatten(),
            None,
            "still makes for cover chosen against the body it let go ({})",
            b.why
        );
    }
}
