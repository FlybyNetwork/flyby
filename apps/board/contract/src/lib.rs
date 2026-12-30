//! One board that everybody plays on, on the session. Its Stellar half is `apps/board/stellar`.
//! Red against blue: a round ends once a side is `LEAD` presses ahead, or when its time is up. A timer ends it, so no page has to.
#![cfg_attr(not(feature = "dev"), no_std)]

use core::cmp::Ordering;
use flyby_engine::*;
use thruput_sdk::storage::{Deletable, Map, Node, Value};
use thruput_sdk::*;

#[path = "../../stellar/src/record.rs"]
pub mod record;
use record::{Presses, Rounds};

thruput_sdk::declare_mock_contract!();

/// This many presses ahead win a round. The page reads it from `board`.
pub const LEAD: u32 = 25;
/// How long a round takes at most.
pub const ROUND_MS: u64 = 30_000;
/// The least time between two commits. A round that ends sooner after the last one is saved by a later tick.
pub const SAVE_MS: u64 = 5_000;
/// How often the timer looks.
pub const BEAT_MS: u32 = 500;
/// A timer that should have come this long ago is lost.
pub const LATE_MS: u64 = 5_000;
const MS: u64 = 1_000_000;

#[contract_exception]
pub enum BoardError {
    AlreadyInitialized = 1,
    /// The record came from a contract other than the board's on Stellar.
    Stranger = 2,
    NotAllowed = 3,
    NotHere = 4,
    BadState = 5,
}

#[contract_type]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Config {
    pub port: Address<FlybyPortClient>,
    /// The board's contract on Stellar.
    pub home: StellarAddress,
    pub tasks: Address<FlybyTasksClient>,
}

#[contract_type]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Clock {
    /// When the round that is on ends.
    pub ends: Option<TimePoint>,
    pub saved: TimePoint,
    /// Whether Stellar lacks a round that has ended.
    pub is_behind: bool,
}

/// All that a page shows.
#[contract_type]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct View {
    pub round: u32,
    pub red: u32,
    pub blue: u32,
    pub red_rounds: u32,
    pub blue_rounds: u32,
    /// None until somebody presses, which starts the round. A visitor's own clock may be wrong, so this isn't when it ends.
    pub ms_left: Option<u64>,
    pub lead: u32,
}

#[derive(Event, Clone, Debug)]
pub struct ChangedEvent {
    #[topic]
    pub delegation: u64,
}

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Board {
    config: Value<Config>,
    rounds: Map<u64, Value<Rounds>>,
    clocks: Map<u64, Value<Clock>>,
    /// Calls that only add don't wait for each other, so everybody's fit in one block.
    presses: Map<u64, Node<Sums<Presses>>>,
}

impl Board {
    fn get(&self, delegation: u64) -> Option<(Rounds, Clock)> {
        let rounds = self.rounds.at(&delegation).try_get().none_if_missing()?;
        Some((rounds, self.clocks.at(&delegation).get()))
    }

    fn count(&mut self, delegation: u64, blue: bool) {
        self.presses.at_mut(&delegation).add(|presses| {
            if blue {
                presses.blue += 1;
            } else {
                presses.red += 1;
            }
        });
        log_event(&ChangedEvent { delegation });
    }

    fn start_timer(&self, delegation: u64) {
        let tasks = self.config.get().tasks;
        tasks.client().schedule(delegation, BEAT_MS, u32::MAX);
    }

    /// Adds the round that is on to `rounds` if it's over.
    fn end(&self, delegation: u64, clock: &Clock, rounds: &mut Rounds) -> bool {
        let presses = self.presses.at(&delegation).get();
        let is_over = clock.ends.as_ref().is_some_and(|ends| now() >= **ends) || is_won(&presses);
        if is_over {
            match presses.red.cmp(&presses.blue) {
                Ordering::Greater => rounds.red += 1,
                Ordering::Less => rounds.blue += 1,
                Ordering::Equal => rounds.even += 1,
            }
        }
        is_over
    }
}

fn now() -> u64 {
    *get_block_timepoint()
}

fn is_won(presses: &Presses) -> bool {
    presses.red.abs_diff(presses.blue) >= LEAD
}

#[contract(throws = BoardError, emits(ChangedEvent))]
impl Board {
    pub fn initialize(&mut self, config: &Config) {
        ensure(
            self.config.try_get().none_if_missing().is_none(),
            BoardError::AlreadyInitialized,
        );
        self.config.set_exclusive(config);
    }

    /// None before the board arrives, and once it has gone home.
    pub fn board(&self, delegation: u64) -> Option<View> {
        let (rounds, clock) = self.get(delegation)?;
        let presses = self.presses.at(&delegation).get();
        Some(View {
            round: rounds.number(),
            red: presses.red,
            blue: presses.blue,
            red_rounds: rounds.red,
            blue_rounds: rounds.blue,
            ms_left: clock.ends.map(|ends| (*ends).saturating_sub(now()) / MS),
            lead: LEAD,
        })
    }

    /// One press in `round`, which the first one starts. One that comes too late counts for nothing, also not in the next round.
    pub fn press(&mut self, delegation: u64, round: u32, blue: bool) {
        let (rounds, mut clock) = self.get(delegation).or_throw(BoardError::NotHere);
        if rounds.number() != round {
            return;
        }
        let now = now();
        let Some(ends) = clock.ends.as_ref().map(|ends| **ends) else {
            clock.ends = Some(TimePoint::new(now + ROUND_MS * MS));
            // Exclusive, so of two first presses in one block the second runs again and finds the round on.
            self.clocks.at_mut(&delegation).set_exclusive(&clock);
            self.start_timer(delegation);
            return self.count(delegation, blue);
        };
        if now < ends && !is_won(&self.presses.at(&delegation).get()) {
            self.count(delegation, blue);
            return;
        }
        // Not at every press, as each start puts off the next look.
        let tasks = self.config.get().tasks.client();
        let task = tasks.task(&get_current_address(), delegation);
        if task.is_none_or(|task| now >= *task.due + LATE_MS * MS) {
            self.start_timer(delegation);
        }
    }
}

#[contract]
impl FlybyTick for Board {
    /// Ends the round once it is over, and commits what Stellar lacks. True while there is any of that to do.
    fn flyby_tick(&mut self, delegation: u64) -> bool {
        let config = self.config.get();
        ensure(config.tasks == get_caller(), BoardError::NotAllowed);
        let Some((mut rounds, mut clock)) = self.get(delegation) else {
            return false;
        };
        let now = now();
        let is_over = self.end(delegation, &clock, &mut rounds);
        if is_over {
            clock.ends = None;
            clock.is_behind = true;
            self.rounds.at_mut(&delegation).set_exclusive(&rounds);
            // None is added in this block, as each press sees that the round is over.
            self.presses.at_mut(&delegation).delete();
            log_event(&ChangedEvent { delegation });
        }
        let saves = clock.is_behind && now >= *clock.saved + SAVE_MS * MS;
        if saves {
            clock.is_behind = false;
            clock.saved = TimePoint::new(now);
            config.port.client().commit(delegation, rounds.to_state());
        }
        if is_over || saves {
            self.clocks.at_mut(&delegation).set_exclusive(&clock);
        }
        clock.ends.is_some() || clock.is_behind
    }
}

#[contract]
impl FlybyApp for Board {
    fn flyby_receive(
        &mut self,
        delegation: u64,
        app: &StellarAddress,
        _key: Key,
        state: State,
        _data: Data,
    ) {
        let config = self.config.get();
        ensure(config.port == get_caller(), BoardError::NotAllowed);
        ensure(*app == config.home, BoardError::Stranger);
        let rounds = Rounds::from_state(&state).or_throw(BoardError::BadState);
        self.rounds.at_mut(&delegation).set(&rounds);
        self.clocks.at_mut(&delegation).set(&Clock {
            ends: None,
            saved: TimePoint::new(0),
            is_behind: false,
        });
    }

    /// The board is everybody's, so only the session's operator sends it home, once its owner asked on Stellar. A round that isn't over yet is lost.
    fn flyby_release(&mut self, delegation: u64) {
        let port = self.config.get().port;
        ensure(
            get_caller() == port.client().operator(),
            BoardError::NotAllowed,
        );
        let (mut rounds, clock) = self.get(delegation).or_throw(BoardError::NotHere);
        self.end(delegation, &clock, &mut rounds);
        self.rounds.at_mut(&delegation).delete_exclusive();
        self.clocks.at_mut(&delegation).delete_exclusive();
        // The presses stay behind. To delete them, this would have to wait for a block without any.
        // Pages read again after this, and see that the board has gone.
        log_event(&ChangedEvent { delegation });
        port.client().release(delegation, rounds.to_state());
    }
}
