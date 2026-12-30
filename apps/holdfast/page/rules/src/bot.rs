//! A bot that plays a deathmatch.
mod aiming;
mod character;
mod cover;
mod deciding;
mod firing;
mod moving;
mod peeking;
mod swimming;
mod targets;
#[cfg(test)]
mod tests;

use crate::aim::{Aim, AIM};
use crate::hear::Heard;
use crate::hitbox::{show_yaw, BodyPose};
use crate::input::{PlayerInput, FIRE, JUMP, SPRINT};
use crate::movement::{swimming, MoveState, Stance, World, TICK};
use crate::nav::{Nav, Walk};
use crate::player::Player;
use crate::rng::Rng;
use crate::sense::Seen;
pub use aiming::turn_shots;
use character::{Character, Habits, SKILL};
pub use character::{Style, Temper};
use swimming::{landed_at, shore, SHORE_AGAIN, SHORE_GIVE_UP, SHORE_STILL};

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
/// Mixed into its seed for the stream its habits and their coins are drawn from, leaving its other streams
/// as they were.
const HABITS: u32 = 0xd3a2_646c;
/// Mixed into its seed for the stream its styles are drawn from, so the choice leaves its other streams as
/// they were.
const STYLES: u32 = 0xc2b2_ae35;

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
/// Mixed into its seed for the stream a burst's miss is drawn from, so its other streams draw as they did.
const SHAKES: u32 = 0x7f4a_7c15;

/// A fight from a distance goes: stop, a burst (or a few, with pauses), move, and again.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    Settle,
    Burst,
    Pause,
    Move,
}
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
/// At point blank it changes the way it moves at most once in this, seconds, firing or not; firing on the
/// move beyond it, it turns its strafe no sooner than this after a shot.
const SIDE_HOLD: f64 = 0.4;
/// A run to a hiding spot: seconds run, its cap (set on its first tick), and when it got there.
#[derive(Clone, Copy, Debug)]
struct Run {
    s: f64,
    cap: Option<f64>,
    there: Option<f64>,
}
/// Out of view no longer than this, seconds, a body back in view is the same sight: not reacted to or
/// stopped for anew.
const REGAIN: f64 = 0.3;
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
/// Mixed into its seed for its taste in ways (`Bot::salt`).
const WAYS: u32 = 0x27d4_eb2f;
const SPACE: u32 = 0x1656_67b1;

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

    /// Its target let go in the middle of a think: no walk to cover chosen against it goes on to the next.
    fn let_go(&mut self) {
        self.target = None;
        self.drop_cover();
        if self.phase == Phase::Move {
            self.phase = Phase::Settle
        }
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

    /// A new tick begins: whether it stepped aside on the last is kept for the step aside's gain (see
    /// `aside`).
    fn new_tick(&mut self) {
        self.way_next = std::mem::take(&mut self.way_ran)
    }
}
