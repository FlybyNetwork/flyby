//! Outgrow: one arena for up to sixteen players, whose size is the money they hold. Whoever is eaten loses all of it to
//! the eater, and whoever gets out keeps it. A timer moves everyone twenty times a second, by what each last wished.
//!
//! Only the timer's steps change the arena. A player's calls write nothing but their own seat, so that all of them can
//! act in the same block. The tokens held are always those in the arena, in stakes that wait for it, and owed to players.
//!
//! On Stellar `stellar/standings` keeps its best players, and `apps/outgrow/stellar` its last rounds.
#![cfg_attr(not(feature = "dev"), no_std)]

extern crate alloc;

use alloc::vec::Vec;
use flyby_engine::*;
use thruput_erc20_if::ERC20Client;
use thruput_sdk::storage::{Balance, Deletable, Map, Value};
use thruput_sdk::*;

pub mod arena;

use arena::{Arena, DOTS, Dot, FAR, Ground, LEAVE_MS, Out, PIECES, SEATS, SILENT_MS, STAKE, Spot, Why, Wish, decode_dots, encode_dots, put_spot};

thruput_sdk::declare_mock_contract!();

type Bytes = BytesM<4096>;

pub const BEAT_MS: u32 = 50;
/// A step makes up for no more than this, however late it is.
const LATE_MS: u64 = 200;
/// Without a step for this long the arena has stopped, as in a session with no room left or if the operator gave up on
/// its timer: players may `leave` it, and `wake` starts another timer.
pub const STOPPED_MS: u64 = 10_000;
pub const ROUND_MS: u64 = 180_000;
pub const REST_MS: u64 = 6000;
/// Nobody comes in this close to the end of a round: they wait for the next.
pub const SHUT_MS: u64 = 20_000;
/// The arena draws in over this long before the end, to this many hundredths.
pub const DRAWS_MS: u64 = 30_000;
pub const DRAWN: i32 = 35;
/// Dots are kept in so many parts, so that a step writes only those that changed.
const PLOTS: usize = 8;
const PLOT: usize = DOTS / PLOTS;
/// With so many still to be paid nobody gets in, so that the queue never holds more than these and one for each seat and the house.
pub const CROWD: usize = SEATS;
/// How many a step pays.
const PAID: usize = 4;

/// The standings keep this many players.
pub const BEST: usize = 20;
/// A player on Stellar and the hundredths they got out with.
const ROW: usize = 36;
pub const CENT: u64 = 100_000;

/// What it holds for a player, by the numbers it tells the token: their stake or what it grew to, and what they are owed.
const AT_STAKE: u64 = 0;
const OWED: u64 = 1;

#[contract_exception]
pub enum OutgrowError {
    AlreadyInitialized = 1,
    NotAllowed = 2,
    /// The room came from a contract other than this game's on Stellar.
    Stranger = 3,
    /// This game already has its room, or has none yet.
    WrongRoom = 4,
    BadState = 5,
    /// Somebody else has it, or too many who got out are still to be paid.
    SeatTaken = 6,
    AlreadyIn = 7,
    NothingOwed = 8,
    /// The arena goes on, so whoever wants out has to say so with `steer`.
    NotStopped = 9,
}

#[contract_type]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Config {
    pub port: Address<FlybyPortClient>,
    /// The game's contract on Stellar, and the one there that keeps the last rounds.
    pub home: StellarAddress,
    pub rounds: StellarAddress,
    pub tasks: Address<FlybyTasksClient>,
    pub token: Address<ERC20Client>,
    /// Gives what is strewn beside the stakes, and gets what lies about if the room goes home with nobody in the arena.
    pub house: ContractAddress,
    /// The house's own players, who get no place in the standings.
    pub bots: Vec<ContractAddress>,
}

/// What only the player's own calls write.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Seat {
    pub player: ContractAddress,
    /// Counts who sat here. One that has not begun is a stake that waits.
    pub life: u32,
    pub aim: Spot,
    pub splits: u32,
    pub shots: u32,
    pub leaves: bool,
    /// The number of their last call, and when it came.
    pub call: u32,
    pub at: u64,
}

/// What only the steps write, beside the arena.
#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Clock {
    pub round: u32,
    /// In milliseconds. It rests from its end on.
    pub ends: u64,
    pub is_over: bool,
    /// The last step.
    pub at: u64,
    /// The last life that began in each seat, and which of them are in the arena, a bit for each.
    pub lives: Vec<u32>,
    pub here: u32,
    /// Players who are to be paid, each once and the first first, and all that is owed.
    pub queue: Vec<ContractAddress>,
    pub owed: u64,
    /// How much of all that was ever given to the ground has come there.
    pub given: u64,
}

#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Sitter {
    pub player: ContractAddress,
    pub life: u32,
    /// In the arena, or waiting for the next round.
    pub is_in: bool,
}

/// How somebody's last life ended, for a page that missed it.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct End {
    pub life: u32,
    pub out: Out,
    pub eater: Option<ContractAddress>,
}

/// What the record of a round needs beside the clock. Only written when somebody gets money.
#[contract_type]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Tally {
    /// All that was ever owed to somebody, without stakes that no round had begun for.
    pub paid: u64,
    /// How many of those stakes were given back. They count as lives too.
    pub returned: u32,
    /// The most that one got since the last record.
    pub best: u64,
    /// The totals in the last record.
    pub last: Totals,
}

/// Of all rounds so far: what came into the arena, and what went out to players or, from a room that goes home, to the house.
#[contract_type]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Totals {
    pub lives: u32,
    pub given: u64,
    pub paid: u64,
}

/// Where all the tokens are that the contract holds.
#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Books {
    pub arena: u64,
    pub dots: u64,
    pub waiting: u64,
    pub owed: u64,
}

#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Winner {
    pub player: ContractAddress,
    /// In hundredths.
    pub worth: u32,
}

/// The arena after a step, packed as `pack` does. A large one comes in parts.
#[derive(Event, Clone, Debug)]
pub struct StepEvent {
    /// The block time in milliseconds.
    pub time: u64,
    pub is_last: bool,
    pub data: BytesM<896>,
}

#[derive(Event, Clone, Debug)]
pub struct SeatEvent {
    pub seat: u32,
    pub life: u32,
    pub player: ContractAddress,
}

#[derive(Event, Clone, Debug)]
pub struct OutEvent {
    pub out: Out,
    pub player: ContractAddress,
}

#[derive(Event, Clone, Debug)]
pub struct RoundEvent {
    pub round: u32,
    pub ends: u64,
    pub is_over: bool,
    /// The biggest at its end.
    pub winner: Option<Winner>,
}

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Outgrow {
    config: Value<Config>,
    /// The delegation this game runs on. Whoever puts money in writes it exclusively, and so do the timer's last step and
    /// the release: they would not see each other in one block, and the money would stay with nobody to move it.
    room: Value<u64>,
    seats: Map<u32, Value<Seat>>,
    /// The seat each player took last.
    joined: Map<ContractAddress, Value<u32>>,
    clock: Value<Clock>,
    /// As `Arena::encode` has it.
    arena: Value<Bytes>,
    plots: Map<u32, Value<Bytes>>,
    owed: Map<ContractAddress, Balance>,
    ends: Map<ContractAddress, Value<End>>,
    /// All that was ever given to the ground.
    given: Value<u64>,
    /// `ROW` bytes for each, best first, as kept on Stellar.
    standings: Value<State>,
    tally: Value<Tally>,
}

fn millis() -> u64 {
    *get_block_timepoint() / 1_000_000
}

fn decode(state: &State) -> Vec<Winner> {
    let winner = |bytes: &[u8; ROW]| Winner {
        player: ContractAddress::new(bytes[..32].try_into().unwrap()),
        worth: u32::from_be_bytes(bytes[32..].try_into().unwrap()),
    };
    state.as_slice().as_chunks().0.iter().map(winner).collect()
}

fn encode(standings: &[Winner]) -> State {
    let mut bytes = Vec::with_capacity(standings.len() * ROW);
    for winner in standings {
        bytes.extend_from_slice(winner.player.as_slice());
        bytes.extend_from_slice(&winner.worth.to_be_bytes());
    }
    let state = bytes.as_slice().try_into().ok();
    state.or_throw(OutgrowError::BadState)
}

/// Ranks a player by the most they ever got out with, and tells whether that changed anything.
fn rank(standings: &mut Vec<Winner>, player: ContractAddress, worth: u32) -> bool {
    match standings.iter_mut().find(|w| w.player == player) {
        Some(known) if known.worth >= worth => return false,
        Some(known) => known.worth = worth,
        None => {
            if worth == 0 || standings.get(BEST - 1).is_some_and(|w| w.worth >= worth) {
                return false;
            }
            standings.truncate(BEST - 1);
            standings.push(Winner { player, worth });
        }
    }
    standings.sort_by_key(|w| core::cmp::Reverse(w.worth));
    true
}

fn kept(bytes: Vec<u8>) -> Bytes {
    bytes.try_into().ok().or_throw(OutgrowError::BadState)
}

/// Money in hundreds of its smallest unit, which is as exact as a radius is.
fn worth(bytes: &mut Vec<u8>, worth: u64) {
    bytes.extend_from_slice(&((worth / 100) as u32).to_be_bytes());
}

fn dot(bytes: &mut Vec<u8>, n: usize, dot: &Dot) {
    bytes.push(n as u8);
    put_spot(bytes, dot.at);
    worth(bytes, dot.worth as u64);
}

/// The players, pieces, viruses and shots, and the dots that changed, each kind after how many there are.
fn pack(arena: &Arena, ground: &Ground, seats: &[Option<Seat>], here: u32) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(2048);
    let is_in = |n: &usize| here >> n & 1 == 1;
    bytes.push(here.count_ones() as u8);
    for n in (0..SEATS).filter(is_in) {
        let (life, call) = (arena.lives[n], seats[n].map_or(0, |s| s.call));
        // 255 is one who stays.
        let leaving = life.leaving.map_or(255, |ms| (ms.min(LEAVE_MS) / 20) as u8);
        bytes.extend_from_slice(&[n as u8, call as u8, life.safe.div_ceil(100) as u8, leaving]);
    }
    bytes.push(arena.pieces.len() as u8);
    for p in &arena.pieces {
        // The high bit is of one that can join its others.
        bytes.push(p.id as u8 | if p.apart == 0 { 128 } else { 0 });
        put_spot(&mut bytes, p.at);
        worth(&mut bytes, p.worth);
    }
    bytes.push(arena.pieces.iter().filter(|p| p.lunges > 0).count() as u8);
    for p in arena.pieces.iter().filter(|p| p.lunges > 0) {
        bytes.push(p.id as u8);
        put_spot(&mut bytes, p.lunge);
        bytes.push((p.lunges / 2) as u8);
    }
    bytes.push(arena.viruses.len() as u8);
    for v in &arena.viruses {
        put_spot(&mut bytes, v.at);
        bytes.push(v.hits as u8);
    }
    bytes.push(arena.shots.len() as u8);
    for s in &arena.shots {
        put_spot(&mut bytes, s.from);
        put_spot(&mut bytes, s.way);
        bytes.push((s.left / 2) as u8);
    }
    let changed = || (0..DOTS).filter(|n| ground.changed[*n]);
    bytes.push(changed().count() as u8);
    for n in changed() {
        dot(&mut bytes, n, &ground.dots[n]);
    }
    bytes
}

/// How far the arena reaches so long before the end.
pub fn side(left: u64) -> i32 {
    let gone = DRAWS_MS.saturating_sub(left) as i32;
    arena::ARENA - arena::ARENA * (100 - DRAWN) / 100 * (gone / 10) / (DRAWS_MS as i32 / 10)
}

/// At a time, so that no sum can overflow.
pub const MOST_GIVEN: u64 = 1000 * STAKE;

impl Outgrow {
    /// So that the room is still there, with its timer, when this block is over: see `room`.
    fn hold_room(&mut self) {
        let room = self.open_room().or_throw(OutgrowError::WrongRoom);
        self.room.set_exclusive(&room);
    }

    fn open_room(&self) -> Option<u64> {
        self.room.try_get().none_if_missing()
    }

    fn seat(&self, seat: u32) -> Option<Seat> {
        self.seats.at(&seat).try_get().none_if_missing()
    }

    fn all_seats(&self) -> Vec<Option<Seat>> {
        (0..SEATS as u32).map(|n| self.seat(n)).collect()
    }

    fn arena(&self) -> Arena {
        Arena::decode(self.arena.get().as_slice())
    }

    fn dots(&self) -> Vec<Dot> {
        let mut dots = Vec::with_capacity(DOTS);
        for n in 0..PLOTS as u32 {
            decode_dots(self.plots.at(&n).get().as_slice(), &mut dots);
        }
        dots
    }

    fn given(&self) -> u64 {
        self.given.try_get().none_if_missing().unwrap_or(0)
    }

    /// Takes what was given since the last time to the ground.
    fn take_gifts(&self, clock: &mut Clock, arena: &mut Arena) {
        let given = self.given();
        arena.pool += given - core::mem::replace(&mut clock.given, given);
    }

    fn write_dots(&mut self, ground: &Ground) {
        for n in 0..PLOTS {
            let part = n * PLOT..(n + 1) * PLOT;
            if ground.changed[part.clone()].contains(&true) {
                self.plots.at_mut(&(n as u32)).set_exclusive(&kept(encode_dots(&ground.dots[part])));
            }
        }
    }

    fn hold(&self, of: u64, player: &ContractAddress, amount: i128) {
        FlybyTokenClient::new(&self.config.get().token).hold_for(of, player, amount);
    }

    /// Says what everyone in the arena is worth now. Whenever somebody gets out, all have to be said again: what they take along may
    /// have been another's when that was last said, and all together would be more than there is.
    fn hold_worths(&self, clock: &Clock, arena: &Arena, seats: &[Option<Seat>]) {
        for (n, worth) in arena.worths().into_iter().enumerate() {
            if let Some(seat) = seats[n].filter(|_| clock.here >> n & 1 == 1) {
                self.hold(AT_STAKE, &seat.player, worth as i128);
            }
        }
    }

    /// Writes down what a player is to get. It is paid by a later step.
    fn owe(&mut self, clock: &mut Clock, player: ContractAddress, amount: u64) {
        self.owed.at_mut(&player).increase(amount as i128);
        self.hold(OWED, &player, self.owed.at(&player).get());
        clock.owed += amount;
        if !clock.queue.contains(&player) {
            clock.queue.push(player);
        }
    }

    /// Pays a player what they are owed. If the token refuses, it stays owed, and only `collect` tries again.
    fn pay(&mut self, clock: &mut Clock, player: ContractAddress) -> bool {
        clock.queue.retain(|queued| *queued != player);
        let amount = self.owed.at(&player).get();
        let token = self.config.get().token;
        if amount == 0 || token.client().try_transfer(&player, amount).is_err() {
            return false;
        }
        self.owed.at_mut(&player).decrease(amount);
        self.hold(OWED, &player, 0);
        clock.owed -= amount as u64;
        true
    }

    /// Tells who is out, and why.
    fn tell(&mut self, seats: &[Option<Seat>], out: Out) -> Option<ContractAddress> {
        let Seat { player, life, .. } = seats[out.seat as usize]?;
        let eater = seats[out.by as usize].filter(|_| out.why == Why::Eaten).map(|s| s.player);
        self.ends.at_mut(&player).set(&End { life, out, eater });
        self.hold(AT_STAKE, &player, 0);
        log_event(&OutEvent { out, player });
        Some(player)
    }

    /// Gives a stake back that no round has begun for.
    fn give_back(&mut self, clock: &mut Clock, seats: &[Option<Seat>], seat: usize) {
        let out = Out { seat: seat as u32, why: Why::Back, by: 0, worth: STAKE };
        clock.lives[seat] += 1;
        if let Some(player) = self.tell(seats, out) {
            self.owe(clock, player, STAKE);
        }
        self.count(|tally| tally.returned += 1);
    }

    fn count(&mut self, change: impl FnOnce(&mut Tally)) {
        let mut tally = self.tally.get();
        change(&mut tally);
        self.tally.set_exclusive(&tally);
    }

    /// The round that just ended, as `apps/outgrow/stellar` reads it. `left` is what lies in the arena for the next.
    fn record(&mut self, clock: &Clock, left: u64) -> Data {
        let mut tally = self.tally.get();
        let lives = clock.lives.iter().sum::<u32>() - tally.returned;
        let now = Totals { lives, given: clock.given, paid: tally.paid };
        let last = core::mem::replace(&mut tally.last, now);
        let best = core::mem::take(&mut tally.best);
        self.tally.set_exclusive(&tally);
        let stakes = |lives: u32| lives as u64 * STAKE;
        let mut bytes = Vec::with_capacity(80);
        bytes.extend_from_slice(&clock.round.to_be_bytes());
        bytes.extend_from_slice(&(now.lives - last.lives).to_be_bytes());
        for number in [
            clock.ends.min(millis()) / 1000,
            stakes(now.lives - last.lives),
            now.given - last.given,
            now.paid - last.paid,
            left,
            best,
            stakes(now.lives),
            now.given,
            now.paid,
        ] {
            bytes.extend_from_slice(&number.to_be_bytes());
        }
        bytes.as_slice().try_into().ok().or_throw(OutgrowError::BadState)
    }

    /// Tells who is out, owes them what they are worth with their `share` of it, and keeps on Stellar who was worth the most without,
    /// bots aside.
    /// Whoever is the last to get out ends the round, for nobody gets into it any more: then Stellar gets its record too.
    /// `dots` are as in storage if there are none.
    fn settle(&mut self, clock: &mut Clock, arena: &Arena, dots: Option<&[Dot]>, seats: &[Option<Seat>], outs: Vec<Out>, share: &dyn Fn(u64) -> u64) {
        if outs.is_empty() {
            return;
        }
        let Config { port, rounds, bots, .. } = self.config.get();
        let (mut paid, mut best) = (0, 0);
        let mut standings = None;
        for mut out in outs {
            let own = out.worth;
            out.worth += share(own);
            clock.here &= !(1 << out.seat);
            let Some(player) = self.tell(seats, out) else { continue };
            if out.why == Why::Eaten {
                continue;
            }
            self.owe(clock, player, out.worth);
            paid += out.worth;
            best = out.worth.max(best);
            if bots.contains(&player) {
                continue;
            }
            let all = standings.get_or_insert_with(|| (decode(&self.standings.get()), false));
            all.1 |= rank(&mut all.0, player, (own / CENT) as u32);
        }
        self.hold_worths(clock, arena, seats);
        if paid > 0 {
            self.count(|tally| (tally.paid, tally.best) = (tally.paid + paid, tally.best.max(best)));
        }
        let ranked = standings.filter(|all| all.1);
        if let Some((standings, _)) = &ranked {
            self.standings.set(&encode(standings));
        }
        let is_over = clock.here == 0;
        if let Some(room) = self.open_room().filter(|_| is_over || ranked.is_some()) {
            // An action only goes along with a commit, so there is one even if nobody ranks higher.
            port.client().commit(room, self.standings.get());
            if is_over {
                let worth = |dots: &[Dot]| dots.iter().map(|d| d.worth as u64).sum::<u64>();
                let left = arena.money() + dots.map_or_else(|| worth(&self.dots()), worth);
                port.client().act(room, &rounds, self.record(clock, left));
            }
        }
    }

    fn step(&mut self) -> bool {
        let now = millis();
        let mut clock = self.clock.get();
        let mut arena = self.arena();
        let seats = self.all_seats();
        let mut ground = Ground::new(self.dots());
        self.take_gifts(&mut clock, &mut arena);

        let waits = |clock: &Clock, n: usize| seats[n].is_some_and(|s| s.life > clock.lives[n]);
        let is_waiting = (0..SEATS).any(|n| waits(&clock, n));
        if now < clock.ends || !clock.is_over {
            if now >= clock.ends {
                self.end_round(&mut clock, &mut arena, &mut ground, &seats);
            }
        }
        // An empty arena begins anew with whoever comes.
        let is_free = if clock.is_over { now >= clock.ends + REST_MS } else { clock.here == 0 };
        if is_waiting && is_free {
            clock.round += 1;
            clock.ends = now + ROUND_MS;
            clock.is_over = false;
            log_event(&RoundEvent { round: clock.round, ends: clock.ends, is_over: false, winner: None });
        }
        for n in (0..SEATS).filter(|_| is_waiting) {
            if waits(&clock, n) && seats[n].is_some_and(|s| s.leaves) {
                self.give_back(&mut clock, &seats, n);
            }
        }
        let is_new_second = now / 1000 != clock.at / 1000;
        let ms = now.saturating_sub(clock.at).min(LATE_MS) as u32;
        clock.at = now;
        if !clock.is_over {
            let left = clock.ends - now;
            // Whoever waited has nothing to say before the round begins.
            let began = clock.ends.saturating_sub(ROUND_MS);
            for n in (0..SEATS).filter(|_| is_waiting && left > SHUT_MS) {
                if waits(&clock, n) {
                    clock.lives[n] += 1;
                    clock.here |= 1 << n;
                    arena.enter(n, side(left));
                }
            }
            let mut wishes = [Wish::default(); SEATS];
            for (n, seat) in seats.iter().enumerate() {
                if let Some(s) = seat.filter(|_| clock.here >> n & 1 == 1) {
                    // Nobody can work out what comes next before the calls of this very step.
                    arena.random ^= (s.aim.x as u64) << 32 ^ s.aim.y as u64 ^ now << 8;
                    let is_silent = now >= s.at.max(began) + SILENT_MS;
                    wishes[n] = Wish { aim: s.aim, splits: s.splits, shots: s.shots, leaves: s.leaves, is_silent };
                }
            }
            arena.random |= 1;
            let outs = arena.step(&mut ground, &wishes, ms, side(left));
            // Not in every step, as each is an event of its own.
            if is_new_second && outs.is_empty() {
                self.hold_worths(&clock, &arena, &seats);
            }
            self.settle(&mut clock, &arena, Some(&ground.dots), &seats, outs, &|_| 0);
        }
        for _ in 0..PAID {
            let Some(&player) = clock.queue.first() else { break };
            self.pay(&mut clock, player);
        }
        let bytes = pack(&arena, &ground, &seats, clock.here);
        let parts = bytes.chunks(896);
        let last = parts.len() - 1;
        for (n, part) in parts.enumerate() {
            let data = part.try_into().ok().or_throw(OutgrowError::BadState);
            log_event(&StepEvent { time: now, is_last: n == last, data });
        }
        let goes_on = clock.here != 0 || !clock.queue.is_empty() || (0..SEATS).any(|n| waits(&clock, n));
        if !goes_on && let Some(room) = self.open_room() {
            self.room.set_exclusive(&room);
        }
        self.clock.set_exclusive(&clock);
        self.arena.set_exclusive(&kept(arena.encode()));
        self.write_dots(&ground);
        goes_on
    }

    fn end_round(&mut self, clock: &mut Clock, arena: &mut Arena, ground: &mut Ground, seats: &[Option<Seat>]) {
        let outs = arena.finish(ground);
        let best = outs.iter().max_by_key(|out| out.worth);
        let winner = best.and_then(|out| {
            let worth = (out.worth / CENT) as u32;
            seats[out.seat as usize].map(|s| Winner { player: s.player, worth })
        });
        self.settle(clock, arena, Some(&ground.dots), seats, outs, &|_| 0);
        clock.is_over = true;
        log_event(&RoundEvent { round: clock.round, ends: clock.ends, is_over: true, winner });
    }
}

#[contract(throws = OutgrowError, emits(StepEvent, SeatEvent, OutEvent, RoundEvent))]
impl Outgrow {
    pub fn initialize(&mut self, config: &Config) {
        ensure(
            self.config.try_get().none_if_missing().is_none(),
            OutgrowError::AlreadyInitialized,
        );
        self.config.set_exclusive(config);
        let now = millis();
        self.clock.set(&Clock {
            round: 0,
            ends: 0,
            is_over: true,
            at: now,
            lives: alloc::vec![0; SEATS],
            here: 0,
            queue: Vec::new(),
            owed: 0,
            given: 0,
        });
        self.arena.set(&kept(Arena::new(*get_block_timepoint()).encode()));
        self.tally.set(&Tally::default());
        for n in 0..PLOTS as u32 {
            self.plots.at_mut(&n).set(&kept(encode_dots(&[Dot::default(); PLOT])));
        }
    }

    /// The round, when it ends and whether it is over.
    pub fn round(&self) -> (u32, u64, bool) {
        let clock = self.clock.get();
        (clock.round, clock.ends, clock.is_over)
    }

    pub fn sitters(&self) -> Vec<Option<Sitter>> {
        let clock = self.clock.get();
        let sitter = |n: usize| {
            let seat = self.seat(n as u32)?;
            let is_in = clock.here >> n & 1 == 1;
            let sits = is_in || seat.life > clock.lives[n];
            sits.then_some(Sitter { player: seat.player, life: seat.life, is_in })
        };
        (0..SEATS).map(sitter).collect()
    }

    /// Half of the dots, packed as in a step.
    pub fn ground(&self, half: u32) -> BytesM<1000> {
        let mut bytes = Vec::new();
        let dots = self.dots();
        for n in (0..DOTS).filter(|n| (*n >= DOTS / 2) == (half > 0) && dots[*n].worth > 0) {
            dot(&mut bytes, n, &dots[n]);
        }
        bytes.as_slice().try_into().ok().or_throw(OutgrowError::BadState)
    }

    pub fn books(&self) -> Books {
        let clock = self.clock.get();
        let waits = |n: &usize| self.seat(*n as u32).is_some_and(|s| s.life > clock.lives[*n]);
        Books {
            arena: self.arena().money(),
            dots: self.dots().iter().map(|d| d.worth as u64).sum(),
            waiting: (0..SEATS).filter(waits).count() as u64 * STAKE + self.given() - clock.given,
            owed: clock.owed,
        }
    }

    /// What the contract has of a seat, for a page that comes back to it.
    pub fn seat_of(&self, seat: u32) -> Option<Seat> {
        self.seat(seat)
    }

    pub fn end_of(&self, player: &ContractAddress) -> Option<End> {
        self.ends.at(player).try_get().none_if_missing()
    }

    pub fn owed_to(&self, player: &ContractAddress) -> i128 {
        self.owed.at(player).get()
    }

    /// The best players, best first.
    pub fn standings(&self) -> Vec<Winner> {
        let state = self.standings.try_get().none_if_missing();
        state.map(|state| decode(&state)).unwrap_or_default()
    }

    /// Takes a stake for a free seat. It is in the arena from the next step on or, late in a round, from the next round.
    pub fn enter(&mut self, seat: u32) {
        self.hold_room();
        self.wake();
        ensure((seat as usize) < SEATS, OutgrowError::SeatTaken);
        let clock = self.clock.get();
        ensure(clock.queue.len() < CROWD, OutgrowError::SeatTaken);
        let sits = |n: u32| self.seat(n).filter(|s| clock.here >> n & 1 == 1 || s.life > clock.lives[n as usize]);
        ensure(sits(seat).is_none(), OutgrowError::SeatTaken);
        let player = get_caller();
        let before = self.joined.at(&player).try_get().none_if_missing();
        let is_in = before.and_then(sits).is_some_and(|s| s.player == player);
        ensure(!is_in, OutgrowError::AlreadyIn);
        self.joined.at_mut(&player).set_exclusive(&seat);
        let life = clock.lives[seat as usize] + 1;
        self.seats.at_mut(&seat).set_exclusive(&Seat {
            player,
            life,
            aim: Spot::default(),
            splits: 0,
            shots: 0,
            leaves: false,
            call: 0,
            at: millis(),
        });
        let token = self.config.get().token;
        token.client().transfer_from(&player, &get_current_address(), STAKE as i128);
        self.hold(AT_STAKE, &player, STAKE as i128);
        log_event(&SeatEvent { seat, life, player });
    }

    /// Says what the player of a seat wants from now on. `aim` is where they point, from the middle of their pieces.
    /// `splits` and `shots` count all of this life, so that none is lost with a call, and `call` numbers its calls.
    #[allow(clippy::too_many_arguments)]
    pub fn steer(&mut self, seat: u32, life: u32, call: u32, aim: Spot, splits: u32, shots: u32, leaves: bool) {
        let mut mine = self.seat(seat).or_throw(OutgrowError::NotAllowed);
        ensure(mine.player == get_caller(), OutgrowError::NotAllowed);
        // One that comes late says what they wanted before, maybe in another life.
        if life != mine.life || call <= mine.call {
            return;
        }
        let near = |v: i32| v.clamp(-FAR, FAR);
        mine.aim = Spot { x: near(aim.x), y: near(aim.y) };
        mine.splits = splits.max(mine.splits);
        mine.shots = shots.max(mine.shots);
        mine.leaves = leaves;
        mine.call = call;
        mine.at = millis();
        self.seats.at_mut(&seat).set_exclusive(&mine);
    }

    /// Adds the house's money to what is strewn as dots, from the next step on. Nobody gets it back but by eating.
    /// Only the house may: a player could eat their own gift for a place in the standings, and each one keeps others from entering in its block.
    pub fn give(&mut self, amount: u64) {
        let giver = get_caller();
        ensure(giver == self.config.get().house, OutgrowError::NotAllowed);
        ensure(amount > 0 && amount <= MOST_GIVEN, OutgrowError::BadState);
        self.hold_room();
        self.given.set_exclusive(&(self.given() + amount));
        let token = self.config.get().token;
        token.client().transfer_from(&giver, &get_current_address(), amount as i128);
    }

    /// Starts the timer, which stops by itself when nobody is there. Anyone may call this; one that runs is left alone.
    pub fn wake(&mut self) {
        let room = self.open_room().or_throw(OutgrowError::WrongRoom);
        let tasks = self.config.get().tasks;
        let task = tasks.client().task(&get_current_address(), room);
        if task.is_none_or(|t| millis() > *t.due / 1_000_000 + STOPPED_MS) {
            tasks.client().schedule(room, BEAT_MS, u32::MAX);
        }
    }

    /// Takes the caller out of an arena that has stopped and pays them at once, or gives back the stake they wait with.
    pub fn leave(&mut self) {
        let (mut clock, seats) = (self.clock.get(), self.all_seats());
        ensure(millis() > clock.at + STOPPED_MS, OutgrowError::NotStopped);
        let player = get_caller();
        let sits = |n: &usize| {
            let is_mine = |s: Seat| s.player == player && (clock.here >> n & 1 == 1 || s.life > clock.lives[*n]);
            seats[*n].is_some_and(is_mine)
        };
        let n = (0..SEATS).find(sits).or_throw(OutgrowError::NotAllowed);
        if clock.here >> n & 1 == 1 {
            let mut arena = self.arena();
            let outs = arena.take(n, Why::Left).into_iter().collect();
            self.settle(&mut clock, &arena, None, &seats, outs, &|_| 0);
            self.arena.set_exclusive(&kept(arena.encode()));
        } else {
            self.give_back(&mut clock, &seats, n);
        }
        self.pay(&mut clock, player);
        self.clock.set_exclusive(&clock);
    }

    /// Pays a player what a step could not. Anyone may call this.
    pub fn collect(&mut self, player: &ContractAddress) {
        let mut clock = self.clock.get();
        ensure(self.pay(&mut clock, *player), OutgrowError::NothingOwed);
        self.clock.set_exclusive(&clock);
    }
}

#[contract]
impl FlybyApp for Outgrow {
    fn flyby_receive(&mut self, delegation: u64, app: &StellarAddress, _key: Key, state: State, _data: Data) {
        let config = self.config.get();
        ensure(config.port == get_caller(), OutgrowError::NotAllowed);
        ensure(*app == config.home, OutgrowError::Stranger);
        ensure(self.open_room().is_none(), OutgrowError::WrongRoom);
        let is_whole = state.as_slice().len().is_multiple_of(ROW);
        ensure(is_whole, OutgrowError::BadState);
        self.room.set_exclusive(&delegation);
        self.standings.set(&state);
    }

    /// The room goes home when its owner asks for it on Stellar. Everyone gets what they are worth and a share of what
    /// lies about, and stakes that waited go back. What lies about with nobody there goes to the house.
    fn flyby_release(&mut self, delegation: u64) {
        let port = self.config.get().port;
        ensure(get_caller() == port.client().operator(), OutgrowError::NotAllowed);
        ensure(self.open_room() == Some(delegation), OutgrowError::WrongRoom);
        let (mut clock, mut arena, seats) = (self.clock.get(), self.arena(), self.all_seats());
        let mut ground = Ground::new(self.dots());
        self.take_gifts(&mut clock, &mut arena);
        let outs = arena.finish(&mut ground);
        let (all, pool) = (outs.iter().map(|o| o.worth).sum::<u64>().max(1), arena.pool);
        let share = |own: u64| (pool as u128 * own as u128 / all as u128) as u64;
        arena.pool -= outs.iter().map(|o| share(o.worth)).sum::<u64>();
        // With the few units that cannot be shared evenly.
        if arena.pool > 0 {
            let (house, rest) = (self.config.get().house, core::mem::take(&mut arena.pool));
            self.owe(&mut clock, house, rest);
            self.count(|tally| tally.paid += rest);
        }
        self.settle(&mut clock, &arena, Some(&ground.dots), &seats, outs, &share);
        for n in 0..SEATS {
            if seats[n].is_some_and(|s| s.life > clock.lives[n]) {
                self.give_back(&mut clock, &seats, n);
            }
        }
        while let Some(&player) = clock.queue.first() {
            self.pay(&mut clock, player);
        }
        clock.is_over = true;
        clock.ends = clock.ends.min(millis());
        self.clock.set_exclusive(&clock);
        self.arena.set_exclusive(&kept(arena.encode()));
        self.write_dots(&ground);
        self.room.delete_exclusive();
        port.client().release(delegation, self.standings.get());
    }
}

#[contract]
impl FlybyTick for Outgrow {
    fn flyby_tick(&mut self, room: u64) -> bool {
        ensure(self.config.get().tasks == get_caller(), OutgrowError::NotAllowed);
        self.open_room() == Some(room) && self.step()
    }
}

#[cfg(feature = "dev")]
impl Outgrow {
    pub fn look(&self) -> Arena {
        self.arena()
    }

    /// Puts the arena into a state for tests that would take long to play.
    pub fn put(change: impl FnOnce(&mut Arena, &mut Clock, &mut Vec<Dot>)) {
        let mut game = thruput_sdk::storage::contract_state_root::<Self>();
        let (mut arena, mut clock) = (game.arena(), game.clock.get());
        let mut ground = Ground::new(game.dots());
        change(&mut arena, &mut clock, &mut ground.dots);
        ground.changed.fill(true);
        game.arena.set_exclusive(&kept(arena.encode()));
        game.clock.set_exclusive(&clock);
        game.write_dots(&ground);
    }
}
const _: () = assert!(SEATS * PIECES <= 128 && DOTS <= 256);
// The engine keeps no value above 4096 bytes. A `Clock` has 52 beside its seats and its queue.
const _: () = assert!(52 + 4 * SEATS + 32 * (CROWD + SEATS) <= 4096);
