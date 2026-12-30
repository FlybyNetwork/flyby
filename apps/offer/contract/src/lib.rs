//! The session half of the offer, where its seller changes the prices as often as they like.
//! Its Stellar half is `apps/offer/stellar`.
#![cfg_attr(not(feature = "dev"), no_std)]

use flyby_engine::*;
use thruput_sdk::storage::{Deletable, Map, Value};
use thruput_sdk::*;

#[path = "../../stellar/src/record.rs"]
pub mod record;
use record::{Prices, allowed};

thruput_sdk::declare_mock_contract!();

#[contract_exception]
pub enum OfferError {
    AlreadyInitialized = 1,
    /// The record came from a contract other than the offer on Stellar.
    Stranger = 2,
    NotAllowed = 3,
    NotHere = 4,
    BadState = 5,
    ZeroPrice = 6,
}

#[contract_type]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Config {
    pub port: Address<FlybyPortClient>,
    /// The offer's contract on Stellar.
    pub home: StellarAddress,
}

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Offer {
    config: Value<Config>,
    players: Map<u64, Value<ContractAddress>>,
    prices: Map<u64, Value<Prices>>,
}

impl Offer {
    fn only_player(&self, delegation: u64) {
        let player = self.players.at(&delegation).try_get().none_if_missing();
        ensure(
            player.or_throw(OfferError::NotHere) == get_caller(),
            OfferError::NotAllowed,
        );
    }
}

#[contract(throws = OfferError)]
impl Offer {
    pub fn initialize(&mut self, config: &Config) {
        ensure(
            self.config.try_get().none_if_missing().is_none(),
            OfferError::AlreadyInitialized,
        );
        self.config.set_exclusive(config);
    }

    /// None before they arrive, and once they have gone home.
    pub fn prices(&self, delegation: u64) -> Option<Prices> {
        self.prices.at(&delegation).try_get().none_if_missing()
    }

    pub fn updt_price(&mut self, delegation: u64, prices: &Prices) {
        self.only_player(delegation);
        ensure(
            allowed(prices.sell_price, prices.buy_price),
            OfferError::ZeroPrice,
        );
        // Exclusive, so a change in the block of a release is refused rather than lost.
        self.prices.at_mut(&delegation).set_exclusive(prices);
    }

    /// Has trades on Stellar go by the prices as they are now.
    pub fn commit(&mut self, delegation: u64) {
        self.only_player(delegation);
        let prices = self.prices.at(&delegation).get();
        // Exclusive, so of new prices in this block and this call one has to run again. If the prices do, they come after this commit, and
        // Stellar has them from the next one on.
        self.prices.at_mut(&delegation).set_exclusive(&prices);
        let port = self.config.get().port;
        port.client().commit(delegation, prices.to_state());
    }
}

#[contract]
impl FlybyApp for Offer {
    fn flyby_receive(
        &mut self,
        delegation: u64,
        app: &StellarAddress,
        _key: Key,
        state: State,
        data: Data,
    ) {
        let config = self.config.get();
        ensure(config.port == get_caller(), OfferError::NotAllowed);
        ensure(*app == config.home, OfferError::Stranger);
        let prices = Prices::from_state(&state).or_throw(OfferError::BadState);
        let player: Option<[u8; 32]> = data.as_slice().try_into().ok();
        self.players
            .at_mut(&delegation)
            .set(&ContractAddress::new(player.or_throw(OfferError::BadState)));
        self.prices.at_mut(&delegation).set(&prices);
    }

    fn flyby_release(&mut self, delegation: u64) {
        let port = self.config.get().port;
        if get_caller() != port.client().operator() {
            self.only_player(delegation);
        }
        let state = self.prices.at(&delegation).get().to_state();
        self.prices.at_mut(&delegation).delete_exclusive();
        self.players.at_mut(&delegation).delete_exclusive();
        port.client().release(delegation, state);
    }
}
