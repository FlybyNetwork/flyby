//! The session half of the counter example. Its Stellar half is
//! `stellar/counter`.
#![cfg_attr(not(feature = "dev"), no_std)]

use flyby_engine::*;
use thruput_sdk::storage::{Balance, Deletable, Map, Value};
use thruput_sdk::*;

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
    counts: Map<u64, Balance>,
}

impl Counter {
    fn only_player(&self, delegation: u64) {
        let player = self.players.at(&delegation).try_get().none_if_missing();
        ensure(
            player.or_throw(CounterError::NotHere) == get_caller(),
            CounterError::NotAllowed,
        );
    }

    /// False once the record has gone home.
    fn add(&mut self, delegation: u64, amount: i128) -> bool {
        let player = self.players.at(&delegation).try_get().none_if_missing();
        if player.is_some() {
            self.counts.at_mut(&delegation).increase(amount);
        }
        player.is_some()
    }

    fn state(&self, delegation: u64) -> State {
        let count = self.counts.at(&delegation).get() as u64;
        count
            .to_be_bytes()
            .as_slice()
            .try_into()
            .ok()
            .or_throw(CounterError::BadState)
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

    pub fn count(&self, delegation: u64) -> i128 {
        self.counts.at(&delegation).get()
    }

    /// Any number of these fit in one block: a `Balance` adds them up.
    pub fn increment(&mut self, delegation: u64) {
        self.only_player(delegation);
        self.counts.at_mut(&delegation).increase(1);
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
        let state = self.state(delegation);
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
        let count: [u8; 8] = state
            .as_slice()
            .try_into()
            .ok()
            .or_throw(CounterError::BadState);
        let player: [u8; 32] = data
            .as_slice()
            .try_into()
            .ok()
            .or_throw(CounterError::BadState);
        self.players
            .at_mut(&delegation)
            .set(&ContractAddress::new(player));
        self.counts
            .at_mut(&delegation)
            .increase(u64::from_be_bytes(count) as i128);
    }

    fn flyby_release(&mut self, delegation: u64) {
        let port = self.config.get().port;
        if get_caller() != port.client().operator() {
            self.only_player(delegation);
        }
        let state = self.state(delegation);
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
        self.add(delegation, 1 + u32::from_be_bytes([a, b, c, d]) as i128 % 6);
    }
}
