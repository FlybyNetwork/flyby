use super::*;
use flyby_hub::testutils::TestHub;
use soroban_sdk::testutils::{Address as _, Ledger as _};
use soroban_sdk::token::StellarAssetClient;

struct World {
    chain: Env,
    hub: TestHub,
    book: ExchangeClient<'static>,
}

fn world() -> World {
    let chain = Env::default();
    chain.mock_all_auths();
    let hub = TestHub::new(&chain);
    let owner = Address::generate(&chain);
    // As much as the market of `state` says that it holds, and a time a little before it.
    chain.ledger().set_timestamp(990);
    let [base, quote] = [71, 61].map(|amount| {
        let token = chain
            .register_stellar_asset_contract_v2(owner.clone())
            .address();
        StellarAssetClient::new(&chain, &token).mint(&hub.hub.address, &amount);
        token
    });
    let book = chain.register(Exchange, (hub.hub.address.clone(), owner, base, quote));
    World {
        book: ExchangeClient::new(&chain, &book),
        hub,
        chain,
    }
}

impl World {
    fn open(&self) -> u64 {
        let engine_app = BytesN::from_array(&self.chain, &[9; 32]);
        self.book.open(&self.hub.operator, &engine_app)
    }

    /// As the market on a session writes it.
    fn state(&self, trades: u64, last: i128) -> Bytes {
        self.state_of([1_000, 940, trades, 990], last, [71, 70, 61, 60])
    }

    fn state_of(&self, times: [u64; 4], last: i128, money: [i128; 4]) -> Bytes {
        let mut state = Bytes::new(&self.chain);
        for time in times {
            state.extend_from_array(&time.to_be_bytes());
        }
        for amount in [last, 13, 11, 500, 10, 14].into_iter().chain(money) {
            state.extend_from_array(&amount.to_be_bytes());
        }
        state
    }

    fn commit(&self, id: u64, number: u64, state: &Bytes, release: bool) -> bool {
        let (app, key) = (&self.book.address, &record(&self.chain));
        self.hub.commit(app, key, id, number, state, release, None)
    }

    fn trades(&self) -> u64 {
        self.book.market().unwrap().trades
    }
}

#[test]
fn others_read_the_market_as_the_session_wrote_it() {
    let w = world();
    assert_eq!(w.book.market(), None);
    let id = w.open();
    let engine_app = BytesN::from_array(&w.chain, &[9; 32]);
    assert!(w.book.try_open(&w.hub.operator, &engine_app).is_err());
    assert_eq!(w.book.market(), None);
    assert!(w.commit(id, 1, &w.state(5, 12), false));
    let expected = Market {
        at: 1_000,
        from: 940,
        trades: 5,
        last_at: 990,
        last: 12,
        high: 13,
        low: 11,
        volume: 500,
        bid: 10,
        ask: 14,
        base_held: 71,
        base_owed: 70,
        quote_held: 61,
        quote_owed: 60,
    };
    assert_eq!(w.book.market(), Some(expected));
    w.book.close();
    assert!(w.commit(id, 2, &w.state(6, 12), true));
    assert_eq!(w.trades(), 6);
    assert_ne!(w.open(), id);
    assert_eq!(w.trades(), 6);
}

#[test]
fn a_silent_session_loses_the_record() {
    let w = world();
    let id = w.open();
    assert!(w.commit(id, 1, &w.state(6, 12), false));
    let ready = w.book.close();
    assert!(w.book.try_rollback().is_err());
    w.chain.ledger().set_sequence_number(ready);
    w.book.rollback();
    assert!(!w.commit(id, 2, &w.state(7, 12), true));
    assert_eq!(w.trades(), 6);
}

#[test]
fn what_is_no_market_is_refused() {
    let w = world();
    let id = w.open();
    // One that comes home before the market wrote to it.
    assert!(w.commit(id, 1, &Bytes::new(&w.chain), true));
    let id = w.open();
    assert!(w.commit(id, 1, &w.state(6, 12), true));
    let short = Bytes::from_array(&w.chain, &[1, 2, 3]);
    for broken in [short, w.state(9, -1), Bytes::new(&w.chain)] {
        let id = w.open();
        for release in [false, true] {
            assert!(!w.commit(id, 1, &broken, release));
        }
        let ready = w.book.close();
        w.chain.ledger().set_sequence_number(ready);
        w.book.rollback();
        assert_eq!(w.trades(), 6);
    }
}

#[test]
fn a_market_that_breaks_a_rule_is_refused() {
    let w = world();
    let id = w.open();
    let (times, money) = ([1_000, 940, 5, 990], [71, 70, 61, 60]);
    assert!(w.commit(id, 1, &w.state_of(times, 12, money), false));
    let old = w.state_of(times, 12, money);
    let check = |times, money| {
        let new = w.state_of(times, 12, money);
        let said = w.book.try_flyby_check(&record(&w.chain), &old, &new);
        assert_eq!(w.commit(id, 2, &new, false), said.is_ok());
        said.err().map(|e| e.unwrap())
    };
    for owes in [[71, 72, 61, 60], [71, 70, 61, 62], [0, 1, 0, 0]] {
        assert_eq!(check(times, owes), Some(Error::OwesTooMuch));
    }
    for more in [[72, 70, 61, 60], [71, 70, 62, 60]] {
        assert_eq!(check(times, more), Some(Error::NotBacked));
    }
    assert_eq!(check([1_000, 940, 4, 990], money), Some(Error::GoesBack));
    assert_eq!(check([999, 940, 5, 990], money), Some(Error::GoesBack));
    // Two minutes ahead of the ledger, which is at 990, and no more.
    assert_eq!(check([1_111, 940, 5, 990], money), Some(Error::TooNew));
    assert_eq!(check([1_000, 940, 5, 1_111], money), Some(Error::TooNew));
    assert_eq!(check([1_110, 940, 5, 1_110], [71, 71, 61, 61]), None);
}

#[test]
fn a_market_that_comes_late_is_taken() {
    let w = world();
    let id = w.open();
    w.chain.ledger().set_timestamp(990 + 60 * 86_400);
    assert!(w.commit(id, 1, &w.state(5, 12), true));
    assert_eq!(w.trades(), 5);
}

#[test]
fn only_the_owner_moves_the_record() {
    let w = world();
    w.open();
    w.chain.set_auths(&[]);
    let engine_app = BytesN::from_array(&w.chain, &[9; 32]);
    assert!(w.book.try_open(&w.hub.operator, &engine_app).is_err());
    assert!(w.book.try_close().is_err());
    assert!(w.book.try_rollback().is_err());
    let state = w.state(9, 12);
    let undelegate = w.book.try_flyby_undelegate(&record(&w.chain), &state);
    assert!(undelegate.is_err());
}
