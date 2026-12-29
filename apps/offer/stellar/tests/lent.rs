//! The offer while its prices are on a session.

use flyby_hub::testutils::TestHub;
use flyby_offer::{record::Prices, Error, SingleOffer, SingleOfferClient};
use soroban_sdk::{
    testutils::{storage::Instance, Address as _, Ledger},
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

    /// With a floor of 1 for 2.
    fn lend(&self) -> u64 {
        self.try_lend(1, 2).unwrap()
    }

    fn try_lend(&self, sell_price: u32, buy_price: u32) -> Option<u64> {
        let floor = Prices {
            sell_price,
            buy_price,
        };
        let [app, player] = [8, 9].map(|n| BytesN::from_array(&self.chain, &[n; 32]));
        let hub = &self.hub;
        let to = &hub.hub.address;
        let tried = self
            .offer
            .try_lend(to, &hub.operator, &app, &player, &floor);
        tried.ok().map(|id| id.unwrap())
    }

    /// What the operator signs once the session has committed.
    fn commit(&self, number: u64, sell_price: u32, buy_price: u32, release: bool) -> bool {
        let prices = Prices {
            sell_price,
            buy_price,
        };
        self.commit_state(number, prices.to_state(&self.chain), release)
    }

    fn commit_state(&self, number: u64, state: Bytes, release: bool) -> bool {
        let key = Bytes::from_slice(&self.chain, b"prices");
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
    assert_eq!(w.try_lend(1, 2), None);

    assert!(w.commit(2, 1, 5, true));
    assert_eq!(w.price(), (1, 5));
    w.offer.updt_price(&1, &3);
    assert_eq!(w.price(), (1, 3));
    w.lend();
}

#[test]
fn nobody_trades_after_a_commit_without_a_valid_price() {
    let w = World::new();
    let no_price = |w: &World| {
        let tried = w.offer.try_trade(&w.buyer, &20, &0);
        assert_eq!(tried, Err(Ok(Error::NoPrice.into())));
    };
    assert!(w.commit(1, 1, 4, false));
    for (number, sell_price, buy_price) in [(2, 1, 0), (3, 0, 1)] {
        assert!(w.commit(number, sell_price, buy_price, false));
        no_price(&w);
    }
    assert!(w.commit_state(4, Bytes::from_array(&w.chain, &[1; 7]), false));
    no_price(&w);
    assert!(w.commit(5, 1, 5, false));
    w.offer.trade(&w.buyer, &20, &4);

    assert!(w.commit(6, 1, 0, true));
    no_price(&w);
    w.offer.updt_price(&1, &2);
    w.offer.trade(&w.buyer, &20, &10);
}

#[test]
fn nobody_trades_under_the_floor_whoever_commits() {
    let w = World::new();
    let sold = |w: &World| {
        let offer = w.offer.get_offer();
        1000 - token::Client::new(&w.chain, &offer.sell_token).balance(&w.offer.address)
    };
    // All 1,000 for 1, and just under the floor of 1 for 2.
    for (number, sell_price, buy_price) in [(1, 1000, 1), (2, 1000, 1999), (3, u32::MAX, 1)] {
        assert!(w.commit(number, sell_price, buy_price, false));
        let tried = w.offer.try_trade(&w.buyer, &20, &0);
        assert_eq!(tried, Err(Ok(Error::NoPrice.into())));
    }
    assert_eq!(sold(&w), 0);
    assert!(w.commit(4, 1000, 2000, false));
    w.offer.trade(&w.buyer, &20, &10);
    assert!(w.commit(5, 1, u32::MAX, true));
    assert_eq!(w.price(), (1, u32::MAX));

    // The floor is over once the prices are home, and can't begin over the price or at zero.
    w.offer.updt_price(&2, &3);
    assert_eq!(w.try_lend(1, 2), None);
    assert_eq!(w.try_lend(1, 0), None);
    assert_eq!(w.try_lend(0, 1), None);
    assert!(w.try_lend(2, 3).is_some());
}

#[test]
fn a_trade_keeps_the_offer_from_being_archived() {
    let w = World::new();
    let left = || {
        w.chain
            .as_contract(&w.offer.address, || w.chain.storage().instance().get_ttl())
    };
    w.chain.ledger().set_sequence_number(300_000);
    assert!(left() < 518_400 / 2);
    w.offer.trade(&w.buyer, &20, &10);
    assert_eq!(left(), 518_400);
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
