//! Stands in for an app in the tests of the tasks and random contracts.
#![cfg_attr(not(feature = "dev"), no_std)]

use flyby_engine::*;
use thruput_sdk::storage::Value;
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct App {
    ticks: Value<u64>,
    value: Value<[u8; 32]>,
}

fn tasks() -> FlybyTasksClient {
    FlybyTasksClient::new(&ContractAddress::named("tasks"))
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

    pub fn ask(&mut self, tag: u64, seed: [u8; 32]) {
        FlybyRandomClient::new(&ContractAddress::named("random")).request(tag, seed);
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
