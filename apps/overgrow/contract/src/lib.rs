//! Overgrow: up to eight players plant seeds in one garden and whoever holds
//! the most of it after a minute wins. A timer drives it, random values grow
//! it, and the standings are committed to Stellar after every round someone won.
//!
//! Its Stellar half is `apps/overgrow/stellar`.
#![cfg_attr(not(feature = "dev"), no_std)]

extern crate alloc;

use alloc::vec::Vec;
use flyby_engine::*;
use thruput_sdk::storage::{Deletable, Map, Value};
use thruput_sdk::*;

pub mod garden;

use garden::{CELLS, Garden, SEATS};

thruput_sdk::declare_mock_contract!();

/// Time between steps of growth.
pub const BEAT_MS: u32 = 250;
/// A tick this late has been given up by the operator, though its task still stands.
pub const GIVEN_UP_MS: u64 = 60_000;
/// Steps in a round, and then in the pause before the next.
pub const ROUND: u32 = 240;
pub const REST: u32 = 24;
/// Time between one player's seeds.
pub const SEED_MS: u64 = 2000;
/// The standings keep this many winners.
pub const WINNERS: usize = 20;
/// A winner on Stellar: a player and its wins.
const WIN: usize = 36;

#[contract_exception]
pub enum OvergrowError {
    AlreadyInitialized = 1,
    NotAllowed = 2,
    /// The room came from a contract other than this game's on Stellar.
    Stranger = 3,
    /// This game already has its room, or has none yet.
    WrongRoom = 4,
    BadState = 5,
    SeatTaken = 6,
    AlreadySeated = 7,
    OutsideGarden = 8,
    TooSoon = 9,
    RoundOver = 10,
}

#[contract_type]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Config {
    pub port: Address<FlybyPortClient>,
    /// The game's contract on Stellar.
    pub home: StellarAddress,
    pub tasks: Address<FlybyTasksClient>,
    pub random: Address<FlybyRandomClient>,
}

#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Seat {
    pub player: ContractAddress,
    /// Seeds planted, and where and when the last one went.
    pub seeds: u32,
    pub cell: u32,
    pub at: u64,
    /// The last round this player did anything in.
    pub round: u32,
}

#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Board {
    pub round: u32,
    pub step: u32,
    /// One byte per cell, row by row: zero, or a seat plus one.
    pub cells: BytesM<576>,
}

#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Winner {
    pub player: ContractAddress,
    pub wins: u32,
}

/// The garden after each step.
#[derive(Event, Clone, Debug)]
pub struct GrowEvent {
    pub board: Board,
}

#[derive(Event, Clone, Debug)]
pub struct SeatEvent {
    pub seat: u32,
    pub player: Option<ContractAddress>,
}

#[derive(Event, Clone, Debug)]
pub struct SeedEvent {
    pub seat: u32,
    pub cell: u32,
}

/// A finished round. Nobody wins a draw.
#[derive(Event, Clone, Debug)]
pub struct RoundEvent {
    pub round: u32,
    pub winner: Option<ContractAddress>,
}

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Overgrow {
    config: Value<Config>,
    /// The delegation this game runs on.
    room: Value<u64>,
    board: Value<Board>,
    seats: Map<u32, Value<Seat>>,
    /// The seat each player took last. Written by every `join`, so that two by
    /// one player in one block clash.
    joined: Map<ContractAddress, Value<u32>>,
    /// The number of each seat's last seed that is in the garden.
    sown: Map<u32, Value<u32>>,
    /// The step that waits for its random value.
    asked: Value<(u64, u32, u32)>,
    /// `WIN` bytes for each winner, best first, as kept on Stellar.
    standings: Value<State>,
    /// Every player's wins, so that one outside the standings can climb in.
    wins: Map<ContractAddress, Value<u32>>,
}

fn millis() -> u64 {
    *get_block_timepoint() / 1_000_000
}

fn read(cells: &BytesM<576>) -> Garden {
    let cells: Option<Garden> = cells.as_slice().try_into().ok();
    cells.or_throw(OvergrowError::BadState)
}

fn write(garden: &Garden) -> BytesM<576> {
    garden
        .as_slice()
        .try_into()
        .ok()
        .or_throw(OvergrowError::BadState)
}

fn decode(state: &State) -> Vec<Winner> {
    let winner = |bytes: &[u8; WIN]| Winner {
        player: ContractAddress::new(bytes[..32].try_into().unwrap()),
        wins: u32::from_be_bytes(bytes[32..].try_into().unwrap()),
    };
    state.as_slice().as_chunks().0.iter().map(winner).collect()
}

/// Ranks a player. Full standings make room only for someone with more wins than the last.
fn rank(standings: &mut Vec<Winner>, player: ContractAddress, wins: u32) {
    match standings.iter_mut().find(|w| w.player == player) {
        Some(winner) => winner.wins = wins,
        None => {
            if standings.len() >= WINNERS {
                if standings[WINNERS - 1].wins >= wins {
                    return;
                }
                standings.truncate(WINNERS - 1);
            }
            standings.push(Winner { player, wins });
        }
    }
    standings.sort_by_key(|w| core::cmp::Reverse(w.wins));
}

fn encode(standings: &[Winner]) -> State {
    let mut bytes = Vec::with_capacity(standings.len() * WIN);
    for winner in standings {
        bytes.extend_from_slice(winner.player.as_slice());
        bytes.extend_from_slice(&winner.wins.to_be_bytes());
    }
    bytes
        .as_slice()
        .try_into()
        .ok()
        .or_throw(OvergrowError::BadState)
}

impl Overgrow {
    fn open_room(&self) -> Option<u64> {
        self.room.try_get().none_if_missing()
    }

    fn seat(&self, seat: u32) -> Option<Seat> {
        self.seats.at(&seat).try_get().none_if_missing()
    }

    fn seated(&self) -> impl Iterator<Item = (u32, Seat)> + '_ {
        (0..SEATS as u32).filter_map(|n| self.seat(n).map(|seat| (n, seat)))
    }

    /// Puts the seeds planted since the last step into the garden.
    fn sow(&mut self, garden: &mut Garden) {
        let seats: Vec<_> = self.seated().collect();
        for (n, seat) in seats {
            let mut slot = self.sown.at_mut(&n);
            if slot.try_get().none_if_missing().unwrap_or(0) != seat.seeds {
                garden::plant(garden, seat.cell as usize, n as usize);
                slot.set(&seat.seeds);
            }
        }
    }

    fn finish(&mut self, room: u64, round: u32, garden: &Garden) {
        let winner = garden::leader(garden)
            .and_then(|n| self.seat(n as u32))
            .map(|seat| seat.player);
        if let Some(player) = winner {
            let mut standings = decode(&self.standings.get());
            // Standings brought from Stellar may know of wins this session has not seen.
            let known = standings.iter().find(|w| w.player == player);
            let mut count = self.wins.at_mut(&player);
            let wins = count.try_get().none_if_missing().unwrap_or(0);
            let wins = wins.max(known.map_or(0, |w| w.wins)).saturating_add(1);
            count.set(&wins);
            rank(&mut standings, player, wins);
            let state = encode(&standings);
            self.standings.set(&state);
            self.config.get().port.client().commit(room, state);
        }
        log_event(&RoundEvent { round, winner });
    }

    /// Frees the seats of players who sat a whole round out.
    fn clear_seats(&mut self, round: u32) {
        let idle: Vec<_> = self.seated().filter(|(_, s)| s.round < round).collect();
        for (n, _) in idle {
            self.seats.at_mut(&n).delete_exclusive();
            log_event(&SeatEvent {
                seat: n,
                player: None,
            });
        }
    }
}

#[contract(throws = OvergrowError, emits(GrowEvent, SeatEvent, SeedEvent, RoundEvent))]
impl Overgrow {
    pub fn initialize(&mut self, config: &Config) {
        ensure(
            self.config.try_get().none_if_missing().is_none(),
            OvergrowError::AlreadyInitialized,
        );
        self.config.set_exclusive(config);
        self.board.set(&Board {
            round: 1,
            step: 0,
            cells: write(&[0; CELLS]),
        });
    }

    pub fn board(&self) -> Board {
        self.board.get()
    }

    /// The players, seat by seat.
    pub fn players(&self) -> Vec<Option<ContractAddress>> {
        (0..SEATS as u32)
            .map(|n| self.seat(n).map(|seat| seat.player))
            .collect()
    }

    /// The best players, best first.
    pub fn standings(&self) -> Vec<Winner> {
        let state = self.standings.try_get().none_if_missing();
        state.map(|state| decode(&state)).unwrap_or_default()
    }

    /// Takes an empty seat, and starts the garden's timer if it stopped: only that frees seats.
    pub fn join(&mut self, seat: u32) {
        self.wake();
        ensure((seat as usize) < SEATS, OvergrowError::SeatTaken);
        ensure(self.seat(seat).is_none(), OvergrowError::SeatTaken);
        let player = get_caller();
        ensure(
            self.seated().all(|(_, taken)| taken.player != player),
            OvergrowError::AlreadySeated,
        );
        self.joined.at_mut(&player).set_exclusive(&seat);
        let sown = self.sown.at(&seat).try_get().none_if_missing();
        self.seats.at_mut(&seat).set_exclusive(&Seat {
            player,
            seeds: sown.unwrap_or(0),
            cell: 0,
            at: 0,
            round: self.board.get().round,
        });
        log_event(&SeatEvent {
            seat,
            player: Some(player),
        });
    }

    /// Starts the garden's timer, which stops by itself when nobody is
    /// seated. Anyone may call this; a running timer is left alone.
    pub fn wake(&mut self) {
        let room = self.open_room().or_throw(OvergrowError::WrongRoom);
        let tasks = self.config.get().tasks;
        let task = tasks.client().task(&get_current_address(), room);
        if task.is_none_or(|t| millis() > *t.due / 1_000_000 + GIVEN_UP_MS) {
            tasks.client().schedule(room, BEAT_MS, u32::MAX);
        }
    }

    /// Plants a seed that enters the garden at the next step.
    pub fn plant(&mut self, seat: u32, cell: u32) {
        let mut mine = self.seat(seat).or_throw(OvergrowError::NotAllowed);
        ensure(mine.player == get_caller(), OvergrowError::NotAllowed);
        ensure((cell as usize) < CELLS, OvergrowError::OutsideGarden);
        let board = self.board.get();
        ensure(board.step < ROUND, OvergrowError::RoundOver);
        let now = millis();
        ensure(now >= mine.at + SEED_MS, OvergrowError::TooSoon);
        // Only the last seed is kept, so it must be in the garden before the next.
        let sown = self.sown.at(&seat).try_get().none_if_missing();
        ensure(sown.unwrap_or(0) == mine.seeds, OvergrowError::TooSoon);
        mine.seeds = mine.seeds.wrapping_add(1);
        mine.cell = cell;
        mine.at = now;
        mine.round = board.round;
        self.seats.at_mut(&seat).set_exclusive(&mine);
        log_event(&SeedEvent { seat, cell });
    }
}

#[contract]
impl FlybyApp for Overgrow {
    fn flyby_receive(
        &mut self,
        delegation: u64,
        app: &StellarAddress,
        _key: Key,
        state: State,
        _data: Data,
    ) {
        let config = self.config.get();
        ensure(config.port == get_caller(), OvergrowError::NotAllowed);
        ensure(*app == config.home, OvergrowError::Stranger);
        ensure(self.open_room().is_none(), OvergrowError::WrongRoom);
        let whole = state.as_slice().len().is_multiple_of(WIN);
        ensure(whole, OvergrowError::BadState);
        self.room.set_exclusive(&delegation);
        self.standings.set(&state);
    }

    /// The room goes home when its owner asks for it on Stellar.
    fn flyby_release(&mut self, delegation: u64) {
        let port = self.config.get().port;
        ensure(
            get_caller() == port.client().operator(),
            OvergrowError::NotAllowed,
        );
        ensure(
            self.open_room() == Some(delegation),
            OvergrowError::WrongRoom,
        );
        self.room.delete_exclusive();
        port.client().release(delegation, self.standings.get());
    }
}

#[contract]
impl FlybyTick for Overgrow {
    /// Asks for the random value that the next step grows from.
    fn flyby_tick(&mut self, room: u64) -> bool {
        let config = self.config.get();
        ensure(config.tasks == get_caller(), OvergrowError::NotAllowed);
        if self.open_room() != Some(room) || self.seated().next().is_none() {
            return false;
        }
        let Board { round, step, .. } = self.board.get();
        // A slow value holds the garden still; asking twice would fail.
        let next = (room, round, step);
        if self.asked.try_get().none_if_missing() != Some(next) {
            self.asked.set_exclusive(&next);
            // Nobody bets on a garden, so the operator may know what grows.
            config.random.client().request(room, [0; 32]);
        }
        true
    }
}

#[contract]
impl FlybyRandomApp for Overgrow {
    fn flyby_random(&mut self, room: u64, value: [u8; 32]) {
        ensure(
            self.config.get().random == get_caller(),
            OvergrowError::NotAllowed,
        );
        if self.open_room() != Some(room) {
            return;
        }
        let mut board = self.board.get();
        let mut garden = read(&board.cells);
        board.step += 1;
        if board.step <= ROUND {
            self.sow(&mut garden);
            garden = garden::grow(&garden, &value);
            if board.step == ROUND {
                self.finish(room, board.round, &garden);
            }
        } else if board.step == ROUND + REST {
            self.clear_seats(board.round);
            // Seeds that missed the last step are spent, not kept for the next round.
            self.sow(&mut garden);
            garden = [0; CELLS];
            board.round += 1;
            board.step = 0;
        }
        board.cells = write(&garden);
        self.board.set_exclusive(&board);
        log_event(&GrowEvent { board });
    }
}
