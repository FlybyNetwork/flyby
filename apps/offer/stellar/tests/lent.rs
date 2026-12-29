//! The offer while its prices are on a session.

use flyby_hub::testutils::TestHub;
use flyby_offer::{record::Prices, SingleOffer, SingleOfferClient};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token, Address, Bytes, BytesN, Env,
};

struct World {
    chain: Env,
    hub: TestHub,
    offer: SingleOfferClient<'static>,
    buyer: Address,
    /// The number of the lock.
    id: u64,
}

impl World {
    /// Prices of 1 for 2, lent to a session, and somebody with money.
    fn new() -> Self {
        let chain = Env::default();
        chain.mock_all_auths();
        let hub = TestHub::new(&chain);
        let [seller, admin, buyer] = [(); 3].map(|_| Address::generate(&chain));
        let [sell, buy] = [(); 2].map(|_| {
            let token = chain.register_stellar_asset_contract_v2(admin.clone());
            token::StellarAssetClient::new(&chain, &token.address())
        });
        let offer = SingleOfferClient::new(&chain, &chain.register(SingleOffer, ()));
        sell.mint(&offer.address, &1000);
        buy.mint(&buyer, &1000);
        offer.create(&seller, &sell.address, &buy.address, &1, &2);
        let mut world = World {
            chain,
            hub,
            offer,
            buyer,
            id: 0,
        };
        world.id = world.lend();
        world
    }

    fn lend(&self) -> u64 {
        let [app, player] = [8, 9].map(|n| BytesN::from_array(&self.chain, &[n; 32]));
        let hub = &self.hub;
        self.offer
            .lend(&hub.hub.address, &hub.operator, &app, &player)
    }

    /// What the operator signs once the session has committed.
    fn commit(&self, number: u64, sell_price: u32, buy_price: u32, release: bool) -> bool {
        let prices = Prices {
            sell_price,
            buy_price,
        };
        let key = Bytes::from_slice(&self.chain, b"prices");
        let state = prices.to_state(&self.chain);
        let offer = &self.offer.address;
        self.hub
            .commit(offer, &key, self.id, number, &state, release, None)
    }

    fn price(&self) -> (u32, u32) {
        let offer = self.offer.get_offer();
        (offer.sell_price, offer.buy_price)
    }
}

#[test]
fn trades_go_by_the_last_committed_price() {
    let w = World::new();
    w.offer.trade(&w.buyer, &20, &10);
    assert!(w.commit(1, 1, 4, false));
    assert!(w.offer.try_trade(&w.buyer, &20, &6).is_err());
    w.offer.trade(&w.buyer, &20, &5);
    assert!(w.offer.try_updt_price(&1, &3).is_err());
    let hub = &w.hub;
    let key = BytesN::from_array(&w.chain, &[9; 32]);
    let twice = w
        .offer
        .try_lend(&hub.hub.address, &hub.operator, &key, &key);
    assert!(twice.is_err());

    assert!(w.commit(2, 1, 5, true));
    assert_eq!(w.price(), (1, 5));
    w.offer.updt_price(&1, &3);
    assert_eq!(w.price(), (1, 3));
    w.lend();
}

#[test]
fn a_price_of_zero_from_the_session_changes_nothing() {
    let w = World::new();
    assert!(w.commit(1, 1, 0, false));
    w.offer.trade(&w.buyer, &20, &10);
    assert!(w.commit(2, 0, 1, true));
    assert_eq!(w.price(), (1, 2));
}

#[test]
fn the_seller_takes_the_prices_back_from_a_silent_session() {
    let w = World::new();
    assert!(w.commit(1, 1, 4, false));
    let from = w.offer.request_undelegation();
    assert!(w.offer.try_rollback().is_err());
    w.chain.ledger().set_sequence_number(from);
    w.offer.rollback();
    assert_eq!(w.price(), (1, 4));
    w.offer.updt_price(&1, &3);
}

#[test]
fn only_the_hub_brings_prices_home_and_only_the_seller_lends() {
    let w = World::new();
    // From here on, nobody has signed anything.
    w.chain.set_auths(&[]);
    let state = Prices {
        sell_price: 1,
        buy_price: 1,
    };
    let state = state.to_state(&w.chain);
    let forged = w.offer.try_flyby_undelegate(&Bytes::new(&w.chain), &state);
    assert!(forged.is_err());
    assert!(w.offer.try_request_undelegation().is_err());
    assert!(w.offer.try_rollback().is_err());
    assert_eq!(w.price(), (1, 2));
}
