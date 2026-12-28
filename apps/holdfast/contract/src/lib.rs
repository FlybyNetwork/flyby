//! Holdfast: up to eight players on one dock, everyone for themselves, first
//! to twenty kills. The contract moves nobody by itself: each player's steps
//! and shots are calls of their own, held to the same speed, walls and gun.
//! What one player does and what is done to them are kept apart, so that all
//! of them can act in the same block. Of two hits on one player in a block,
//! the engine runs the second again in the next. The best players are
//! committed to Stellar after every round.
//!
//! Its Stellar half is `stellar/standings`: a room that keeps the best players.
#![cfg_attr(not(feature = "dev"), no_std)]

extern crate alloc;

use alloc::vec::Vec;
use flyby_engine::*;
use thruput_sdk::storage::{Deletable, Map, Value};
use thruput_sdk::*;

pub mod arena;
pub mod dock;

use arena::{COST, JUMP, Point, SEATS, SPEED};
use dock::STARTS;

thruput_sdk::declare_mock_contract!();

/// Kills that win a round, and how long one lasts.
pub const KILLS: u32 = 20;
pub const ROUND_MS: u64 = 360_000;
/// Time to read the scores before the next round.
pub const REST_MS: u64 = 8000;
/// A player who sent no step for this long is not there: nobody can hurt them, and their seat may be taken.
pub const AWAY_MS: u64 = 15_000;
/// From a death to coming back, and how long nobody can hurt you then, unless you shoot.
pub const BACK_MS: u64 = 3500;
pub const SHIELD_MS: u64 = 3000;

pub const HEALTH: u32 = 100;
/// Taken before health, and gone for this life.
pub const ARMOR: u32 = 60;
/// How long after the last hit health starts to come back, and how much of it a second.
pub const HEAL_MS: u64 = 5000;
pub const HEAL: u64 = 20;
pub const MAGAZINE: u32 = 30;
pub const SHOT_MS: u64 = 90;
/// With rounds left in the gun, and with none.
pub const RELOAD_MS: u64 = 2000;
pub const EMPTY_MS: u64 = 2600;
/// Shots sent on time can land this much too late, and the next one on time.
pub const BUNCH_MS: u64 = 150;
/// How long before it was told a reload can have begun. A line that stands still for no longer holds none up, unless
/// it held the last shot too, and nobody can wait to see whether they need one.
pub const TOLD_MS: u64 = 1500;
/// Longer than a jump takes to land where it began, and a climb to the top.
pub const AIR_MS: u64 = 1300;
pub const CLIMB_MS: u64 = 2500;
/// The most a player can have moved since their last call that arrived.
pub const LEASH: i32 = 400;
/// The most corners in one call.
pub const PATH: usize = 16;
/// The most of a shot's ray along x, y or z.
pub const REACH: u32 = 20_000;
/// How far back in time a shot may have been aimed, for what was on the player's screen.
pub const REWIND_MS: u64 = 500;
/// A page draws a move over no longer than this, however long the player stood before it.
pub const GLIDE_MS: u64 = 100;
/// Places kept of each player, newest first, and the least time over any three of them: together
/// they always reach back over `REWIND_MS`, however often a player steps.
const TRAIL: usize = 24;
const GAP_MS: u64 = REWIND_MS.div_ceil(TRAIL as u64 / 2 - 1);

/// The standings keep this many players.
pub const WINNERS: usize = 20;
/// A player on Stellar and their rounds won.
const WIN: usize = 36;

#[contract_exception]
pub enum HoldfastError {
    AlreadyInitialized = 1,
    NotAllowed = 2,
    /// The room came from a contract other than this game's on Stellar.
    Stranger = 3,
    /// This game already has its room, or has none yet.
    WrongRoom = 4,
    BadState = 5,
    SeatTaken = 6,
    AlreadySeated = 7,
    /// Dead, or not in this round yet: `spawn` first.
    Down = 8,
    /// Alive already, dead for too short a time, or hit a moment ago.
    TooSoon = 9,
    /// Too far, or into something solid.
    BadStep = 10,
    /// Reloading, out of rounds, or faster than the gun.
    NotReady = 11,
    RoundOver = 12,
}

#[contract_type]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Config {
    pub port: Address<FlybyPortClient>,
    /// The game's contract on Stellar.
    pub home: StellarAddress,
    /// The operator's computer players, whose wins are not kept.
    pub bots: Vec<ContractAddress>,
}

/// Of `Pose::stance`. The rest of it is only for others to see.
pub const CROUCHED: u32 = 1;
const STANCES: u32 = 15;

/// Where a player is and looks. Angles are in 65,536ths of a turn.
#[contract_type]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Pose {
    pub at: Point,
    pub yaw: u32,
    pub pitch: i32,
    /// Crouched 1, aiming 2, sprinting 4, reloading 8.
    pub stance: u32,
}

/// Where a player was at a block time in milliseconds.
#[contract_type]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Mark {
    pub time: u64,
    pub at: Point,
    pub crouched: bool,
}

/// What only the player's own steps write.
#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Track {
    pub player: ContractAddress,
    /// Centimetres they may still move at once.
    pub leash: i32,
    pub pose: Pose,
    /// How high they last stood, and when.
    pub ground: i32,
    pub grounded: u64,
    /// Newest first.
    pub trail: Vec<Mark>,
    /// What the last step cost, as `arena::cost` counts.
    pub walked: i32,
    /// Counts the steps, so that a shot can say which one it knew of.
    pub steps: u32,
    /// Counts the corners of this life that steps have told.
    pub told: u32,
    /// The round and life they last came into.
    pub round: u32,
    pub life: u32,
    /// Nobody can hurt them before this, unless they shoot.
    pub shield: u64,
}

/// What only the player's own shots and reloads write.
#[contract_type]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Gun {
    /// The life it was last used in.
    pub life: u32,
    /// Whether it was fired in that life.
    pub fired: bool,
    pub rounds: u32,
    /// When it can fire again.
    pub ready: u64,
    /// Of the newest reload in this life, as its player tells it.
    pub loaded: u64,
    pub kills: u32,
    /// The round those were made in.
    pub round: u32,
    /// When and where the last shot was fired.
    pub last: Mark,
    /// What it cost the shooter to come there since their last step, as `arena::cost` counts,
    /// and which step it knew of.
    pub gone: i32,
    pub step: u32,
}

/// What the others' shots write.
#[contract_type]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Harm {
    pub life: u32,
    /// What was gone of health and armour after the last hit, and when that was.
    pub hurt: u32,
    pub worn: u32,
    pub at: u64,
    pub deaths: u32,
    pub round: u32,
}

#[contract_type]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Round {
    pub number: u32,
    pub starts: u64,
    pub ends: u64,
}

#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Fighter {
    pub seat: u32,
    pub player: ContractAddress,
    pub pose: Pose,
    pub told: u32,
    /// Where they fired since that step or in its block, if they did: the next one goes on from there.
    pub shot: Option<Mark>,
    pub alive: bool,
    /// Milliseconds since their last step.
    pub away: u64,
    /// Whether nobody can hurt them yet.
    pub safe: bool,
    pub health: u32,
    pub armor: u32,
    /// Milliseconds since they were last hit.
    pub hurt: u64,
    pub rounds: u32,
    pub kills: u32,
    pub deaths: u32,
}

#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Winner {
    pub player: ContractAddress,
    pub wins: u32,
}

#[derive(Event, Clone, Debug)]
pub struct SeatEvent {
    pub seat: u32,
    pub player: Option<ContractAddress>,
}

#[derive(Event, Clone, Debug)]
pub struct StepEvent {
    pub seat: u32,
    /// The block time in milliseconds.
    pub time: u64,
    pub pose: Pose,
    pub told: u32,
}

#[derive(Event, Clone, Debug)]
pub struct SpawnEvent {
    pub seat: u32,
    pub round: u32,
    pub life: u32,
    pub time: u64,
    pub at: Point,
    pub yaw: u32,
}

#[derive(Event, Clone, Debug)]
pub struct ShotEvent {
    pub seat: u32,
    /// The block time in milliseconds.
    pub time: u64,
    /// The shooter's eyes, which are lower if they crouch.
    pub from: Point,
    pub stance: u32,
    /// Where it ended.
    pub to: Point,
    pub hit: Option<Hit>,
    /// What is left in the gun.
    pub rounds: u32,
}

#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Hit {
    pub seat: u32,
    /// Head 0, chest 1, stomach 2, leg 4.
    pub zone: u32,
    /// Of armour and health together, also what was more than they had.
    pub damage: u32,
    pub health: u32,
    pub armor: u32,
}

#[derive(Event, Clone, Debug)]
pub struct RoundEvent {
    pub round: Round,
    /// Who won the one before. Nobody wins a draw.
    pub winner: Option<ContractAddress>,
}

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Holdfast {
    config: Value<Config>,
    /// The delegation this game runs on.
    room: Value<u64>,
    round: Value<Round>,
    tracks: Map<u32, Value<Track>>,
    guns: Map<u32, Value<Gun>>,
    harms: Map<u32, Value<Harm>>,
    /// The seat each player took last. Written by every `join`, so that two by
    /// one player in one block clash.
    joined: Map<ContractAddress, Value<u32>>,
    /// The most kills of anyone who left, and the round they had them in.
    left: Value<(u32, u32)>,
    /// `WIN` bytes for each winner, best first, as kept on Stellar.
    standings: Value<State>,
    wins: Map<ContractAddress, Value<u32>>,
}

fn millis() -> u64 {
    *get_block_timepoint() / 1_000_000
}

fn decode(state: &State) -> Vec<Winner> {
    let winner = |bytes: &[u8; WIN]| Winner {
        player: ContractAddress::new(bytes[..32].try_into().unwrap()),
        wins: u32::from_be_bytes(bytes[32..].try_into().unwrap()),
    };
    state.as_slice().as_chunks().0.iter().map(winner).collect()
}

fn encode(standings: &[Winner]) -> State {
    let mut bytes = Vec::with_capacity(standings.len() * WIN);
    for winner in standings {
        bytes.extend_from_slice(winner.player.as_slice());
        bytes.extend_from_slice(&winner.wins.to_be_bytes());
    }
    let state = bytes.as_slice().try_into().ok();
    state.or_throw(HoldfastError::BadState)
}

/// Where a player was at `then`, between the two of these around it, newest first, and whether crouched.
fn rewound(marks: impl Iterator<Item = Mark>, then: u64) -> Option<(Point, bool)> {
    let mut next: Option<Mark> = None;
    for mark in marks {
        if mark.time > then {
            next = Some(mark);
            continue;
        }
        let Some(to) = next else {
            return Some((mark.at, mark.crouched));
        };
        let start = mark.time.max(to.time.saturating_sub(GLIDE_MS));
        let part = then.saturating_sub(start) as i32;
        let whole = (to.time - start).max(1) as i32;
        let mix = |a: i32, b: i32| a + (b - a) * part / whole;
        let at = Point {
            x: mix(mark.at.x, to.at.x),
            y: mix(mark.at.y, to.at.y),
            z: mix(mark.at.z, to.at.z),
        };
        let nearer = if part * 2 < whole { mark } else { to };
        return Some((at, nearer.crouched));
    }
    None
}

impl Holdfast {
    fn track(&self, seat: u32) -> Option<Track> {
        self.tracks.at(&seat).try_get().none_if_missing()
    }

    fn gun(&self, seat: u32) -> Gun {
        let gun = self.guns.at(&seat).try_get().none_if_missing();
        gun.unwrap_or_default()
    }

    fn harm(&self, seat: u32) -> Harm {
        let harm = self.harms.at(&seat).try_get().none_if_missing();
        harm.unwrap_or_default()
    }

    fn seated(&self) -> impl Iterator<Item = (u32, Track)> + '_ {
        (0..SEATS).filter_map(|n| self.track(n).map(|track| (n, track)))
    }

    /// The player's own seat, in a round that is on.
    fn mine(&self, seat: u32, now: u64) -> (Track, Round) {
        let track = self.track(seat).or_throw(HoldfastError::NotAllowed);
        ensure(track.player == get_caller(), HoldfastError::NotAllowed);
        let round = self.round.get();
        let on = now >= round.starts && now < round.ends;
        ensure(on, HoldfastError::RoundOver);
        (track, round)
    }

    /// Whether a player just came back, and did not shoot since.
    fn is_safe(&self, seat: u32, track: &Track, now: u64) -> bool {
        now < track.shield && !self.gun_in(seat, track.life).fired
    }

    fn alive(track: &Track, harm: &Harm, round: &Round, now: u64) -> bool {
        let killed = harm.life == track.life && harm.hurt >= HEALTH;
        track.round == round.number && !killed && now < track.trail[0].time + AWAY_MS
    }

    /// The health and armour someone has in this life.
    fn left_to(harm: &Harm, life: u32, now: u64) -> (u32, u32) {
        if harm.life != life {
            return (HEALTH, ARMOR);
        }
        let healed = now.saturating_sub(harm.at + HEAL_MS) * HEAL / 1000;
        let healed = if harm.hurt < HEALTH { healed.min(harm.hurt as u64) } else { 0 };
        (HEALTH - harm.hurt + healed as u32, ARMOR - harm.worn)
    }

    /// The player's gun as it is in this life.
    fn gun_in(&self, seat: u32, life: u32) -> Gun {
        let gun = self.gun(seat);
        if gun.life == life {
            return gun;
        }
        Gun { life, fired: false, rounds: MAGAZINE, ready: 0, loaded: 0, ..gun }
    }

    /// Fills the gun, if it is news that they reloaded at `loaded`. Also one that is full here: the
    /// shots from before may still be on their way, and are not to count after it.
    fn reload(&mut self, seat: u32, life: u32, loaded: u64, now: u64) {
        let mut gun = self.gun_in(seat, life);
        if loaded <= gun.loaded {
            return;
        }
        let takes = if gun.rounds > 0 { RELOAD_MS } else { EMPTY_MS };
        let began = loaded.max(now.saturating_sub(TOLD_MS)).max(gun.last.time);
        gun.rounds = MAGAZINE;
        // One told while another is on makes that no shorter.
        gun.ready = gun.ready.max(began + takes - BUNCH_MS);
        gun.loaded = loaded;
        self.guns.at_mut(&seat).set_exclusive(&gun);
    }

    /// The player's gun, if they fired it since their last step. A shot tells where they are, as a
    /// step does: else they could stand behind a wall and fire from beside it.
    fn fired(&self, seat: u32, track: &Track) -> Option<Gun> {
        let gun = self.gun(seat);
        (gun.life == track.life && gun.last.time >= track.trail[0].time).then_some(gun)
    }

    /// Whether someone off the ground can still be as high as they are: in a jump, falling from where
    /// they stood, or climbing.
    fn holds(track: &Track, under: i32, now: u64) -> bool {
        let up = now.saturating_sub(track.grounded);
        let z = track.pose.at.z;
        (up <= AIR_MS && z <= track.ground.max(under) + JUMP)
            || z <= track.ground + JUMP - arena::sunk(up)
            || (up <= CLIMB_MS && arena::ledge(track.pose.at, track.ground).is_some_and(|top| z <= top))
    }

    /// Whoever cannot still be up has come down, also if their page stood still.
    fn fall(track: &mut Track, now: u64) {
        let under = arena::rest(track.pose.at);
        if track.pose.at.z <= under + 1 {
            // They may jump from here now, however long they stood.
            track.grounded = now;
            return;
        }
        if Self::holds(track, under, now) {
            return;
        }
        let up = now.saturating_sub(track.grounded);
        track.pose.at.z = under.max(track.ground + JUMP - arena::sunk(up));
        if track.pose.at.z == under {
            // Long down, so that they go on along the floor, and are not up again as if they never came down.
            (track.ground, track.grounded) = (under, 0);
        }
    }

    /// Gives the player the way they saved up since their last step, and brings them down.
    fn settle(track: &mut Track, now: u64) {
        let since = now.saturating_sub(track.trail[0].time).min(1000) as i32;
        track.leash = LEASH.min(track.leash + SPEED * since / 1000);
        Self::fall(track, now);
    }

    /// Moves the player along the shortest end of `path` they can have come since their last step, or
    /// along `all` of it, and tells what it cost. It counts the way to where they `fired` since that step.
    fn go(track: &mut Track, path: &[Point], all: bool, fired: Option<Gun>, now: u64) -> Option<i32> {
        // Before anything is worked out with them.
        if !path.iter().all(|to| arena::inside(*to)) {
            return None;
        }
        let (stood, ground, grounded) = (track.pose.at, track.ground, track.grounded);
        let still = [stood];
        let path = if path.is_empty() { &still[..] } else { path };
        let most = track.leash * COST;
        // The way to the shot. A step and a shot in one block know nothing of each other.
        let shot = fired.map(|gun| {
            let there = arena::cost(stood, gun.last.at);
            if gun.step == track.steps {
                (gun, gun.gone)
            } else if gun.last.at == stood || arena::passes(stood, gun.last.at) {
                (gun, there)
            } else {
                (gun, there.max(gun.gone + track.walked))
            }
        });
        let mut rest = [0; PATH];
        let (mut tail, mut back) = (0, None);
        let below = |gun: Gun, to: Point| to == Point { z: to.z, ..gun.last.at } && to.z <= gun.last.at.z;
        for n in (0..path.len()).rev() {
            let to = path[n];
            rest[n] = arena::rest(to);
            if let Some(next) = path.get(n + 1) {
                tail += arena::cost(to, *next);
                if tail > most || !arena::passes(to, *next) {
                    return None;
                }
            }
            // Back from the shot to the last corner that they saw from there.
            if let Some((gun, there)) = shot.filter(|_| back.is_none()) {
                // Whoever fired in a jump comes down for nothing, or no step could follow a shot at the end of their way.
                let on = if below(gun, to) { 0 } else { arena::cost(gun.last.at, to) } + tail;
                if there + on <= most && (to == gun.last.at || arena::passes(gun.last.at, to)) {
                    back = Some(on);
                }
            }
            if all && n > 0 {
                continue;
            }
            let mut cost = arena::cost(stood, to) + tail;
            // The way to a shot was looked at when it was let off, so they go on from there without telling it again.
            let lands = shot.filter(|&(gun, _)| {
                all && gun.step == track.steps && below(gun, to) && (to == gun.last.at || arena::passes(gun.last.at, to))
            });
            if let Some((_, there)) = lands {
                cost = there + tail;
            } else if let Some((gun, there)) = shot {
                // With no corner in sight, back the way they came.
                let round = || (there + cost).max(arena::cost(gun.last.at, path[path.len() - 1]));
                let mut way = there + back.unwrap_or_else(round);
                if gun.step != track.steps {
                    // The shot may have been first, and the step has paid for some of its way.
                    way = way.min(cost + (gun.gone + there - track.walked).max(0));
                }
                cost = cost.max(way);
            }
            if cost > most || !(lands.is_some() || to == stood || arena::passes(stood, to)) {
                continue;
            }
            if Self::stands(track, &path[n..], &rest[n..], now) {
                track.leash -= (cost + COST - 1) / COST;
                return Some(cost);
            }
            (track.pose.at, track.ground, track.grounded) = (stood, ground, grounded);
        }
        None
    }

    /// Takes the player to every corner, as far as each is on the ground or no higher than they can be.
    fn stands(track: &mut Track, path: &[Point], rest: &[i32], now: u64) -> bool {
        path.iter().zip(rest).all(|(to, under)| {
            track.pose.at = *to;
            // A top that is not at a whole centimetre is kept as the one below, and a page rounds.
            if to.z <= under + 1 {
                track.ground = *under;
                track.grounded = now;
                return true;
            }
            Self::holds(track, *under, now)
        })
    }

    /// Counts a round that is over before a seat changes hands, as its winner may sit there.
    fn finish_late(&mut self, now: u64) {
        let round = self.round.get();
        if now >= round.ends {
            self.finish(round, now);
        }
    }

    /// Keeps the score of whoever leaves the seat, or the next best would win once they are gone.
    fn remember(&mut self, seat: u32) {
        let (gun, round) = (self.gun(seat), self.round.get());
        // So that a shot in this block is not left out: one of the two runs again after the other.
        self.guns.at_mut(&seat).set_exclusive(&gun);
        if gun.round == round.number && gun.kills > self.left(&round) {
            self.left.set_exclusive(&(round.number, gun.kills));
        }
    }

    fn left(&self, round: &Round) -> u32 {
        let left = self.left.try_get().none_if_missing();
        left.filter(|(number, _)| *number == round.number)
            .map_or(0, |(_, kills)| kills)
    }

    /// Ends the round and opens the next.
    fn finish(&mut self, round: Round, now: u64) {
        // Whoever left has no more than `left`, so any other gun is of someone who sits there.
        let left = self.left(&round);
        let guns = (0..SEATS).map(|n| (n, self.gun(n)));
        let scores = guns.filter(|(_, gun)| gun.round == round.number && gun.kills > left);
        let (mut best, mut first) = (0, None);
        for (n, gun) in scores {
            if gun.kills >= best {
                first = (gun.kills > best).then_some(n);
                best = gun.kills;
            }
        }
        let winner = first.and_then(|n| self.track(n)).map(|track| track.player);
        // With the room gone home there is nowhere to keep a win.
        let open = self.room.try_get().none_if_missing();
        let winner = winner.filter(|_| open.is_some());
        if let (Some(room), Some(player)) = (open, winner) {
            self.won(room, player);
        }
        // Counted from when it was over, which nobody may have told the contract until someone came in.
        let starts = now.max(now.min(round.ends) + REST_MS);
        let next = Round {
            number: round.number + 1,
            starts,
            ends: starts + ROUND_MS,
        };
        self.round.set_exclusive(&next);
        log_event(&RoundEvent {
            round: next,
            winner,
        });
    }

    fn won(&mut self, room: u64, player: ContractAddress) {
        let config = self.config.get();
        if config.bots.contains(&player) {
            return;
        }
        let mut standings = decode(&self.standings.get());
        // Standings brought from Stellar may know of wins this session has not seen.
        let known = standings.iter().find(|w| w.player == player);
        let mut count = self.wins.at_mut(&player);
        let wins = count.try_get().none_if_missing().unwrap_or(0);
        let wins = wins.max(known.map_or(0, |w| w.wins)).saturating_add(1);
        count.set(&wins);
        match standings.iter_mut().find(|w| w.player == player) {
            Some(winner) => winner.wins = wins,
            None => {
                // Full standings make room only for someone with more wins than the last.
                if standings.get(WINNERS - 1).is_some_and(|w| w.wins < wins) {
                    standings.truncate(WINNERS - 1);
                }
                if standings.len() < WINNERS {
                    standings.push(Winner { player, wins });
                }
            }
        }
        standings.sort_by_key(|w| core::cmp::Reverse(w.wins));
        let state = encode(&standings);
        self.standings.set(&state);
        config.port.client().commit(room, state);
    }
}

#[contract(throws = HoldfastError, emits(SeatEvent, StepEvent, SpawnEvent, ShotEvent, RoundEvent))]
impl Holdfast {
    pub fn initialize(&mut self, config: &Config) {
        ensure(
            self.config.try_get().none_if_missing().is_none(),
            HoldfastError::AlreadyInitialized,
        );
        self.config.set_exclusive(config);
        let now = millis();
        self.round.set(&Round {
            number: 1,
            starts: now,
            ends: now + ROUND_MS,
        });
    }

    pub fn round(&self) -> Round {
        self.round.get()
    }

    pub fn fighters(&self) -> Vec<Fighter> {
        let round = self.round.get();
        let now = millis();
        let fighter = |(seat, track): (u32, Track)| {
            let (gun, harm) = (self.gun(seat), self.harm(seat));
            let (health, armor) = Self::left_to(&harm, track.life, now);
            let shot = self.fired(seat, &track).map(|gun| gun.last);
            Fighter {
                seat,
                shot,
                player: track.player,
                pose: track.pose,
                told: track.told,
                alive: Self::alive(&track, &harm, &round, now),
                away: now - track.trail[0].time,
                safe: self.is_safe(seat, &track, now),
                health,
                armor,
                hurt: now.saturating_sub(harm.at),
                rounds: if gun.life == track.life { gun.rounds } else { MAGAZINE },
                kills: if gun.round == round.number { gun.kills } else { 0 },
                deaths: if harm.round == round.number { harm.deaths } else { 0 },
            }
        };
        self.seated().map(fighter).collect()
    }

    /// The best players, best first.
    pub fn standings(&self) -> Vec<Winner> {
        let state = self.standings.try_get().none_if_missing();
        state.map(|state| decode(&state)).unwrap_or_default()
    }

    /// Takes a seat that is empty or, once none is, one whose player went away.
    pub fn join(&mut self, seat: u32) {
        ensure(seat < SEATS, HoldfastError::SeatTaken);
        // Without it nobody's win would be kept.
        let open = self.room.try_get().none_if_missing().is_some();
        ensure(open, HoldfastError::WrongRoom);
        let now = millis();
        let player = get_caller();
        let (mut old, mut others, mut elsewhere) = (None, 0, false);
        // Once, as a call has no memory to read every trail twice.
        for (n, track) in self.seated() {
            if n == seat {
                old = Some(track);
            } else {
                others += 1;
                elsewhere |= track.player == player;
            }
        }
        if let Some(old) = &old {
            let away = now >= old.trail[0].time + AWAY_MS;
            ensure(away && others == SEATS - 1, HoldfastError::SeatTaken);
        }
        ensure(!elsewhere, HoldfastError::AlreadySeated);
        self.finish_late(now);
        self.remember(seat);
        let before = self.joined.at(&player).try_get().none_if_missing();
        self.joined.at_mut(&player).set_exclusive(&seat);
        let mut trail = Vec::with_capacity(1);
        trail.push(Mark { time: now, ..Mark::default() });
        // Lives go on counting, so that nothing done to the last player here counts for this one.
        self.tracks.at_mut(&seat).set_exclusive(&Track {
            player,
            leash: 0,
            ground: 0,
            grounded: now,
            pose: Pose::default(),
            trail,
            walked: 0,
            steps: 0,
            told: 0,
            round: 0,
            life: old.map_or(1, |t| t.life + 1),
            shield: 0,
        });
        self.guns.at_mut(&seat).set_exclusive(&Gun::default());
        // Leaving and coming back is no way around the wait after a death.
        let harm = Harm {
            at: before.map_or(0, |_| now),
            ..Harm::default()
        };
        self.harms.at_mut(&seat).set_exclusive(&harm);
        log_event(&SeatEvent {
            seat,
            player: Some(player),
        });
    }

    /// Gives up the seat. Not in a fight: whoever was hit stays until their health would come back, or they
    /// could deny the kill. The operator's bots go at once, as they make room for players.
    pub fn leave(&mut self, seat: u32) {
        let now = millis();
        let track = self.track(seat).or_throw(HoldfastError::NotAllowed);
        let player = get_caller();
        ensure(track.player == player, HoldfastError::NotAllowed);
        self.finish_late(now);
        let harm = self.harm(seat);
        let hit = harm.life == track.life && now < harm.at + HEAL_MS;
        let fights = hit && Self::alive(&track, &harm, &self.round.get(), now);
        ensure(!fights || self.config.get().bots.contains(&player), HoldfastError::TooSoon);
        self.remember(seat);
        self.tracks.at_mut(&seat).delete_exclusive();
        log_event(&SeatEvent { seat, player: None });
    }

    /// Puts the player at the start farthest from everyone, at the beginning of a round or after a death.
    pub fn spawn(&mut self, seat: u32) {
        let now = millis();
        let (mut track, round) = self.mine(seat, now);
        let harm = self.harm(seat);
        if track.round == round.number {
            let down = !Self::alive(&track, &harm, &round, now);
            ensure(down, HoldfastError::TooSoon);
        }
        ensure(now >= harm.at + BACK_MS, HoldfastError::TooSoon);
        let (here, coming): (Vec<_>, Vec<_>) = self
            .seated()
            .partition(|(n, t)| Self::alive(t, &self.harm(*n), &round, now));
        let point = |(x, y, _): (i16, i16, u16)| Point {
            x: x as i32,
            y: y as i32,
            z: 0,
        };
        let room = |start| here.iter().map(|(_, t)| arena::apart(point(start), t.pose.at)).min();
        let mut starts = STARTS.map(|start| (room(start), start));
        starts.rotate_left(round.number as usize % STARTS.len());
        starts.sort_by_key(|(room, _)| core::cmp::Reverse(*room));
        // Others may come back in the same block, unseen: each takes another start, those who are
        // away the ones left over.
        let turn = |n: u32, t: &Track| (now >= t.trail[0].time + AWAY_MS, n);
        let mine = turn(seat, &track);
        let (_, start) = starts[coming.iter().filter(|(n, t)| turn(*n, t) < mine).count()];
        let at = point(start);
        track.round = round.number;
        track.life += 1;
        track.pose = Pose {
            at,
            yaw: start.2 as u32,
            ..Pose::default()
        };
        track.leash = 0;
        track.ground = at.z;
        track.grounded = now;
        track.shield = now + SHIELD_MS;
        track.trail.clear();
        track.trail.push(Mark { time: now, at, crouched: false });
        track.walked = 0;
        track.told = 0;
        self.tracks.at_mut(&seat).set_exclusive(&track);
        log_event(&SpawnEvent {
            seat,
            round: round.number,
            life: track.life,
            time: now,
            at,
            yaw: track.pose.yaw,
        });
    }

    /// Moves the player along `path`, which has every corner since the last step they know was taken.
    /// `first` is how many corners of this life came before it: a step that comes late or twice
    /// changes nothing, and the next one makes up for one that is lost. So one that only turns ends
    /// in a corner of its own too: an empty path counts as one, where they stand. `loaded` is the
    /// block time in milliseconds of their last reload in this life, or 0. Every step tells it, so
    /// that none is lost on its way, and nobody fires before it is over.
    pub fn step(&mut self, seat: u32, first: u32, path: Vec<Point>, yaw: u32, pitch: i32, stance: u32, loaded: u64) {
        let now = millis();
        let (mut track, round) = self.mine(seat, now);
        let here = Self::alive(&track, &self.harm(seat), &round, now);
        ensure(here, HoldfastError::Down);
        ensure(path.len() <= PATH, HoldfastError::BadStep);
        let known = track.told.checked_sub(first).or_throw(HoldfastError::BadStep) as usize;
        let told = path.len().max(1);
        self.reload(seat, track.life, loaded.min(now), now);
        if known >= told {
            return;
        }
        let path = &path[known..];
        track.told += (told - known) as u32;
        let fired = self.fired(seat, &track);
        track.pose.stance = stance & STANCES;
        Self::settle(&mut track, now);
        let cost = Self::go(&mut track, path, true, fired, now);
        track.walked = cost.or_throw(HoldfastError::BadStep);
        track.steps = track.steps.wrapping_add(1);
        let mark = Mark {
            time: now,
            at: track.pose.at,
            crouched: stance & CROUCHED > 0,
        };
        match track.trail.as_mut_slice() {
            [last, before, ..] if now < before.time + GAP_MS => *last = mark,
            _ => track.trail.insert(0, mark),
        }
        track.trail.truncate(TRAIL);
        track.pose.yaw = yaw;
        track.pose.pitch = pitch;
        self.tracks.at_mut(&seat).set_exclusive(&track);
        let pose = track.pose;
        log_event(&StepEvent {
            seat,
            time: now,
            pose,
            told: track.told,
        });
    }

    /// Fires along `ray`, which ends where the shot would, from the end of `path`. That has the
    /// player's last corners, and may begin with some they told in a step. `seen` is the block time
    /// in milliseconds of what was on the player's screen.
    pub fn fire(&mut self, seat: u32, path: Vec<Point>, ray: Point, seen: u64, stance: u32) {
        let now = millis();
        let (mut track, round) = self.mine(seat, now);
        let here = Self::alive(&track, &self.harm(seat), &round, now);
        ensure(here, HoldfastError::Down);
        let mut gun = self.gun_in(seat, track.life);
        if gun.round != round.number {
            gun.round = round.number;
            gun.kills = 0;
        }
        let ready = gun.rounds > 0 && now >= gun.ready;
        ensure(ready, HoldfastError::NotReady);
        let long = [ray.x, ray.y, ray.z].iter().all(|v| v.unsigned_abs() <= REACH);
        ensure(long, HoldfastError::NotAllowed);
        gun.fired = true;
        gun.rounds -= 1;
        gun.ready = gun.ready.max(now.saturating_sub(BUNCH_MS)) + SHOT_MS;
        // The track is not kept, as only the player's own steps write it.
        let fired = self.fired(seat, &track);
        ensure((1..=PATH).contains(&path.len()), HoldfastError::BadStep);
        Self::settle(&mut track, now);
        let gone = Self::go(&mut track, &path, false, fired, now);
        gun.gone = gone.or_throw(HoldfastError::BadStep);
        gun.step = track.steps;
        let at = track.pose.at;
        let crouched = stance & CROUCHED > 0;
        gun.last = Mark { time: now, at, crouched };

        let mut from = at;
        from.z += arena::eye(crouched);
        let then = seen.clamp(now.saturating_sub(REWIND_MS), now);
        let mut end = arena::wall(from, ray);
        let mut struck = None;
        for (n, other) in self.seated().filter(|(n, _)| *n != seat) {
            let harm = self.harm(n);
            if self.is_safe(n, &other, now) || !Self::alive(&other, &harm, &round, now) {
                continue;
            }
            let fired = self.fired(n, &other).map(|gun| gun.last);
            let marks = fired.into_iter().chain(other.trail.iter().copied());
            let Some((feet, low)) = rewound(marks, then) else {
                continue;
            };
            if let Some((t, zone)) = arena::body(from, ray, feet, low).filter(|(t, _)| *t < end) {
                end = t;
                struck = Some((n, other.life, harm, zone));
            }
        }
        let hit = struck.map(|(n, life, mut harm, zone)| {
            let (health, armor) = Self::left_to(&harm, life, now);
            let damage = arena::damage(zone, arena::part(arena::length(ray), end));
            let soaked = damage.min(armor);
            let health = health.saturating_sub(damage - soaked);
            let armor = armor - soaked;
            harm.life = life;
            harm.hurt = HEALTH - health;
            harm.worn = ARMOR - armor;
            harm.at = now;
            if harm.round != round.number {
                harm.round = round.number;
                harm.deaths = 0;
            }
            if health == 0 {
                harm.deaths += 1;
                gun.kills += 1;
            }
            self.harms.at_mut(&n).set_exclusive(&harm);
            Hit {
                seat: n,
                zone,
                damage,
                health,
                armor,
            }
        });
        self.guns.at_mut(&seat).set_exclusive(&gun);
        log_event(&ShotEvent {
            seat,
            time: now,
            from,
            stance: stance & STANCES,
            to: Point {
                x: from.x + arena::part(ray.x, end),
                y: from.y + arena::part(ray.y, end),
                z: from.z + arena::part(ray.z, end),
            },
            hit,
            rounds: gun.rounds,
        });
        if gun.kills >= KILLS {
            self.finish(round, now);
        }
    }

    /// Ends a round whose time is up. Anyone may call this.
    pub fn end(&mut self) {
        let now = millis();
        let round = self.round.get();
        ensure(now >= round.ends, HoldfastError::TooSoon);
        self.finish(round, now);
    }
}

#[cfg(feature = "dev")]
impl Holdfast {
    /// Stands a player somewhere, for tests: nobody walks across the dock in the time of one.
    pub fn put(seat: u32, at: Point) {
        let mut game = thruput_sdk::storage::contract_state_root::<Self>();
        let mut track = game.track(seat).unwrap();
        let now = millis();
        track.leash = LEASH;
        track.pose.at = at;
        track.ground = arena::rest(at);
        track.grounded = now;
        track.walked = 0;
        track.steps += 1;
        track.trail = [Mark { time: now, at, crouched: false }].into();
        game.tracks.at_mut(&seat).set_exclusive(&track);
    }
}

#[contract]
impl FlybyApp for Holdfast {
    fn flyby_receive(
        &mut self,
        delegation: u64,
        app: &StellarAddress,
        _key: Key,
        state: State,
        _data: Data,
    ) {
        let config = self.config.get();
        ensure(config.port == get_caller(), HoldfastError::NotAllowed);
        ensure(*app == config.home, HoldfastError::Stranger);
        let open = self.room.try_get().none_if_missing().is_some();
        ensure(!open, HoldfastError::WrongRoom);
        let whole = state.as_slice().len().is_multiple_of(WIN);
        ensure(whole, HoldfastError::BadState);
        self.room.set_exclusive(&delegation);
        self.standings.set(&state);
    }

    /// The standings go home when their owner asks for them on Stellar.
    fn flyby_release(&mut self, delegation: u64) {
        let port = self.config.get().port;
        let operator = get_caller() == port.client().operator();
        ensure(operator, HoldfastError::NotAllowed);
        let room = self.room.try_get().none_if_missing();
        ensure(room == Some(delegation), HoldfastError::WrongRoom);
        self.finish_late(millis());
        self.room.delete_exclusive();
        port.client().release(delegation, self.standings.get());
    }
}
