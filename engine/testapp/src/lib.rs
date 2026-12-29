//! Stands in for an app in the tests of the port, tasks and random contracts.
#![cfg_attr(not(feature = "dev"), no_std)]

extern crate alloc;

use alloc::vec::Vec;
use flyby_engine::*;
use thruput_sdk::crypto::sha256;
use thruput_sdk::storage::{Map, Value};
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct App {
    ticks: Value<u64>,
    value: Value<[u8; 32]>,
    received: Map<u64, Value<[u8; 32]>>,
}

fn tasks() -> FlybyTasksClient {
    FlybyTasksClient::new(&ContractAddress::named("tasks"))
}

fn random() -> FlybyRandomClient {
    FlybyRandomClient::new(&ContractAddress::named("random"))
}

#[contract]
impl App {
    pub fn ticks(&self) -> u64 {
        self.ticks.try_get().none_if_missing().unwrap_or(0)
    }

    pub fn start(&mut self, tag: u64, every_ms: u32, times: u32) {
        tasks().schedule(tag, every_ms, times);
    }

    pub fn stop(&mut self, tag: u64) {
        tasks().cancel(tag);
    }

    pub fn value(&self) -> Option<[u8; 32]> {
        self.value.try_get().none_if_missing()
    }

    /// The hash of the app, key, state and data that came with a record.
    pub fn received(&self, delegation: u64) -> Option<[u8; 32]> {
        self.received.at(&delegation).try_get().none_if_missing()
    }

    pub fn ask(&mut self, tag: u64, seed: [u8; 32]) {
        random().request(tag, seed);
    }

    /// Without hashes, a ledger is what opens it.
    pub fn ask_sealed(
        &mut self,
        tag: u64,
        terms: [u8; 32],
        hashes: &Vec<[u8; 32]>,
        is_ledger: bool,
    ) {
        if is_ledger {
            random().request_ledger(tag, terms);
        } else {
            random().request_sealed(tag, terms, hashes);
        }
    }

    pub fn take_back(&mut self, tag: u64) -> Sealed {
        random().take_back(tag)
    }
}

#[contract]
impl FlybyTick for App {
    /// Ends the task at the tick numbered by its tag.
    fn flyby_tick(&mut self, tag: u64) -> bool {
        assert!(get_caller() == ContractAddress::named("tasks"));
        let ticks = self.ticks() + 1;
        self.ticks.set_exclusive(&ticks);
        ticks != tag
    }
}

#[contract]
impl FlybyRandomApp for App {
    fn flyby_random(&mut self, _tag: u64, value: [u8; 32]) {
        assert!(get_caller() == ContractAddress::named("random"));
        self.value.set_exclusive(&value);
    }
}

#[contract]
impl FlybyApp for App {
    /// Takes every record, but those whose data is "no".
    fn flyby_receive(
        &mut self,
        delegation: u64,
        app: &StellarAddress,
        key: Key,
        state: State,
        data: Data,
    ) {
        assert!(get_caller() == ContractAddress::named("port"));
        assert!(data.as_slice() != b"no");
        let app = app.to_stellar();
        let all = [
            app.as_slice(),
            key.as_slice(),
            state.as_slice(),
            data.as_slice(),
        ]
        .concat();
        self.received
            .at_mut(&delegation)
            .set_exclusive(&*sha256(&all));
    }

    fn flyby_release(&mut self, delegation: u64) {
        FlybyPortClient::new(&ContractAddress::named("port")).release(delegation, State::default());
    }
}
