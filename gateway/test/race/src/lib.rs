//! Logs what depends on which of two calls in the same block came first.
#![no_std]

use thruput_sdk::storage::{Map, RCQ};
use thruput_sdk::*;

#[thruput_sdk::storage]
pub struct Race {
    lanes: Map<u64, RCQ<u64>>,
}

#[contract]
impl Race {
    pub fn put(&mut self, lane: u64) {
        self.lanes.at_mut(&lane).insert(&1);
    }

    /// Goes on whether or not anything is there.
    pub fn take(&mut self, lane: u64) {
        let _ = self.lanes.at_mut(&lane).try_consume();
    }
}
