//! What contracts last said they hold for each player, as `FlybyToken` tells it. For the tests of apps, which take this file in
//! by its path.
use std::cell::RefCell;
use std::collections::BTreeMap;

use flyby_engine::{HoldEvent, HoldTimesEvent};
use thruput_sdk::*;

/// By token, holder, player and number.
type Row = (ContractAddress, Vec<u8>, Vec<u8>, u64);

#[derive(Default)]
pub struct Holds(RefCell<BTreeMap<Row, i128>>);

impl Holds {
    /// Hears what a call said to these tokens.
    pub fn hear(&self, result: &TransactResult, tokens: &[ContractAddress]) {
        // One that the engine refused, as another call in its block came first, has events and changed nothing.
        if !result.is_success() {
            return;
        }
        for token in tokens {
            for event in result.filter_events::<HoldEvent>(token) {
                let topic = |i| event.topic(i).unwrap().as_ref().to_vec();
                let row = (*token, topic(1), topic(2), event.payload().id);
                self.0.borrow_mut().insert(row, event.payload().amount);
            }
            // No contract says both in one call.
            for event in result.filter_events::<HoldTimesEvent>(token) {
                let holder = event.topic(1).unwrap().as_ref().to_vec();
                let said = event.payload();
                for ((at, by, _, of), amount) in self.0.borrow_mut().iter_mut() {
                    if (*at, by, *of) == (*token, &holder, said.id) {
                        *amount *= said.times as i128;
                    }
                }
            }
        }
    }

    /// All that `holder` has for `player`.
    pub fn of(
        &self,
        token: ContractAddress,
        holder: ContractAddress,
        player: ContractAddress,
    ) -> i128 {
        let is_theirs = |(at, by, whose, _): &Row| {
            *at == token && by[..] == *holder.as_slice() && whose[..] == *player.as_slice()
        };
        let rows = self.0.borrow();
        rows.iter()
            .filter(|(row, _)| is_theirs(row))
            .map(|(_, amount)| amount)
            .sum()
    }
}
