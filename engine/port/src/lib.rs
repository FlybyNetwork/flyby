//! The session's side of the hub on Stellar: takes in what arrives, and lets
//! each app commit only its own records.
#![cfg_attr(not(feature = "dev"), no_std)]

use flyby_engine::*;
use thruput_erc20_if::ERC20Client;
use thruput_sdk::crypto::sha256;
use thruput_sdk::storage::{Deletable, Map, Value};
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Port {
    operator: Value<ContractAddress>,
    next: Value<u64>,
    deferred: Map<u64, Value<bool>>,
    records: Map<u64, Value<Delegation>>,
    tokens: Map<StellarAddress, Value<ContractAddress>>,
}

impl Port {
    fn only_operator(&self) {
        ensure(get_caller() == self.operator.get(), PortError::NotOperator);
    }

    /// Exclusive, so two copies of one arrival cannot share a block.
    fn take_arrival(&mut self, arrival: u64) {
        self.only_operator();
        let mut deferred = self.deferred.at_mut(&arrival);
        if deferred.try_get().none_if_missing().is_some() {
            return deferred.delete_exclusive();
        }
        ensure(arrival == self.next.get(), PortError::WrongArrival);
        self.next.set_exclusive(&(arrival + 1));
    }

    fn own_record(&self, delegation: u64) -> Delegation {
        let record = self
            .records
            .at(&delegation)
            .try_get()
            .none_if_missing()
            .or_throw(PortError::NotYourRecord);
        ensure(record.engine_app == get_caller(), PortError::NotYourRecord);
        record
    }
}

fn send(delegation: u64, record: Delegation, state: State, release: bool) {
    let bytes = state.as_slice();
    let part = PART as usize;
    let last = bytes.len().saturating_sub(1) / part * part;
    let event_part = |b: &[u8]| StatePart::try_from(b).expect("no longer than a part");
    for b in bytes[..last].chunks(part) {
        log_event(&StateEvent {
            delegation,
            part: event_part(b),
        });
    }
    log_event(&CommitEvent {
        delegation,
        app: record.app,
        key: record.key,
        number: record.commits,
        state: event_part(&bytes[last..]),
        release,
    });
}

#[contract]
impl FlybyPort for Port {
    fn initialize(&mut self, operator: &ContractAddress) {
        ensure(
            self.operator.try_get().none_if_missing().is_none(),
            PortError::AlreadyInitialized,
        );
        self.operator.set_exclusive(operator);
        self.next.set(&1);
    }

    fn operator(&self) -> ContractAddress {
        self.operator.get()
    }

    fn next_arrival(&self) -> u64 {
        self.next.get()
    }

    fn delegation(&self, delegation: u64) -> Option<Delegation> {
        self.records.at(&delegation).try_get().none_if_missing()
    }

    fn token(&self, stellar: &StellarAddress) -> Option<ContractAddress> {
        self.tokens.at(stellar).try_get().none_if_missing()
    }

    // Exclusive writes give each commit its own number: two in one block
    // would otherwise both take the same one.
    fn commit(&mut self, delegation: u64, state: State) {
        let mut record = self.own_record(delegation);
        record.commits += 1;
        self.records.at_mut(&delegation).set_exclusive(&record);
        send(delegation, record, state, false);
    }

    fn release(&mut self, delegation: u64, state: State) {
        let mut record = self.own_record(delegation);
        record.commits += 1;
        self.records.at_mut(&delegation).delete_exclusive();
        send(delegation, record, state, true);
    }

    fn act(&mut self, delegation: u64, contract: &StellarAddress, data: Data) {
        let record = self.own_record(delegation);
        log_event(&ActionEvent {
            delegation,
            app: record.app,
            contract: *contract,
            data,
        });
    }

    fn add_token(&mut self, stellar: &StellarAddress, token: &ContractAddress) {
        self.only_operator();
        self.tokens.at_mut(stellar).set_exclusive(token);
    }

    fn defer(&mut self, arrival: u64) {
        self.only_operator();
        ensure(arrival == self.next.get(), PortError::WrongArrival);
        self.next.set_exclusive(&(arrival + 1));
        self.deferred.at_mut(&arrival).set(&true);
    }

    fn receive(
        &mut self,
        arrival: u64,
        engine_app: &ContractAddress,
        app: &StellarAddress,
        key: Key,
        state: State,
        data: Data,
    ) {
        self.take_arrival(arrival);
        self.records.at_mut(&arrival).set_exclusive(&Delegation {
            engine_app: *engine_app,
            app: *app,
            key: key.clone(),
            commits: 0,
        });
        log_event(&ReceiveEvent {
            arrival,
            engine_app: *engine_app,
            app: *app,
            key: key.clone(),
            state: *sha256(state.as_slice()),
            data: *sha256(data.as_slice()),
        });
        FlybyAppClient::new(engine_app).flyby_receive(arrival, app, key, state, data);
    }

    fn refuse(&mut self, arrival: u64, app: &StellarAddress, key: Key, state: State) {
        self.take_arrival(arrival);
        log_event(&ReceiveEvent {
            arrival,
            engine_app: get_current_address(),
            app: *app,
            key: key.clone(),
            state: *sha256(state.as_slice()),
            data: *sha256(&[]),
        });
        let record = Delegation {
            engine_app: get_current_address(),
            app: *app,
            key,
            commits: 1,
        };
        send(arrival, record, state, true);
    }

    fn credit(
        &mut self,
        arrival: u64,
        stellar: &StellarAddress,
        player: &ContractAddress,
        amount: i128,
    ) {
        self.take_arrival(arrival);
        let token = self.token(stellar).or_throw(PortError::UnknownToken);
        log_event(&CreditEvent {
            arrival,
            stellar: *stellar,
            token,
            player: *player,
            amount,
        });
        ERC20Client::new(&token).mint(player, amount);
    }
}
