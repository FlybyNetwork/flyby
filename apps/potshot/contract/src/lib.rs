//! Potshot: up to eight players in one arena, everyone for themselves, first
//! to fifteen kills. The contract moves nobody by itself: each player's steps
//! and shots are calls of their own, held to the same speed, walls and gun.
//! What one player does and what is done to them are kept apart, so that all
//! of them can act in the same block. Of two hits on one player in a block,
//! the engine runs the second again in the next. The best players are
//! committed to Stellar after every round.
//!
//! Its Stellar half is the one Overgrow has: a room that keeps the best players.
#![cfg_attr(not(feature = "dev"), no_std)]

extern crate alloc;

use alloc::vec::Vec;
use flyby_engine::*;
use thruput_sdk::storage::{Deletable, Map, Value};
use thruput_sdk::*;

pub mod arena;

use arena::{BLOCKS, Block, COST, EYE, JUMP, Point, SEATS, SPEED, STARTS};

thruput_sdk::declare_mock_contract!();

/// Kills that win a round, and how long one lasts.
pub const KILLS: u32 = 15;
pub const ROUND_MS: u64 = 240_000;
/// Time to read the scores before the next round.
pub const REST_MS: u64 = 8000;
/// A player who did nothing for this long is not there: nobody can hurt them, and their seat may be taken.
pub const AWAY_MS: u64 = 15_000;
/// From a death to coming back, and how long nobody can hurt you then, unless you shoot.
pub const BACK_MS: u64 = 2000;
pub const SHIELD_MS: u64 = 1500;

pub const HEALTH: u32 = 100;
pub const BODY: u32 = 26;
pub const HEAD: u32 = 55;
pub const MAGAZINE: u32 = 30;
pub const SHOT_MS: u64 = 110;
pub const RELOAD_MS: u64 = 1500;
/// Shots sent on time can land this much too late, and the next one on time.
pub const BUNCH_MS: u64 = 150;
/// Longer than a jump off the highest place takes to land.
pub const AIR_MS: u64 = 1300;
/// The most a player can have moved since their last call that arrived.
pub const LEASH: i32 = 400;
/// The most corners in one call.
pub const PATH: usize = 16;
/// How far back in time a shot may have been aimed, for what was on the player's screen.
pub const REWIND_MS: u64 = 400;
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
pub enum PotshotError {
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
    /// Alive already, or dead for too short a time.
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
}

/// Where a player is and looks. Angles are in 65,536ths of a turn.
#[contract_type]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Pose {
    pub at: Point,
    pub yaw: u32,
    pub pitch: i32,
}

/// Where a player was at a block time in milliseconds.
#[contract_type]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Mark {
    pub time: u64,
    pub at: Point,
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
    /// The round and life they last came into.
    pub round: u32,
    pub life: u32,
    /// Nobody can hurt them before this, unless they shoot.
    pub shield: u64,
}

/// What only the player's own shots write.
#[contract_type]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Gun {
    /// The life it was last used in.
    pub life: u32,
    pub rounds: u32,
    /// When it can fire again.
    pub ready: u64,
    pub kills: u32,
    /// The round those were made in.
    pub round: u32,
    /// When and where the last shot was fired.
    pub last: Mark,
    /// What it cost the shooter to come there since their last step, as `arena::cost` counts.
    pub gone: i32,
}

/// What the others' shots write.
#[contract_type]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Harm {
    pub life: u32,
    pub taken: u32,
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
    pub alive: bool,
    /// Milliseconds since their last step.
    pub away: u64,
    /// Whether nobody can hurt them yet.
    pub safe: bool,
    pub health: u32,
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
}

#[derive(Event, Clone, Debug)]
pub struct SpawnEvent {
    pub seat: u32,
    pub round: u32,
    pub life: u32,
    pub time: u64,
    pub at: Point,
}

#[derive(Event, Clone, Debug)]
pub struct ShotEvent {
    pub seat: u32,
    /// The block time in milliseconds.
    pub time: u64,
    pub from: Point,
    /// Where it ended.
    pub to: Point,
    pub hit: Option<Hit>,
}

#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Hit {
    pub seat: u32,
    pub head: bool,
    pub health: u32,
}

#[derive(Event, Clone, Debug)]
pub struct RoundEvent {
    pub round: Round,
    /// Who won the one before. Nobody wins a draw.
    pub winner: Option<ContractAddress>,
}

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Potshot {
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
    state.or_throw(PotshotError::BadState)
}

/// Where a player was at `then`, between the two places kept around it.
fn rewound(trail: &[Mark], then: u64) -> Option<Point> {
    let i = trail.iter().position(|m| m.time <= then)?;
    let Mark { time: start, at: a } = trail[i];
    let Some(Mark { time: end, at: b }) = i.checked_sub(1).map(|i| trail[i]) else {
        return Some(a);
    };
    let start = start.max(end.saturating_sub(GLIDE_MS));
    let part = then.saturating_sub(start) as i32;
    let whole = (end - start).max(1) as i32;
    let mix = |a: i32, b: i32| a + (b - a) * part / whole;
    Some(Point {
        x: mix(a.x, b.x),
        y: mix(a.y, b.y),
        z: mix(a.z, b.z),
    })
}

impl Potshot {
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
        let track = self.track(seat).or_throw(PotshotError::NotAllowed);
        ensure(track.player == get_caller(), PotshotError::NotAllowed);
        let round = self.round.get();
        let on = now >= round.starts && now < round.ends;
        ensure(on, PotshotError::RoundOver);
        (track, round)
    }

    /// Whether a player just came back, and did not shoot since.
    fn is_safe(&self, seat: u32, track: &Track, now: u64) -> bool {
        now < track.shield && self.gun(seat).life != track.life
    }

    fn alive(track: &Track, harm: &Harm, round: &Round, now: u64) -> bool {
        let killed = harm.life == track.life && harm.taken >= HEALTH;
        track.round == round.number && !killed && now < track.trail[0].time + AWAY_MS
    }

    /// The player's gun, if they fired it since their last step. A shot tells where they are, as a
    /// step does: else they could stand behind a wall and fire from beside it.
    fn fired(&self, seat: u32, track: &Track) -> Option<Gun> {
        let gun = self.gun(seat);
        (gun.life == track.life && gun.last.time >= track.trail[0].time).then_some(gun)
    }

    /// Moves the player, if they can have come this far, and tells what it cost. The way leads
    /// past where they `fired` last.
    fn go(track: &mut Track, path: &[Point], fired: Option<Gun>, now: u64) -> i32 {
        let since = now.saturating_sub(track.trail[0].time).min(1000) as i32;
        track.leash = LEASH.min(track.leash + SPEED * since / 1000);
        // Whoever was up for longer than a jump takes has come down, also if their page stood still.
        let under = arena::floor(track.pose.at);
        if track.pose.at.z > under && now > track.grounded + AIR_MS {
            track.pose.at.z = under;
            track.ground = under;
            track.grounded = now;
        }
        let stood = track.pose.at;
        let mut cost = 0;
        for to in path {
            let from = track.pose.at;
            cost += arena::cost(from, *to);
            ensure(arena::passes(from, *to), PotshotError::BadStep);
            let ground = arena::floor(*to);
            if to.z <= ground {
                track.ground = ground;
                track.grounded = now;
            } else {
                let low = to.z <= ground.max(track.ground) + JUMP;
                let brief = now <= track.grounded + AIR_MS;
                ensure(low && brief, PotshotError::BadStep);
            }
            track.pose.at = *to;
        }
        if let Some(gun) = fired {
            let (there, on) = (arena::cost(stood, gun.last.at), arena::cost(gun.last.at, track.pose.at));
            let way = if gun.last.time > track.trail[0].time {
                gun.gone + on
            } else {
                // Shot and step were in one block, and either may have been first.
                let before = cost + (gun.gone + there - track.walked).max(0);
                before.min(there + on)
            };
            cost = cost.max(way);
        }
        track.leash -= (cost + COST - 1) / COST;
        ensure(track.leash >= 0, PotshotError::BadStep);
        let mark = Mark { time: now, at: track.pose.at };
        match track.trail.as_mut_slice() {
            [last, before, ..] if now < before.time + GAP_MS => *last = mark,
            _ => track.trail.insert(0, mark),
        }
        track.trail.truncate(TRAIL);
        cost
    }

    /// Counts a round that is over before a seat changes hands, as its winner may sit there.
    fn finish_late(&mut self, now: u64) {
        let round = self.round.get();
        if now >= round.ends {
            self.finish(round, now, None);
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
    fn finish(&mut self, round: Round, now: u64, last: Option<(u32, u32)>) {
        let kills = |n: u32| match last {
            // The kill that ends the round is not in the storage yet.
            Some((seat, kills)) if seat == n => kills,
            _ => Some(self.gun(n))
                .filter(|g| g.round == round.number)
                .map_or(0, |g| g.kills),
        };
        let scores: Vec<_> = self.seated().map(|(n, t)| (kills(n), t.player)).collect();
        let best = scores.iter().map(|(k, _)| *k).max().unwrap_or(0);
        let left = self.left(&round);
        let mut first = scores.iter().filter(|(k, _)| *k == best && best > left);
        let winner = first.next().filter(|_| first.next().is_none());
        let winner = winner.map(|(_, player)| *player);
        // With the room gone home there is nowhere to keep a win.
        let open = self.room.try_get().none_if_missing();
        let winner = winner.filter(|_| open.is_some());
        if let (Some(room), Some(player)) = (open, winner) {
            self.won(room, player);
        }
        let next = Round {
            number: round.number + 1,
            starts: now + REST_MS,
            ends: now + REST_MS + ROUND_MS,
        };
        self.round.set_exclusive(&next);
        log_event(&RoundEvent {
            round: next,
            winner,
        });
    }

    fn won(&mut self, room: u64, player: ContractAddress) {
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
        self.config.get().port.client().commit(room, state);
    }
}

#[contract(throws = PotshotError, emits(SeatEvent, StepEvent, SpawnEvent, ShotEvent, RoundEvent))]
impl Potshot {
    pub fn initialize(&mut self, config: &Config) {
        ensure(
            self.config.try_get().none_if_missing().is_none(),
            PotshotError::AlreadyInitialized,
        );
        self.config.set_exclusive(config);
        let now = millis();
        self.round.set(&Round {
            number: 1,
            starts: now,
            ends: now + ROUND_MS,
        });
    }

    /// Everything solid, for a page to draw and to walk by.
    pub fn arena(&self) -> Vec<Block> {
        BLOCKS.to_vec()
    }

    pub fn round(&self) -> Round {
        self.round.get()
    }

    pub fn fighters(&self) -> Vec<Fighter> {
        let round = self.round.get();
        let now = millis();
        let fighter = |(seat, track): (u32, Track)| {
            let (gun, harm) = (self.gun(seat), self.harm(seat));
            let taken = if harm.life == track.life { harm.taken } else { 0 };
            Fighter {
                seat,
                player: track.player,
                pose: track.pose,
                alive: Self::alive(&track, &harm, &round, now),
                away: now - track.trail[0].time,
                safe: self.is_safe(seat, &track, now),
                health: HEALTH.saturating_sub(taken),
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
        ensure(seat < SEATS, PotshotError::SeatTaken);
        // Without it nobody's win would be kept.
        let open = self.room.try_get().none_if_missing().is_some();
        ensure(open, PotshotError::WrongRoom);
        let now = millis();
        let old = self.track(seat);
        if let Some(old) = &old {
            let away = now >= old.trail[0].time + AWAY_MS;
            let full = self.seated().count() == SEATS as usize;
            ensure(away && full, PotshotError::SeatTaken);
        }
        let player = get_caller();
        let elsewhere = self.seated().any(|(n, t)| n != seat && t.player == player);
        ensure(!elsewhere, PotshotError::AlreadySeated);
        self.finish_late(now);
        self.remember(seat);
        let before = self.joined.at(&player).try_get().none_if_missing();
        self.joined.at_mut(&player).set_exclusive(&seat);
        let mut trail = Vec::with_capacity(1);
        trail.push(Mark { time: now, at: Point::default() });
        // Lives go on counting, so that nothing done to the last player here counts for this one.
        self.tracks.at_mut(&seat).set_exclusive(&Track {
            player,
            leash: 0,
            ground: 0,
            grounded: now,
            pose: Pose::default(),
            trail,
            walked: 0,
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

    pub fn leave(&mut self, seat: u32) {
        let track = self.track(seat).or_throw(PotshotError::NotAllowed);
        ensure(track.player == get_caller(), PotshotError::NotAllowed);
        self.finish_late(millis());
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
            ensure(down, PotshotError::TooSoon);
        }
        ensure(now >= harm.at + BACK_MS, PotshotError::TooSoon);
        let (here, coming): (Vec<_>, Vec<_>) = self
            .seated()
            .partition(|(n, t)| Self::alive(t, &self.harm(*n), &round, now));
        let room = |start: &Point| here.iter().map(|(_, t)| arena::distance(*start, t.pose.at)).min();
        let mut starts = STARTS;
        starts.rotate_left(round.number as usize % STARTS.len());
        starts.sort_by_key(|s| core::cmp::Reverse(room(s)));
        // Others may come back in the same block, unseen: each takes another start, those who are
        // away the ones left over.
        let turn = |n: u32, t: &Track| (now >= t.trail[0].time + AWAY_MS, n);
        let mine = turn(seat, &track);
        let at = starts[coming.iter().filter(|(n, t)| turn(*n, t) < mine).count()];
        track.round = round.number;
        track.life += 1;
        track.pose.at = at;
        track.leash = 0;
        track.ground = at.z;
        track.grounded = now;
        track.shield = now + SHIELD_MS;
        track.trail.clear();
        track.trail.push(Mark { time: now, at });
        track.walked = 0;
        self.tracks.at_mut(&seat).set_exclusive(&track);
        log_event(&SpawnEvent {
            seat,
            round: round.number,
            life: track.life,
            time: now,
            at,
        });
    }

    /// Moves the player along `path`, which has every corner since the last step.
    pub fn step(&mut self, seat: u32, path: Vec<Point>, yaw: u32, pitch: i32) {
        let now = millis();
        let (mut track, round) = self.mine(seat, now);
        let here = Self::alive(&track, &self.harm(seat), &round, now);
        ensure(here, PotshotError::Down);
        ensure(path.len() <= PATH, PotshotError::BadStep);
        let fired = self.fired(seat, &track);
        track.walked = Self::go(&mut track, &path, fired, now);
        track.pose.yaw = yaw;
        track.pose.pitch = pitch;
        self.tracks.at_mut(&seat).set_exclusive(&track);
        let pose = track.pose;
        log_event(&StepEvent {
            seat,
            time: now,
            pose,
        });
    }

    /// Fires along `ray`, which ends where the shot would, from `at`, where the player
    /// can have come since their last step. `seen` is the block time in milliseconds
    /// of what was on the player's screen.
    pub fn fire(&mut self, seat: u32, at: Point, ray: Point, seen: u64) {
        let now = millis();
        let (mut track, round) = self.mine(seat, now);
        let here = Self::alive(&track, &self.harm(seat), &round, now);
        ensure(here, PotshotError::Down);
        let mut gun = self.gun(seat);
        if gun.life != track.life {
            gun.life = track.life;
            gun.rounds = MAGAZINE;
            gun.ready = 0;
        }
        if gun.round != round.number {
            gun.round = round.number;
            gun.kills = 0;
        }
        let ready = gun.rounds > 0 && now >= gun.ready;
        ensure(ready, PotshotError::NotReady);
        let long = [ray.x, ray.y, ray.z].iter().all(|v| v.abs() <= 10_000);
        ensure(long, PotshotError::NotAllowed);
        gun.rounds -= 1;
        gun.ready = gun.ready.max(now.saturating_sub(BUNCH_MS)) + SHOT_MS;
        // The track is not kept, as only the player's own steps write it.
        let fired = self.fired(seat, &track);
        gun.gone = Self::go(&mut track, &[at], fired, now);
        gun.last = Mark { time: now, at };

        let mut from = at;
        from.z += EYE;
        let then = seen.clamp(now.saturating_sub(REWIND_MS), now);
        let mut end = arena::wall(from, ray);
        let mut struck = None;
        for (n, mut other) in self.seated().filter(|(n, _)| *n != seat) {
            let harm = self.harm(n);
            if self.is_safe(n, &other, now) || !Self::alive(&other, &harm, &round, now) {
                continue;
            }
            if let Some(gun) = self.fired(n, &other) {
                other.trail.insert(0, gun.last);
            }
            let Some(feet) = rewound(&other.trail, then) else {
                continue;
            };
            if let Some((t, head)) = arena::body(from, ray, feet).filter(|(t, _)| *t < end) {
                end = t;
                struck = Some((n, other.life, harm, head));
            }
        }
        let hit = struck.map(|(n, life, mut harm, head)| {
            if harm.life != life {
                harm.life = life;
                harm.taken = 0;
            }
            if harm.round != round.number {
                harm.round = round.number;
                harm.deaths = 0;
            }
            harm.taken += if head { HEAD } else { BODY };
            harm.at = now;
            if harm.taken >= HEALTH {
                harm.deaths += 1;
                gun.kills += 1;
            }
            self.harms.at_mut(&n).set_exclusive(&harm);
            Hit {
                seat: n,
                head,
                health: HEALTH.saturating_sub(harm.taken),
            }
        });
        self.guns.at_mut(&seat).set_exclusive(&gun);
        let part = |ray: i32| ((ray as i64 * end as i64) >> 20) as i32;
        log_event(&ShotEvent {
            seat,
            time: now,
            from,
            to: Point {
                x: from.x + part(ray.x),
                y: from.y + part(ray.y),
                z: from.z + part(ray.z),
            },
            hit,
        });
        if gun.kills >= KILLS {
            self.finish(round, now, Some((seat, gun.kills)));
        }
    }

    pub fn reload(&mut self, seat: u32) {
        let now = millis();
        let (track, round) = self.mine(seat, now);
        let here = Self::alive(&track, &self.harm(seat), &round, now);
        ensure(here, PotshotError::Down);
        let mut gun = self.gun(seat);
        let part = gun.life == track.life && gun.rounds < MAGAZINE;
        ensure(part && now + BUNCH_MS >= gun.ready, PotshotError::NotReady);
        gun.rounds = MAGAZINE;
        // The next shot may come as much sooner than this call did.
        gun.ready = now + RELOAD_MS - BUNCH_MS;
        self.guns.at_mut(&seat).set_exclusive(&gun);
    }

    /// Ends a round whose time is up. Anyone may call this.
    pub fn end(&mut self) {
        let now = millis();
        let round = self.round.get();
        ensure(now >= round.ends, PotshotError::TooSoon);
        self.finish(round, now, None);
    }
}

#[contract]
impl FlybyApp for Potshot {
    fn flyby_receive(
        &mut self,
        delegation: u64,
        app: &StellarAddress,
        _key: Key,
        state: State,
        _data: Data,
    ) {
        let config = self.config.get();
        ensure(config.port == get_caller(), PotshotError::NotAllowed);
        ensure(*app == config.home, PotshotError::Stranger);
        let open = self.room.try_get().none_if_missing().is_some();
        ensure(!open, PotshotError::WrongRoom);
        let whole = state.as_slice().len().is_multiple_of(WIN);
        ensure(whole, PotshotError::BadState);
        self.room.set_exclusive(&delegation);
        self.standings.set(&state);
    }

    /// The standings go home when their owner asks for them on Stellar.
    fn flyby_release(&mut self, delegation: u64) {
        let port = self.config.get().port;
        let operator = get_caller() == port.client().operator();
        ensure(operator, PotshotError::NotAllowed);
        let room = self.room.try_get().none_if_missing();
        ensure(room == Some(delegation), PotshotError::WrongRoom);
        self.finish_late(millis());
        self.room.delete_exclusive();
        port.client().release(delegation, self.standings.get());
    }
}
