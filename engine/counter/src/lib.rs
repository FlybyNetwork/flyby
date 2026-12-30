//! The session half of the counter example. Its Stellar half is
//! `stellar/counter`.
#![cfg_attr(not(feature = "dev"), no_std)]

use flyby_engine::*;
use thruput_sdk::storage::{Deletable, Map, Node, Value};
use thruput_sdk::*;

#[path = "../../../stellar/counter/src/record.rs"]
pub mod record;
use record::Count;

thruput_sdk::declare_mock_contract!();

#[contract_exception]
pub enum CounterError {
    AlreadyInitialized = 1,
    /// The record came from a contract other than the counter on Stellar.
    Stranger = 2,
    NotAllowed = 3,
    NotHere = 4,
    BadState = 5,
}

#[contract_type]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Config {
    pub port: Address<FlybyPortClient>,
    /// The counter contract on Stellar.
    pub home: StellarAddress,
    pub tasks: Address<FlybyTasksClient>,
    pub random: Address<FlybyRandomClient>,
}

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Counter {
    config: Value<Config>,
    players: Map<u64, Value<ContractAddress>>,
    counts: Map<u64, Node<Sums<Count>>>,
}

impl Counter {
    fn only_player(&self, delegation: u64) {
        let player = self.players.at(&delegation).try_get().none_if_missing();
        ensure(
            player.or_throw(CounterError::NotHere) == get_caller(),
            CounterError::NotAllowed,
        );
    }

    fn get(&self, delegation: u64) -> Option<Count> {
        let player = self.players.at(&delegation).try_get().none_if_missing();
        player.map(|_| self.counts.at(&delegation).get())
    }

    /// False once the record has gone home.
    fn add(&mut self, delegation: u64, amount: u64) -> bool {
        let player = self.players.at(&delegation).try_get().none_if_missing();
        if player.is_some() {
            self.counts
                .at_mut(&delegation)
                .add(|count| count.add(amount));
        }
        player.is_some()
    }
}

#[contract(throws = CounterError)]
impl Counter {
    pub fn initialize(&mut self, config: &Config) {
        ensure(
            self.config.try_get().none_if_missing().is_none(),
            CounterError::AlreadyInitialized,
        );
        self.config.set_exclusive(config);
    }

    /// None before it arrives, and once it has gone home.
    pub fn record(&self, delegation: u64) -> Option<Count> {
        self.get(delegation)
    }

    pub fn count(&self, delegation: u64) -> i128 {
        self.get(delegation).map_or(0, |count| count.total as i128)
    }

    pub fn increment(&mut self, delegation: u64) {
        self.only_player(delegation);
        self.add(delegation, 1);
    }

    /// Counts by itself, `times` times.
    pub fn count_every(&mut self, delegation: u64, ms: u32, times: u32) {
        self.only_player(delegation);
        let tasks = self.config.get().tasks;
        tasks.client().schedule(delegation, ms, times);
    }

    /// Adds the roll of a die. The player's `seed` keeps the operator from knowing it early.
    pub fn roll(&mut self, delegation: u64, seed: [u8; 32]) {
        self.only_player(delegation);
        self.config.get().random.client().request(delegation, seed);
    }

    /// Saves the count to Stellar and offers it as a high score there.
    pub fn commit(&mut self, delegation: u64) {
        self.only_player(delegation);
        let Config { port, home, .. } = self.config.get();
        let count = self.counts.at(&delegation).get();
        let state = count.to_state();
        // Written anew, as that is exclusive: an increment in this block has to run again rather than be left out.
        self.counts.at_mut(&delegation).delete_exclusive();
        self.counts.at_mut(&delegation).add(|sums| *sums = count);
        let score = state.as_slice().try_into().ok();
        port.client().commit(delegation, state);
        port.client()
            .act(delegation, &home, score.or_throw(CounterError::BadState));
    }
}

#[contract]
impl FlybyApp for Counter {
    fn flyby_receive(
        &mut self,
        delegation: u64,
        app: &StellarAddress,
        _key: Key,
        state: State,
        data: Data,
    ) {
        let config = self.config.get();
        ensure(config.port == get_caller(), CounterError::NotAllowed);
        ensure(*app == config.home, CounterError::Stranger);
        let count = Count::from_state(&state).or_throw(CounterError::BadState);
        let player: [u8; 32] = data
            .as_slice()
            .try_into()
            .ok()
            .or_throw(CounterError::BadState);
        self.players
            .at_mut(&delegation)
            .set(&ContractAddress::new(player));
        self.counts.at_mut(&delegation).add(|sums| *sums = count);
    }

    fn flyby_release(&mut self, delegation: u64) {
        let port = self.config.get().port;
        if get_caller() != port.client().operator() {
            self.only_player(delegation);
        }
        let state = self.counts.at(&delegation).get().to_state();
        // Exclusive, so an increment in this block is refused rather than lost.
        self.counts.at_mut(&delegation).delete_exclusive();
        self.players.at_mut(&delegation).delete_exclusive();
        port.client().release(delegation, state);
    }
}

#[contract]
impl FlybyTick for Counter {
    fn flyby_tick(&mut self, delegation: u64) -> bool {
        ensure(
            self.config.get().tasks == get_caller(),
            CounterError::NotAllowed,
        );
        self.add(delegation, 1)
    }
}

#[contract]
impl FlybyRandomApp for Counter {
    fn flyby_random(&mut self, delegation: u64, value: [u8; 32]) {
        ensure(
            self.config.get().random == get_caller(),
            CounterError::NotAllowed,
        );
        let [a, b, c, d, ..] = value;
        self.add(delegation, 1 + u32::from_be_bytes([a, b, c, d]) as u64 % 6);
    }
}
