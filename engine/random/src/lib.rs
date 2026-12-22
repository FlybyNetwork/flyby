//! Random values from secrets the operator is bound to in advance.
#![cfg_attr(not(feature = "dev"), no_std)]

use flyby_engine::*;
use thruput_sdk::crypto::sha256;
use thruput_sdk::storage::{Deletable, Map, Value};
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Random {
    operator: Value<ContractAddress>,
    round: Value<Round>,
    requests: Map<(ContractAddress, u64), Value<Round>>,
}

#[contract]
impl FlybyRandom for Random {
    fn initialize(&mut self, operator: &ContractAddress, commitment: [u8; 32]) {
        ensure(
            self.operator.try_get().none_if_missing().is_none(),
            RandomError::AlreadyInitialized,
        );
        self.operator.set_exclusive(operator);
        self.round.set_exclusive(&Round {
            number: 1,
            commitment,
        });
    }

    fn round(&self) -> Round {
        self.round.get()
    }

    fn request(&mut self, tag: u64) {
        let app = get_caller();
        let mut slot = self.requests.at_mut(&(app, tag));
        ensure(
            slot.try_get().none_if_missing().is_none(),
            RandomError::AlreadyAsked,
        );
        let round = self.round.get();
        slot.set_exclusive(&round);
        log_event(&RandomRequestEvent { app, tag, round });
    }

    fn turn(&mut self, number: u64, commitment: [u8; 32]) {
        ensure(
            get_caller() == self.operator.get(),
            RandomError::NotOperator,
        );
        ensure(
            number == self.round.get().number + 1,
            RandomError::WrongRound,
        );
        self.round.set_exclusive(&Round { number, commitment });
    }

    fn fulfil(&mut self, app: &ContractAddress, tag: u64, secret: [u8; 32]) {
        let mut slot = self.requests.at_mut(&(*app, tag));
        let asked = slot
            .try_get()
            .none_if_missing()
            .or_throw(RandomError::NoRequest);
        ensure(
            asked.number < self.round.get().number,
            RandomError::RoundOpen,
        );
        ensure(
            *sha256(&secret) == asked.commitment,
            RandomError::WrongSecret,
        );
        let mut source = [0; 72];
        source[..32].copy_from_slice(&secret);
        source[32..64].copy_from_slice(app.as_slice());
        source[64..].copy_from_slice(&tag.to_be_bytes());
        let value = *sha256(&source);
        slot.delete_exclusive();
        log_event(&RandomEvent {
            app: *app,
            tag,
            round: asked.number,
            secret,
            value,
        });
        FlybyRandomAppClient::new(app).flyby_random(tag, value);
    }
}
